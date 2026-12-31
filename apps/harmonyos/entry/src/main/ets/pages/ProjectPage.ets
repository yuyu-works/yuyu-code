import { workflowLineText } from '../yuyu/YuyuWorkflowWords';
// Full ProjectPage and NoProjectPage screen ported 1:1 from Kettu for iOS ProjectPage.swift,
// NoProjectPage.swift, and ProjectRemoval.swift:
// Plan D centered dual-line header with in-place project quick switcher (.bindMenu),
// badged circular glass back button (waitingElsewhere), active Bots-at-work avatar pill,
// live in-page search, desktop-ordered grouped sessions (Pinned / Today / Yesterday / Earlier this week / Month),
// immediate pending-ask readouts, Dust-Dissolve delete, Archived sessions foot row, and floating Liquid Glass
// ProjectNewSessionBar.

import { projectRemovalSummary, removeProjectReading, removeProjectIncomplete, removeProjectChanged, terminalPageText } from '../yuyu/YuyuProjectToolsText';
import { common } from '@kit.AbilityKit';
import {
  IOS_PARITY_UI,
  activeProjectOwnerByPath,
  botFaceKey,
  buildHomeGroups,
  buildHomeProjectRowModel,
  buildPinMenuModel,
  canPinHomeNode,
  effectiveContainerPinScope,
  effectiveSessionPinScope,
  groupProjectSessions,
  hasOpenTurn,
  isActiveBotWork,
  homeNodeMatchesQuery,
  homeNodeTitle,
  projectGroupPath,
  rawSessionIdOf,
  resumeCommandOf,
  waitingPermissionCountElsewhere,
} from '@yuyu/kit';
import type {
  BotHomeHostSnapshot,
  BotView,
  HomeNode,
  PinMenuModel,
  Project,
  ProjectSessionGroup,
  RunningWork,
  SessionSort,
  SessionSortGroup,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { ActionResult } from '../state/ActionFeedback';
import type { LiveAgent, ProjectRemovalImpact } from '../state/LiveSessions';
import { botWorkAskedInChats } from '../state/RequestStore';
import { sessionStrings } from '../theme/SessionStrings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { formatCount } from '../state/CountWords';
import type { ThemePalette } from '../theme/Palette';
import { pinStrings } from '../theme/PinStrings';
import { formatMonthHeading, projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from '../components/AgentMark';
import { BotAvatarView } from '../components/BotAvatarView';
import { EditProjectSheet } from '../components/EditProjectSheet';
import {
  ArchiveWithChildrenSheet,
  HomeSessionNodeCard,
  HomeTaskNodeCard,
  RenameSessionModal,
  archiveSessionOnly,
  copyResumeCommandToClipboard,
  homeNodeKey, homeWorkflowLine,
  openPullRequestLink,
  primaryPullRequestOf,
  userSubSessionsOf,
} from '../components/HomeTreeRows';
import type { ArchiveChildrenAsk } from '../components/HomeTreeRows';
import { HostIcon } from '../components/HostIcon';
import { ImportSessionsSheet } from '../components/ImportSessionsSheet';
import { projectRoots } from '../yuyu/parity/YuyuHomeModel';
import type { OpenBotChats } from '../yuyu/parity/YuyuHomeRoute';
import { emptyHome } from '../yuyu/parity/YuyuHomeSource';
import type { ListAction, ListRow } from '../yuyu/parity/YuyuProjectListModel';
import { listNode, confirmNodeDelete } from '../yuyu/parity/YuyuListActions';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  PinPlaceSheet,
  archiveSessionWithPinUndo,
  archiveTaskWithPinUndo,
  executePinChoice,
} from '../components/PinPlaceSheet';
import type { PinTarget } from '../components/PinPlaceSheet';
import { ProjectIconMark } from '../components/ProjectIconMark';
import { ProjectBotsAtWorkSheet } from '../components/ProjectBotsAtWorkSheet';
import { openRequestHeadline } from '../components/RequestCopy';
import { rowDustCoordinator } from '../components/RowDustOverlay';
import { TurnDots } from '../components/TurnDots';
import { NewSubSessionPage } from './NewSubSessionPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { PageTitleBar } from '../components/PageTitleBar';
import { computersWords } from '../yuyu/parity/YuyuComputersText';
import { YuyuProjectPage } from '../yuyu/parity/YuyuProjectPage';
import { CatalogHost } from '../yuyu/parity/YuyuCatalogHost';
import { projectActivityGroups, projectChangedText, projectListMessage } from '../yuyu/parity/YuyuProjectModel';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import type { ProjectEditStart } from '../yuyu/parity/YuyuProjectModel';
import { PopEntry } from '../components/PopMenu';
import { Scrim } from '../components/Scrim';
import { WorkflowMovedNotice, WorkflowRecordList, WorkflowRecordRow } from '../components/WorkflowRecord';
import { backSteps } from '../state/BackSteps';
import {
  movedNotice, recordLabel, recordLine, RECORD_SINCE_KEY, searchRecord, WorkflowRecords,
} from '../yuyu/YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../yuyu/YuyuWorkflowRecord';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { asksToStart } from '../yuyu/YuyuWorkflowSuggestion';

interface ProjectPinWireParams {
  path: string | null;
  pinned: boolean;
}

interface EditProjectTarget {
  hostId: string;
  project: Project;
  canSubmit?: () => boolean;
}

interface ProjectArchiveWireParams {
  path: string;
}

interface ProjectConfirmation {
  hostId: string;
  path: string;
  method: 'projects.archive' | 'projects.unarchive' | 'projects.remove';
  removal?: ProjectRemovalImpact;
  sameTarget: () => boolean;
  current: () => boolean;
}

function shortPathTail(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter((p: string): boolean => p.length > 0);
  if (parts.length <= 2) return clean;
  return `…/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

@Component
export struct ProjectPage {
  @ObjectLink @Watch('checkProjectConfirmation') store: AppStore;
  @Prop hostId: string = '';
  @Prop initialPath: string | null = null;
  @Prop computerList: '' | 'sessions' | 'saved' = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  onBack: () => void = () => {};
  onSwitchProject?: (path: string | null) => boolean;
  onSelectSession: (sessionId: string) => void = () => {};
  onNewSession: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenPanel: (hostId: string, projectPath: string, panel: 'files' | 'terminal' | 'changes' | 'artifacts',
    sessionId?: string) => void = () => {};
  onOpenRoutines: (hostId: string) => void = () => {};
  onOpenWorktreeSettings: (hostId: string, projectPath: string, projectName: string) => void = () => {};
  onOpenArchived: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenBotChats: OpenBotChats = () => {};
  @State private cardNode: HomeNode | null = null;
  @State private cardMenu: boolean = false;
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  /** Optional integration hook for New sub-session; inline NewSubSessionPage overlay used as fallback. */
  onOpenNewSubSession?: (parentFullSessionId: string) => void;

  /** Active path mutated IN-PLACE by the Plan D quick switcher without pushing onto the nav stack. */
  @State activePath: string | null = null;
  @State searchQuery: string = '';
  @State editTarget: EditProjectTarget | null = null;
  @State showImportSheet: boolean = false;
  @State showBotsWorkingSheet: boolean = false;
  @State showArchiveProjectConfirm: boolean = false;
  @State archivingProject: boolean = false;
  @State showRemoveConfirm: boolean = false;
  @State removeRunningCount: number = 0;
  @State private removalRevision: number = 0;
  @State removingProject: boolean = false;
  @State renameTarget: SessionSummary | null = null;
  @State archiveChildrenAsk: ArchiveChildrenAsk | null = null;
  @State pinTarget: PinTarget | null = null;
  @State subSessionParentId: string = '';
  @State private recordShown: boolean = false;
  @StorageLink(RECORD_SINCE_KEY) recordSince: number = 0;
  @State private nowMs: number = Date.now();
  private records: WorkflowRecords = new WorkflowRecords();
  private scroller: ListScroller = new ListScroller();
  private tickTimer: number = -1;
  private editStart?: () => ProjectEditStart | undefined;
  private pageGeneration: number = 0;
  private cardCurrent?: () => boolean;
  private pinCurrent?: () => boolean;
  private renameCurrent?: () => boolean;
  private childrenCurrent?: () => boolean;
  private confirmation?: ProjectConfirmation;

  aboutToAppear(): void {
    // The list groups scratch sessions under null. The archive uses '' for that group and null for all.
    this.activePath = IOS_PARITY_UI && this.initialPath === '' ? null : this.initialPath;
    if (this.computerList !== 'saved') this.store.refreshPendingAsks();
    this.tickTimer = setInterval((): void => {
      this.nowMs = Date.now();
    }, 15000);
  }

  aboutToDisappear(): void {
    this.pageGeneration++;
    this.confirmation = undefined;
    if (this.tickTimer >= 0) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostPlatform(): string {
    return this.store.hostById(this.hostId)?.platform ?? 'linux';
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private currentProject(): Project | undefined {
    if (this.activePath === null) return undefined;
    return this.store.projectFor(this.hostId, this.activePath);
  }

  private isNoProject(): boolean {
    return this.activePath === null;
  }

  private displayTitle(): string {
    if (this.activePath === null) return projectStrings(this.lang()).noProject;
    const p = this.currentProject();
    if (p !== undefined) return p.name;
    return this.activePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || this.activePath;
  }

  private switcherProjects(): Project[] {
    return this.store.projectsForHost(this.hostId)
      .filter((p: Project): boolean => p.archivedAt === undefined && !p.missing);
  }

  private hasDuplicateName(name: string): boolean {
    const list = this.switcherProjects();
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i].name === name) count++;
    }
    return count > 1;
  }

  private hostNodes(): HomeNode[] {
    const dustSessions = new Set<string>(this.store.dustHiddenSessionIds);
    const sessions = this.store.sessions.concat(this.store.subSessions)
      .filter((s: SessionSummary): boolean => s.hostId === this.hostId && !dustSessions.has(s.id));
    // The offline entry reads the same host list restored from disk. Neither entry is the scratch project.
    if (this.computerList) {
      const groups = buildHomeGroups(sessions, [], [], this.hostId, this.store.hostProjectsByHost);
      return groups.needsYou.concat(groups.running, groups.recent);
    }
    const dustTasks = new Set<string>(this.store.dustHiddenTaskIds);
    const tasks = this.store.tasks
      .filter((t): boolean => t.hostId === this.hostId && !dustTasks.has(`${t.hostId}/task/${t.id}`));
    const groups = buildHomeGroups(
      sessions,
      tasks,
      this.store.taskSessions,
      this.hostId,
      this.store.hostProjectsByHost,
      this.store.unlistedSessions(),
    );
    return groups.needsYou.concat(groups.running).concat(groups.recent);
  }

  private projectOwners(): Map<string, string> {
    return activeProjectOwnerByPath(this.store.projectsForHost(this.hostId));
  }

  private projectNodes(path: string | null = this.activePath): HomeNode[] {
    if (this.computerList) return this.hostNodes();
    const owners = this.projectOwners();
    return this.hostNodes().filter((node: HomeNode): boolean =>
      projectGroupPath(owners, node.projectPath, node.scratch) === path);
  }

  private filteredNodes(): HomeNode[] {
    const all = this.projectNodes();
    const q = this.searchQuery.trim();
    if (q.length === 0) return all;
    return all.filter((n: HomeNode): boolean => homeNodeMatchesQuery(n, q));
  }

  private sessionGroups(): ProjectSessionGroup[] {
    if (this.computerList) {
      return groupProjectSessions(this.filteredNodes(), 'activity', undefined, 'pin', undefined, this.nowMs);
    }
    const project = this.currentProject();
    const noProj = this.store.noProjectByHost[this.hostId];
    const sort: SessionSort = this.activePath === null
      ? (noProj?.sessionSort ?? 'activity')
      : (project?.sessionSort ?? 'activity');
    const order: string[] | undefined = this.activePath === null
      ? noProj?.sessionOrder
      : project?.sessionOrder;
    const nodes = this.filteredNodes();
    if (!IOS_PARITY_UI) return groupProjectSessions(nodes, sort, order, 'pin', undefined, this.nowMs);
    const rest = nodes.filter(node => !node.needsYou && !node.running);
    return projectActivityGroups(nodes).concat(groupProjectSessions(rest, sort, order, 'pin', undefined, this.nowMs));
  }

  /**
   * Read again for the inner list: the group a header was drawn with keeps the sessions of that
   * moment, so a new name or state would only show after leaving the page.
   */
  private groupNodes(key: string): HomeNode[] {
    return this.sessionGroups().find((group: ProjectSessionGroup): boolean => group.key === key)?.nodes ?? [];
  }

  private countForPath(path: string | null): number {
    return this.projectNodes(path).length;
  }

  private archivedCountInProject(): number {
    const owners = this.projectOwners();
    return this.store.archivedSessions.filter((s: SessionSummary): boolean =>
      s.hostId === this.hostId && projectGroupPath(owners, s.projectPath, s.scratch) === this.activePath).length;
  }

  private recorded(): RecordedWorkflow[] {
    return this.records.read(this.store.tasks, this.store.archivedSessions, this.store.botSessions,
      this.store.subSessions, this.store.sessions).of(this.hostId, this.activePath);
  }

  private foundInRecord(): RecordedWorkflow[] {
    return searchRecord(this.recorded(), this.searchQuery);
  }

  private movedLines(): string[] {
    return this.searchQuery.trim().length > 0 ? [] : movedNotice(this.recorded(), this.recordSince, this.lang());
  }

  private waitingElsewhere(): number {
    const allSessions = this.store.sessions.concat(this.store.subSessions).concat(this.store.botSessions);
    const askedInChats = botWorkAskedInChats(this.store.bots, this.store.botRequests, this.store.botSessions);
    const owners = this.projectOwners();
    let totalWaiting = 0;
    let inThisProject = 0;
    for (let i = 0; i < allSessions.length; i++) {
      const s = allSessions[i];
      if (s.archivedAt !== undefined || askedInChats.has(s.id)) continue;
      if (s.phase !== 'needs_you' && s.attention !== 'permission' && s.pendingRequestCount <= 0) continue;
      totalWaiting++;
      if (s.hostId === this.hostId && projectGroupPath(owners, s.projectPath, s.scratch) === this.activePath) {
        inThisProject++;
      }
    }
    return waitingPermissionCountElsewhere(totalWaiting, inThisProject);
  }

  private activeBotWorkSessions(): SessionSummary[] {
    if (this.activePath === null) return [];
    const owners = this.projectOwners();
    return this.store.botSessions.filter((s: SessionSummary): boolean =>
      s.archivedAt === undefined &&
      s.origin === 'bot_work' &&
      s.hostId === this.hostId &&
      projectGroupPath(owners, s.projectPath, s.scratch) === this.activePath &&
      (s.phase === 'running' || s.phase === 'needs_you'));
  }

  private activeBotsInProject(): BotView[] {
    const work = this.activeBotWorkSessions();
    const out: BotView[] = [];
    const seen = new Set<string>();
    let cachedSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
    const getSnapshots = (): ReadonlyArray<BotHomeHostSnapshot> => {
      if (cachedSnapshots === undefined) {
        cachedSnapshots = this.store.botHomeHostSnapshots();
      }
      return cachedSnapshots;
    };
    for (let i = 0; i < work.length; i++) {
      const found = this.store.resolveBotForSession(work[i].hostId, work[i].bot, getSnapshots);
      if (found === undefined) continue;
      const key = `${found.hostId}/${found.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(found);
    }
    return out;
  }

  private groupHeading(group: ProjectSessionGroup): string {
    const ps = projectStrings(this.lang());
    if (group.key === 'needs_you') return ps.needsYouTitle;
    if (group.key === 'running') return projectListMessage(this.lang(), 'running');
    switch (group.kind) {
      case 'pinned': return ps.pinned;
      case 'today': return ps.today;
      case 'yesterday': return ps.yesterday;
      case 'this_week': return ps.earlierThisWeek;
      case 'month': return formatMonthHeading(group.monthYear ?? new Date().getFullYear(), group.monthIndex ?? 0, this.lang());
      default: return ps.sessionsGroup;
    }
  }

  private sessionCountLabel(count: number): string {
    const ps = projectStrings(this.lang());
    return count === 1 ? ps.sessionCountOne : ps.sessionCountMany.replace('{n}', String(count));
  }

  private pendingAskPreview(node: HomeNode): string {
    if (!node.needsYou) return '';
    const sid = node.session?.id;
    if (sid === undefined) return '';
    const askState = this.store.pendingAsksBySession[sid];
    if (askState === undefined || askState.requests.length === 0) return '';
    // Its row already says so.
    if (asksToStart(askState.requests)) return '';
    return openRequestHeadline(askState.requests[0], node.projectPath, this.hostName(), this.lang());
  }

  private defaultAgent(): LiveAgent | undefined {
    return this.store.defaultStartAgentForHost(this.hostId);
  }

  private currentSort(): SessionSort {
    if (this.activePath === null) return this.store.noProjectByHost[this.hostId]?.sessionSort ?? 'activity';
    return this.currentProject()?.sessionSort ?? 'activity';
  }

  private setSort(sort: SessionSort): void {
    const group: SessionSortGroup = this.activePath === null
      ? { kind: 'no_project' }
      : { kind: 'project', projectPath: this.activePath };
    void this.store.setProjectSessionSortResult(this.hostId, sort, group).then((res: ActionResult): void => {
      if (!res.ok) {
        this.store.showToast(
          formatAppActionFailure('session_sort', res.error, this.lang()),
          '',
          undefined,
          'alert',
          4.5,
        );
      }
    });
  }

  private switchProjectInPlace(nextPath: string | null): void {
    if (this.activePath === nextPath) return;
    if (IOS_PARITY_UI && this.onSwitchProject && !this.onSwitchProject(nextPath)) return;
    if (this.confirmation) this.dismissProjectConfirmation(true);
    this.showRemoveConfirm = false;
    // Keep any open editTarget mounted so typed text is not dropped; its submit guard blocks writes while activePath differs.
    this.activePath = nextPath;
    this.searchQuery = '';
    this.store.refreshPendingAsks();
  }

  private projectEditSubmitGuard(hostId: string, project: Project): () => boolean {
    const owner = this.store.workflowOwner();
    const account = accountSession.sessionGeneration;
    const pairing = this.store.hostPairingKey(hostId);
    const path = project.path;
    const archivedAt = project.archivedAt;
    const pageGen = this.pageGeneration;
    return (): boolean => {
      if (this.pageGeneration !== pageGen || this.hostId !== hostId || this.activePath !== path) return false;
      if (!this.store.isHostConnected(hostId) || securityLock.snapshot().locked) return false;
      if (this.store.workflowOwner() !== owner || accountSession.sessionGeneration !== account ||
        this.store.hostPairingKey(hostId) !== pairing) {
        return false;
      }
      const live = this.store.projectFor(hostId, path);
      return live !== undefined && live.archivedAt === archivedAt;
    };
  }

  private openEditProject(start?: () => ProjectEditStart | undefined): void {
    const project = this.currentProject();
    if (project === undefined) return;
    const hostId = this.hostId;
    this.editStart = start;
    this.editTarget = {
      hostId,
      project,
      canSubmit: this.projectEditSubmitGuard(hostId, project),
    };
  }

  private captureProject(method: 'projects.archive' | 'projects.unarchive' | 'projects.remove'): ProjectConfirmation {
    const path = this.activePath ?? '';
    const project = this.currentProject();
    const archived = project?.archivedAt;
    const name = project?.name;
    const current = this.projectTarget();
    const sameTarget = (): boolean => this.activePath === path && current();
    const action: ProjectConfirmation = {
      hostId: this.hostId, path, method, sameTarget,
      current: (): boolean => {
        const now = this.currentProject();
        return sameTarget() && (now !== undefined) === (project !== undefined) && now?.archivedAt === archived &&
          now !== undefined && this.hostOnline() && (method === 'projects.remove' ?
            now.name === name :
            (archived !== undefined) === (method === 'projects.unarchive'));
      },
    };
    this.confirmation = action;
    return action;
  }

  private dismissProjectConfirmation(changed: boolean = false): void {
    this.confirmation = undefined;
    this.showArchiveProjectConfirm = false;
    this.showRemoveConfirm = false;
    if (changed) this.store.showToast(projectChangedText(this.lang() === 'zh-CN'));
  }

  private acceptProject(action: ProjectConfirmation): boolean {
    if (this.confirmation !== action) return false;
    if (action.current()) return true;
    this.dismissProjectConfirmation(true);
    return false;
  }

  private checkProjectConfirmation(): void {
    if (!IOS_PARITY_UI) return;
    if (this.cardMenu && this.cardCurrent && !this.cardCurrent()) this.cardMenu = false;
    if (this.pinTarget && this.pinCurrent && !this.pinCurrent()) this.pinTarget = null;
    if (this.renameTarget && this.renameCurrent && !this.renameCurrent()) this.renameTarget = null;
    if (this.archiveChildrenAsk && this.childrenCurrent && !this.childrenCurrent()) this.archiveChildrenAsk = null;
    if (this.confirmation && !this.archivingProject && !this.removingProject) this.acceptProject(this.confirmation);
  }

  private beginArchiveProject(restore: boolean): void {
    const action = this.captureProject(restore ? 'projects.unarchive' : 'projects.archive');
    if (!this.acceptProject(action)) return;
    if (restore) void this.toggleArchiveCurrentProject(action);
    else this.showArchiveProjectConfirm = true;
  }

  private async readRemoval(action: ProjectConfirmation): Promise<ProjectRemovalImpact | undefined> {
    if (!this.acceptProject(action)) return undefined;
    if (!this.store.projectRemovalImpact(action.hostId, action.path)) {
      this.store.showToast(removeProjectReading(this.lang()));
    }
    const impact = await this.store.readProjectRemovalImpact(action.hostId, action.path,
      (): boolean => this.confirmation === action && action.current()).catch((): undefined => undefined);
    if (!this.acceptProject(action)) return undefined;
    if (!impact) {
      this.dismissProjectConfirmation();
      this.store.showToast(removeProjectIncomplete(this.lang()));
    }
    return impact;
  }

  private async prepareRemoval(action: ProjectConfirmation): Promise<void> {
    const impact = await this.readRemoval(action);
    if (!impact || !this.acceptProject(action)) return;
    this.presentRemoval(action, impact);
  }

  private presentRemoval(action: ProjectConfirmation, impact: ProjectRemovalImpact): void {
    action.removal = impact;
    this.removeRunningCount = impact.runningCount;
    this.removalRevision++;
    this.showRemoveConfirm = true;
  }

  // At dispatch only the local lists can be checked synchronously. A changed list invalidates the queued write.
  private acceptRemoval(action: ProjectConfirmation): boolean {
    if (!this.acceptProject(action)) return false;
    if (action.removal && action.removal.signature ===
      this.store.projectRemovalImpact(action.hostId, action.path)?.signature) return true;
    this.dismissProjectConfirmation(true);
    return false;
  }

  private async beginRemoveProject(): Promise<void> {
    if (this.activePath === null) return;
    if (IOS_PARITY_UI) {
      if (this.showRemoveConfirm || this.removingProject) return;
      return this.prepareRemoval(this.captureProject('projects.remove'));
    }
    const path = this.activePath;
    const hostId = this.hostId;
    const nodes = this.projectNodes();
    const sessionIds: string[] = [];
    const runningSessions = new Set<string>();
    let runningTasks = 0;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.session !== undefined) {
        sessionIds.push(node.session.id);
        if (node.running) runningSessions.add(rawSessionIdOf(node.session.id, hostId));
      } else if (node.running) {
        runningTasks++;
      }
    }
    if (sessionIds.length > 0 && this.hostOnline()) {
      const requested = new Set<string>(sessionIds.map((id: string): string => rawSessionIdOf(id, hostId)));
      const work: RunningWork[] = await this.store.fetchRunningWork(hostId, sessionIds);
      if (hostId !== this.hostId || path !== this.activePath) return;
      for (let i = 0; i < work.length; i++) {
        const w = work[i];
        if (!requested.has(w.sessionId)) continue;
        if (w.turn || w.waiting > 0 || w.commands.length > 0 || w.tasks.length > 0 || w.subagents.length > 0) {
          runningSessions.add(w.sessionId);
        }
      }
    }
    this.removeRunningCount = runningTasks + runningSessions.size;
    this.showRemoveConfirm = true;
  }

  private async confirmRemoveProject(action?: ProjectConfirmation): Promise<void> {
    if (this.removingProject) return;
    if (IOS_PARITY_UI && (!action || action.method !== 'projects.remove' || !this.acceptProject(action))) return;
    if (this.activePath === null) return;
    this.removingProject = true;
    let ok = false;
    try {
      if (action) {
        const shown = action.removal;
        if (!shown) return;
        const latest = await this.readRemoval(action);
        if (!latest || !this.acceptProject(action)) return;
        // The host may have started different background work without changing a single list row.
        if (latest.signature !== shown.signature || JSON.stringify(latest.runningIds) !== JSON.stringify(shown.runningIds)) {
          this.presentRemoval(this.captureProject('projects.remove'), latest);
          this.store.showToast(removeProjectChanged(this.lang()));
          return;
        }
        if (!this.acceptRemoval(action)) return;
        ok = await this.store.removeProject(action.hostId, action.path, (): boolean => this.acceptRemoval(action));
      } else {
        ok = await this.store.removeProject(this.hostId, this.activePath);
      }
    } finally {
      this.removingProject = false;
    }
    if (action && (this.confirmation !== action || !action.sameTarget())) {
      if (this.confirmation === action) this.dismissProjectConfirmation(true);
      return;
    }
    this.confirmation = undefined;
    this.showRemoveConfirm = false;
    if (ok) {
      this.onBack();
    } else {
      this.store.showToast(projectStrings(this.lang()).couldNotRemoveProject, '', undefined, 'alert');
    }
  }

  private projectTarget(): () => boolean {
    const host = new CatalogHost(this.store, this.hostId);
    const bound = this.store.projectConnectionGuard(this.hostId);
    const path = this.activePath;
    const locks = securityLock.lockCount;
    return (): boolean => host.current() && bound() && this.hostId === host.id && this.activePath === path &&
      securityLock.lockCount === locks && !securityLock.snapshot().locked;
  }

  private nodeTarget(node: HomeNode): () => boolean {
    const current = this.projectTarget();
    const session = node.session;
    const sameRow = session ? this.store.sessionWriteGuard(session.id, false, session) :
      node.task ? this.store.taskWriteGuard(node.hostId, node.task.id, node.task) : undefined;
    return (): boolean => {
      if (!current() || node.hostId !== this.hostId ||
        projectGroupPath(this.projectOwners(), node.projectPath, node.scratch) !== this.activePath) return false;
      return sameRow !== undefined && sameRow();
    };
  }

  private actOnCard(row: ListRow, action?: ListAction): void {
    if (row.hostId !== this.hostId || !this.hostOnline()) return;
    const node = listNode(this.store, row);
    if (!node || projectGroupPath(this.projectOwners(), node.projectPath, node.scratch) !== this.activePath) return;
    if (!action) {
      this.cardCurrent = this.nodeTarget(node);
      this.cardNode = node;
      this.cardMenu = true;
    } else if (action === 'confirmDelete') this.dissolveNode(node);
    else if (action === 'archive') void this.archiveNode(node);
    else if (action === 'pin' || action === 'unpin') this.openNodePinPlaces(node);
    else if (action === 'read' || action === 'unread') {
      if (node.task) void this.store.updateTask(node.hostId, node.task.id, { unread: action === 'unread' });
      else if (node.session) void this.store.markSessionUnread(node.session.id, action === 'unread');
    }
  }

  @Builder
  private CardMenu() {
    if (this.cardNode) {
      this.NodeContextMenu(this.cardNode!, this.cardCurrent);
    }
  }

  private dissolveNode(node: HomeNode): void {
    if (IOS_PARITY_UI) {
      const target = this.nodeTarget(node);
      const session = node.session;
      const current = (): boolean => target() && (!session || (session.origin !== 'bot_work' &&
        this.store.findSession(session.id)?.origin !== 'bot_work'));
      const expired = (): void => this.store.showToast(projectChangedText(this.lang() === 'zh-CN'));
      confirmNodeDelete(this.getUIContext(), this.store, this.lang(), this.palette, node, current,
        () => this.removeNode(node, current), expired);
    } else this.removeNode(node);
  }

  private removeNode(node: HomeNode, current?: () => boolean): void {
    const failure = (): void => this.store.showToast(current && !current() ?
      projectChangedText(this.lang() === 'zh-CN') : sessionStrings(this.lang()).actionFailed, '', undefined, 'alert');
    const compId = `proj-node-${node.id}`;
    if (node.kind === 'task' && node.task !== undefined) {
      rowDustCoordinator.dissolveTask(
        this.getUIContext(),
        this.store,
        node.hostId,
        node.task.id,
        compId,
        this.palette.app,
        current ? failure : undefined,
        current,
      );
    } else if (node.session !== undefined) {
      rowDustCoordinator.dissolveSession(
        this.getUIContext(),
        this.store,
        node.session.id,
        compId,
        this.palette.app,
        current ? failure : undefined,
        current,
      );
    }
  }

  private currentContainerPinTarget(): PinTarget {
    if (this.activePath === null) {
      const np = this.store.noProjectByHost[this.hostId];
      return {
        kind: 'no_project',
        hostId: this.hostId,
        hostName: this.hostName(),
        title: projectStrings(this.lang()).noProject,
        projectPath: null,
        currentScope: effectiveContainerPinScope(np?.pinnedAt, np?.pinScope),
        outOfView: true,
      };
    }
    const p = this.currentProject();
    return {
      kind: 'project',
      hostId: this.hostId,
      hostName: this.hostName(),
      title: this.displayTitle(),
      projectPath: this.activePath,
      currentScope: effectiveContainerPinScope(p?.pinnedAt, p?.pinScope),
      outOfView: true,
    };
  }

  private currentContainerPinModel(): PinMenuModel {
    const target = this.currentContainerPinTarget();
    return buildPinMenuModel({
      kind: target.kind,
      currentScope: target.currentScope,
      showComputerPlace: this.store.showsComputerPinPlace(),
      supportsSidebarPins: this.store.hostSupportsSidebarPins(this.hostId),
      hostName: target.hostName,
      pinnable: this.activePath === null || this.currentProject() !== undefined,
    });
  }

  private currentContainerPinOpensPlaces(): boolean {
    const m = this.currentContainerPinModel();
    return !m.singlePlace || (!m.showUnpin && m.options.length === 1 && m.options[0].disabled);
  }

  private triggerCurrentContainerPin(unpin?: boolean): void {
    const target = this.currentContainerPinTarget();
    const model = this.currentContainerPinModel();
    const direct = model.singlePlace && (model.showUnpin || !model.options[0].disabled);
    if (unpin !== undefined && unpin !== (direct && model.showUnpin)) return;
    if (direct) {
      void executePinChoice(
        this.store,
        target,
        model.showUnpin ? null : 'sidebar',
        this.lang(),
        this.getUIContext(),
      );
      return;
    }
    if (IOS_PARITY_UI) {
      const current = this.projectTarget();
      const pin = this.store.projectPinGuard(this.hostId, this.activePath);
      this.pinCurrent = (): boolean => current() && pin();
    }
    this.pinTarget = target;
  }

  private openNodePinPlaces(node: HomeNode): void {
    if (IOS_PARITY_UI) {
      if (!canPinHomeNode(node)) return;
      const current = this.nodeTarget(node);
      const pin = node.session ? this.store.sessionPinGuard(node.session.id) : undefined;
      this.pinCurrent = (): boolean => current() && (!pin || pin());
    }
    const isTask = node.kind === 'task' && node.task !== undefined;
    this.pinTarget = {
      kind: isTask ? 'task' : 'session',
      hostId: node.hostId,
      hostName: this.store.hostById(node.hostId)?.name ?? node.hostName,
      title: homeNodeTitle(node),
      sessionId: isTask ? undefined : node.session?.id,
      taskId: isTask ? node.task?.id : undefined,
      isScratch: !isTask && (node.scratch || node.projectPath.length === 0),
      currentScope: effectiveSessionPinScope(node.pinnedAt, node.pinScope),
      outOfView: true,
    };
  }

  private async toggleArchiveCurrentProject(action?: ProjectConfirmation): Promise<void> {
    if (IOS_PARITY_UI && (!action || action.method === 'projects.remove' || !this.acceptProject(action))) return;
    const project = this.currentProject();
    if (project === undefined || !this.hostOnline() || this.archivingProject) return;
    this.archivingProject = true;
    const method = action?.method ?? (project.archivedAt !== undefined ? 'projects.unarchive' : 'projects.archive');
    const params: ProjectArchiveWireParams = { path: action?.path ?? project.path };
    try {
      if (action) {
        await this.store.requestHost(action.hostId, method, params, undefined,
          (): boolean => this.acceptProject(action), 'noReplay');
        if (this.confirmation !== action || !action.sameTarget()) return;
      } else {
        await this.store.requestHost(this.hostId, method, params);
      }
      await this.store.refreshHostProjects(action?.hostId ?? this.hostId);
      if (action && (this.confirmation !== action || !action.sameTarget())) return;
      this.confirmation = undefined;
      this.showArchiveProjectConfirm = false;
      if (method === 'projects.archive') {
        this.onBack();
      }
    } catch (error) {
      if (!action) throw error as Error;
      if (this.acceptProject(action)) this.store.showToast(homeNewSessionStrings(this.lang()).couldNotSaveProject);
    } finally {
      this.archivingProject = false;
      this.checkProjectConfirmation();
    }
  }

  private uiContext(): common.UIAbilityContext | undefined {
    try {
      return this.getUIContext().getHostContext() as common.UIAbilityContext;
    } catch {
      return undefined;
    }
  }

  private openNewSubSessionFor(fullSessionId: string): void {
    if (this.onOpenNewSubSession !== undefined) {
      this.onOpenNewSubSession(fullSessionId);
    } else {
      this.subSessionParentId = fullSessionId;
    }
  }

  private async archiveNode(node: HomeNode): Promise<void> {
    if (node.kind === 'task' && node.task !== undefined) {
      await archiveTaskWithPinUndo(this.store, node.hostId, node.task.id, this.lang());
    } else if (node.session !== undefined) {
      if (IOS_PARITY_UI) {
        const live = this.store.findSession(node.session.id);
        if (!live || isActiveBotWork(live)) return;
      }
      const kids = userSubSessionsOf(this.store, node.session.id);
      const hasRunningKid = kids.some((k: SessionSummary): boolean => 
      k.phase === 'running' || k.phase === 'background' || k.phase === 'needs_you');
      if (kids.length > 0 && hasRunningKid) {
        if (IOS_PARITY_UI) this.childrenCurrent = this.nodeTarget(node);
        this.archiveChildrenAsk = { hostId: node.hostId, summary: node.session, kids };
        return;
      }
      await archiveSessionWithPinUndo(this.store, node.session.id, this.lang());
    }
  }

  private async toggleUnreadNode(node: HomeNode): Promise<void> {
    if (node.kind === 'task' && node.task !== undefined) {
      await this.store.updateTask(node.hostId, node.task.id, { unread: !node.task.unread });
    } else if (node.session !== undefined) {
      await this.store.markSessionUnread(node.session.id, !node.session.unread);
    }
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  @Builder
  private SwitcherMenu() {
    Menu() {
      MenuItem({
        content: projectStrings(this.lang()).noProject,
        labelInfo: `${this.activePath === null ? '✓ ' : ''}${this.countForPath(null)}`,
      })
        .onClick((): void => this.switchProjectInPlace(null));

      ForEach(this.switcherProjects(), (p: Project) => {
        MenuItem({
          content: this.hasDuplicateName(p.name) ? `${p.name} (${shortPathTail(p.path)})` : p.name,
          labelInfo: `${this.activePath === p.path ? '✓ ' : ''}${this.countForPath(p.path)}`,
        })
          .onClick((): void => this.switchProjectInPlace(p.path));
      }, (p: Project): string => p.path);

      if (this.activePath !== null && this.currentProject() !== undefined) {
        MenuItemGroup() {
          MenuItem({ content: homeNewSessionStrings(this.lang()).editProjectEllipsis })
            .onClick((): void => { this.openEditProject(); });
        }
      }
    }
  }

  @Builder
  private TrailingMenu() {
    Menu() {
      if (this.activePath !== null) {
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).files })
            .onClick((): void => this.onOpenPanel(this.hostId, this.activePath!, 'files'));
          MenuItem({ content: terminalPageText(this.lang()).terminal })
            .onClick((): void => {
              if (this.activePath !== null) this.onOpenPanel(this.hostId, this.activePath, 'terminal');
            });
          MenuItem({ content: projectStrings(this.lang()).changes })
            .onClick((): void => this.onOpenPanel(this.hostId, this.activePath!, 'changes'));
          MenuItem({ content: projectStrings(this.lang()).artifacts })
            .onClick((): void => this.onOpenPanel(this.hostId, this.activePath!, 'artifacts'));
        }
      }

      MenuItemGroup({ header: this.lang() === 'zh-CN' ? '排序方式' : 'Sort by' }) {
        MenuItem({
          content: this.lang() === 'zh-CN' ? '最近活跃' : 'Recent activity',
          labelInfo: this.currentSort() === 'activity' ? '✓' : '',
        })
          .onClick((): void => this.setSort('activity'));
        MenuItem({
          content: this.lang() === 'zh-CN' ? '创建时间' : 'Created',
          labelInfo: this.currentSort() === 'created' ? '✓' : '',
        })
          .onClick((): void => this.setSort('created'));
        MenuItem({
          content: this.lang() === 'zh-CN' ? '名称' : 'Name',
          labelInfo: this.currentSort() === 'name' ? '✓' : '',
        })
          .onClick((): void => this.setSort('name'));
      }

      if (this.activePath === null) {
        MenuItemGroup() {
          if (this.currentContainerPinOpensPlaces()) {
            MenuItem({ content: pinStrings(this.lang()).pinAction, labelInfo: '›' })
              .enabled(this.hostOnline())
              .onClick((): void => this.triggerCurrentContainerPin());
          } else {
            MenuItem({
              content: this.currentContainerPinModel().showUnpin
                ? pinStrings(this.lang()).unpinAction
                : pinStrings(this.lang()).pinAction,
            })
              .enabled(this.hostOnline())
              .onClick((): void => this.triggerCurrentContainerPin());
          }
        }
      } else {
        MenuItemGroup() {
          if (this.currentProject() !== undefined) {
            if (this.currentContainerPinOpensPlaces()) {
              MenuItem({ content: pinStrings(this.lang()).pinAction, labelInfo: '›' })
                .enabled(this.hostOnline())
                .onClick((): void => this.triggerCurrentContainerPin());
            } else {
              MenuItem({
                content: this.currentContainerPinModel().showUnpin
                  ? pinStrings(this.lang()).unpinAction
                  : pinStrings(this.lang()).pinAction,
              })
                .enabled(this.hostOnline())
                .onClick((): void => this.triggerCurrentContainerPin());
            }
            MenuItem({ content: homeNewSessionStrings(this.lang()).editProjectEllipsis })
              .onClick((): void => { this.openEditProject(); });
          }
          MenuItem({ content: projectStrings(this.lang()).importSessionsEllipsis })
            .enabled(this.hostOnline())
            .onClick((): void => { this.showImportSheet = true; });
          MenuItem({ content: projectStrings(this.lang()).worktreeSettingsEllipsis })
            .onClick((): void => this.onOpenWorktreeSettings(this.hostId, this.activePath!, this.displayTitle()));
        }
        MenuItemGroup() {
          if (this.currentProject() !== undefined) {
            if (this.currentProject()!.archivedAt !== undefined) {
              MenuItem({ content: homeNewSessionStrings(this.lang()).archiveProjectUnarchive })
                .enabled(this.hostOnline())
                .onClick((): void => { void this.toggleArchiveCurrentProject(); });
            } else {
              MenuItem({ content: homeNewSessionStrings(this.lang()).archiveProjectEllipsis })
                .enabled(this.hostOnline())
                .onClick((): void => { this.showArchiveProjectConfirm = true; });
            }
          }
          MenuItem({ content: projectStrings(this.lang()).removeProjectEllipsis })
            .onClick((): void => { void this.beginRemoveProject(); });
        }
      }
    }
  }

  private stopSession(id: string, current?: () => boolean): void {
    if (!IOS_PARITY_UI) {
      void this.store.sessionAction(id, 'cancel');
      return;
    }
    const canStop = (): boolean => {
      const session = this.store.findSession(id);
      return (!current || current()) && session !== undefined && hasOpenTurn(session);
    };
    if (!canStop()) return;
    void this.store.sessionActionResult(id, 'cancel', canStop).then((result: ActionResult): void => {
      if (!result.ok && (!current || current())) {
        this.store.showToast(formatAppActionFailure('overview_stop_job', result.error, this.lang()), '', undefined, 'alert');
      }
    });
  }

  @Builder
  private NodeContextMenu(node: HomeNode, current?: () => boolean) {
    Menu() {
      if (node.session !== undefined && hasOpenTurn(node.session)) {
        MenuItemGroup() {
          MenuItem({ content: homeNewSessionStrings(this.lang()).stopAction })
            .onClick((): void => this.stopSession(node.session!.id, current));
        }
      }

      MenuItemGroup() {
        if (canPinHomeNode(node)) {
          MenuItem({
            content: pinStrings(this.lang()).pinAction,
            labelInfo: '›',
          })
            .onClick((): void => { if (!current || current()) this.openNodePinPlaces(node); });
        }

        if (!IOS_PARITY_UI || !node.session || this.store.canEditSession(node.session)) {
          MenuItem({
            content: (node.session?.unread || node.task?.unread)
              ? homeNewSessionStrings(this.lang()).markAsReadAction
              : homeNewSessionStrings(this.lang()).markAsUnreadAction,
          })
            .onClick((): void => { if (!current || current()) void this.toggleUnreadNode(node); });
        }

        if (node.session !== undefined) {
          if (!IOS_PARITY_UI || this.store.canEditSession(node.session)) {
            MenuItem({ content: homeNewSessionStrings(this.lang()).renameEllipsis })
              .onClick((): void => {
                if (current && !current()) return;
                if (IOS_PARITY_UI) {
                  const editable = this.store.sessionWriteGuard(node.session!.id, true);
                  if (!editable()) return;
                  this.renameCurrent = (): boolean => (!current || current()) && editable();
                }
                this.renameTarget = node.session!;
              });
          }

          if (this.store.canMuteHost(node.hostId)) {
            MenuItem({
              content: this.store.isSessionMuted(node.session.id)
                ? homeNewSessionStrings(this.lang()).unmuteNotifications
                : homeNewSessionStrings(this.lang()).muteNotifications,
            })
              .onClick((): void => {
                if (current && !current()) return;
                const muted = this.store.isSessionMuted(node.session!.id);
                void this.store.toggleSessionMutedAction(node.session!.id, !muted, this.lang());
              });
          }
        }
      }

      if (node.session !== undefined) {
        MenuItemGroup() {
          if ((!IOS_PARITY_UI || this.store.canEditSession(node.session)) &&
            this.store.canForkSession(node.hostId, node.session.agentId)) {
            MenuItem({ content: homeNewSessionStrings(this.lang()).forkAction })
              .enabled(this.hostOnline())
              .onClick((): void => {
                if (current && !current()) return;
                void this.store.forkSession(node.session!.id).then((newId: string | null): void => {
                  if (newId !== null && (!current || current())) this.onSelectSession(newId);
                });
              });
          }
          MenuItem({ content: homeNewSessionStrings(this.lang()).newSubSessionAction })
            .enabled(this.hostOnline())
            .onClick((): void => { if (!current || current()) this.openNewSubSessionFor(node.session!.id); });
        }

        if (primaryPullRequestOf(node.session) !== undefined || resumeCommandOf(node.session) !== null) {
          MenuItemGroup() {
            if (primaryPullRequestOf(node.session) !== undefined) {
              MenuItem({
                content: homeNewSessionStrings(this.lang()).pullRequestNumber.replace(
                  '{n}',
                  String(primaryPullRequestOf(node.session!)!.number),
                ),
              })
                .onClick((): void => {
                  const pr = primaryPullRequestOf(node.session!);
                  if (pr !== undefined) openPullRequestLink(this.uiContext(), pr.url);
                });
            }
            if (resumeCommandOf(node.session) !== null) {
              MenuItem({ content: homeNewSessionStrings(this.lang()).copyResumeCommand })
                .onClick((): void => copyResumeCommandToClipboard(node.session!, this.store, this.lang()));
            }
          }
        }
      }

      MenuItemGroup() {
        if (node.session === undefined || (node.session.parentId === undefined &&
          (!IOS_PARITY_UI || !isActiveBotWork(node.session)))) {
          if (node.session !== undefined && userSubSessionsOf(this.store, node.session.id).length > 0) {
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveAllAction })
              .onClick((): void => { if (!current || current()) void this.archiveNode(node); });
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveOnlyThisAction })
              .onClick((): void => {
                if (current && !current()) return;
                void archiveSessionWithPinUndo(this.store, node.session!.id, this.lang(), false);
              });
          } else {
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveAction })
              .onClick((): void => { if (!current || current()) void this.archiveNode(node); });
          }
        }
        if (!IOS_PARITY_UI || node.session?.origin !== 'bot_work') {
          MenuItem({ content: homeNewSessionStrings(this.lang()).deleteSessionEllipsis })
            .onClick((): void => { if (!current || current()) this.dissolveNode(node); });
        }
      }
    }
  }

  @Builder
  private NodeSwipeEnd(node: HomeNode) {
    Row({ space: 6 }) {
      Button(this.lang() === 'zh-CN' ? '归档' : 'Archive', { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.ink3)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => { void this.archiveNode(node); });

      Button(projectStrings(this.lang()).deleteAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.dangerStrong)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => this.dissolveNode(node));
    }
    .padding({ left: 8 })
    .height('100%');
  }

  @Builder
  private BotsWorkingSheet() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => { this.showBotsWorkingSheet = false; } });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row() {
          Text(projectStrings(this.lang()).botsWorkingHere)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.nsClose)
          .onClick((): void => { this.showBotsWorkingSheet = false; });
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        ForEach(this.activeBotWorkSessions(), (s: SessionSummary) => {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(s.bot?.botName ?? s.title)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(s.title)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            Text(projectStrings(this.lang()).viewWorkSession)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(13)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.showBotsWorkingSheet = false;
            this.onSelectSession(s.id);
          });
        }, (s: SessionSummary): string => s.id);
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset })
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private ArchiveProjectConfirmModal(action: ProjectConfirmation | undefined) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.archivingProject) this.dismissProjectConfirmation();
        } });

      Column({ space: 12 }) {
        Text(homeNewSessionStrings(this.lang()).archiveProjectTitle.replace('{name}', this.displayTitle()))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
        Text(homeNewSessionStrings(this.lang()).archiveProjectBody.replace('{host}', this.hostName()))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        Row({ space: 10 }) {
          Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .enabled(!this.archivingProject)
            .onClick((): void => { this.dismissProjectConfirmation(); });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.archivingProject) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
              }
              Text(homeNewSessionStrings(this.lang()).archiveProjectAction)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill);
            }
          }
          .backgroundColor(this.palette.control)
          .borderRadius(13)
          .height(42)
          .layoutWeight(1)
          .enabled(!this.archivingProject)
          .onClick((): void => { void this.toggleArchiveCurrentProject(action); });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RemoveConfirmModal(action: ProjectConfirmation | undefined) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.removingProject) this.dismissProjectConfirmation();
        } });

      Column({ space: 12 }) {
        Text(projectStrings(this.lang()).removeProjectTitle.replace('{name}', this.displayTitle()))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
        if (IOS_PARITY_UI && action?.removal) {
          Text(projectRemovalSummary(this.lang(), action.removal.sessionCount, action.removal.archivedCount))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .width('100%');
        }
        Text(projectStrings(this.lang()).removeProjectFolderStays.replace('{host}', this.hostName()))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        if (this.removeRunningCount > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
            Text(formatCount(
              this.removeRunningCount,
              projectStrings(this.lang()).removeProjectRunningStopOne,
              projectStrings(this.lang()).removeProjectRunningStop,
            ))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.dangerStrong)
              .layoutWeight(1);
          }
          .width('100%')
          .padding(10)
          .borderRadius(11)
          .backgroundColor(this.palette.dangerTint);
        }
        Row({ space: 10 }) {
          Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .enabled(!this.removingProject)
            .onClick((): void => { this.dismissProjectConfirmation(); });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.removingProject) {
                TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 11, reduceMotion: this.store.reduceMotion });
              }
              Text(projectStrings(this.lang()).removeProjectAction)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF');
            }
          }
          .backgroundColor(this.palette.dangerStrong)
          .borderRadius(13)
          .height(42)
          .layoutWeight(1)
          .enabled(!this.removingProject)
          .onClick((): void => { void this.confirmRemoveProject(action); });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
    }
    .width('100%')
    .height('100%');
  }

  private workflowKey(node: HomeNode): string {
    const line = homeWorkflowLine(this.store, node, Date.now(), this.lang());
    return line === undefined ? '' : workflowLineText(line);
  }

  private projectChoices(total?: number): PopEntry[] {
    const counts = new Map<string, number>();
    const owners = this.projectOwners();
    // The tree omits Bot parents. Use the same parent set as the destination list.
    const home = emptyHome();
    home.botSessions = this.store.botSessions;
    for (const node of projectRoots(home, this.hostNodes())) {
      const key = projectGroupPath(owners, node.projectPath, node.scratch) ?? '';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    // Only work listed on Home contributes to the switcher. A private job
    // temporarily shown while it runs must not increase the folder count.
    const hidden = new Set<string>(this.store.dustHiddenSessionIds);
    const seen = new Set<string>();
    for (const s of this.store.botSessions) {
      if (s.hostId !== this.hostId || s.origin !== 'bot_work' || !s.bot || s.archivedAt !== undefined ||
        hidden.has(s.id) || seen.has(s.id)) continue;
      const key = projectGroupPath(owners, s.projectPath, s.scratch);
      if (!key) continue;
      const shown = s.bot.visibility === undefined ?
        this.store.botById(s.bot.homeHostId || s.hostId, s.bot.botId)?.showWorkInProjects : s.bot.visibility === 'project';
      if (!shown) continue;
      seen.add(s.id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (total !== undefined) counts.set(this.activePath ?? '', total);
    const projects = this.switcherProjects();
    const names = new Map<string, number>();
    for (const project of projects) names.set(project.name, (names.get(project.name) ?? 0) + 1);
    const items = [PopEntry.row(projectStrings(this.lang()).noProject, 'folder', () => this.switchProjectInPlace(null))
      .checked(this.activePath === null).says(String(counts.get('') ?? 0))];
    for (const project of projects) {
      const name = (names.get(project.name) ?? 0) > 1 ? project.name + ' (' + shortPathTail(project.path) + ')' : project.name;
      items.push(PopEntry.row(name, 'folder', () => this.switchProjectInPlace(project.path))
        .checked(this.activePath === project.path).says(String(counts.get(project.path) ?? 0)));
    }
    return items;
  }

  private panelSessionId(): string {
    const host = this.store.hostById(this.hostId);
    if (!host || !this.activePath) return '';
    const nodes = this.projectNodes().filter(node => node.session && node.session.id &&
      node.session.archivedAt === undefined && !['removed', 'gone', 'missing'].includes(node.session.worktree?.state ?? ''));
    return buildHomeProjectRowModel(host, this.currentProject(), nodes).panelSession?.id ?? '';
  }

  @Builder
  private ClassicHeader() {
    // Plan D centered dual-line top header
    Row({ space: 8 }) {
      // Badged circular Liquid Glass back button
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width(38)
          .height(38)
          .borderRadius(19)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });
        BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        if (this.waitingElsewhere() > 0) {
          Text(this.waitingElsewhere() > 99 ? '99+' : String(this.waitingElsewhere()))
            .fontSize(10)
            .maxFontScale(1)
            .fontWeight(FontWeight.Bold)
            .fontColor('#FFFFFF')
            .padding({ left: 4, right: 4 })
            .height(16)
            .constraintSize({ minWidth: 16 })
            .textAlign(TextAlign.Center)
            .borderRadius(999)
            .backgroundColor(this.palette.attDot)
            .position({ x: 26, y: -5 });
        }
      }
      .width(38)
      .height(38)
      .borderRadius(19)
      .border({ width: 0.5, color: this.glassBorder() })
      .shadow(this.glassShadow())
      .onClick((): void => this.onBack());

      // Centered Plan D dual-line quick switcher button
      Column({ space: 2 }) {
        Row({ space: 6 }) {
          ProjectIconMark({
            icon: this.isNoProject() ? undefined : this.currentProject()?.icon,
            markSize: 15,
            fallbackKind: this.isNoProject() ? 'dashed' : 'folder',
            repo: this.activePath !== null && this.store.projectIsRepo(this.hostId, this.activePath),
            defaultIconTint: this.palette.ink2,
            palette: this.palette,
          });
          Text(this.displayTitle())
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 180 });
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'chevron-down', iconSize: 10, tint: this.palette.ink3 });
          }
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor(this.palette.subtle);
        }
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center);

        Row({ space: 4 }) {
          HostIcon({ platform: this.hostPlatform(), iconSize: 11, tint: this.palette.ink3 });
          Text(`${this.hostName()} · ${this.sessionCountLabel(this.projectNodes().length)}`)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(VerticalAlign.Center)
        .justifyContent(FlexAlign.Center);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Center)
      .bindMenu(this.SwitcherMenu);

      // Trailing active Bots-at-work avatar pill + `...` menu button
      Row({ space: 6 }) {
        if (this.activeBotsInProject().length > 0) {
          Row({ space: 4 }) {
            ForEach(this.activeBotsInProject().slice(0, 2), (bot: BotView) => {
              BotAvatarView({
                avatar: bot.avatar,
                avatarSize: 22,
                status: bot.status,
                fallbackName: bot.name,
                ground: this.palette.card,
                botHostId: bot.hostId,
                botId: bot.id,
                botUpdatedAt: bot.updatedAt,
                customImageUrl: this.store.botAvatarUrl(bot.hostId, bot.id),
                palette: this.palette,
                isDark: this.isDark,
                quiet: true,
                reduceMotion: this.store.reduceMotion,
              });
            }, (bot: BotView): string => `${bot.hostId}/${bot.id}:${bot.status}:${botFaceKey(bot)}:${this.store.botAvatarUrl(bot.hostId, bot.id)}`);
          }
          .height(34)
          .padding({ left: 6, right: 6 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => { this.showBotsWorkingSheet = true; });
        }

        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(38)
            .height(38)
            .borderRadius(19)
            .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.card,
            });
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(38)
        .height(38)
        .borderRadius(19)
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow(this.glassShadow())
        .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.ovMore)
        .bindMenu(this.TrailingMenu);
      }
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
    .alignItems(VerticalAlign.Center);
  }

  private emptyMessage(): string {
    const ps = projectStrings(this.lang());
    if (this.computerList) return ps.noSessionsYet;
    if (IOS_PARITY_UI) {
      if (this.searchQuery.trim()) return projectListMessage(this.lang(), 'search');
      if (!this.hostOnline()) return ps.offline;
      if (this.store.failedListHosts.includes(this.hostId)) return projectListMessage(this.lang(), 'failed');
      if (!this.store.demoOnly && !this.store.sessionCardListReady(this.hostId)) return ps.readingDots;
    }
    return this.isNoProject() ? ps.noSessionsOutsideProject.replace('{host}', this.hostName()) :
      ps.sessionsStartedInProject.replace('{name}', this.displayTitle());
  }

  @Builder
  private SessionList() {
    // Live in-page search bar
    if (this.projectNodes().length > 0 || this.searchQuery.length > 0) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
        TextInput({
          text: this.searchQuery,
          placeholder: formatCount(
            this.projectNodes().length,
            projectStrings(this.lang()).searchSessionsPromptOne,
            projectStrings(this.lang()).searchSessionsPrompt,
          ),
        })
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(Color.Transparent)
          .layoutWeight(1)
          .constraintSize({ minHeight: 38 })
          .padding(0)
          .onChange((val: string): void => { this.searchQuery = val; });
        if (this.searchQuery.length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(28)
          .height(28)
          .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.nsClose)
          .onClick((): void => { this.searchQuery = ''; });
        }
      }
      .constraintSize({ minHeight: 40 })
      .padding({ left: 12, right: 10 })
      .margin({ left: 16, right: 16, bottom: 8 })
      .borderRadius(12)
      .backgroundColor(this.palette.subtle);
    }

    // Grouped sessions list
    List({ space: 4, scroller: this.scroller }) {
      if (this.movedLines().length > 0) {
        ListItem() {
          WorkflowMovedNotice({
            lines: this.movedLines(), palette: this.palette, language: this.lang(),
            textSizeIndex: this.store.textSizeIndex, onRead: (): void => { this.recordSince = 0; },
          });
        }
        .padding({ left: 16, right: 16, top: 4, bottom: 4 });
      }
      if (this.sessionGroups().length === 0 && this.foundInRecord().length === 0) {
        ListItem() {
          Column({ space: 8 }) {
            ProjectIconMark({
              icon: this.isNoProject() ? undefined : this.currentProject()?.icon,
              markSize: 28,
              fallbackKind: this.isNoProject() ? 'dashed' : 'folder',
              repo: this.activePath !== null && this.store.projectIsRepo(this.hostId, this.activePath),
              defaultIconTint: this.palette.faint,
              palette: this.palette,
            });
            Text(this.isNoProject()
              ? projectStrings(this.lang()).noSessionsOutsideProject.replace('{host}', this.hostName())
              : projectStrings(this.lang()).sessionsStartedInProject.replace('{name}', this.displayTitle()))
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center)
              .width('80%');
          }
          .width('100%')
          .padding({ top: 48, bottom: 48 })
          .alignItems(HorizontalAlign.Center);
        }
      } else {
        ForEach(this.sessionGroups(), (group: ProjectSessionGroup) => {
          ListItem() {
            Row({ space: 6 }) {
              if (group.kind === 'pinned') {
                YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.ink3 });
              }
              Text(this.groupHeading(group))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Text(String(group.nodes.length))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint);
            }
            .width('100%')
            .padding({ left: 20, right: 20, top: 10, bottom: 4 })
            .alignItems(VerticalAlign.Center);
          }

          ForEach(this.groupNodes(group.key), (node: HomeNode) => {
            ListItem() {
              Column({ space: 4 }) {
                if (node.kind === 'task') {
                  HomeTaskNodeCard({
                    store: this.store,
                    node,
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    nowMs: this.nowMs,
                    onSelectSession: (sid: string): void => this.onSelectSession(sid),
                    onOpenTask: this.onOpenTask,
                  });
                } else {
                  HomeSessionNodeCard({
                    store: this.store,
                    node,
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    nowMs: this.nowMs,
                    onSelectSession: (sid: string): void => this.onSelectSession(sid),
                  });
                }

                // Immediate pending ask preview line from app-wide RequestStore
                if (this.pendingAskPreview(node).length > 0) {
                  Row({ space: 6 }) {
                    Text(this.pendingAskPreview(node))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.att)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding({ left: 66, right: 20, bottom: 6 })
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => {
                    if (node.session !== undefined) this.onSelectSession(node.session.id);
                  });
                }
              }
              .width('100%')
              .id(`proj-node-${node.id}`)
              .bindContextMenu(this.NodeContextMenu(node), ResponseType.LongPress);
            }
            .swipeAction({
              end: { builder: (): void => this.NodeSwipeEnd(node) },
            });
          }, (node: HomeNode): string =>
            `${homeNodeKey(node)}:${this.workflowKey(node)}:${this.pendingAskPreview(node)}:${homeNodeTitle(node)}:${this.store.swarmRevision}:${node.session !== undefined ? this.store.runningSubagentCount(node.session.id) : 0}/${node.session !== undefined ? this.store.allSubagentsOf(node.session.id).length : 0}/${this.store.showFinishedSubagents ? 1 : 0}:${this.store.hostSupportsSidebarPins(node.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}`);
        }, (group: ProjectSessionGroup): string => `${group.key}:${group.nodes.length}`);
      }

      // Workflows that were stopped or gave their result back
      if (this.foundInRecord().length > 0) {
        ListItem() {
          Row({ space: 6 }) {
            Text(returnCopy(this.lang()).record)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(String(this.foundInRecord().length))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 10, bottom: 4 })
          .alignItems(VerticalAlign.Center);
        }
        ForEach(this.foundInRecord(), (run: RecordedWorkflow) => {
          ListItem() {
            WorkflowRecordRow({
              run, faint: !this.hostOnline(), palette: this.palette, language: this.lang(), isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
              onOpen: (): void => { this.onOpenTask?.(this.hostId, run.task.id); },
            });
          }
          .padding({ left: 16, right: 16, bottom: 4 });
        }, (run: RecordedWorkflow): string => run.task.id + recordLine(run, this.nowMs, this.lang()));
      } else if (this.recorded().length > 0 && this.searchQuery.trim().length === 0) {
        ListItem() {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'flowchart', iconSize: 16, tint: this.palette.ink3 });
            Text(returnCopy(this.lang()).record)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
            Text(String(this.recorded().length))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(recordLabel(this.recorded().length, this.lang()))
          .onClick((): void => { this.recordShown = true; });
        }
        .padding({ left: 16, right: 16, top: 12 });
      }

        // Archived sessions count row at foot
      if ((!IOS_PARITY_UI || this.computerList || !this.searchQuery.trim()) && this.archivedCountInProject() > 0) {
        ListItem() {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'archive', iconSize: 16, tint: this.palette.ink3 });
            Text(projectStrings(this.lang()).archivedSessions)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
            Text(String(this.archivedCountInProject()))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => this.onOpenArchived(this.hostId, IOS_PARITY_UI ? this.activePath ?? '' : this.activePath));
        }
        .padding({ left: 16, right: 16, top: 12 });
      }

      // Safe bottom room for floating ProjectNewSessionBar
      ListItem() {
        Column().width('100%').height(96 + this.bottomInset);
      }
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private NewSessionBar() {
    // Floating Liquid Glass bottom ProjectNewSessionBar
    Row() {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'plus', iconSize: 16, tint: this.palette.onFill });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.palette.control);

        Text(this.isNoProject()
          ? projectStrings(this.lang()).newSession
          : projectStrings(this.lang()).newSessionInProject.replace('{name}', this.displayTitle()))
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.defaultAgent() !== undefined) {
          Row({ space: 5 }) {
            if (agentMarkMedia(this.defaultAgent()!.id, this.isDark) !== null) {
              Image(agentMarkMedia(this.defaultAgent()!.id, this.isDark) as Resource)
                .width(14)
                .height(14)
                .objectFit(ImageFit.Contain);
            }
            Text(this.defaultAgent()!.name)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1);
          }
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle);
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .borderRadius(22)
      .clip(true)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 0.5, color: this.glassBorder() })
      .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 })
      .opacity(this.hostOnline() ? 1 : 0.5)
      .enabled(this.hostOnline())
      .onClick((): void => this.onNewSession(this.hostId, this.activePath));
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 16 + this.bottomInset });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.computerList) {
        Column() {
          PageTitleBar({
            title: this.computerList === 'saved' ? computersWords(this.lang()).saved : this.strings.tabSessions,
            subtitle: this.hostName(), backLabel: this.strings.back, palette: this.palette,
            isDark: this.isDark, textStep: this.store.textSizeIndex, onBack: this.onBack,
          });
          this.SessionList();
        }.width('100%').height('100%');
      } else if (IOS_PARITY_UI) {
        YuyuProjectPage({
          store: this.store, hostId: this.hostId, path: this.activePath ?? '', title: this.displayTitle(),
          archivedCount: this.archivedCountInProject(), bottomInset: this.bottomInset, nowMs: this.nowMs,
          palette: this.palette, strings: this.strings, isDark: this.isDark, topInset: this.topInset,
          waiting: this.waitingElsewhere(), bots: this.activeBotsInProject().length, panelId: this.panelSessionId(),
          sort: this.currentSort(), unpin: !this.currentContainerPinOpensPlaces() && this.currentContainerPinModel().showUnpin,
          onNewSession: this.onNewSession, onOpenBotChats: this.onOpenBotChats,
          onOpenTask: (id: string, task: string) => this.onOpenTask?.(id, task),
          onSessionMenu: (row: ListRow) => this.actOnCard(row),
          onSessionAction: (row: ListRow, action: ListAction) => this.actOnCard(row, action),
          choices: (total?: number): PopEntry[] => this.projectChoices(total), onBack: this.onBack, onSession: this.onSelectSession,
          onOpenPanel: this.onOpenPanel, onOpenRoutines: this.onOpenRoutines, onOpenArchived: this.onOpenArchived,
          onWorktreeSettings: this.onOpenWorktreeSettings, onBots: () => { this.showBotsWorkingSheet = true; },
          onEdit: (start?: () => ProjectEditStart | undefined) => {
            this.openEditProject(start);
          },
          onImport: () => { this.showImportSheet = true; },
          onSort: (sort: SessionSort) => this.setSort(sort), onPin: (unpin: boolean) => this.triggerCurrentContainerPin(unpin),
          onArchive: (restore: boolean) => this.beginArchiveProject(restore),
          onRemove: () => { void this.beginRemoveProject(); },
        });
        if (this.cardNode) {
          Row().height(1).width(1).position({ x: '50%', y: '40%' })
            .bindMenu(this.cardMenu, this.CardMenu, {
              onDisappear: () => { this.cardMenu = false; this.cardNode = null; },
            });
        }
      } else {
        Column({ space: 0 }) {
          this.ClassicHeader();
          this.SessionList();
        }
        .width('100%')
        .height('100%');
        this.NewSessionBar();
      }

      if (this.editTarget !== null) {
        EditProjectSheet({
          store: this.store,
          hostId: this.editTarget.hostId,
          project: this.editTarget.project,
          canSubmit: this.editTarget.canSubmit,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          takeStart: (): ProjectEditStart | undefined => {
            const start = this.editStart;
            this.editStart = undefined;
            return start?.();
          },
          onDismiss: (): void => {
            this.editTarget = null;
            this.editStart = undefined;
          },
          onRequestRemove: (): void => { void this.beginRemoveProject(); },
        });
      }

      if (this.showArchiveProjectConfirm) {
        this.ArchiveProjectConfirmModal(this.confirmation);
      }

      if (this.renameTarget !== null) {
        RenameSessionModal({
          store: this.store, canSubmit: this.renameCurrent,
          summary: this.renameTarget,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.renameTarget = null; },
        });
      }

      if (this.archiveChildrenAsk !== null) {
        ArchiveWithChildrenSheet({
          store: this.store, canSubmit: this.childrenCurrent,
          ask: this.archiveChildrenAsk,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          onDismiss: (): void => { this.archiveChildrenAsk = null; },
        });
      }

      if (this.subSessionParentId.length > 0) {
        NewSubSessionPage({
          store: this.store,
          parentId: this.subSessionParentId,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          topInset: this.topInset,
          onBack: (): void => { this.subSessionParentId = ''; },
          onCreated: (newId: string): void => {
            this.subSessionParentId = '';
            this.onSelectSession(newId);
          },
        });
      }

      if (this.showImportSheet && this.activePath !== null) {
        ImportSessionsSheet({
          store: this.store,
          hostId: this.hostId,
          projectPath: this.activePath,
          projectName: this.displayTitle(),
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onDismiss: (): void => { this.showImportSheet = false; },
          onImported: (sessionId: string | null, count: number): void => {
            if (count === 1 && sessionId !== null) {
              this.onSelectSession(sessionId);
            }
          },
        });
      }

      if (this.showBotsWorkingSheet) {
        ProjectBotsAtWorkSheet({
          store: this.store,
          projectName: this.displayTitle(),
          workSessions: this.activeBotWorkSessions(),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.showBotsWorkingSheet = false; },
          onOpenSession: (fid: string): void => this.onSelectSession(fid),
          onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
        });
      }

      if (this.showRemoveConfirm) {
        if (IOS_PARITY_UI) {
          // Replace the button and its captured action even if only the identities changed.
          ForEach([this.removalRevision], (_revision: number) => {
            this.RemoveConfirmModal(this.confirmation);
          }, (revision: number): string => String(revision));
        } else {
          this.RemoveConfirmModal(this.confirmation);
        }
      }

      if (this.pinTarget !== null) {
        PinPlaceSheet({
          store: this.store, canSubmit: this.pinCurrent,
          target: this.pinTarget,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.pinTarget = null; },
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app)
    .bindSheet($$this.recordShown, this.RecordSheet, {
      height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }

  @Builder
  private RecordSheet() {
    WorkflowRecordList({
      runs: this.recorded(), faint: !this.hostOnline(), palette: this.palette, language: this.lang(),
      isDark: this.isDark, textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
      onClose: (): void => { this.recordShown = false; },
      onOpen: (taskId: string): void => {
        this.recordShown = false;
        if (this.onOpenTask !== undefined) this.onOpenTask(this.hostId, taskId);
      },
    });
  }
}
