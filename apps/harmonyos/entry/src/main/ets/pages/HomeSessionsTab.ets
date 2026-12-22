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

import { common } from '@kit.AbilityKit';
import {
  AccountViewState,
  HOME_BOTS_COLLAPSED_KEY,
  HOME_TREE_ROWS_SHOWN,
  OFFICIAL_INSTANCE_ID,
  TEAM_INSTANCES,
  buildHomeGroups,
  buildHomeProjectsSnapshot,
  computeHomeProjectReorder,
  homeHostFoldKey,
  homeNodeTitle,
  homeNodeUnseen,
  homeProjectFoldKey,
  homeTreeProjectMeta,
  initialAccountState,
  limitHomeTreeRows,
  orderProjectTreeNodes,
  resolveHomeShowBots,
  resolveHomeTreeOpenStates,
  resumeCommandOf,
  shouldShowHomeBotsSection,
} from '@yuyu/kit';
import type {
  HomeHostProjectGroup,
  HomeNode,
  HomeProjectLayout,
  HomeProjectReorderAction,
  HomeProjectRowModel,
  HomeProjectSort,
  HomeProjectStyle,
  HomeProjectsSnapshot,
  HomeTreeProjectMeta,
  HostSummary,
  NoProject,
  Project,
  RunningWork,
  SessionSort,
  SessionSummary,
  TaskSummary,
} from '@yuyu/kit';
import { HOST_NETWORK_KEY } from '../entryability/EntryAbility';
import { ACCOUNT_STATE_KEY, accountSession, refreshAccount, signInAccount } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { getAppVersionName } from '../state/AppVersion';
import {
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  instanceStore,
  InstanceViewSnapshot,
} from '../state/InstanceStore';
import { formatInstanceTemplate, formatOfflineServerBody, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { YuyuType, scaledFont } from '../theme/Typography';
import { AgentBubble } from '../components/AgentMark';
import { ComputerDot, hostNeedsKettuUpdate, pickerConnectionText } from '../components/ComputerPicker';
import { EditProjectSheet } from '../components/EditProjectSheet';
import { HomeBotsStrip } from '../components/HomeBotsStrip';
import { HostIcon } from '../components/HostIcon';
import {
  ArchiveWithChildrenSheet,
  RenameSessionModal,
  archiveSessionOnly,
  copyResumeCommandToClipboard,
  homeNodeKey,
  openPullRequestLink,
  primaryPullRequestOf,
  userSubSessionsOf,
} from '../components/HomeTreeRows';
import type { ArchiveChildrenAsk } from '../components/HomeTreeRows';
import { ImportSessionsSheet } from '../components/ImportSessionsSheet';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { AskDot, ProjectTile, RunningCornerBadge } from '../components/ProjectIconMark';
import { rowDustCoordinator } from '../components/RowDustOverlay';
import { SwarmSidebarMemberRows } from '../components/SwarmMarks';
import { TaskMark } from '../components/TaskRing';
import { TurnDots } from '../components/TurnDots';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import { NewSubSessionPage } from './NewSubSessionPage';
import { WorktreeSettingsPage } from './WorktreeSettingsPage';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

PersistentStorage.persistProp(HOME_BOTS_COLLAPSED_KEY, false);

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

export function greetingForNow(strings: YuyuStrings): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour <= 11) return strings.greetMorning;
  if (hour >= 12 && hour <= 17) return strings.greetAfternoon;
  if (hour >= 18 && hour <= 22) return strings.greetEvening;
  return strings.greetLate;
}

interface EditProjectTarget {
  hostId: string;
  project: Project;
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
  hostId: string;
  projectPath: string;
  projectName: string;
  sessionCount: number;
  runningCount: number;
}

interface ArchiveProjectTarget {
  hostId: string;
  projectPath: string;
  projectName: string;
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
  private dustSessionsRef: string[] | null = null;
  private dustTasksRef: string[] | null = null;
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
      this.dustSessionsRef === store.dustHiddenSessionIds &&
      this.dustTasksRef === store.dustHiddenTaskIds &&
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
    this.dustSessionsRef = store.dustHiddenSessionIds;
    this.dustTasksRef = store.dustHiddenTaskIds;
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
  onSelectSidebarSection: (index: number) => void = () => {};
  onSelectSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenProject: (hostId: string, projectPath: string | null) => void = () => {};
  onNewSessionInProject: (hostId: string, projectPath: string | null) => void = () => {};
  onOpenProjectPanel: (hostId: string, projectPath: string, panel: 'files' | 'changes' | 'artifacts') => void = () => {};
  onOpenArchived: (hostId: string | null) => void = () => {};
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
  @State editTarget: EditProjectTarget | null = null;
  @State importTarget: ImportProjectTarget | null = null;
  @State worktreeTarget: WorktreeSettingsTarget | null = null;
  @State subSessionParentId: string = '';
  @State renameTarget: SessionSummary | null = null;
  @State archiveChildrenAsk: ArchiveChildrenAsk | null = null;
  @State archiveProjectTarget: ArchiveProjectTarget | null = null;
  @State archivingProject: boolean = false;
  @State removeTarget: RemoveProjectTarget | null = null;
  @State removingProject: boolean = false;
  @State scrolled: boolean = false;
  @State private tick: number = 0;
  private scroller: ListScroller = new ListScroller();
  private tickTimer: number = -1;
  private snapshotCache: HomeSnapshotCache = new HomeSnapshotCache();

