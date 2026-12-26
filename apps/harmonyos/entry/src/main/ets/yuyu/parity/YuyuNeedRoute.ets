import {
  AccountViewState, applyAgentInboxList, buildAgentInboxListParams, initialAccountState,
  isUnsupportedAgentInboxRpcError, parseAgentInboxListResult,
} from '@yuyu/kit';
import type { AgentInboxStoreState } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import type { NeedItem } from '../../state/RequestStore';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import type { NeedRead } from './YuyuNeedModel';
import { LegacyOverview, YuyuNeedPage } from './YuyuNeedPage';

interface InboxSource {
  id: string;
  connection: string;
  phase: 'reading' | 'failed' | 'ready';
  missing: string[];
  request: number;
  cancel?: () => void;
}

function unsupportedInbox(error: Error): boolean {
  const code = error instanceof HostCallError ? error.code : error.message;
  return isUnsupportedAgentInboxRpcError(code, error.message);
}

// An event or a newer store refresh can overtake a list. Only compare the computer that answered.
function changedInbox(before: AgentInboxStoreState, after: AgentInboxStoreState, id: string): boolean {
  if (before === after) return false;
  if (before.loadedHosts[id] !== after.loadedHosts[id]) return true;
  for (const key of Object.keys(before.byKey)) {
    if (before.byKey[key].hostId === id && before.byKey[key] !== after.byKey[key]) return true;
  }
  return Object.keys(after.byKey).some(key => after.byKey[key].hostId === id && !before.byKey[key]);
}

