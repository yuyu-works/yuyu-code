import { curves } from '@kit.ArkUI';
import { KeyCode } from '@kit.InputKit';
import { vibrator } from '@kit.SensorServiceKit';
import { APP_INACTIVE_PRIVACY_KEY, SYSTEM_REDUCE_MOTION_KEY } from '../../entryability/EntryAbility';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import type { PopAnchor } from '../../theme/PopPlace';
import { homeNewSessionStrings } from '../../theme/HomeNewSessionStrings';
import { projectStrings } from '../../theme/ProjectStrings';
import { partsWords } from '../YuyuParityText';
import { personalAgentCopy } from '../YuyuPersonalAgentText';
import { sessionReasonText } from '../../components/RequestCopy';
import { SwarmMemberMark } from '../../components/SwarmMarks';
import { WorkflowRecordList } from '../../components/WorkflowRecord';
import { YuyuIcon } from '../../components/YuyuIcon';
import { backSteps } from '../../state/BackSteps';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { baseBotChatScreenOrder, computeCustomDragStep, computeDragAutoScrollDelta, computeHomeProjectReorder, homeBotOrderId, moveBotChat, nudgeTargetIndex, reorderHome, resolveLiveDropNeighbors, shouldStopDragAutoScroll } from '@yuyu/kit';
import type { BotChatOrder, BotView, HomeProjectReorderAction, HomeProjectRowModel, HostSummary, OrderedBotChat, SessionSort } from '@yuyu/kit';
import { relativeTimeText } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { movedNotice, RECORD_SINCE_KEY } from '../YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../YuyuWorkflowRecord';
import { sourceRowLine } from '../YuyuWorkflowWords';
import type { WorkflowLine } from '../YuyuWorkflowWords';
import { HOME_CARD_RADIUS, homeCardLine, workflowCard, YuyuHomeCard, YuyuHomeHeading, YuyuHomeSmallMark, YuyuHomeStatus } from './YuyuHomeCards';
import type { HomeCardData, HomeFace, HomeHeadingData } from './YuyuHomeCards';
import { botListWords, homeAllWord, homeShowLess, homeShowMore, homeTailStatus } from './YuyuHomeListText';
import { batchNested, blockActions, homeAway, homeMore, homeSentRow, homeTarget, HomeInputBox, hostActions, lineActions, homeCan, homeNested, homeOnline, homeRun, homeSelection, homeView, retainHomeOrder, toggleHomeMode, workflowPairs } from './YuyuHomeModel';
import type { HomeAction, HomeMore, HomeSentRow, HomeTarget, HomeBlock, HomeInput, HomeLine, HomeMode, HomeNested, HomeReading, HomeSection, HomeSelection, HomeTab, HomeView } from './YuyuHomeModel';
import { YuyuHomeMoreTail, YuyuHomeSentTail } from './YuyuHomeMoreTail';
import type { HomeMoreTailView, HomeSentTailView } from './YuyuHomeMoreTail';
import { homeAll, homeChildren, homeRound, homeRunning, homeSent, homeTotal, homeWaiting, homeWords } from './YuyuHomeText';

interface HomeRow {
  key: string;
  renderKey?: string;
  block: HomeBlock;
  heading?: HomeHeadingData;
  line?: HomeLine;
  card?: HomeCardData;
  mode?: HomeMode;
  more?: HomeMoreTailView;
  sent?: HomeSentTailView;
  hiddenCount?: number;
  children?: HomeNested[];
  actions?: HomeAction[];
  draggable?: boolean;
  batchAll?: boolean;
  batchRemaining?: number;
  lead?: number;
  arrive?: number;
}

interface PendingDragGrab {
  rowKey: string;
  grabOffsetY: number;
  fingerY: number;
}

interface ActiveHomeDrag {
  sectionKey: string;
  rowKey: string;
  hostId: string;
  hostBacked: boolean;
  originalRows: HomeRow[];
  originIndex: number;
  currentIndex: number;
  heights: number[];
  minIndex: number;
  maxIndex: number;
  laneOriginWindowY: number;
  grabOffsetY: number;
  lastFingerY: number;
  collapsedOwnBlock: boolean;
  cancelled: boolean;
}

interface RowMoveAvailability {
  up: boolean;
  down: boolean;
}

interface HomeItemArg {
  row: HomeRow;
}

class HomeRows implements IDataSource {
  private rows: HomeRow[] = [];
  private keys: string[] = [];
  private byRowKey: Map<string, HomeRow> = new Map();
  private listeners: Set<DataChangeListener> = new Set();
  private moved: boolean = false;

  markMoved(): void {
    this.moved = true;
  }

  indexOf(key: string): number {
    return this.rows.findIndex((row: HomeRow): boolean => row.key === key);
  }

  byKey(key: string): HomeRow | undefined {
    return this.byRowKey.get(key);
  }

  snapshot(): HomeRow[] {
    return this.rows.slice();
  }

  removeIndices(indicesDesc: number[]): void {
    for (let i = 0; i < indicesDesc.length; i++) {
      const idx = indicesDesc[i];
      if (idx < 0 || idx >= this.rows.length) continue;
      const removed = this.rows.splice(idx, 1);
      this.keys.splice(idx, 1);
      if (removed.length > 0) this.byRowKey.delete(removed[0].key);
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataDelete(idx));
    }
  }

  moveVisual(from: number, to: number): void {
    if (from < 0 || from >= this.rows.length || to < 0 || to >= this.rows.length || from === to) return;
    const step = from < to ? 1 : -1;
    for (let i = from; i !== to; i += step) {
      const next = i + step;
      const row = this.rows[i];
      this.rows[i] = this.rows[next];
      this.rows[next] = row;
      const key = this.keys[i];
      this.keys[i] = this.keys[next];
      this.keys[next] = key;
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataMove(i, next));
    }
  }

  reload(): void {
    this.moved = false;
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
  }

  replace(rows: HomeRow[], keys: string[]): void {
    const leads = new Map<string, number>();
    for (const old of this.rows) {
      if (old.more || old.sent) leads.set(old.key, old.lead ?? 0);
    }
    for (const row of rows) {
      if (row.more || row.sent) row.arrive = (leads.get(row.key) ?? 0) - (row.lead ?? 0);
    }
    const previous = this.rows;
    const previousKeys = this.keys;
    this.rows = rows;
    this.keys = keys;
    const indexByKey = new Map<string, HomeRow>();
    for (const row of rows) indexByKey.set(row.key, row);
    this.byRowKey = indexByKey;
    const moved = this.moved;
    this.moved = false;
    if (!moved && previous.length === rows.length) {
      let sameOrder = true;
      const changed: number[] = [];
      for (let i = 0; i < rows.length; i++) {
        if (previous[i].key !== rows[i].key) {
          sameOrder = false;
          break;
        }
        if (previousKeys[i] !== keys[i]) changed.push(i);
      }
      if (sameOrder) {
        if (changed.length === 0) return;
        if (changed.length < rows.length || rows.length === 1) {
          for (const index of changed) {
            this.listeners.forEach((listener: DataChangeListener): void => listener.onDataChange(index));
          }
          return;
        }
      }
    }
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
  }

  totalCount(): number { return this.rows.length; }
  getData(index: number): HomeRow { return this.rows[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }
}

interface HomeLane {
  key: string;
  section: HomeSection;
  heading?: HomeHeadingData;
  rows: HomeRows;
}

function homeFace(bot: BotView): HomeFace {
  return { hostId: bot.hostId, botId: bot.id, name: bot.name, avatar: bot.avatar, updatedAt: bot.updatedAt };
}

