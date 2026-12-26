// Merged `Terminals & devices` surface (D4, 1:1 parity with hi-fi `g6-live` & iOS PR #222 `SurfacesPage.swift`):
// - Unified horizontal tab bar of Terminals + open Mobile Devices using 3x3 TurnDots for active agent states.
// - Pinned `+` button opening Add menu (`New terminal` + `Devices on <Host>`).
// - Per-tab context menus (`Rename`, `Reference in conversation`, `Stop <Agent> using it` via `terminals.revokeAccess`,
//   `Restart`, `Close terminal` / `Disconnect` / `Shut down`).
// - Hosts `TerminalPage(embedded: true)` or `DeviceViewerPage(embedded: true)` plus inline Device Picker.

import {
  resolveTerminalTabState,
  terminalDisplayName,
  terminalNeedsCloseConfirm,
} from '@yuyu/kit';
import type {
  MobileDeviceEnvironment,
  MobileDeviceInfo,
  SurfaceTabState,
  TerminalInfoFull,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { deviceOpenMatches, parseMobileDeviceWireEvent } from '../state/MobileDeviceProtocol';
import {
  buildTerminalsRevokeAccessParams,
  parseTerminalWireEvent,
} from '../state/TerminalProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { devicePreviewText } from '../yuyu/YuyuDeviceText';
import { terminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import type { TerminalDevicesCopy } from '../theme/TerminalDevicesStrings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  formatLiveCopy,
  SurfaceTabPill,
  TerminalKillConfirmSheet,
} from '../components/LiveSurfaceParts';
import { TurnDots } from '../components/TurnDots';
import { DeviceViewerPage } from './DeviceViewerPage';
import { TerminalPage } from './TerminalPage';
import { backSteps } from '../state/BackSteps';
import { BackArrow } from '../components/BackStep';

export type SurfacesFocusHint = 'auto' | 'terminal' | 'device';
type SelectedSurfaceKind = 'none' | 'terminal' | 'device' | 'picker';

let surfacesDeviceWatchSeq: number = 0;

function rawIdFromFullSession(fullSessionId: string): string {
  const idx = fullSessionId.indexOf('/');
  return idx >= 0 ? fullSessionId.slice(idx + 1) : fullSessionId;
}

@Component
export struct SurfacesPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onHostChanged') hostId: string = '';
  @Prop @Watch('onHostChanged') sessionId: string = '';
  @Prop initialDeviceId: string = '';
  @Prop projectPath: string = '';
  @Prop initialFocus: SurfacesFocusHint = 'auto';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;
  onReferenceInConversation?: (text: string) => void;

  @State @Watch('syncDeviceListWatch') private loading: boolean = true;
  @State private busy: boolean = false;
  @State private terminals: TerminalInfoFull[] = [];
  @State private devices: MobileDeviceInfo[] = [];
  @State private environment: MobileDeviceEnvironment | null = null;
  @State @Watch('syncDeviceListWatch') private selectedKind: SelectedSurfaceKind = 'none';
  @State private selectedId: string = '';
  @State @Watch('syncDeviceListWatch') private openingDeviceId: string = '';
  @State private renamingTerminalId: string = '';
  @State private renameDraft: string = '';
  @State private renameSheetOpen: boolean = false;
  @State private killConfirmTerminalId: string = '';
  @State private killConfirmOpen: boolean = false;
  @State @Watch('syncDeviceListWatch') private addSheetOpen: boolean = false;
  private deviceRevision: number = 0;
  private pageGeneration: number = 0;
  private deviceListWatchToken: string = '';
  private watchedHostId: string = '';
  private isOnScreen: boolean = false;
  private unsub: HostEventUnsubscribe | null = null;

  aboutToAppear(): void {
    surfacesDeviceWatchSeq += 1;
    this.deviceListWatchToken = `surfaces-device-list-${surfacesDeviceWatchSeq}`;
    this.isOnScreen = true;
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      this.handleHostEvent(ev);
    });
    this.syncDeviceListWatch('appear');
    void this.reloadAll(true);
  }

  aboutToDisappear(): void {
    this.pageGeneration++;
    this.isOnScreen = false;
    this.releaseDeviceListWatch();
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  onHostChanged(): void {
    if (!this.isOnScreen) return;
    this.pageGeneration++;
    this.devices = [];
    this.openingDeviceId = '';
    this.selectedKind = 'none';
    this.selectedId = '';
    this.syncDeviceListWatch('hostId');
    void this.reloadAll(true);
  }

  private watchesDeviceList(): boolean {
    if (this.addSheetOpen || this.openingDeviceId.length > 0) return true;
    if (this.loading) return this.initialFocus === 'device';
    return this.selectedKind === 'device' || this.selectedKind === 'picker' || this.selectedKind === 'none';
  }

  private releaseDeviceListWatch(): void {
    if (this.watchedHostId.length > 0 && this.deviceListWatchToken.length > 0) {
      this.store.releaseDeviceListWatch(this.watchedHostId, this.deviceListWatchToken);
      this.watchedHostId = '';
    }
  }

  syncDeviceListWatch(changedProperty?: string): void {
    const shouldWatch = this.isOnScreen && this.hostId.length > 0 && this.watchesDeviceList();
    if (!shouldWatch) {
      this.releaseDeviceListWatch();
      return;
    }
    if (this.watchedHostId.length > 0 && this.watchedHostId !== this.hostId) {
      this.releaseDeviceListWatch();
    }
    if (this.watchedHostId !== this.hostId) {
      this.watchedHostId = this.hostId;
      this.store.retainDeviceListWatch(this.hostId, this.deviceListWatchToken);
      if (!this.loading && changedProperty !== 'loading' && changedProperty !== 'appear' && changedProperty !== 'hostId') {
        void this.refreshDevicesList();
      }
    }
  }

  private async refreshDevicesList(): Promise<void> {
    const revision = ++this.deviceRevision;
    const targetHostId = this.hostId;
    if (targetHostId.length === 0) return;
    try {
      const list = await this.store.listMobileDevicesFull(targetHostId);
      if (revision === this.deviceRevision && this.isOnScreen && this.hostId === targetHostId) {
        this.devices = list;
      }
    } catch {
      // Ignore transient refresh failures; subsequent live events or manual refresh will resync.
    }
  }

  private copy(): TerminalDevicesCopy {
    return terminalDevicesCopy(this.language);
  }

  private rawSessionId(): string {
    return rawIdFromFullSession(this.sessionId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'Host');
  }

  private agentName(): string {
    const summary = this.sessionId.length > 0 ? this.store.findSession(this.sessionId) : undefined;
    if (summary !== undefined && summary.agentName.length > 0) return summary.agentName;
    return this.language === 'zh-CN' ? '智能体' : 'Agent';
  }

  private openDevices(): MobileDeviceInfo[] {
    const rawSid = this.rawSessionId();
    return this.devices.filter((d: MobileDeviceInfo): boolean => rawSid.length > 0 && d.sessionId === rawSid);
  }

  private availableToAddDevices(): MobileDeviceInfo[] {
    return this.devices.filter((d: MobileDeviceInfo): boolean => !d.sessionId);
  }

  private selectedTerminal(): TerminalInfoFull | null {
    if (this.selectedKind !== 'terminal') return null;
    return this.terminals.find((t: TerminalInfoFull): boolean => t.id === this.selectedId) ?? null;
  }

  private selectedDevice(): MobileDeviceInfo | null {
    if (this.selectedKind !== 'device') return null;
    if (this.selectedId === this.openingDeviceId) return null;
    return this.openDevices().find((d: MobileDeviceInfo): boolean => d.id === this.selectedId) ?? null;
  }

  private deviceTabState(d: MobileDeviceInfo, selected: boolean): SurfaceTabState {
    if (d.operator !== undefined) {
      return d.operator.user ? 'you' : 'agent';
    }
    return selected ? 'on' : 'plain';
  }

  private handleHostEvent(ev: HostWireEvent): void {
    const tEv = parseTerminalWireEvent(ev.type, ev.raw);
    if (tEv !== null) {
      if (tEv.kind === 'terminal.info' && tEv.info !== undefined) {
        const idx = this.terminals.findIndex((t: TerminalInfoFull): boolean => t.id === tEv.info!.id);
        if (idx >= 0) {
          const next = this.terminals.slice();
          next[idx] = tEv.info;
          this.terminals = next;
        } else {
          this.terminals = this.terminals.concat([tEv.info]);
        }
      } else if (tEv.kind === 'terminal.removed' && tEv.id !== undefined) {
        this.terminals = this.terminals.filter((t: TerminalInfoFull): boolean => t.id !== tEv.id);
        if (this.killConfirmTerminalId === tEv.id) {
          this.killConfirmOpen = false;
          this.killConfirmTerminalId = '';
        }
        if (this.selectedKind === 'terminal' && this.selectedId === tEv.id) {
          this.pickDefaultSelection();
        }
      } else if (tEv.kind === 'terminals.restarted') {
        void this.reloadAll(false);
      }
      return;
    }
    const dEv = parseMobileDeviceWireEvent(ev.type, ev.raw);
    if (dEv !== null) {
      if (dEv.kind === 'devices.changed' && dEv.devices !== undefined) {
        this.deviceRevision++;
        this.devices = dEv.devices;
        if (this.selectedKind === 'device' && this.selectedId !== this.openingDeviceId && !this.selectedDevice()) {
          this.selectedKind = 'picker';
          this.store.showToast(devicePreviewText(this.language).previewReleased);
        }
      } else if (dEv.kind === 'devices.restarted') {
        void this.refreshDevicesList();
      } else if (dEv.kind === 'device.opened' && dEv.deviceId !== undefined) {
        void this.reloadAll(false);
      }
    }
  }

  async reloadAll(applyInitialFocus: boolean): Promise<void> {
    if (this.hostId.length === 0) {
      this.loading = false;
      return;
    }
    if (applyInitialFocus) this.loading = true;
    const generation = this.pageGeneration;
    const revision = ++this.deviceRevision;
    try {
      const results = await Promise.all([
        this.store.listTerminalsFull(this.hostId, this.projectPath.length > 0 ? this.projectPath : undefined)
          .catch((): TerminalInfoFull[] => []),
        this.store.listMobileDevicesFull(this.hostId)
          .catch((): MobileDeviceInfo[] => []),
        this.store.fetchDevicesEnvironment(this.hostId)
          .catch((): MobileDeviceEnvironment | null => null),
      ]);
      if (generation !== this.pageGeneration) return;
      this.terminals = results[0];
      if (revision === this.deviceRevision) this.devices = results[1];
      this.environment = results[2];
      if (applyInitialFocus || this.selectedKind === 'none') {
        this.pickDefaultSelection();
      }
    } finally {
      if (generation === this.pageGeneration) this.loading = false;
    }
  }

  private pickDefaultSelection(): void {
    const openedDevs = this.openDevices();
    if (this.initialFocus === 'device') {
      const target = this.initialDeviceId.length > 0
        ? openedDevs.find((d: MobileDeviceInfo): boolean => d.id === this.initialDeviceId) : openedDevs[0];
      if (target) {
        this.selectedKind = 'device';
        this.selectedId = target.id;
      } else {
        if (this.initialDeviceId) this.store.showToast(devicePreviewText(this.language).refreshOwner);
        this.selectedKind = 'picker';
        this.selectedId = '';
      }
      return;
    }
    if (this.initialFocus === 'terminal') {
      if (this.terminals.length > 0) {
        this.selectedKind = 'terminal';
        this.selectedId = this.terminals[0].id;
        return;
      }
    }
    // Auto: prefer an agent-driven surface first, then first terminal, then first open device
    const activeTerm = this.terminals.find((t: TerminalInfoFull): boolean => t.control?.kind === 'agent');
    if (activeTerm !== undefined) {
      this.selectedKind = 'terminal';
      this.selectedId = activeTerm.id;
      return;
    }
    const activeDev = openedDevs.find((d: MobileDeviceInfo): boolean => d.operator !== undefined && !d.operator.user);
    if (activeDev !== undefined) {
      this.selectedKind = 'device';
      this.selectedId = activeDev.id;
      return;
    }
    if (this.terminals.length > 0) {
      this.selectedKind = 'terminal';
      this.selectedId = this.terminals[0].id;
    } else if (openedDevs.length > 0) {
      this.selectedKind = 'device';
      this.selectedId = openedDevs[0].id;
    } else {
      this.selectedKind = 'none';
      this.selectedId = '';
    }
  }

  private async createNewTerminal(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.addSheetOpen = false;
    try {
      const created = await this.store.terminalCreate(
        this.hostId,
        this.projectPath,
        80,
        24,
        this.rawSessionId().length > 0 ? this.rawSessionId() : undefined,
      );
      if (created !== null) {
        const exists = this.terminals.some((t: TerminalInfoFull): boolean => t.id === created.id);
        if (!exists) this.terminals = this.terminals.concat([created]);
        this.selectedKind = 'terminal';
        this.selectedId = created.id;
      }
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private async openDeviceSurface(device: MobileDeviceInfo): Promise<void> {
    const host = this.hostId;
    const session = this.rawSessionId();
    if (!session || !host || this.openingDeviceId || !this.isOnScreen || device.state === 'unavailable' ||
      (this.sessionId.includes('/') && !this.sessionId.startsWith(host + '/')) ||
      (device.sessionId && device.sessionId !== session)) return;
    const generation = this.pageGeneration;
    const revision = ++this.deviceRevision;
    this.openingDeviceId = device.id;
    this.addSheetOpen = false;
    try {
      const list = await this.store.listMobileDevicesFull(host);
      if (generation !== this.pageGeneration) return;
      if (revision === this.deviceRevision) this.devices = list;
      const current = this.devices.find((d: MobileDeviceInfo): boolean => d.id === device.id);
      if (!current || current.state === 'unavailable' || (current.sessionId && current.sessionId !== session)) {
        this.store.showToast(devicePreviewText(this.language).refreshOwner);
        return;
      }
      const opened = current.sessionId === session && current.state !== 'shutdown'
        ? current : await this.store.deviceOpen(host, device.id, session);
      if (generation !== this.pageGeneration) return;
      if (!opened || !deviceOpenMatches(current, opened, session, this.devices)) {
        this.store.showToast(devicePreviewText(this.language).refreshOwner);
        return;
      }
      this.deviceRevision++;
      this.devices = this.devices.filter((d: MobileDeviceInfo): boolean =>
        d.id !== device.id && d.id !== opened.id).concat([opened]);
      this.selectedId = opened.id;
      this.selectedKind = 'device';
    } catch (err) {
      if (generation === this.pageGeneration) this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === this.pageGeneration) this.openingDeviceId = '';
    }
  }

  private async revokeAgentTerminalAccess(term: TerminalInfoFull): Promise<void> {
    const rawSid = this.rawSessionId();
    if (rawSid.length === 0) return;
    try {
      await this.store.requestHost(
        this.hostId,
        'terminals.revokeAccess',
        buildTerminalsRevokeAccessParams(rawSid, term.id),
      );
      this.store.showToast(formatLiveCopy(this.copy().stopAgentUsingIt, 'agent', this.agentName()));
      await this.reloadAll(false);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private async submitRenameTerminal(): Promise<void> {
    const id = this.renamingTerminalId;
    const nextName = this.renameDraft.trim();
    this.renameSheetOpen = false;
    if (id.length === 0 || nextName.length === 0) return;
    try {
      const updated = await this.store.terminalRename(this.hostId, id, nextName);
      if (updated !== null) {
        this.terminals = this.terminals.map((t: TerminalInfoFull): TerminalInfoFull => (t.id === id ? updated : t));
      }
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private requestCloseTerminal(terminalId: string): void {
    const current = this.terminals.find((t: TerminalInfoFull): boolean => t.id === terminalId) ?? null;
    if (terminalNeedsCloseConfirm(current)) {
      this.killConfirmTerminalId = terminalId;
      this.killConfirmOpen = true;
    } else {
      void this.killTerminalNow(terminalId);
    }
  }

  private async confirmKillTerminal(): Promise<void> {
    await this.killTerminalNow(this.killConfirmTerminalId);
  }

  private async killTerminalNow(terminalId: string): Promise<void> {
    this.killConfirmOpen = false;
    this.killConfirmTerminalId = '';
    if (terminalId.length === 0) return;
    try {
      await this.store.terminalKill(this.hostId, terminalId);
      await this.reloadAll(false);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    }
  }

  private referenceSurface(label: string): void {
    const snippet = `@${label} `;
    if (this.onReferenceInConversation !== undefined) {
      this.onReferenceInConversation(snippet);
    } else if (this.sessionId.length > 0) {
      this.store.setDraft(this.sessionId, snippet);
      this.store.showToast(this.copy().referenceInConversation);
    }
  }

  private terminalTabMenu(term: TerminalInfoFull): MenuElement[] {
    const items: MenuElement[] = [
      {
        value: this.copy().rename,
        action: (): void => {
          this.renamingTerminalId = term.id;
          this.renameDraft = terminalDisplayName(term);
          this.renameSheetOpen = true;
        },
      },
      {
        value: this.copy().referenceInConversation,
        action: (): void => this.referenceSurface(`terminal:${terminalDisplayName(term)}`),
      },
    ];
    if (this.rawSessionId().length > 0 && (term.owner !== undefined || term.control?.kind === 'agent')) {
      items.push({
        value: formatLiveCopy(this.copy().stopAgentUsingIt, 'agent', this.agentName()),
        action: (): void => { void this.revokeAgentTerminalAccess(term); },
      });
    }
    items.push({
      value: this.copy().restart,
      action: (): void => {
        void this.store.terminalRestart(this.hostId, term.id).then((): void => { void this.reloadAll(false); });
      },
    });
    items.push({
      value: this.copy().killTerminal,
      action: (): void => {
        this.requestCloseTerminal(term.id);
      },
    });
    return items;
  }

  private deviceTabMenu(dev: MobileDeviceInfo): MenuElement[] {
    const items: MenuElement[] = [
      {
        value: this.copy().referenceInConversation,
        action: (): void => this.referenceSurface(`device:${dev.name}`),
      },
      {
        value: dev.bootedByHost
          ? `${this.copy().disconnect} (${this.copy().kettuStartedShutsDown})`
          : this.copy().disconnect,
        action: (): void => {
          void this.store.deviceClose(this.hostId, dev.id, this.rawSessionId(), false).then((): void => {
            if (this.selectedKind === 'device' && this.selectedId === dev.id) this.pickDefaultSelection();
            void this.reloadAll(false);
          });
        },
      },
    ];
    if (dev.kind !== 'physical' && dev.state !== 'shutdown') {
      items.push({
        value: this.copy().shutDown,
        action: (): void => {
          void this.store.deviceClose(this.hostId, dev.id, this.rawSessionId(), true).then((): void => {
            if (this.selectedKind === 'device' && this.selectedId === dev.id) this.pickDefaultSelection();
            void this.reloadAll(false);
          });
        },
      });
    }
    return items;
  }

  private deviceStateLabel(dev: MobileDeviceInfo): string {
    if (dev.state === 'booted') return this.copy().deviceRunning;
    if (dev.state === 'connected') return this.copy().deviceConnected;
    if (dev.state === 'booting') return this.copy().startingDevice;
    if (dev.state === 'unavailable') return this.copy().devicePlugIn;
    return this.copy().deviceShutdown;
  }

  @Builder
  private AddSurfaceSheet() {
    Column({ space: 14 }) {
      Text(this.copy().terminalsAndDevices)
        .fontSize(17)
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%');

      Row({ space: 10 }) {
        Row() { YuyuIcon({ icon: 'terminal', iconSize: 16, tint: this.palette.control }); }
          .width(34).height(34).borderRadius(10).backgroundColor(this.palette.controlTint)
          .justifyContent(FlexAlign.Center);
        Text(this.copy().newTerminal)
          .fontSize(14.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
        YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control });
      }
      .width('100%')
      .padding(12)
      .borderRadius(14)
      .backgroundColor(this.palette.subtle)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => { void this.createNewTerminal(); });

      Text(formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName()))
        .fontSize(12.5)
        .fontWeight(600)
        .fontColor(this.palette.ink3)
        .width('100%');

      if (this.availableToAddDevices().length === 0) {
        Text(this.copy().noOtherDevices)
          .fontSize(13.5)
          .fontColor(this.palette.ink3)
          .padding({ top: 6, bottom: 8 })
          .width('100%');
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.availableToAddDevices(), (dev: MobileDeviceInfo) => {
              this.DevicePickerRow(dev);
            }, (dev: MobileDeviceInfo): string => `${dev.id}:${dev.state}`);
          }.width('100%');
        }.constraintSize({ maxHeight: 280 }).width('100%');
      }
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private DevicePickerRow(dev: MobileDeviceInfo) {
    Row({ space: 10 }) {
      Row() { YuyuIcon({ icon: 'phone', iconSize: 16, tint: dev.state === 'unavailable' ? this.palette.disabled : this.palette.ink }); }
        .width(34).height(34).borderRadius(10).backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.lineSubtle })
        .justifyContent(FlexAlign.Center);
      Column({ space: 2 }) {
        Text(dev.name)
          .fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(dev.state === 'unavailable' ? this.palette.ink3 : this.palette.ink)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(`${dev.platform.toUpperCase()} · ${dev.kind}${dev.osVersion ? ' · ' + dev.osVersion : ''}`)
          .fontSize(11.5).fontColor(this.palette.ink3);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);

      Text(this.deviceStateLabel(dev))
        .fontSize(11.5)
        .fontWeight(FontWeight.Medium)
        .fontColor(dev.state === 'booted' || dev.state === 'connected' ? this.palette.ok : this.palette.ink3)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .backgroundColor(dev.state === 'booted' || dev.state === 'connected' ? this.palette.successTint : this.palette.card);
    }
    .width('100%')
    .padding(11)
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .opacity(dev.state === 'unavailable' ? 0.55 : 1)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (dev.state !== 'unavailable') {
        void this.openDeviceSurface(dev);
      }
    });
  }

  @Builder
  private RenameSheet() {
    Column({ space: 14 }) {
      Text(this.copy().rename).fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      TextInput({ text: this.renameDraft })
        .fontSize(14).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).borderRadius(12).padding(12)
        .onChange((v: string): void => { this.renameDraft = v; });
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(40).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { this.renameSheetOpen = false; });
        Button(this.copy().save)
          .height(40).layoutWeight(1).fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => { void this.submitRenameTerminal(); });
      }.width('100%');
    }.padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private KillConfirmSheet() {
    TerminalKillConfirmSheet({
      language: this.language,
      isDark: this.isDark,
      onCancel: (): void => {
        this.killConfirmOpen = false;
        this.killConfirmTerminalId = '';
      },
      onConfirm: (): void => { void this.confirmKillTerminal(); },
    });
  }

  build() {
    Column({ space: 0 }) {
      // Standalone header when pushed directly
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => { this.onClose?.(); });
          }
          Text(this.copy().terminalsAndDevices)
            .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Row() { YuyuIcon({ icon: 'refresh', iconSize: 15, tint: this.palette.ink2 }); }
            .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .onClick((): void => { void this.reloadAll(false); });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 8 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);
      }

      // Unified horizontal Terminals + Devices tab bar with pinned `+` button
      Row({ space: 8 }) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.terminals, (term: TerminalInfoFull) => {
              SurfaceTabPill({
                icon: 'terminal',
                title: terminalDisplayName(term),
                tabState: resolveTerminalTabState(term, this.selectedKind === 'terminal' && this.selectedId === term.id),
                selected: this.selectedKind === 'terminal' && this.selectedId === term.id,
                busy: term.busy && term.exitCode === undefined && term.stale !== true,
                palette: this.palette,
                isDark: this.isDark,
                onSelect: (): void => {
                  this.selectedKind = 'terminal';
                  this.selectedId = term.id;
                },
              });
            }, (term: TerminalInfoFull): string => `t:${term.id}:${term.control?.kind ?? ''}:${term.busy ? '1' : '0'}:${terminalDisplayName(term)}`);

            ForEach(this.openDevices(), (dev: MobileDeviceInfo) => {
              SurfaceTabPill({
                icon: 'phone',
                title: dev.name,
                tabState: this.deviceTabState(dev, this.selectedKind === 'device' && this.selectedId === dev.id),
                selected: this.selectedKind === 'device' && this.selectedId === dev.id,
                busy: this.openingDeviceId === dev.id || dev.state === 'booting',
                palette: this.palette,
                isDark: this.isDark,
                onSelect: (): void => {
                  this.selectedKind = 'device';
                  this.selectedId = dev.id;
                },
              });
            }, (dev: MobileDeviceInfo): string => `d:${dev.id}:${dev.state}:${dev.operator?.user ? 'u' : (dev.operator !== undefined ? 'a' : '')}`);
          }
          .padding({ left: 12, right: 6 });
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .layoutWeight(1);

        // Selected tab actions menu (when a terminal or device is active)
        if (this.selectedKind === 'terminal' && this.selectedTerminal() !== null) {
          Row() { Text('•••').fontSize(13).fontWeight(600).fontColor(this.palette.ink); }
            .width(34)
            .height(34)
            .borderRadius(17)
            .backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .bindMenu(this.terminalTabMenu(this.selectedTerminal()!));
        } else if (this.selectedKind === 'device' && this.selectedDevice() !== null) {
          Row() { Text('•••').fontSize(13).fontWeight(600).fontColor(this.palette.ink); }
            .width(34)
            .height(34)
            .borderRadius(17)
            .backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .bindMenu(this.deviceTabMenu(this.selectedDevice()!));
        }

        // Pinned Add (+) button
        Row() {
          if (this.busy) {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 13 });
          } else {
            YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.control });
          }
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(this.palette.controlTint)
        .justifyContent(FlexAlign.Center)
        .margin({ right: 12 })
        .onClick((): void => { this.addSheetOpen = true; });
      }
      .width('100%')
      .padding({ top: 6, bottom: 8 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      // Active surface body
      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.selectedKind === 'terminal' && this.selectedTerminal() !== null) {
        Column() {
          TerminalPage({
            store: this.store,
            hostId: this.hostId,
            terminalId: this.selectedTerminal()!.id,
            initialInfo: this.selectedTerminal(),
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            embedded: true,
            sessionId: this.rawSessionId(),
            agentName: this.agentName(),
            hostName: this.hostName(),
            onClose: (): void => {
              this.terminals = this.terminals.filter((t: TerminalInfoFull): boolean => t.id !== this.selectedId);
              this.pickDefaultSelection();
            },
            onInfoChange: (updated: TerminalInfoFull): void => {
              this.terminals = this.terminals.map((t: TerminalInfoFull): TerminalInfoFull => (t.id === updated.id ? updated : t));
            },
          });
        }.layoutWeight(1).width('100%');
      } else if (this.selectedKind === 'device' && this.selectedDevice() !== null) {
        Column() {
          DeviceViewerPage({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.rawSessionId(),
            fullSessionId: this.sessionId,
            initialDevice: this.selectedDevice()!,
            onStart: (device: MobileDeviceInfo): void => { void this.openDeviceSurface(device); },
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            embedded: true,
            hostName: this.hostName(),
            agentName: this.agentName(),
            environment: this.environment,
            onClose: (): void => {
              this.pickDefaultSelection();
              void this.reloadAll(false);
            },
            onDeviceChange: (updated: MobileDeviceInfo): void => {
              this.devices = this.devices.map((d: MobileDeviceInfo): MobileDeviceInfo => (d.id === updated.id ? updated : d));
            },
          });
        }.layoutWeight(1).width('100%');
      } else {
        // Empty / Device Picker state
        Scroll() {
          Column({ space: 14 }) {
            Column({ space: 8 }) {
              YuyuIcon({ icon: this.selectedKind === 'picker' ? 'phone' : 'terminal', iconSize: 28, tint: this.palette.faint });
              Text(this.selectedKind === 'picker'
                ? formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName())
                : this.copy().nothingOpenInSession)
                .fontSize(15).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
              if (this.selectedKind === 'picker') {
                Text(this.copy().deviceBootingHint)
                  .fontSize(12.5).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
              }
              Button(this.copy().newTerminal)
                .height(38).fontSize(13.5).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                .margin({ top: 4 })
                .onClick((): void => { void this.createNewTerminal(); });
            }
            .width('100%')
            .padding({ top: 16, bottom: 8 })
            .alignItems(HorizontalAlign.Center);

            if (this.devices.length > 0) {
              Column({ space: 8 }) {
                Text(formatLiveCopy(this.copy().devicesOnHost, 'host', this.hostName()))
                  .fontSize(12.5).fontWeight(600).fontColor(this.palette.ink3).width('100%');
                ForEach(this.devices, (dev: MobileDeviceInfo) => {
                  this.DevicePickerRow(dev);
                }, (dev: MobileDeviceInfo): string => `pick:${dev.id}:${dev.state}`);
              }.width('100%');
            }
          }
          .width('100%')
          .padding(16);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%')
        .backgroundColor(this.palette.desk);
      }
      Column().width(0).height(0).bindSheet($$this.addSheetOpen, this.AddSurfaceSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.MEDIUM, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.renameSheetOpen, this.RenameSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT, showClose: false,
      });
      Column().width(0).height(0).bindSheet($$this.killConfirmOpen, this.KillConfirmSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.FIT_CONTENT, showClose: false,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
