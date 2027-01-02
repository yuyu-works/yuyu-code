import {
  AccountViewState, actionableTaskNeeds, DeferredWorkflowAnswerCoordinator, stepNoteKey, taskNeedKey, applyAgentInboxList, buildAgentInboxListParams, initialAccountState,
  isUnsupportedAgentInboxRpcError, parseAgentInboxListResponse, SECOND_TAP_MS, TEAM_INSTANCES, InboxDetailReadTracker,
} from '@yuyu/kit';
import type { AgentInboxStoreState, InboxSenderThread, TaskViewSummary, TeamDeskState } from '@yuyu/kit';
import {
  buildUnifiedReviewItems, inboxMessageReviewKey, reviewItemRevision,
} from '../../components/OverviewReviewTypes';
import { HOST_FOREGROUND_KEY } from '../../entryability/EntryAbility';
import { scaledFont } from '../../theme/Typography';
import { YuyuInboxDetailPage } from './YuyuInboxDetailPage';
import { TaskDock } from '../../components/TaskDock';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import type { NeedItem } from '../../state/RequestStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { withSessionChanges } from '../../state/SessionUpdates';
import { resolveThreadRefBotChat } from '../../state/ThreadRefDirectory';
import { TEAM_STATE_KEY } from '../../state/TeamState';
import { overviewStrings } from '../../theme/OverviewStrings';
import { projectStrings } from '../../theme/ProjectStrings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { teamOverviewRows } from '../YuyuTeamViewText';
import { needWords } from './YuyuNeedText';
import { inboxReadTarget, inboxRowDetail, inboxThreadRevision, needCardIdentity, resolveInboxTarget } from './YuyuNeedModel';
import type { NeedRead, InboxCandidate, InboxTarget, NeedReview } from './YuyuNeedModel';
import { YuyuNeedPage } from './YuyuNeedPage';

interface RawInboxList {
  items?: Object[];
}

interface InboxSource {
  id: string;
  connection: string;
  generation: number;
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
  if (before.loadedHosts[id] !== after.loadedHosts[id] ||
    before.mutedByHost?.get(id) !== after.mutedByHost?.get(id)) return true;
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
  @Prop @Watch('sync') isWide: boolean = false;
  @Prop @Watch('sync') pageVisible: boolean = true;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('sync') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  @Prop @Watch('sync') targetHostId: string = '';
  @Prop @Watch('sync') targetId: string = '';
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('sync') foreground: boolean = true;
  onOpenTaskDocument: (host: string, task: string, artifact: string, version: number, title: string, round: string) => void = () => {};
  onOpenDocument: (hostId: string, artifactId: string, title: string, version?: number) => void = () => {};
  onOpenLink: (url: string) => void = () => {};
  onOpenArtifactLink: (url: string, host: string) => void = () => {};

  onLeave: () => void = () => {};
  onOpenWaitingDevice: (teamId: string, requestId: string) => void = () => {};
  onOpenTeamMembers: (teamId: string) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenBotTasks: (hostId: string, botId: string, requestId?: string) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onSelectTarget: (hostId: string, id: string) => void = () => {};
  onRepairPairing?: () => void;
  @State private selected: InboxTarget = { hostId: '', key: '' };
  private matched: string = '';
  private tracker: InboxDetailReadTracker = new InboxDetailReadTracker();
  private writing: Set<string> = new Set<string>();

  @State private actionGeneration: number = 0;
  private marking: boolean = false;
  private lastOpen: string = '';
  private openedAt: number = 0;
  @State private readings: NeedRead[] = [];
  private sources: Map<string, InboxSource> = new Map();
  private stop?: () => void;
  private generation: number = 0;
  private locks: number = 0;
  private taskReads: Set<string> = new Set();

  aboutToAppear(): void {
    this.store.requestsCameUp();
    this.stop = this.store.onHostConnectionChange(() => this.sync());
    this.sync();
  }

  aboutToDisappear(): void {
    this.stop?.();
    this.stop = undefined;
    this.taskReads.clear();
    this.tracker.reset();
    this.sources.forEach(source => this.drop(source));
    this.readings = [];
  }