@Component
export struct YuyuHomePage {
  @StorageLink(RECORD_SINCE_KEY) @Watch('update') recordSince: number = 0;
  // Hold the latest HomeInput by reference in a stable box to avoid ArkUI @Prop deep copying on every update.
  inputBox: HomeInputBox = new HomeInputBox();
  @Prop @Watch('syncInput') inputVersion: number = 0;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop clearBackground: boolean = false;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private systemReduceMotion: boolean = false;
  @Prop initialOffset: number = 0;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('update') nowMs: number = Date.now();
  @Prop @Watch('update') maxCount: number = 5;
  @Prop @Watch('update') shortCount: number = 1;
  @Prop @Watch('resetModes') modesVersion: number = 0;
  @Prop @Watch('update') loadingBotKeys: string[] = [];
  @Prop @Watch('onDragBlockedChange') dragBlocked: boolean = false;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('onDragBlockedChange') appInactive: boolean = false;
  @BuilderParam companyHome?: () => void;
  @BuilderParam pendingShares?: () => void;
  @BuilderParam topBar?: () => void;
  onReadMode: (key: string) => HomeMode | undefined = () => undefined;
  onWriteMode: (key: string, mode: HomeMode) => void = () => {};
  onReadAll: (key: string) => boolean = () => false;
  onWriteAll: (key: string, expanded: boolean) => void = () => {};
  onExpandMore: (blockKey: string, hostId: string, botId: string | undefined, hadLocalHidden: boolean) => void = () => {};
  onReorder: (change: HomeProjectReorderAction) => void = () => {};
  onReorderSessions: (hostId: string, path: string | null, order: string[], prevSort: SessionSort, prevOrder: string[]) => void = () => {};
  onReorderBot: (hostId: string, movedKey: string, targetKey: string, visibleKeys: string[]) => void = () => {};
  onReorderBotChats: (hostId: string, botId: string, order: BotChatOrder) => void = () => {};
  onAction: (target: HomeTarget, action: HomeAction) => void = () => {};
  onArchive: (target: HomeTarget, action: HomeAction, undo: () => void) => void = () => {};
  onRestore: (target: HomeTarget, action: HomeAction) => void = () => {};
  onConfirmDelete: (target: HomeTarget, confirm: () => void) => void = () => {};
  onDelete: (target: HomeTarget) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenSwarm: (coordinatorId: string, member: SwarmSidebarMember) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenProjectList: (hostId: string, path: string | null) => void = () => {};
  onOpenBotChats: (hostId: string, botId: string, tab: HomeTab) => void = () => {};
  // The project belongs to hostId. Only remote dispatch needs a separate Bot owner.
  onOpenBotWork: (hostId: string, botId: string, path: string, homeHostId?: string) => void = () => {};
  onNewSession: (hostId: string, path: string | null) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onRetry: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onRepairPairing: () => void = () => {};
  onOpenUpdates: (hostId: string) => void = () => {};
  onDisplayOptions: () => void = () => {};
  onScrollOffset: (offset: number) => void = () => {};
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};

  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  @State private menuOpen: boolean = false;
  @State private recordShown: boolean = false;
  @State private recordOf: string = '';
  @State private liftingKey: string = '';
  @State private draggingKey: string = '';
  @State private dragTranslateY: number = 0;
  private commands: PopEntry[] = [];
  @State private input: HomeInput = { hosts: [], readings: [], sessions: [], projectsByHost: {}, bots: [] };
  @State private view: HomeView = { sections: [], empty: false, pair: false, failedPairing: false };
  @State private lanes: HomeLane[] = [];
  private list: ListScroller = new ListScroller();
  private heights: Map<string, number> = new Map();
  private expanded: Set<string> = new Set<string>();
  private batchExpandedAll: Set<string> = new Set<string>();
  private modes: Map<string, HomeMode> = new Map();
  private expandedAll: Map<string, boolean> = new Map();
  private lastOrder: Map<string, string[]> = new Map();
  private rowsBySection: Map<string, HomeRows> = new Map();
  private tailLeads: Map<string, number> = new Map();
  private activeDrag: ActiveHomeDrag | null = null;
  private pendingGrab: PendingDragGrab | null = null;
  private suppressedTapKey: string = '';
  private pendingUpdate: boolean = false;
  private autoScrollTimer: number = -1;
  private autoScrollSpeed: number = 0;

  resetModes(): void {
    this.suppressedTapKey = '';
    this.modes.clear();
    this.expandedAll.clear();
    this.batchExpandedAll.clear();
    this.update();
  }

  private saved(key: string): HomeMode | undefined {
    return this.modes.get(key) ?? this.onReadMode(key);
  }

  private isAll(key: string): boolean {
    const local = this.expandedAll.get(key);
    return local !== undefined ? local : this.onReadAll(key);
  }

  private reduced(): boolean {
    return this.reduceMotion || this.systemReduceMotion;
  }

  private moveRows(change: () => void): void {
    if (this.reduced()) {
      change();
      return;
    }
    this.getUIContext().animateTo({ duration: 380, curve: curves.springMotion(0.29, 0.96) }, change);
  }

  private revealHeading(key: string): void {
    // A shortened group's button may be several screens below its (now recycled) heading.
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const list = utils.getRectangleById('home-list');
    if (!list.size.height) return;
    let groupIndex = (this.pendingShares ? 1 : 0) +
      (this.view.pair || this.view.failedPairing || this.view.empty ? 1 : 0);
    for (const lane of this.lanes) {
      if (lane.section.key === key) return;
      const index = lane.rows.indexOf(key);
      if (index >= 0) {
        const head = utils.getRectangleById('row-' + key);
        const sticky = utils.getRectangleById('section-' + lane.section.key);
        const top = list.windowOffset.y + sticky.size.height;
        const bottom = list.windowOffset.y + list.size.height;
        if (!head.size.height || head.windowOffset.y < top || head.windowOffset.y + head.size.height > bottom) {
          this.list.scrollToItemInGroup(groupIndex, index + (this.notice(lane.section) ? 1 : 0),
            false, ScrollAlign.START);
        }
        return;
      }
      groupIndex++;
    }
  }

  private tailEffect(row: HomeRow): TransitionEffect {
    if (this.reduced() || (!row.more && !row.sent)) return TransitionEffect.IDENTITY;
    // A newly exposed tail starts just below its own header. A tail that stays
    // visible travels with the next section from its old position.
    const live = this.currentRow(row);
    const lead = this.tailLeads.get(row.key) ?? live.lead ?? 0;
    return TransitionEffect.asymmetric(TransitionEffect.translate({ y: live.arrive ?? 0 }),
      TransitionEffect.translate({ y: -lead }));
  }

  private setMode(key: string, mode: HomeMode): void {
    this.revealHeading(key);
    this.moveRows((): void => {
      this.modes.set(key, mode);
      this.update();
    });
    this.onWriteMode(key, mode);
  }

  private setAll(key: string, expanded: boolean): void {
    if (!expanded) this.revealHeading(key);
    const wasShort = expanded && this.saved(key) === 'short';
    this.moveRows((): void => {
      if (wasShort) this.modes.set(key, 'full');
      this.expandedAll.set(key, expanded);
      this.update();
    });
    if (wasShort) this.onWriteMode(key, 'full');
    this.onWriteAll(key, expanded);
  }

  private triggerHaptic(effectId: string): void {
    try {
      vibrator.startVibration({ type: 'preset', effectId, count: 1 }, { usage: 'touch' }).catch((): void => {});
    } catch {
      // Haptics are unavailable in non-device test runtimes.
    }
  }

  private isDragBlocked(): boolean {
    return this.dragBlocked || this.appInactive;
  }

  private stopAutoScroll(): void {
    if (this.autoScrollTimer >= 0) {
      clearInterval(this.autoScrollTimer);
      this.autoScrollTimer = -1;
    }
    this.autoScrollSpeed = 0;
  }

  private onDragBlockedChange(): void {
    if (this.isDragBlocked()) {
      this.pendingGrab = null;
      this.liftingKey = '';
      this.cancelActiveDrag();
    }
  }

  private cancelActiveDrag(): void {
    this.stopAutoScroll();
    this.pendingGrab = null;
    const drag = this.activeDrag;
    this.activeDrag = null;
    this.liftingKey = '';
    this.draggingKey = '';
    this.dragTranslateY = 0;
    if (drag !== null) {
      drag.cancelled = true;
      this.menuOpen = false;
      const lane = this.laneFor(drag.sectionKey);
      if (lane && (drag.currentIndex !== drag.originIndex || drag.collapsedOwnBlock)) {
        lane.rows.markMoved();
      }
      const needsRefresh = this.pendingUpdate || drag.currentIndex !== drag.originIndex || drag.collapsedOwnBlock;
      this.pendingUpdate = false;
      if (needsRefresh) this.update();
    }
  }

  private syncInput(): void {
    this.input = this.inputBox.current;
    if (this.activeDrag !== null) {
      if (this.activeDrag.hostBacked) {
        const host = this.input.hosts.find((h: HostSummary): boolean => h.id === this.activeDrag?.hostId);
        if (!host || !homeOnline(host)) {
          this.cancelActiveDrag();
          return;
        }
      }
      this.pendingUpdate = true;
      return;
    }
    this.update();
  }

  aboutToAppear(): void {
    this.syncInput();
  }

  aboutToDisappear(): void {
    this.suppressedTapKey = '';
    this.cancelActiveDrag();
  }

  private connection(section: HomeSection, host: HostSummary): string {
    const w = homeWords(this.language);
    if (host.signal === 'reconnecting' || host.signal === 'connecting') return w.reconnecting;
    if (homeOnline(host)) return host.connection === 'direct' ? w.direct : w.relay;
    const ago = relativeTimeText(section.reading?.offlineSince, this.language, this.nowMs);
    return w.offline + (ago ? ' · ' + ago : '');
  }

  private label(data: HomeHeadingData): string {
    return [data.title, data.detail ?? '', data.total ?? '', data.runningText ?? '',
      data.waitingText ?? ''].filter((s: string): boolean => !!s).join(' · ');
  }

  private sectionTitle(group: HomeSection): HomeHeadingData | undefined {
    if (group.kind === 'notice') return undefined;
    const w = homeWords(this.language);
    const host = group.host;
    const reconnecting = host?.signal === 'connecting' || host?.signal === 'reconnecting';
    const data: HomeHeadingData = {
      kind: host ? 'host' : group.kind === 'pinned' ? 'pinned' : 'section',
      title: host?.name ?? (group.kind === 'pinned' ? w.pinned : group.kind === 'bots' ? 'Bots' : w.projects),
      detail: host ? this.connection(group, host) : '', offline: !!host && !homeOnline(host) && !reconnecting,
      reconnecting, collapsed: this.saved(group.key) === 'closed',
      running: group.running, waiting: group.waiting,
      runningText: group.running ? homeRunning(group.running, this.language) : '',
      waitingText: group.waiting ? homeWaiting(group.waiting, this.language) : '',
      addLabel: host && homeCan(host, group.reading, 'sessions.create') ? w.newSession + ' · ' + host.name : '',
    };
    data.accessibilityLabel = this.label(data);
    return data;
  }

  private blockTitle(block: HomeBlock, open: boolean): HomeHeadingData {
    const bot = block.bot;
    const project = block.project?.project;
    const w = homeWords(this.language);
    const title = bot?.name ?? project?.name ?? w.noProject;
    const data: HomeHeadingData = {
      record: block.record?.length, moved: open ? movedNotice(block.record ?? [], this.recordSince, this.language) : [],
      kind: bot ? 'bot' : 'project', title, face: bot ? homeFace(bot) : undefined, agentId: bot?.agentId,
      icon: project?.icon, noProject: !project, collapsed: !open,
      detail: this.input.layout === 'flat' && this.input.hosts.length > 1 ? block.host.name : '',
      running: block.running, waiting: block.waiting,
      runningText: block.running ? homeRunning(block.running, this.language) : '',
      waitingText: block.waiting ? homeWaiting(block.waiting, this.language) : '',
      total: bot ? homeTotal(block.total, true, this.language) : String(block.total),
      addLabel: homeCan(block.host, block.reading, bot ? 'bots.newChat' : 'sessions.create') && !bot?.paused ?
        (bot ? w.newChat : w.newSession) + ' · ' + title : '',
    };
    data.accessibilityLabel = this.label(data);
    return data;
  }

  private card(block: HomeBlock, line: HomeLine, key: string, children: HomeNested[]): HomeCardData {
    const w = homeWords(this.language);
    const s = line.session;
    const summary = s ? this.input.detailBySession?.[s.id] ?? '' : '';
    const ago = relativeTimeText(line.updatedAt, this.language, this.nowMs);
    const state = line.waiting ? (s?.needsYouReason ? sessionReasonText(s.needsYouReason, this.language) : w.approve) : line.running ? w.busy : line.failed ? w.error : s?.lastTurn ? w.done : '';
    const detail = line.waiting ? summary : line.running ? '' : line.failed ? s?.lastTurn?.error : ago;
    const title = line.title || (line.chat?.kind === 'main' ? w.main : w.chat);
    const data: HomeCardData = {
      title, subtitle: state, detail: detail ?? '',
      run: line.running && !line.waiting && !line.batch && !line.node?.task ? homeRun(s, summary, this.language) : undefined,
      agentId: line.agentId, agentName: s?.agentName, channel: line.channel,
      state: line.waiting ? 'wait' : line.running ? 'run' : line.failed ? 'error' : line.fresh ? 'new' : 'read',
      waiting: line.waiting, unread: line.fresh, away: homeAway(block.host),
    };
    this.decorate(block, data, line, key, children);
    if (line.ownerPending) data.detail = [w.ownerPending, data.detail].filter(part => !!part).join(' · ');
    if (block.kind === 'pinned') {
      const host = this.input.hosts.length > 1 ? block.host.name : '';
      const place = [line.pinnedProjectName || w.noProject, host];
      if (data.line) {
        data.line.rest = [data.line.rest].concat(place).filter((part: string): boolean => !!part).join(' · ');
      } else {
        data.detail = place.concat([data.detail ?? '']).filter((part: string): boolean => !!part).join(' · ');
      }
    }
    data.accessibilityLabel = [data.title, homeCardLine(data), data.tag ?? '',
      line.fresh ? w.unread : ''].join(' ');
    return data;
  }

  /** How long ago its computer went out of reach, unless it is there or on its way back. */
  private away(block: HomeBlock): string | undefined {
    return homeAway(block.host) ? relativeTimeText(block.reading?.offlineSince, this.language, this.nowMs) : undefined;
  }

  /** What a conversation says of the workflow it asks to start, or of the last one it started. */
  private sourceLine(line: HomeLine): WorkflowLine | undefined {
    const session = line.session;
    if (!session || line.batch) return undefined;
    const asks = line.waiting > 0 && !!this.input.workflowAsks?.includes(session.id);
    return sourceRowLine(session, this.input.tasks ?? [], asks ? 'asks' : line.waiting || line.running ? 'busy' : 'quiet',
      (at: number): string => relativeTimeText(at, this.language, this.nowMs), this.language);
  }

  private decorate(block: HomeBlock, data: HomeCardData, line: HomeLine, key: string, children: HomeNested[]): void {
    const task = line.node?.task;
    const bot = line.dispatchedBy;
    if (bot && line.batch) {
      data.face = homeFace(bot);
      data.stacked = true;
      const running = line.running ? homeRunning(line.running, this.language) : '';
      const waiting = line.waiting ? homeWaiting(line.waiting, this.language) : '';
      const rest = homeTotal(line.batch, false, this.language);
      data.counts = { running, waiting, rest };
      data.subtitle = [running, waiting, rest].filter((part: string): boolean => !!part).join(' · ');
      data.detail = '';
      data.expanded = children.length > 0 && this.expanded.has(key);
      return;
    } else if (bot) {
      data.badge = homeFace(bot);
    }
    if (task) {
      workflowCard(data, task, this.away(block), relativeTimeText(task.endedAt ?? task.updatedAt, this.language, this.nowMs),
        children.length > 0, this.language);
      data.expanded = data.unfold !== undefined && this.expanded.has(key);
      return;
    }
    data.line = this.sourceLine(line);
    if (children.length) {
      const kind = line.members?.length ? 'member' : line.node?.children.length ? 'session' : 'agent';
      data.tag = homeChildren(children.length, this.language, kind);
      const waiting = children.filter((child: HomeNested): boolean => child.waiting).length;
      const running = children.filter((child: HomeNested): boolean => child.running).length;
      if ((waiting && !line.node?.ownWaits) || (running && !line.waiting && line.session?.phase !== 'running')) {
        data.subtitle = homeChildren(waiting || running, this.language, kind, waiting ? 'wait' : 'run');
        data.detail = '';
        data.run = undefined;
        data.line = undefined;
      }
    }
    data.expanded = children.length > 0 && this.expanded.has(key);
  }

  private showChildren(row: HomeRow): void {
    this.moveRows((): void => {
      if (this.expanded.has(row.key)) this.expanded.delete(row.key);
      else this.expanded.add(row.key);
      this.update();
    });
  }

  private openChild(row: HomeRow, child: HomeNested): void {
    const live = this.currentRow(row);
    const target = live.children?.find((item: HomeNested): boolean => item.key === child.key) ?? child;
    if (target.member && live.line?.session) this.onOpenSwarm(live.line.session.id, target.member);
    else if (target.sessionId) this.onOpenSession(live.block.host.id, target.sessionId);
  }

  private childStatus(child: HomeNested): string {
    const w = homeWords(this.language);
    if (child.step?.state === 'error' || child.session?.phase === 'error') return w.error;
    if (child.step?.state === 'not_reached') return w.notReached;
    if (child.waiting) return w.approve;
    if (child.running) return w.busy;
    if (child.done) return w.done;
    if (child.step?.state === 'waiting') return homeNewSessionStrings(this.language).botPeekQueued;
    return relativeTimeText(child.session?.updatedAt, this.language, this.nowMs);
  }

  private moreTail(block: HomeBlock, choice: HomeSelection, info: HomeMore, lead: number): HomeRow {
    const w = homeWords(this.language);
    const loading = !!block.bot && this.loadingBotKeys.includes(block.key);
    const onlyShorten = info.more <= 0 && !info.all && info.canShorten && !loading;
    const status = info.more > 0 && !info.all ? homeTailStatus(info.waiting, info.running, info.fresh, this.language) : undefined;
    const label = loading ? botListWords(this.language).loadingMore :
      info.all && info.more === 0 ? homeShowLess(this.language) : homeShowMore(info.more, this.language);
    const statusText = status?.text ?? '';
    const more: HomeMoreTailView = {
      more: info.more,
      all: info.all,
      loading,
      label,
      status: statusText,
      statusUrgent: status?.urgent ?? false,
      allText: homeAllWord(this.language),
      allLabel: homeAll(info.total, info.kind === 'chats', this.language),
      canShorten: info.canShorten,
      shortened: info.shortened,
      toggleLabel: info.shortened ? w.more : w.less,
      onlyShorten,
      accessibilityLabel: statusText.length > 0 && !loading ? label + ' · ' + statusText : label,
    };
    return { key: 'tail:' + block.key, block, more, mode: choice.mode, hiddenCount: choice.hidden.length, lead };
  }

  private sentTail(block: HomeBlock, choice: HomeSelection, info: HomeSentRow, lead: number): HomeRow {
    const label = homeSent(info.total, this.language);
    const status = homeTailStatus(info.waiting, info.running, info.fresh, this.language);
    const statusText = status?.text ?? '';
    const sent: HomeSentTailView = {
      label,
      status: statusText,
      statusUrgent: status?.urgent ?? false,
      accessibilityLabel: statusText.length > 0 ? label + ' · ' + statusText : label,
    };
    return { key: 'sent:' + block.key, block, sent, mode: choice.mode, lead };
  }

  private openAll(row: HomeRow): void {
    const live = this.currentRow(row);
    const block = live.block;
    if (block.bot) {
      this.onOpenBotChats(block.host.id, block.bot.id, live.sent !== undefined ? 'sent' : 'chats');
    } else {
      this.onOpenProjectList(block.host.id, block.project?.project?.path ?? null);
    }
  }

  private expandOrCollapse(row: HomeRow): void {
    const live = this.currentRow(row);
    const more = live.more;
    if (!more || more.loading) return;
    if (more.all && more.more === 0) {
      this.setAll(live.block.key, false);
      return;
    }
    const hadLocalHidden = (live.hiddenCount ?? 0) > 0;
    if (hadLocalHidden || live.mode === 'short' || !live.block.bot) {
      this.setAll(live.block.key, true);
    } else {
      this.expandedAll.set(live.block.key, true);
      this.onWriteAll(live.block.key, true);
    }
    if (live.block.bot) {
      this.onExpandMore(live.block.key, live.block.host.id, live.block.bot.id, hadLocalHidden);
    }
  }

  private rows(section: HomeSection): HomeRow[] {
    const rows: HomeRow[] = [];
    if (this.saved(section.key) === 'closed') return rows;
    for (const block of section.blocks) {
      const choice = homeSelection(block, this.saved(block.key), this.maxCount, this.shortCount, this.isAll(block.key));
      const open = choice.mode !== 'closed' && choice.mode !== 'closedShort';
      if (block.kind !== 'pinned') {
        const heading = this.blockTitle(block, open);
        const previous = rows[rows.length - 1]?.heading;
        if (heading.kind === 'project' && heading.collapsed && previous?.kind === 'project' && previous.collapsed) {
          previous.joinBelow = true;
          heading.joinAbove = true;
        }
        rows.push({ key: block.key, block, heading, mode: choice.mode, actions: blockActions(block) });
      }
      if (open) {
        let lead = 0;
        for (const line of choice.visible) {
          const key = JSON.stringify([block.key, line.key]);
          const isBatch = !!(line.batch && line.batchItems?.length);
          const batchAll = isBatch && this.batchExpandedAll.has(key);
          const children = isBatch ? batchNested(line, batchAll) : homeNested(line);
          const batchRemaining = isBatch && !batchAll ? Math.max(0, (line.batchItems?.length ?? 0) - children.length) : 0;
          const card = this.card(block, line, key, children);
          rows.push({ key, block, line, card, children, batchAll, batchRemaining, actions: lineActions(block, line) });
          lead += (this.heights.get(key) ?? (card.stacked ? 78 : 66)) + 8;
        }
        const more = homeMore(block, choice);
        if (more) {
          rows.push(this.moreTail(block, choice, more, lead));
        }
        const sent = homeSentRow(block, choice);
        if (sent) {
          rows.push(this.sentTail(block, choice, sent, lead));
        }
      }
    }
    this.markDraggable(rows);
    return rows;
  }

  private isPersonalBotBlock(block: HomeBlock): boolean {
    return !!block.bot && !!block.host.personalAgentSupported && block.reading?.personalBotId === block.bot.id;
  }

  private markDraggable(rows: HomeRow[]): void {
    const groups = new Map<string, HomeRow[]>();
    const useHostOrder = this.input.layout !== 'flat' || this.input.hosts.length === 1;
    const add = (groupKey: string, row: HomeRow): void => {
      const list = groups.get(groupKey) ?? [];
      list.push(row);
      groups.set(groupKey, list);
    };

    for (const row of rows) {
      row.draggable = false;
      if (row.block.kind === 'pinned') continue;
      if (row.line) {
        if (row.block.kind === 'project') {
          if (row.block.project?.project?.archivedAt === undefined &&
            row.block.sessionSort !== undefined &&
            homeCan(row.block.host, row.block.reading, 'projects.setSessionSort')) {
            add('pl:' + row.block.key, row);
          }
        } else if (row.block.kind === 'bot') {
          if (row.line.key !== row.block.lines[0]?.key) {
            add('bc:' + row.block.key, row);
          }
        }
      } else if (row.heading) {
        if (row.block.kind === 'bot' && row.block.bot) {
          if (!this.isPersonalBotBlock(row.block) && homeCan(row.block.host, row.block.reading, 'bots.setOrder')) {
            add('bh:' + row.block.host.id + '/' + (row.block.pinnedBot ? '1' : '0'), row);
          }
        } else if (row.block.kind === 'project' && row.block.project?.project && this.input.sort === 'custom') {
          const p = row.block.project.project;
          if (p.archivedAt === undefined) {
            const pinned = p.pinnedAt !== undefined;
            const allowed = !useHostOrder || (pinned
              ? homeCan(row.block.host, row.block.reading, 'projects.setPinnedOrder')
              : (p.movable && homeCan(row.block.host, row.block.reading, 'projects.move')));
            if (allowed) {
              add('ph:' + (useHostOrder ? row.block.host.id : '*') + '/' + (pinned ? '1' : '0'), row);
            }
          }
        }
      }
    }

    groups.forEach((group: HomeRow[]): void => {
      if (group.length < 2) return;
      for (let i = 0; i < group.length; i++) {
        group[i].draggable = true;
      }
    });
  }

  private projectFollows(block: HomeBlock): Record<string, string> {
    const follows: Record<string, string> = {};
    if (block.kind !== 'project' || block.sessionSort === 'custom') return follows;
    const pairs = workflowPairs(block.lines);
    for (const line of pairs.rest) {
      const leadId = line.orderId ?? line.key;
      for (const run of pairs.runs(line)) follows[run.orderId ?? run.key] = leadId;
    }
    return follows;
  }

  private readingJson(reading: HomeReading | undefined, cache?: Map<HomeReading, string>): string {
    if (reading === undefined) return 'null';
    if (cache) {
      const cached = cache.get(reading);
      if (cached !== undefined) return cached;
    }
    const text = JSON.stringify(reading);
    if (cache) cache.set(reading, text);
    return text;
  }

  private computeRowKey(row: HomeRow, readingCache?: Map<HomeReading, string>): string {
    const head = JSON.stringify([
      row.heading, row.card, row.actions, row.card?.expanded ? row.children : undefined, row.mode, row.more,
      row.sent, row.draggable, row.batchAll, row.batchRemaining, row.block.drilldown,
    ]);
    const tail = JSON.stringify([
      row.block.host.connection, row.block.project?.project?.path,
      row.hiddenCount, row.line?.hostId, row.line?.bot?.id, row.line?.chat?.id, row.line?.batch,
      row.line?.dispatchedBy?.hostId, row.line?.dispatchedBy?.id, row.line?.session?.id, row.line?.node?.task?.id,
    ]);
    return row.key + head.slice(0, -1) + ',' + this.readingJson(row.block.reading, readingCache) + ',' + tail.slice(1);
  }

  private rowKey(row: HomeRow): string {
    return row.renderKey ?? this.computeRowKey(row);
  }

  private laneFor(sectionKey: string): HomeLane | undefined {
    return this.lanes.find((lane: HomeLane): boolean => lane.section.key === sectionKey);
  }

  private sectionFor(sectionKey: string): HomeSection | undefined {
    return this.laneFor(sectionKey)?.section;
  }

  private laneHeading(sectionKey: string): HomeHeadingData | undefined {
    return this.laneFor(sectionKey)?.heading;
  }

  private isHostHeading(sectionKey: string): boolean {
    return this.laneHeading(sectionKey)?.kind === 'host';
  }

  private currentRow(row: HomeRow): HomeRow {
    for (const lane of this.lanes) {
      const live = lane.rows.byKey(row.key);
      if (live) return live;
    }
    return row;
  }

  update(): void {
    if (this.activeDrag !== null) {
      this.pendingUpdate = true;
      return;
    }
    this.view = homeView(this.input);
    const lanes: HomeLane[] = [];
    const next = new Map<string, string[]>();
    const activeSections = new Set<string>();
    const readingCache = new Map<HomeReading, string>();
    for (const section of this.view.sections) {
      activeSections.add(section.key);
      for (const block of section.blocks) {
        const sortKind = block.manualOrder ? 'custom' : (block.sessionSort ?? block.project?.project?.sessionSort ?? 'activity');
        const orderKey = block.key + '/' + sortKind;
        retainHomeOrder(block, this.lastOrder.get(orderKey) ?? []);
        next.set(orderKey, block.lines.map((line: HomeLine): string => line.key));
      }
      const heading = this.sectionTitle(section);
      let rows = this.rowsBySection.get(section.key);
      if (!rows) {
        rows = new HomeRows();
        this.rowsBySection.set(section.key, rows);
      }
      const nextRows = this.rows(section);
      // Keep group identity stable across count, status, and connection updates so rows are not torn down.
      const key = JSON.stringify([section.key, heading !== undefined, heading?.kind ?? '', this.language]);
      const nextKeys = nextRows.map((row: HomeRow): string => {
        if (row.more || row.sent) this.tailLeads.set(row.key, row.lead ?? 0);
        const rowKey = this.computeRowKey(row, readingCache);
        row.renderKey = rowKey;
        return rowKey;
      });
      rows.replace(nextRows, nextKeys);
      lanes.push({ key, section, heading, rows });
    }
    this.rowsBySection.forEach((rows: HomeRows, sectionKey: string): void => {
      if (!activeSections.has(sectionKey) && rows.totalCount() > 0) rows.replace([], []);
    });
    this.lastOrder = next;
    this.lanes = lanes;
  }

  private headerTap(sectionKey: string): void {
    const section = this.sectionFor(sectionKey);
    if (!section) return;
    this.setMode(section.key, this.saved(section.key) === 'closed' ? 'full' : 'closed');
  }

  private addInSection(sectionKey: string): void {
    const section = this.sectionFor(sectionKey);
    if (!section) return;
    this.onNewSession(section.host?.id ?? '', null);
  }

  private headingTap(block: HomeBlock, mode: HomeMode): void {
    if (block.drilldown) {
      this.onOpenProjectList(block.host.id, block.project?.project?.path ?? null);
      return;
    }
    this.setMode(block.key, toggleHomeMode(mode));
  }

  private toggle(row: HomeRow): void {
    const live = this.currentRow(row);
    this.expandedAll.set(live.block.key, false);
    this.onWriteAll(live.block.key, false);
    this.setMode(live.block.key, live.mode === 'short' ? 'full' : 'short');
  }

  private add(block: HomeBlock): void {
    if (block.bot) this.onNewChat(block.host.id, block.bot.id);
    else this.onNewSession(block.host.id, block.project?.project?.path ?? null);
  }

  private openBatchAll(row: HomeRow): void {
    const live = this.currentRow(row);
    const line = live.line;
    const block = live.block;
    if (!line?.batch || !line.dispatchedBy || !block.project?.project) return;
    const owner = line.dispatchedBy;
    const path = block.project.project.path;
    if (owner.hostId === block.host.id) this.onOpenBotWork(block.host.id, owner.id, path);
    else this.onOpenBotWork(block.host.id, owner.id, path, owner.hostId);
  }

  private toggleBatchAll(row: HomeRow): void {
    const live = this.currentRow(row);
    this.moveRows((): void => {
      if (this.batchExpandedAll.has(live.key)) this.batchExpandedAll.delete(live.key);
      else this.batchExpandedAll.add(live.key);
      this.update();
    });
  }

  private openLine(block: HomeBlock, line: HomeLine, rowKey?: string): void {
    if (line.batch) {
      const key = rowKey ?? JSON.stringify([block.key, line.key]);
      this.moveRows((): void => {
        if (this.expanded.has(key)) {
          this.expanded.delete(key);
          this.batchExpandedAll.delete(key);
        } else {
          this.expanded.add(key);
        }
        this.update();
      });
      return;
    }
    if (line.bot && line.chat) this.onOpenChat(line.hostId, line.bot.id, line.chat.id);
    else if (line.node?.task) this.onOpenTask(line.hostId, line.node.task.id);
    else if (line.session) this.onOpenSession(line.hostId, line.session.id);
  }

  private shortLabel(action: HomeAction): string {
    const w = homeWords(this.language);
    if (action === 'unread') return w.unread;
    if (action === 'read' || action === 'allRead') return w.read;
    if (action === 'delete') return w.remove;
    if (action === 'archive' || action === 'archiveAll') return w.archive;
    return action === 'pin' ? w.pin : w.unpin;
  }

  private labelFor(action: HomeAction): string {
    const h = homeNewSessionStrings(this.language);
    const p = projectStrings(this.language);
    const w = homeWords(this.language);
    switch (action) {
      case 'onlyHost': return w.onlyHost;
      case 'computerSettings': return p.manageComputers;
      case 'reorder': return p.editOrder;
      case 'display': return w.display;
      case 'retry': return w.retry;
      case 'newBot': return p.newBot;
      case 'bots': return 'Bots';
      case 'idleBots': return w.idleBots;
      case 'openBot': return p.openBot;
      case 'newChat': return p.newChat;
      case 'botTasks': return p.tasks;
      case 'botSettings': return p.botSettings;
      case 'personal': return personalAgentCopy(this.language).setAsPersonalAction;
      case 'unsetPersonal': return personalAgentCopy(this.language).unsetPersonalAction;
      case 'pause': return p.pause;
      case 'resume': return p.resume;
      case 'openProject': return h.openProject;
      case 'newSession': return p.newSession;
      case 'allRead': return p.markAllAsRead;
      case 'pinProject': return h.pinProject;
      case 'unpinProject': return h.unpinProject;
      case 'editProject': return h.editProjectEllipsis;
      case 'worktree': return p.worktreeSettingsEllipsis;
      case 'archived': return p.archivedSessions;
      case 'import': return p.importSessionsEllipsis;
      case 'files': return p.files;
      case 'changes': return p.changes;
      case 'artifacts': return p.artifacts;
      case 'archiveProject': return h.archiveProjectEllipsis;
      case 'removeProject': return p.removeProjectEllipsis;
      case 'stop': return h.stopAction;
      case 'pin': return h.pinAction;
      case 'unpin': return h.unpinAction;
      case 'read': return h.markAsReadAction;
      case 'unread': return h.markAsUnreadAction;
      case 'rename': return h.renameEllipsis;
      case 'mute': return h.muteNotifications;
      case 'unmute': return h.unmuteNotifications;
      case 'fork': return h.forkAction;
      case 'subSession': return h.newSubSessionAction;
      case 'pullRequest': return w.pullRequest;
      case 'copyResume': return h.copyResumeCommand;
      case 'archiveAll': return h.archiveAllAction;
      case 'archiveOnly': return h.archiveOnlyThisAction;
      case 'delete': return p.deleteAction;
      case 'mainChat': return w.mainChat;
      case 'moveUp': return p.moveUp;
      case 'moveDown': return p.moveDown;
      default: return h.archiveAction;
    }
  }

  private act(target: HomeTarget, action: HomeAction): void {
    this.list.closeAllSwipeActions();
    if (action === 'archive' || action === 'archiveOnly' || action === 'archiveAll') {
      this.onArchive(target, action, (): void => this.onRestore(target, action));
    } else if (action === 'delete') {
      this.onConfirmDelete(target, (): void => this.onDelete(target));
    } else if (action === 'newChat' && target.botId) {
      this.onNewChat(target.hostId, target.botId);
    } else if (action === 'openProject') {
      this.onOpenProjectList(target.hostId, target.path);
    } else if (action === 'newSession') {
      this.onNewSession(target.hostId, target.path);
    } else if (action === 'retry') {
      this.onRetry(target.hostId);
    } else if (action === 'display') {
      this.onDisplayOptions();
    } else {
      this.onAction(target, action);
    }
  }

  private showMenu(id: string, target: HomeTarget, actions: HomeAction[], rowKey?: string): void {
    if (!actions.length) return;
    if (this.menuOpen && this.anchor.id === id) return;
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('home-stage');
    const item = utils.getRectangleById(id);
    if (!stage.size.width || !item.size.width) return;
    this.anchor = {
      id, x: ui.px2vp(item.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(item.windowOffset.y - stage.windowOffset.y), width: ui.px2vp(item.size.width),
      height: ui.px2vp(item.size.height), hostWidth: ui.px2vp(stage.size.width),
      hostHeight: ui.px2vp(stage.size.height), prefer: 'down', end: true,
    };
    this.commands = actions.map((action: HomeAction): PopEntry => {
      const entry = PopEntry.row(this.labelFor(action), '', (): void => {
        if ((action === 'moveUp' || action === 'moveDown') && rowKey !== undefined) {
          this.nudgeRow(rowKey, action === 'moveUp' ? -1 : 1);
        } else {
          this.act(target, action);
        }
      });
      if (action === 'delete' || action === 'removeProject') entry.dangerous();
      return entry;
    });
    this.menuOpen = true;
  }

  private draggablePeers(rows: HomeRow[], row: HomeRow): HomeRow[] {
    if (!row.draggable) return [];
    if (row.line && row.block.kind === 'project') {
      return rows.filter((r: HomeRow): boolean => r.draggable === true && r.line !== undefined && r.block.key === row.block.key);
    }
    if (row.line && row.block.kind === 'bot') {
      return rows.filter((r: HomeRow): boolean => r.draggable === true && r.line !== undefined && r.block.key === row.block.key);
    }
    if (row.heading && row.block.kind === 'bot') {
      return rows.filter((r: HomeRow): boolean => r.draggable === true && r.heading !== undefined &&
        r.block.kind === 'bot' && r.block.host.id === row.block.host.id &&
        (!!r.block.pinnedBot === !!row.block.pinnedBot));
    }
    if (row.heading && row.block.project?.project) {
      const useHostOrder = this.input.layout !== 'flat' || this.input.hosts.length === 1;
      const pinned = row.block.project.project.pinnedAt !== undefined;
      return rows.filter((r: HomeRow): boolean => r.draggable === true && r.heading !== undefined &&
        !!r.block.project?.project && (r.block.project.project.pinnedAt !== undefined) === pinned &&
        (!useHostOrder || r.block.host.id === row.block.host.id));
    }
    return [];
  }

  private rowMoveAvailability(row: HomeRow): RowMoveAvailability {
    if (!row.draggable) return { up: false, down: false };
    for (const lane of this.lanes) {
      const rows = lane.rows.snapshot();
      const found = rows.find((r: HomeRow): boolean => r.key === row.key);
      if (!found) continue;
      const peers = this.draggablePeers(rows, found);
      const pos = peers.indexOf(found);
      if (pos < 0) return { up: false, down: false };
      if (found.line && found.block.kind === 'project') {
        const peerIds = peers.map((r: HomeRow): string => r.line!.orderId ?? r.line!.key);
        const follows = this.projectFollows(found.block);
        const id = peerIds[pos];
        return {
          up: nudgeTargetIndex(peerIds, follows, id, -1) >= 0,
          down: nudgeTargetIndex(peerIds, follows, id, 1) >= 0,
        };
      }
      return { up: pos > 0, down: pos + 1 < peers.length };
    }
    return { up: false, down: false };
  }

  private menuActionsFor(live: HomeRow): HomeAction[] {
    const actions = (live.actions ?? []).slice();
    if (live.draggable) {
      const move = this.rowMoveAvailability(live);
      if (move.up) actions.push('moveUp');
      if (move.down) actions.push('moveDown');
    }
    return actions;
  }

  private nudgeRow(rowKey: string, delta: number): boolean {
    if (this.isDragBlocked()) return false;
    for (const lane of this.lanes) {
      const beforeRows = lane.rows.snapshot();
      const row = beforeRows.find((r: HomeRow): boolean => r.key === rowKey);
      if (!row || !row.draggable) continue;
      const peers = this.draggablePeers(beforeRows, row);
      const pos = peers.indexOf(row);
      if (pos < 0) return false;
      let targetIdx = pos + delta;
      if (row.line && row.block.kind === 'project') {
        const peerIds = peers.map((r: HomeRow): string => r.line!.orderId ?? r.line!.key);
        const movedId = row.line.orderId ?? row.line.key;
        targetIdx = nudgeTargetIndex(peerIds, this.projectFollows(row.block), movedId, delta < 0 ? -1 : 1);
      }
      const target = targetIdx >= 0 && targetIdx < peers.length ? peers[targetIdx] : undefined;
      if (!target) return false;
      const from = beforeRows.indexOf(row);
      const to = beforeRows.indexOf(target);
      if (from < 0 || to < 0 || from === to) return false;
      lane.rows.markMoved();
      const dispatched = this.moveRowsList(beforeRows, from, to);
      if (dispatched) this.triggerHaptic('haptic.effect.soft');
      return dispatched;
    }
    return false;
  }

  private handleRowKey(row: HomeRow, event: KeyEvent): boolean {
    if (event.type !== KeyType.Down) return false;
    let alt = false;
    try {
      alt = event.getModifierKeyState !== undefined && event.getModifierKeyState(['Alt']);
    } catch {
      alt = false;
    }
    if (!alt) return false;
    const live = this.currentRow(row);
    if (!live.draggable) return false;
    const move = this.rowMoveAvailability(live);
    if (event.keyCode === KeyCode.KEYCODE_DPAD_UP && move.up) {
      return this.nudgeRow(live.key, -1);
    }
    if (event.keyCode === KeyCode.KEYCODE_DPAD_DOWN && move.down) {
      return this.nudgeRow(live.key, 1);
    }
    return false;
  }

  private liveBlock(key: string): HomeBlock | undefined {
    const sections = this.view?.sections;
    if (!sections) return undefined;
    for (const section of sections) {
      const found = section.blocks.find((block: HomeBlock): boolean => block.key === key);
      if (found) return found;
    }
    return undefined;
  }

  private rowHeightEstimate(row: HomeRow): number {
    const gap = row.heading && (!row.heading.collapsed || row.heading.joinBelow) ? 0 : 8;
    const measured = this.heights.get(row.key);
    if (measured !== undefined && measured > 0) return measured + gap;
    if (row.heading) return (row.heading.kind === 'bot' ? 44 : 40) + gap;
    if (row.more) return 44 - 5 + gap;
    if (row.sent) return 44 + gap;
    return (row.card?.stacked ? 78 : 66) + gap;
  }

  private currentScrollY(): number {
    try {
      const offset = this.list.currentOffset();
      return offset && typeof offset.yOffset === 'number' && offset.yOffset > 0 ? offset.yOffset : 0;
    } catch {
      return 0;
    }
  }

  private fingerGlobalY(event: GestureEvent): number | undefined {
    const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
    if (finger !== undefined && typeof finger.globalY === 'number' && Number.isFinite(finger.globalY)) {
      return finger.globalY;
    }
    return undefined;
  }

  private fingerLocalY(event: GestureEvent): number | undefined {
    const finger = event.fingerList && event.fingerList.length > 0 ? event.fingerList[0] : undefined;
    if (finger !== undefined && typeof finger.localY === 'number' && Number.isFinite(finger.localY)) {
      return finger.localY;
    }
    return undefined;
  }

  private rowWindowTopVp(rowKey: string): number | undefined {
    try {
      const ui = this.getUIContext();
      const rect = ui.getComponentUtils().getRectangleById('row-' + rowKey);
      if (rect && rect.size && rect.size.height > 0 && rect.windowOffset) {
        return ui.px2vp(rect.windowOffset.y);
      }
    } catch {
      // Geometry may be unavailable in headless tests.
    }
    return undefined;
  }

  private findLaneForRow(rowKey: string): HomeLane | undefined {
    for (const lane of this.lanes) {
      if (lane.rows.indexOf(rowKey) >= 0) return lane;
    }
    return undefined;
  }

  // When dragging a heading, collapse only its own expanded body rows directly below it
  // (never collapsing other blocks above it, so the dragged heading never shifts).
  private collapseOwnBlockForDrag(lane: HomeLane, headingRow: HomeRow): boolean {
    const rows = lane.rows.snapshot();
    const desc: number[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].block.key === headingRow.block.key && !rows[i].heading) desc.push(i);
    }
    if (desc.length === 0) return false;
    lane.rows.removeIndices(desc);
    return true;
  }

  private onRowTouchDown(): void {
    this.suppressedTapKey = '';
  }

  private consumeSuppressedTap(rowKey: string): boolean {
    if (this.suppressedTapKey === rowKey) {
      this.suppressedTapKey = '';
      return true;
    }
    return false;
  }

  private onRowDragLongPress(row: HomeRow, event: GestureEvent): void {
    if (this.isDragBlocked()) return;
    this.list.closeAllSwipeActions();
    const live = this.currentRow(row);
    if (!live.draggable) {
      this.rowMenu(live);
      return;
    }
    this.suppressedTapKey = live.key;
    const fingerY = this.fingerGlobalY(event);
    const rectTop = this.rowWindowTopVp(live.key);
    const localY = this.fingerLocalY(event);
    const grabOffsetY = fingerY !== undefined && rectTop !== undefined
      ? fingerY - rectTop
      : (localY !== undefined ? localY : this.rowHeightEstimate(live) / 2);
    this.pendingGrab = { rowKey: live.key, grabOffsetY, fingerY: fingerY ?? 0 };
    this.liftingKey = live.key;
    this.triggerHaptic('haptic.effect.sharp');
    this.rowMenu(live);
  }

  private onRowDragLongPressEnd(row: HomeRow): void {
    if (this.activeDrag === null && this.liftingKey === this.currentRow(row).key) {
      this.liftingKey = '';
    }
  }

  private onRowDragStart(row: HomeRow, event: GestureEvent): void {
    this.menuOpen = false;
    this.liftingKey = '';
    this.suppressedTapKey = '';
    this.stopAutoScroll();
    if (this.isDragBlocked()) {
      this.pendingGrab = null;
      return;
    }
    const live = this.currentRow(row);
    if (!live.draggable) {
      this.pendingGrab = null;
      return;
    }
    const lane = this.findLaneForRow(live.key);
    if (!lane) {
      this.pendingGrab = null;
      return;
    }
    const rectTop = this.rowWindowTopVp(live.key);
    const collapsedOwnBlock = live.heading !== undefined ? this.collapseOwnBlockForDrag(lane, live) : false;
    const originalRows = lane.rows.snapshot();
    const originIndex = originalRows.findIndex((r: HomeRow): boolean => r.key === live.key);
    if (originIndex < 0) {
      this.pendingGrab = null;
      if (collapsedOwnBlock) this.update();
      return;
    }
    const peers = this.draggablePeers(originalRows, originalRows[originIndex]);
    if (peers.length < 2) {
      this.pendingGrab = null;
      if (collapsedOwnBlock) this.update();
      return;
    }
    const minIndex = originalRows.indexOf(peers[0]);
    const maxIndex = originalRows.indexOf(peers[peers.length - 1]);
    const heights = originalRows.map((r: HomeRow): number => this.rowHeightEstimate(r));
    const grab = this.pendingGrab !== null && this.pendingGrab.rowKey === live.key ? this.pendingGrab : null;
    this.pendingGrab = null;
    const fingerY = this.fingerGlobalY(event) ?? grab?.fingerY ?? 0;
    const localY = this.fingerLocalY(event);
    const grabOffsetY = grab !== null
      ? grab.grabOffsetY
      : (rectTop !== undefined ? fingerY - rectTop : (localY !== undefined ? localY : heights[originIndex] / 2));
    const originRectTop = rectTop !== undefined ? rectTop : (grab !== null ? grab.fingerY : fingerY) - grabOffsetY;
    let originContentTop = 0;
    for (let i = 0; i < originIndex; i++) originContentTop += heights[i];
    const laneOriginWindowY = originRectTop - originContentTop + this.currentScrollY();
    const hostBacked = !(live.line && live.block.kind === 'bot');
    this.draggingKey = live.key;
    this.dragTranslateY = 0;
    this.activeDrag = {
      sectionKey: lane.section.key,
      rowKey: live.key,
      hostId: live.block.host.id,
      hostBacked,
      originalRows,
      originIndex,
      currentIndex: originIndex,
      heights,
      minIndex,
      maxIndex,
      laneOriginWindowY,
      grabOffsetY,
      lastFingerY: fingerY,
      collapsedOwnBlock,
      cancelled: false,
    };
    this.triggerHaptic('haptic.effect.sharp');
    this.updateCustomDragPosition(fingerY);
  }

  private updateCustomDragPosition(fingerY: number): void {
    const drag = this.activeDrag;
    if (drag === null || drag.cancelled) return;
    const lane = this.laneFor(drag.sectionKey);
    if (!lane) return;
    const step = computeCustomDragStep(
      drag.heights,
      drag.currentIndex,
      drag.laneOriginWindowY,
      this.currentScrollY(),
      fingerY,
      drag.grabOffsetY,
      drag.minIndex,
      drag.maxIndex,
    );
    if (step.index !== drag.currentIndex) {
      lane.rows.moveVisual(drag.currentIndex, step.index);
      drag.currentIndex = step.index;
      drag.heights = step.heights;
      this.triggerHaptic('haptic.effect.soft');
    }
    this.dragTranslateY = step.translateY;
  }

  private dragSlotWindowTop(drag: ActiveHomeDrag, index: number): number {
    let offset = 0;
    for (let i = 0; i < index && i < drag.heights.length; i++) offset += drag.heights[i];
    return drag.laneOriginWindowY + offset - this.currentScrollY();
  }

  private stickyHeaderHeight(sectionKey: string): number {
    const heading = this.laneHeading(sectionKey);
    if (heading === undefined) return 0;
    try {
      const ui = this.getUIContext();
      const rect = ui.getComponentUtils().getRectangleById('section-' + sectionKey);
      if (rect && rect.size && rect.size.height > 0) {
        return ui.px2vp(rect.size.height);
      }
    } catch {
      // Fall back to heading minHeight when component bounds are unavailable.
    }
    return heading.kind === 'host' ? 50 : 44;
  }

  private autoScrollSpeedFor(drag: ActiveHomeDrag, fingerY: number): number {
    let listTop = 0;
    let listBottom = 0;
    try {
      const ui = this.getUIContext();
      const rect = ui.getComponentUtils().getRectangleById('home-list');
      if (rect && rect.size && rect.size.height > 0 && rect.windowOffset) {
        listTop = ui.px2vp(rect.windowOffset.y);
        listBottom = listTop + ui.px2vp(rect.size.height);
      }
    } catch {
      listTop = 0;
      listBottom = 0;
    }
    const viewBottom = Math.max(listTop, listBottom - Math.max(0, this.bottomInset));
    const speed = computeDragAutoScrollDelta(fingerY, listTop, viewBottom);
    if (speed === 0) return 0;
    const stopTop = speed < 0
      ? Math.min(viewBottom, listTop + this.stickyHeaderHeight(drag.sectionKey))
      : listTop;
    const slotTop = this.dragSlotWindowTop(drag, drag.currentIndex);
    const slotHeight = drag.heights[drag.currentIndex] ?? 0;
    if (shouldStopDragAutoScroll(speed, drag.currentIndex, drag.minIndex, drag.maxIndex,
      slotTop, slotHeight, stopTop, viewBottom)) {
      return 0;
    }
    return speed;
  }

  private updateAutoScroll(fingerY: number): void {
    const active = this.activeDrag;
    if (active === null || active.cancelled) {
      this.stopAutoScroll();
      return;
    }
    const speed = this.autoScrollSpeedFor(active, fingerY);
    this.autoScrollSpeed = speed;
    if (speed === 0) {
      this.stopAutoScroll();
      return;
    }
    if (this.autoScrollTimer < 0) {
      this.autoScrollTimer = setInterval((): void => {
        const drag = this.activeDrag;
        if (drag === null || drag.cancelled || this.isDragBlocked()) {
          this.stopAutoScroll();
          return;
        }
        const nextSpeed = this.autoScrollSpeedFor(drag, drag.lastFingerY);
        this.autoScrollSpeed = nextSpeed;
        if (nextSpeed === 0) {
          this.stopAutoScroll();
          return;
        }
        try {
          this.list.scrollBy(0, nextSpeed);
        } catch {
          try {
            this.list.scrollTo({ xOffset: 0, yOffset: Math.max(0, this.currentScrollY() + nextSpeed) });
          } catch {
            // Headless scroller without scrollBy/scrollTo.
          }
        }
        this.updateCustomDragPosition(drag.lastFingerY);
        const afterSpeed = this.autoScrollSpeedFor(drag, drag.lastFingerY);
        this.autoScrollSpeed = afterSpeed;
        if (afterSpeed === 0) this.stopAutoScroll();
      }, 16);
    }
  }

  private onRowDragUpdate(event: GestureEvent): void {
    const drag = this.activeDrag;
    if (drag === null || drag.cancelled) return;
    if (this.isDragBlocked()) {
      this.cancelActiveDrag();
      return;
    }
    const fingerY = this.fingerGlobalY(event);
    if (fingerY === undefined) return;
    drag.lastFingerY = fingerY;
    this.updateCustomDragPosition(fingerY);
    this.updateAutoScroll(fingerY);
  }

  private onRowDragEnd(event: GestureEvent): void {
    this.stopAutoScroll();
    this.pendingGrab = null;
    const drag = this.activeDrag;
    if (drag === null) {
      this.liftingKey = '';
      return;
    }
    if (drag.cancelled || this.isDragBlocked()) {
      this.cancelActiveDrag();
      return;
    }
    const fingerY = this.fingerGlobalY(event);
    if (fingerY !== undefined) {
      drag.lastFingerY = fingerY;
      this.updateCustomDragPosition(fingerY);
    }
    const sectionKey = drag.sectionKey;
    const originalRows = drag.originalRows;
    const from = drag.originIndex;
    const to = drag.currentIndex;
    const collapsedOwnBlock = drag.collapsedOwnBlock;
    this.activeDrag = null;
    this.liftingKey = '';
    this.draggingKey = '';
    this.dragTranslateY = 0;
    this.triggerHaptic('haptic.effect.soft');
    const lane = this.laneFor(sectionKey);
    if (lane && (from !== to || collapsedOwnBlock || this.pendingUpdate)) lane.rows.markMoved();
    if (this.pendingUpdate || collapsedOwnBlock) {
      this.pendingUpdate = false;
      this.update();
    }
    const dispatched = from !== to && this.moveRowsList(originalRows, from, to);
    if (!dispatched && from !== to) {
      // Snap visual order back cleanly when dropped without a valid move or rejected.
      const current = this.laneFor(sectionKey);
      if (current) current.rows.markMoved();
      this.update();
    }
  }

  private onRowDragCancel(): void {
    this.pendingGrab = null;
    if (this.activeDrag === null) {
      // Long-press released before Pan started: keep the opened menu visible.
      this.liftingKey = '';
      return;
    }
    this.cancelActiveDrag();
  }

  private move(lane: HomeLane, from: number, to: number): boolean {
    const beforeRows: HomeRow[] = [];
    for (let i = 0; i < lane.rows.totalCount(); i++) beforeRows.push(lane.rows.getData(i));
    return this.moveRowsList(beforeRows, from, to);
  }

  private moveRowsList(beforeRows: HomeRow[], from: number, to: number): boolean {
    if (from < 0 || from >= beforeRows.length || from === to) return false;
    const moved = beforeRows[from];
    if (moved.draggable === false) return false;
    const after = beforeRows.slice();
    after.splice(from, 1);
    const clamped = Math.max(0, Math.min(to, after.length));
    after.splice(clamped, 0, moved);

    // 1. Project session, workflow, or Bot work batch row.
    if (moved.line && moved.block.kind === 'project') {
      const live = this.liveBlock(moved.block.key) ?? moved.block;
      if (live.kind !== 'project' || live.project?.project?.archivedAt !== undefined ||
        live.sessionSort === undefined || !homeCan(live.host, live.reading, 'projects.setSessionSort')) {
        return false;
      }
      const peers = after.filter((r: HomeRow): boolean => r.line !== undefined && r.block.key === moved.block.key);
      const afterIds = peers.map((r: HomeRow): string => r.line!.orderId ?? r.line!.key);
      const shown = live.lines.map((line: HomeLine): string => line.orderId ?? line.key);
      const movedId = moved.line.orderId ?? moved.line.key;
      const neighbors = resolveLiveDropNeighbors(afterIds, shown, movedId);
      if (neighbors === null) return false;
      const follows = this.projectFollows(live);
      const saved = live.sessionSort === 'custom' ? (live.sessionOrder ?? null) : null;
      const nextOrder = reorderHome({ shown, follows, saved, moved: movedId, prev: neighbors.prev, next: neighbors.next });
      if (nextOrder === null) return false;
      this.onReorderSessions(live.host.id, live.project?.project?.path ?? null, nextOrder,
        live.sessionSort, live.sessionOrder?.slice() ?? []);
      return true;
    }

    // 2. Bot chat row (device-local order; main chat fixed first).
    if (moved.line && moved.block.kind === 'bot') {
      const live = this.liveBlock(moved.block.key) ?? moved.block;
      if (!live.bot || live.lines.length < 3) return false;
      const liveMainKey = live.lines[0].key;
      const beforeMainKey = moved.block.lines[0]?.key ?? liveMainKey;
      if (moved.line.key === liveMainKey || moved.line.key === beforeMainKey) return false;
      const prevOrder = this.input.botChatOrders?.[live.host.id + '/' + live.bot.id];
      const liveListed: OrderedBotChat[] = live.lines.map((line: HomeLine): OrderedBotChat => ({
        id: line.key,
        createdAt: line.chat?.createdAt ?? line.updatedAt,
      }));
      let listed: OrderedBotChat[];
      if (prevOrder === undefined) {
        // First drag: keep the full screen order from drag start as base so other chats never jump.
        const beforeListed: OrderedBotChat[] = moved.block.lines.map((line: HomeLine): OrderedBotChat => ({
          id: line.key,
          createdAt: line.chat?.createdAt ?? line.updatedAt,
        }));
        listed = baseBotChatScreenOrder(beforeListed, liveListed);
      } else {
        listed = liveListed;
      }
      const liveNonMain: string[] = listed.slice(1).map((c: OrderedBotChat): string => c.id);
      const afterPeerIds = after
        .filter((r: HomeRow): boolean => r.line !== undefined && r.block.key === moved.block.key &&
          r.line.key !== liveMainKey && r.line.key !== beforeMainKey)
        .map((r: HomeRow): string => r.line!.key);
      const neighbors = resolveLiveDropNeighbors(afterPeerIds, liveNonMain, moved.line.key);
      if (neighbors === null) return false;
      const withoutMoved = liveNonMain.filter((id: string): boolean => id !== moved.line!.key);
      let insertAt = -1;
      if (neighbors.prev !== null) {
        const prevPos = withoutMoved.indexOf(neighbors.prev);
        if (prevPos >= 0) insertAt = prevPos + 1;
      } else if (neighbors.next !== null) {
        insertAt = withoutMoved.indexOf(neighbors.next);
      }
      const oldPos = liveNonMain.indexOf(moved.line.key);
      if (insertAt < 0 || insertAt >= liveNonMain.length || insertAt === oldPos) return false;
      const targetId = liveNonMain[insertAt];
      if (!targetId || targetId === liveMainKey) return false;
      const nextOrder = moveBotChat(listed, moved.line.key, targetId, prevOrder);
      if (nextOrder === undefined || nextOrder === prevOrder) return false;
      this.onReorderBotChats(live.host.id, live.bot.id, nextOrder);
      return true;
    }

    // 3. Bot heading row (same computer, same pin band, personal assistant fixed first).
    if (moved.heading && moved.block.kind === 'bot') {
      const live = this.liveBlock(moved.block.key) ?? moved.block;
      if (!live.bot || this.isPersonalBotBlock(live) || !homeCan(live.host, live.reading, 'bots.setOrder')) {
        return false;
      }
      const isPeer = (r: HomeRow): boolean => !!r.heading && r.block.kind === 'bot' && !!r.block.bot &&
        r.block.host.id === live.host.id && (!!r.block.pinnedBot === !!live.pinnedBot) && !this.isPersonalBotBlock(r.block);
      const oldBand = beforeRows.filter(isPeer);
      const newBand = after.filter(isPeer);
      const liveBandBlocks: HomeBlock[] = [];
      for (const section of this.view?.sections ?? []) {
        for (const b of section.blocks) {
          if (b.kind === 'bot' && b.bot && b.host.id === live.host.id &&
            (!!b.pinnedBot === !!live.pinnedBot) && !this.isPersonalBotBlock(b)) {
            liveBandBlocks.push(b);
          }
        }
      }
      const visibleKeys = liveBandBlocks.length >= 2
        ? liveBandBlocks.map((b: HomeBlock): string => homeBotOrderId(b.host.id, b.bot!.id))
        : oldBand.map((r: HomeRow): string => homeBotOrderId(r.block.host.id, r.block.bot!.id));
      const movedId = homeBotOrderId(live.host.id, live.bot.id);
      const afterIds = newBand.map((r: HomeRow): string => homeBotOrderId(r.block.host.id, r.block.bot!.id));
      const neighbors = resolveLiveDropNeighbors(afterIds, visibleKeys, movedId);
      if (neighbors === null) return false;
      const withoutMoved = visibleKeys.filter((id: string): boolean => id !== movedId);
      const insertAt = neighbors.prev !== null
        ? withoutMoved.indexOf(neighbors.prev) + 1
        : (neighbors.next !== null ? withoutMoved.indexOf(neighbors.next) : -1);
      const fromIdx = visibleKeys.indexOf(movedId);
      if (insertAt < 0 || insertAt >= visibleKeys.length || insertAt === fromIdx) return false;
      this.onReorderBot(live.host.id, movedId, visibleKeys[insertAt], visibleKeys);
      return true;
    }

    // 4. Project heading row (custom sort only, both tree and drilldown).
    if (moved.heading && moved.block.project) {
      if (this.input.sort !== 'custom') return false;
      const live = this.liveBlock(moved.block.key) ?? moved.block;
      if (live.project?.project?.archivedAt !== undefined) return false;
      const oldProjects = beforeRows.filter((r: HomeRow): boolean => !!r.heading && !!r.block.project);
      const newProjects = after.filter((r: HomeRow): boolean => !!r.heading && !!r.block.project);
      const liveProjectBlocks: HomeBlock[] = [];
      const ownerSection = (this.view?.sections ?? []).find((sec: HomeSection): boolean =>
        sec.blocks.some((b: HomeBlock): boolean => b.key === live.key));
      for (const b of ownerSection?.blocks ?? []) {
        if (b.kind === 'project' && b.project) liveProjectBlocks.push(b);
      }
      const liveItems: HomeProjectRowModel[] = liveProjectBlocks.length >= 2
        ? liveProjectBlocks.map((b: HomeBlock): HomeProjectRowModel => b.project!)
        : oldProjects.map((r: HomeRow): HomeProjectRowModel => r.block.project!);
      const liveIds = liveItems.map((item: HomeProjectRowModel): string => item.id);
      const movedId = live.project?.id ?? moved.block.project.id;
      const afterIds = newProjects.map((r: HomeRow): string => r.block.project!.id);
      const neighbors = resolveLiveDropNeighbors(afterIds, liveIds, movedId);
      if (neighbors === null) return false;
      const withoutMoved = liveIds.filter((id: string): boolean => id !== movedId);
      const toIdx = neighbors.prev !== null
        ? withoutMoved.indexOf(neighbors.prev) + 1
        : (neighbors.next !== null ? withoutMoved.indexOf(neighbors.next) : -1);
      const fromIdx = liveIds.indexOf(movedId);
      if (fromIdx < 0 || toIdx < 0 || toIdx >= liveItems.length || fromIdx === toIdx) return false;
      const useHostOrder = this.input.layout !== 'flat' || this.input.hosts.length === 1;
      const change = computeHomeProjectReorder(liveItems, fromIdx, toIdx, useHostOrder, this.input.flatOrder ?? []);
      const method = change.kind === 'pinned_order' ? 'projects.setPinnedOrder' : 'projects.move';
      if (change.kind === 'noop') return false;
      if (change.kind !== 'flat_move' && !homeCan(live.host, live.reading, method)) return false;
      this.onReorder(change);
      return true;
    }

    return false;
  }

  private sectionMenu(sectionKey: string): void {
    const section = this.sectionFor(sectionKey);
    if (!section) return;
    if (!section.host) {
      this.onDisplayOptions();
      return;
    }
    this.showMenu('section-' + section.key, { hostId: section.host.id, path: null },
      hostActions(section.host, section.reading));
  }

  private rowMenu(row: HomeRow): void {
    const live = this.currentRow(row);
    this.showMenu('row-' + live.key, homeTarget(live.block, live.line), this.menuActionsFor(live), live.key);
  }

  private rowAccessibleLongPress(row: HomeRow): void {
    if (this.isDragBlocked() || this.activeDrag !== null) return;
    const live = this.currentRow(row);
    if (this.menuOpen && this.anchor.id === 'row-' + live.key) return;
    this.rowMenu(live);
  }

  private swipeActions(row: HomeRow, start: boolean): HomeAction[] {
    const actions = row.actions ?? [];
    if (!row.line) return !start && actions.includes('allRead') ? ['allRead'] : [];
    const options: HomeAction[] = start ? ['read', 'unread', 'pin', 'unpin'] : ['delete', 'archive', 'archiveAll'];
    return options.filter((action: HomeAction): boolean => actions.includes(action));
  }

  private swipe(row: HomeRow, start: boolean): SwipeActionItem | undefined {
    const actions = this.swipeActions(row, start);
    if (actions.length === 0) return undefined;
    const archive = actions.find((a: HomeAction): boolean => a === 'archive' || a === 'archiveAll');
    const item: SwipeActionItem = { builder: (): void => { this.SwipeButtons(row, start); } };
    if (archive) {
      item.actionAreaDistance = 86;
      item.onAction = (): void => {
        const live = this.currentRow(row);
        const liveArchive = this.swipeActions(live, start)
          .find((a: HomeAction): boolean => a === 'archive' || a === 'archiveAll');
        if (liveArchive) this.act(homeTarget(live.block, live.line), liveArchive);
      };
    }
    return item;
  }

  private swipeTint(action: HomeAction, background: boolean): string {
    if (action === 'delete') return background ? this.palette.dangerTint : this.palette.danger;
    if (action === 'archive' || action === 'archiveAll') return background ? this.palette.infoTint : this.palette.info;
    if (action === 'pin' || action === 'unpin') return background ? this.palette.infoTint : this.palette.info;
    return background ? this.palette.controlTint : this.palette.control;
  }

  private swipeIcon(action: HomeAction): string {
    if (action === 'archive' || action === 'archiveAll') return 'archive';
    if (action === 'delete') return 'trash';
    if (action === 'pin' || action === 'unpin') return action;
    return action === 'unread' ? 'inbox' : 'check-double';
  }

  @Builder
  private SwipeButtons(row: HomeRow, start: boolean) {
    Row({ space: 10 }) {
      ForEach(this.swipeActions(row, start), (action: HomeAction) => {
        Column({ space: 2 }) {
          YuyuIcon({ icon: this.swipeIcon(action), iconSize: 19, tint: this.swipeTint(action, false) });
          Text(this.shortLabel(action)).fontSize(scaledFont(12, this.textSizeIndex))
            .textAlign(TextAlign.Center).fontColor(this.swipeTint(action, false));
        }.width(62).constraintSize({ minHeight: 56 }).justifyContent(FlexAlign.Center)
          .borderRadius(28).backgroundColor(this.swipeTint(action, true))
          .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.labelFor(action))
          .onClick((): void => {
            const live = this.currentRow(row);
            if (this.swipeActions(live, start).includes(action)) this.act(homeTarget(live.block, live.line), action);
          });
      }, (action: HomeAction): string => action)
    }.padding({ left: start ? 12 : 0, right: start ? 0 : 12 });
  }

  private rowBackground(): ResourceColor {
    return this.clearBackground ? Color.Transparent : this.palette.desk;
  }

  @Builder
  private Header(sectionKey: string) {
    if (this.laneHeading(sectionKey) !== undefined) {
      Row() {
        YuyuHomeHeading({ data: this.laneHeading(sectionKey)!, palette: this.palette, textSizeIndex: this.textSizeIndex,
          clearBackground: this.clearBackground && !this.isHostHeading(sectionKey),
          isDark: this.isDark, reduceMotion: this.reduced(),
          onTap: (): void => this.headerTap(sectionKey), onLongPress: (): void => this.sectionMenu(sectionKey),
          onAdd: (): void => this.addInSection(sectionKey) }).id('section-' + sectionKey);
      }.width('100%')
        .padding({ left: 12, right: 12, top: this.isHostHeading(sectionKey) ? 1 : 0 })
        .margin({ top: this.isHostHeading(sectionKey) ? -1 : 0 })
        .backgroundColor(this.isHostHeading(sectionKey) ? this.palette.desk : this.rowBackground());
    }
  }

  @Builder
  private Children($$: HomeItemArg) {
    Column() {
      ForEach($$.row.children ?? [], (child: HomeNested, index: number) => {
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Start }) {
            Column().width(1.5).height(index + 1 === ($$.row.children?.length ?? 0) ? 21 : 42)
              .backgroundColor(this.palette.lineStrong).margin({ left: 12 }).align(Alignment.TopStart);
            if (child.level > 1) {
              Row().height(21).width(38).border({ width: { bottom: 1.5, left: 1.5 },
                color: this.palette.lineStrong, radius: { bottomLeft: 10 } }).margin({ left: 12, bottom: 21 });
            }
            Stack() {
              if (child.member) {
                SwarmMemberMark({ name: child.member.name, colorKey: child.member.colorKey,
                  markSize: 20, isDark: this.isDark });
              } else if (child.agentId) {
                YuyuHomeSmallMark({ agentId: child.agentId, markSize: 17, palette: this.palette, isDark: this.isDark });
              } else if (child.step && child.step.state !== 'needs_you' &&
                child.step.state !== 'done' && child.step.state !== 'error') {
                Circle().width(14).height(14).fill(Color.Transparent)
                  .stroke(this.palette.lineStrong).strokeWidth(1.5);
              } else {
                YuyuIcon({ icon: 'user', iconSize: 16, tint: this.palette.ink3 });
              }
            }.width(26).height(26).borderRadius(13).backgroundColor(this.palette.card)
              .margin({ left: child.level > 1 ? 40 : 0 });
          }.height(48).width(child.level > 1 ? 66 : 38);
          Text(child.title)
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
          if ((child.step?.rounds ?? 0) > 1) {
            Text(homeRound(child.step?.rounds ?? 0, this.language))
              .fontSize(scaledFont(13.5, this.textSizeIndex)).fontColor(this.palette.ink3);
          }
          if (child.waiting || child.running) {
            YuyuHomeStatus({ state: child.waiting ? 'wait' : 'run', palette: this.palette, reduceMotion: this.reduced() });
          } else if (child.done) {
            YuyuIcon({ icon: 'check', tint: this.palette.success, iconSize: 16 });
          } else {
            Text(this.childStatus(child)).fontSize(scaledFont(13.5, this.textSizeIndex))
              .constraintSize({ maxWidth: '36%' }).fontColor(child.step?.state === 'error' ?
                this.palette.danger : this.palette.ink3);
          }
        }.padding({ left: 20, right: 16, top: 4, bottom: 4 }).constraintSize({ minHeight: 48 }).width('100%')
          .enabled(!!child.sessionId || !!child.member)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(child.title + ' · ' + this.childStatus(child))
          .onClick((): void => this.openChild($$.row, child));
      }, (child: HomeNested): string => child.key + JSON.stringify(child))
      if ($$.row.line?.batch) {
        Row({ space: 8 }) {
          if (($$.row.line.batchItems?.length ?? 0) > 5) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: $$.row.batchAll ? 'chevron-up' : 'chevron-down', iconSize: 15, tint: this.palette.ink2 });
              Text($$.row.batchAll ? homeShowLess(this.language) : homeShowMore($$.row.batchRemaining ?? 0, this.language))
                .fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink2)
                .maxLines(this.textSizeIndex > 2 ? 2 : 1).flexShrink(1);
            }.constraintSize({ minHeight: 44 }).alignItems(VerticalAlign.Center).flexShrink(1)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText($$.row.batchAll ? homeShowLess(this.language) :
                homeShowMore($$.row.batchRemaining ?? 0, this.language))
              .onClick((): void => this.toggleBatchAll($$.row));
          }
          Blank();
          Row({ space: 2 }) {
            Text(homeAllWord(this.language))
              .fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink3).maxLines(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }.constraintSize({ minHeight: 44 }).alignItems(VerticalAlign.Center).flexShrink(0)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(homeAll($$.row.line.batch ?? 0, false, this.language))
            .onClick((): void => this.openBatchAll($$.row));
        }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 20, right: 16 }).alignItems(VerticalAlign.Center);
      }
    }.width('100%').padding({ bottom: 9 });
  }

  private isRowLifted(row: HomeRow): boolean {
    return this.draggingKey === row.key || this.liftingKey === row.key;
  }

  private isFloatingHeading(row: HomeRow): boolean {
    return row.heading !== undefined &&
      (this.draggingKey === row.key || (!this.reduced() && this.liftingKey === row.key));
  }

  @Builder
  private Item($$: HomeItemArg) {
    if ($$.row.heading) {
      YuyuHomeHeading({ data: $$.row.heading, palette: this.palette, textSizeIndex: this.textSizeIndex,
        clearBackground: this.clearBackground || this.isFloatingHeading($$.row), isDark: this.isDark, reduceMotion: this.reduced(),
        dragEnabled: $$.row.draggable === true,
        language: this.language, onRecord: (): void => this.showRecord(this.currentRow($$.row).block.key),
        onReadMoved: (): void => { this.recordSince = 0; },
        onTap: (): void => {
          const live = this.currentRow($$.row);
          if (this.consumeSuppressedTap(live.key)) return;
          this.headingTap(live.block, live.mode ?? 'closed');
        },
        onLongPress: (): void => this.rowAccessibleLongPress($$.row),
        onReorderTouchDown: (): void => this.onRowTouchDown(),
        onReorderHold: (event: GestureEvent): void => this.onRowDragLongPress($$.row, event),
        onReorderHoldEnd: (): void => this.onRowDragLongPressEnd($$.row),
        onReorderStart: (event: GestureEvent): void => this.onRowDragStart($$.row, event),
        onReorderMove: (event: GestureEvent): void => this.onRowDragUpdate(event),
        onReorderEnd: (event: GestureEvent): void => this.onRowDragEnd(event),
        onReorderCancel: (): void => this.onRowDragCancel(),
        onAdd: (): void => this.add(this.currentRow($$.row).block) });
    } else if ($$.row.more) {
      YuyuHomeMoreTail({ data: $$.row.more, palette: this.palette, textSizeIndex: this.textSizeIndex,
        reduceMotion: this.reduced(),
        onMore: (): void => this.expandOrCollapse($$.row),
        onOpenAll: (): void => this.openAll($$.row),
        onShorten: (): void => this.toggle($$.row) });
    } else if ($$.row.sent) {
      YuyuHomeSentTail({ data: $$.row.sent, palette: this.palette, textSizeIndex: this.textSizeIndex,
        onTap: (): void => this.openAll($$.row) });
    } else if ($$.row.card && $$.row.line) {
      YuyuHomeCard({ data: $$.row.card, palette: this.palette, textSizeIndex: this.textSizeIndex,
        language: this.language, isDark: this.isDark, reduceMotion: this.reduced(),
        dragEnabled: $$.row.draggable === true,
        onLongPress: (): void => this.rowAccessibleLongPress($$.row),
        onReorderTouchDown: (): void => this.onRowTouchDown(),
        onReorderHold: (event: GestureEvent): void => this.onRowDragLongPress($$.row, event),
        onReorderHoldEnd: (): void => this.onRowDragLongPressEnd($$.row),
        onReorderStart: (event: GestureEvent): void => this.onRowDragStart($$.row, event),
        onReorderMove: (event: GestureEvent): void => this.onRowDragUpdate(event),
        onReorderEnd: (event: GestureEvent): void => this.onRowDragEnd(event),
        onReorderCancel: (): void => this.onRowDragCancel(),
        onTag: (): void => this.showChildren(this.currentRow($$.row)),
        childrenContent: (): void => { this.Children({ row: $$.row }); },
        onTap: (): void => {
          const live = this.currentRow($$.row);
          if (this.consumeSuppressedTap(live.key)) return;
          if (live.line) this.openLine(live.block, live.line, live.key);
        } });
    }
  }

  private showRecord(key: string): void {
    this.recordOf = key;
    this.recordShown = true;
  }

  private recordBlock(): HomeBlock | undefined {
    for (const section of this.view.sections) {
      const block = section.blocks.find((one: HomeBlock): boolean => one.key === this.recordOf);
      if (block) return block;
    }
    return undefined;
  }

  private recorded(): RecordedWorkflow[] {
    return this.recordBlock()?.record ?? [];
  }

  private recordFaint(): boolean {
    const block = this.recordBlock();
    return block !== undefined && !homeOnline(block.host);
  }

  @Builder
  private RecordSheet() {
    WorkflowRecordList({
      runs: this.recorded(), faint: this.recordFaint(), palette: this.palette, language: this.language,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduced(),
      onClose: (): void => { this.recordShown = false; },
      onOpen: (taskId: string): void => {
        this.recordShown = false;
        this.onOpenTask(this.recordBlock()?.host.id ?? '', taskId);
      },
    });
  }

  private needsUpdate(section: HomeSection): boolean {
    return !!section.reading?.updateRequired || section.host?.connectionReason === 'update_host';
  }

  private notice(section: HomeSection): string {
    const w = homeWords(this.language);
    const prefix = section.kind === 'notice' ? section.host?.name + ' · ' : '';
    if (this.needsUpdate(section)) return prefix + w.update;
    if (section.state === 'reading') return prefix + w.loading;
    if (section.state === 'failed') return prefix + w.failed;
    if (section.state === 'offline') {
      if (section.host?.signal === 'unreachable') return prefix + w.unreachable;
      return section.kind === 'notice' && section.host ? prefix + this.connection(section, section.host) : '';
    }
    if (section.hidden) return w.hidden + ' (' + section.hidden + ')';
    return section.state === 'empty' ? w.empty : '';
  }

  private noticeDetail(section: HomeSection): string {
    const host = section.host;
    if (this.needsUpdate(section) || section.state !== 'offline' || host === undefined) return '';
    if (host.signal !== 'unreachable' || (host.connectionReason !== undefined && host.connectionReason.length > 0) ||
      section.reading?.directOnlyUnreachable !== true) return '';
    const w = homeWords(this.language);
    return this.input.isPhone === true ? w.unreachableDirectPhone : w.unreachableDirectDevice;
  }

  private noticeFor(sectionKey: string): string {
    const section = this.sectionFor(sectionKey);
    return section ? this.notice(section) : '';
  }

  private noticeDetailFor(sectionKey: string): string {
    const section = this.sectionFor(sectionKey);
    return section ? this.noticeDetail(section) : '';
  }

  private noticeHasRetry(sectionKey: string): boolean {
    const section = this.sectionFor(sectionKey);
    return !!section && (section.state === 'failed' || section.host?.signal === 'unreachable');
  }

  private noticeEnabled(sectionKey: string): boolean {
    const section = this.sectionFor(sectionKey);
    return !!section && (this.needsUpdate(section) || section.state === 'failed' ||
      section.state === 'offline' || section.hidden > 0);
  }

  private retry(section: HomeSection): void {
    if (this.needsUpdate(section)) this.onOpenUpdates(section.host?.id ?? '');
    else if (section.state === 'failed' || section.state === 'offline') this.onRetry(section.host?.id ?? '');
    else this.onDisplayOptions();
  }

  private retryFor(sectionKey: string): void {
    const section = this.sectionFor(sectionKey);
    if (section) this.retry(section);
  }

  @Builder
  private Notice(sectionKey: string) {
    Row({ space: 12 }) {
      Column({ space: 4 }) {
        Text(this.noticeFor(sectionKey)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
        if (this.noticeDetailFor(sectionKey).length > 0) {
          Text(this.noticeDetailFor(sectionKey))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .wordBreak(WordBreak.BREAK_WORD);
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      if (this.noticeHasRetry(sectionKey)) {
        Text(homeWords(this.language).retry).fontColor(this.palette.control)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .flexShrink(0);
      }
    }.padding({ left: 16, right: 16, top: 10, bottom: 10 }).constraintSize({ minHeight: 48 })
      .width('100%').backgroundColor(this.palette.card).borderRadius(18)
      .enabled(this.noticeEnabled(sectionKey))
      .accessibilityText(this.noticeDetailFor(sectionKey).length > 0
        ? this.noticeFor(sectionKey) + ' ' + this.noticeDetailFor(sectionKey) : this.noticeFor(sectionKey))
      .onClick((): void => this.retryFor(sectionKey));
  }

  build() {
    Stack() {
      Column() {
        if (this.topBar) {
          this.topBar();
        }
        List({ scroller: this.list, space: 14 }) {
          if (this.pendingShares) {
            ListItem() {
              this.pendingShares();
            }.padding({ left: 12, right: 12 }).backgroundColor(this.rowBackground());
          }
          if (this.view.pair && this.companyHome) {
            ListItem() {
              this.companyHome();
            }.padding({ left: 12, right: 12 }).backgroundColor(this.rowBackground());
          } else if (this.view.failedPairing || this.view.pair || this.view.empty) {
            ListItem() {
              Text(this.view.failedPairing ? homeWords(this.language).pairingFailed + ' · ' + homeWords(this.language).retry :
                this.view.pair ? homeWords(this.language).pair : homeWords(this.language).empty)
                .fontColor(this.view.empty ? this.palette.ink3 : this.palette.control)
                .fontSize(scaledFont(16, this.textSizeIndex)).padding(16).width('100%')
                .enabled(!this.view.empty).accessibilityRole(AccessibilityRoleType.BUTTON)
                .onClick((): void => {
                  if (this.view.failedPairing) this.onRepairPairing();
                  else if (this.view.pair) this.onAddComputer();
                });
            }.padding({ left: 12, right: 12 }).backgroundColor(this.rowBackground());
          }
          ForEach(this.lanes, (lane: HomeLane) => {
            ListItemGroup({ header: this.Header(lane.section.key) }) {
              if (this.noticeFor(lane.section.key)) {
                ListItem() {
                  this.Notice(lane.section.key);
                }.padding({ left: 12, right: 12, bottom: 8 }).backgroundColor(this.rowBackground());
              }
              LazyForEach(lane.rows, (row: HomeRow) => {
                ListItem() {
                  // The inset travels with the card. Measure it before adding the row gap.
                  Column() {
                    Column() {
                      this.Item({ row: row });
                    }.width('100%')
                      .borderRadius(HOME_CARD_RADIUS)
                      .clip(this.isFloatingHeading(row))
                      .backgroundColor(this.isFloatingHeading(row) ? this.palette.card : Color.Transparent)
                      .shadow(!this.reduced() && this.isRowLifted(row)
                        ? { radius: 16, color: this.isDark ? '#55000000' : '#26000000', offsetX: 0, offsetY: 6 }
                        : { radius: 0, color: Color.Transparent });
                  }.width('100%').padding({ left: 12, right: 12 })
                    .translate({ y: this.draggingKey === row.key ? this.dragTranslateY : 0 })
                    .scale(!this.reduced() && this.isRowLifted(row) ? { x: 1.03, y: 1.03 } : { x: 1, y: 1 })
                    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
                      if (Number(next.height) > 0) this.heights.set(row.key, Number(next.height));
                    });
                }.id('row-' + row.key).width('100%')
                  .zIndex(this.isRowLifted(row) ? 1 : 0)
                  .padding({ bottom: row.heading && (!row.heading.collapsed || row.heading.joinBelow) ? 0 : 8 })
                  .backgroundColor(this.rowBackground())
                  .transition(this.tailEffect(row))
                  .onKeyEvent((event: KeyEvent): boolean => this.handleRowKey(row, event))
                  .swipeAction({ start: this.swipe(row, true), end: this.swipe(row, false) });
              }, (row: HomeRow): string => this.rowKey(row))
            }
          }, (lane: HomeLane): string => lane.key)
        }.id('home-list').sticky(StickyStyle.Header).cachedCount(4).layoutWeight(1).width('100%')
          .contentEndOffset(this.bottomInset)
          .onAppear((): void => {
            if (this.initialOffset > 0) this.list.scrollTo({ xOffset: 0, yOffset: this.initialOffset });
          })
          .onDidScroll((offset: number): void => {
            const position = Math.max(0, this.list.currentOffset().yOffset);
            this.onDockScroll(offset, position <= 0);
            this.onScrollOffset(position);
          });
      }.padding({ top: this.topInset }).width('100%').height('100%').backgroundColor(this.rowBackground());
      PopMenu({ bottomInset: this.bottomInset, anchor: this.anchor, entries: (): PopEntry[] => this.commands, palette: this.palette,
        isDark: this.isDark, textSizeIndex: this.textSizeIndex, closeLabel: partsWords(this.language).closeMenu,
        reduceMotion: this.reduced(), open: this.menuOpen, onClose: (): void => { this.menuOpen = false; this.liftingKey = ''; this.suppressedTapKey = ''; } });
    }.id('home-stage').width('100%').height('100%').onSizeChange((): void => { this.menuOpen = false; this.suppressedTapKey = ''; })
      .bindSheet($$this.recordShown, this.RecordSheet, {
        height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        onWillAppear: (): void => backSteps.notifyCover(),
      });
  }
}
