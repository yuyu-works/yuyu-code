import type { BotChannelView, BotChat, BotView, HomeNode, SessionSummary } from '@yuyu/kit';
import { sessionReasonText } from '../../components/RequestCopy';
import { SwarmMemberMark } from '../../components/SwarmMarks';
import { WorkflowMovedNotice, WorkflowRecordList, WorkflowRecordRow } from '../../components/WorkflowRecord';
import { backSteps } from '../../state/BackSteps';
import { formatCount } from '../../state/CountWords';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import { YuyuIcon } from '../../components/YuyuIcon';
import { relativeTimeText } from '../../theme/BotV2Strings';
import { homeNewSessionStrings } from '../../theme/HomeNewSessionStrings';
import type { ThemePalette } from '../../theme/Palette';
import { formatMonthHeading, projectStrings } from '../../theme/ProjectStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { movedNotice, recordLabel, recordLine, RECORD_SINCE_KEY } from '../YuyuWorkflowRecord';
import type { RecordedWorkflow } from '../YuyuWorkflowRecord';
import { returnCopy } from '../YuyuWorkflowReturnText';
import { sourceRowLine } from '../YuyuWorkflowWords';
import { homeCardLine, workflowCard, YuyuHomeCard, YuyuHomeSmallMark, YuyuHomeStatus } from './YuyuHomeCards';
import { homeNested, homeRun } from './YuyuHomeModel';
import type { HomeNested } from './YuyuHomeModel';
import { homeChildren, homeRound, homeRunning, homeTotal, homeWaiting, homeWords } from './YuyuHomeText';
import type { HomeCardData, HomeFace } from './YuyuHomeCards';
import { batchSummary, listSearch, sessionListWords } from './YuyuHomeListText';
import { defaultExpandedGroup, listArchiveCount, listCan, listRowAnchor, projectListView, projectPanels, sessionActions } from './YuyuProjectListModel';
import type {
  ListAction, ListGroup, ListRow, ListView, ProjectListInput, ProjectPanel,
} from './YuyuProjectListModel';
import { YuyuWaitCount } from './YuyuWaitCount';

interface ListRowKey {
  key: string;
  id: string;
  kind: 'task' | 'session' | 'batch' | 'chat';
  hostId: string;
  title: string;
  agentId: string;
  updatedAt: number;
  session?: SessionSummary;
  node?: HomeNode;
  chat?: BotChat;
  bot?: HomeFace;
  channel?: BotChannelView;
  members?: SwarmSidebarMember[];
  dispatchedBy?: HomeFace;
  ownerPending?: boolean;
  pinnedProjectName?: string;
  batch?: number;
  waiting: number;
  running: number;
  fresh: boolean;
  failed: boolean;
  activity?: string;
  main?: boolean;
  pinnable?: boolean;
  editable?: boolean;
  chatBotId?: string;
  project?: string;
}

export function listBotFace(bot: BotView): HomeFace {
  return { hostId: bot.hostId, botId: bot.id, avatar: bot.avatar, name: bot.name, updatedAt: bot.updatedAt };
}

export function rowKey(row: ListRow): string {
  const compact: ListRowKey = {
    key: row.key,
    id: row.id,
    kind: row.kind,
    hostId: row.hostId,
    title: row.title,
    agentId: row.agentId,
    updatedAt: row.updatedAt,
    // A session row's node holds the same summary, so write it once.
    session: row.node?.session === row.session ? undefined : row.session,
    node: row.node,
    chat: row.chat,
    bot: row.bot !== undefined ? listBotFace(row.bot) : undefined,
    channel: row.channel,
    members: row.members,
    dispatchedBy: row.dispatchedBy !== undefined ? listBotFace(row.dispatchedBy) : undefined,
    ownerPending: row.ownerPending,
    pinnedProjectName: row.pinnedProjectName,
    batch: row.batch,
    waiting: row.waiting,
    running: row.running,
    fresh: row.fresh,
    failed: row.failed,
    activity: row.activity,
    main: row.main,
    pinnable: row.pinnable,
    editable: row.editable,
    chatBotId: row.chatBotId,
    project: row.project,
  };
  return JSON.stringify(compact);
}

class GroupRows implements IDataSource {
  private items: ListRow[] = [];
  // Keys of the first rows, as far as the last comparison went: a key is the whole row as JSON, so a long list
  // stops at the first row that differs instead of keying every row on each refresh.
  private keys: string[] = [];
  private listeners: Set<DataChangeListener> = new Set();

  replace(rows: ListRow[]): void {
    const before = this.items;
    const known = this.keys;
    const keys: string[] = [];
    let kept = rows.length >= before.length;
    for (let i = 0; kept && i < before.length; i++) {
      const key = rowKey(rows[i]);
      keys.push(key);
      kept = key === (i < known.length ? known[i] : rowKey(before[i]));
    }
    this.items = rows;
    this.keys = keys;
    if (!kept) {
      this.reload();
      return;
    }
    for (let i = before.length; i < rows.length; i++) {
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataAdd(i));
    }
  }

  reload(): void {
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
  }

  totalCount(): number { return this.items.length; }
  getData(index: number): ListRow { return this.items[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }
}