  aboutToAppear(): void {
    this.store.refreshPendingAsks();
    this.tickTimer = setInterval((): void => {
      this.tick++;
    }, 30000);
  }

  aboutToDisappear(): void {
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
    if (this.shouldShowBotsSection()) return true;
    if (this.isGrouped() && this.scopedHosts().length > 0) return true;
    if (this.isTreeMode() && this.visibleExpandableTreeRows(this.currentSnapshot()).length > 0) return true;
    return false;
  }

  /** Collapse all / Expand all spans Bots strip, computer groups, and expanded tree projects together. */
  private allCollapsibleSectionsCollapsed(): boolean {
    let checkedAny = false;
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
      const snap = this.currentSnapshot();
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
    return limitHomeTreeRows(
      ordered,
      (n: HomeNode): boolean => n.needsYou || n.running,
      HOME_TREE_ROWS_SHOWN,
    );
  }

  private allHomeNodes(): HomeNode[] {
    const dustSessions = new Set<string>(this.store.dustHiddenSessionIds);
    const dustTasks = new Set<string>(this.store.dustHiddenTaskIds);
    const sessions = this.store.sessions.concat(this.store.subSessions)
      .filter((s: SessionSummary): boolean => !dustSessions.has(s.id));
    const tasks = this.store.tasks.filter((t): boolean => !dustTasks.has(`${t.hostId}/task/${t.id}`));
    const groups = buildHomeGroups(sessions, tasks, this.store.taskSessions, this.store.selectedHostId);
    return groups.needsYou.concat(groups.running).concat(groups.recent);
  }