  private connection(id: string): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.store.hostConnectionGeneration(id), this.store.isHostConnected(id), this.store.hostPairingKey(id)]);
  }

  private drop(source: InboxSource): void {
    this.actionGeneration++;
    this.sources.delete(source.id);
    source.cancel?.();
  }

  private sync(): void {
    if (!this.stop) return;
    if (this.locks !== securityLock.lockCount) {
      this.locks = securityLock.lockCount;
      this.actionGeneration++;
    }
    const store = this.store;
    this.sources.forEach(source => {
      if (!store.hosts.some(h => h.id === source.id) ||
        source.connection !== this.connection(source.id)) this.drop(source);
    });
    for (const host of store.hosts) {
      const id = host.id;
      if (this.sources.has(id)) continue;
      const source: InboxSource = {
        id, connection: this.connection(id), generation: this.actionGeneration, missing: [], request: 0,
        phase: store.agentInboxState.loadedHosts[id] ? 'ready' : 'reading',
      };
      this.sources.set(id, source);
      if (source.phase === 'reading' && store.isHostConnected(id)) void this.read(source);
    }
    this.publish();
    this.locate();
    this.syncRead();
    const tasks = new Set<string>();
    if (this.selected.key && this.pageVisible && !this.security.locked) {
      for (const item of store.globalNeedItems()) {
        if (!item.hostOnline || !item.task || item.hostId !== this.selected.hostId || item.id !== this.selected.key) continue;
        const key = JSON.stringify([this.connection(item.hostId), item.task.id, item.task.updatedAt]);
        tasks.add(key);
        if (!this.taskReads.has(key)) void store.loadTaskView(item.hostId, item.task.id, item.task.updatedAt);
      }
    }
    this.taskReads = tasks;
  }

  private publish(): void {
    // AppStore owns the wire subscription for agentInbox.changed and the pending request/snapshot fallback.
    const items = this.store.globalNeedItems();
    const next: NeedRead[] = [];
    this.sources.forEach(source => {
      let phase = source.phase;
      const missing = source.missing.slice();
      for (const item of items) {
        if (item.hostId !== source.id || !item.sessionId) continue;
        const ask = this.store.pendingAsksBySession[item.sessionId];
        const failure = ask?.failure ?? '';
        if (item.request && !failure && ask?.readKey !== '') continue;
        if (!item.request && failure.includes('sessions.requests') && (failure.includes('unknown_method') ||
          failure.includes('method_not_found') || isUnsupportedAgentInboxRpcError('', failure))) {
          if (!missing.includes('sessions.requests')) missing.push('sessions.requests');
        } else if (this.store.readingPendingAsks(item.sessionId)) {
          if (phase === 'ready') phase = 'reading';
        } else if (failure || ask?.readKey === '') phase = 'failed';
      }
      // Menus span computers. A card only needs a fresh guard when its own source or the lock changes.
      const cardVersion = JSON.stringify([source.generation, this.locks]);
      next.push({ hostId: source.id, phase, missing, cardVersion });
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
      result = await store.requestHost(id, 'agentInbox.list', buildAgentInboxListParams('all', undefined, true),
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
      const rows: Object[] | undefined = Array.isArray(result) ?
        result as Object[] : (result as RawInboxList | null)?.items;
      const list = parseAgentInboxListResponse(result);
      if (!Array.isArray(rows) || rows.length !== list.items.length) {
        source.phase = 'failed';
      } else {
        source.phase = 'ready';
        // Publish only a validated read. No inbox action or optimistic answer is issued here.
        store.agentInboxState = applyAgentInboxList(store.agentInboxState, id, list.items, list.muted);
        store.agentInboxChanged();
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
        if (item.hostId !== id || !item.sessionId || sessions.includes(item.sessionId)) continue;
        const ask = this.store.pendingAsksBySession[item.sessionId];
        if (!ask?.failure && ask?.readKey !== '' && (hostId || item.request)) continue;
        if (!this.store.readingPendingAsks(item.sessionId)) sessions.push(item.sessionId);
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

  private async markAll(ids: string[]): Promise<void> {
    if (this.marking || !this.stop || !this.pageVisible || !this.foreground || securityLock.snapshot().locked) return;
    const lockCount = securityLock.lockCount;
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
        const current = (): boolean => active() && this.connected(source) && this.pageVisible && this.foreground &&
          !securityLock.snapshot().locked && securityLock.lockCount === lockCount;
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

  private cardGuard(item: NeedItem): () => boolean {
    const active = this.activeOwner();
    const source = this.sources.get(item.hostId);
    const home = item.botHomeHostId ? this.sources.get(item.botHomeHostId) : undefined;
    const locks = securityLock.lockCount;
    const shown = needCardIdentity(item);
    return (): boolean => {
      if (!this.pageVisible || this.store.inForeground === false || !active() ||
        !source || !this.connected(source) || (home && home !== source &&
          (this.sources.get(home.id) !== home || home.connection !== this.connection(home.id))) ||
        securityLock.lockCount !== locks || this.security.locked || securityLock.snapshot().locked) return false;
      const rows = this.store.globalNeedItems().filter(row => row.hostId === item.hostId && row.id === item.id);
      if (rows.length !== 1 || !rows[0].hostOnline || needCardIdentity(rows[0]) !== shown) return false;
      const pending = item.sessionId ? this.store.pendingAsksBySession[item.sessionId] : undefined;
      return !pending?.loading && !pending?.failure && !pending?.answeredHere &&
        (!item.sessionId || !this.store.readingPendingAsks(item.sessionId)) &&
        !pending?.answeredRequestIds?.includes(item.request?.id ?? '');
    };
  }

  private openSource(item: NeedItem): void {
    if (!this.stop || !this.pageVisible || securityLock.snapshot().locked ||
      !this.store.globalNeedItems().some(row => row.hostId === item.hostId && row.id === item.id &&
        row.sessionId === item.sessionId && row.task?.id === item.task?.id && row.botId === item.botId)) return;
    if (item.task) this.onOpenTask(item.hostId, item.task.id);
    else if (item.sessionId) this.onOpenSession(item.sessionId);
    else if (item.routine) this.onOpenRoutine(item.hostId, item.routine.id);
    else if (item.botId) this.onOpenBot(item.botHomeHostId ?? item.hostId, item.botId);
  }

  // Pin a legacy alias to its one matching row. Losing that row must never pick a sibling.
  private locate(): void {
    const token = JSON.stringify([this.targetHostId, this.targetId]);
    if (this.matched === token) return;
    if (!this.targetId) {
      this.matched = token;
      this.selected = { hostId: '', key: '' };
      this.tracker.reset();
      return;
    }
    const candidates: InboxCandidate[] = [];
    const placeholders = new Set<string>();
    for (const row of buildUnifiedReviewItems(this.store, null)) {
      const item = row.needItem;
      const request = item?.request;
      const inner = request?.asks ?? request;
      const aliases = [item?.id ?? '', request?.id ?? '', inner?.entryId ?? '', inner?.entry?.question?.requestId ?? '',
        inner?.entry?.permission?.requestId ?? '', inner?.entry?.botWorkRequest?.permission?.requestId ?? '',
        inner?.entry?.botChannelReply?.replyId ?? '', item?.sessionId ?? '', row.botRequest?.id ?? '', item?.task?.id ?? ''];
      if (item?.sessionId && !request) placeholders.add(JSON.stringify([row.hostId, row.key]));
      if (item?.task) aliases.push('task:' + item.task.id);
      if (item?.routine) aliases.push('routine:' + item.routine.id);
      if (item?.sessionId?.startsWith(row.hostId + '/')) aliases.push(item.sessionId.slice(row.hostId.length + 1));
      candidates.push({ hostId: row.hostId, key: row.key, aliases });
    }
    for (const thread of this.store.inboxThreads()) {
      for (const item of thread.allItems) {
        candidates.push({ hostId: thread.hostId, key: inboxMessageReviewKey(thread.hostId, item.id),
          aliases: [item.id, thread.hostId + '/' + item.id] });
      }
    }
    let selected = resolveInboxTarget(this.targetHostId, this.targetId, candidates);
    if (selected === undefined) {
      // An old link to a session with no waiting request can still identify a single sender.
      const senders: InboxCandidate[] = [];
      for (const thread of this.store.inboxThreads()) {
        const session = thread.latest.sessionId;
        if (!session) continue;
        senders.push({ hostId: thread.hostId, key: inboxMessageReviewKey(thread.hostId, thread.latest.id),
          aliases: [session, thread.hostId + '/' + session] });
      }
      selected = resolveInboxTarget(this.targetHostId, this.targetId, senders);
    }
    if (selected === null) {
      this.matched = token;
      this.selected = { hostId: '', key: '' };
      this.tracker.reset();
      this.onSelectTarget('', '');
      return;
    }
    // A session summary can expand to several requests once its contents arrive.
    this.matched = selected && !placeholders.has(JSON.stringify([selected.hostId, selected.key])) ? token : '';
    const next: InboxTarget = selected ?? { hostId: this.targetHostId, key: '' };
    if (next.key !== this.selected.key || next.hostId !== this.selected.hostId) this.selected = next;
  }

  private selectedThread(): InboxSenderThread | undefined {
    if (!this.selected.key) return undefined;
    for (const thread of this.store.inboxThreads()) {
      if (thread.hostId !== this.selected.hostId) continue;
      const item = thread.allItems.find(msg => inboxMessageReviewKey(thread.hostId, msg.id) === this.selected.key);
      if (item) return inboxReadTarget(thread, item);
    }
    return undefined;
  }

  private syncRead(): void {
    const thread = this.selectedThread();
    if (!thread) {
      this.tracker.reset();
      return;
    }
    const active = this.pageVisible && !this.security.locked && this.store.isHostConnected(thread.hostId) &&
      !this.store.requestSheetOpen;
    if (this.tracker.shouldAutoMarkSenderRead(thread, active, this.foreground && this.store.inForeground !== false)) {
      void this.store.markInboxThread(thread, false);
    }
  }

  private async threadAction(thread: InboxSenderThread, action: string): Promise<void> {
    if (!this.stop || !this.pageVisible || !this.foreground || securityLock.snapshot().locked || this.writing.has(thread.id)) return;
    const source = this.sources.get(thread.hostId);
    const live = this.store.inboxThreads().find(row => row.id === thread.id);
    if (!source || !this.connected(source) || !live || inboxThreadRevision(live) !== inboxThreadRevision(thread)) return;
    const active = this.activeOwner();
    const words = needWords(this.language);
    const strings = overviewStrings(this.language);
    this.writing.add(thread.id);
    let ok = false;
    try {
      if (action === 'read' || action === 'unread') {
        if (action === 'unread') this.tracker.didMarkUnread(thread.id, thread.latest.id);
        ok = await this.store.markInboxThread(live, action === 'unread');
      } else if (action === 'mute' || action === 'unmute') {
        ok = await this.store.changeInboxSender(live, action);
      } else if (action === 'remove') {
        const undo = await this.store.removeInboxSender(live);
        if (undo && active() && this.connected(source)) {
          if (thread.allItems.some(item => inboxMessageReviewKey(thread.hostId, item.id) === this.selected.key)) {
            this.onSelectTarget('', '');
          }
          this.store.showToast(words.removed, strings.detailUndo, (): void => {
            void undo().then((restored: boolean): void => {
              this.store.showToast(restored ? strings.toastUndone : strings.toastUndoFailed);
            });
          }, 'check-circle', 4);
          ok = true;
        }
      }
      if (!ok && active() && this.connected(source)) this.store.showToast(words.writeFailed, '', undefined, 'alert');
    } finally {
      this.writing.delete(thread.id);
    }
  }

  private openTeam(teamId: string, requestId: string): void {
    if ((!TEAM_INSTANCES && !this.teamState?.hosted) || !this.stop || !this.pageVisible || securityLock.snapshot().locked) return;
    if (teamOverviewRows(this.teamState, this.language).some(row => row.teamId === teamId && row.requestId === requestId)) {
      this.onOpenWaitingDevice(teamId, requestId);
    } else this.store.showToast(needWords(this.language).gone);
  }

  private open(row: NeedReview): void {
    if (!this.stop || !this.pageVisible || securityLock.snapshot().locked) return;
    const token = JSON.stringify([row.hostId, row.key]);
    if (token === this.lastOpen && Date.now() - this.openedAt < SECOND_TAP_MS) return;
    this.lastOpen = token;
    this.openedAt = Date.now();
    if (row.thread) {
      const thread = this.store.inboxThreads().find(item => item.id === row.thread?.id);
      const detail = thread && inboxRowDetail(thread);
      if (!thread || (detail ?? thread.latest).id !== row.messageId) {
        return this.store.showToast(needWords(this.language).gone);
      }
      if (!detail && thread.latest.sessionId) {
        const rawSid = thread.latest.sessionId;
        const fullSid = rawSid.includes('/') ? rawSid : `${row.hostId}/${rawSid}`;
        const session = this.store.findSession(fullSid);
        const chat = session !== undefined && session.origin === 'bot_main'
          ? resolveThreadRefBotChat(this.store, session)
          : undefined;
        if (chat !== undefined) {
          void this.store.markInboxThread(inboxReadTarget(thread, thread.latest), false);
          this.onOpenBotChat(chat.hostId, chat.botId, chat.chatId);
          return;
        }
      }
    } else {
      const matches = buildUnifiedReviewItems(this.store, null).filter(item => item.hostId === row.hostId && item.key === row.key);
      if (matches.length !== 1 || reviewItemRevision(matches[0], this.language) !== row.revision) {
        this.store.showToast(needWords(this.language).gone);
        return;
      }
    }
    this.onSelectTarget(row.hostId, row.key);
  }

  // A notification can outlive its request. Only offer the original, still known source.
  private noticeSession(): string {
    const host = this.targetHostId;
    const end = this.targetId.indexOf('::');
    if (!host || end <= host.length + 1 || !this.targetId.startsWith(host + '/')) return '';
    const id = this.targetId.slice(0, end);
    const session = this.store.findSession(id);
    return session?.id === id && session.hostId === host ? id : '';
  }

  private noticeTask(): string {
    const host = this.targetHostId;
    if (!host || !this.targetId.startsWith(host + '/task/')) return '';
    return this.store.tasks.find(task => task.hostId === host && host + '/task/' + task.id === this.targetId)?.id ?? '';
  }

  private openNoticeSource(): void {
    if (!this.stop || !this.pageVisible || !this.foreground || this.selected.key || securityLock.snapshot().locked) return;
    const session = this.noticeSession();
    const task = this.noticeTask();
    if (session && !task) this.onOpenSession(session);
    else if (task && !session) this.onOpenTask(this.targetHostId, task);
  }

  private detailVersion(): string {
    const item = this.store.globalNeedItems().find(row => row.hostId === this.selected.hostId && row.id === this.selected.key);
    const home = item?.botHomeHostId;
    return JSON.stringify([this.selected.hostId, this.readings.find(read => read.hostId === this.selected.hostId)?.cardVersion,
      home ? this.readings.find(read => read.hostId === home)?.cardVersion : '', securityLock.lockCount,
      this.connection(this.selected.hostId), home ? this.connection(home) : '']);
  }

  @Builder
  private Detail() {
    ForEach([this.detailVersion()], (version: string) => {
      YuyuInboxDetailPage({
        store: this.store, palette: this.palette, lang: this.language, isDark: this.isDark, embedded: this.isWide,
        topInset: this.topInset, bottomInset: this.bottomInset, hostScope: this.selected.hostId,
        hostId: this.selected.hostId, rowId: this.selected.key, pageVisible: this.pageVisible,
        visitCurrent: (readOnly?: boolean): boolean => !!this.stop && this.pageVisible && !this.security.locked &&
          !securityLock.snapshot().locked && this.foreground && this.store.inForeground !== false &&
          (readOnly || this.store.isHostConnected(this.selected.hostId)) && version === this.detailVersion(),
        onBack: (): void => this.onSelectTarget('', ''),
        onThreadAction: (thread, action) => { void this.threadAction(thread, action); },
        onSelectKey: (key: string): void => this.onSelectTarget(key ? this.selected.hostId : '', key),
        onOpenSession: this.onOpenSession, onOpenTask: this.onOpenTask, onOpenBot: this.onOpenBot,
        onOpenBotChat: this.onOpenBotChat, onOpenBotTasks: this.onOpenBotTasks,
        onOpenRoutine: this.onOpenRoutine, onOpenDocument: this.onOpenDocument,
        onOpenLink: this.onOpenLink, onOpenArtifactLink: this.onOpenArtifactLink,
        onRepairPairing: this.onRepairPairing,
        taskCard: (row: NeedItem, view: TaskViewSummary): void => {
          NeedTask({
            store: this.store, item: row, view: withSessionChanges(view, { needs: actionableTaskNeeds(view).slice(0, 1) }),
            palette: this.palette, isDark: this.isDark, language: this.language,
            current: this.cardGuard(row), onOpen: (): void => this.openSource(row),
            onOpenDocument: this.onOpenTaskDocument,
          });
        },
      });
    }, (version: string): string => version);
  }

  build() {
    Row() {
      if (this.isWide || !this.targetId) {
        Column() {
          YuyuNeedPage({
            store: this.store, readings: this.readings, palette: this.palette, language: this.language,
            isWide: this.isWide, isDark: this.isDark, textSizeIndex: this.textSizeIndex, topInset: this.topInset,
            bottomInset: this.bottomInset, selectedHost: this.selected.hostId, selectedItem: this.selected.key,
            actionGeneration: this.actionGeneration, pageVisible: this.pageVisible, onRefresh: () => this.refresh(), onRetry: id => this.refresh(id),
            onOpenTeam: (teamId, requestId) => this.openTeam(teamId, requestId), onOpen: row => this.open(row),
            onMarkAllRead: ids => { void this.markAll(ids); },
            onThreadAction: (thread, action) => { void this.threadAction(thread, action); },
          });
        }.width(this.isWide ? '34%' : '100%')
        .constraintSize(this.isWide ? { minWidth: 320, maxWidth: 380 } : {})
        .height('100%');
      }
      if (this.isWide) {
        Divider().vertical(true).height('100%').strokeWidth(0.5).color(this.palette.line);
      }
      if (this.isWide || this.targetId) {
        Column({ space: 16 }) {
          if (this.selected.key) {
            this.Detail();
          } else {
            Text(this.targetId ? needWords(this.language).gone : needWords(this.language).pick)
              .fontColor(this.palette.ink2).fontSize(scaledFont(16, this.textSizeIndex)).textAlign(TextAlign.Center);
            if (this.targetId) {
              if (this.noticeSession() && !this.noticeTask()) {
                Button(overviewStrings(this.language).detailOpenSession).onClick(() => this.openNoticeSource());
              } else if (this.noticeTask() && !this.noticeSession()) {
                Button(overviewStrings(this.language).detailOpenTask).onClick(() => this.openNoticeSource());
              }
              Button(needWords(this.language).inbox).onClick((): void => this.onSelectTarget('', ''));
            }
          }
        }
        .layoutWeight(1).height('100%').justifyContent(FlexAlign.Center)
        .padding(this.selected.key ? 0 : 24)
        .backgroundColor(this.selected.key ? this.palette.app : this.palette.desk);
      }
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}

@Component
struct NeedTask {
  @ObjectLink store: AppStore;
  @Prop item: NeedItem;
  @Prop view: TaskViewSummary;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage;
  @Prop isDark: boolean;
  current: () => boolean = () => false;
  onOpen: () => void = () => {};
  onOpenDocument: (host: string, task: string, artifact: string, version: number, title: string, round: string) => void = () => {};
  @State private shown: string = '';
  @State private busy: boolean = false;
  private closed: boolean = false;

  private held: DeferredWorkflowAnswerCoordinator = new DeferredWorkflowAnswerCoordinator();
  private sequence: number = 0;

  aboutToDisappear(): void {
    this.closed = true;
  }

  private noteKey(need: string): string {
    const host = this.item.hostId;
    return stepNoteKey(host, this.store.overviewResolutionScope(host),
      this.item.task?.id, this.item.task?.createdAt, need);
  }

  private saveNote(need: string, text: string): void {
    const first = actionableTaskNeeds(this.view)[0];
    if (!this.current() || !need || !first || taskNeedKey(first) !== need) return;
    const key = this.noteKey(need);
    if (text) this.store.inboxNotes.set(key, { text });
    else this.store.inboxNotes.delete(key);
  }

  private canAnswer(): boolean {
    const first = actionableTaskNeeds(this.view)[0];
    return !!first?.roundId && (first.kind === 'review' || (first.kind === 'person' &&
      !!this.view.fullWorkflow?.steps.find(step => step.id === first.stepId)?.outcomes?.length));
  }

  private async answer(round: string, approve: boolean | undefined, outcome: string, note?: string): Promise<boolean> {
    const task = this.item.task;
    if (this.closed || this.busy || !task || !this.canAnswer() || !this.current()) return false;
    // The five-second undo window belongs to the submitted round, even after leaving this page.
    const store = this.store;
    const host = this.item.hostId;
    const owner = store.overviewResolutionScope(host);
    const allowed = store.botWriteGuard(host);
    const shown = needCardIdentity(this.item);
    const first = actionableTaskNeeds(this.view)[0];
    if (!first || round !== first.roundId || first.kind !== (approve === undefined ? 'person' : 'review')) return false;
    const options = this.view.fullWorkflow?.steps.find(step => step.id === first.stepId)?.outcomes;
    if (approve === undefined && !options?.some(option => option.name === outcome)) return false;
    const key = JSON.stringify([first, options, this.view.fullRounds?.find(row => row.id === round)]);
    const valid = (): boolean => {
      if (!allowed() || !owner || owner !== store.overviewResolutionScope(host)) return false;
      const rows = store.globalNeedItems().filter(row => row.hostId === host && row.task?.id === task.id);
      if (rows.length !== 1 || !rows[0].hostOnline || needCardIdentity(rows[0]) !== shown ||
        rows[0].task?.createdAt !== task.createdAt) return false;
      const live = store.taskViewFor(host, task.id);
      return !!live && key === JSON.stringify([actionableTaskNeeds(live)[0],
        live.fullWorkflow?.steps.find(step => step.id === first.stepId)?.outcomes,
        live.fullRounds?.find(row => row.id === round)]);
    };
    if (!valid()) return false;
    const draftKey = this.noteKey(taskNeedKey(first));
    const submitted = store.inboxNotes.get(draftKey);
    if (store.inboxTaskWrites.has(draftKey)) return false;
    store.inboxTaskWrites.add(draftKey);
    this.busy = true;
    const words = needWords(this.language);
    const strings = overviewStrings(this.language);
    const ticket = draftKey + '/' + (++this.sequence);
    const held = this.held;
    try {
      return await new Promise<boolean>((resolve): void => {
        held.schedule({
          key: ticket, hostId: host, taskId: task.id, roundId: round, title: this.item.title,
          actionLabel: outcome || words.reply, holdMs: 5000,
          send: async (): Promise<void> => {
            if (!valid()) throw new Error(words.taskChanged);
            if (approve === undefined) await store.answerTaskStep(host, task.id, round, outcome, note, valid);
            else await store.reviewTaskRound(host, task.id, round, approve, note, valid);
          },
          onUndo: (): void => resolve(false),
          onFailure: (reason: string): void => {
            held.consumeDeferredFailures();
            const notify = (): void => {
              if (store.overviewResolutionScope(host) === owner) {
                store.showToast(reason === words.taskChanged ? words.taskChanged : words.writeFailed, '', undefined, 'alert');
              }
            };
            if (store.inForeground !== false) notify();
            else {
              const stop = store.onHostConnectionChange((): void => {
                if (!store.inForeground) return;
                stop();
                notify();
              });
            }
          },
          onSuccess: (): void => {
            if (submitted && submitted === store.inboxNotes.get(draftKey)) store.inboxNotes.delete(draftKey);
            resolve(true);
          },
        });
        store.showToast(words.holding, strings.detailUndo, (): void => {
          if (held.undo(ticket)) store.showToast(strings.toastUndone);
        }, '', 5);
      });
    } finally {
      store.inboxTaskWrites.delete(draftKey);
      if (!this.closed) this.busy = false;
    }
  }

  build() {
    if (this.canAnswer()) {
      TaskDock({
        taskView: this.view, shownNeed: this.shown, hostId: this.item.hostId, hostOnline: this.item.hostOnline,
        busy: this.busy, palette: this.palette, lang: this.language, isDark: this.isDark,
        notesRevision: this.store.workflowNoteRevision,
        readDraft: (need: string): string => this.store.inboxNotes.get(this.noteKey(need))?.text ?? '',
        onDraftChange: (need: string, text: string): void => this.saveNote(need, text),
        onReview: (round, approve, note) => this.answer(round, approve, '', note),
        onAnswer: (round, outcome, note) => this.answer(round, undefined, outcome, note),
        onOpenDocument: (id, version, title, round) => {
          if (this.current() && this.item.task) this.onOpenDocument(this.item.hostId, this.item.task.id, id, version, title, round ?? '');
        },
      });
    } else {
      Button(projectStrings(this.language).openTask).onClick(this.onOpen);
    }
  }
}
