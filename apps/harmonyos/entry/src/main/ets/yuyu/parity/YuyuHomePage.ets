import { sessionReasonText } from '../../components/RequestCopy';
import { SwarmMemberMark } from '../../components/SwarmMarks';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { SwarmSidebarMember } from '../../state/SwarmProtocol';
import type { BotView, HostSummary, TaskStepSummary } from '@yuyu/kit';
import { relativeTimeText } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { YuyuHomeCard, YuyuHomeHeading, YuyuHomeShorten, YuyuHomeSmallMark, YuyuHomeStatus } from './YuyuHomeCards';
import type { HomeCardData, HomeFace, HomeHeadingData, HomeRingStep } from './YuyuHomeCards';
import { homeCan, homeNested, homeOnline, homeSelection, homeStack, homeView, retainHomeOrder } from './YuyuHomeModel';
import type { HomeBlock, HomeInput, HomeLine, HomeMode, HomeNested, HomeSection, HomeSelection, HomeStack, HomeTab, HomeView } from './YuyuHomeModel';
import { homeAll, homeChildren, homeOther, homeRound, homeStep, homeRunning, homeSent, homeTotal, homeWaiting, homeWords } from './YuyuHomeText';

interface HomeRow {
  key: string;
  block: HomeBlock;
  heading?: HomeHeadingData;
  line?: HomeLine;
  card?: HomeCardData;
  mode?: HomeMode;
  shorten?: string;
  stack?: HomeStack;
  children?: HomeNested[];
}

interface HomeItemArg {
  row: HomeRow;
}

class HomeRows implements IDataSource {
  private rows: HomeRow[] = [];
  private listeners: Set<DataChangeListener> = new Set();

  replace(rows: HomeRow[]): void {
    this.rows = rows;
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
  @Prop @Watch('update') input: HomeInput;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('update') nowMs: number = Date.now();
  @Prop @Watch('update') maxCount: number = 5;
  @Prop @Watch('update') shortCount: number = 1;
  @Prop @Watch('resetModes') modesVersion: number = 0;
  @BuilderParam topBar?: () => void;
  onReadMode: (key: string) => HomeMode | undefined = () => undefined;
  onWriteMode: (key: string, mode: HomeMode) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenSwarm: (coordinatorId: string, member: SwarmSidebarMember) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenProjectList: (hostId: string, path: string | null) => void = () => {};
  onOpenBotChats: (hostId: string, botId: string, tab: HomeTab) => void = () => {};
  onOpenBotWork: (hostId: string, botId: string, path: string) => void = () => {};
  onNewSession: (hostId: string, path: string | null) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onRetry: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onRepairPairing: () => void = () => {};
  onOpenUpdates: (hostId: string) => void = () => {};
  onDisplayOptions: () => void = () => {};
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};

  @State private view: HomeView = { sections: [], empty: false, pair: false, failedPairing: false };
  @State private lanes: HomeLane[] = [];
  private list: ListScroller = new ListScroller();
  private expanded: Set<string> = new Set<string>();
  private modes: Map<string, HomeMode> = new Map();
  private lastOrder: Map<string, string[]> = new Map();

  resetModes(): void {
    this.modes.clear();
    this.update();
  }

  private saved(key: string): HomeMode | undefined {
    return this.modes.get(key) ?? this.onReadMode(key);
  }

  private setMode(key: string, mode: HomeMode): void {
    this.modes.set(key, mode);
    this.onWriteMode(key, mode);
    this.update();
  }

