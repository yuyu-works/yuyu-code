import {
  AccountViewState, applyAgentInboxList, buildAgentInboxListParams, initialAccountState,
  isUnsupportedAgentInboxRpcError, parseAgentInboxListResult, SECOND_TAP_MS,
} from '@yuyu/kit';
import type { AgentInboxStoreState, TeamDeskState } from '@yuyu/kit';
import { showAppAlert } from '../../state/AppAlert';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import type { NeedItem } from '../../state/RequestStore';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { overviewStrings } from '../../theme/OverviewStrings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { teamOverviewRows } from '../YuyuTeamViewText';
import { answerChoices, choosePermissions, needDestination } from './YuyuNeedActions';
import { needWords } from './YuyuNeedText';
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
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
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
  onOpenTeamMembers: (teamId: string) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenDetail: (reviewKey: string, hostId: string) => void = () => {};
  onOpenLegacy: (target: LegacyOverview) => void = () => {};

  @State private actionGeneration: number = 0;
  private batchBusy: boolean = false;
  private marking: boolean = false;
  private lastOpen: string = '';
  private openedAt: number = 0;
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
    this.actionGeneration++;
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

  private activeOwner(): () => boolean {
    const visit = this.stop;
    const owner = this.store.workflowOwner();
    const scope = accountScopeKey();
    const generation = accountSession.sessionGeneration;
    return (): boolean => !!visit && this.stop === visit && this.store.workflowOwner() === owner &&
      accountScopeKey() === scope && accountSession.sessionGeneration === generation;
  }

  private connected(source: InboxSource): boolean {
    return this.sources.get(source.id) === source && source.connection === this.connection(source.id) &&
      this.store.isHostConnected(source.id);
  }

  private confirmBatch(items: NeedItem[], allow: boolean): void {
    if (!this.stop || this.batchBusy) return;
    const picked = choosePermissions(this.store, items, allow, this.language, (id: string): () => boolean => {
      const source = this.sources.get(id);
      return (): boolean => !!source && this.connected(source) &&
        this.readings.some(read => read.hostId === id && read.phase === 'ready' && !read.missing?.includes('sessions.requests'));
    });
    const words = needWords(this.language);
    if (picked.length === 0) {
      this.store.showToast(words.skipped, '', undefined, 'alert');
      return;
    }
    const active = this.activeOwner();
    const strings = overviewStrings(this.language);
    this.batchBusy = true;
    const dismiss = (): void => { this.batchBusy = false; };
    showAppAlert(this.getUIContext(), {
      title: (allow ? words.allow : words.deny).replace('{n}', String(picked.length)),
      message: picked.map(pick => pick.hostName + ' · ' + pick.title).join('\n'),
      primaryButton: { value: strings.queueCancelBatch, action: dismiss },
      secondaryButton: {
        value: allow ? strings.queueBatchAllowAll : strings.queueBatchDenyAll,
        action: (): void => { void answerChoices(this.store, picked, allow, this.language, active).finally(dismiss); },
      },
    }, active, dismiss);
  }

  private async markAll(ids: string[]): Promise<void> {
    if (this.marking || !this.stop) return;
    const active = this.activeOwner();
    const sent: InboxSource[] = [];
    for (const id of ids) {
      const source = this.sources.get(id);
      if (source && !sent.includes(source) && this.connected(source) && source.phase === 'ready' &&
        !source.missing.includes('agentInbox.markAllRead')) sent.push(source);
    }
    this.marking = true;
    let completed = 0;
    let failure = '';
    const words = needWords(this.language);
    try {
      for (const source of sent) {
        const current = (): boolean => active() && this.connected(source);
        if (!current()) continue;
        try {
          const result = await this.store.markAllAgentInboxRead(source.id, current);
          if (!current()) continue;
          if (result === 'unsupported') {
            source.missing.push('agentInbox.markAllRead');
            this.publish();
            failure = words.unsupported;
          } else if (result === 'read') completed++;
          else if (result !== 'empty') failure = words.writeFailed;
        } catch (error) {
          if (current()) failure = (error as Error).message || words.writeFailed;
        }
      }
      if (!active()) return;
      if (failure) this.store.showToast(failure, '', undefined, 'alert');
      else if (completed && completed === sent.length) this.store.showToast(overviewStrings(this.language).toastMarkedAllRead);
    } finally {
      this.marking = false;
    }
  }

  private open(kind: 'job' | 'done' | 'request' | 'delivery' | 'message' | 'team', hostId: string, key: string): void {
    if (!this.stop) return;
    const token = JSON.stringify([kind, hostId, key]);
    if (this.lastOpen === token && Date.now() - this.openedAt < SECOND_TAP_MS) return;
    this.lastOpen = token;
    this.openedAt = Date.now();
    const gone = (): void => this.store.showToast(needWords(this.language).gone, '', undefined, 'alert');
    if (kind === 'team') {
      if (teamOverviewRows(this.teamState, this.language).some(r => r.teamId === hostId && r.requestId === key)) {
        this.onOpenTeam(hostId, key);
      } else gone();
      return;
    }
    const source = this.sources.get(hostId);
    if ((kind !== 'done' || hostId) && (!source || !this.connected(source))) return gone();
    if (kind === 'request') {
      const matches = this.store.globalNeedItems().filter(row => row.hostId === hostId && row.id === key);
      if (matches.length === 1 && matches[0].hostOnline) this.store.openRequestSheet(key, hostId);
      else gone();
      return;
    }
    const target = needDestination(this.store, hostId, key, kind, this.language, this.teamState);
    if (!target) return gone();
    if (target.kind === 'team') this.onOpenTeamMembers(target.id);
    else if (target.kind === 'session') this.onOpenSession(target.id);
    else if (target.kind === 'bot') this.onOpenBot(target.hostId, target.id);
    else if (target.kind === 'task') this.onOpenTask(target.hostId, target.id);
    else this.onOpenDetail(target.id, target.hostId);
  }

  build() {
    YuyuNeedPage({
      store: this.store, readings: this.readings, palette: this.palette, language: this.language, isWide: this.isWide,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, topInset: this.topInset, bottomInset: this.bottomInset,
      reduceMotion: this.reduceMotion, requestCard: this.requestCard, onLeave: this.onLeave,
      onRefresh: () => this.refresh(), onRetry: (id: string) => this.refresh(id),
      actionGeneration: this.actionGeneration,
      onOpenTeam: (id, key) => this.open('team', id, key), onOpenRequest: (id, key) => this.open('request', id, key),
      onBatch: (items, allow) => this.confirmBatch(items, allow),
      onMarkAllRead: (ids: string[]) => { void this.markAll(ids); },
      onOpenMessage: (id, key) => this.open('message', id, key),
      onOpenDelivery: (id, key) => this.open('delivery', id, key),
      onOpenJob: (id, key) => this.open('job', id, key), onOpenDone: (id, key) => this.open('done', id, key),
      onOpenLegacy: this.onOpenLegacy,
    });
  }
}