interface CardArgs {
  row: ListRow;
}

interface ChildArgs extends CardArgs {
  children: HomeNested[];
}

interface ListSection {
  id: string;
  title: string;
  waiting: boolean;
  foldable: boolean;
  count: number;
  rows: GroupRows;
}

function cardData(row: ListRow, language: AppLanguage, nowMs: number): HomeCardData {
  const words = sessionListWords(language);
  const state = row.waiting ? 'wait' : row.running ? 'run' : row.failed ? 'error' : row.fresh ? 'new' : 'read';
  const age = relativeTimeText(row.updatedAt, language, nowMs);
  const waiting = row.session?.needsYouReason ? sessionReasonText(row.session.needsYouReason, language) :
    homeWords(language).approve;
  const main = row.waiting ? waiting : row.running ? words.running :
    row.failed ? words.error : row.session?.lastTurn ? words.finished : age;
  const detail = row.waiting ? row.activity :
    row.running ? '' :
    row.failed ? row.session?.lastTurn?.error : main === age ? '' : age;
  const card: HomeCardData = {
    title: row.title, agentId: row.agentId, agentName: row.session?.agentName, channel: row.channel,
    state, waiting: row.waiting, unread: row.fresh, subtitle: main,
    detail: [detail ?? '', row.project ?? ''].filter(s => !!s).join(' · '),
    run: state === 'run' && row.kind !== 'batch' && !row.node?.task ?
      homeRun(row.session, row.activity ?? '', language) : undefined,
  };
  if (row.kind === 'batch' && row.dispatchedBy) {
    card.face = listBotFace(row.dispatchedBy);
    card.stacked = true;
    card.counts = {
      running: row.running ? homeRunning(row.running, language) : '',
      waiting: row.waiting ? homeWaiting(row.waiting, language) : '',
      rest: homeTotal(row.batch ?? 0, false, language),
    };
    card.subtitle = '';
    card.detail = '';
  } else if (row.dispatchedBy && row.kind === 'session') {
    card.badge = listBotFace(row.dispatchedBy);
  }
  return card;
}

export function listActionLabel(action: ListAction, language: AppLanguage): string {
  const words = homeNewSessionStrings(language);
  if (action === 'confirmDelete') return projectStrings(language).deleteAction;
  if (action === 'restore') return projectStrings(language).restore;
  if (action === 'read') return words.markAsReadAction;
  if (action === 'unread') return words.markAsUnreadAction;
  if (action === 'pin') return words.pinAction;
  if (action === 'unpin') return words.unpinAction;
  return words.archiveAction;
}

function swipeIcon(action: ListAction): string {
  if (action === 'confirmDelete') return 'trash';
  if (action === 'read') return 'check';
  if (action === 'unread') return 'inbox';
  if (action === 'restore') return 'arrow-left';
  return action;
}

@Component
export struct YuyuSessionList {
  @Prop @Watch('reset') identity: string = '';
  @Prop @Watch('reloadRows') rowVersion: number = 0;
  @Prop @Watch('update') view: ListView;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop nowMs: number = Date.now();
  @Prop @Watch('update') query: string = '';
  @Prop showSearch: boolean = true;
  @Prop placeholder: string = '';
  @Prop emptyLabel: string = '';
  @Prop noResultsLabel: string = '';
  @Prop selecting: boolean = false;
  @Prop selected: string[] = [];
  @BuilderParam leading?: () => void;
  @Prop archivedCount: number = 0;
  @Prop moreLabel: string = '';
  @Prop moreStatus: string = '';
  @Prop moreAction: string = '';
  @Prop moreActionEnabled: boolean = false;
  /** How long ago the computer went out of reach, while it is. */
  @Prop away: string | undefined = undefined;
  onOpenArchived: () => void = () => {};
  onMoreAction: () => void = () => {};
  onOpenRecord: () => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onQuery: (value: string) => void = () => {};
  onRetry: () => void = () => {};
  onOpen: (row: ListRow) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenSwarm: (coordinatorId: string, member: SwarmSidebarMember) => void = () => {};
  onMenu: (row: ListRow) => void = () => {};
  actions: (row: ListRow) => ListAction[] = () => [];
  swipeGuard?: (row: ListRow) => () => boolean;
  onAction: (row: ListRow, action: ListAction) => void = () => {};
  @State private sections: ListSection[] = [];
  @State private sectionCounts: Record<string, number> = {};
  @State private expanded: string[] = [];
  @State private openCards: string[] = [];
  private scroller: ListScroller = new ListScroller();
  private sources: Map<string, GroupRows> = new Map();
  private settled: boolean = false;
  private lastView?: ListView;

  aboutToAppear(): void { this.update(); }

  private reset(): void {
    this.expanded = [];
    this.settled = false;
    this.openCards = [];
    this.sources.clear();
    this.scroller.scrollToIndex(0, false);
    if (this.view !== this.lastView) this.update();
  }

