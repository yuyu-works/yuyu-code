// Home screen (Sessions tab root), aligned 1:1 with mobile hi-fi (g1-shell / g1-home) and iOS PR #222:
// - Greeting + live status summary + single-host offline retry banner
// - Collapsible HomeBotsStrip with direct in-place hold-and-drag reorder and orange collapsed waiting count
// - Projects section with default Project list + By computer, plus Expanded tree and Flat list modes
// - Direct hold-and-drag reorder in place when Sort = Custom (No project fixed first, pinned among pinned,
//   within computer group via projects.move / projects.setPinnedOrder; flat list phone-only order)
// - Unified connection wording (Local network / Official relay · <Region> / Update Kettu to connect)
// - Complete Project context menu (Open project, New session, Mark all as read, Pin/Unpin, Edit project...,
//   Worktree settings..., Show archived, Import sessions..., Files/Changes/Artifacts, Archive project..., Remove...)
// - Complete Session rows (worktree & muted marks) and long-press menu (Stop, Pin, Mark read/unread, Rename...,
//   Mute/Unmute, Fork, New sub-session, Pull request, Copy resume command, Archive all / Archive only + confirm, Delete)
// - Collapse all / Expand all includes Bots strip

import { yuyuBotOrderStrings } from '../yuyu/YuyuBotOrderText';
import { cardProject, homeBots, HomeSource } from '../yuyu/parity/YuyuHomeSource';
import { workNode } from '../yuyu/parity/YuyuListActions';
import { YuyuHomeRoute } from '../yuyu/parity/YuyuHomeRoute';
import type { OpenBotChats } from '../yuyu/parity/YuyuHomeRoute';
import type { HomeAction, HomeTarget } from '../yuyu/parity/YuyuHomeModel';
import { common } from '@kit.AbilityKit';
import {
  HOME_BOTS_COLLAPSED_KEY,
  HOME_PINNED_COLLAPSED_KEY,
  HOME_TREE_ROWS_SHOWN,
  IOS_PARITY_UI,
  TEAM_INSTANCES,
  TeamDeskState,
  activeProjectOwnerByPath,
  botFaceKey,
  botSortTimestamp,
  buildHomeGroups,
  buildHomeProjectsSnapshot,
  buildPinMenuModel,
  canPinHomeNode,
  computeHomeProjectReorder,
  effectiveContainerPinScope,
  effectiveSessionPinScope,
  emptyHomePinnedSection,
  hasOpenTurn,
  homeHostFoldKey,
  homeNodeTitle,
  homeNodeUnseen,
  homeProjectFoldKey,
  homeProjectRunningCount,
  homeTreeProjectMeta,
  isProjectRowPinned,
  limitHomeTreeRows,
  orderProjectTreeNodes,
  projectGroupPath,
  projectRowPinScope,
  projectRowPinnedAt,
  resolveHomeShowBots,
  resolveHomeTreeOpenStates,
  resumeCommandOf,
  shouldShowHomeBotsSection,
  workflowSourceId,
} from '@yuyu/kit';
import type {
  BotPinEntry,
  BotView,
  HomeHostProjectGroup,
  HomeNode,
  HomePinInputs,
  HomePinnedBotItem,
  HomePinnedNodeItem,
  HomePinnedProjectItem,
  HomeProjectLayout,
  HomeProjectReorderAction,
  HomeProjectRowModel,
  HomeProjectSort,
  HomeProjectsSnapshot,
  HomeTreeProjectMeta,
  HostSummary,
  NoProject,
  PinMenuModel,
  Project,
  QueuedBotShare,
  SessionSort,
  SessionSummary,
  TaskSummary,
} from '@yuyu/kit';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import type { AppStore } from '../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import { botPauseActionKey } from '../state/BotActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { ActionResult } from '../state/ActionFeedback';
import { sessionStrings } from '../theme/SessionStrings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { formatCount } from '../state/CountWords';
import { projectWaitingCount } from '../yuyu/YuyuWaitingText';
import type { ThemePalette } from '../theme/Palette';
import { pinStrings } from '../theme/PinStrings';
import { projectRemovalSummary, removeProjectReading, removeProjectIncomplete } from '../yuyu/YuyuProjectToolsText';
import { needsYouWords, projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { YuyuType, scaledFont } from '../theme/Typography';
import { AgentBubble } from '../components/AgentMark';
import { BotShareQueueCard } from '../components/BotShareQueueCard';
import { TEAM_STATE_KEY } from '../state/TeamState';
import { TeamUpdateNote } from '../components/TeamParts';
import { CompanyServerHome } from '../components/CompanyServerHome';
import { BotAvatarView } from '../components/BotAvatarView';
import { botContactSubtitle } from '../components/BotBadges';
import { ComputerDot, hostNeedsKettuUpdate, pickerConnectionText } from '../components/ComputerPicker';
import { EditProjectSheet } from '../components/EditProjectSheet';
import { HomeBotsStrip } from '../components/HomeBotsStrip';
import { HostIcon } from '../components/HostIcon';
import {
  ArchiveWithChildrenSheet,
  RenameSessionModal,
  copyResumeCommandToClipboard,
  homeNodeKey,
  homeWorkflowLine,
  openPullRequestLink,
  primaryPullRequestOf,
  userSubSessionsOf,
} from '../components/HomeTreeRows';
import { sessionReasonText } from '../components/RequestCopy';
import type { ArchiveChildrenAsk } from '../components/HomeTreeRows';
import { ImportSessionsSheet } from '../components/ImportSessionsSheet';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { DamagedPairingsCard } from '../components/DamagedPairingsCard';
import {
  PinPlaceSheet,
  archiveSessionWithPinUndo,
  archiveTaskWithPinUndo,
  executePinChoice,
} from '../components/PinPlaceSheet';
import type { PinTarget } from '../components/PinPlaceSheet';
import { AskDot, ProjectTile, RunningCornerBadge } from '../components/ProjectIconMark';
import { rowDustCoordinator } from '../components/RowDustOverlay';
import { SubagentCountBadge } from '../components/SubagentRows';
import { SwarmSidebarMemberRows } from '../components/SwarmMarks';
import { TaskMark } from '../components/TaskRing';
import { TurnDots } from '../components/TurnDots';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import { NewSubSessionPage } from './NewSubSessionPage';
import { WorktreeSettingsPage } from './WorktreeSettingsPage';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { Scrim } from '../components/Scrim';
import { WorkflowLineText } from '../components/WorkflowCardParts';
import { WorkflowMovedNotice, WorkflowRecordList, WorkflowRecordPill } from '../components/WorkflowRecord';
import { backSteps } from '../state/BackSteps';
import { movedNotice, RECORD_SINCE_KEY, WorkflowRecords } from '../yuyu/YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../yuyu/YuyuWorkflowRecord';
import { workflowLineText, workflowRingStates } from '../yuyu/YuyuWorkflowWords';
import type { WorkflowLine } from '../yuyu/YuyuWorkflowWords';
import { minTouchRegion } from '../theme/TouchRegion';

PersistentStorage.persistProp(HOME_BOTS_COLLAPSED_KEY, false);
PersistentStorage.persistProp(HOME_PINNED_COLLAPSED_KEY, false);

function fmt(template: string, n: number): string {
  return template.replace('%d', `${n}`);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Formats relative clock time: just now, minutes, HH:mm today, days this week, else M/d. */
export function formatRelativeClock(epochMs: number, strings: YuyuStrings): string {
  if (epochMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return strings.homeNow;
  if (diffSec < 3600) return fmt(strings.homeMinutes, Math.floor(diffSec / 60));
  const d = new Date(epochMs);
  if (diffSec < 86400) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diffSec < 7 * 86400) return fmt(strings.homeDays, Math.floor(diffSec / 86400));
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function greetingForNow(strings: YuyuStrings): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour <= 11) return strings.greetMorning;
  if (hour >= 12 && hour <= 17) return strings.greetAfternoon;
  if (hour >= 18 && hour <= 22) return strings.greetEvening;
  return strings.greetLate;
}

/** The greeting on top of a home, with the first name when there is one. */
export function homeGreeting(name: string, strings: YuyuStrings): string {
  const base = greetingForNow(strings);
  const trimmed = name.trim();
  if (trimmed.length === 0) return base;
  const first = trimmed.split(/\s+/)[0];
  return strings.language === 'zh-CN' ? `${base}，${first}` : `${base}, ${first}`;
}

interface EditProjectTarget {
  hostId: string;
  project: Project;
  canSubmit?: () => boolean;
}

interface ImportProjectTarget {
  hostId: string;
  projectPath: string;
  projectName: string;
}

interface WorktreeSettingsTarget {
  hostId: string;
  projectPath: string;
  projectName: string;
}

interface RemoveProjectTarget {
  request: number;
  scope: string;
  offline: boolean;
  hostId: string;
  projectPath: string;
  projectName: string;
  signature: string;
  runningIds: string[];
  sessionCount: number;
  archivedCount: number;
  runningCount: number;
}

interface ArchiveProjectTarget {
  hostId: string;
  projectPath: string;
  projectName: string;
}

interface RecordPlace {
  hostId: string;
  path: string | null;
}

interface ProjectPinWireParams {
  path: string | null;
  pinned: boolean;
}

interface ProjectPinnedOrderWireParams {
  order: string[];
}

interface ProjectArchiveWireParams {
  path: string;
}

class HomeSnapshotCache {
  private hostsRef: HostSummary[] | null = null;
  private projectsRef: Record<string, Project[]> | null = null;
  private noProjectRef: Record<string, NoProject> | null = null;
  private sessionsRef: SessionSummary[] | null = null;
  private subSessionsRef: SessionSummary[] | null = null;
  private tasksRef: TaskSummary[] | null = null;
  private taskSessionsRef: SessionSummary[] | null = null;
  private botsRef: BotView[] | null = null;
  private botPinsRef: Record<string, Record<string, BotPinEntry>> | null = null;
  private localBotPinsRef: string[] | null = null;
  private dustSessionsRef: string[] | null = null;
  private dustTasksRef: string[] | null = null;
  private archivedRef: SessionSummary[] | null = null;
  private botSessionsRef: SessionSummary[] | null = null;
  private selectedHostId: string | null = null;
  private layout: HomeProjectLayout = 'computer';
  private sort: HomeProjectSort = 'custom';
  private showEmpty: boolean = true;
  private flatOrderRef: string[] | null = null;
  private cachedSnapshot: HomeProjectsSnapshot | null = null;

  private foldsRef: Record<string, boolean> | null = null;
  private openMapSnapRef: HomeProjectsSnapshot | null = null;
  private cachedOpenMap: Record<string, boolean> | null = null;

  getSnapshot(store: AppStore, buildFn: () => HomeProjectsSnapshot): HomeProjectsSnapshot {
    if (
      this.cachedSnapshot !== null &&
      this.hostsRef === store.hosts &&
      this.projectsRef === store.hostProjectsByHost &&
      this.noProjectRef === store.noProjectByHost &&
      this.sessionsRef === store.sessions &&
      this.subSessionsRef === store.subSessions &&
      this.tasksRef === store.tasks &&
      this.taskSessionsRef === store.taskSessions &&
      this.botsRef === store.bots &&
      this.botPinsRef === store.botPinsByHost &&
      this.localBotPinsRef === store.localBotPinnedKeys &&
      this.dustSessionsRef === store.dustHiddenSessionIds &&
      this.dustTasksRef === store.dustHiddenTaskIds &&
      this.archivedRef === store.archivedSessions &&
      this.botSessionsRef === store.botSessions &&
      this.selectedHostId === store.selectedHostId &&
      this.layout === store.homeProjectLayout &&
      this.sort === store.homeProjectSort &&
      this.showEmpty === store.homeShowEmptyProjects &&
      this.flatOrderRef === store.homeFlatProjectOrder
    ) {
      return this.cachedSnapshot;
    }
    const snap = buildFn();
    this.hostsRef = store.hosts;
    this.projectsRef = store.hostProjectsByHost;
    this.noProjectRef = store.noProjectByHost;
    this.sessionsRef = store.sessions;
    this.subSessionsRef = store.subSessions;
    this.tasksRef = store.tasks;
    this.taskSessionsRef = store.taskSessions;
    this.botsRef = store.bots;
    this.botPinsRef = store.botPinsByHost;
    this.localBotPinsRef = store.localBotPinnedKeys;
    this.dustSessionsRef = store.dustHiddenSessionIds;
    this.dustTasksRef = store.dustHiddenTaskIds;
    this.archivedRef = store.archivedSessions;
    this.botSessionsRef = store.botSessions;
    this.selectedHostId = store.selectedHostId;
    this.layout = store.homeProjectLayout;
    this.sort = store.homeProjectSort;
    this.showEmpty = store.homeShowEmptyProjects;
    this.flatOrderRef = store.homeFlatProjectOrder;
    this.cachedSnapshot = snap;
    return snap;
  }

  getOpenMap(
    snap: HomeProjectsSnapshot,
    folds: Record<string, boolean>,
    buildFn: () => Record<string, boolean>,
  ): Record<string, boolean> {
    if (this.cachedOpenMap !== null && this.openMapSnapRef === snap && this.foldsRef === folds) {
      return this.cachedOpenMap;
    }
    const map = buildFn();
    this.openMapSnapRef = snap;
    this.foldsRef = folds;
    this.cachedOpenMap = map;
    return map;
  }
}

@Component
export struct HomeSessionsTab {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topSpace: number = 0;
  @Prop bottomSpace: number = 96;
  @Prop scopeHostId: string = '';
  @Prop hideGreeting: boolean = false;
  @Prop transparentBackground: boolean = false;
  @Prop sidebarSectionIndex: number = -1;
  @Prop @Watch('syncDemoPinSession') demoPinSessionId: string = '';
  @BuilderParam shellTopBar?: () => void;
  @State private displayOpen: boolean = false;
  @State private disclosure: string = '';
  @State private toggleVersion: number = 0;
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenBotChats: OpenBotChats = () => {};
  onOpenHostUpdates: (id: string) => void = () => {};
  onRepairPairing: () => void = () => {};
  onSelectSidebarSection: (index: number) => void = () => {};
  onSelectSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenProject: (hostId: string, projectPath: string | null) => void = () => {};
  onNewSessionInProject: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenProjectPanel: (hostId: string, projectPath: string, panel: 'files' | 'changes' | 'artifacts') => void = () => {};
  onOpenArchived: (hostId: string | null, projectPath?: string) => void = () => {};
  onOpenHost: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onOpenBots: () => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings') => void = () => {};
  onCreateBot: (hostId: string) => void = () => {};
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  onScrollStateChange: (scrolled: boolean) => void = () => {};
  /** Optional integration hooks for Index.ets; inline overlays are used as fallback if omitted. */
  onOpenWorktreeSettings?: (hostId: string, projectPath: string, projectName: string) => void;
  onOpenNewSubSession?: (parentFullSessionId: string) => void;

  @StorageLink(HOME_BOTS_COLLAPSED_KEY) botsCollapsed: boolean = false;
  @StorageLink(HOME_PINNED_COLLAPSED_KEY) pinnedCollapsed: boolean = false;
  @State pinTarget: PinTarget | null = null;
  @State editTarget: EditProjectTarget | null = null;
  @State importTarget: ImportProjectTarget | null = null;
  @State worktreeTarget: WorktreeSettingsTarget | null = null;
  @State subSessionParentId: string = '';
  @State renameTarget: SessionSummary | null = null;
  @State archiveChildrenAsk: ArchiveChildrenAsk | null = null;
  @State archiveProjectTarget: ArchiveProjectTarget | null = null;
  @State archivingProject: boolean = false;
  private removalRequest: number = 0;
  @State removeTarget: RemoveProjectTarget | null = null;
  @State removingProject: boolean = false;
  @State scrolled: boolean = false;
  @State private recordShown: boolean = false;
  @State private recordOf: RecordPlace = { hostId: '', path: null };
  @StorageLink(RECORD_SINCE_KEY) recordSince: number = 0;
  @State private tick: number = 0;
  private scroller: ListScroller = new ListScroller();
  private tickTimer: number = -1;
  private readonly openedAt: number = Date.now();
  private snapshotCache: HomeSnapshotCache = new HomeSnapshotCache();
  private records: WorkflowRecords = new WorkflowRecords();

  aboutToAppear(): void {
    this.store.refreshPendingAsks();
    this.tickTimer = setInterval((): void => {
      this.tick++;
    }, 30000);
    this.syncDemoPinSession();
  }

  syncDemoPinSession(): void {
    if (this.demoPinSessionId.length === 0) {
      return;
    }
    const s = this.store.findSession(this.demoPinSessionId);
    if (s === undefined) {
      return;
    }
    this.pinTarget = {
      kind: 'session',
      hostId: s.hostId,
      hostName: s.hostName,
      title: s.title,
      sessionId: s.id,
      isScratch: s.scratch === true,
      currentScope: effectiveSessionPinScope(s.pinnedAt, s.pinScope),
      outOfView: false,
    };
  }

  aboutToDisappear(): void {
    this.removalRequest++;
    this.removeTarget = null;
    if (this.tickTimer >= 0) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private uiContext(): common.UIAbilityContext | undefined {
    try {
      return this.getUIContext().getHostContext() as common.UIAbilityContext;
    } catch {
      return undefined;
    }
  }

  private scopedHosts(): HostSummary[] {
    if (this.store.selectedHostId === null) return this.store.hosts;
    return this.store.hosts.filter((h: HostSummary): boolean => h.id === this.store.selectedHostId);
  }

  private scopedHost(): HostSummary | undefined {
    if (this.store.selectedHostId === null) return undefined;
    return this.store.hostById(this.store.selectedHostId);
  }

  private waitingShares(): QueuedBotShare[] {
    return this.store.offlineBotShares.filter((share: QueuedBotShare): boolean =>
      this.store.selectedHostId === null || share.hostId === this.store.selectedHostId);
  }

  private isSeveral(): boolean {
    return this.store.selectedHostId === null && this.store.hosts.length > 1;
  }

  private isGrouped(): boolean {
    return this.isSeveral() && this.store.homeProjectLayout === 'computer';
  }

  private isTreeMode(): boolean {
    return this.store.homeProjectStyle === 'tree';
  }

  private isCustomSort(): boolean {
    return this.store.homeProjectSort === 'custom';
  }

  private projectFoldKeyOf(item: HomeProjectRowModel): string {
    return homeProjectFoldKey(item.hostId, item.project !== undefined ? item.project.path : null);
  }

  private resolveTreeOpenMap(snap: HomeProjectsSnapshot): Record<string, boolean> {
    return this.snapshotCache.getOpenMap(snap, this.store.homeFolds, (): Record<string, boolean> => {
      const metas: HomeTreeProjectMeta[] = [];
      for (let i = 0; i < snap.allDisplayedItems.length; i++) {
        metas.push(homeTreeProjectMeta(snap.allDisplayedItems[i]));
      }
      return resolveHomeTreeOpenStates(metas, this.store.homeFolds);
    });
  }

  private isTreeItemExpanded(item: HomeProjectRowModel): boolean {
    if (item.nodes.length === 0) return false;
    const openMap = this.resolveTreeOpenMap(this.currentSnapshot());
    return openMap[this.projectFoldKeyOf(item)] === true;
  }

  private visibleExpandableTreeRows(snap: HomeProjectsSnapshot): HomeProjectRowModel[] {
    const out: HomeProjectRowModel[] = [];
    if (!this.pinnedCollapsed) {
      for (let i = 0; i < snap.pinned.projects.length; i++) {
        if (snap.pinned.projects[i].row.nodes.length > 0) {
          out.push(snap.pinned.projects[i].row);
        }
      }
    }
    if (this.isGrouped()) {
      for (let i = 0; i < snap.groups.length; i++) {
        const g = snap.groups[i];
        if (!this.isHostGroupOpen(g.host.id)) continue;
        for (let j = 0; j < g.items.length; j++) {
          if (g.items[j].nodes.length > 0) out.push(g.items[j]);
        }
      }
      if (out.length > 0) return out;
    }
    for (let i = 0; i < snap.allDisplayedItems.length; i++) {
      if (snap.allDisplayedItems[i].nodes.length > 0) {
        out.push(snap.allDisplayedItems[i]);
      }
    }
    return out;
  }

  private hasCollapsibleSections(): boolean {
    const snap = this.currentSnapshot();
    if (snap.pinned.totalCount > 0) return true;
    if (this.shouldShowBotsSection()) return true;
    if (this.isGrouped() && this.scopedHosts().length > 0) return true;
    if (this.isTreeMode() && this.visibleExpandableTreeRows(snap).length > 0) return true;
    return false;
  }

  /** Collapse all / Expand all spans Pinned, Bots strip, computer groups, and expanded tree projects together. */
  private allCollapsibleSectionsCollapsed(): boolean {
    let checkedAny = false;
    const snap = this.currentSnapshot();
    if (snap.pinned.totalCount > 0) {
      checkedAny = true;
      if (!this.pinnedCollapsed) return false;
    }
    if (this.shouldShowBotsSection()) {
      checkedAny = true;
      if (!this.botsCollapsed) return false;
    }
    if (this.isGrouped()) {
      const hosts = this.scopedHosts();
      if (hosts.length > 0) {
        checkedAny = true;
        for (let i = 0; i < hosts.length; i++) {
          if (this.isHostGroupOpen(hosts[i].id)) return false;
        }
      }
    }
    if (this.isTreeMode()) {
      const rows = this.visibleExpandableTreeRows(snap);
      if (rows.length > 0) {
        checkedAny = true;
        const openMap = this.resolveTreeOpenMap(snap);
        for (let i = 0; i < rows.length; i++) {
          if (openMap[this.projectFoldKeyOf(rows[i])] === true) return false;
        }
      }
    }
    return checkedAny;
  }

  private togglePinnedCollapsed(): void {
    const apply = (): void => {
      this.pinnedCollapsed = !this.pinnedCollapsed;
    };
    if (this.store.reduceMotion) {
      apply();
    } else {
      this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, apply);
    }
  }

  private toggleBotsCollapsed(): void {
    const apply = (): void => {
      this.botsCollapsed = !this.botsCollapsed;
    };
    if (this.store.reduceMotion) {
      apply();
    } else {
      this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, apply);
    }
  }

  private toggleCollapseAllSections(): void {
    const nextOpen = this.allCollapsibleSectionsCollapsed();
    const hostIds = this.isGrouped() ? this.scopedHosts().map((h: HostSummary): string => h.id) : [];
    const snap = this.currentSnapshot();
    const treeKeys: string[] = [];
    if (this.isTreeMode()) {
      const rows = snap.allDisplayedItems;
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].nodes.length > 0) treeKeys.push(this.projectFoldKeyOf(rows[i]));
      }
    }
    const apply = (): void => {
      if (snap.pinned.totalCount > 0) {
        this.pinnedCollapsed = !nextOpen;
      }
      if (this.shouldShowBotsSection()) {
        this.botsCollapsed = !nextOpen;
      }
      if (hostIds.length > 0) {
        this.store.setHomeHostFolds(hostIds, nextOpen);
      }
      if (treeKeys.length > 0) {
        this.store.setHomeProjectFolds(treeKeys, nextOpen);
      }
    };
    if (this.store.reduceMotion) {
      apply();
    } else {
      this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, apply);
    }
  }

  private toggleTreeProjectFold(item: HomeProjectRowModel): void {
    if (item.nodes.length === 0) return;
    const key = this.projectFoldKeyOf(item);
    const nextOpen = !this.isTreeItemExpanded(item);
    if (this.store.reduceMotion) {
      this.store.setHomeNodeFold(key, nextOpen);
    } else {
      this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
        this.store.setHomeNodeFold(key, nextOpen);
      });
    }
  }

  private treeVisibleSessionsForProject(item: HomeProjectRowModel): HomeNode[] {
    if (item.nodes.length === 0) return [];
    const noProj = this.store.noProjectByHost[item.hostId];
    const sort: SessionSort = item.project !== undefined
      ? (item.project.sessionSort ?? 'activity')
      : (noProj?.sessionSort ?? 'activity');
    const order: string[] | undefined = item.project !== undefined
      ? item.project.sessionOrder
      : noProj?.sessionOrder;
    const pinnedSort: SessionSort = noProj?.pinnedSessionSort ?? 'pin';
    const pinnedOrder: string[] | undefined = noProj?.pinnedSessionOrder;
    const ordered = orderProjectTreeNodes(item.nodes, sort, order, pinnedSort, pinnedOrder);
    // A workflow kept in sight keeps the conversation it came from above it.
    const above = new Set<string>();
    for (const node of ordered) {
      const source = node.task !== undefined && (node.needsYou || node.running)
        ? workflowSourceId(node.task) : undefined;
      if (source !== undefined) above.add(source);
    }
    return limitHomeTreeRows(
      ordered,
      (n: HomeNode): boolean => n.needsYou || n.running || (n.session !== undefined && above.has(n.session.id)),
      HOME_TREE_ROWS_SHOWN,
    );
  }

  private recordAt(hostId: string, path: string | null): RecordedWorkflow[] {
    return this.records.read(this.store.tasks, this.store.archivedSessions, this.store.botSessions,
      this.store.subSessions, this.store.sessions).of(hostId, path);
  }

  private recorded(item: HomeProjectRowModel): RecordedWorkflow[] {
    return this.recordAt(item.hostId, item.project !== undefined ? item.project.path : null);
  }

  /** Said over the rows of a project that shows them, or that has none. */
  private movedLines(item: HomeProjectRowModel): string[] {
    if (item.nodes.length > 0 && !this.isTreeItemExpanded(item)) return [];
    return movedNotice(this.recorded(item), this.recordSince, this.lang());
  }

  private nodeLine(node: HomeNode): WorkflowLine | undefined {
    return homeWorkflowLine(this.store, node, Date.now(), this.lang());
  }

  /** While its computer is out of reach, nobody knows whether a workflow is at work or waits. */
  private isUnseen(node: HomeNode): boolean {
    return node.task !== undefined && this.store.isHostCutOff(node.hostId);
  }

  private allHomeNodes(): HomeNode[] {
    const dustSessions = new Set<string>(this.store.dustHiddenSessionIds);
    const dustTasks = new Set<string>(this.store.dustHiddenTaskIds);
    const sessions = this.store.sessions.concat(this.store.subSessions)
      .filter((s: SessionSummary): boolean => !dustSessions.has(s.id));
    const tasks = this.store.tasks.filter((t): boolean => !dustTasks.has(`${t.hostId}/task/${t.id}`));
    const groups = buildHomeGroups(sessions, tasks, this.store.taskSessions, this.store.selectedHostId,
      this.store.hostProjectsByHost, this.store.unlistedSessions());
    const nodes = groups.needsYou.concat(groups.running).concat(groups.recent);
    for (let i = 0; i < nodes.length; i++) nodes[i].stale = this.isUnseen(nodes[i]);
    return nodes;
  }

  private currentSnapshot(): HomeProjectsSnapshot {
    return this.snapshotCache.getSnapshot(this.store, (): HomeProjectsSnapshot => {
      const hosts = this.scopedHosts();
      if (hosts.length === 0) {
        return {
          pinned: emptyHomePinnedSection(),
          stripBots: [],
          groups: [],
          flatItems: [],
          allFlatEditableItems: [],
          visibleProjectCount: 0,
          hiddenEmptyCount: 0,
          allDisplayedItems: [],
        };
      }
      const pinInputs: HomePinInputs = {
        bots: this.store.bots,
        botPinsByHost: this.store.botPinsByHost,
        localBotPinnedKeys: this.store.visibleLocalBotPins(),
      };
      return buildHomeProjectsSnapshot(
        hosts,
        this.store.hostProjectsByHost,
        this.allHomeNodes(),
        this.isSeveral(),
        this.store.homeProjectLayout,
        this.store.homeProjectSort,
        this.store.homeShowEmptyProjects,
        this.store.homeFlatProjectOrder,
        this.store.noProjectByHost,
        pinInputs,
      );
    });
  }

  private isHostGroupOpen(hostId: string): boolean {
    const choice = this.store.homeFolds[homeHostFoldKey(hostId)];
    return choice !== undefined ? choice : true;
  }

  private toggleHostGroupFold(hostId: string): void {
    const nextOpen = !this.isHostGroupOpen(hostId);
    const key = homeHostFoldKey(hostId);
    if (this.store.reduceMotion) {
      this.store.setHomeNodeFold(key, nextOpen);
    } else {
      this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
        this.store.setHomeNodeFold(key, nextOpen);
      });
    }
  }

  private hasVisibleBots(): boolean {
    if (IOS_PARITY_UI) {
      const selected = this.store.selectedHostId;
      return this.store.bots.some(bot => !selected || selected === bot.hostId);
    }
    return this.currentSnapshot().stripBots.length > 0;
  }

  private hasOnlineScopedHost(): boolean {
    const hosts = this.scopedHosts();
    for (let i = 0; i < hosts.length; i++) {
      if (this.store.isHostConnected(hosts[i].id)) return true;
    }
    return false;
  }

  private showBotsInMenu(): boolean {
    return resolveHomeShowBots(this.store.homeShowBots, this.hasVisibleBots());
  }

  private shouldShowBotsSection(): boolean {
    return shouldShowHomeBotsSection(
      this.store.homeShowBots,
      this.hasVisibleBots(),
      this.hasOnlineScopedHost(),
    );
  }

  private archivedCountForProject(hostId: string, projectPath: string | null): number {
    if (IOS_PARITY_UI) {
      const owners = activeProjectOwnerByPath(this.store.projectsForHost(hostId));
      return this.store.archivedSessions.filter((s: SessionSummary): boolean =>
        s.hostId === hostId && projectGroupPath(owners, s.projectPath, s.scratch) === projectPath).length;
    }
    let n = 0;
    for (let i = 0; i < this.store.archivedSessions.length; i++) {
      const s = this.store.archivedSessions[i];
      if (s.hostId !== hostId) continue;
      if (projectPath === null) {
        if (s.scratch === true || s.projectPath.length === 0) n++;
      } else if (s.scratch !== true && s.projectPath === projectPath) {
        n++;
      }
    }
    return n;
  }

  private greetingHeadline(): string {
    const scoped = this.scopedHost();
    if (scoped !== undefined) {
      return projectStrings(this.lang()).onHost.replace('{host}', scoped.name);
    }
    return homeGreeting(accountSession.state.reading?.account.name ?? '', this.strings);
  }

  private greetingStatusLine(): string {
    const ps = projectStrings(this.lang());
    const hosts = this.scopedHosts();
    if (hosts.length === 0) return '';
    const connected = hosts.filter((h: HostSummary): boolean => this.store.isHostConnected(h.id));
    const connecting = hosts.filter((h: HostSummary): boolean => h.signal === 'connecting' || h.signal === 'reconnecting');
    if (connected.length === 0) {
      if (connecting.length > 0) {
        return connecting.length === 1
          ? ps.connectingToHost.replace('{host}', connecting[0].name)
          : ps.connectingToHosts.replace('{n}', String(connecting.length));
      }
      return hosts.length === 1
        ? ps.hostIsOffline.replace('{host}', hosts[0].name)
        : ps.noneConnected;
    }
    const hostIds = this.store.selectedHostId !== null ? [this.store.selectedHostId] : undefined;
    const needsCount = this.store.globalNeedItems(hostIds).length;
    const snap = this.currentSnapshot();
    let runningCount = 0;
    let readyCount = 0;
    for (let i = 0; i < snap.allDisplayedItems.length; i++) {
      const proj = snap.allDisplayedItems[i];
      if (proj.line.kind === 'running') runningCount += proj.line.nodes.length;
      readyCount += proj.unreadSessions.length + proj.unreadTasks.length;
    }
    for (let i = 0; i < snap.pinned.nodes.length; i++) {
      const n = snap.pinned.nodes[i].node;
      if (n.running && !n.needsYou) runningCount++;
      if (homeNodeUnseen(n)) readyCount++;
    }
    if (this.isGrouped()) {
      for (let i = 0; i < snap.groups.length; i++) {
        const gNodes = snap.groups[i].pinnedNodes;
        for (let j = 0; j < gNodes.length; j++) {
          if (gNodes[j].running && !gNodes[j].needsYou) runningCount++;
          if (homeNodeUnseen(gNodes[j])) readyCount++;
        }
      }
    }
    const parts: string[] = [];
    if (needsCount > 0) parts.push(projectWaitingCount(this.lang(), needsCount));
    if (runningCount > 0) parts.push(ps.runningCount.replace('{n}', String(runningCount)));
    if (readyCount > 0) parts.push(ps.readyCount.replace('{n}', String(readyCount)));
    if (parts.length > 0) return parts.join(' · ');
    return ps.nothingNeedsYou;
  }

  private showOfflineBanner(): boolean {
    const scoped = this.scopedHost();
    if (scoped === undefined) return false;
    return !this.store.isHostConnected(scoped.id) && scoped.signal !== 'connecting';
  }

  // MARK: - Direct hold-and-drag reorder handler

  private handleProjectMove(
    items: HomeProjectRowModel[],
    from: number,
    to: number,
    useHostOrder: boolean,
  ): void {
    const action: HomeProjectReorderAction = computeHomeProjectReorder(
      items,
      from,
      to,
      useHostOrder,
      this.store.homeFlatProjectOrder,
    );
    if (action.kind !== 'flat_move') {
      this.applyReorder(action);
      return;
    }
    // flat_move: keep phone-local custom order synced via store.moveFlatProjects
    const moving = items[from];
    const movingPinned = isProjectRowPinned(moving);
    let bandStart = -1;
    let bandEnd = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i].project === undefined) continue;
      if (isProjectRowPinned(items[i]) === movingPinned) {
        if (bandStart < 0) bandStart = i;
        bandEnd = i;
      }
    }
    const clampedTo = Math.max(bandStart, Math.min(bandEnd, to));
    if (clampedTo !== from) {
      const shownIds = items.map((r: HomeProjectRowModel): string => r.id);
      this.store.moveFlatProjects(shownIds, from, clampedTo);
    }
  }

  private applyReorder(action: HomeProjectReorderAction): void {
    if (action.kind === 'noop') return;
    if (action.kind === 'pinned_order') {
      void this.store.setPinnedProjectOrderResult(action.hostId, action.order)
        .then((res: ActionResult): void => {
          if (!res.ok) {
            this.tick++;
            this.store.showToast(
              formatAppActionFailure('project_reorder', res.error, this.lang()),
              '',
              undefined,
              'alert',
              4.5,
            );
          }
        });
      return;
    }
    if (action.kind === 'host_move') {
      void this.store.moveProjectResult(action.hostId, action.projectPath, action.beforePath)
        .then((res: ActionResult): void => {
          if (!res.ok) {
            this.tick++;
            this.store.showToast(
              formatAppActionFailure('project_reorder', res.error, this.lang()),
              '',
              undefined,
              'alert',
              4.5,
            );
          }
        });
      return;
    }
    this.store.seedFlatProjectOrder(action.nextFlatOrder);
  }

  // MARK: - Pin targets, models & triggers

  private projectPinTarget(item: HomeProjectRowModel, fromPinned: boolean): PinTarget {
    if (item.project === undefined) {
      return {
        kind: 'no_project',
        hostId: item.hostId,
        hostName: item.hostName,
        title: projectStrings(this.lang()).noProject,
        projectPath: null,
        currentScope: effectiveContainerPinScope(item.noProjectPinnedAt, item.noProjectPinScope),
        outOfView: this.scrolled || fromPinned,
      };
    }
    return {
      kind: 'project',
      hostId: item.hostId,
      hostName: item.hostName,
      title: item.project.name,
      projectPath: item.project.path,
      currentScope: effectiveContainerPinScope(item.project.pinnedAt, item.project.pinScope),
      outOfView: this.scrolled || fromPinned,
    };
  }

  private projectPinMenuModel(item: HomeProjectRowModel): PinMenuModel {
    const target = this.projectPinTarget(item, false);
    return buildPinMenuModel({
      kind: target.kind,
      currentScope: target.currentScope,
      showComputerPlace: this.store.showsComputerPinPlace(),
      supportsSidebarPins: this.store.hostSupportsSidebarPins(item.hostId),
      hostName: item.hostName,
      pinnable: true,
    });
  }

  private projectPinMenuOpensPlaces(item: HomeProjectRowModel): boolean {
    const m = this.projectPinMenuModel(item);
    return !m.singlePlace || (!m.showUnpin && m.options.length === 1 && m.options[0].disabled);
  }

  private handleProjectMenuPin(item: HomeProjectRowModel, fromPinned: boolean): void {
    const target = this.projectPinTarget(item, fromPinned);
    const model = this.projectPinMenuModel(item);
    if (model.singlePlace && (model.showUnpin || !model.options[0].disabled)) {
      void executePinChoice(
        this.store,
        target,
        model.showUnpin ? null : model.options[0].scope,
        this.lang(),
        this.getUIContext(),
      );
      return;
    }
    this.pinTarget = target;
  }

  private botPinTarget(bot: BotView, fromPinned: boolean): PinTarget {
    return {
      kind: 'bot',
      hostId: bot.hostId,
      hostName: this.store.hostById(bot.hostId)?.name ?? bot.hostId,
      title: bot.name,
      botId: bot.id,
      currentScope: this.store.effectiveBotPinScope(bot.hostId, bot.id),
      outOfView: this.scrolled || fromPinned,
    };
  }

  private botPinMenuModel(bot: BotView): PinMenuModel {
    return buildPinMenuModel({
      kind: 'bot',
      currentScope: this.store.effectiveBotPinScope(bot.hostId, bot.id),
      showComputerPlace: this.store.showsComputerPinPlace(),
      supportsSidebarPins: this.store.hostSupportsSidebarPins(bot.hostId),
      hostName: this.store.hostById(bot.hostId)?.name ?? bot.hostId,
      pinnable: true,
    });
  }

  private botPinMenuOpensPlaces(bot: BotView): boolean {
    const m = this.botPinMenuModel(bot);
    return !m.singlePlace || (!m.showUnpin && m.options.length === 1 && m.options[0].disabled);
  }

  private openBotPinPlaces(bot: BotView, fromPinned: boolean): void {
    this.pinTarget = this.botPinTarget(bot, fromPinned);
  }

  private handleBotMenuPin(bot: BotView, fromPinned: boolean): void {
    const target = this.botPinTarget(bot, fromPinned);
    const model = this.botPinMenuModel(bot);
    if (model.singlePlace && (model.showUnpin || !model.options[0].disabled)) {
      void executePinChoice(
        this.store,
        target,
        model.showUnpin ? null : model.options[0].scope,
        this.lang(),
        this.getUIContext(),
      );
      return;
    }
    this.pinTarget = target;
  }

  private openNodePinPlaces(node: HomeNode, fromPinned: boolean): void {
    if (!canPinHomeNode(node)) return;
    if (node.kind === 'task' && node.task !== undefined) {
      this.pinTarget = {
        kind: 'task',
        hostId: node.hostId,
        hostName: node.hostName,
        title: homeNodeTitle(node),
        taskId: node.task.id,
        currentScope: effectiveSessionPinScope(node.pinnedAt, node.pinScope),
        outOfView: this.scrolled || (!this.isTreeMode() && fromPinned),
      };
      return;
    }
    if (node.session !== undefined) {
      this.pinTarget = {
        kind: 'session',
        hostId: node.hostId,
        hostName: node.hostName,
        title: homeNodeTitle(node),
        sessionId: node.session.id,
        isScratch: node.scratch,
        currentScope: effectiveSessionPinScope(node.pinnedAt, node.pinScope),
        outOfView: this.scrolled || (!this.isTreeMode() && fromPinned),
      };
    }
  }

  // MARK: - Project & Session actions

  private async markProjectRead(item: HomeProjectRowModel): Promise<void> {
    const calls: Promise<boolean>[] = [];
    for (let i = 0; i < item.unreadSessions.length; i++) {
      calls.push(this.store.markSessionUnread(item.unreadSessions[i].id, false));
    }
    for (let i = 0; i < item.unreadTasks.length; i++) {
      const task = item.unreadTasks[i];
      calls.push(this.store.updateTask(task.hostId, task.id, { unread: false }));
    }
    await Promise.all(calls);
  }

  private async confirmArchiveProject(): Promise<void> {
    const target = this.archiveProjectTarget;
    if (target === null || this.archivingProject) return;
    this.archivingProject = true;
    const params: ProjectArchiveWireParams = { path: target.projectPath };
    try {
      await this.store.requestHost(target.hostId, 'projects.archive', params);
      await this.store.refreshHostProjects(target.hostId).catch((): void => {});
      this.archiveProjectTarget = null;
    } catch (error) {
      this.store.showToast(
        formatAppActionFailure('project_archive', error as BotActionError, this.lang()),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.archivingProject = false;
    }
  }

  private projectEditSubmitGuard(hostId: string, project: Project): () => boolean {
    const owner = this.store.workflowOwner();
    const account = accountSession.sessionGeneration;
    const pairing = this.store.hostPairingKey(hostId);
    const path = project.path;
    return (): boolean => {
      if (!this.store.isHostConnected(hostId) || securityLock.snapshot().locked) return false;
      if (this.store.workflowOwner() !== owner || accountSession.sessionGeneration !== account ||
        this.store.hostPairingKey(hostId) !== pairing) {
        return false;
      }
      const live = this.store.projectFor(hostId, path);
      return live !== undefined && live.archivedAt === undefined;
    };
  }

  private removalScope(hostId: string, project: Project): string {
    return JSON.stringify([this.store.workflowOwner(), accountSession.sessionGeneration, securityLock.lockCount,
      this.store.hostPairingKey(hostId), this.store.hostConnectionGeneration(hostId),
      project.path, project.name, project.archivedAt]);
  }

  private sameRemovalScope(target: RemoveProjectTarget): boolean {
    if (target.request !== this.removalRequest || securityLock.snapshot().locked) return false;
    const project = this.store.hostProjectsByHost[target.hostId]?.find(p => p.path === target.projectPath);
    return !!project && target.scope === this.removalScope(target.hostId, project);
  }

  private currentRemoval(target: RemoveProjectTarget): boolean {
    return !target.offline && this.store.isHostConnected(target.hostId) && this.sameRemovalScope(target);
  }

  private async beginRemoveProject(item: HomeProjectRowModel): Promise<void> {
    if (item.project === undefined) return;
    await this.prepareRemoval(item.hostId, item.project, item);
  }

  private async prepareRemoval(hostId: string, project: Project, row?: HomeProjectRowModel): Promise<void> {
    if (this.removeTarget || this.removingProject || securityLock.snapshot().locked) return;
    // Only the most recent selection may present a confirmation after reading running work.
    const target: RemoveProjectTarget = {
      request: ++this.removalRequest, scope: this.removalScope(hostId, project),
      offline: !this.store.isHostConnected(hostId),
      hostId, projectPath: project.path, projectName: project.name,
      signature: '', runningIds: [], sessionCount: 0, archivedCount: 0, runningCount: 0,
    };
    if (!IOS_PARITY_UI && target.offline && this.sameRemovalScope(target)) {
      target.runningCount = row ? homeProjectRunningCount(row) : 0;
      this.removeTarget = target;
      return;
    }
    if (!this.currentRemoval(target)) return;
    if (!this.store.projectRemovalImpact(hostId, project.path)) {
      this.store.showToast(removeProjectReading(this.lang()));
    }
    const impact = await this.store.readProjectRemovalImpact(hostId, project.path,
      (): boolean => this.currentRemoval(target));
    if (!this.currentRemoval(target)) return;
    if (!impact) {
      this.store.showToast(removeProjectIncomplete(this.lang()));
      return;
    }
    target.signature = impact.signature;
    target.runningIds = impact.runningIds;
    target.sessionCount = impact.sessionCount;
    target.archivedCount = impact.archivedCount;
    target.runningCount = impact.runningCount;
    this.removeTarget = target;
  }

  private async confirmRemoveProject(target: RemoveProjectTarget): Promise<void> {
    if (this.removeTarget?.request !== target.request || this.removingProject) return;
    // A question shown from the offline cache cannot authorize removal after reconnecting.
    if (target.offline) {
      this.removeTarget = null;
      if (this.sameRemovalScope(target)) {
        this.store.showToast(projectStrings(this.lang()).couldNotRemoveProject, '', undefined, 'alert');
      }
      return;
    }
    const selected = (): boolean => this.removeTarget?.request === target.request && this.currentRemoval(target);
    const current = (): boolean => selected() &&
      this.store.projectRemovalImpact(target.hostId, target.projectPath)?.signature === target.signature;
    // Background work can change without a new session summary.
    this.removingProject = true;
    const latest = current() ?
      await this.store.readProjectRemovalImpact(target.hostId, target.projectPath, selected) : undefined;
    this.removingProject = false;
    if (this.removeTarget?.request !== target.request) return;
    const changed = !current() || !latest || latest.signature !== target.signature ||
      JSON.stringify(latest.runningIds) !== JSON.stringify(target.runningIds);
    if (changed) {
      this.removeTarget = null;
      if (this.currentRemoval(target)) {
        const project = this.store.hostProjectsByHost[target.hostId]?.find(p => p.path === target.projectPath);
        if (project) await this.prepareRemoval(target.hostId, project);
      }
      return;
    }
    this.removingProject = true;
    const ok = await this.store.removeProject(target.hostId, target.projectPath, current);
    this.removingProject = false;
    if (this.removeTarget?.request !== target.request) return;
    this.removeTarget = null;
    if (!ok) {
      this.store.showToast(projectStrings(this.lang()).couldNotRemoveProject, '', undefined, 'alert');
    }
  }

  private openWorktreeSettingsFor(hostId: string, projectPath: string, projectName: string): void {
    if (this.onOpenWorktreeSettings !== undefined) {
      this.onOpenWorktreeSettings(hostId, projectPath, projectName);
    } else {
      this.worktreeTarget = { hostId, projectPath, projectName };
    }
  }

  private openNewSubSessionFor(fullSessionId: string): void {
    if (this.onOpenNewSubSession !== undefined) {
      this.onOpenNewSubSession(fullSessionId);
    } else {
      this.subSessionParentId = fullSessionId;
    }
  }

  private async toggleUnreadNode(node: HomeNode): Promise<void> {
    const unread = homeNodeUnseen(node);
    if (node.kind === 'task' && node.task !== undefined) {
      await this.store.updateTask(node.hostId, node.task.id, { unread: !unread });
    } else if (node.session !== undefined) {
      await this.store.markSessionUnread(node.session.id, !unread);
    }
  }

  private async requestArchiveNode(node: HomeNode): Promise<void> {
    if (node.kind === 'task' && node.task !== undefined) {
      await archiveTaskWithPinUndo(this.store, node.hostId, node.task.id, this.lang());
      return;
    }
    if (node.session === undefined) return;
    const kids = userSubSessionsOf(this.store, node.session.id);
    const hasRunningKid = kids.some((k: SessionSummary): boolean => 
      k.phase === 'running' || k.phase === 'background' || k.phase === 'needs_you');
    if (kids.length > 0 && hasRunningKid) {
      this.archiveChildrenAsk = { hostId: node.hostId, summary: node.session, kids };
      return;
    }
    await archiveSessionWithPinUndo(this.store, node.session.id, this.lang(), true);
  }

  private dissolveNode(node: HomeNode): void {
    const compId = `home-tree-node-${node.id}`;
    if (node.kind === 'task' && node.task !== undefined) {
      rowDustCoordinator.dissolveTask(
        this.getUIContext(),
        this.store,
        node.hostId,
        node.task.id,
        compId,
        this.palette.app,
      );
    } else if (node.session !== undefined) {
      rowDustCoordinator.dissolveSession(
        this.getUIContext(),
        this.store,
        node.session.id,
        compId,
        this.palette.app,
      );
    }
  }

  // MARK: - Formatting helpers for project rows & tree rows

  private projectLineText(item: HomeProjectRowModel): string {
    const ps = projectStrings(this.lang());
    const line = item.line;
    if (line.kind === 'waiting') {
      const firstTitle = line.nodes.length > 0 ? homeNodeTitle(line.nodes[0]) : '';
      return line.nodes.length === 1
        ? ps.waitingSingle.replace('{title}', firstTitle)
        : ps.waitingMulti.replace('{n}', String(line.nodes.length)).replace('{title}', firstTitle);
    }
    if (line.kind === 'running') {
      const titles: string[] = [];
      for (let i = 0; i < Math.min(2, line.nodes.length); i++) {
        titles.push(homeNodeTitle(line.nodes[i]));
      }
      return line.nodes.length === 1
        ? titles[0]
        : ps.runningMulti.replace('{n}', String(line.nodes.length)).replace('{titles}', titles.join(', '));
    }
    if (line.kind === 'stopped' && line.stoppedSummary !== undefined) {
      if (line.stoppedKind === 'limit') {
        const label = line.stoppedSummary.lastTurn?.limit?.label ?? yuyuUiCopy(this.lang()).planFallback;
        return ps.limitRow.replace('{label}', label);
      }
      return ps.failedRow.replace('{title}', line.stoppedSummary.title);
    }
    if (line.kind === 'unread') {
      const firstTitle = line.nodes.length > 0 ? homeNodeTitle(line.nodes[0]) : '';
      const count = item.unreadSessions.length + item.unreadTasks.length;
      return count > 1
        ? ps.unreadMulti.replace('{n}', String(count)).replace('{title}', firstTitle)
        : firstTitle;
    }
    if (line.kind === 'latest' && line.nodes.length > 0) {
      return homeNodeTitle(line.nodes[0]);
    }
    return ps.noSessionsYet;
  }

  private projectLineColor(item: HomeProjectRowModel): string {
    if (item.line.kind === 'waiting') return this.palette.att;
    if (item.line.kind === 'stopped') {
      return item.line.stoppedKind === 'limit' ? this.palette.limitWarn : this.palette.dangerStrong;
    }
    if (item.line.kind === 'running' || item.line.kind === 'unread') return this.palette.ink2;
    return this.palette.ink3;
  }

  private pinnedBotWaitingCount(bot: BotView): number {
    return this.store.botPageWaitingCount(bot);
  }

  private pinnedBotSubtitleText(bot: BotView): string {
    const sub = botContactSubtitle(bot, this.store.requestsForBot(bot.hostId, bot.id), this.lang());
    return sub.prefix !== null ? `[${sub.prefix}] ${sub.text}` : sub.text;
  }

  private pinnedBotSubtitleColor(bot: BotView): string {
    const sub = botContactSubtitle(bot, this.store.requestsForBot(bot.hostId, bot.id), this.lang());
    if (sub.attention) return this.palette.att;
    return this.palette.ink3;
  }

  private pinnedNodeProject(node: HomeNode): string {
    let rawProject: string = '';
    if (node.session !== undefined && node.session.projectName.length > 0) {
      rawProject = node.session.projectName;
    } else if (node.task !== undefined && node.task.projectName.length > 0) {
      rawProject = node.task.projectName;
    } else if (node.projectPath.length > 0) {
      const normalized = node.projectPath.replace(/[\\/]+$/, '');
      const sep = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
      rawProject = sep >= 0 ? normalized.slice(sep + 1) : normalized;
    }
    return node.scratch || rawProject.length === 0 ? projectStrings(this.lang()).noProject : rawProject;
  }

  /** What the row says of a workflow anywhere, and its project, which is not over it here. */
  private pinnedNodeLine(node: HomeNode): WorkflowLine | undefined {
    const line = this.nodeLine(node);
    if (line === undefined) return undefined;
    const rest = [line.rest, line.place ?? '', this.pinnedNodeProject(node)]
      .filter((part: string): boolean => part.length > 0).join(' · ');
    return { lead: line.lead, tone: line.tone, rest };
  }

  private pinnedNodeSubtitleText(node: HomeNode): string {
    if (node.session?.needsYouReason !== undefined && node.session.needsYouReason.length > 0) {
      return needsYouWords(node.session.needsYouReason, this.lang());
    }
    const projName: string = this.pinnedNodeProject(node);
    if (node.session?.branch !== undefined && node.session.branch.length > 0) {
      return `${projName} · ${node.session.branch}`;
    }
    return projName;
  }

  private pinnedNodeSubtitleColor(node: HomeNode): string {
    if (node.session?.needsYouReason !== undefined && node.session.needsYouReason.length > 0) {
      return this.palette.att;
    }
    return this.palette.ink3;
  }

  private pinnedBotKey(entry: HomePinnedBotItem, showHostSecondLine: boolean): string {
    const b = entry.bot;
    const sub = botContactSubtitle(b, this.store.requestsForBot(b.hostId, b.id), this.lang());
    return `pbot:${b.hostId}/${b.id}:${botFaceKey(b)}:${b.name}:${b.status}:${b.paused ? 1 : 0}:${this.store.botPageActiveCount(b)}:${this.pinnedBotWaitingCount(b)}:${b.unread ? 1 : 0}:${b.updatedAt}:${sub.prefix ?? ''}:${sub.attention ? 1 : 0}:${sub.text}:${entry.scope}:${entry.pinnedAt}:${entry.localOnly ? 1 : 0}:${this.store.hostSupportsSidebarPins(b.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}:${this.store.isHostConnected(b.hostId) ? 1 : 0}:${this.isTreeMode() ? 1 : 0}:${showHostSecondLine ? 1 : 0}:${this.tick}`;
  }

  private pinnedNodeKey(node: HomeNode, scope: string, showHostSecondLine: boolean): string {
    const muted = node.session !== undefined && this.store.isSessionMuted(node.session.id) ? 1 : 0;
    const wt = node.session?.worktree !== undefined ? 1 : 0;
    const subRun = node.session !== undefined ? this.store.runningSubagentCount(node.session.id) : 0;
    const subAll = node.session !== undefined ? this.store.allSubagentsOf(node.session.id).length : 0;
    const swarmMembers = node.session !== undefined ? this.store.swarmSidebarMembersFor(node.session.id) : [];
    const swarmSig = swarmMembers.length > 0
      ? `${this.store.swarmRevision}:${swarmMembers.map((m: SwarmSidebarMember): string =>
        `${m.name}/${m.working ? 1 : 0}/${m.needsYou ? 1 : 0}`).join(',')}`
      : '0';
    const line = this.pinnedNodeLine(node);
    return `pnode:${line === undefined ? '' : workflowLineText(line)}:${homeNodeKey(node)}:${homeNodeTitle(node)}:${scope}:${muted}:${wt}:${subRun}/${subAll}/${this.store.showFinishedSubagents ? 1 : 0}:${this.store.hostSupportsSidebarPins(node.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}:${this.store.isHostConnected(node.hostId) ? 1 : 0}:${this.isTreeMode() ? 1 : 0}:${showHostSecondLine ? 1 : 0}:${this.store.activeSessionId === node.session?.id ? 1 : 0}:${swarmSig}:${this.tick}`;
  }

  private projectRowKey(
    item: HomeProjectRowModel,
    showHostPill: boolean,
    showHostSecondLine: boolean,
  ): string {
    const pinnedAt = projectRowPinnedAt(item) ?? 0;
    const pinScope = projectRowPinScope(item) ?? '';
    return `${this.recorded(item).length}:${this.movedLines(item).join()}:${item.id}:${item.updatedAt}:${item.line.kind}:${item.line.nodes.length}:${item.hasUnread ? 1 : 0}:${pinnedAt}:${pinScope}:${this.store.hostSupportsSidebarPins(item.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}:${this.store.isHostConnected(item.hostId) ? 1 : 0}:${item.project?.name ?? ''}:${item.project?.icon?.kind ?? ''}:${item.project?.icon?.value ?? ''}:${showHostPill ? 1 : 0}:${showHostSecondLine ? 1 : 0}:${this.tick}`;
  }

  private treeSessionRowKey(node: HomeNode, hostOnline: boolean): string {
    const muted = node.session !== undefined && this.store.isSessionMuted(node.session.id) ? 1 : 0;
    const wt = node.session?.worktree !== undefined ? 1 : 0;
    const subRun = node.session !== undefined ? this.store.runningSubagentCount(node.session.id) : 0;
    const subAll = node.session !== undefined ? this.store.allSubagentsOf(node.session.id).length : 0;
    const swarmMembers = node.session !== undefined ? this.store.swarmSidebarMembersFor(node.session.id) : [];
    const swarmSig = swarmMembers.length > 0
      ? `${this.store.swarmRevision}:${swarmMembers.map((m: SwarmSidebarMember): string =>
        `${m.name}/${m.working ? 1 : 0}/${m.needsYou ? 1 : 0}`).join(',')}`
      : '0';
    const line = this.nodeLine(node);
    return `tsr:${line === undefined ? '' : workflowLineText(line)}:${homeNodeKey(node)}:${homeNodeTitle(node)}:${muted}:${wt}:${subRun}/${subAll}/${this.store.showFinishedSubagents ? 1 : 0}:${this.store.hostSupportsSidebarPins(node.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}:${hostOnline ? 1 : 0}:${this.store.activeSessionId === node.session?.id ? 1 : 0}:${swarmSig}:${this.tick}`;
  }

  private treeProjectBlockKey(
    item: HomeProjectRowModel,
    showHostPill: boolean,
    showHostSecondLine: boolean,
  ): string {
    const expanded = this.isTreeItemExpanded(item);
    const hostOnline = this.store.isHostConnected(item.hostId);
    const pinnedAt = projectRowPinnedAt(item) ?? 0;
    const pinScope = projectRowPinScope(item) ?? '';
    const childSigs: string[] = [];
    if (expanded) {
      const visible = this.treeVisibleSessionsForProject(item);
      for (let i = 0; i < visible.length; i++) {
        childSigs.push(this.treeSessionRowKey(visible[i], hostOnline));
      }
    }
    return `tblk:${this.recorded(item).length}:${this.movedLines(item).join()}:${item.id}:${item.project?.name ?? ''}:${item.project?.icon?.kind ?? ''}:${item.project?.icon?.value ?? ''}:${expanded ? 1 : 0}:${item.nodes.length}:${item.updatedAt}:${item.line.kind}:${item.hasUnread ? 1 : 0}:${pinnedAt}:${pinScope}:${this.store.hostSupportsSidebarPins(item.hostId) ? 1 : 0}:${this.store.showsComputerPinPlace() ? 1 : 0}:${hostOnline ? 1 : 0}:${showHostPill ? 1 : 0}:${showHostSecondLine ? 1 : 0}:${this.tick}|${childSigs.join(';')}`;
  }

  private hostGroupBrowseKey(group: HomeHostProjectGroup, index: number): string {
    const isOpen = this.isHostGroupOpen(group.host.id);
    const treeMode = this.isTreeMode();
    const itemKeys: string[] = [];
    if (isOpen) {
      for (let i = 0; i < group.pinnedBots.length; i++) {
        itemKeys.push(this.pinnedBotKey(group.pinnedBots[i], false));
      }
      for (let i = 0; i < group.pinnedProjects.length; i++) {
        itemKeys.push(treeMode
          ? this.treeProjectBlockKey(group.pinnedProjects[i], false, false)
          : this.projectRowKey(group.pinnedProjects[i], false, false));
      }
      for (let i = 0; i < group.pinnedNodes.length; i++) {
        itemKeys.push(this.pinnedNodeKey(group.pinnedNodes[i], 'global', false));
      }
      for (let i = 0; i < group.unpinnedItems.length; i++) {
        itemKeys.push(treeMode
          ? this.treeProjectBlockKey(group.unpinnedItems[i], false, false)
          : this.projectRowKey(group.unpinnedItems[i], false, false));
      }
    }
    return `hgrp:${group.host.id}:${index}:${treeMode ? 'tree' : 'drill'}:${isOpen ? 1 : 0}:${group.allInPinned ? 1 : 0}:${group.visibleProjectCount}:${group.hiddenEmptyCount}:${group.waitingCount}:${group.runningCount}:${this.store.hostSupportsSidebarPins(group.host.id) ? 1 : 0}:${group.host.signal ?? ''}:${group.host.connection}:${group.host.relayOrigin ?? ''}:${group.host.relayRegion ?? ''}:${group.host.relayIsOwn === true ? 1 : 0}:${group.host.relayPreference ?? 'auto'}:${this.store.homeProjectSort}:${this.store.homeShowEmptyProjects ? 1 : 0}:${this.tick}|${itemKeys.join(';')}`;
  }

  // MARK: - Menus

  @Builder
  private CardBotPins() {
    Menu() {
      ForEach(homeBots(this.store, this.store.selectedHostId ?? ''), (bot: BotView) => {
        MenuItem({
          content: this.isSeveral() ? bot.name + ' · ' + (this.store.hostById(bot.hostId)?.name ?? bot.hostId) : bot.name,
          labelInfo: this.store.botPinOf(bot.hostId, bot.id) ? '✓' : '',
        }).onClick((): void => {
          const live = this.store.botById(bot.hostId, bot.id);
          if (live && live.createdAt === bot.createdAt) this.handleBotMenuPin(live, false);
        });
      }, (bot: BotView): string => this.botPinSigForMenu(bot))
    }
  }

  private botPinSigForMenu(bot: BotView): string {
    return bot.hostId + '/' + bot.id + ':' + bot.name + ':' + (this.store.effectiveBotPinScope(bot.hostId, bot.id) ?? '');
  }

  @Builder
  private ProjectsDisplayMenu() {
    Menu() {
      // View mode: Project list vs Expanded tree
      MenuItemGroup() {
        MenuItem({
          content: homeNewSessionStrings(this.lang()).viewList,
          labelInfo: this.store.homeProjectStyle === 'drilldown' ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeProjectStyle('drilldown'));
        MenuItem({
          content: homeNewSessionStrings(this.lang()).viewTree,
          labelInfo: this.store.homeProjectStyle === 'tree' ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeProjectStyle('tree'));
      }

      // Grouping (multi-host All scope only)
      if (this.isSeveral()) {
        MenuItemGroup() {
          MenuItem({
            content: homeNewSessionStrings(this.lang()).groupByComputer,
            labelInfo: this.store.homeProjectLayout === 'computer' ? '✓' : '',
          })
            .onClick((): void => this.store.setHomeProjectLayout('computer'));
          MenuItem({
            content: homeNewSessionStrings(this.lang()).groupFlat,
            labelInfo: this.store.homeProjectLayout === 'flat' ? '✓' : '',
          })
            .onClick((): void => this.store.setHomeProjectLayout('flat'));
        }
      }

      // Sort order
      MenuItemGroup({ header: homeNewSessionStrings(this.lang()).sortBy }) {
        MenuItem({
          content: homeNewSessionStrings(this.lang()).sortCustom,
          labelInfo: this.store.homeProjectSort === 'custom' ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeProjectSort('custom'));
        MenuItem({
          content: homeNewSessionStrings(this.lang()).sortActivity,
          labelInfo: this.store.homeProjectSort === 'recent' ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeProjectSort('recent'));
        MenuItem({
          content: homeNewSessionStrings(this.lang()).sortName,
          labelInfo: this.store.homeProjectSort === 'name' ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeProjectSort('name'));
      }

      // Visibility & Collapse all (includes Bots strip!)
      MenuItemGroup() {
        MenuItem({
          content: this.store.homeShowEmptyProjects
            ? homeNewSessionStrings(this.lang()).hideEmptyProjects
            : homeNewSessionStrings(this.lang()).showEmptyProjects,
        })
          .onClick((): void => this.store.setHomeShowEmptyProjects(!this.store.homeShowEmptyProjects));

        MenuItem({
          content: homeNewSessionStrings(this.lang()).showBots,
          labelInfo: this.showBotsInMenu() ? '✓' : '',
        })
          .onClick((): void => this.store.setHomeShowBots(!this.showBotsInMenu()));

        if (IOS_PARITY_UI) {
          MenuItem({ content: yuyuBotOrderStrings(this.lang()).allBots })
            .onClick((): void => this.onOpenBots());
        }
        if (IOS_PARITY_UI && this.hasVisibleBots()) {
          MenuItem({
            content: pinStrings(this.lang()).pinAction + ' Bot', labelInfo: '›',
            builder: (): void => { this.CardBotPins(); },
          });
        }
        if (IOS_PARITY_UI ? this.disclosure.length > 0 : this.hasCollapsibleSections()) {
          MenuItem({
            content: (IOS_PARITY_UI ? this.disclosure === 'expand' : this.allCollapsibleSectionsCollapsed())
              ? homeNewSessionStrings(this.lang()).expandAll
              : homeNewSessionStrings(this.lang()).collapseAll,
          })
            .onClick((): void => {
              if (IOS_PARITY_UI) this.toggleVersion++;
              else this.toggleCollapseAllSections();
            });
        }
      }

      // Archived sessions
      MenuItemGroup() {
        MenuItem({ content: projectStrings(this.lang()).archivedSessions })
          .onClick((): void => this.onOpenArchived(this.store.selectedHostId));
      }
    }
  }

  @Builder
  private HostHeaderContextMenu(host: HostSummary) {
    Menu() {
      MenuItem({ content: this.lang() === 'zh-CN' ? `仅查看 ${host.name}` : `Show only ${host.name}` })
        .onClick((): void => { this.store.pickComputer(host.id); });
      MenuItem({ content: projectStrings(this.lang()).manageComputers })
        .onClick((): void => this.onOpenHost(host.id));
    }
  }

  @Builder
  private ProjectContextMenu(item: HomeProjectRowModel, inTree: boolean, fromPinned: boolean) {
    Menu() {
      MenuItemGroup() {
        if (inTree) {
          MenuItem({ content: homeNewSessionStrings(this.lang()).openProject })
            .onClick((): void => this.onOpenProject(item.hostId, item.project !== undefined ? item.project.path : null));
        }
        MenuItem({ content: projectStrings(this.lang()).newSession })
          .enabled(this.store.isHostConnected(item.hostId))
          .onClick((): void => this.onNewSessionInProject(item.hostId, item.project !== undefined ? item.project.path : null));
        if (item.hasUnread) {
          MenuItem({ content: projectStrings(this.lang()).markAllAsRead })
            .onClick((): void => { void this.markProjectRead(item); });
        }
      }

      MenuItemGroup() {
        if (this.projectPinMenuOpensPlaces(item)) {
          MenuItem({
            content: pinStrings(this.lang()).pinAction,
            labelInfo: '›',
          })
            .enabled(this.store.isHostConnected(item.hostId))
            .onClick((): void => this.handleProjectMenuPin(item, fromPinned));
        } else {
          MenuItem({
            content: this.projectPinMenuModel(item).showUnpin
              ? pinStrings(this.lang()).unpinAction
              : pinStrings(this.lang()).pinAction,
          })
            .enabled(this.store.isHostConnected(item.hostId))
            .onClick((): void => this.handleProjectMenuPin(item, fromPinned));
        }

        if (IOS_PARITY_UI && item.project === undefined && this.archivedCountForProject(item.hostId, null) > 0) {
          MenuItem({
            content: homeNewSessionStrings(this.lang()).showArchivedCount.replace(
              '{n}', String(this.archivedCountForProject(item.hostId, null))),
          }).onClick((): void => this.onOpenArchived(item.hostId, ''));
        }
        if (item.project !== undefined) {
          MenuItem({ content: homeNewSessionStrings(this.lang()).editProjectEllipsis })
            .onClick((): void => {
              this.editTarget = {
                hostId: item.hostId,
                project: item.project!,
                canSubmit: this.projectEditSubmitGuard(item.hostId, item.project!),
              };
            });

          MenuItem({ content: projectStrings(this.lang()).worktreeSettingsEllipsis })
            .onClick((): void => this.openWorktreeSettingsFor(item.hostId, item.project!.path, item.project!.name));

          if (this.archivedCountForProject(item.hostId, item.project.path) > 0) {
            MenuItem({
              content: homeNewSessionStrings(this.lang()).showArchivedCount.replace(
                '{n}',
                String(this.archivedCountForProject(item.hostId, item.project.path)),
              ),
            })
              .onClick((): void => {
                if (IOS_PARITY_UI) this.onOpenArchived(item.hostId, item.project!.path);
                else this.onOpenArchived(item.hostId);
              });
          }

          MenuItem({ content: projectStrings(this.lang()).importSessionsEllipsis })
            .enabled(this.store.isHostConnected(item.hostId))
            .onClick((): void => {
              this.importTarget = {
                hostId: item.hostId,
                projectPath: item.project!.path,
                projectName: item.project!.name,
              };
            });
        }
      }

      if (item.project !== undefined) {
        MenuItemGroup() {
          MenuItem({ content: projectStrings(this.lang()).files })
            .onClick((): void => this.onOpenProjectPanel(item.hostId, item.project!.path, 'files'));
          MenuItem({ content: projectStrings(this.lang()).changes })
            .onClick((): void => this.onOpenProjectPanel(item.hostId, item.project!.path, 'changes'));
          MenuItem({ content: projectStrings(this.lang()).artifacts })
            .onClick((): void => this.onOpenProjectPanel(item.hostId, item.project!.path, 'artifacts'));
        }

        MenuItemGroup() {
          MenuItem({ content: homeNewSessionStrings(this.lang()).archiveProjectEllipsis })
            .enabled(this.store.isHostConnected(item.hostId))
            .onClick((): void => {
              this.archiveProjectTarget = {
                hostId: item.hostId,
                projectPath: item.project!.path,
                projectName: item.project!.name,
              };
            });
          MenuItem({ content: projectStrings(this.lang()).removeProjectEllipsis })
            .onClick((): void => { void this.beginRemoveProject(item); });
        }
      }
    }
  }

  private async stopSession(id: string): Promise<void> {
    const result = await this.store.sessionActionResult(id, 'cancel');
    if (!result.ok) this.store.showToast(sessionStrings(this.lang()).actionFailed, '', undefined, 'alert');
  }

  @Builder
  private PinnedBotContextMenu(bot: BotView, fromPinned: boolean) {
    Menu() {
      MenuItemGroup() {
        MenuItem({ content: projectStrings(this.lang()).openBot })
          .onClick((): void => this.onOpenBot(bot.hostId, bot.id));
        MenuItem({ content: projectStrings(this.lang()).newChat })
          .enabled(this.store.isHostConnected(bot.hostId))
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'new_chat'));
        MenuItem({ content: projectStrings(this.lang()).tasks })
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'tasks'));
      }
      MenuItemGroup() {
        if (this.botPinMenuOpensPlaces(bot)) {
          MenuItem({ content: pinStrings(this.lang()).pinAction, labelInfo: '›' })
            .onClick((): void => this.handleBotMenuPin(bot, fromPinned));
        } else {
          MenuItem({
            content: this.botPinMenuModel(bot).showUnpin
              ? pinStrings(this.lang()).unpinAction
              : pinStrings(this.lang()).pinAction,
          })
            .onClick((): void => this.handleBotMenuPin(bot, fromPinned));
        }
        MenuItem({ content: bot.paused ? projectStrings(this.lang()).resume : projectStrings(this.lang()).pause })
          .enabled(this.store.isHostConnected(bot.hostId) && !this.store.isBotActionBusy(botPauseActionKey(bot.hostId, bot.id)))
          .onClick((): void => {
            void this.store.toggleBotPausedAction(bot.hostId, bot.id, !bot.paused, this.lang());
          });
        MenuItem({ content: projectStrings(this.lang()).botSettings })
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'settings'));
      }
    }
  }

  @Builder
  private SessionFullContextMenu(node: HomeNode, fromPinned: boolean) {
    Menu() {
      if (node.session !== undefined && hasOpenTurn(node.session)) {
        MenuItemGroup() {
          MenuItem({ content: homeNewSessionStrings(this.lang()).stopAction })
            .onClick((): void => {
              void this.stopSession(node.session!.id);
            });
        }
      }

      MenuItemGroup() {
        if (canPinHomeNode(node)) {
          MenuItem({
            content: pinStrings(this.lang()).pinAction,
            labelInfo: '›',
          })
            .onClick((): void => this.openNodePinPlaces(node, fromPinned));
        }

        MenuItem({
          content: homeNodeUnseen(node)
            ? homeNewSessionStrings(this.lang()).markAsReadAction
            : homeNewSessionStrings(this.lang()).markAsUnreadAction,
        })
          .onClick((): void => { void this.toggleUnreadNode(node); });

        if (node.session !== undefined) {
          MenuItem({ content: homeNewSessionStrings(this.lang()).renameEllipsis })
            .onClick((): void => { this.renameTarget = node.session!; });

          if (this.store.canMuteHost(node.hostId)) {
            MenuItem({
              content: this.store.isSessionMuted(node.session.id)
                ? homeNewSessionStrings(this.lang()).unmuteNotifications
                : homeNewSessionStrings(this.lang()).muteNotifications,
            })
              .onClick((): void => {
                const muted = this.store.isSessionMuted(node.session!.id);
                void this.store.toggleSessionMutedAction(node.session!.id, !muted, this.lang());
              });
          }
        }
      }

      if (node.session !== undefined) {
        MenuItemGroup() {
          if (this.store.canForkSession(node.hostId, node.session.agentId)) {
            MenuItem({ content: homeNewSessionStrings(this.lang()).forkAction })
              .enabled(this.store.isHostConnected(node.hostId))
              .onClick((): void => {
                void this.store.forkSession(node.session!.id).then((newId: string | null): void => {
                  if (newId !== null) this.onSelectSession(newId);
                });
              });
          }
          MenuItem({ content: homeNewSessionStrings(this.lang()).newSubSessionAction })
            .enabled(this.store.isHostConnected(node.hostId))
            .onClick((): void => this.openNewSubSessionFor(node.session!.id));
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
        if (node.session === undefined || node.session.parentId === undefined) {
          if (node.session !== undefined && userSubSessionsOf(this.store, node.session.id).length > 0) {
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveAllAction })
              .onClick((): void => { void this.requestArchiveNode(node); });
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveOnlyThisAction })
              .onClick((): void => {
                void archiveSessionWithPinUndo(this.store, node.session!.id, this.lang(), false);
              });
          } else {
            MenuItem({ content: homeNewSessionStrings(this.lang()).archiveAction })
              .onClick((): void => { void this.requestArchiveNode(node); });
          }
        }
        MenuItem({ content: homeNewSessionStrings(this.lang()).deleteSessionEllipsis })
          .onClick((): void => this.dissolveNode(node));
      }
    }
  }

  // MARK: - Section header, Host header, Project rows & Tree rows

  @Builder
  private ProjectsSectionHeader() {
    Row({ space: 8 }) {
      Text(projectStrings(this.lang()).projectsTitle)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);

      Text(String(this.currentSnapshot().visibleProjectCount))
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.faint);

      Blank();

      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink2 });
      }
      .width(28)
      .height(28)
      .borderRadius(14)
      .backgroundColor(this.palette.subtle)
      .bindMenu(this.ProjectsDisplayMenu);
    }
    .width('100%')
    .padding({ left: 18, right: 16, top: 8, bottom: 2 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private HostGroupHeader(group: HomeHostProjectGroup, isFirst: boolean) {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: this.isHostGroupOpen(group.host.id) ? 'chevron-down' : 'chevron-right',
        iconSize: 12,
        tint: this.palette.ink3,
      });

      HostIcon({
        platform: group.host.platform,
        iconSize: 14,
        tint: this.store.isHostConnected(group.host.id) ? this.palette.ink2 : this.palette.faint,
      });

      Text(group.host.name)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.store.isHostConnected(group.host.id) ? this.palette.ink : this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);

      ComputerDot({ host: group.host, palette: this.palette, dotSize: 6.5 });

      Text(pickerConnectionText(group.host, this.store.hostOfflineSince[group.host.id], this.lang(), Date.now()))
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(hostNeedsKettuUpdate(group.host) ? this.palette.limitWarn : this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      if (!this.isHostGroupOpen(group.host.id)) {
        if (group.waitingCount > 0) {
          Text(projectWaitingCount(this.lang(), group.waitingCount))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.att);
        } else if (group.runningCount > 0) {
          Row({ space: 4 }) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 9,
              reduceMotion: this.store.reduceMotion,
            });
            Text(String(group.runningCount))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
      }

      Text(String(group.visibleProjectCount))
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(this.palette.faint);
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: isFirst ? 4 : 12, bottom: 6 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.toggleHostGroupFold(group.host.id))
    .bindContextMenu(this.HostHeaderContextMenu(group.host), ResponseType.LongPress);
  }

  @Builder
  private PinnedSectionHeader() {
    Row({ space: 6 }) {
      YuyuIcon({
        icon: this.pinnedCollapsed ? 'chevron-right' : 'chevron-down',
        iconSize: 12,
        tint: this.palette.ink3,
      });

      YuyuIcon({
        icon: 'pin',
        iconSize: 12,
        tint: this.palette.ink3,
      });

      Text(pinStrings(this.lang()).pinnedSection)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3);

      Text(String(this.currentSnapshot().pinned.totalCount))
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.faint);

      Blank();

      if (this.pinnedCollapsed) {
        if (this.currentSnapshot().pinned.waitingCount > 0) {
          Text(projectWaitingCount(this.lang(), this.currentSnapshot().pinned.waitingCount))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.att);
        } else if (this.currentSnapshot().pinned.runningCount > 0) {
          Row({ space: 4 }) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 9,
              reduceMotion: this.store.reduceMotion,
            });
            Text(String(this.currentSnapshot().pinned.runningCount))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
      }
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 6, bottom: 4 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.togglePinnedCollapsed());
  }

  @Builder
  private AllInPinnedNote() {
    Text(pinStrings(this.lang()).everythingInPinned)
      .fontSize(scaledFont(13, this.store.textSizeIndex))
      .fontColor(this.palette.ink3)
      .width('100%')
      .padding({ left: 18, right: 18, top: 6, bottom: 10 });
  }

  @Builder
  private PinnedBotSwipeStart(bot: BotView, fromPinned: boolean) {
    Row() {
      Button(pinStrings(this.lang()).pinAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.info)
        .borderRadius(10)
        .height('100%')
        .padding({ left: 14, right: 14 })
        .onClick((): void => this.openBotPinPlaces(bot, fromPinned));
    }
    .padding({ right: 8, top: 2, bottom: 2 })
    .height('100%');
  }

  @Builder
  private PinnedBotRow(
    entry: HomePinnedBotItem,
    showHostSecondLine: boolean,
    fromPinned: boolean,
  ) {
    Column() {
      Row({ space: this.isTreeMode() ? 10 : 12 }) {
        BotAvatarView({
          avatar: entry.bot.avatar,
          avatarSize: this.isTreeMode() ? 30 : 40,
          status: entry.bot.paused
            ? 'paused'
            : (this.pinnedBotWaitingCount(entry.bot) > 0
              ? 'needs_you'
              : (this.store.botPageActiveCount(entry.bot) > 0 ? 'running' : 'idle')),
          fallbackName: entry.bot.name,
          ground: this.isTreeMode() ? this.palette.app : this.palette.card,
          showReadyDot: false,
          botHostId: entry.bot.hostId,
          botId: entry.bot.id,
          botUpdatedAt: entry.bot.updatedAt,
          customImageUrl: this.store.botAvatarUrl(entry.bot.hostId, entry.bot.id),
          palette: this.palette,
          isDark: this.isDark,
          reduceMotion: this.store.reduceMotion,
        });

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(entry.bot.name)
              .fontSize(scaledFont(this.isTreeMode() ? 14.5 : 15.5, this.store.textSizeIndex))
              .fontWeight(entry.bot.unread === true || this.pinnedBotWaitingCount(entry.bot) > 0
                ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);


            if (this.pinnedBotWaitingCount(entry.bot) > 0) {
              Text(String(this.pinnedBotWaitingCount(entry.bot)))
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor('#FFFFFF')
                .padding({ left: 5.5, right: 5.5 })
                .constraintSize({ minWidth: 18, minHeight: 18 })
                .textAlign(TextAlign.Center)
                .backgroundColor(this.palette.dangerStrong)
                .borderRadius(999);
            } else if (this.store.botPageActiveCount(entry.bot) > 0 && !entry.bot.paused) {
              TurnDots({
                phase: 'chase',
                color: this.palette.fox,
                dotGridSize: 10,
                reduceMotion: this.store.reduceMotion,
              });
            } else if (entry.bot.unread === true) {
              Column().width(6.5).height(6.5).borderRadius(3.25).backgroundColor(this.palette.control);
            }

            if (botSortTimestamp(entry.bot) > 0) {
              Text(formatRelativeClock(botSortTimestamp(entry.bot), this.strings))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 4 }) {
            Text(this.pinnedBotSubtitleText(entry.bot))
              .fontSize(scaledFont(this.isTreeMode() ? 12.5 : 13, this.store.textSizeIndex))
              .fontColor(this.pinnedBotSubtitleColor(entry.bot))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);

            if (showHostSecondLine) {
              Text('·')
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .flexShrink(0);
              Text(entry.hostName)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(1)
                .constraintSize({ maxWidth: 96 })
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(0);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        if (!this.isTreeMode()) {
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
      }
      .width('100%')
      .padding(this.isTreeMode()
        ? { left: 18, right: 18, top: 8, bottom: 8 }
        : { left: 12, right: 12, top: 11, bottom: 11 })
      .borderRadius(this.isTreeMode() ? 0 : 16)
      .backgroundColor(this.isTreeMode() ? Color.Transparent : this.palette.card)
      .border(this.isTreeMode() ? { width: 0 } : { width: 0.5, color: this.palette.lineSubtle })
      .opacity(!this.store.isHostConnected(entry.bot.hostId) ? 0.55 : (entry.bot.paused ? 0.72 : 1))
      .onClick((): void => this.onOpenBot(entry.bot.hostId, entry.bot.id))
      .bindContextMenu(this.PinnedBotContextMenu(entry.bot, fromPinned), ResponseType.LongPress);
    }
    .width('100%')
    .padding(this.isTreeMode() ? { left: 0, right: 0 } : { left: 16, right: 16 });
  }

  @Builder
  private PinnedNodeRow(
    node: HomeNode,
    showHostSecondLine: boolean,
    fromPinned: boolean,
  ) {
    Column({ space: 0 }) {
      Column() {
        Row({ space: this.isTreeMode() ? 10 : 12 }) {
          Stack({ alignContent: Alignment.BottomEnd }) {
            if (node.kind === 'task' && node.task !== undefined) {
              TaskMark({
                statesKey: workflowRingStates(node.task, this.isUnseen(node)),
                ended: node.task.status === 'dropped' || node.task.status === 'cancelled',
                bubbleSize: this.isTreeMode() ? 26 : 36,
                bubbleColor: this.palette.subtle,
                okColor: this.palette.ok,
                foxColor: this.palette.fox,
                waitsColor: this.palette.attDot,
                dangerColor: this.palette.dangerStrong,
                trackColor: this.palette.ringTrack,
                offColor: this.palette.ringTrack,
                reduceMotion: this.store.reduceMotion,
              });
            } else if (node.session !== undefined) {
              AgentBubble({
                agentId: node.session.agentId,
                agentName: node.session.agentName,
                isDark: this.isDark,
                bubbleColor: this.palette.subtle,
                ink: this.palette.ink,
                bubbleSize: this.isTreeMode() ? 26 : 36,
                accountColor: node.needsYou || node.running
                  ? ''
                  : this.store.agentDotColor(node.session.hostId, node.session.agentId),
                dotRingColor: this.isTreeMode() ? this.palette.app : this.palette.card,
              });
            }
            if (this.isUnseen(node)) {
              // Its line says so.
            } else if (node.needsYou) {
              Column()
                .width(8.5)
                .height(8.5)
                .borderRadius(4.25)
                .backgroundColor(this.palette.attDot)
                .border({ width: 1.5, color: this.isTreeMode() ? this.palette.app : this.palette.card })
                .offset({ x: 2, y: 2 });
            } else if (node.running) {
              Row() {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.fox,
                  dotGridSize: 8,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .padding({ left: 2.5, right: 2.5, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .offset({ x: 4, y: 3 });
            }
          }
          .width(this.isTreeMode() ? 26 : 36)
          .height(this.isTreeMode() ? 26 : 36);

          Column({ space: 2 }) {
            Row({ space: 5 }) {
              Text(homeNodeTitle(node))
                .fontSize(scaledFont(this.isTreeMode() ? 14.5 : 15, this.store.textSizeIndex))
                .fontWeight(homeNodeUnseen(node) || node.needsYou ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);

              if (node.session !== undefined) {
                SubagentCountBadge({
                  store: this.store,
                  sessionId: node.session.id,
                  palette: this.palette,
                  strings: this.strings,
                  compact: true,
                });
              }
              if (node.session !== undefined && node.session.worktree !== undefined) {
                YuyuIcon({ icon: 'git-fork', iconSize: 12, tint: this.palette.faint });
              }
              if (node.session !== undefined && this.store.isSessionMuted(node.session.id)) {
                YuyuIcon({ icon: 'bell-off', iconSize: 12, tint: this.palette.faint });
              }
              if (homeNodeUnseen(node)) {
                Column().width(6.5).height(6.5).borderRadius(3.25).backgroundColor(this.palette.control);
              }
              Text(formatRelativeClock(node.updatedAt, this.strings))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Row({ space: 4 }) {
              if (this.pinnedNodeLine(node) !== undefined) {
                WorkflowLineText({
                  line: this.pinnedNodeLine(node)!, textSize: this.isTreeMode() ? 12 : 12.5, palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                }).flexShrink(1);
              } else {
                Text(this.pinnedNodeSubtitleText(node))
                  .fontSize(scaledFont(this.isTreeMode() ? 12 : 12.5, this.store.textSizeIndex))
                  .fontColor(this.pinnedNodeSubtitleColor(node))
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .flexShrink(1);
              }

              if (showHostSecondLine) {
                Text('·')
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint)
                  .flexShrink(0);
                Text(node.hostName)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint)
                  .maxLines(1)
                  .constraintSize({ maxWidth: 96 })
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .flexShrink(0);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .id(`home-tree-node-${node.id}`)
        .padding(this.isTreeMode()
          ? { left: 18, right: 18, top: 8, bottom: 8 }
          : { left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(this.isTreeMode() ? 0 : 16)
        .backgroundColor(node.session !== undefined && this.store.activeSessionId === node.session.id
          ? this.palette.selected
          : (this.isTreeMode() ? Color.Transparent : this.palette.card))
        .border(this.isTreeMode() ? { width: 0 } : { width: 0.5, color: this.palette.lineSubtle })
        .opacity(this.store.isHostConnected(node.hostId) ? 1 : 0.55)
        .onClick((): void => {
          if (node.kind === 'task' && node.task !== undefined) {
            this.onOpenTask(node.hostId, node.task.id);
          } else if (node.session !== undefined) {
            this.onSelectSession(node.session.id);
          }
        })
        .bindContextMenu(this.SessionFullContextMenu(node, fromPinned), ResponseType.LongPress);
      }
      .width('100%')
      .padding(this.isTreeMode() ? { left: 0, right: 0 } : { left: 16, right: 16 });

      if (node.session !== undefined && this.store.swarmSidebarMembersFor(node.session.id).length > 0) {
        SwarmSidebarMemberRows({
          members: this.store.swarmSidebarMembersFor(node.session.id),
          indentLeft: this.isTreeMode() ? 54 : 64,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          reduceMotion: !this.store.isHostConnected(node.hostId) || this.store.reduceMotion,
          activeSessionId: this.store.activeSessionId ?? '',
          onTapMember: (member: SwarmSidebarMember): void => {
            if (node.session !== undefined) {
              this.openSwarmSidebarMember(node.session.id, member);
            }
          },
        });
      }
    }
    .width('100%');
  }

  @Builder
  private ProjectCardRow(
    item: HomeProjectRowModel,
    showHostPill: boolean,
    showHostSecondLine: boolean,
    fromPinned: boolean,
  ) {
    Column() {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.TopEnd }) {
          ProjectTile({
            icon: item.project?.icon,
            isNoProject: item.project === undefined,
            repo: item.project !== undefined && (item.project.isRepository || (item.project.repositories !== undefined && item.project.repositories.length > 0)),
            tileSize: 40,
            groundColor: this.palette.card,
            palette: this.palette,
            reduceMotion: this.store.reduceMotion,
          });

          if (item.line.kind === 'waiting') {
            AskDot({
              palette: this.palette,
              ringColor: this.palette.card,
              dotSize: 10,
              reduceMotion: this.store.reduceMotion,
            })
              .offset({ x: 3, y: -3 });
          } else if (item.line.kind === 'running') {
            RunningCornerBadge({
              palette: this.palette,
              ringColor: this.palette.card,
              reduceMotion: this.store.reduceMotion,
            })
              .offset({ x: 4, y: 26 });
          } else if (item.hasUnread) {
            Column()
              .width(9)
              .height(9)
              .borderRadius(4.5)
              .backgroundColor(this.palette.control)
              .border({ width: 1.5, color: this.palette.card })
              .offset({ x: 2, y: -2 });
          }
        }
        .width(40)
        .height(40);

        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(item.project !== undefined ? item.project.name : projectStrings(this.lang()).noProject)
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(item.hasUnread || item.line.kind === 'waiting' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);


            if (showHostPill) {
              Row({ space: 3 }) {
                HostIcon({
                  platform: this.store.hostById(item.hostId)?.platform ?? 'linux',
                  iconSize: 10.5,
                  tint: this.palette.ink3,
                });
                Text(item.hostName)
                  .fontSize(scaledFont(11, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .constraintSize({ maxWidth: 80 })
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor(this.palette.subtle);
            }

            if (item.updatedAt > 0) {
              Text(formatRelativeClock(item.updatedAt, this.strings))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 4 }) {
            Text(this.projectLineText(item))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.projectLineColor(item))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);

            if (showHostSecondLine) {
              Text('·')
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .flexShrink(0);
              Text(item.hostName)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(1)
                .constraintSize({ maxWidth: 96 })
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(0);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 11, bottom: 11 })
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.lineSubtle })
      .opacity(this.store.isHostConnected(item.hostId) ? 1 : 0.65)
      .onClick((): void => this.onOpenProject(item.hostId, item.project !== undefined ? item.project.path : null))
      .bindContextMenu(this.ProjectContextMenu(item, false, fromPinned), ResponseType.LongPress);
    }
    .width('100%')
    .padding({ left: 16, right: 16 });
  }

  @Builder
  private TreeProjectHeaderRow(
    item: HomeProjectRowModel,
    showHostPill: boolean,
    showHostSecondLine: boolean,
    fromPinned: boolean,
  ) {
    Row({ space: 8 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (item.nodes.length > 0) {
          YuyuIcon({
            icon: this.isTreeItemExpanded(item) ? 'chevron-down' : 'chevron-right',
            iconSize: 11,
            tint: this.palette.faint,
          });
        }
      }
      .width(16)
      .height(24);

      ProjectTile({
        icon: item.project?.icon,
        isNoProject: item.project === undefined,
        repo: item.project !== undefined && (item.project.isRepository || (item.project.repositories !== undefined && item.project.repositories.length > 0)),
        tileSize: 24,
        groundColor: this.palette.app,
        palette: this.palette,
        reduceMotion: this.store.reduceMotion,
      });

      Column({ space: 1 }) {
        Text(item.project !== undefined ? item.project.name : projectStrings(this.lang()).noProject)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (showHostSecondLine) {
          Text(item.hostName)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.palette.faint)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);


      if (showHostPill) {
        Text(item.hostName)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle);
      }

      if (!this.isTreeItemExpanded(item)) {
        if (item.line.kind === 'waiting') {
          Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.attDot);
        } else if (item.line.kind === 'running') {
          TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 9, reduceMotion: this.store.reduceMotion });
        } else if (item.hasUnread) {
          Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.control);
        }
      }

      Text(String(item.nodes.length))
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(this.palette.faint);

      if (this.recorded(item).length > 0) {
        WorkflowRecordPill({
          count: this.recorded(item).length, palette: this.palette, language: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.recordOf = { hostId: item.hostId, path: item.project !== undefined ? item.project.path : null };
            this.recordShown = true;
          },
        }).margin({ top: -4, bottom: -4 });
      }
    }
    .width('100%')
    .padding({ left: 16, right: 18, top: 10, bottom: 8 })
    .alignItems(VerticalAlign.Center)
    .opacity(this.store.isHostConnected(item.hostId) ? 1 : 0.6)
    .onClick((): void => {
      if (item.nodes.length > 0) {
        this.toggleTreeProjectFold(item);
      } else {
        this.onOpenProject(item.hostId, item.project !== undefined ? item.project.path : null);
      }
    })
    .bindContextMenu(this.ProjectContextMenu(item, true, fromPinned), ResponseType.LongPress);
  }

  @Builder
  private MovedNotice(item: HomeProjectRowModel) {
    WorkflowMovedNotice({
      lines: this.movedLines(item), palette: this.palette, language: this.lang(),
      textSizeIndex: this.store.textSizeIndex, onRead: (): void => { this.recordSince = 0; },
    }).margin({ left: 16, right: 16, bottom: 8 });
  }

  @Builder
  private RecordSheet() {
    WorkflowRecordList({
      runs: this.recordAt(this.recordOf.hostId, this.recordOf.path),
      faint: !this.store.isHostConnected(this.recordOf.hostId), palette: this.palette, language: this.lang(),
      isDark: this.isDark, textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
      onClose: (): void => { this.recordShown = false; },
      onOpen: (taskId: string): void => {
        this.recordShown = false;
        this.onOpenTask(this.recordOf.hostId, taskId);
      },
    });
  }

  private openSwarmSidebarMember(coordinatorSessionId: string, member: SwarmSidebarMember): void {
    if (member.sessionId !== null && member.sessionId.indexOf('/') > 0) {
      this.onSelectSession(member.sessionId);
      return;
    }
    this.store.setSwarmFocus(coordinatorSessionId, member.name);
    this.onSelectSession(coordinatorSessionId);
  }

  @Builder
  private TreeSessionItemRow(node: HomeNode, hostOnline: boolean) {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        // Leading agent or task mark
        Stack({ alignContent: Alignment.BottomEnd }) {
          if (node.kind === 'task' && node.task !== undefined) {
            TaskMark({
              statesKey: workflowRingStates(node.task, this.isUnseen(node)),
              ended: node.task.status === 'dropped' || node.task.status === 'cancelled',
              bubbleSize: 26,
              bubbleColor: this.palette.subtle,
              okColor: this.palette.ok,
              foxColor: this.palette.fox,
              waitsColor: this.palette.attDot,
              dangerColor: this.palette.dangerStrong,
              trackColor: this.palette.ringTrack,
              offColor: this.palette.ringTrack,
              reduceMotion: this.store.reduceMotion,
            });
          } else if (node.session !== undefined) {
            AgentBubble({
              agentId: node.session.agentId,
              agentName: node.session.agentName,
              isDark: this.isDark,
              bubbleColor: this.palette.subtle,
              ink: this.palette.ink,
              bubbleSize: 26,
              accountColor: node.needsYou || node.running
                ? ''
                : this.store.agentDotColor(node.session.hostId, node.session.agentId),
              dotRingColor: this.palette.app,
            });
          }
          if (this.isUnseen(node)) {
            // Its line says so.
          } else if (node.needsYou) {
            Column()
              .width(8)
              .height(8)
              .borderRadius(4)
              .backgroundColor(this.palette.attDot)
              .border({ width: 1.5, color: this.palette.app })
              .offset({ x: 2, y: 2 });
          } else if (node.running) {
            Row() {
              TurnDots({
                phase: 'chase',
                color: this.palette.fox,
                dotGridSize: 8,
                reduceMotion: this.store.reduceMotion,
              });
            }
            .padding({ left: 2.5, right: 2.5, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .offset({ x: 4, y: 3 });
          }
        }
        .width(26)
        .height(26);

        Column({ space: 2 }) {
          Row({ space: 5 }) {
            Text(homeNodeTitle(node))
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(homeNodeUnseen(node) ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (node.session !== undefined) {
              SubagentCountBadge({
                store: this.store,
                sessionId: node.session.id,
                palette: this.palette,
                strings: this.strings,
                compact: true,
              });
            }
            if (node.session !== undefined && node.session.worktree !== undefined) {
              YuyuIcon({ icon: 'git-fork', iconSize: 12, tint: this.palette.faint });
            }
            if (node.session !== undefined && this.store.isSessionMuted(node.session.id)) {
              YuyuIcon({ icon: 'bell-off', iconSize: 12, tint: this.palette.faint });
            }
            if (effectiveSessionPinScope(node.pinnedAt, node.pinScope) === 'project') {
              YuyuIcon({ icon: 'pin', iconSize: 11.5, tint: this.palette.faint });
            }
            if (homeNodeUnseen(node)) {
              Column().width(6.5).height(6.5).borderRadius(3.25).backgroundColor(this.palette.control);
            }
            Text(formatRelativeClock(node.updatedAt, this.strings))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.nodeLine(node) !== undefined) {
            WorkflowLineText({
              line: this.nodeLine(node)!, textSize: 12, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            });
          } else if (node.session?.needsYouReason !== undefined && node.session.needsYouReason.length > 0) {
            Text(sessionReasonText(node.session.needsYouReason, this.lang()))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.att)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          } else if (node.session?.branch !== undefined && node.session.branch.length > 0) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'branch', iconSize: 11.5, tint: this.palette.ink3 });
              Text(node.session.branch)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .id(`home-tree-node-${node.id}`)
      .padding({ left: 40, right: 18, top: 7, bottom: 7 })
      .opacity(hostOnline ? 1 : 0.5)
      .backgroundColor(node.session !== undefined && this.store.activeSessionId === node.session.id
        ? this.palette.selected : Color.Transparent)
      .onClick((): void => {
        if (node.kind === 'task' && node.task !== undefined) {
          this.onOpenTask(node.hostId, node.task.id);
        } else if (node.session !== undefined) {
          this.onSelectSession(node.session.id);
        }
      })
      .bindContextMenu(this.SessionFullContextMenu(node, false), ResponseType.LongPress);

      if (node.session !== undefined && this.store.swarmSidebarMembersFor(node.session.id).length > 0) {
        SwarmSidebarMemberRows({
          members: this.store.swarmSidebarMembersFor(node.session.id),
          indentLeft: 66,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          reduceMotion: !hostOnline || this.store.reduceMotion,
          activeSessionId: this.store.activeSessionId ?? '',
          onTapMember: (member: SwarmSidebarMember): void => {
            if (node.session !== undefined) {
              this.openSwarmSidebarMember(node.session.id, member);
            }
          },
        });
      }
    }
    .width('100%');
  }

  @Builder
  private TreeProjectFooter(item: HomeProjectRowModel) {
    Row({ space: 12 }) {
      Text(`+ ${projectStrings(this.lang()).newSession}`)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.store.isHostConnected(item.hostId) ? this.palette.control : this.palette.faint)
        .onClick((): void => {
          if (this.store.isHostConnected(item.hostId)) {
            this.onNewSessionInProject(item.hostId, item.project !== undefined ? item.project.path : null);
          }
        });

      Blank();

      Text(`${homeNewSessionStrings(this.lang()).openProject} (${item.nodes.length}) ›`)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .onClick((): void => this.onOpenProject(item.hostId, item.project !== undefined ? item.project.path : null));
    }
    .width('100%')
    .padding({ left: 40, right: 18, top: 4, bottom: 10 });
  }

  @Builder
  private EmptyHiddenNote(hiddenCount: number) {
    Row({ space: 8 }) {
      Text(homeNewSessionStrings(this.lang()).allEmptyHidden.replace('{n}', String(hiddenCount)))
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
      Text(homeNewSessionStrings(this.lang()).showAllProjects)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .onClick((): void => this.store.setHomeShowEmptyProjects(true));
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 8, bottom: 8 });
  }

  @Builder
  private MarkReadSwipe(item: HomeProjectRowModel) {
    Row() {
      Button(projectStrings(this.lang()).markAsRead, { type: ButtonType.Normal })
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.onFill)
        .backgroundColor(this.palette.control)
        .borderRadius(14)
        .height('100%')
        .padding({ left: 16, right: 16 })
        .onClick((): void => { void this.markProjectRead(item); });
    }
    .padding({ left: 8 })
    .height('100%');
  }

  @Builder
  private TreeSessionSwipeStart(node: HomeNode, fromPinned: boolean) {
    Row({ space: 6 }) {
      if (canPinHomeNode(node)) {
        Button(pinStrings(this.lang()).pinAction, {
          type: ButtonType.Normal,
        })
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.info)
          .borderRadius(10)
          .height('100%')
          .padding({ left: 12, right: 12 })
          .onClick((): void => this.openNodePinPlaces(node, fromPinned));
      }

      Button(homeNodeUnseen(node)
        ? projectStrings(this.lang()).markAsRead
        : this.strings.homeSessionMarkUnread, {
        type: ButtonType.Normal,
      })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.onFill)
        .backgroundColor(this.palette.control)
        .borderRadius(10)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => { void this.toggleUnreadNode(node); });
    }
    .padding({ right: 8, top: 2, bottom: 2 })
    .height('100%');
  }

  @Builder
  private TreeSessionSwipeEnd(node: HomeNode) {
    Row({ space: 6 }) {
      Button(this.strings.homeSessionArchive, { type: ButtonType.Normal })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.info)
        .borderRadius(10)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => { void this.requestArchiveNode(node); });

      Button(projectStrings(this.lang()).deleteAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.dangerStrong)
        .borderRadius(10)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => this.dissolveNode(node));
    }
    .padding({ left: 8, top: 2, bottom: 2 })
    .height('100%');
  }

  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  onOpenVerifyCert: (origin: string) => void = () => {};
  onOpenUpdates: () => void = () => {};

  @Builder
  private EmptyWorkspace() {
    if (TEAM_INSTANCES && this.instanceState.policy.isPrivateInstance) {
      Column() {
        CompanyServerHome({
          store: this.store,
          palette: this.palette,
          strings: this.strings,
          onOpenVerifyCert: (origin: string): void => this.onOpenVerifyCert(origin),
          onOpenUpdates: (): void => this.onOpenUpdates(),
        });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
    } else {
      Column({ space: 12 }) {
        if (this.store.nothingPaired) {
          Text(projectStrings(this.lang()).noComputersTitle)
            .fontSize(scaledFont(YuyuType.body.size, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(projectStrings(this.lang()).noComputersBody)
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .width('86%');
        }
        YuyuButton({
          text: this.strings.addComputer,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.onAddComputer(),
        });
      }
      .width('100%')
      .padding({ left: 24, right: 24, top: 44, bottom: 44 })
      .alignItems(HorizontalAlign.Center);
    }
  }

  @Builder
  private ArchiveProjectModal(target: ArchiveProjectTarget) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.archivingProject) this.archiveProjectTarget = null;
        } });

      Column({ space: 12 }) {
        Text(homeNewSessionStrings(this.lang()).archiveProjectTitle.replace('{name}', target.projectName))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');

        Text(homeNewSessionStrings(this.lang()).archiveProjectBody.replace(
          '{host}',
          this.store.hostById(target.hostId)?.name ?? target.hostId,
        ))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        Row({ space: 10 }) {
          Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .enabled(!this.archivingProject)
            .onClick((): void => { this.archiveProjectTarget = null; });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.archivingProject) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.onFill,
                  dotGridSize: 11,
                  reduceMotion: this.store.reduceMotion,
                });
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
          .onClick((): void => { void this.confirmArchiveProject(); });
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
  private RemoveProjectModal(target: RemoveProjectTarget) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.removingProject) this.removeTarget = null;
        } });

      Column({ space: 12 }) {
        Text(projectStrings(this.lang()).removeProjectTitle.replace('{name}', target.projectName))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');

        if (!target.offline) {
          Text(projectRemovalSummary(this.lang(), target.sessionCount, target.archivedCount))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .width('100%');
        }

        Text(projectStrings(this.lang()).removeProjectFolderStays.replace('{host}', this.store.hostById(target.hostId)?.name ?? target.hostId))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        if (target.runningCount > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
            Text(formatCount(
              target.runningCount,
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
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .enabled(!this.removingProject)
            .onClick((): void => { this.removeTarget = null; });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.removingProject) {
                TurnDots({
                  phase: 'chase',
                  color: '#FFFFFF',
                  dotGridSize: 11,
                  reduceMotion: this.store.reduceMotion,
                });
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
          .onClick((): void => { void this.confirmRemoveProject(target); });
        }
        .width('100%')
        .margin({ top: 4 });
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
  private SidebarSectionRow(index: number, icon: string, label: string) {
    Row({ space: 10 }) {
      YuyuIcon({
        icon,
        iconSize: 17,
        tint: this.sidebarSectionIndex === index ? this.palette.ink : this.palette.iconInk,
      });
      Text(label)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(this.sidebarSectionIndex === index ? 600 : FontWeight.Normal)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .responseRegion(minTouchRegion(44))
    .borderRadius(10)
    .backgroundColor(this.sidebarSectionIndex === index ? this.palette.selected : Color.Transparent)
    .onClick((): void => this.onSelectSidebarSection(index));
  }

  private cardProjectRow(id: string, path: string | null): HomeProjectRowModel | undefined {
    const home = new HomeSource().read(this.store, id, this.lang());
    return cardProject(this.store, home, id, path, this.allHomeNodes());
  }

  private cardAction(target: HomeTarget, action: HomeAction): void {
    const id = target.hostId;
    if (action === 'onlyHost') this.store.pickComputer(id);
    else if (action === 'computerSettings') this.onOpenHost(id);
    else if (action === 'archived') this.onOpenArchived(id, target.noProject ? '' : target.path ?? undefined);
    else if (action === 'bots') this.onOpenBots();
    else if (action === 'newBot') this.onCreateBot(id);
    else if (target.botId && !target.sessionId && !target.taskId) {
      const bot = this.store.botById(id, target.botId);
      if (!bot) return;
      if (action === 'openBot') this.onOpenBot(id, bot.id);
      else if (action === 'botTasks') this.onOpenBotAction(id, bot.id, 'tasks');
      else if (action === 'botSettings') this.onOpenBotAction(id, bot.id, 'settings');
      else if (action === 'personal' || action === 'unsetPersonal') {
        if (this.store.isPersonalBot(bot) === (action === 'unsetPersonal')) {
          void this.store.setPersonalBot(id, action === 'personal' ? bot.id : null).catch(() => {});
        }
      } else if ((action === 'resume' || action === 'pause') && bot.paused === (action === 'resume')) {
        void this.store.toggleBotPausedAction(id, bot.id, action === 'pause', this.lang());
      }
    } else if (target.sessionId || target.taskId) {
      let node = this.allHomeNodes().find(n => n.hostId === id &&
        (target.taskId ? n.task?.id === target.taskId : n.session?.id === target.sessionId));
      if (!node && target.sessionId && !target.taskId) {
        const work = this.store.findSession(target.sessionId);
        if (work && work.hostId === id && work.origin === 'bot_work' && !work.archivedAt) node = workNode(work);
      }
      if (!node) return;
      if (action === 'read' || action === 'unread') {
        if (homeNodeUnseen(node) === (action === 'read')) void this.toggleUnreadNode(node);
      } else if (action === 'pin' || action === 'unpin') {
        this.openNodePinPlaces(node, node.pinnedAt !== undefined);
      } else if (action === 'archive' || action === 'archiveAll') {
        void this.requestArchiveNode(node);
      } else if (action === 'delete') {
        this.dissolveNode(node);
      } else if (node.session) {
        const session = node.session;
        if (action === 'rename') this.renameTarget = session;
        else if (action === 'archiveOnly') void archiveSessionWithPinUndo(this.store, session.id, this.lang(), false);
        else if (action === 'stop' && hasOpenTurn(session)) {
          void this.store.sessionActionResult(session.id, 'cancel').then((result: ActionResult) => {
            if (!result.ok) {
              this.store.showToast(formatAppActionFailure('overview_stop_job', result.error, this.lang()), '', undefined, 'alert');
            }
          });
        } else if (action === 'mute' || action === 'unmute') {
          void this.store.toggleSessionMutedAction(session.id, action === 'mute', this.lang());
        } else if (action === 'fork') {
          void this.store.forkSession(session.id).then((next: string | null) => {
            if (next) this.onSelectSession(next);
          });
        } else if (action === 'subSession') this.openNewSubSessionFor(session.id);
        else if (action === 'copyResume') copyResumeCommandToClipboard(session, this.store, this.lang());
        else if (action === 'pullRequest') {
          const pr = primaryPullRequestOf(session);
          if (pr) openPullRequestLink(this.uiContext(), pr.url);
        }
      }
    } else {
      const item = this.cardProjectRow(id, target.path);
      if (!item) return;
      const project = item.project;
      if (action === 'allRead') void this.markProjectRead(item);
      else if (action === 'pinProject' || action === 'unpinProject') {
        if (project && (project.pinnedAt !== undefined) === (action === 'unpinProject')) {
          this.handleProjectMenuPin(item, false);
        }
      } else if (project) {
        if (action === 'editProject') {
          this.editTarget = {
            hostId: id,
            project,
            canSubmit: this.projectEditSubmitGuard(id, project),
          };
        } else if (action === 'worktree') this.openWorktreeSettingsFor(id, project.path, project.name);
        else if (action === 'import') {
          this.importTarget = { hostId: id, projectPath: project.path, projectName: project.name };
        } else if (action === 'archiveProject') {
          this.archiveProjectTarget = { hostId: id, projectPath: project.path, projectName: project.name };
        } else if (action === 'removeProject') void this.beginRemoveProject(item);
        else if (action === 'files' || action === 'changes' || action === 'artifacts') {
          this.onOpenProjectPanel(id, project.path, action);
        }
      }
    }
  }

  @Builder
  private UpdateTeams() {
    TeamUpdateNote({
      language: this.lang(), palette: this.palette, textSizeIndex: this.store.textSizeIndex,
      onOpenUpdates: (): void => this.onOpenUpdates(),
    });
  }

  @Builder
  private Shares() {
    Column() {
      if (this.teamState?.updateRequired) {
        this.UpdateTeams();
      }
      if (this.store.hostsUnread || this.store.unreadableHostIds.length > 0) {
        DamagedPairingsCard({ store: this.store, palette: this.palette, strings: this.strings });
      }
      if (this.waitingShares().length > 0) {
        BotShareQueueCard({
          store: this.store, shares: this.waitingShares(), palette: this.palette, lang: this.lang(),
        });
      }
    }.width('100%');
  }

  @Builder
  private ClassicList() {
      List({ space: this.isTreeMode() ? 0 : 8, scroller: this.scroller }) {
        if (this.sidebarSectionIndex >= 0) {
          ListItem() {
            Column({ space: 2 }) {
              this.SidebarSectionRow(0, 'sessions', this.strings.tabSessions);
              this.SidebarSectionRow(1, 'artifacts', this.strings.tabArtifacts);
              this.SidebarSectionRow(2, 'routines', this.strings.tabRoutines);
              this.SidebarSectionRow(3, 'usage', this.strings.tabUsage);
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: this.topSpace + 6, bottom: 4 });
          }
        } else if (!this.hideGreeting) {
          // Greeting and live status summary
          ListItem() {
            Column({ space: 5 }) {
              Text(this.greetingHeadline())
                .fontSize(scaledFont(26, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (this.greetingStatusLine().length > 0) {
                Text(this.greetingStatusLine())
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 18, right: 18, top: this.topSpace + 8, bottom: this.isTreeMode() ? 10 : 4 });
          }
        } else {
          ListItem() {
            Column()
              .width('100%')
              .height(this.topSpace + 4);
          }
        }

        if (this.store.hostsUnread || this.store.unreadableHostIds.length > 0) {
          ListItem() {
            DamagedPairingsCard({ store: this.store, palette: this.palette, strings: this.strings });
          }
          .padding({ left: 16, right: 16, bottom: this.isTreeMode() ? 8 : 0 });
        }

        // Single-host offline banner
        if (this.showOfflineBanner() && this.scopedHost() !== undefined) {
          ListItem() {
            Column() {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'wifi-off', iconSize: 16, tint: this.palette.warning });
                Text(projectStrings(this.lang()).offlineSyncedBanner)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
                Button(projectStrings(this.lang()).retry, { type: ButtonType.Normal })
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.card)
                  .borderRadius(10)
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .responseRegion(minTouchRegion(36))
                  .onClick((): void => {
                    const host = this.scopedHost();
                    if (host !== undefined) void this.store.reconnect(host.id);
                  });
              }
              .width('100%')
              .padding({ left: 14, right: 12, top: 10, bottom: 10 })
              .borderRadius(14)
              .backgroundColor(this.palette.subtle)
              .alignItems(VerticalAlign.Center);
            }
            .width('100%')
            .padding({ left: 16, right: 16, bottom: this.isTreeMode() ? 8 : 0 });
          }
        }

        if (this.teamState?.updateRequired) {
          ListItem() {
            this.UpdateTeams();
          }.padding({ left: 16, right: 16 });
        }
        if (this.waitingShares().length > 0) {
          ListItem() {
            BotShareQueueCard({
              store: this.store,
              shares: this.waitingShares(),
              palette: this.palette,
              lang: this.lang(),
            });
          }
          .padding({ left: 16, right: 16, top: 4, bottom: this.isTreeMode() ? 8 : 0 });
        }

        if (this.store.hosts.length === 0) {
          ListItem() {
            this.EmptyWorkspace();
          }
        } else {
          // Top Pinned section (hidden when empty): Bots -> Projects -> Sessions & Tasks
          if (this.currentSnapshot().pinned.totalCount > 0) {
            ListItemGroup({
              header: this.PinnedSectionHeader(),
              space: this.isTreeMode() ? 0 : 8,
            }) {
              if (!this.pinnedCollapsed) {
                ForEach(this.currentSnapshot().pinned.bots, (entry: HomePinnedBotItem) => {
                  ListItem() {
                    this.PinnedBotRow(entry, this.isSeveral(), true);
                  }
                  .swipeAction({
                    start: { builder: (): void => this.PinnedBotSwipeStart(entry.bot, true) },
                  });
                }, (entry: HomePinnedBotItem): string => this.pinnedBotKey(entry, this.isSeveral()));

                if (this.isTreeMode()) {
                  ForEach(this.currentSnapshot().pinned.projects, (entry: HomePinnedProjectItem) => {
                    ListItem() {
                      this.TreeProjectHeaderRow(entry.row, false, this.isSeveral(), true);
                    }
                    if (this.movedLines(entry.row).length > 0) {
                      ListItem() {
                        this.MovedNotice(entry.row);
                      }
                    }
                    if (this.isTreeItemExpanded(entry.row)) {
                      ForEach(this.treeVisibleSessionsForProject(entry.row), (node: HomeNode) => {
                        ListItem() {
                          this.TreeSessionItemRow(node, this.store.isHostConnected(entry.row.hostId));
                        }
                        .swipeAction({
                          start: { builder: (): void => this.TreeSessionSwipeStart(node, false) },
                          end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                        });
                      }, (node: HomeNode): string =>
                        this.treeSessionRowKey(node, this.store.isHostConnected(entry.row.hostId)));
                      ListItem() {
                        this.TreeProjectFooter(entry.row);
                      }
                    }
                  }, (entry: HomePinnedProjectItem): string =>
                    `pp:${entry.scope}:${this.treeProjectBlockKey(entry.row, false, this.isSeveral())}`);
                } else {
                  ForEach(this.currentSnapshot().pinned.projects, (entry: HomePinnedProjectItem) => {
                    ListItem() {
                      this.ProjectCardRow(entry.row, false, this.isSeveral(), true);
                    }
                    .swipeAction({
                      end: entry.row.hasUnread ? { builder: (): void => this.MarkReadSwipe(entry.row) } : undefined,
                    });
                  }, (entry: HomePinnedProjectItem): string =>
                    `pp:${entry.scope}:${this.projectRowKey(entry.row, false, this.isSeveral())}`);
                }

                ForEach(this.currentSnapshot().pinned.nodes, (entry: HomePinnedNodeItem) => {
                  ListItem() {
                    this.PinnedNodeRow(entry.node, this.isSeveral(), true);
                  }
                  .swipeAction({
                    start: { builder: (): void => this.TreeSessionSwipeStart(entry.node, true) },
                    end: { builder: (): void => this.TreeSessionSwipeEnd(entry.node) },
                  });
                }, (entry: HomePinnedNodeItem): string =>
                  this.pinnedNodeKey(entry.node, entry.scope, this.isSeveral()));
              }
            }
          }

          // Collapsible HomeBotsStrip with direct in-place hold-and-drag reorder (excludes pinned Bots)
          if (this.shouldShowBotsSection()) {
            ListItem() {
              HomeBotsStrip({
                store: this.store,
                collapsed: this.botsCollapsed,
                several: this.isSeveral(),
                useFilteredBots: true,
                filteredBots: this.currentSnapshot().stripBots,
                palette: this.palette,
                lang: this.lang(),
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onOpenBot: (hostId: string, botId: string): void => this.onOpenBot(hostId, botId),
                onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): void =>
                  this.onOpenBotAction(hostId, botId, action),
                onCreateBot: (hostId: string): void => this.onCreateBot(hostId),
                onPinBot: (bot: BotView): void => this.handleBotMenuPin(bot, false),
                onToggleCollapse: (): void => this.toggleBotsCollapsed(),
              })
                .margin({ top: 4, bottom: this.isTreeMode() ? 8 : 2 });
            }
          }

          // Projects header + `...` display config menu (no Edit order)
          ListItem() {
            this.ProjectsSectionHeader();
          }

          // Grouped by computer (default when multiple hosts in All scope)
          if (this.isGrouped()) {
            ForEach(this.currentSnapshot().groups, (group: HomeHostProjectGroup, index: number) => {
              ListItemGroup({
                header: this.HostGroupHeader(group, index === 0),
                space: this.isTreeMode() ? 0 : 8,
              }) {
                if (this.isHostGroupOpen(group.host.id)) {
                  if (group.allInPinned) {
                    ListItem() {
                      this.AllInPinnedNote();
                    }
                  } else {
                    // Computer-pinned Bots
                    ForEach(group.pinnedBots, (entry: HomePinnedBotItem) => {
                      ListItem() {
                        this.PinnedBotRow(entry, false, false);
                      }
                      .swipeAction({
                        start: { builder: (): void => this.PinnedBotSwipeStart(entry.bot, false) },
                      });
                    }, (entry: HomePinnedBotItem): string => this.pinnedBotKey(entry, false));

                    // Computer-pinned Projects
                    if (this.isTreeMode()) {
                      ForEach(group.pinnedProjects, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.TreeProjectHeaderRow(item, false, false, false);
                        }
                        if (this.movedLines(item).length > 0) {
                          ListItem() {
                            this.MovedNotice(item);
                          }
                        }
                        if (this.isTreeItemExpanded(item)) {
                          ForEach(this.treeVisibleSessionsForProject(item), (node: HomeNode) => {
                            ListItem() {
                              this.TreeSessionItemRow(node, this.store.isHostConnected(item.hostId));
                            }
                            .swipeAction({
                              start: { builder: (): void => this.TreeSessionSwipeStart(node, false) },
                              end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                            });
                          }, (node: HomeNode): string =>
                            this.treeSessionRowKey(node, this.store.isHostConnected(item.hostId)));
                          ListItem() {
                            this.TreeProjectFooter(item);
                          }
                        }
                      }, (item: HomeProjectRowModel): string => this.treeProjectBlockKey(item, false, false));
                    } else if (this.isCustomSort() && this.store.isHostConnected(group.host.id)) {
                      ForEach(group.pinnedProjects, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.ProjectCardRow(item, false, false, false);
                        }
                        .swipeAction({
                          end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                        });
                      }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false, false))
                        .onMove((from: number, to: number): void => {
                          this.handleProjectMove(group.pinnedProjects, from, to, true);
                        });
                    } else {
                      ForEach(group.pinnedProjects, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.ProjectCardRow(item, false, false, false);
                        }
                        .swipeAction({
                          end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                        });
                      }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false, false));
                    }

                    // Computer-pinned Sessions & Tasks
                    ForEach(group.pinnedNodes, (node: HomeNode) => {
                      ListItem() {
                        this.PinnedNodeRow(node, false, false);
                      }
                      .swipeAction({
                        start: { builder: (): void => this.TreeSessionSwipeStart(node, false) },
                        end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                      });
                    }, (node: HomeNode): string => this.pinnedNodeKey(node, 'global', false));

                    // Unpinned Projects (or empty state)
                    if (group.unpinnedItems.length === 0 && group.hiddenEmptyCount > 0) {
                      ListItem() {
                        this.EmptyHiddenNote(group.hiddenEmptyCount);
                      }
                    } else if (
                      group.unpinnedItems.length === 0 &&
                      group.pinnedBots.length === 0 &&
                      group.pinnedProjects.length === 0 &&
                      group.pinnedNodes.length === 0
                    ) {
                      ListItem() {
                        Text(this.store.isHostConnected(group.host.id)
                          ? projectStrings(this.lang()).noProjectsOnHost.replace('{host}', group.host.name)
                          : projectStrings(this.lang()).offlineProjectsWait.replace('{host}', group.host.name))
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .width('100%')
                          .padding({ left: 18, right: 18, top: 8, bottom: 10 });
                      }
                    } else if (this.isTreeMode()) {
                      ForEach(group.unpinnedItems, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.TreeProjectHeaderRow(item, false, false, false);
                        }
                        if (this.movedLines(item).length > 0) {
                          ListItem() {
                            this.MovedNotice(item);
                          }
                        }
                        if (this.isTreeItemExpanded(item)) {
                          ForEach(this.treeVisibleSessionsForProject(item), (node: HomeNode) => {
                            ListItem() {
                              this.TreeSessionItemRow(node, this.store.isHostConnected(item.hostId));
                            }
                            .swipeAction({
                              start: { builder: (): void => this.TreeSessionSwipeStart(node, false) },
                              end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                            });
                          }, (node: HomeNode): string =>
                            this.treeSessionRowKey(node, this.store.isHostConnected(item.hostId)));
                          ListItem() {
                            this.TreeProjectFooter(item);
                          }
                        }
                      }, (item: HomeProjectRowModel): string => this.treeProjectBlockKey(item, false, false));
                    } else if (this.isCustomSort() && this.store.isHostConnected(group.host.id)) {
                      // Direct hold-and-drag reorder among unpinned projects within this computer group
                      ForEach(group.unpinnedItems, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.ProjectCardRow(item, false, false, false);
                        }
                        .swipeAction({
                          end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                        });
                      }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false, false))
                        .onMove((from: number, to: number): void => {
                          this.handleProjectMove(group.unpinnedItems, from, to, true);
                        });
                    } else {
                      ForEach(group.unpinnedItems, (item: HomeProjectRowModel) => {
                        ListItem() {
                          this.ProjectCardRow(item, false, false, false);
                        }
                        .swipeAction({
                          end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                        });
                      }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false, false));
                    }
                  }
                }
              }
            }, (group: HomeHostProjectGroup, index: number): string => this.hostGroupBrowseKey(group, index));
          } else {
            // Flat multi-host or single-computer view (all pinned items live in top Pinned)
            if (this.currentSnapshot().flatItems.length === 0 && this.currentSnapshot().hiddenEmptyCount > 0) {
              ListItem() {
                this.EmptyHiddenNote(this.currentSnapshot().hiddenEmptyCount);
              }
            } else if (
              this.currentSnapshot().flatItems.length === 0 &&
              this.currentSnapshot().pinned.totalCount > 0
            ) {
              ListItem() {
                this.AllInPinnedNote();
              }
            } else if (this.currentSnapshot().flatItems.length === 0) {
              ListItem() {
                Column({ space: 8 }) {
                  YuyuIcon({ icon: 'folder', iconSize: 24, tint: this.palette.faint });
                  Text(this.scopedHost() !== undefined
                    ? (this.store.isHostConnected(this.scopedHost()!.id)
                      ? projectStrings(this.lang()).noProjectsOnHost.replace('{host}', this.scopedHost()!.name)
                      : projectStrings(this.lang()).offlineProjectsWait.replace('{host}', this.scopedHost()!.name))
                    : projectStrings(this.lang()).noSessionsYet)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center);
                }
                .width('100%')
                .padding({ left: 20, right: 20, top: 32, bottom: 32 })
                .alignItems(HorizontalAlign.Center);
              }
            } else if (this.isTreeMode()) {
              ForEach(this.currentSnapshot().flatItems, (item: HomeProjectRowModel) => {
                ListItem() {
                  this.TreeProjectHeaderRow(item, this.isSeveral(), false, false);
                }
                if (this.movedLines(item).length > 0) {
                  ListItem() {
                    this.MovedNotice(item);
                  }
                }
                if (this.isTreeItemExpanded(item)) {
                  ForEach(this.treeVisibleSessionsForProject(item), (node: HomeNode) => {
                    ListItem() {
                      this.TreeSessionItemRow(node, this.store.isHostConnected(item.hostId));
                    }
                    .swipeAction({
                      start: { builder: (): void => this.TreeSessionSwipeStart(node, false) },
                      end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                    });
                  }, (node: HomeNode): string =>
                    this.treeSessionRowKey(node, this.store.isHostConnected(item.hostId)));
                  ListItem() {
                    this.TreeProjectFooter(item);
                  }
                }
              }, (item: HomeProjectRowModel): string => this.treeProjectBlockKey(item, this.isSeveral(), false));
            } else if (this.isCustomSort()) {
              // Direct hold-and-drag reorder in flat (phone-only) or single-host (host-synced) mode
              ForEach(this.currentSnapshot().flatItems, (item: HomeProjectRowModel) => {
                ListItem() {
                  this.ProjectCardRow(item, this.isSeveral(), false, false);
                }
                .swipeAction({
                  end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                });
              }, (item: HomeProjectRowModel): string => this.projectRowKey(item, this.isSeveral(), false))
                .onMove((from: number, to: number): void => {
                  this.handleProjectMove(this.currentSnapshot().flatItems, from, to, !this.isSeveral());
                });
            } else {
              ForEach(this.currentSnapshot().flatItems, (item: HomeProjectRowModel) => {
                ListItem() {
                  this.ProjectCardRow(item, this.isSeveral(), false, false);
                }
                .swipeAction({
                  end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                });
              }, (item: HomeProjectRowModel): string => this.projectRowKey(item, this.isSeveral(), false));
            }
          }
        }

        // Bottom safe padding for RequestBar and floating dock
        ListItem() {
          Column().width('100%').height(this.bottomSpace + this.store.requestBarHeight);
        }
      }
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .onDidScroll((_scrollOffset: number, scrollState: ScrollState): void => {
        const y = this.scroller.currentOffset().yOffset;
        const isScrolled = y > 6;
        if (isScrolled !== this.scrolled) {
          this.scrolled = isScrolled;
          this.onScrollStateChange(isScrolled);
        }
        if (scrollState !== ScrollState.Idle) {
          this.onDockScroll(y > 6 ? 1 : -1, y <= 2);
        }
      });

  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (IOS_PARITY_UI === true) {
        YuyuHomeRoute({
          store: this.store, palette: this.palette, language: this.lang(), isDark: this.isDark,
          topInset: this.topSpace, bottomInset: this.bottomSpace + this.store.requestBarHeight,
          nowMs: this.openedAt + 30000 * this.tick,
          topBar: this.shellTopBar, companyHome: (): void => { this.EmptyWorkspace(); },
          pendingShares: (): void => { this.Shares(); },
          onOpenSession: this.onSelectSession, onOpenTask: this.onOpenTask, onOpenProject: this.onOpenProject,
          onNewSession: this.onNewSessionInProject, onOpenChat: this.onOpenChat, onOpenBotChats: this.onOpenBotChats,
          onNewChat: (host: string, bot: string) => this.onOpenBotAction(host, bot, 'new_chat'),
          onOpenSwarm: (id: string, member: SwarmSidebarMember) => this.openSwarmSidebarMember(id, member),
          onAddComputer: this.onAddComputer, onRepairPairing: this.onRepairPairing, onOpenUpdates: this.onOpenHostUpdates,
          toggleVersion: this.toggleVersion,
          onOpenBot: this.onOpenBot, onPinBot: (bot: BotView) => this.handleBotMenuPin(bot, false),
          onDisplayOptions: (disclosure: string) => {
            this.disclosure = disclosure;
            this.displayOpen = true;
          },
          onDockScroll: (delta: number, top: boolean) => {
            this.scrolled = !top;
            this.onScrollStateChange(!top);
            this.onDockScroll(delta, top);
          },
          onReorder: (change: HomeProjectReorderAction) => this.applyReorder(change),
          onAction: (target: HomeTarget, action: HomeAction) => this.cardAction(target, action),
        });
        if (this.displayOpen) {
          Row().height(1).width(1).position({ x: '90%', y: this.topSpace })
            .bindMenu(this.displayOpen, this.ProjectsDisplayMenu, {
              onDisappear: () => { this.displayOpen = false; },
            });
        }
      } else {
        this.ClassicList();
      }

      // Edit Project sheet
      if (this.editTarget !== null) {
        EditProjectSheet({
          store: this.store,
          hostId: this.editTarget.hostId,
          project: this.editTarget.project,
          canSubmit: this.editTarget.canSubmit,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          onDismiss: (): void => { this.editTarget = null; },
          onRequestRemove: (): void => {
            const target = this.editTarget;
            if (target === null) return;
            const match = IOS_PARITY_UI ? this.cardProjectRow(target.hostId, target.project.path) :
              this.currentSnapshot().allDisplayedItems.find((r: HomeProjectRowModel): boolean =>
                r.hostId === target.hostId && r.project?.path === target.project.path);
            if (match !== undefined) {
              void this.beginRemoveProject(match);
            } else {
              void this.prepareRemoval(target.hostId, target.project);
            }
          },
        });
      }

      // Import sessions sheet
      if (this.importTarget !== null) {
        ImportSessionsSheet({
          store: this.store,
          hostId: this.importTarget.hostId,
          projectPath: this.importTarget.projectPath,
          projectName: this.importTarget.projectName,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onDismiss: (): void => { this.importTarget = null; },
          onImported: (sessionId: string | null, count: number): void => {
            if (count === 1 && sessionId !== null) this.onSelectSession(sessionId);
          },
        });
      }

      // Inline WorktreeSettings fallback overlay when parent does not provide onOpenWorktreeSettings
      if (this.worktreeTarget !== null) {
        WorktreeSettingsPage({
          store: this.store,
          hostId: this.worktreeTarget.hostId,
          projectPath: this.worktreeTarget.projectPath,
          projectName: this.worktreeTarget.projectName,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          topInset: this.topSpace,
          onBack: (): void => { this.worktreeTarget = null; },
        });
      }

      // Inline NewSubSession fallback overlay when parent does not provide onOpenNewSubSession
      if (this.subSessionParentId.length > 0) {
        NewSubSessionPage({
          store: this.store,
          parentId: this.subSessionParentId,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          topInset: this.topSpace,
          onBack: (): void => { this.subSessionParentId = ''; },
          onCreated: (newId: string): void => {
            this.subSessionParentId = '';
            this.onSelectSession(newId);
          },
        });
      }

      // Rename session modal
      if (this.renameTarget !== null) {
        RenameSessionModal({
          store: this.store,
          summary: this.renameTarget,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.renameTarget = null; },
        });
      }

      // Archive-with-children confirmation sheet
      if (this.archiveChildrenAsk !== null) {
        ArchiveWithChildrenSheet({
          store: this.store,
          ask: this.archiveChildrenAsk,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          onDismiss: (): void => { this.archiveChildrenAsk = null; },
        });
      }

      // Archive project confirmation modal
      if (this.archiveProjectTarget !== null) {
        this.ArchiveProjectModal(this.archiveProjectTarget);
      }

      // Remove project confirmation modal
      if (this.removeTarget !== null) {
        ForEach([this.removeTarget], (target: RemoveProjectTarget) => {
          this.RemoveProjectModal(target);
        }, (target: RemoveProjectTarget): string => String(target.request))
      }

      // Pin places picker sheet
      if (this.pinTarget !== null) {
        PinPlaceSheet({
          store: this.store,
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
    .backgroundColor(this.transparentBackground ? Color.Transparent : this.palette.app)
    .bindSheet($$this.recordShown, this.RecordSheet, {
      height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }
}