@Component
export struct YuyuNeedRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  @BuilderParam requestCard?: (item: NeedItem) => void;

  onLeave: () => void = () => {};
  onOpenTeam: (teamId: string, requestId: string) => void = () => {};
  // RequestSheet.initialItemId takes the complete NeedItem id, including the session.
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onBatch: (items: NeedItem[], allow: boolean) => void = () => {};
  onOpenMessage: (hostId: string, messageId: string) => void = () => {};
  onOpenDelivery: (hostId: string, reviewKey: string) => void = () => {};
  onOpenJob: (hostId: string, jobId: string) => void = () => {};
  onOpenDone: (hostId: string, entryKey: string) => void = () => {};
  onOpenLegacy: (target: LegacyOverview) => void = () => {};
  // Only the caller that performed the write can report that the method is unavailable.
  onMarkAllRead: (hostIds: string[], unsupported: (hostId: string) => void) => void = () => {};

  @State private readings: NeedRead[] = [];
  private sources: Map<string, InboxSource> = new Map();
  private stop?: () => void;
  private generation: number = 0;

  aboutToAppear(): void {
    this.stop = this.store.onHostConnectionChange(() => this.sync());
    this.sync();
  }

  aboutToDisappear(): void {
    this.stop?.();
    this.stop = undefined;
    this.sources.forEach(source => this.drop(source));
    this.readings = [];
  }

  private connection(id: string): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.store.hostConnectionGeneration(id), this.store.isHostConnected(id)]);
  }

  private drop(source: InboxSource): void {
    this.sources.delete(source.id);
    source.cancel?.();
  }

  private sync(): void {
    if (!this.stop) return;
    const store = this.store;
    this.sources.forEach(source => {
      if (!store.hosts.some(h => h.id === source.id) ||
        source.connection !== this.connection(source.id)) this.drop(source);
    });
    for (const host of store.hosts) {
      const id = host.id;
      if (this.sources.has(id)) continue;
      const source: InboxSource = {
        id, connection: this.connection(id), missing: [], request: 0,
        phase: store.agentInboxState.loadedHosts[id] ? 'ready' : 'reading',
      };
      this.sources.set(id, source);
      if (source.phase === 'reading' && store.isHostConnected(id)) void this.read(source);
    }
    this.publish();
  }

  private publish(): void {
    // AppStore owns the wire subscription for agentInbox.changed and the pending request/snapshot fallback.
    const items = this.store.globalNeedItems();
    const next: NeedRead[] = [];
    this.sources.forEach(source => {
      let phase = source.phase;
      const missing = source.missing.slice();
      for (const item of items) {
        if (item.hostId !== source.id || !item.sessionId || item.request) continue;
        const ask = this.store.pendingAsksBySession[item.sessionId];
        const failure = ask?.failure ?? '';
        if (failure.includes('sessions.requests') && (failure.includes('unknown_method') ||
          failure.includes('method_not_found') || isUnsupportedAgentInboxRpcError('', failure))) {
          if (!missing.includes('sessions.requests')) missing.push('sessions.requests');
        } else if (failure) phase = 'failed';
        else if (ask?.loading && phase === 'ready') phase = 'reading';
      }
      next.push({ hostId: source.id, phase, missing });
    });
    if (JSON.stringify(next) !== JSON.stringify(this.readings)) this.readings = next;
  }

  private async read(source: InboxSource): Promise<void> {
    const id = source.id;
    const store = this.store;
    const request = ++this.generation;
    source.request = request;
    source.phase = 'reading';
    const before = store.agentInboxState;
    const current = (): boolean => this.sources.get(id)?.request === request &&
      this.connection(id) === source.connection;
    let result: Object | null = null;
    let unsupported = false;
    try {
      result = await store.requestHost(id, 'agentInbox.list', buildAgentInboxListParams('all'),
        cancel => { source.cancel = cancel; }, current);
    } catch (error) {
      unsupported = unsupportedInbox(error as Error);
    }
    if (!current()) return;
    source.request = 0;
    source.cancel = undefined;
    if (unsupported) {
      source.missing = ['agentInbox.list', 'agentInbox.markAllRead'];
      source.phase = 'ready';
    } else if (changedInbox(before, store.agentInboxState, id)) {
      source.phase = store.agentInboxState.loadedHosts[id] ? 'ready' : 'failed';
    } else {
      const rows = Array.isArray(result) ? result : (result as Record<string, Object> | null)?.['items'];
      const items = parseAgentInboxListResult(result);
      if (!Array.isArray(rows) || rows.length !== items.length) {
        source.phase = 'failed';
      } else {
        source.phase = 'ready';
        // Publish only a validated read. No inbox action or optimistic answer is issued here.
        store.agentInboxState = applyAgentInboxList(store.agentInboxState, id, items);
        store.agentInboxRevision++;
      }
    }
    this.publish();
  }

  private refresh(hostId: string = ''): void {
    if (!this.stop) return;
    if (!hostId && (this.store.hostsUnread || this.store.unreadableHostIds.length)) void this.store.restoreHosts();
    const sessions: string[] = [];
    const items = this.store.globalNeedItems();
    this.sources.forEach(source => {
      const id = source.id;
      if ((hostId && hostId !== id) || !this.store.isHostConnected(id)) return;
      if (source.request === 0 && !source.missing.includes('agentInbox.list') &&
        (!hostId || source.phase === 'failed')) void this.read(source);
      for (const item of items) {
        if (item.hostId !== id || !item.sessionId || item.request || sessions.includes(item.sessionId)) continue;
        const ask = this.store.pendingAsksBySession[item.sessionId];
        if (!ask?.loading && (!hostId || ask?.failure)) sessions.push(item.sessionId);
      }
    });
    if (sessions.length) this.store.refreshPendingAsks(sessions);
    this.publish();
  }

  private markAll(ids: string[]): void {
    const sent = ids.map(id => this.sources.get(id));
    this.onMarkAllRead(ids, (id: string) => {
      const source = this.sources.get(id);
      if (!source || !sent.includes(source) || source.connection !== this.connection(id) ||
        source.missing.includes('agentInbox.markAllRead')) return;
      source.missing.push('agentInbox.markAllRead');
      this.publish();
    });
  }

  build() {
    YuyuNeedPage({
      store: this.store, readings: this.readings, palette: this.palette, language: this.language, isWide: this.isWide,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, topInset: this.topInset, bottomInset: this.bottomInset,
      reduceMotion: this.reduceMotion, requestCard: this.requestCard, onLeave: this.onLeave,
      onRefresh: () => this.refresh(), onRetry: (id: string) => this.refresh(id),
      onOpenTeam: this.onOpenTeam, onOpenRequest: this.onOpenRequest, onBatch: this.onBatch,
      onMarkAllRead: (ids: string[]) => this.markAll(ids), onOpenMessage: this.onOpenMessage,
      onOpenDelivery: this.onOpenDelivery, onOpenJob: this.onOpenJob, onOpenDone: this.onOpenDone,
      onOpenLegacy: this.onOpenLegacy,
    });
  }
}