  private reloadRows(): void {
    this.sources.forEach((rows: GroupRows): void => rows.reload());
  }

  private heading(group: ListGroup): string {
    const words = projectStrings(this.language);
    if (group.kind === 'waiting') return words.needsYouTitle;
    if (group.kind === 'running') return sessionListWords(this.language).running;
    if (group.kind === 'pinned') return words.pinned;
    if (group.kind === 'all') return this.view.groups.length === 1 ? '' : words.sessionsGroup;
    if (group.kind === 'today') return words.today;
    if (group.kind === 'yesterday') return words.yesterday;
    if (group.kind === 'this_week') return sessionListWords(this.language).earlier;
    if (group.kind === 'project') return group.project || words.noProject;
    if (group.kind === 'month') {
      return formatMonthHeading(group.monthYear ?? 0, group.monthIndex ?? 0, this.language, new Date(this.nowMs).getFullYear());
    }
    return '';
  }

  private update(): void {
    this.lastView = this.view;
    const next = new Map<string, GroupRows>();
    const counts: Record<string, number> = {};
    this.sections = this.view.groups.map((group: ListGroup): ListSection => {
      const rows = this.sources.get(group.key) ?? new GroupRows();
      rows.replace(group.rows);
      next.set(group.key, rows);
      counts[group.key] = group.count;
      return { id: group.key, title: this.heading(group), waiting: group.kind === 'waiting',
        foldable: group.foldable, count: group.count, rows };
    });
    this.sources = next;
    this.sectionCounts = counts;
    if (!this.settled && !this.query.trim() && this.view.state !== 'reading' &&
      this.view.state !== 'failed' && this.view.groups.length > 0) {
      const picked = defaultExpandedGroup(this.view.groups);
      if (picked !== undefined && !this.expanded.includes(picked)) {
        this.expanded = this.expanded.concat(picked);
      }
      this.settled = true;
    }
  }

  private folded(section?: ListSection): boolean {
    return !!section?.foldable && !this.query.trim() && !this.expanded.includes(section.id);
  }

  private toggle(id: string): void {
    this.settled = true;
    this.expanded = this.expanded.includes(id) ? this.expanded.filter(key => key !== id) : this.expanded.concat(id);
  }

  private message(): string {
    const words = sessionListWords(this.language);
    if (this.view.state === 'failed') return words.failed;
    if (this.view.state === 'offline') return projectStrings(this.language).computerOffline;
    if (this.view.state === 'reading') return projectStrings(this.language).readingDots;
    if (!this.sections.length && this.noResultsLabel) return this.noResultsLabel;
    if (this.view.state === 'empty') return this.emptyLabel || words.empty;
    return this.sections.length === 0 && !this.view.record?.length ? words.noResults : '';
  }

  @Builder
  private Heading(section: ListSection, index: number) {
    if (this.folded(section)) {
      Column() {
        if (this.folded(this.sections[index - 1])) {
          Divider().strokeWidth(0.5).color(this.palette.line).margin({ left: 17 });
        }
        this.HeadingRow(section);
      }.width('100%').backgroundColor(this.palette.card)
        .borderRadius({
          topLeft: this.folded(this.sections[index - 1]) ? 0 : 18,
          topRight: this.folded(this.sections[index - 1]) ? 0 : 18,
          bottomLeft: this.folded(this.sections[index + 1]) ? 0 : 18,
          bottomRight: this.folded(this.sections[index + 1]) ? 0 : 18,
        });
    } else if (section.title) {
      Row() {
        this.HeadingRow(section);
      }.width('100%').padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
    }
  }

  private sectionCount(section: ListSection): number {
    return this.sectionCounts[section.id] ?? section.count;
  }