  private currentSnapshot(): HomeProjectsSnapshot {
    return this.snapshotCache.getSnapshot(this.store, (): HomeProjectsSnapshot => {
      const hosts = this.scopedHosts();
      if (hosts.length === 0) {
        return {
          groups: [],
          flatItems: [],
          allFlatEditableItems: [],
          visibleProjectCount: 0,
          hiddenEmptyCount: 0,
          allDisplayedItems: [],
        };
      }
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
    const scope = this.store.selectedHostId;
    for (let i = 0; i < this.store.bots.length; i++) {
      if (scope === null || this.store.bots[i].hostId === scope) return true;
    }
    return false;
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
    const base = greetingForNow(this.strings);
    const name = (accountSession.state.reading?.account.name ?? '').trim();
    if (name.length > 0) {
      const first = name.split(/\s+/)[0];
      return this.lang() === 'zh-CN' ? `${base}，${first}` : `${base}, ${first}`;
    }
    return base;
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
    const projects = this.currentSnapshot().allFlatEditableItems;
    let runningCount = 0;
    let readyCount = 0;
    for (let i = 0; i < projects.length; i++) {
      if (projects[i].line.kind === 'running') runningCount += projects[i].line.nodes.length;
      readyCount += projects[i].unreadSessions.length + projects[i].unreadTasks.length;
    }
    const parts: string[] = [];
    if (needsCount > 0) parts.push(ps.needsYouCount.replace('{n}', String(needsCount)));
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
    if (action.kind === 'noop') return;
    if (action.kind === 'pinned_order') {
      if (!this.store.isHostConnected(action.hostId)) return;
      const params: ProjectPinnedOrderWireParams = { order: action.order };
      void this.store.requestHost(action.hostId, 'projects.setPinnedOrder', params)
        .then((): Promise<void> => this.store.refreshHostProjects(action.hostId))
        .catch((): void => {});
      return;
    }
    if (action.kind === 'host_move') {
      if (!this.store.isHostConnected(action.hostId)) return;
      void this.store.moveProject(action.hostId, action.projectPath, action.beforePath);
      return;
    }
    // flat_move: keep phone-local custom order synced via store.moveFlatProjects
    const moving = items[from];
    const movingPinned = moving.project !== undefined && moving.project.pinnedAt !== undefined;
    let bandStart = -1;
    let bandEnd = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i].project === undefined) continue;
      if ((items[i].project!.pinnedAt !== undefined) === movingPinned) {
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

  private async togglePinProject(item: HomeProjectRowModel): Promise<void> {
    if (item.project === undefined || !this.store.isHostConnected(item.hostId)) return;
    const pinned = item.project.pinnedAt === undefined;
    const params: ProjectPinWireParams = { path: item.project.path, pinned };
    try {
      await this.store.requestHost(item.hostId, 'projects.pin', params);
      await this.store.refreshHostProjects(item.hostId);
    } catch {
      // Ignore transient errors.
    }
  }

  private async confirmArchiveProject(): Promise<void> {
    const target = this.archiveProjectTarget;
    if (target === null || this.archivingProject) return;
    this.archivingProject = true;
    const params: ProjectArchiveWireParams = { path: target.projectPath };
    try {
      await this.store.requestHost(target.hostId, 'projects.archive', params);
      await this.store.refreshHostProjects(target.hostId);
    } finally {
      this.archivingProject = false;
      this.archiveProjectTarget = null;
    }
  }

  private async beginRemoveProject(item: HomeProjectRowModel): Promise<void> {
    if (item.project === undefined) return;
    const sessionIds: string[] = [];
    for (let i = 0; i < item.nodes.length; i++) {
      const n = item.nodes[i];
      if (n.session !== undefined) sessionIds.push(n.session.id);
    }
    let runningCount = item.line.kind === 'running' ? item.line.nodes.length : 0;
    if (sessionIds.length > 0 && this.store.isHostConnected(item.hostId)) {
      const work: RunningWork[] = await this.store.fetchRunningWork(item.hostId, sessionIds);
      let activeWork = 0;
      for (let i = 0; i < work.length; i++) {
        const w = work[i];
        if (w.turn || w.waiting > 0 || w.commands.length > 0 || w.tasks.length > 0 || w.subagents.length > 0) {
          activeWork++;
        }
      }
      if (activeWork > runningCount) runningCount = activeWork;
    }
    this.removeTarget = {
      hostId: item.hostId,
      projectPath: item.project.path,
      projectName: item.project.name,
      sessionCount: item.nodes.length,
      runningCount,
    };
  }

  private async confirmRemoveProject(): Promise<void> {
    const target = this.removeTarget;
    if (target === null || this.removingProject) return;
    this.removingProject = true;
    const ok = await this.store.removeProject(target.hostId, target.projectPath);
    this.removingProject = false;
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

  private async togglePinNode(node: HomeNode): Promise<void> {
    const pinned = node.pinnedAt !== undefined;
    if (node.kind === 'task' && node.task !== undefined) {
      await this.store.updateTask(node.hostId, node.task.id, { pinned: !pinned });
    } else if (node.session !== undefined) {
      await this.store.pinSession(node.session.id, !pinned);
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
      await this.store.updateTask(node.hostId, node.task.id, { archived: true });
      return;
    }
    if (node.session === undefined) return;
    const kids = userSubSessionsOf(this.store, node.session.id);
    const hasRunningKid = kids.some((k: SessionSummary): boolean => k.phase === 'running' || k.phase === 'needs_you');
    if (kids.length > 0 && hasRunningKid) {
      this.archiveChildrenAsk = { hostId: node.hostId, summary: node.session, kids };
      return;
    }
    await this.store.archiveSession(node.session.id);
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

  private projectRowKey(item: HomeProjectRowModel, showHostPill: boolean): string {
    return `${item.id}:${item.updatedAt}:${item.line.kind}:${item.line.nodes.length}:${item.hasUnread ? 1 : 0}:${item.project?.pinnedAt ?? 0}:${item.project?.name ?? ''}:${item.project?.icon?.kind ?? ''}:${item.project?.icon?.value ?? ''}:${showHostPill ? 1 : 0}:${this.tick}`;
  }

  private treeSessionRowKey(node: HomeNode, hostOnline: boolean): string {
    const muted = node.session !== undefined && this.store.isSessionMuted(node.session.id) ? 1 : 0;
    const wt = node.session?.worktree !== undefined ? 1 : 0;
    const swarmMembers = node.session !== undefined ? this.store.swarmSidebarMembersFor(node.session.id) : [];
    const swarmSig = swarmMembers.length > 0
      ? `${this.store.swarmRevision}:${swarmMembers.map((m: SwarmSidebarMember): string =>
        `${m.name}/${m.working ? 1 : 0}/${m.needsYou ? 1 : 0}`).join(',')}`
      : '0';
    return `tsr:${homeNodeKey(node)}:${homeNodeTitle(node)}:${muted}:${wt}:${hostOnline ? 1 : 0}:${this.store.activeSessionId === node.session?.id ? 1 : 0}:${swarmSig}:${this.tick}`;
  }

  private treeProjectBlockKey(item: HomeProjectRowModel, showHostPill: boolean): string {
    const expanded = this.isTreeItemExpanded(item);
    const hostOnline = this.store.isHostConnected(item.hostId);
    const childSigs: string[] = [];
    if (expanded) {
      const visible = this.treeVisibleSessionsForProject(item);
      for (let i = 0; i < visible.length; i++) {
        childSigs.push(this.treeSessionRowKey(visible[i], hostOnline));
      }
    }
    return `tblk:${item.id}:${expanded ? 1 : 0}:${item.nodes.length}:${item.updatedAt}:${item.line.kind}:${item.hasUnread ? 1 : 0}:${item.project?.pinnedAt ?? 0}:${hostOnline ? 1 : 0}:${showHostPill ? 1 : 0}:${this.tick}|${childSigs.join(';')}`;
  }

  private hostGroupBrowseKey(group: HomeHostProjectGroup, index: number): string {
    const isOpen = this.isHostGroupOpen(group.host.id);
    const treeMode = this.isTreeMode();
    const itemKeys: string[] = [];
    if (isOpen) {
      for (let i = 0; i < group.items.length; i++) {
        itemKeys.push(treeMode
          ? this.treeProjectBlockKey(group.items[i], false)
          : this.projectRowKey(group.items[i], false));
      }
    }
    return `hgrp:${group.host.id}:${index}:${treeMode ? 'tree' : 'drill'}:${isOpen ? 1 : 0}:${group.visibleProjectCount}:${group.hiddenEmptyCount}:${group.waitingCount}:${group.runningCount}:${group.host.signal ?? ''}:${group.host.connection}:${group.host.relayOrigin ?? ''}:${group.host.relayRegion ?? ''}:${group.host.relayIsOwn === true ? 1 : 0}:${group.host.relayPreference ?? 'auto'}:${this.store.homeProjectSort}:${this.store.homeShowEmptyProjects ? 1 : 0}:${this.tick}|${itemKeys.join(';')}`;
  }

  // MARK: - Menus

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

        if (this.hasCollapsibleSections()) {
          MenuItem({
            content: this.allCollapsibleSectionsCollapsed()
              ? homeNewSessionStrings(this.lang()).expandAll
              : homeNewSessionStrings(this.lang()).collapseAll,
          })
            .onClick((): void => this.toggleCollapseAllSections());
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
  private ProjectContextMenu(item: HomeProjectRowModel, inTree: boolean) {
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

      if (item.project !== undefined) {
        MenuItemGroup() {
          MenuItem({
            content: item.project.pinnedAt !== undefined
              ? homeNewSessionStrings(this.lang()).unpinProject
              : homeNewSessionStrings(this.lang()).pinProject,
          })
            .enabled(this.store.isHostConnected(item.hostId))
            .onClick((): void => { void this.togglePinProject(item); });

          MenuItem({ content: homeNewSessionStrings(this.lang()).editProjectEllipsis })
            .onClick((): void => {
              this.editTarget = { hostId: item.hostId, project: item.project! };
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
              .onClick((): void => this.onOpenArchived(item.hostId));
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

  @Builder
  private SessionFullContextMenu(node: HomeNode) {
    Menu() {
      if (node.session !== undefined && node.session.phase === 'running') {
        MenuItemGroup() {
          MenuItem({ content: homeNewSessionStrings(this.lang()).stopAction })
            .onClick((): void => {
              void this.store.sessionAction(node.session!.id, 'cancel');
            });
        }
      }

      MenuItemGroup() {
        if (node.session === undefined || node.session.parentId === undefined) {
          MenuItem({
            content: node.pinnedAt !== undefined
              ? homeNewSessionStrings(this.lang()).unpinAction
              : homeNewSessionStrings(this.lang()).pinAction,
          })
            .onClick((): void => { void this.togglePinNode(node); });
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
                void this.store.setSessionMuted(node.session!.id, !muted);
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
              .onClick((): void => { void archiveSessionOnly(this.store, node.session!.id); });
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
          Text(projectStrings(this.lang()).needsYouCount.replace('{n}', String(group.waitingCount)))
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
  private ProjectCardRow(item: HomeProjectRowModel, showHostPill: boolean) {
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

            if (item.project !== undefined && item.project.pinnedAt !== undefined) {
              YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.faint });
            }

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

          Text(this.projectLineText(item))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.projectLineColor(item))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%');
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
      .bindContextMenu(this.ProjectContextMenu(item, false), ResponseType.LongPress);
    }
    .width('100%')
    .padding({ left: 16, right: 16 });
  }

  @Builder
  private TreeProjectHeaderRow(item: HomeProjectRowModel, showHostPill: boolean) {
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

      Text(item.project !== undefined ? item.project.name : projectStrings(this.lang()).noProject)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      if (item.project !== undefined && item.project.pinnedAt !== undefined) {
        YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.faint });
      }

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
    .bindContextMenu(this.ProjectContextMenu(item, true), ResponseType.LongPress);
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
              statesKey: node.task.steps.map((s): string => s.state).join(','),
              ended: node.task.status === 'dropped' || node.task.status === 'cancelled',
              bubbleSize: 26,
              bubbleColor: this.palette.subtle,
              okColor: this.palette.ok,
              foxColor: this.palette.fox,
              amberColor: this.palette.limitWarn,
              dangerColor: this.palette.dangerStrong,
              trackColor: this.palette.ringTrack,
              offColor: this.palette.lineSubtle,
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
            });
          }
          if (node.needsYou) {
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

            if (node.session !== undefined && node.session.worktree !== undefined) {
              YuyuIcon({ icon: 'git-fork', iconSize: 12, tint: this.palette.control });
            }
            if (node.session !== undefined && this.store.isSessionMuted(node.session.id)) {
              YuyuIcon({ icon: 'bell-off', iconSize: 12, tint: this.palette.faint });
            }
            if (node.pinnedAt !== undefined) {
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

          if (node.session?.needsYouReason !== undefined && node.session.needsYouReason.length > 0) {
            Text(node.session.needsYouReason)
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
      .bindContextMenu(this.SessionFullContextMenu(node), ResponseType.LongPress);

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
        .fontColor('#FFFFFF')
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
  private TreeSessionSwipeStart(node: HomeNode) {
    Row({ space: 6 }) {
      Button(node.pinnedAt !== undefined ? this.strings.homeSessionUnpin : this.strings.homeSessionPin, {
        type: ButtonType.Normal,
      })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.warning)
        .borderRadius(10)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .onClick((): void => { void this.togglePinNode(node); });

      Button(homeNodeUnseen(node)
        ? projectStrings(this.lang()).markAsRead
        : this.strings.homeSessionMarkUnread, {
        type: ButtonType.Normal,
      })
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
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
        .backgroundColor(this.palette.ink3)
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

  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageProp(HOST_NETWORK_KEY) hostNetwork: string = '';
  @State private recheckingCompanyServer: boolean = false;
  onOpenVerifyCert: (origin: string) => void = () => {};
  onOpenUpdates: () => void = () => {};

  private instanceCopy(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.strings.language);
  }

  private async handleRecheckCompanyServer(): Promise<void> {
    if (this.recheckingCompanyServer) {
      return;
    }
    this.recheckingCompanyServer = true;
    try {
      await instanceStore.recheckActiveCompanyServer();
      await refreshAccount(this.strings.language === 'zh-CN' ? 'zh-CN' : 'en');
    } finally {
      this.recheckingCompanyServer = false;
    }
  }

  private handleBackToMyComputer(): void {
    if (this.instanceState.managedLocked) {
      return;
    }
    instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
  }

  @Builder
  private CompanyServerHomeView() {
    Column({ space: 14 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({
          icon: (this.instanceState.certAlert !== null ||
            this.instanceState.policy.policyBlocked ||
            this.hostNetwork.length === 0 ||
            this.instanceState.serverReachability === 'offline' ||
            this.instanceState.serverReachability === 'server_error' ||
            this.account.error === 'account_disabled' ||
            this.account.error === 'group_not_allowed' ||
            this.account.error === 'expired' ||
            this.account.error === 'invalid_token')
            ? 'alert'
            : 'shield-check',
          iconSize: 24,
          tint: (this.instanceState.certAlert !== null ||
            this.account.error === 'account_disabled' ||
            this.account.error === 'group_not_allowed' ||
            this.instanceState.serverReachability === 'offline' ||
            this.instanceState.serverReachability === 'server_error')
            ? this.palette.danger
            : (this.instanceState.policy.policyBlocked ||
              this.account.error === 'expired' ||
              this.account.error === 'invalid_token'
              ? this.palette.warning
              : this.palette.control),
        });
      }
      .width(48)
      .height(48)
      .borderRadius(14)
      .backgroundColor(
        (this.instanceState.certAlert !== null ||
          this.account.error === 'account_disabled' ||
          this.account.error === 'group_not_allowed' ||
          this.instanceState.serverReachability === 'offline' ||
          this.instanceState.serverReachability === 'server_error')
          ? this.palette.dangerTint
          : (this.instanceState.policy.policyBlocked ||
            this.account.error === 'expired' ||
            this.account.error === 'invalid_token'
            ? this.palette.warningTint
            : this.palette.controlTint),
      );

      if (this.instanceState.certAlert !== null) {
        Text(formatInstanceTemplate(this.instanceCopy().problemCertChangedTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().problemCertChangedBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.instanceCopy().serverVerifyCertAction,
          buttonStyle: 'primary',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.onOpenVerifyCert(this.instanceState.activeInstance.origin),
        });
      } else if (this.instanceState.policy.clientUpgradeRequired || this.account.error === 'client_upgrade_required') {
        Text(this.instanceCopy().problemUpgradeTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(
          formatInstanceTemplate(
            formatInstanceTemplate(
              formatInstanceTemplate(this.instanceCopy().problemUpgradeBody, 'server', this.instanceState.activeInstance.name),
              'minimum',
              this.instanceState.policy.minimumClientVersion,
            ),
            'current',
            getAppVersionName(),
          ),
        )
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.instanceState.managedLocked
            ? this.instanceCopy().actionCheckAgain
            : this.instanceCopy().actionCheckUpdates,
          buttonStyle: 'primary',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            if (this.instanceState.managedLocked) {
              void this.handleRecheckCompanyServer();
            } else {
              this.onOpenUpdates();
            }
          },
        });
      } else if (this.instanceState.policy.policyBlocked) {
        Text(formatInstanceTemplate(this.instanceCopy().problemSettingsPausedTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().problemSettingsPausedBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.recheckingCompanyServer ? this.instanceCopy().actionConnecting : this.instanceCopy().actionCheckAgain,
          buttonStyle: 'primary',
          enabledState: !this.recheckingCompanyServer,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            void this.handleRecheckCompanyServer();
          },
        });
      } else if (this.hostNetwork.length === 0 || this.instanceState.serverReachability === 'offline') {
        Text(formatInstanceTemplate(this.instanceCopy().problemOfflineServerTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(
          formatOfflineServerBody(
            this.instanceState.activeInstance.lastCheckedAtMs,
            Date.now(),
            this.lang(),
          ),
        )
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().problemOfflineKeepsTrying)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.recheckingCompanyServer ? this.instanceCopy().actionConnecting : this.instanceCopy().actionTryAgain,
          buttonStyle: 'primary',
          enabledState: !this.recheckingCompanyServer,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            void this.handleRecheckCompanyServer();
          },
        });
      } else if (this.instanceState.serverReachability === 'server_error') {
        Text(formatInstanceTemplate(this.instanceCopy().problemServerErrorTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().problemServerErrorBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.recheckingCompanyServer ? this.instanceCopy().actionConnecting : this.instanceCopy().actionTryAgain,
          buttonStyle: 'primary',
          enabledState: !this.recheckingCompanyServer,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            void this.handleRecheckCompanyServer();
          },
        });
      } else if (this.account.error === 'account_disabled') {
        Text(formatInstanceTemplate(this.instanceCopy().accountCompanyDisabledTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().accountCompanyDisabledBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
      } else if (this.account.error === 'group_not_allowed') {
        Text(this.instanceCopy().accountCompanyGroupNotAllowedTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().accountCompanyGroupNotAllowedBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.instanceCopy().actionTryAgain,
          buttonStyle: 'primary',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
            void signInAccount(ctx, this.strings.language === 'zh-CN' ? 'zh-CN' : 'en', this.store.chosenDeviceName);
          },
        });
      } else if (this.account.error === 'expired' || this.account.error === 'invalid_token') {
        Text(formatInstanceTemplate(this.instanceCopy().accountCompanyExpiredTitle, 'server', this.instanceState.activeInstance.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().accountCompanyExpiredBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.instanceCopy().accountCompanySignInButton,
          buttonStyle: 'primary',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
            void signInAccount(ctx, this.strings.language === 'zh-CN' ? 'zh-CN' : 'en', this.store.chosenDeviceName);
          },
        });
      } else if (this.account.status !== 'signedIn') {
        Text(this.instanceCopy().serverStatusSignedOut)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().accountCompanySignInPrompt)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        YuyuButton({
          text: this.account.status === 'signingIn'
            ? this.instanceCopy().serverCancel
            : this.instanceCopy().accountCompanySignInButton,
          buttonStyle: this.account.status === 'signingIn' ? 'subtle' : 'primary',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            if (this.account.status === 'signingIn') {
              accountSession.cancel();
            } else {
              const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
              void signInAccount(ctx, this.strings.language === 'zh-CN' ? 'zh-CN' : 'en', this.store.chosenDeviceName);
            }
          },
        });
      } else {
        Text(this.instanceCopy().companyHomeEmptyTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);
        Text(this.instanceCopy().companyHomeEmptyBody)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
        if (!this.instanceState.managedLocked) {
          Text(this.instanceCopy().companyHomeEmptyNote)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(18, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
        }
      }

      if (!this.instanceState.managedLocked) {
        YuyuButton({
          text: this.instanceCopy().actionBackToMyComputer,
          buttonStyle: (this.account.status === 'signedIn' &&
            this.instanceState.certAlert === null &&
            !this.instanceState.policy.policyBlocked &&
            this.hostNetwork.length > 0 &&
            this.instanceState.serverReachability !== 'offline' &&
            this.instanceState.serverReachability !== 'server_error') ||
            this.account.error === 'account_disabled'
            ? 'primary'
            : 'subtle',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.handleBackToMyComputer(),
        });
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: 460 })
    .padding({ left: 24, right: 24, top: 36, bottom: 44 })
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private EmptyWorkspace() {
    if (TEAM_INSTANCES && this.instanceState.policy.isPrivateInstance) {
      Column() {
        this.CompanyServerHomeView();
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
    } else {
      Column({ space: 12 }) {
        Text(projectStrings(this.lang()).noComputersTitle)
          .fontSize(scaledFont(YuyuType.body.size, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(projectStrings(this.lang()).noComputersBody)
          .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .width('86%');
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
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => {
          if (!this.archivingProject) this.archiveProjectTarget = null;
        });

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
                  color: '#FFFFFF',
                  dotGridSize: 11,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              Text(homeNewSessionStrings(this.lang()).archiveProjectAction)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor('#FFFFFF');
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
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#55000000')
        .onClick((): void => {
          if (!this.removingProject) this.removeTarget = null;
        });

      Column({ space: 12 }) {
        Text(projectStrings(this.lang()).removeProjectTitle.replace('{name}', target.projectName))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');

        Text(projectStrings(this.lang()).removeProjectFolderStays.replace('{host}', this.store.hostById(target.hostId)?.name ?? target.hostId))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        if (target.runningCount > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
            Text(projectStrings(this.lang()).removeProjectRunningStop.replace('{n}', String(target.runningCount)))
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
          .onClick((): void => { void this.confirmRemoveProject(); });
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
    .height(36)
    .padding({ left: 10, right: 10 })
    .borderRadius(10)
    .backgroundColor(this.sidebarSectionIndex === index ? this.palette.selected : Color.Transparent)
    .onClick((): void => this.onSelectSidebarSection(index));
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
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
                  .height(30)
                  .padding({ left: 12, right: 12 })
                  .onClick((): void => {
                    void this.store.reconnect(this.scopedHost()!.id);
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

        if (this.store.hosts.length === 0) {
          ListItem() {
            this.EmptyWorkspace();
          }
        } else {
          // Collapsible HomeBotsStrip with direct in-place hold-and-drag reorder
          if (this.shouldShowBotsSection()) {
            ListItem() {
              HomeBotsStrip({
                store: this.store,
                collapsed: this.botsCollapsed,
                several: this.isSeveral(),
                palette: this.palette,
                lang: this.lang(),
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onOpenBot: (hostId: string, botId: string): void => this.onOpenBot(hostId, botId),
                onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings'): void =>
                  this.onOpenBotAction(hostId, botId, action),
                onCreateBot: (hostId: string): void => this.onCreateBot(hostId),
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
                  if (group.items.length === 0 && group.hiddenEmptyCount > 0) {
                    ListItem() {
                      this.EmptyHiddenNote(group.hiddenEmptyCount);
                    }
                  } else if (group.items.length === 0) {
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
                    ForEach(group.items, (item: HomeProjectRowModel) => {
                      ListItem() {
                        this.TreeProjectHeaderRow(item, false);
                      }
                      if (this.isTreeItemExpanded(item)) {
                        ForEach(this.treeVisibleSessionsForProject(item), (node: HomeNode) => {
                          ListItem() {
                            this.TreeSessionItemRow(node, this.store.isHostConnected(item.hostId));
                          }
                          .swipeAction({
                            start: { builder: (): void => this.TreeSessionSwipeStart(node) },
                            end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                          });
                        }, (node: HomeNode): string =>
                          this.treeSessionRowKey(node, this.store.isHostConnected(item.hostId)));
                        ListItem() {
                          this.TreeProjectFooter(item);
                        }
                      }
                    }, (item: HomeProjectRowModel): string => this.treeProjectBlockKey(item, false));
                  } else if (this.isCustomSort() && this.store.isHostConnected(group.host.id)) {
                    // Direct hold-and-drag reorder within this computer group
                    ForEach(group.items, (item: HomeProjectRowModel) => {
                      ListItem() {
                        this.ProjectCardRow(item, false);
                      }
                      .swipeAction({
                        end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                      });
                    }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false))
                      .onMove((from: number, to: number): void => {
                        this.handleProjectMove(group.items, from, to, true);
                      });
                  } else {
                    ForEach(group.items, (item: HomeProjectRowModel) => {
                      ListItem() {
                        this.ProjectCardRow(item, false);
                      }
                      .swipeAction({
                        end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                      });
                    }, (item: HomeProjectRowModel): string => this.projectRowKey(item, false));
                  }
                }
              }
            }, (group: HomeHostProjectGroup, index: number): string => this.hostGroupBrowseKey(group, index));
          } else {
            // Flat multi-host or single-computer view
            if (this.currentSnapshot().flatItems.length === 0 && this.currentSnapshot().hiddenEmptyCount > 0) {
              ListItem() {
                this.EmptyHiddenNote(this.currentSnapshot().hiddenEmptyCount);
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
                  this.TreeProjectHeaderRow(item, this.isSeveral());
                }
                if (this.isTreeItemExpanded(item)) {
                  ForEach(this.treeVisibleSessionsForProject(item), (node: HomeNode) => {
                    ListItem() {
                      this.TreeSessionItemRow(node, this.store.isHostConnected(item.hostId));
                    }
                    .swipeAction({
                      start: { builder: (): void => this.TreeSessionSwipeStart(node) },
                      end: { builder: (): void => this.TreeSessionSwipeEnd(node) },
                    });
                  }, (node: HomeNode): string =>
                    this.treeSessionRowKey(node, this.store.isHostConnected(item.hostId)));
                  ListItem() {
                    this.TreeProjectFooter(item);
                  }
                }
              }, (item: HomeProjectRowModel): string => this.treeProjectBlockKey(item, this.isSeveral()));
            } else if (this.isCustomSort()) {
              // Direct hold-and-drag reorder in flat (phone-only) or single-host (host-synced) mode
              ForEach(this.currentSnapshot().flatItems, (item: HomeProjectRowModel) => {
                ListItem() {
                  this.ProjectCardRow(item, this.isSeveral());
                }
                .swipeAction({
                  end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                });
              }, (item: HomeProjectRowModel): string => this.projectRowKey(item, this.isSeveral()))
                .onMove((from: number, to: number): void => {
                  this.handleProjectMove(this.currentSnapshot().flatItems, from, to, !this.isSeveral());
                });
            } else {
              ForEach(this.currentSnapshot().flatItems, (item: HomeProjectRowModel) => {
                ListItem() {
                  this.ProjectCardRow(item, this.isSeveral());
                }
                .swipeAction({
                  end: item.hasUnread ? { builder: (): void => this.MarkReadSwipe(item) } : undefined,
                });
              }, (item: HomeProjectRowModel): string => this.projectRowKey(item, this.isSeveral()));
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

      // Edit Project sheet
      if (this.editTarget !== null) {
        EditProjectSheet({
          store: this.store,
          hostId: this.editTarget.hostId,
          project: this.editTarget.project,
          palette: this.palette,
          strings: this.strings,
          isDark: this.isDark,
          onDismiss: (): void => { this.editTarget = null; },
          onRequestRemove: (): void => {
            const target = this.editTarget;
            if (target === null) return;
            const snap = this.currentSnapshot();
            const match = snap.allFlatEditableItems.find((r: HomeProjectRowModel): boolean =>
              r.hostId === target.hostId && r.project?.path === target.project.path);
            if (match !== undefined) {
              void this.beginRemoveProject(match);
            } else {
              this.removeTarget = {
                hostId: target.hostId,
                projectPath: target.project.path,
                projectName: target.project.name,
                sessionCount: 0,
                runningCount: 0,
              };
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
        this.RemoveProjectModal(this.removeTarget);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.transparentBackground ? Color.Transparent : this.palette.app);
  }
}
