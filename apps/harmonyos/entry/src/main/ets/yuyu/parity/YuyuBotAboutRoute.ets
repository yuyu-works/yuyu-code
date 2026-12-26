import { initialAccountState } from '@yuyu/kit';
import type { AccountViewState, BotSettingsTab, BotView } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { parseBotSpaceList, parseBotView, parseBotWorkspaceList } from '../../state/BotProtocol';
import type { HostWireEvent } from '../../state/LiveSessions';
import { parseRoutineList } from '../../state/RoutineProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import type { BotAboutPanel, BotAboutRead, BotAboutRow } from './YuyuBotAboutModel';
import { YuyuBotAboutPage } from './YuyuBotAboutPage';

interface BotParams { botId: string; }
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
  onRefresh: (hostId: string, botId: string) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onDispatch: (hostId: string, botId: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, panel: BotAboutPanel) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab, row: BotAboutRow) => void = () => {};
  onOpenHub: (hostId: string, botId: string) => void = () => {};
  onOpenPausedCalls: (hostId: string, botId: string) => void = () => {};
  onSetPaused: (hostId: string, botId: string, paused: boolean) => void = () => {};

  @State private readings: BotAboutRead[] = [];
  private stopConnections?: () => void;
  private stopEvents?: () => void;
  private attempt: number = 0;
  private targetKey: string = '';
  private seen?: BotView;
  private pending: Set<() => void> = new Set();

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((id: string): void => {
      if (!id || id === this.hostId) this.sync();
    });
    this.stopEvents = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id === this.hostId && (event.type === 'bot.changed' || event.type === 'bot.removed')) this.sync();
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopEvents?.();
    this.stopConnections = undefined;
    this.stopEvents = undefined;
    this.targetKey = '';
    this.cancel();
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
    if (!this.stopConnections) return;
    if (this.targetKey !== this.target()) {
      this.start(false);
      return;
    }
    // Bot change/removal events are applied to AppStore before the page sees them.
    const bot = this.store.botById(this.hostId, this.botId);
    if (this.seen === bot) return;
    this.seen = bot;
    if (!bot) {
      this.cancel();
      this.readings = [{ hostId: this.hostId, botId: this.botId, phase: 'ready', bot: null }];
    } else if (this.readings[0]?.bot !== undefined || this.readings[0]?.phase !== 'ready') {
      this.start(false);
    }
  }

  private start(refresh: boolean): void {
    this.cancel();
    this.targetKey = this.target();
    const hostId = this.hostId;
    const botId = this.botId;
    this.seen = this.store.botById(hostId, botId);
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
    await Promise.all([this.files(next, params, read), this.routines(next, read)]);
    if (!valid()) return;
    if (next.phase === 'reading') next.phase = 'ready';
    this.readings = [next];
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

  build() {
    YuyuBotAboutPage({
      store: this.store, hostId: this.hostId, botId: this.botId, readings: this.readings, palette: this.palette,
      language: this.language, textSizeIndex: this.textSizeIndex, isDark: this.isDark, reduceMotion: this.reduceMotion,
      topInset: this.topInset, bottomInset: this.bottomInset, onLeave: this.onLeave, onNewChat: this.onNewChat,
      onDispatch: this.onDispatch, onOpenPanel: this.onOpenPanel, onOpenSettings: this.onOpenSettings,
      onOpenHub: this.onOpenHub, onOpenPausedCalls: this.onOpenPausedCalls, onSetPaused: this.onSetPaused,
      onRefresh: (host: string, bot: string): void => {
        if (!this.stopConnections || host !== this.hostId || bot !== this.botId) return;
        this.start(true);
        this.onRefresh(host, bot);
      },
    });
  }
}