  @Builder
  private HeadingRow(section: ListSection) {
    if (section.title) {
      Row({ space: 8 }) {
        Text(section.title).fontSize(scaledFont(this.folded(section) ? 16 : 15, this.textSizeIndex))
          .fontWeight(this.folded(section) ? FontWeight.Medium : 600).flexShrink(1)
          .fontColor(section.waiting ? this.palette.att : this.folded(section) ? this.palette.ink : this.palette.ink2);
        Text(String(this.sectionCount(section))).fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Regular).fontColor(this.palette.ink3);
        Blank();
        if (section.foldable && !this.query.trim()) {
          YuyuIcon({ icon: this.folded(section) ? 'chevron-right' : 'chevron-down', iconSize: 14, tint: this.palette.ink3 });
        }
      }.padding({ left: this.folded(section) ? 17 : 8, right: 16, top: 8, bottom: 8 })
        .constraintSize({ minHeight: this.folded(section) ? 54 : section.foldable ? 44 : 36 })
        .width('100%').backgroundColor(this.folded(section) ? Color.Transparent : this.palette.desk)
        .accessibilityText(section.title + ' ' + this.sectionCount(section))
        .enabled(section.foldable && !this.query.trim()).onClick((): void => this.toggle(section.id));
    }
  }

  @Builder
  private Search() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'search', iconSize: 17, tint: this.palette.ink3 });
      TextInput({ text: this.query, placeholder: this.placeholder }).layoutWeight(1)
        .backgroundColor(Color.Transparent).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
        .fontSize(scaledFont(16, this.textSizeIndex)).padding(0).accessibilityText(this.placeholder)
        .cancelButton({ style: CancelButtonStyle.INPUT }).onChange((value: string): void => this.onQuery(value));
    }.width('100%').padding({ left: 14, right: 10 }).constraintSize({ minHeight: 44 })
      .backgroundColor(this.palette.card).borderRadius(15).margin({ bottom: 10 });
  }

  @Builder
  private Record() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'flowchart', iconSize: 18, tint: this.palette.ink2 });
      Text(returnCopy(this.language).record).fontSize(scaledFont(16, this.textSizeIndex))
        .fontColor(this.palette.ink).layoutWeight(1);
      Text(String(this.view.record?.length ?? 0)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink3);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
    }.width('100%').padding(16).borderRadius(18).backgroundColor(this.palette.card)
      .margin({ top: 12 }).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(recordLabel(this.view.record?.length ?? 0, this.language))
      .onClick((): void => this.onOpenRecord());
  }

  @Builder
  private Archived() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'archive', iconSize: 18, tint: this.palette.ink2 });
      Text(projectStrings(this.language).archivedSessions).fontSize(scaledFont(16, this.textSizeIndex))
        .fontColor(this.palette.ink).layoutWeight(1);
      Text(String(this.archivedCount)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink3);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
    }.width('100%').padding(16).borderRadius(18).backgroundColor(this.palette.card)
      .margin({ top: this.view.record?.length ? 8 : 12 }).accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.onOpenArchived());
  }

  @Builder
  private MoreFooter() {
    Row({ space: 10 }) {
      Text(this.moreLabel).fontSize(scaledFont(13.5, this.textSizeIndex)).fontColor(this.palette.ink3)
        .layoutWeight(1);
      if (this.moreStatus.length > 0) {
        Text(this.moreStatus).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3);
      } else if (this.moreAction.length > 0) {
        Text(this.moreAction).fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.moreActionEnabled ? this.palette.control : this.palette.ink3)
          .opacity(this.moreActionEnabled ? 1 : 0.45)
          .padding({ left: 6, right: 2 }).constraintSize({ minHeight: 44 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .enabled(this.moreActionEnabled)
          .onClick((): void => {
            if (this.moreActionEnabled) this.onMoreAction();
          });
      }
    }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 }).borderRadius(18)
      .backgroundColor(this.palette.card).margin({ top: 8 }).alignItems(VerticalAlign.Center);
  }

  @Builder
  private Notice() {
    Row({ space: 10 }) {
      Text(this.message()).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
      if (this.view.state === 'failed' || this.view.state === 'offline') {
        Text(projectStrings(this.language).retry).fontColor(this.palette.control)
          .fontSize(scaledFont(15, this.textSizeIndex)).constraintSize({ minHeight: 44 })
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onRetry());
      }
    }.width('100%').padding(12);
  }

  private buttons(row: ListRow, start: boolean): ListAction[] {
    if (this.selecting) return [];
    return this.actions(row).filter(action =>
      (action === 'pin' || action === 'unpin' || action === 'read' || action === 'unread') === start);
  }

  private swipeTint(action: ListAction, background: boolean): string {
    if (action === 'confirmDelete') return background ? this.palette.dangerTint : this.palette.danger;
    if (action === 'archive' || action === 'pin' || action === 'unpin') {
      return background ? this.palette.infoTint : this.palette.info;
    }
    return background ? this.palette.controlTint : this.palette.control;
  }

  @Builder
  private Swipe(row: ListRow, start: boolean, current?: () => boolean) {
    Row({ space: 10 }) {
      ForEach(this.buttons(row, start), (action: ListAction) => {
        Column({ space: 2 }) {
          YuyuIcon({ icon: swipeIcon(action), iconSize: 18,
            tint: this.swipeTint(action, false) });
          Text(listActionLabel(action, this.language)).fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.swipeTint(action, false));
        }.justifyContent(FlexAlign.Center).constraintSize({ minWidth: 62, minHeight: 56 })
          .padding({ left: 6, right: 6 }).backgroundColor(this.swipeTint(action, true)).borderRadius(28)
          .accessibilityText(listActionLabel(action, this.language)).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.perform(row, action, current));
      }, (action: ListAction): string => action)
    }.padding({ left: start ? 12 : 0, right: start ? 0 : 12 });
  }

  private perform(row: ListRow, action: ListAction, current?: () => boolean): void {
    this.scroller.closeAllSwipeActions();
    if (!this.selecting && (!current || current()) && this.actions(row).includes(action)) this.onAction(row, action);
  }

  private swipe(row: ListRow): SwipeActionOptions {
    const options: SwipeActionOptions = {};
    const current = this.swipeGuard?.(row);
    if (this.buttons(row, true).length) options.start = { builder: (): void => { this.Swipe(row, true, current); } };
    const end = this.buttons(row, false);
    if (end.length) {
      options.end = end.includes('archive') ?
        { builder: (): void => { this.Swipe(row, false, current); }, onAction: (): void => this.perform(row, 'archive', current) } :
        { builder: (): void => { this.Swipe(row, false, current); } };
    }
    return options;
  }

  private toggleCard(row: ListRow): void {
    if (this.selecting) return;
    const id = listRowAnchor(row);
    this.openCards = this.openCards.includes(id) ? this.openCards.filter(key => id !== key) : this.openCards.concat(id);
  }

  private data(row: ListRow): HomeCardData {
    const data = cardData(row, this.language, this.nowMs);
    const children = homeNested(row);
    const task = row.node?.task;
    if (task) {
      workflowCard(data, task, this.away, relativeTimeText(task.endedAt ?? task.updatedAt, this.language, this.nowMs),
        !this.selecting && children.length > 0, this.language);
    } else if (row.session && row.kind === 'session') {
      const asks = row.waiting > 0 && !!this.view.workflowAsks?.includes(row.session.id);
      data.line = sourceRowLine(row.session, this.view.tasks ?? [], asks ? 'asks' : row.waiting || row.running ? 'busy' : 'quiet',
        (at: number): string => relativeTimeText(at, this.language, this.nowMs), this.language);
    }
    if (!task && children.length) {
      const kind = row.members?.length ? 'member' : row.node?.children.length ? 'session' : 'agent';
      data.tag = homeChildren(children.length, this.language, kind);
      const waiting = children.filter(child => child.waiting).length;
      const running = children.filter(child => child.running).length;
      if (waiting && !row.node?.ownWaits) {
        data.subtitle = homeChildren(waiting, this.language, kind, 'wait');
        data.detail = '';
        data.run = undefined;
        data.line = undefined;
      } else if (running && !row.waiting && row.session?.phase !== 'running') {
        data.subtitle = homeChildren(running, this.language, kind, 'run');
        data.detail = '';
        data.run = undefined;
        data.line = undefined;
      }
    }
    if (row.ownerPending) data.detail = [homeWords(this.language).ownerPending, data.detail].filter(part => !!part).join(' · ');
    if (this.selecting) data.tag = undefined;
    data.expanded = !this.selecting && children.length > 0 && (!task || data.unfold !== undefined) &&
      this.openCards.includes(listRowAnchor(row));
    const summary = data.counts ? batchSummary(this.language, row.running, row.waiting, row.batch ?? 0) : homeCardLine(data);
    data.accessibilityLabel = [data.title, summary, data.tag ?? '',
      row.fresh ? homeWords(this.language).unread : ''].filter(s => !!s).join(' ');
    return data;
  }

  private childStatus(child: HomeNested): string {
    const words = homeWords(this.language);
    if (child.step?.state === 'error' || child.session?.phase === 'error') return words.error;
    if (child.waiting) return words.approve;
    if (child.running) return words.busy;
    if (child.step?.state === 'not_reached') return words.notReached;
    if (child.done) return words.done;
    if (child.step?.state === 'waiting') return homeNewSessionStrings(this.language).botPeekQueued;
    return relativeTimeText(child.session?.updatedAt, this.language, this.nowMs);
  }

  private openChild(row: ListRow, child: HomeNested): void {
    if (child.member && row.session) this.onOpenSwarm(row.session.id, child.member);
    else if (child.sessionId) this.onOpenSession(row.hostId, child.sessionId);
  }

  @Builder
  private Children($$: ChildArgs) {
    Column() {
      ForEach($$.children, (child: HomeNested, index: number) => {
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Start }) {
            Column().width(1.5).height(index + 1 === $$.children.length ? 21 : 42)
              .margin({ left: 12, bottom: index + 1 === $$.children.length ? 21 : 0 }).backgroundColor(this.palette.lineStrong);
            if (child.level > 1) {
              Row().width(34).height(20).margin({ left: 12, bottom: 20 })
                .border({ width: { left: 1.5, bottom: 1.5 }, radius: { bottomLeft: 10 }, color: this.palette.lineStrong });
            }
            Stack() {
              if (child.member) {
                SwarmMemberMark({ name: child.title, colorKey: child.member.colorKey, markSize: 20, isDark: this.isDark });
              } else if (child.agentId) {
                YuyuHomeSmallMark({ agentId: child.agentId, markSize: 17, palette: this.palette, isDark: this.isDark });
              } else if (child.step?.state === 'not_reached' || child.step?.state === 'waiting' ||
                child.step?.state === 'running') {
                Circle().width(14).height(14).fill(Color.Transparent).stroke(this.palette.lineStrong).strokeWidth(1.5);
              } else {
                YuyuIcon({ icon: 'user', iconSize: 16, tint: this.palette.ink3 });
              }
            }.width(26).height(26).margin({ left: child.level > 1 ? 40 : 0 }).backgroundColor(this.palette.card);
          }.width(child.level > 1 ? 66 : 38).height(48);
          Text(child.title)
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
          if ((child.step?.rounds ?? 0) > 1) {
            Text(homeRound(child.step?.rounds ?? 0, this.language)).fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink3).constraintSize({ maxWidth: '28%' });
          }
          if (child.waiting || child.running) {
            YuyuHomeStatus({ state: child.waiting ? 'wait' : 'run',
              waiting: child.session?.pendingRequestCount ?? 0,
              palette: this.palette, reduceMotion: this.reduceMotion });
          } else if (child.done) {
            YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.success });
          } else {
            Text(this.childStatus(child)).fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(child.step?.state === 'error' ? this.palette.danger : this.palette.ink3)
              .constraintSize({ maxWidth: '32%' });
          }
        }.padding({ left: 20, right: 16, top: 4, bottom: 4 }).constraintSize({ minHeight: 48 }).width('100%')
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(child.title + ' ' + this.childStatus(child))
          .enabled(!!child.member || !!child.sessionId).onClick((): void => this.openChild($$.row, child));
      }, (child: HomeNested, index: number): string => JSON.stringify([child, index + 1 === $$.children.length]))
    }.width('100%').padding({ bottom: 8 });
  }

  @Builder
  private Card($$: CardArgs) {
    Row({ space: 8 }) {
      if (this.selecting) {
        YuyuIcon({ icon: this.selected.includes($$.row.id) ? 'check-circle' : 'circle', iconSize: 22,
          tint: this.selected.includes($$.row.id) ? this.palette.control : this.palette.ink3 });
      }
      Column() {
        YuyuHomeCard({ data: this.data($$.row), palette: this.palette,
          language: this.language, textSizeIndex: this.textSizeIndex, isDark: this.isDark, reduceMotion: this.reduceMotion,
          childrenContent: (): void => { this.Children({ row: $$.row, children: homeNested($$.row) }); },
          onTag: (): void => this.toggleCard($$.row),
          onTap: (): void => this.onOpen($$.row), onLongPress: (): void => this.onMenu($$.row) });
      }.layoutWeight(1);
    }.width('100%').id(listRowAnchor($$.row)).accessibilitySelected(this.selected.includes($$.row.id));
  }

  build() {
    List({ scroller: this.scroller }) {
      ListItem() {
        Column() {
          if (this.leading) {
            this.leading();
          }
          if (this.showSearch) {
            this.Search();
          }
          if (this.message()) {
            this.Notice();
          }
        }.width('100%');
      }.padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
      ForEach(this.sections, (section: ListSection, index: number) => {
        if (this.folded(section)) {
          ListItem() {
            this.Heading(section, index);
          }.padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
        } else {
          ListItemGroup({ header: this.Heading(section, index) }) {
            LazyForEach(section.rows, (row: ListRow) => {
              ListItem() {
                Column() {
                  this.Card({ row: row });
                }.width('100%').padding({ left: 12, right: 12 });
              }.width('100%').padding({ bottom: 8 }).backgroundColor(this.palette.desk)
                .swipeAction(this.swipe(row));
            }, (row: ListRow): string => `${JSON.stringify([this.identity, String(this.rowVersion)])}:${rowKey(row)}`)
          }
        }
      }, (section: ListSection, index: number): string =>
        JSON.stringify([this.identity, index, section.id, section.title]))
      if (this.view.record?.length && !this.query.trim()) {
        ListItem() {
          this.Record();
        }.padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
      } else if (this.view.record?.length) {
        ForEach(this.view.record ?? [], (run: RecordedWorkflow) => {
          ListItem() {
            WorkflowRecordRow({
              run, faint: this.away !== undefined, palette: this.palette, language: this.language, isDark: this.isDark,
              textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
              onOpen: (): void => this.onOpenTask(run.task.hostId, run.task.id),
            });
          }.padding({ left: 12, right: 12, bottom: 8 }).backgroundColor(this.palette.desk);
        }, (run: RecordedWorkflow): string => run.task.id + recordLine(run, this.nowMs, this.language))
      }
      if (this.archivedCount && !this.query.trim()) {
        ListItem() {
          this.Archived();
        }.padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
      }
      if (this.moreLabel.length > 0) {
        ListItem() {
          this.MoreFooter();
        }.padding({ left: 12, right: 12 }).backgroundColor(this.palette.desk);
      }
    }.sticky(StickyStyle.Header).cachedCount(4).scrollBar(BarState.Auto)
      .width('100%').height('100%').padding({ bottom: 8 });
  }
}

