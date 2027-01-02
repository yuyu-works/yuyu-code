import { initialAccountState } from '@yuyu/kit';
import type { AccountViewState, BotSettingsTab, BotView } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { buildBotSpendParams, parseBotMemoryProposals, parseBotSpaceList, parseBotSpend, parseBotView, parseBotWorkspaceList } from '../../state/BotProtocol';
import type { BotSpendRequestParams } from '../../state/BotProtocol';
import type { HostWireEvent } from '../../state/LiveSessions';
import { parseRoutineList } from '../../state/RoutineProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { BotAboutActions } from './YuyuBotAboutActions';
import { BotSpendPoller, hostOffersBotSpend, subscribeBotSpendForeground, todayBotSpendRange } from './YuyuBotAboutModel';
import type { BotAboutPanel, BotAboutRead, BotAboutRow, BotSpend, BotSpendDaySpan, BotSpendPollHost } from './YuyuBotAboutModel';
import { YuyuBotAboutPage } from './YuyuBotAboutPage';

interface BotParams { botId: string; }
interface RemovedBot { botId?: string; }
interface BotReadError { code?: string; }
interface BotSpaceReply { notes?: Object[]; inbox?: Object[]; temp?: Object[]; entries?: Object[]; }
interface RoutineReply { routines?: Object[]; }

function unavailable(error: Error): boolean {
  const code = (error as BotReadError).code;
  return code === 'unknown_method' || code === 'method_not_found' ||
    error.message.includes('unknown_method') || error.message.includes('method_not_found');
}

