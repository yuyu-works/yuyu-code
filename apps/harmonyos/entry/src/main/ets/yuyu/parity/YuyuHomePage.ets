import { sessionReasonText } from '../../components/RequestCopy';
import type { BotView, HostSummary } from '@yuyu/kit';
import { relativeTimeText } from '../../theme/BotV2Strings';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { YuyuHomeCard, YuyuHomeHeading } from './YuyuHomeCards';
import type { HomeCardData, HomeFace, HomeHeadingData } from './YuyuHomeCards';
import { homeCan, homeOnline, homeView } from './YuyuHomeModel';
import type { HomeBlock, HomeInput, HomeLine, HomeSection, HomeView } from './YuyuHomeModel';
import { homeRunning, homeTotal, homeWaiting, homeWords } from './YuyuHomeText';

interface HomeRow {
  key: string;
  block: HomeBlock;
  heading?: HomeHeadingData;
  line?: HomeLine;
  card?: HomeCardData;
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
  @BuilderParam topBar?: () => void;
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenProjectList: (hostId: string, path: string | null) => void = () => {};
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
  private folds: Map<string, boolean> = new Map();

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
      reconnecting, collapsed: this.folds.get(group.key) ?? false,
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
    const host = this.input.layout === 'flat' || block.kind === 'pinned' ? block.host.name : '';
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

  private rows(section: HomeSection): HomeRow[] {
    const rows: HomeRow[] = [];
    if (this.folds.get(section.key)) return rows;
    for (const block of section.blocks) {
      const open = !block.drilldown && (this.folds.get(block.key) ?? block.open);
      if (block.kind !== 'pinned') {
        const heading = this.blockTitle(block, open);
        const previous = rows[rows.length - 1]?.heading;
        if (heading.kind === 'project' && heading.collapsed && previous?.kind === 'project' && previous.collapsed) {
          previous.joinBelow = true;
          heading.joinAbove = true;
        }
        rows.push({ key: block.key, block, heading });
      }
      if (open) {
        for (const line of block.lines) {
          rows.push({ key: JSON.stringify([block.key, line.key]), block, line, card: this.card(block, line) });
        }
      }
    }
    return rows;
  }

  private rowKey(row: HomeRow): string {
    return row.key + JSON.stringify([row.heading, row.card, row.block.reading, row.block.host.connection,
      row.line?.session?.id, row.line?.node?.task?.id]);
  }

  update(): void {
    this.view = homeView(this.input);
    const lanes: HomeLane[] = [];
    for (const section of this.view.sections) {
      const heading = this.sectionTitle(section);
      const key = JSON.stringify([section.key, heading, section.state, section.hidden, section.host?.signal,
        section.host?.connectionReason, section.reading, this.language]);
      const existing = this.lanes.find((lane: HomeLane): boolean => lane.key === key);
      const rows = existing?.rows ?? new HomeRows();
      rows.replace(this.rows(section));
      lanes.push({ key, section, heading, rows });
    }
    this.lanes = lanes;
  }

  private headerTap(section: HomeSection): void {
    this.folds.set(section.key, !this.folds.get(section.key));
    this.update();
  }

  private headingTap(block: HomeBlock): void {
    if (block.drilldown) {
      this.onOpenProjectList(block.host.id, block.project?.project?.path ?? null);
      return;
    }
    this.folds.set(block.key, !(this.folds.get(block.key) ?? block.open));
    this.update();
  }

  private add(block: HomeBlock): void {
    if (block.bot) this.onNewChat(block.host.id, block.bot.id);
    else this.onNewSession(block.host.id, block.project?.project?.path ?? null);
  }

  private openLine(line: HomeLine): void {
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
  private Item($$: HomeItemArg) {
    if ($$.row.heading) {
      YuyuHomeHeading({ data: $$.row.heading, palette: this.palette, textSizeIndex: this.textSizeIndex,
        isDark: this.isDark, reduceMotion: this.reduceMotion, onTap: (): void => this.headingTap($$.row.block),
        onAdd: (): void => this.add($$.row.block) });
    } else if ($$.row.card && $$.row.line) {
      YuyuHomeCard({ data: $$.row.card, palette: this.palette, textSizeIndex: this.textSizeIndex,
        language: this.language, isDark: this.isDark, reduceMotion: this.reduceMotion,
        onTap: (): void => { if ($$.row.line) this.openLine($$.row.line); } });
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