@Component
export struct YuyuListCreate {
  @Prop title: string = '';
  @Prop agentId: string = '';
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      if (this.agentId) {
        YuyuHomeSmallMark({ agentId: this.agentId, markSize: 20, isDark: this.isDark, palette: this.palette });
      }
      Text(this.title).fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
      YuyuIcon({ icon: 'edit', tint: this.palette.ink2, iconSize: 18 });
    }.padding({ left: 18, right: 18, top: 12, bottom: 12 }).constraintSize({ minHeight: 54 })
      .width('calc(100% - 40vp)').margin({ top: 6, bottom: 8 }).borderRadius(27)
      .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.lineSubtle })
      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.title).onClick((): void => this.onTap());
  }
}

@Component
export struct YuyuProjectListPage {
  @Prop @Watch('update') input: ProjectListInput;
  @Prop @Watch('update') nowMs: number = Date.now();
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop undoLabel: string = '';
  onBack: () => void = () => {};
  onRetry: (hostId: string) => void = () => {};
  onSwitchProject: (hostId: string, path: string | null, total: number) => void = () => {};
  // Reuse the host's project menu, including sorting, import, worktrees and project management.
  onProjectMenu: (hostId: string, path: string | null) => void = () => {};
  onOpenPanel: (hostId: string, path: string | null, panel: ProjectPanel) => void = () => {};
  onOpenArchived: (hostId: string, path: string | null) => void = () => {};
  onNewSession: (hostId: string, path: string | null) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenSwarm: (coordinatorId: string, member: SwarmSidebarMember) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenBotWork: (hostId: string, botId: string, path: string, homeHostId?: string) => void = () => {};
  onSessionMenu: (row: ListRow) => void = () => {};
  @Prop actionVersion: number = 0;
  swipeGuard?: (row: ListRow) => () => boolean;
  onSessionAction: (row: ListRow, action: ListAction) => void = () => {};
  onUndo: () => void = () => {};
  @State private query: string = '';
  @State private view: ListView = { state: 'reading', groups: [], total: 0 };
  @State private panels: ProjectPanel[] = [];
  @State private recordShown: boolean = false;
  @StorageLink(RECORD_SINCE_KEY) recordSince: number = 0;
  private scope: string = '';