@Component
export struct YuyuBotAboutRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @Prop @Watch('sync') hostId: string = '';
  @Prop @Watch('sync') botId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  onLeave: () => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onDispatch: (hostId: string, botId: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, panel: BotAboutPanel) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab, row: BotAboutRow) => void = () => {};
  onOpenHub: (hostId: string, botId: string) => void = () => {};
  onOpenPausedCalls: (hostId: string, botId: string) => void = () => {};

  @State private readings: BotAboutRead[] = [];
  @State private spend: BotSpend | undefined = undefined;
  private stopConnections?: () => void;
  private stopEvents?: () => void;
  private stopForeground?: () => void;
  @State private actionEpoch: number = 0;
  private actions: BotAboutActions = new BotAboutActions();
  private spendPoller: BotSpendPoller | undefined = undefined;
  private spendTargetKey: string = '';
  private selecting: boolean = false;
  private attempt: number = 0;
  private targetKey: string = '';
  private seen?: BotView;
  private pending: Set<() => void> = new Set();

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((id: string): void => {
      if (!id || id === this.hostId) this.sync();
    });
    this.stopEvents = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id !== this.hostId || this.selecting) return;
      if (event.type === 'bot.removed' && (event.raw as RemovedBot)?.botId === this.botId) this.removed();
      else if (event.type === 'bot.changed' || event.type === 'bot.removed') this.sync();
    });
    this.stopForeground = subscribeBotSpendForeground(this.store, (foreground: boolean): void => {
      if (this.stopConnections !== undefined && !this.selecting) {
        this.spendPoller?.onForegroundChange(foreground);
      }
    });
    this.resetActions();
    this.start(false);
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopEvents?.();
    this.stopForeground?.();
    this.stopConnections = undefined;
    this.stopEvents = undefined;
    this.stopForeground = undefined;
    this.targetKey = '';
    this.spendTargetKey = '';
    this.selecting = false;
    this.spendPoller?.stop();
    this.spendPoller = undefined;
    this.actions.dispose();
    this.cancel();
  }

  private spendTarget(): string {
    return JSON.stringify([this.hostId, this.botId, accountSession.sessionGeneration]);
  }

  // ArkUI updates both props in one render but invokes their watchers separately.
  private selectionChanged(): void {
    if (!this.stopConnections || this.selecting) return;
    this.selecting = true;
    this.cancel();
    const nextSpendTarget = this.spendTarget();
    if (this.spendTargetKey !== nextSpendTarget) {
      this.spendPoller?.stop();
      this.spend = undefined;
      this.spendTargetKey = '';
    } else {
      this.spendPoller?.onConnectionChange();
    }
    this.readings = [];
    const attempt = this.attempt;
    void Promise.resolve().then((): void => {
      if (!this.stopConnections || attempt !== this.attempt) return;
      this.selecting = false;
      this.resetActions();
      this.start(false);
    });
  }

  private resetActions(): void {
    this.actionEpoch++;
    this.actions.dispose();
    this.actions = new BotAboutActions();
  }

  private removed(): void {
    this.resetActions();
    this.cancel();
    this.spendPoller?.stop();
    this.spend = undefined;
    this.spendTargetKey = '';
    this.seen = undefined;
    this.readings = [{ hostId: this.hostId, botId: this.botId, phase: 'ready', bot: null }];
  }

  private cancel(): void {
    this.attempt++;
    this.pending.forEach((stop: () => void): void => stop());
    this.pending.clear();
  }

  private target(): string {
    return JSON.stringify([this.hostId, this.botId, accountSession.sessionGeneration,
      this.store.hostConnectionGeneration(this.hostId), this.store.isHostConnected(this.hostId)]);
  }

  private sync(): void {
    if (!this.stopConnections || this.selecting) return;
    if (this.targetKey !== this.target()) {
      this.selectionChanged();
      return;
    }
    // Bot change/removal events are applied to AppStore before the page sees them.
    const bot = this.store.botById(this.hostId, this.botId);
    if (this.seen === bot) return;
    this.seen = bot;
    if (!bot) {
      this.removed();
    } else if (this.readings[0]?.bot !== undefined || this.readings[0]?.phase !== 'ready') {
      this.start(false);
    }
  }

  private syncSpendPolling(refresh: boolean): void {
    if (!this.stopConnections || this.selecting) return;
    if (this.spendPoller === undefined) {
      const host: BotSpendPollHost = {
        isConnected: (id: string): boolean => this.store.isHostConnected(id),
        supportsSpend: (id: string): boolean => hostOffersBotSpend(this.store, id),
        inForeground: (): boolean => this.stopConnections !== undefined && this.store.inForeground !== false,
        scopeKey: (_id: string): string => String(accountSession.sessionGeneration),
        daySpan: (nowMs: number): BotSpendDaySpan => todayBotSpendRange(nowMs),
        fetchSpend: async (
          hostId: string,
          botId: string,
          from: number,
          to: number,
          onCancel: (cancel: () => void) => void,
          valid: () => boolean,
        ): Promise<BotSpend | undefined> => {
          const params: BotSpendRequestParams = buildBotSpendParams(botId, from, to);
          const raw = await this.store.requestHost(hostId, 'bots.spend', params, onCancel, valid);
          return parseBotSpend(raw);
        },
        onSpendChange: (next: BotSpend | undefined): void => {
          if (this.stopConnections !== undefined) this.spend = next;
        },
      };
      this.spendPoller = new BotSpendPoller(host);
    }
    this.spendTargetKey = this.spendTarget();
    this.spendPoller.start(this.hostId, this.botId);
    if (refresh) this.spendPoller.refresh();
  }

  private start(refresh: boolean): void {
    this.cancel();
    this.targetKey = this.target();
    const hostId = this.hostId;
    const botId = this.botId;
    this.seen = this.store.botById(hostId, botId);
    this.syncSpendPolling(refresh);
    if (!hostId || !botId || !this.store.isHostConnected(hostId)) {
      this.readings = [];
      return;
    }
    const attempt = this.attempt;
    const valid = (): boolean => attempt === this.attempt && this.targetKey === this.target();
    const read = async (method: string, params: Object | null): Promise<Object | null> => {
      if (!valid()) throw new Error('Cancelled');
      let stop: (() => void) | undefined;
      try {
        return await this.store.requestHost(hostId, method, params, (cancel: () => void): void => {
          this.pending.add(cancel);
          stop = cancel;
        }, valid);
      } finally {
        if (stop) this.pending.delete(stop);
      }
    };
    const next: BotAboutRead = { hostId, botId, phase: 'reading', missing: [] };
    this.readings = [{ hostId, botId, phase: 'reading' }];
    void this.load(next, refresh, read, valid);
  }

  private async load(next: BotAboutRead, refresh: boolean,
    read: (method: string, params: Object | null) => Promise<Object | null>, valid: () => boolean): Promise<void> {
    const hostId = next.hostId;
    const botId = this.botId;
    const params: BotParams = { botId };
    if (!this.seen || refresh) {
      try {
        const reply = await read('bots.get', params);
        if (!valid()) return;
        const bot = parseBotView(reply, hostId);
        if (reply !== null && bot?.id !== botId) throw new Error('Invalid Bot');
        next.bot = bot ?? null;
      } catch (error) {
        if (!valid()) return;
        if (unavailable(error as Error)) next.missing!.push('bots.get');
        else next.phase = 'failed';
      }
    }
    if (next.bot === null || (!this.seen && !next.bot)) {
      if (next.phase !== 'failed') next.phase = next.missing!.length ? 'unsupported' : 'ready';
      if (valid()) this.readings = [next];
      return;
    }
    await Promise.all([this.files(next, params, read), this.routines(next, read), this.reviews(next, params, read)]);
    if (!valid()) return;
    if (next.phase === 'reading') next.phase = 'ready';
    this.readings = [next];
  }

  private async reviews(next: BotAboutRead, params: BotParams,
    read: (method: string, params: Object | null) => Promise<Object | null>): Promise<void> {
    try {
      const reply = await read('bots.memoryProposals', params);
      if (!Array.isArray(reply)) throw new Error('Invalid proposals');
      const proposals = parseBotMemoryProposals(reply);
      if (proposals.length !== reply.length) throw new Error('Invalid proposal');
      next.reviews = proposals.length;
    } catch (error) {
      next.reviewsFailed = true;
      if (unavailable(error as Error)) next.missing!.push('bots.memoryProposals');
      else next.phase = 'failed';
    }
  }

  private async files(next: BotAboutRead, params: Object,
    read: (method: string, params: Object | null) => Promise<Object | null>): Promise<void> {
    const id = this.botId;
    try {
      const reply = await read('bots.spaceList', params) as BotSpaceReply;
      if (!Array.isArray(reply?.notes) || !Array.isArray(reply.inbox) || !Array.isArray(reply.temp)) {
        throw new Error('Invalid space');
      }
      next.space = parseBotSpaceList(reply, id);
    } catch (error) {
      if (!unavailable(error as Error)) { next.phase = 'failed'; return; }
      try {
        const reply = await read('bots.workspaceList', params) as BotSpaceReply;
        if (!Array.isArray(reply?.entries)) throw new Error('Invalid workspace');
        const old = parseBotWorkspaceList(reply, id);
        next.space = { botId: old.botId, displayPath: old.displayPath, totalBytes: old.totalBytes,
          notes: old.entries, inbox: [], temp: [] };
      } catch (legacyError) {
        if (unavailable(legacyError as Error)) next.missing!.push('bots.spaceList');
        else next.phase = 'failed';
      }
    }
    if (next.space && next.space.botId !== id) { next.space = undefined; next.phase = 'failed'; }
  }

  private async routines(next: BotAboutRead,
    read: (method: string, params: Object | null) => Promise<Object | null>): Promise<void> {
    if (this.store.routinesLoadedByHost[next.hostId] && !this.store.routinesErrorByHost[next.hostId]) return;
    try {
      const reply = await read('routines.list', null) as RoutineReply;
      const list = parseRoutineList(reply, next.hostId);
      if (!Array.isArray(reply?.routines) || list.problem) throw new Error('Invalid schedules');
      next.routines = list.routines;
    } catch (error) {
      if (unavailable(error as Error)) next.missing!.push('routines.list');
      else next.phase = 'failed';
    }
  }

  private actionBot(hostId: string, botId: string): BotView | undefined {
    if (!this.stopConnections || this.selecting || this.hostId !== hostId || this.botId !== botId ||
      this.targetKey !== this.target() || !this.store.isHostConnected(hostId) ||
      !this.store.hosts.some(host => host.id === hostId)) return undefined;
    const read = this.readings[0];
    if (!read || read.hostId !== hostId || read.botId !== botId || read.bot === null) return undefined;
    const live = this.store.botById(hostId, botId);
    // A fresh bots.get may be the only source, until a change arrives from the computer.
    return live !== this.seen ? live : read.bot ?? live;
  }

  private act(hostId: string, botId: string, pause?: boolean): void {
    const bot = this.actionBot(hostId, botId);
    if (!bot || (pause !== undefined && pause === bot.paused)) return;
    const actions = this.actions;
    const created = bot.createdAt;
    const paused = bot.paused;
    const name = bot.name;
    const current = (): boolean => {
      const live = this.actionBot(hostId, botId);
      return this.actions === actions && !!live && live.createdAt === created && (pause === undefined || live.paused === paused) &&
        (pause !== true || live.name === name);
    };
    if (pause === undefined) actions.newChat(this.store, this.language, bot, current, this.onOpenChat);
    else actions.pause(this.getUIContext(), this.store, this.language, bot, pause, current);
  }

  build() {
    YuyuBotAboutPage({
      store: this.store, hostId: this.hostId, botId: this.botId, readings: this.readings, spend: this.spend, palette: this.palette,
      language: this.language, textSizeIndex: this.textSizeIndex, isDark: this.isDark, reduceMotion: this.reduceMotion,
      topInset: this.topInset, bottomInset: this.bottomInset, onLeave: this.onLeave, actionEpoch: this.actionEpoch,
      onNewChat: (host: string, bot: string): void => this.act(host, bot),
      onDispatch: (host: string, bot: string): void => {
        const live = this.actionBot(host, bot);
        if (live && !live.paused) this.onDispatch(host, bot);
      },
      onOpenPanel: this.onOpenPanel, onOpenSettings: this.onOpenSettings,
      onOpenHub: this.onOpenHub, onOpenPausedCalls: this.onOpenPausedCalls,
      onSetPaused: (host: string, bot: string, paused: boolean): void => this.act(host, bot, paused),
      onRefresh: (host: string, bot: string): void => {
        if (!this.stopConnections || this.selecting || host !== this.hostId || bot !== this.botId ||
          this.targetKey !== this.target()) return;
        this.start(true);
      },
    });
  }
}
