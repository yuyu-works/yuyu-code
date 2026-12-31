// Interactive VT100 Terminal Page matching Kettu for iOS TerminalPage.swift + TerminalScreen.swift:
// - All 10 terminals.* RPCs (`create`, `attach`, `input`, `resize`, `ack`, `kill`, `rename`,
//   `restart`, `takeOver`, `handBack`) + streaming `terminal.data`/`replay`/`info`/`removed`
// - Pure-TS Vt100Emulator rendered on crisp ArkUI Canvas with JetBrains Mono & TerminalPalette
// - 5,000-char flow-control acks, 16ms output batching, 120ms debounced resize, scrollback drag
// - Accessory TerminalKeyBar, startedBy strip, password askStrip, EdgeLight agent glow,
//   floating liquid-glass OperatorBar, endedBar, and 5-minute TerminalLock overlay.

import { LengthMetricsUnit } from '@kit.ArkUI';
import {
  applyTerminalModifiers,
  TERMINAL_ACK_CHARS,
  TERMINAL_ANSI_COLORS,
  TERMINAL_BG,
  TERMINAL_CARET,
  TERMINAL_CARET_TEXT,
  TERMINAL_FG,
  terminalDisplayName,
  terminalNeedsCloseConfirm,
  TerminalOutput,
  Vt100Emulator,
} from '@yuyu/kit';
import type { TerminalInfoFull, TerminalOutputStep } from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { showAppAlert } from '../state/AppAlert';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import { terminalPageText } from '../yuyu/YuyuProjectToolsText';
import { parseTerminalWireEvent, terminalWriteUnconfirmed, terminalWriteUnsent } from '../state/TerminalProtocol';
import type { HostWireEvent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { themeCodeFontFamily } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  formatLiveCopy,
  SurfaceOperatorCard,
  SurfaceTapGuardBubble,
  TerminalKillConfirmSheet,
} from '../components/LiveSurfaceParts';
import { TerminalKeyBar } from '../components/TerminalKeyBar';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';

const CELL_W_VP: number = 7.4;
const CELL_H_VP: number = 16.5;
const PAD_X_VP: number = 8;
const PAD_Y_VP: number = 6;

interface PendingTerminalResize {
  hostId: string;
  terminalId: string;
  pairing: string;
  cols: number;
  rows: number;
  sending: boolean;
  resume: boolean;
}

interface PausedTerminalDraft {
  hostId: string;
  terminalId: string;
  text: string;
}