  aboutToAppear(): void { this.update(); }

  private identity(): string { return JSON.stringify([this.input.hostId, this.input.path]); }

  private update(): void {
    if (this.scope !== this.identity()) {
      this.scope = this.identity();
      this.query = '';
    }
    this.panels = this.query.trim() ? [] : projectPanels(this.input);
    this.view = projectListView(this.input, this.query, this.nowMs);
  }

  private title(): string {
    return this.input.path === null ? projectStrings(this.language).noProject : this.input.name;
  }

  private panelName(panel: ProjectPanel): string {
    const words = sessionListWords(this.language);
    if (panel === 'files') return projectStrings(this.language).files;
    if (panel === 'changes') return words.changes;
    return panel === 'terminal' ? words.terminal : words.routines;
  }

  private panelIcon(panel: ProjectPanel): string {
    return panel === 'changes' ? 'branch' : panel === 'files' ? 'folder' : panel === 'routines' ? 'clock' : 'terminal';
  }

  private enter(row: ListRow): void {
    if (row.hostId !== this.input.hostId) return;
    if (row.kind === 'batch') {
      if (this.input.path === null) return;
      const owner = row.dispatchedBy?.hostId;
      if (owner && owner !== row.hostId) this.onOpenBotWork(row.hostId, row.id, this.input.path, owner);
      else this.onOpenBotWork(row.hostId, row.id, this.input.path);
    } else if (row.kind === 'task') this.onOpenTask(row.hostId, row.id);
    else this.onOpenSession(row.hostId, row.id);
  }