  aboutToAppear(): void {
    this.update();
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
      kind: bot ? 'bot' : 'project', title, face: bot ? homeFace(bot) : undefined, agentId: bot?.agentId,
      icon: project?.icon, noProject: !project, collapsed: !open,
      detail: this.input.layout === 'flat' ? block.host.name : '',
      running: block.running, waiting: block.waiting,
      runningText: block.running ? homeRunning(block.running, this.language) : '',
      waitingText: block.waiting ? homeWaiting(block.waiting, this.language) : '',
      total: bot ? homeTotal(block.lines.length, true, this.language) : String(block.lines.length),
      addLabel: homeCan(block.host, block.reading, bot ? 'bots.newChat' : 'sessions.create') && !bot?.paused ?
        (bot ? w.newChat : w.newSession) + ' · ' + title : '',
    };
    data.accessibilityLabel = this.label(data);
    return data;
  }

  private card(block: HomeBlock, line: HomeLine): HomeCardData {
    const w = homeWords(this.language);
    const s = line.session;
    const plan = s?.plan;
    const active = plan?.current?.text ?? s?.attention ?? '';
    const progress = plan && plan.total > 0 ? plan.done + '/' + plan.total : '';
    const ago = relativeTimeText(line.updatedAt, this.language, this.nowMs);
    const pinned = block.kind === 'pinned' ? (s?.projectName || line.node?.task?.projectName || w.noProject) : '';
    const host = this.input.layout === 'flat' || (block.kind === 'pinned' && this.input.hosts.length > 1) ?
      block.host.name : '';
    const state = line.waiting ? (s?.needsYouReason ? sessionReasonText(s.needsYouReason, this.language) : w.approve) : line.running ? w.busy : line.failed ? w.error : s?.lastTurn ? w.done : '';
    const detail = line.waiting ? s?.attention : line.failed ? s?.lastTurn?.error :
      line.running ? [active, progress].filter((v: string): boolean => !!v).join(' · ') : ago;
    const title = line.title || (line.chat?.kind === 'main' ? w.main : w.chat);
    return {
      title, subtitle: state, detail: [pinned, host, detail ?? ''].filter((v: string): boolean => !!v).join(' · '),
      agentId: line.agentId, agentName: s?.agentName, channel: line.channel,
      state: line.waiting ? 'wait' : line.running ? 'run' : line.failed ? 'error' : line.fresh ? 'new' : 'read',
      waiting: line.waiting, unread: line.fresh,
      accessibilityLabel: [title, pinned, host, state, detail ?? '', line.fresh ? w.unread : ''].join(' '),
    };
  }

  private decorate(data: HomeCardData, line: HomeLine, key: string, children: HomeNested[]): void {
    const task = line.node?.task;
    const w = homeWords(this.language);
    const bot = line.dispatchedBy;
    if (bot && line.batch) {
      data.face = homeFace(bot);
      data.stacked = true;
      const counts: string[] = [];
      if (line.running) counts.push(homeRunning(line.running, this.language));
      if (line.waiting) counts.push(homeWaiting(line.waiting, this.language));
      counts.push(homeTotal(line.batch, false, this.language));
      data.subtitle = counts[0];
      data.detail = counts.slice(1).join(' · ');
    } else if (bot) {
      data.badge = homeFace(bot);
    }
    if (task) {
      data.ring = task.steps.map((step: TaskStepSummary): HomeRingStep => {
        if (step.state === 'done') return 'done';
        if (step.state === 'running') return 'run';
        if (step.state === 'error') return 'error';
        return step.state === 'needs_you' || step.state === 'waiting' ? 'wait' : 'idle';
      });
      const current = task.steps.find((step: TaskStepSummary): boolean =>
        step.state === 'running' || step.state === 'needs_you' || step.state === 'error');
      if (current) data.detail = current.name;
      if (task.status === 'done') data.subtitle = w.done;
      if (children.length) data.tag = homeStep(task.status === 'running' ? task.at ?? 0 : 0, task.steps.length, this.language);
    } else if (children.length) {
      const kind = line.members?.length ? 'member' : line.node?.children.length ? 'session' : 'agent';
      data.tag = homeChildren(children.length, this.language, kind);
      const waiting = children.filter((child: HomeNested): boolean => child.waiting).length;
      const running = children.filter((child: HomeNested): boolean => child.running).length;
      if ((waiting && !line.node?.ownWaits) || (running && !line.waiting && line.session?.phase !== 'running')) {
        data.subtitle = homeChildren(waiting || running, this.language, kind, waiting ? 'wait' : 'run');
        data.detail = '';
      }
    }
    data.expanded = children.length > 0 && this.expanded.has(key);
    data.accessibilityLabel = [data.title, data.subtitle, data.detail ?? '', data.tag ?? '', line.fresh ? w.unread : ''].join(' ');
  }

  private showChildren(row: HomeRow): void {
    if (this.expanded.has(row.key)) this.expanded.delete(row.key);
    else this.expanded.add(row.key);
    this.update();
  }

  private openChild(row: HomeRow, child: HomeNested): void {
    if (child.member && row.line?.session) this.onOpenSwarm(row.line.session.id, child.member);
    else if (child.sessionId) this.onOpenSession(row.block.host.id, child.sessionId);
  }

  private childStatus(child: HomeNested): string {
    const w = homeWords(this.language);
    if (child.step?.state === 'error' || child.session?.phase === 'error') return w.error;
    if (child.step?.state === 'not_reached') return w.notReached;
    if (child.waiting) return w.approve;
    if (child.running) return w.busy;
    if (child.done) return w.done;
    return relativeTimeText(child.session?.updatedAt, this.language, this.nowMs);
  }

  private tail(block: HomeBlock, choice: HomeSelection, stack: HomeStack): HomeRow {
    const w = homeWords(this.language);
    const status = homeOther(stack.running, stack.waiting, stack.fresh, this.language);
    const title = stack.kind === 'sent' ? homeSent(stack.total, this.language) :
      homeAll(stack.total, stack.kind === 'chats', this.language);
    const card: HomeCardData = {
      title, stacked: true, marks: stack.marks, shortened: choice.mode === 'short',
      toggleLabel: choice.canShorten ? (choice.mode === 'short' ? w.more : w.less) : '',
      subtitle: status[0] ?? stack.names.map((name: string): string => name || w.chat).join(' · '),
      detail: status.slice(1).join(' · '),
    };
    return { key: 'tail:' + block.key, block, stack, card, mode: choice.mode };
  }

  private openStack(row: HomeRow): void {
    const block = row.block;
    if (block.bot) {
      this.onOpenBotChats(block.host.id, block.bot.id, row.stack?.kind === 'sent' ? 'sent' : 'chats');
    } else {
      this.onOpenProjectList(block.host.id, block.project?.project?.path ?? null);
    }
  }

  private rows(section: HomeSection): HomeRow[] {
    const rows: HomeRow[] = [];
    if (this.saved(section.key) === 'closed') return rows;
    for (const block of section.blocks) {
      const choice = homeSelection(block, this.saved(block.key), this.maxCount, this.shortCount);
      const open = choice.mode !== 'closed';
      if (block.kind !== 'pinned') {
        const heading = this.blockTitle(block, open);
        const previous = rows[rows.length - 1]?.heading;
        if (heading.kind === 'project' && heading.collapsed && previous?.kind === 'project' && previous.collapsed) {
          previous.joinBelow = true;
          heading.joinAbove = true;
        }
        rows.push({ key: block.key, block, heading, mode: choice.mode });
      }
      if (open) {
        for (const line of choice.visible) {
          const key = JSON.stringify([block.key, line.key]);
          const card = this.card(block, line);
          const children = homeNested(line);
          this.decorate(card, line, key, children);
          rows.push({ key, block, line, card, children });
        }
        const stack = homeStack(block, choice);
        if (stack) {
          rows.push(this.tail(block, choice, stack));
        } else if (choice.canShorten) {
          const w = homeWords(this.language);
          rows.push({ key: 'size:' + block.key, block, mode: choice.mode,
            shorten: choice.mode === 'short' ? w.more : w.less });
        }
      }
    }
    return rows;
  }

  private rowKey(row: HomeRow): string {
    return row.key + JSON.stringify([row.heading, row.card, row.card?.expanded ? row.children : undefined, row.mode, row.shorten, row.block.reading, row.block.host.connection,
      row.line?.session?.id, row.line?.node?.task?.id]);
  }

  update(): void {
    this.view = homeView(this.input);
    const lanes: HomeLane[] = [];
    const next = new Map<string, string[]>();
    for (const section of this.view.sections) {
      for (const block of section.blocks) {
        const orderKey = block.key + '/' + (block.project?.project?.sessionSort ?? 'activity');
        retainHomeOrder(block, this.lastOrder.get(orderKey) ?? []);
        next.set(orderKey, block.lines.map((line: HomeLine): string => line.key));
      }
      const heading = this.sectionTitle(section);
      const key = JSON.stringify([section.key, heading, section.state, section.hidden, section.host?.signal,
        section.host?.connectionReason, section.reading, this.language]);
      const existing = this.lanes.find((lane: HomeLane): boolean => lane.key === key);
      const rows = existing?.rows ?? new HomeRows();
      rows.replace(this.rows(section));
      lanes.push({ key, section, heading, rows });
    }
    this.lastOrder = next;
    this.lanes = lanes;
  }

  private headerTap(section: HomeSection): void {
    this.setMode(section.key, this.saved(section.key) === 'closed' ? 'full' : 'closed');
  }

  private headingTap(block: HomeBlock, mode: HomeMode): void {
    if (block.drilldown) {
      this.onOpenProjectList(block.host.id, block.project?.project?.path ?? null);
      return;
    }
    this.setMode(block.key, mode === 'closed' ? 'full' : 'closed');
  }

  private toggle(row: HomeRow): void {
    this.setMode(row.block.key, row.mode === 'short' ? 'full' : 'short');
  }

  private add(block: HomeBlock): void {
    if (block.bot) this.onNewChat(block.host.id, block.bot.id);
    else this.onNewSession(block.host.id, block.project?.project?.path ?? null);
  }

  private openLine(block: HomeBlock, line: HomeLine): void {
    if (line.batch && line.dispatchedBy && block.project?.project) {
      this.onOpenBotWork(block.host.id, line.dispatchedBy.id, block.project.project.path);
      return;
    }
    if (line.bot && line.chat) this.onOpenChat(line.hostId, line.bot.id, line.chat.id);
    else if (line.node?.task) this.onOpenTask(line.hostId, line.node.task.id);
    else if (line.session) this.onOpenSession(line.hostId, line.session.id);
  }

  @Builder
  private Header(lane: HomeLane) {
    if (lane.heading) {
      YuyuHomeHeading({ data: lane.heading, palette: this.palette, textSizeIndex: this.textSizeIndex,
        isDark: this.isDark, reduceMotion: this.reduceMotion,
        onTap: (): void => this.headerTap(lane.section), onLongPress: (): void => this.onDisplayOptions(),
        onAdd: (): void => this.onNewSession(lane.section.host?.id ?? '', null) });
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
              } else {
                YuyuIcon({ icon: child.startedHere ? 'message' : 'user', iconSize: 16, tint: this.palette.ink3 });
              }
            }.width(26).height(26).borderRadius(13).backgroundColor(this.palette.card)
              .margin({ left: child.level > 1 ? 40 : 0 });
          }.height(42).width(child.level > 1 ? 66 : 38);
          Text(child.startedHere ? homeWords(this.language).started : child.title)
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
          if ((child.step?.rounds ?? 0) > 1) {
            Text(homeRound(child.step?.rounds ?? 0, this.language))
              .fontSize(scaledFont(13.5, this.textSizeIndex)).fontColor(this.palette.ink3);
          }
          if (child.waiting || child.running) {
            YuyuHomeStatus({ state: child.waiting ? 'wait' : 'run', palette: this.palette, reduceMotion: this.reduceMotion });
          } else if (child.done) {
            YuyuIcon({ icon: 'check', tint: this.palette.success, iconSize: 16 });
          } else {
            Text(this.childStatus(child)).fontSize(scaledFont(13.5, this.textSizeIndex))
              .constraintSize({ maxWidth: '36%' }).fontColor(child.step?.state === 'error' ?
                this.palette.danger : this.palette.ink3);
          }
        }.padding({ left: 20, right: 16 }).constraintSize({ minHeight: 42 }).width('100%')
          .enabled(!!child.sessionId || !!child.member)
          .accessibilityText(child.title + ' · ' + this.childStatus(child))
          .onClick((): void => this.openChild($$.row, child));
      }, (child: HomeNested): string => child.key + JSON.stringify(child))
    }.width('100%').padding({ bottom: 9 });
  }

  @Builder
  private Item($$: HomeItemArg) {
    if ($$.row.heading) {
      YuyuHomeHeading({ data: $$.row.heading, palette: this.palette, textSizeIndex: this.textSizeIndex,
        isDark: this.isDark, reduceMotion: this.reduceMotion, onTap: (): void => this.headingTap($$.row.block, $$.row.mode ?? 'closed'),
        onAdd: (): void => this.add($$.row.block) });
    } else if ($$.row.shorten) {
      YuyuHomeShorten({ label: $$.row.shorten, shortened: $$.row.mode === 'short',
        palette: this.palette, textSizeIndex: this.textSizeIndex, onTap: (): void => this.toggle($$.row) });
    } else if ($$.row.card && $$.row.stack) {
      YuyuHomeCard({ data: $$.row.card, palette: this.palette, textSizeIndex: this.textSizeIndex,
        language: this.language, isDark: this.isDark, reduceMotion: this.reduceMotion,
        onTap: (): void => this.openStack($$.row), onToggle: (): void => this.toggle($$.row) });
    } else if ($$.row.card && $$.row.line) {
      YuyuHomeCard({ data: $$.row.card, palette: this.palette, textSizeIndex: this.textSizeIndex,
        language: this.language, isDark: this.isDark, reduceMotion: this.reduceMotion,
        onTag: (): void => this.showChildren($$.row),
        childrenContent: (): void => { this.Children({ row: $$.row }); },
        onTap: (): void => { if ($$.row.line) this.openLine($$.row.block, $$.row.line); } });
    }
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

  private retry(section: HomeSection): void {
    if (this.needsUpdate(section)) this.onOpenUpdates(section.host?.id ?? '');
    else if (section.state === 'failed' || section.state === 'offline') this.onRetry(section.host?.id ?? '');
    else this.onDisplayOptions();
  }

  @Builder
  private Notice(section: HomeSection) {
    Row({ space: 12 }) {
      Text(this.notice(section)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2)
        .layoutWeight(1);
      if (section.state === 'failed' || section.host?.signal === 'unreachable') {
        Text(homeWords(this.language).retry).fontColor(this.palette.control)
          .fontSize(scaledFont(15, this.textSizeIndex));
      }
    }.padding({ left: 16, right: 16, top: 10, bottom: 10 }).constraintSize({ minHeight: 48 })
      .width('100%').backgroundColor(this.palette.card).borderRadius(18)
      .enabled(this.needsUpdate(section) || section.state === 'failed' || section.state === 'offline' || section.hidden > 0)
      .accessibilityText(this.notice(section)).onClick((): void => this.retry(section));
  }

  build() {
    Column() {
      if (this.topBar) {
        this.topBar();
      }
      List({ scroller: this.list, space: 14 }) {
        if (this.view.failedPairing || this.view.pair || this.view.empty) {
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
          }
        }
        ForEach(this.lanes, (lane: HomeLane) => {
          ListItemGroup({ header: this.Header(lane) }) {
            if (this.notice(lane.section)) {
              ListItem() {
                this.Notice(lane.section);
              }.margin({ bottom: 8 });
            }
            LazyForEach(lane.rows, (row: HomeRow) => {
              ListItem() {
                this.Item({ row: row });
              }.margin({ bottom: row.heading && (!row.heading.collapsed || row.heading.joinBelow) ? 0 : 8 });
            }, (row: HomeRow): string => this.rowKey(row))
          }
        }, (lane: HomeLane): string => lane.key)
      }.sticky(StickyStyle.Header).cachedCount(4).layoutWeight(1).width('100%')
        .padding({ left: 12, right: 12 }).contentEndOffset(this.bottomInset)
        .onDidScroll((offset: number): void => this.onDockScroll(offset, this.list.currentOffset().yOffset <= 0));
    }.padding({ top: this.topInset }).width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
