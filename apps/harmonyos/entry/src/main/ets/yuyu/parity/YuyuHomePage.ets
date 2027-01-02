import { curves } from '@kit.ArkUI';
import { SYSTEM_REDUCE_MOTION_KEY } from '../../entryability/EntryAbility';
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
import { computeHomeProjectReorder } from '@yuyu/kit';
import type { BotView, HomeProjectReorderAction, HomeProjectRowModel, HostSummary } from '@yuyu/kit';
import { relativeTimeText } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { movedNotice, RECORD_SINCE_KEY } from '../YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../YuyuWorkflowRecord';
import { sourceRowLine } from '../YuyuWorkflowWords';
import type { WorkflowLine } from '../YuyuWorkflowWords';
import { homeCardLine, workflowCard, YuyuHomeCard, YuyuHomeHeading, YuyuHomeSmallMark, YuyuHomeStatus } from './YuyuHomeCards';
import type { HomeCardData, HomeFace, HomeHeadingData } from './YuyuHomeCards';
import { botListWords, homeAllWord, homeShowLess, homeShowMore, homeTailStatus } from './YuyuHomeListText';
import { blockActions, homeAway, homeMore, homeSentRow, homeTarget, HomeInputBox, hostActions, lineActions, homeCan, homeNested, homeOnline, homeRun, homeSelection, homeView, retainHomeOrder, toggleHomeMode } from './YuyuHomeModel';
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
  lead?: number;
  arrive?: number;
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
  @BuilderParam companyHome?: () => void;
  @BuilderParam pendingShares?: () => void;
  @BuilderParam topBar?: () => void;
  onReadMode: (key: string) => HomeMode | undefined = () => undefined;
  onWriteMode: (key: string, mode: HomeMode) => void = () => {};
  onReadAll: (key: string) => boolean = () => false;
  onWriteAll: (key: string, expanded: boolean) => void = () => {};
  onExpandMore: (blockKey: string, hostId: string, botId: string | undefined, hadLocalHidden: boolean) => void = () => {};
  onReorder: (change: HomeProjectReorderAction) => void = () => {};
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
  private commands: PopEntry[] = [];
  @State private input: HomeInput = { hosts: [], readings: [], sessions: [], projectsByHost: {}, bots: [] };
  @State private view: HomeView = { sections: [], empty: false, pair: false, failedPairing: false };
  @State private lanes: HomeLane[] = [];
  private list: ListScroller = new ListScroller();
  private heights: Map<string, number> = new Map();
  private expanded: Set<string> = new Set<string>();
  private modes: Map<string, HomeMode> = new Map();
  private expandedAll: Map<string, boolean> = new Map();
  private lastOrder: Map<string, string[]> = new Map();
  private rowsBySection: Map<string, HomeRows> = new Map();
  private tailLeads: Map<string, number> = new Map();

  resetModes(): void {
    this.modes.clear();
    this.expandedAll.clear();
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

  private syncInput(): void {
    this.input = this.inputBox.current;
    this.update();
  }

  aboutToAppear(): void {
    this.syncInput();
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
          const children = homeNested(line);
          const card = this.card(block, line, key, children);
          rows.push({ key, block, line, card, children, actions: lineActions(block, line) });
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
    return rows;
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
      row.sent, row.block.drilldown,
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
    this.view = homeView(this.input);
    const lanes: HomeLane[] = [];
    const next = new Map<string, string[]>();
    const activeSections = new Set<string>();
    const readingCache = new Map<HomeReading, string>();
    for (const section of this.view.sections) {
      activeSections.add(section.key);
      for (const block of section.blocks) {
        const orderKey = block.key + '/' + (block.project?.project?.sessionSort ?? 'activity');
        retainHomeOrder(block, this.lastOrder.get(orderKey) ?? []);
        next.set(orderKey, block.lines.map((line: HomeLine): string => line.key));
      }
      const heading = this.sectionTitle(section);
      // Keep group identity stable across count, status, and connection updates so rows are not torn down.
      const key = JSON.stringify([section.key, heading !== undefined, heading?.kind ?? '', this.language]);
      let rows = this.rowsBySection.get(section.key);
      if (!rows) {
        rows = new HomeRows();
        this.rowsBySection.set(section.key, rows);
      }
      const nextRows = this.rows(section);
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

  private openLine(block: HomeBlock, line: HomeLine): void {
    if (line.batch && line.dispatchedBy && block.project?.project) {
      const owner = line.dispatchedBy;
      const path = block.project.project.path;
      if (owner.hostId === block.host.id) this.onOpenBotWork(block.host.id, owner.id, path);
      else this.onOpenBotWork(block.host.id, owner.id, path, owner.hostId);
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

  private showMenu(id: string, target: HomeTarget, actions: HomeAction[]): void {
    if (!actions.length) return;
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
      const entry = PopEntry.row(this.labelFor(action), '', (): void => this.act(target, action));
      if (action === 'delete' || action === 'removeProject') entry.dangerous();
      return entry;
    });
    this.menuOpen = true;
  }

  private move(lane: HomeLane, from: number, to: number): void {
    if (this.input.style !== 'drilldown' || (this.input.sort ?? 'custom') !== 'custom') return;
    const source = lane.rows.getData(from);
    const destination = lane.rows.getData(to);
    if (!source?.heading || !destination?.heading || !source.block.project || !destination.block.project) return;
    const items: HomeProjectRowModel[] = [];
    for (let i = 0; i < lane.rows.totalCount(); i++) {
      const row = lane.rows.getData(i);
      if (row.heading && row.block.project) items.push(row.block.project);
    }
    const change = computeHomeProjectReorder(items, items.indexOf(source.block.project),
      items.indexOf(destination.block.project), this.input.layout !== 'flat' || this.input.hosts.length === 1,
      this.input.flatOrder ?? []);
    const method = change.kind === 'pinned_order' ? 'projects.setPinnedOrder' : 'projects.move';
    if (change.kind !== 'noop' && (change.kind === 'flat_move' ||
      homeCan(source.block.host, source.block.reading, method))) this.onReorder(change);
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
    this.showMenu('row-' + live.key, homeTarget(live.block, live.line), live.actions ?? []);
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
    }.width('100%').padding({ bottom: 9 });
  }

  @Builder
  private Item($$: HomeItemArg) {
    if ($$.row.heading) {
      YuyuHomeHeading({ data: $$.row.heading, palette: this.palette, textSizeIndex: this.textSizeIndex,
        clearBackground: this.clearBackground, isDark: this.isDark, reduceMotion: this.reduced(),
        language: this.language, onRecord: (): void => this.showRecord(this.currentRow($$.row).block.key),
        onReadMoved: (): void => { this.recordSince = 0; },
        onTap: (): void => {
          const live = this.currentRow($$.row);
          this.headingTap(live.block, live.mode ?? 'closed');
        },
        onLongPress: (): void => this.rowMenu($$.row),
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
        onLongPress: (): void => this.rowMenu($$.row), onTag: (): void => this.showChildren(this.currentRow($$.row)),
        childrenContent: (): void => { this.Children({ row: $$.row }); },
        onTap: (): void => {
          const live = this.currentRow($$.row);
          if (live.line) this.openLine(live.block, live.line);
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
                    this.Item({ row: row });
                  }.width('100%').padding({ left: 12, right: 12 })
                    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
                      if (row.line && Number(next.height) > 0) this.heights.set(row.key, Number(next.height));
                    });
                }.id('row-' + row.key).width('100%')
                  .padding({ bottom: row.heading && (!row.heading.collapsed || row.heading.joinBelow) ? 0 : 8 })
                  .backgroundColor(this.rowBackground())
                  .transition(this.tailEffect(row))
                  .swipeAction({ start: this.swipe(row, true), end: this.swipe(row, false) });
              }, (row: HomeRow): string => this.rowKey(row))
                .onMove(this.input.style === 'drilldown' && (this.input.sort ?? 'custom') === 'custom' ?
                  (from: number, to: number): void => {
                    const live = this.laneFor(lane.section.key);
                    if (live) {
                      live.rows.markMoved();
                      this.move(live, from, to);
                    }
                  } : undefined)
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
        reduceMotion: this.reduced(), open: this.menuOpen, onClose: (): void => { this.menuOpen = false; } });
    }.id('home-stage').width('100%').height('100%').onSizeChange((): void => { this.menuOpen = false; })
      .bindSheet($$this.recordShown, this.RecordSheet, {
        height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        onWillAppear: (): void => backSteps.notifyCover(),
      });
  }
}