  private backLabel(): string {
    const back = sessionListWords(this.language).back;
    const waiting = this.input.waitingElsewhere ?? 0;
    const copy = sessionStrings(this.language);
    return waiting > 0 ? back + ', ' + formatCount(waiting, copy.needsYouCount, copy.needYouCount) : back;
  }

  @Builder
  private Top() {
    Row({ space: 8 }) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Row() {
          YuyuIcon({ icon: 'back', iconSize: 18, tint: this.palette.ink });
        }.width(44).height(44).justifyContent(FlexAlign.Center).borderRadius(22).backgroundColor(this.palette.card);
        if (this.input.waitingElsewhere) {
          YuyuWaitCount({ count: this.input.waitingElsewhere, palette: this.palette, overEdge: true });
        }
      }.accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.backLabel())
        .onClick((): void => this.onBack());
      Column({ space: 1 }) {
        Text(this.title()).maxFontSize(scaledFont(16, this.textSizeIndex))
          .minFontSize(scaledFont(13, this.textSizeIndex))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD)
          .fontColor(this.palette.ink).fontWeight(FontWeight.Bold).textAlign(TextAlign.Center);
        Text([this.input.hostName, this.input.branch ?? ''].filter(s => !!s).join(' · '))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3).textAlign(TextAlign.Center)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD);
      }.layoutWeight(1).constraintSize({ minHeight: 44 }).justifyContent(FlexAlign.Center)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText([this.title(), this.input.hostName, this.input.branch ?? '',
          projectStrings(this.language).switchProjectHint].filter(s => !!s).join(' '))
        .onClick((): void => this.onSwitchProject(this.input.hostId, this.input.path, this.view.total));
      Row() {
        YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
      }.width(44).height(44).justifyContent(FlexAlign.Center).backgroundColor(this.palette.card).borderRadius(22)
        .accessibilityText(sessionListWords(this.language).more).accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => this.onProjectMenu(this.input.hostId, this.input.path));
    }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 });
  }

  private away(): string | undefined {
    if (this.input.phase !== 'offline') return undefined;
    const reading = this.input.home.readings.find(item => item.hostId === this.input.hostId);
    return relativeTimeText(reading?.offlineSince, this.language, this.nowMs);
  }

  private moved(): string[] {
    return this.query.trim() ? [] : movedNotice(this.view.record ?? [], this.recordSince, this.language);
  }

  @Builder
  private RecordSheet() {
    WorkflowRecordList({
      runs: this.view.record ?? [], faint: this.input.phase === 'offline', palette: this.palette, language: this.language,
      isDark: this.isDark, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
      onClose: (): void => { this.recordShown = false; },
      onOpen: (taskId: string): void => {
        this.recordShown = false;
        this.onOpenTask(this.input.hostId, taskId);
      },
    });
  }

  @Builder
  private Lead() {
    this.Panels();
    if (this.moved().length) {
      WorkflowMovedNotice({ lines: this.moved(), palette: this.palette, language: this.language,
        textSizeIndex: this.textSizeIndex, onRead: (): void => { this.recordSince = 0; } })
        .margin({ bottom: 8 });
    }
  }

  @Builder
  private Panels() {
    if (this.panels.length) {
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Stretch }) {
        ForEach(this.panels, (panel: ProjectPanel) => {
          Column({ space: 6 }) {
            YuyuIcon({ icon: this.panelIcon(panel), iconSize: 20, tint: this.palette.ink });
            Text(this.panelName(panel)).fontSize(scaledFont(12.5, this.textSizeIndex)).textAlign(TextAlign.Center)
              .fontWeight(FontWeight.Medium).fontColor(this.palette.ink2).wordBreak(WordBreak.BREAK_WORD);
          }.flexGrow(1).width(this.textSizeIndex > 2 ? 'calc(50% - 8vp)' : 'calc(25% - 8vp)')
            .margin(4).constraintSize({ minWidth: 68, minHeight: 62 }).justifyContent(FlexAlign.Center).padding(6)
            .backgroundColor(this.palette.card).borderRadius(18).accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.panelName(panel))
            .onClick((): void => {
              if (this.panels.includes(panel)) this.onOpenPanel(this.input.hostId, this.input.path, panel);
            });
        }, (panel: ProjectPanel): string => panel)
      }.width('100%').margin({ bottom: 6 });
    }
  }

  build() {
    Column() {
      Column() {
      this.Top();
      YuyuSessionList({
        identity: this.identity(), rowVersion: this.actionVersion, swipeGuard: this.swipeGuard,
        view: this.view, query: this.query, nowMs: this.nowMs,
        palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex,
        isDark: this.isDark, reduceMotion: this.reduceMotion,
        placeholder: this.input.phase === 'ready' ? listSearch(this.language, this.view.total, false) :
          sessionListWords(this.language).search,
        noResultsLabel: this.query.trim() ? sessionListWords(this.language).noResults + ' · “' + this.query.trim() + '”' : '',
        leading: (): void => { this.Lead(); }, away: this.away(),
        archivedCount: listArchiveCount(this.input.archivedCount, this.input.missing),
        onOpenArchived: (): void => { if (!this.query.trim()) this.onOpenArchived(this.input.hostId, this.input.path); },
        onOpenRecord: (): void => { this.recordShown = true; },
        onOpenTask: (hostId: string, taskId: string): void => this.onOpenTask(hostId, taskId),
        onQuery: (query: string): void => { this.query = query; this.update(); },
        onRetry: (): void => this.onRetry(this.input.hostId),
        onOpenSession: this.onOpenSession, onOpenSwarm: this.onOpenSwarm,
        onOpen: (row: ListRow): void => this.enter(row), onMenu: (row: ListRow): void => this.onSessionMenu(row),
        actions: (row: ListRow): ListAction[] => sessionActions(this.input, row),
        onAction: (row: ListRow, action: ListAction): void => this.onSessionAction(row, action),
      }).layoutWeight(1);
      if (this.undoLabel) {
        Text(this.undoLabel + ' · ' + sessionListWords(this.language).undo).fontColor(this.palette.control)
          .fontSize(scaledFont(15, this.textSizeIndex)).padding(12).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onUndo());
      }
      if (listCan(this.input, 'sessions.create')) {
        YuyuListCreate({ palette: this.palette, textSizeIndex: this.textSizeIndex, isDark: this.isDark,
          agentId: this.input.defaultAgent ?? '', title: this.input.path === null ? sessionListWords(this.language).create :
            sessionListWords(this.language).newSession.replace('{name}', this.title()),
          onTap: (): void => this.onNewSession(this.input.hostId, this.input.path) });
      }
      }.width('100%').height('100%').constraintSize({ maxWidth: 680 })
      .padding({ top: this.topInset, bottom: this.bottomInset });
    }.width('100%').height('100%').alignItems(HorizontalAlign.Center).backgroundColor(this.palette.desk)
      .bindSheet($$this.recordShown, this.RecordSheet, {
        height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        onWillAppear: (): void => backSteps.notifyCover(),
      });
  }
}