@Component
export struct TerminalPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop @Watch('onTerminalChanged') terminalId: string = '';
  @Prop @Watch('onInfoChanged') initialInfo: TerminalInfoFull | null = null;
  @Prop @Watch('onPaletteChanged') palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  @Prop sessionId: string = '';
  @Prop agentName: string = '';
  @Prop hostName: string = '';
  @State private info: TerminalInfoFull | null = null;
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private ctrlActive: boolean = false;
  @State private ctrlLocked: boolean = false;
  @State private altActive: boolean = false;
  @State private inputDraft: string = '';
  @State private scrollOffset: number = 0;
  @Prop @Watch('onLockChanged') locked: boolean = true;
  @Prop @Watch('onFontChanged') fontSize: number = 12;
  @Prop unlockError: string = '';
  onUnlock: () => void = () => {};
  onWriteUnconfirmed?: () => void;
  canInput: () => boolean = (): boolean => true;
  @State private renaming: boolean = false;
  @State private renameText: string = '';
  @State private killConfirmOpen: boolean = false;
  @State private tapGuardOpen: boolean = false;
  @State private controlBusy: boolean = false;
  private emulator: Vt100Emulator = new Vt100Emulator(80, 24);
  private inputVersion: number = 0;
  private pausedDraft?: PausedTerminalDraft;
  private attachVersion: number = 0;
  private disposed: boolean = false;
  private canvasSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.canvasSettings, LengthMetricsUnit.PX);
  private canvasReady: boolean = false;
  private canvasWidthVp: number = 360;
  private canvasHeightVp: number = 480;
  // Joins the host's replay with the output that follows it.
  private output: TerminalOutput = new TerminalOutput();
  private pendingOutput: string = '';
  private flushTimer: number = -1;
  private resizeTimer: number = -1;
  private unackedChars: number = 0;
  private pendingResize?: PendingTerminalResize;
  private unsubResize?: () => void;
  private sentCols: number = 0;
  private sentRows: number = 0;
  private panStartScrollOffset: number = 0;
  private inputChain: Promise<void> = Promise.resolve();
  private unsub: HostEventUnsubscribe | null = null;
  onClose: () => void = () => {};
  onInfoChange?: (next: TerminalInfoFull) => void;

  private openedScope?: string;

  private sameServer(): boolean {
    return this.openedScope === this.store.hostViewScope;
  }

  aboutToAppear(): void {
    this.openedScope = this.store.hostViewScope;
    this.disposed = false;
    this.onInfoChanged();
    this.unsubResize = this.store.onHostConnectionChange((id: string): void => {
      if (!id || id === this.hostId) void this.syncResize();
    });
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (this.disposed || hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    void this.attachNow();
  }

  discardInput(): void {
    this.inputVersion++;
    this.inputDraft = '';
    this.pausedDraft = undefined;
  }

  onLockChanged(): void {
    if (this.locked) {
      this.inputVersion++;
      this.pausedDraft = this.inputDraft.length > 0 && this.info?.waiting !== 'password'
        ? { hostId: this.hostId, terminalId: this.terminalId, text: this.inputDraft } : undefined;
      this.inputDraft = '';
      this.tapGuardOpen = false;
      this.killConfirmOpen = false;
      return;
    }
    void this.syncResize();
    const draft = this.pausedDraft;
    this.pausedDraft = undefined;
    if (draft !== undefined && draft.hostId === this.hostId && draft.terminalId === this.terminalId &&
      this.info?.waiting !== 'password') {
      this.inputDraft = draft.text;
    }
  }

  onFontChanged(): void {
    this.scheduleResize(true);
  }

  onHostChanged(): void {
    this.attachVersion++;
    this.discardInput();
    clearTimeout(this.resizeTimer);
    this.resizeTimer = -1;
    this.pendingResize = undefined;
    this.sentCols = 0;
    this.sentRows = 0;
  }

  onTerminalChanged(): void {
    this.onHostChanged();
    clearTimeout(this.flushTimer);
    this.flushTimer = -1;
    this.pendingOutput = '';
    this.killConfirmOpen = false;
    this.info = this.initialInfo?.id === this.terminalId ? this.initialInfo : null;
    this.tapGuardOpen = false;
    this.scrollOffset = 0;
    this.emulator.reset();
    this.redraw();
    void this.attachNow();
  }

  onPaletteChanged(): void {
    this.redraw();
  }

  onInfoChanged(): void {
    if (this.initialInfo !== null && this.initialInfo.id === this.terminalId) this.updateInfo(this.initialInfo);
  }

  private mapTerminalColor(raw: string): string {
    if (raw === TERMINAL_BG) return this.palette.terminalBg;
    if (raw === TERMINAL_FG) return this.palette.terminalFg;
    for (let i = 0; i < TERMINAL_ANSI_COLORS.length; i++) {
      if (raw === TERMINAL_ANSI_COLORS[i] && i < this.palette.terminalAnsi.length) {
        return this.palette.terminalAnsi[i];
      }
    }
    return raw;
  }

  private resolvedAgentName(): string {
    if (this.agentName.length > 0) return this.agentName;
    if ((this.info?.owner?.agentId ?? '').length > 0) return this.info!.owner!.agentId;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private resolvedHostName(): string {
    if (this.hostName.length > 0) return this.hostName;
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'the computer');
  }

  private formatStartedTime(createdAt: number): string {
    const d = new Date(createdAt);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
  }

  private sendInterrupt(): void {
    this.inputVersion++;
    this.sendInput('\x03', true);
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.onHostChanged();
    clearTimeout(this.flushTimer);
    this.unsubResize?.();
    this.unsubResize = undefined;
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  private copy() {
    return terminalDevicesCopy(this.language);
  }

  private agentHolds(): boolean {
    return this.info?.control?.kind === 'agent';
  }

  private userHoldsForAgent(): boolean {
    return this.info?.control?.kind === 'you';
  }

  private isEnded(): boolean {
    return this.info?.stale === true || this.info?.exitCode !== undefined;
  }

  private updateInfo(next: TerminalInfoFull): void {
    if ((this.info?.waiting === 'password') !== (next.waiting === 'password')) this.discardInput();
    this.info = next;
  }

  private handleHostEvent(ev: HostWireEvent): void {
    const parsed = parseTerminalWireEvent(ev.type, ev.raw);
    if (parsed === null) return;
    if (parsed.kind === 'terminal.allowed' && parsed.allowed === false) {
      if (!this.embedded) {
        this.store.showToast(this.copy().terminalTurnedOff);
        this.onClose();
      }
      return;
    }
    if (parsed.kind === 'terminals.restarted') {
      if (parsed.restartedIds?.includes(this.terminalId) && this.info !== null) {
        this.updateInfo({
          id: this.info.id,
          projectPath: this.info.projectPath,
          shell: this.info.shell,
          title: this.info.title,
          busy: false,
          createdAt: this.info.createdAt,
          stale: true,
        });
      }
      return;
    }
    if (parsed.id !== this.terminalId) return;
    if (parsed.kind === 'terminal.info' && parsed.info !== undefined) {
      this.updateInfo(parsed.info);
      if (parsed.info.control?.kind !== 'agent') this.tapGuardOpen = false;
      this.onInfoChange?.(parsed.info);
    } else if (parsed.kind === 'terminal.removed') {
      if (!this.embedded) this.onClose();
    } else if (parsed.kind === 'terminal.replay' && parsed.replay !== undefined) {
      this.take(this.output.replay(parsed.replay));
    } else if (parsed.kind === 'terminal.data' && parsed.data !== undefined) {
      this.take(this.output.data(parsed.data));
    }
  }

  private take(step: TerminalOutputStep | null): void {
    if (step === null) return;
    if (step.replay !== null) {
      this.dropPending();
      this.unackedChars = 0;
      this.emulator.reset();
      if (step.replay.length > 0) this.emulator.feed(step.replay);
      if (step.output.length > 0) this.writeChunkAndAck(step.output);
      this.redraw();
    } else if (step.output.length > 0) {
      this.pendingOutput += step.output;
      if (this.flushTimer === -1) {
        this.flushTimer = setTimeout((): void => this.flushOutput(), 16);
      }
    }
  }

  private dropPending(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = -1;
    this.pendingOutput = '';
  }

  private async attachNow(): Promise<void> {
    if (!this.sameServer()) return;
    const version = ++this.attachVersion;
    this.loading = true;
    this.errorText = '';
    this.dropPending();
    this.unackedChars = 0;
    const mark = this.output.attach();
    try {
      const replay = await this.store.terminalAttach(this.hostId, this.terminalId,
        (): void => this.output.answered(mark));
      if (version !== this.attachVersion) return;
      const step = this.output.attached(mark, replay);
      // The page went on to another terminal meanwhile.
      if (step === null) return;
      this.take(step);
      this.scheduleResize(true);
    } catch (err) {
      if (version !== this.attachVersion) return;
      const step = this.output.failed(mark);
      if (step === null) return;
      this.take(step);
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      if (version === this.attachVersion) this.loading = false;
    }
  }

  private flushOutput(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = -1;
    if (this.pendingOutput.length === 0) return;
    const chunk = this.pendingOutput;
    this.pendingOutput = '';
    this.writeChunkAndAck(chunk);
    this.redraw();
  }

  private writeChunkAndAck(chunk: string): void {
    this.emulator.feed(chunk);
    this.unackedChars += chunk.length;
    if (this.sameServer() && this.unackedChars >= TERMINAL_ACK_CHARS) {
      const ackCount = this.unackedChars;
      this.unackedChars = 0;
      void this.store.terminalAck(this.hostId, this.terminalId, ackCount);
    }
  }

  private sendInput(raw: string, interrupt: boolean = false): void {
    const version = this.inputVersion;
    const password = this.info?.waiting === 'password';
    const host = this.hostId;
    const terminal = this.terminalId;
    const current = (): boolean => version === this.inputVersion && host === this.hostId &&
      terminal === this.terminalId && password === (this.info?.waiting === 'password');
    const canSend = (): boolean => this.sameServer() && !this.disposed && current() && !this.locked && this.canInput() &&
      (interrupt || !this.agentHolds()) && !this.isEnded();
    if (raw.length === 0 || !canSend()) return;
    const send = async (): Promise<void> => {
      if (!canSend()) return;
      try {
        await this.store.terminalInput(host, terminal, raw, canSend);
      } catch (err) {
        if (!current()) return;
        if (terminalWriteUnconfirmed(err)) {
          this.inputVersion++;
          this.onWriteUnconfirmed?.();
        } else if (terminalWriteUnsent(err)) {
          this.inputVersion++;
          this.store.showToast(terminalPageText(this.language).notSent);
        }
      }
    };
    if (interrupt) {
      void send();
    } else {
      this.scrollOffset = 0;
      this.inputChain = this.inputChain.then(send);
    }
  }

  private submitDraft(sendEnter: boolean): void {
    if (!this.sameServer() || this.locked || !this.canInput()) return;
    const text = this.inputDraft;
    this.inputDraft = '';
    let payload = text;
    if (text.length === 1 && (this.ctrlActive || this.ctrlLocked || this.altActive)) {
      payload = applyTerminalModifiers(text, this.ctrlActive || this.ctrlLocked, this.altActive);
      if (!this.ctrlLocked) this.ctrlActive = false;
      this.altActive = false;
    }
    if (sendEnter) payload += '\r';
    this.sendInput(payload);
  }

  private cellWidth(): number {
    return CELL_W_VP * (this.fontSize / 12);
  }

  private cellHeight(): number {
    return CELL_H_VP * (this.fontSize / 12);
  }

  private scheduleResize(immediate: boolean): void {
    const cols = Math.max(20, Math.min(200, Math.floor((this.canvasWidthVp - 2 * PAD_X_VP) / this.cellWidth())));
    const rows = Math.max(8, Math.min(120, Math.floor((this.canvasHeightVp - 2 * PAD_Y_VP) / this.cellHeight())));
    this.emulator.resize(cols, rows);
    if (this.scrollOffset > this.emulator.scrollbackLength) {
      this.scrollOffset = this.emulator.scrollbackLength;
    }
    this.redraw();
    clearTimeout(this.resizeTimer);
    this.resizeTimer = -1;
    const previous = this.pendingResize;
    if (previous?.sending) {
      if (previous.cols === cols && previous.rows === rows) return;
      // The computer may already have applied this size, even without its reply.
      this.sentCols = 0;
      this.sentRows = 0;
    }
    if (cols === this.sentCols && rows === this.sentRows) {
      this.pendingResize = undefined;
      return;
    }
    this.pendingResize = {
      hostId: this.hostId, terminalId: this.terminalId, pairing: this.store.hostPairingKey(this.hostId),
      cols, rows, sending: false, resume: false,
    };
    if (immediate) void this.syncResize();
    else this.resizeTimer = setTimeout((): void => {
      this.resizeTimer = -1;
      void this.syncResize();
    }, 120);
  }

  private async syncResize(): Promise<void> {
    const size = this.pendingResize;
    if (!size || this.locked || this.resizeTimer !== -1) return;
    const current = (): boolean => this.sameServer() && this.pendingResize === size && size.hostId === this.hostId &&
      size.terminalId === this.terminalId && size.pairing === this.store.hostPairingKey(size.hostId);
    if (!current()) return;
    if (size.sending) {
      // Unlock may arrive before the queued write reports that it could not start.
      size.resume = true;
      return;
    }
    size.sending = true;
    size.resume = false;
    try {
      await this.store.terminalResize(size.hostId, size.terminalId, size.cols, size.rows,
        (): boolean => !this.locked && current());
      if (!current()) return;
      this.sentCols = size.cols;
      this.sentRows = size.rows;
      this.pendingResize = undefined;
    } catch {
      size.sending = false;
      if (size.resume && current()) void this.syncResize();
    }
  }

  private redraw(): void {
    if (!this.canvasReady) return;
    const ctx = this.ctx;
    const wPx = this.getUIContext().vp2px(this.canvasWidthVp);
    const hPx = this.getUIContext().vp2px(this.canvasHeightVp);
    const cellW = this.getUIContext().vp2px(this.cellWidth());
    const cellH = this.getUIContext().vp2px(this.cellHeight());
    const padX = this.getUIContext().vp2px(PAD_X_VP);
    const padY = this.getUIContext().vp2px(PAD_Y_VP);

    const termBg = this.palette.terminalBg;
    const termCursor = this.palette.terminalCursor;
    ctx.resetTransform();
    ctx.fillStyle = termBg;
    ctx.fillRect(0, 0, wPx, hPx);
    const fontPx = Math.round(this.getUIContext().vp2px(this.fontSize));
    ctx.font = `${fontPx}px ${themeCodeFontFamily()}, monospace`;
    ctx.textBaseline = 'top';

    for (let r = 0; r < this.emulator.rows; r++) {
      const cells = this.emulator.getViewportRow(r, this.scrollOffset);
      const y = padY + r * cellH;
      if (y > hPx) break;
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        const x = padX + c * cellW;
        if (x > wPx) break;
        const isCaret = this.scrollOffset === 0 && this.emulator.cursorVisible &&
          r === this.emulator.cursorRow && c === this.emulator.cursorCol;
        const mappedFg = this.mapTerminalColor(cell.fg);
        const mappedBg = this.mapTerminalColor(cell.bg);
        const bgColor = isCaret ? termCursor : (cell.inverse ? mappedFg : mappedBg);
        const fgColor = isCaret
          ? (termCursor === TERMINAL_CARET ? TERMINAL_CARET_TEXT : termBg)
          : (cell.inverse ? mappedBg : mappedFg);
        if (bgColor !== termBg) {
          ctx.fillStyle = bgColor;
          ctx.fillRect(x, y, cellW + 0.5, cellH);
        }
        if (cell.ch !== ' ') {
          ctx.fillStyle = fgColor;
          ctx.fillText(cell.ch, x, y + 1);
        }
      }
    }
  }

  private tapOutput(x: number, y: number): void {
    if (this.locked || this.loading || !this.canvasReady) return;
    const row = Math.floor((y - PAD_Y_VP) / this.cellHeight());
    const col = Math.floor((x - PAD_X_VP) / this.cellWidth());
    const url = this.emulator.webLinkAt(row, col, this.scrollOffset);
    if (url !== null) this.confirmLink(url);
    else if (this.agentHolds()) this.tapGuardOpen = true;
  }

  private confirmLink(url: string): void {
    const version = this.attachVersion;
    const host = this.hostId;
    const text = terminalPageText(this.language);
    // The terminal can itself be inside a sheet above the global link overlay.
    showAppAlert(this.getUIContext(), {
      title: text.openLink,
      message: url,
      primaryButton: { value: this.copy().cancel, action: (): void => {} },
      secondaryButton: {
        value: text.open,
        action: (): void => {
          openGuardedExternalLink(this.getUIContext().getHostContext(), url, this.language, {
            appLinkingOnly: false,
            onOpenFailed: (): void => this.store.showToast(terminalPageText(this.language).linkOpenFailed),
          });
        },
      },
    }, (): boolean => !this.locked && host === this.hostId && version === this.attachVersion,
      (): void => this.confirmLink(url));
  }

  private async handleTakeOver(): Promise<void> {
    if (!this.sameServer() || this.disposed || this.controlBusy) return;
    this.controlBusy = true;
    this.tapGuardOpen = false;
    try {
      await this.store.terminalTakeOver(this.hostId, this.terminalId);
    } catch (err) {
      if (this.disposed) return;
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleHandBack(): Promise<void> {
    if (!this.sameServer() || this.disposed || this.controlBusy) return;
    this.controlBusy = true;
    try {
      await this.store.terminalHandBack(this.hostId, this.terminalId);
    } catch (err) {
      if (this.disposed) return;
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.controlBusy = false;
    }
  }

  private async handleRestart(): Promise<void> {
    if (!this.sameServer() || this.disposed || this.locked || this.info?.id !== this.terminalId || !this.isEnded()) return;
    const version = this.attachVersion;
    try {
      const next = await this.store.terminalRestart(this.hostId, this.terminalId);
      if (version !== this.attachVersion || (next !== null && next.id !== this.terminalId)) return;
      if (next !== null) {
        this.updateInfo(next);
        this.onInfoChange?.(next);
      }
      await this.attachNow();
    } catch (err) {
      if (version !== this.attachVersion) return;
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async handleKill(): Promise<void> {
    if (!this.sameServer()) return;
    this.killConfirmOpen = false;
    try {
      await this.store.terminalKill(this.hostId, this.terminalId);
      this.onClose();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async handleRename(): Promise<void> {
    if (!this.sameServer()) return;
    this.renaming = false;
    try {
      const updated = await this.store.terminalRename(this.hostId, this.terminalId, this.renameText.trim());
      if (updated !== null) this.updateInfo(updated);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private terminalMenu(): MenuElement[] {
    if (!this.sameServer()) return [];
    const items: MenuElement[] = [{
      value: this.copy().rename,
      action: (): void => {
        this.renameText = this.info !== null ? terminalDisplayName(this.info) : '';
        this.renaming = true;
      },
    }];
    if (this.isEnded()) {
      items.push({ value: this.copy().restart, action: (): void => { void this.handleRestart(); } });
    }
    items.push({
      value: this.copy().killTerminal,
      action: (): void => {
        if (this.info?.id !== this.terminalId || terminalNeedsCloseConfirm(this.info)) this.killConfirmOpen = true;
        else void this.handleKill();
      },
    });
    return items;
  }

  @Builder
  private RenameSheetBuilder() {
    Column({ space: 14 }) {
      Text(this.copy().rename).fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      TextInput({ text: this.renameText }).fontSize(14).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).borderRadius(12).padding(12)
        .onChange((v: string): void => { this.renameText = v; });
      Row({ space: 10 }) {
        Button(this.copy().cancel).height(40).layoutWeight(1).fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle).borderRadius(12).onClick((): void => { this.renaming = false; });
        Button(this.copy().save).height(40).layoutWeight(1).fontWeight(600).fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control).borderRadius(12).onClick((): void => { void this.handleRename(); });
      }.width('100%');
    }.padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private KillConfirmBuilder() {
    TerminalKillConfirmSheet({
      language: this.language,
      isDark: this.isDark,
      onCancel: (): void => { this.killConfirmOpen = false; },
      onConfirm: (): void => { if (this.killConfirmOpen) void this.handleKill(); },
    });
  }

  build() {
    Column({ space: 0 }) {
      // Top bar (hidden when embedded in merged SurfacesPage)
      if (!this.embedded) {
        Row({ space: 10 }) {
          Row() { BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onClose() }); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '返回' : 'Back')
            .onClick((): void => this.onClose());

          Column({ space: 1 }) {
            Text(this.info !== null ? terminalDisplayName(this.info) : 'Terminal')
              .fontSize(15.5).fontWeight(600).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${this.info?.shell ?? 'shell'} · ${this.emulator.cols}×${this.emulator.rows}`)
              .fontSize(11).fontFamily(themeCodeFontFamily()).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);

          Row() { YuyuIcon({ icon: 'more', iconSize: 16, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
            .width(36).height(36).borderRadius(18).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '更多' : 'More')
            .enabled(this.sameServer()).bindMenu(this.terminalMenu());
        }
        .width('100%').padding({ left: 14, right: 14, top: 12, bottom: 10 }).backgroundColor(this.palette.app);
      }

      // Started-by strip when owned by an agent / reply
      if (this.info?.owner !== undefined) {
        Row({ space: 8 }) {
          if (this.info.busy && !this.isEnded()) {
            TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
          } else {
            YuyuIcon({ icon: 'terminal', iconSize: 13, tint: this.palette.ink3 });
          }
          Text(formatLiveCopy(
            formatLiveCopy(
              this.info.owner.fromReply === true ? this.copy().runFromReply : this.copy().startedByAgent,
              'agent',
              this.resolvedAgentName(),
            ),
            'time',
            this.formatStartedTime(this.info.createdAt),
          ))
            .fontSize(11.5)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.sameServer() && !this.locked && this.info.busy && !this.isEnded() && !this.agentHolds()) {
            Button(this.copy().stopTurn)
              .height(26)
              .fontSize(11.5)
              .fontWeight(600)
              .fontColor(this.palette.dangerStrong)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .borderRadius(999)
              .onClick((): void => this.sendInterrupt());
          }
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 6, bottom: 6 })
        .backgroundColor(this.palette.subtle)
        .alignItems(VerticalAlign.Center);
      }

      // Password strip when waiting === 'password' (fox-orange attention tint per g6-live)
      if (!this.locked && this.info?.waiting === 'password' && !this.agentHolds()) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'lock', iconSize: 15, tint: this.palette.att });
          Column({ space: 1 }) {
            Text(this.copy().passwordPrompt).fontSize(12.5).fontWeight(600).fontColor(this.palette.ink);
            Text(this.copy().passwordHint).fontSize(11).fontColor(this.palette.ink2);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 9, bottom: 9 })
        .backgroundColor(this.palette.attTint)
        .border({ width: { bottom: 0.5 }, color: this.palette.attRing });
      }

      // Main VT100 screen + EdgeLight + OperatorBar / Lock overlay
      Stack({ alignContent: Alignment.Bottom }) {
        Canvas(this.ctx)
          .width('100%')
          .height('100%')
          .backgroundColor(TERMINAL_BG)
          .blur(this.locked ? 9 : 0)
          .onReady((): void => {
            this.canvasReady = true;
            this.redraw();
          })
          .onAreaChange((_old: Area, next: Area): void => {
            const w = Number(next.width);
            const h = Number(next.height);
            if (w > 40 && h > 40 && (Math.abs(w - this.canvasWidthVp) > 2 || Math.abs(h - this.canvasHeightVp) > 2)) {
              this.canvasWidthVp = w;
              this.canvasHeightVp = h;
              this.scheduleResize(false);
            }
          })
          .onClick((event: ClickEvent): void => this.tapOutput(event.x, event.y))
          .gesture(
            PanGesture({ direction: PanDirection.Vertical })
              .onActionStart((): void => {
                this.panStartScrollOffset = this.scrollOffset;
              })
              .onActionUpdate((ev: GestureEvent): void => {
                const deltaLines = Math.round(ev.offsetY / this.cellHeight());
                const next = Math.max(0, Math.min(this.emulator.scrollbackLength, this.panStartScrollOffset + deltaLines));
                if (next !== this.scrollOffset) {
                  this.scrollOffset = next;
                  this.redraw();
                }
              }),
          );

        if (this.loading) {
          Column() { TurnDots({ phase: 'read', color: TERMINAL_FG, dotGridSize: 22 }); }
            .width('100%').height('100%').justifyContent(FlexAlign.Center);
        }

        // Agent-holding EdgeLight border
        if (this.agentHolds()) {
          Column()
            .width('100%').height('100%')
            .border({ width: 2.5, color: this.palette.fox })
            .hitTestBehavior(HitTestMode.None);
        }

        if (this.sameServer() && !this.locked && this.tapGuardOpen && this.agentHolds()) {
          Column() {
            SurfaceTapGuardBubble({
              title: formatLiveCopy(
                formatLiveCopy(this.copy().tapToTakeOverTitle, 'agent', this.resolvedAgentName()),
                'target',
                this.info !== null ? terminalDisplayName(this.info) : 'Terminal',
              ),
              detail: this.copy().takeOverToType,
              takeOverLabel: this.copy().takeOver,
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onDismiss: (): void => { this.tapGuardOpen = false; },
            });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .onClick((): void => { this.tapGuardOpen = false; });
        }

        // Unified Liquid Glass OperatorBar (separated Stop + Take over / Hand back)
        if (this.sameServer() && !this.locked && (this.agentHolds() || this.userHoldsForAgent())) {
          Column() {
            SurfaceOperatorCard({
              mode: this.agentHolds() ? 'agent' : 'you',
              title: this.agentHolds() ? this.copy().agentUsingTerminal : this.copy().youHaveTerminal,
              subtitle: this.agentHolds() ? this.copy().takeOverToType : this.copy().agentWaiting,
              stopLabel: this.copy().stopTurn,
              takeOverLabel: this.copy().takeOver,
              handBackLabel: this.copy().handBack,
              showStop: this.agentHolds() && !this.isEnded(),
              showTakeOver: this.agentHolds(),
              busy: this.controlBusy,
              palette: this.palette,
              isDark: this.isDark,
              onStop: (): void => this.sendInterrupt(),
              onTakeOver: (): void => { void this.handleTakeOver(); },
              onHandBack: (): void => { void this.handleHandBack(); },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .margin({ bottom: 14 });
        }

        // Exited / stale bar
        if (this.sameServer() && !this.locked && this.isEnded()) {
          Row({ space: 10 }) {
            Text(this.info?.stale === true
              ? this.copy().stoppedUnexpectedly
              : `${this.copy().exitedWithCode} ${this.info?.exitCode ?? 0}`)
              .fontSize(13).fontColor(this.info?.stale === true ? this.palette.danger : TERMINAL_FG)
              .layoutWeight(1);
            Button(this.copy().restart)
              .height(30).fontSize(12.5).fontWeight(600).fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control).borderRadius(999)
              .onClick((): void => { void this.handleRestart(); });
          }
          .width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 }).backgroundColor('#CC1B1B1F');
        }

        // TerminalLock overlay
        if (this.locked) {
          Column({ space: 12 }) {
            YuyuIcon({ icon: 'lock', iconSize: 28, tint: TERMINAL_FG });
            Text(this.copy().terminalLocked).fontSize(17).fontWeight(600).fontColor(TERMINAL_FG);
            Text(this.unlockError || this.copy().terminalLockedHint)
              .fontSize(13).fontColor(TERMINAL_FG).textAlign(TextAlign.Center);
            Button(this.copy().unlock)
              .height(38).fontSize(14).fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
              .onClick((): void => this.onUnlock());
          }
          .width('100%').height('100%').padding(32).justifyContent(FlexAlign.Center).backgroundColor('#99111214');
        }
      }
      .layoutWeight(1).width('100%');

      // Direct keyboard input bar + TerminalKeyBar (when editable)
      if (this.sameServer() && this.info?.id === this.terminalId && !this.agentHolds() && !this.isEnded() && !this.locked) {
        Row({ space: 8 }) {
          TextInput({ text: this.inputDraft, placeholder: this.copy().sendCommandPlaceholder })
            .placeholderColor(this.palette.faint)
            .type(this.info?.waiting === 'password' ? InputType.Password : InputType.Normal)
            .fontSize(13.5).fontFamily(themeCodeFontFamily()).fontColor(this.palette.ink)
            .backgroundColor(this.palette.card).borderRadius(10).padding({ left: 10, right: 10, top: 7, bottom: 7 })
            .layoutWeight(1)
            .onChange((val: string): void => { if (!this.locked) this.inputDraft = val; })
            .onSubmit((): void => this.submitDraft(true));
          Button('↵')
            .height(34).fontSize(15).fontWeight(600).fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control).borderRadius(10)
            .onClick((): void => this.submitDraft(true));
        }
        .width('100%').padding({ left: 8, right: 8, top: 6, bottom: 6 }).backgroundColor(this.palette.subtle);

        TerminalKeyBar({
          palette: this.palette,
          appCursorKeys: this.emulator.applicationCursorKeys,
          ctrlActive: $ctrlActive,
          ctrlLocked: $ctrlLocked,
          altActive: $altActive,
          onSendBytes: (data: string): void => this.sendInput(data),
        });
      }
      Column().width(0).height(0).bindSheet($$this.renaming, this.RenameSheetBuilder, { height: SheetSize.MEDIUM, showClose: false });
      Column().width(0).height(0).bindSheet($$this.killConfirmOpen, this.KillConfirmBuilder, { height: SheetSize.FIT_CONTENT, showClose: false });
    }
    .width('100%').height('100%').backgroundColor(TERMINAL_BG);
  }
}
