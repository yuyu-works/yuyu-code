import { marketControls } from '../YuyuMarketText';
import { image } from '@kit.ImageKit';
import { formatTerminalNameList, marketplaceAttentionReason, workflowStepAt } from '@yuyu/kit';
import type { ArtifactSummary, MarketplaceInstalledItem, Routine, TaskViewSummary } from '@yuyu/kit';
import { cachedArtifactPreview } from '../../components/ArtifactPreview';
import { GlassButton, TitlePill } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { artifactCopy } from '../../theme/ArtifactStrings';
import { botV2Strings } from '../../theme/BotV2Strings';
import { homeNewSessionStrings } from '../../theme/HomeNewSessionStrings';
import { marketplaceCategoryLabel, marketplaceKindIcon, marketplaceStrings } from '../../theme/MarketplaceStrings';
import { BarSize, DrawerSize, HomeSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { providersThemesStrings } from '../../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { usageFilterStrings } from '../../theme/UsageFilterStrings';
import { formatRelativeTimestamp } from '../../theme/WorkflowStrings';
import {
  taskBlockedReasonText,
  taskPausedLibraryLine,
  taskStuckReasonText,
} from '../YuyuTaskStopText';
import { partsWords } from '../YuyuParityText';
import { currentRetryStep, libraryModel } from './YuyuLibraryModel';
import type { LibraryArea, LibraryDisplay, LibraryGroup, LibraryInstalledGroup, LibraryItem, LibraryNotice,
  LibraryProject, LibraryRead, LibraryScope, LibraryTask, TaskStand } from './YuyuLibraryModel';
import { libraryWords, LibraryWords } from './YuyuLibraryText';

export type ArtifactDestination = 'all' | 'byProject' | 'trash';

// The workflow list is a second route using this component with allTasks set.
// It always covers all computers, leaving the Library instance's scope intact.
@Component
export struct YuyuLibraryPage {
  @ObjectLink @Watch('refresh') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop @Watch('refresh') strings: YuyuStrings;
  @Prop @Watch('refresh') reads: LibraryRead[] = [];
  @Prop @Watch('refresh') loading: boolean = false;
  @Prop restoration: number = 0;
  @Prop @Watch('refresh') allTasks: boolean = false;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @StorageProp(INSTANCE_STATE_KEY) @Watch('refresh') instance: InstanceViewSnapshot = emptyInstanceSnapshot();

  onBack: () => void = () => {};
  onAddComputer: (revision: number) => void = () => {};
  onCreate: () => void = () => {};
  onRetry: (hostId?: string, area?: LibraryArea) => void = () => {};
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};
  onOpenArtifacts: (destination: ArtifactDestination, hostId?: string, project?: string) => void = () => {};
  onOpenRoutines: () => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenTasks: () => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onTaskActions: (hostId: string, taskId: string) => void = () => {};
  onRetryStep: (hostId: string, taskId: string, stepId: string) => void = () => {};
  onOpenMarket: (hostId: string, space: 'discover' | 'installed') => void = () => {};
  onMarketItem: (hostId: string, item: MarketplaceInstalledItem, answer: boolean) => void = () => {};
  onUpdate: (items: LibraryItem[]) => void = () => {};

  @State private page: LibraryDisplay = libraryModel({ hosts: [], projects: [], reads: [], artifacts: [],
    tasks: [], views: [], taskSessions: [], language: 'en', allowMarket: false, loading: true }, {}, false);
  @State private menu: boolean = false;
  @State private installedExpanded: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  @State private stageWidth: number = 0;
  @State private now: number = Date.now();
  private active: boolean = false;
  private expanded: boolean = false;
  private timer: number = -1;
  private selection: LibraryScope = {};

  aboutToAppear(): void {
    this.active = true;
    this.refresh();
    this.timer = setInterval((): void => { this.now = Date.now(); }, 30000);
  }

  aboutToDisappear(): void {
    this.active = false;
    this.menu = false;
    clearInterval(this.timer);
    this.timer = -1;
  }

  private words(): LibraryWords { return libraryWords(this.strings.language); }
  private font(value: number): number { return scaledFont(value, this.store.textSizeIndex); }

  private refresh(): void {
    if (!this.active) return;
    const store = this.store;
    const projects: LibraryProject[] = [];
    const reads: LibraryRead[] = [];
    const tasks = store.tasks;
    for (const host of store.hosts) {
      const id = host.id;
      const read = this.reads.find(r => r.hostId === id);
      for (const project of store.projectsForHost(id)) {
        projects.push({ hostId: id, path: project.path, name: project.name });
      }
      reads.push({ hostId: id, revision: read?.revision, skills: read?.skills,
        artifacts: read?.artifacts === 'unsupported' ? 'unsupported' :
          store.artifactLoading.includes(id) ? 'loading' :
            store.artifactFailures.includes(id) ? 'failed' : read?.artifacts,
        tasks: read?.tasks, retryStep: read?.retryStep,
        market: read?.updating && read.installed ? 'ready' : read?.market, installed: read?.installed,
        updates: read?.updates, updating: read?.updating });
    }
    const views: TaskViewSummary[] = [];
    for (const task of tasks) {
      const view = store.taskViewFor(task.hostId, task.id);
      if (view) views.push(view);
    }
    this.page = libraryModel({ hosts: store.hosts, reads, projects, tasks, views,
      taskSessions: store.taskSessions, artifacts: this.allTasks ? [] : store.artifacts,
      language: this.strings.language, now: Date.now(), loading: this.loading,
      unreadable: store.hostsUnread || store.unreadableHostIds.length > 0,
      allowMarket: !this.allTasks && this.instance.initialized && this.instance.policy.allowPublicMarketplace },
      this.allTasks ? {} : this.selection, this.expanded);
    if (!this.allTasks) this.selection = this.page.scope;
    if (!store.hosts.length) this.menu = false;
  }

  private select(next: LibraryScope): void {
    this.installedExpanded = false;
    this.selection = next;
    this.refresh();
  }

  private filterName(): string {
    return this.page.name || artifactCopy(this.strings.language).allProjects;
  }

  // The shared pill is single-line. Keep long names in the wrapping content.
  private longFilter(): boolean {
    return this.page.name.length * this.font(TypeSize.detail) >
      Math.max(0, this.stageWidth - 2 * (BarSize.edge + BarSize.button));
  }

  private filters(): PopEntry[] {
    const scope = this.page.scope;
    const items = [PopEntry.row(artifactCopy(this.strings.language).allProjects, 'layers',
      (): void => this.select({})).checked(!scope.hostId)];
    const several = this.store.hosts.length > 1;
    if (several) {
      items.push(PopEntry.line());
      for (const h of this.store.hosts) {
        items.push(PopEntry.host(h.name, h.platform, (): void => this.select({ hostId: h.id }))
          .checked(scope.hostId === h.id && scope.project === undefined));
      }
    }
    for (const h of this.store.hosts) {
      const projects = this.page.projects.filter(p => p.hostId === h.id);
      if (!projects.length) continue;
      items.push(PopEntry.line());
      if (several) items.push(PopEntry.head(h.name));
      const rows = projects.map((project: LibraryProject): PopEntry =>
        PopEntry.row(project.name, 'folder', (): void => this.select({ hostId: h.id, project: project.path }))
          .checked(scope.hostId === h.id && scope.project === project.path));
      for (const item of rows.slice(0, 12)) items.push(item);
      if (rows.length > 12) {
        const rest = rows.slice(12);
        items.push(PopEntry.further(this.strings.ovMore, 'more', String(rest.length), rest)
          .checked(rest.some(item => item.on)));
      }
    }
    return items;
  }

  private showMenu(): void {
    const ui = this.getUIContext();
    const bounds = ui.getComponentUtils();
    const stage = bounds.getRectangleById('library-stage');
    const button = bounds.getRectangleById('library-filter');
    if (!stage.size.width || !stage.size.height || !button.size.width || !button.size.height) return;
    this.anchor = { id: 'library-filter', end: true, prefer: 'down',
      x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height) };
    this.menu = true;
  }

  private heading(stand: TaskStand): string {
    switch (stand) {
      case 'needsYou': return this.strings.ovNeedsYou;
      case 'running': return this.strings.ovRunning;
      case 'stopped': return this.strings.ovStopped;
      case 'finished': return this.words().finished;
    }
  }

  private stopNote(line: LibraryTask): string {
    const w = this.words();
    const project = projectStrings(this.strings.language);
    const stop = line.stop;
    const reason = stop?.blockedReason;
    if (reason?.kind === 'limit' && reason.agentId) {
      const agent = this.store.agentDisplayName(line.task.hostId, reason.agentId);
      const number = Math.max(0, line.task.steps.findIndex(s => s.id === stop?.stepId)) + 1;
      return w.limit.replace('{at}', String(number)).split('{agent}').join(agent);
    }
    if (reason) {
      return taskBlockedReasonText(
        reason,
        this.strings.language,
        (id: string): string => this.store.agentDisplayName(line.task.hostId, id),
        false,
        this.now,
      );
    }
    const stepName = line.step || stop?.stepId || line.workflow;
    if (stop?.kind === 'circuit_breaker') return taskPausedLibraryLine(stepName, this.strings.language);
    if (stop?.kind === 'end_merge') return project.branchDidntMerge;
    if (stop?.stuckReason === 'paths_outside') {
      return taskStuckReasonText('paths_outside', stepName, this.strings.language, project.stepStuck);
    }
    let title = project.stepStuck;
    switch (stop?.stuckReason) {
      case 'start_failed': title = project.stepCantStart; break;
      case 'no_report': title = w.noReport; break;
      case 'no_pick': title = w.noPick; break;
      case 'send_back_limit': title = w.sentBack; break;
      case 'picks_refused': title = w.refused; break;
      case 'session_gone': title = w.gone; break;
      case 'merge_failed': title = w.mergeFailed; break;
    }
    return title.split('{step}').join(stepName);
  }

  private taskNote(line: LibraryTask): string {
    const task = line.task;
    const w = this.words();
    if (task.status === 'cancelled') return w.cancelled;
    if (task.status === 'dropped') return line.workflow + ' · ' + w.dropped;
    if (task.status === 'done' && line.pr) {
      const merged = botV2Strings(this.strings.language).mergedLabel.toLowerCase();
      return line.workflow + ' · #' + line.pr.number + (line.pr.state === 'merged' ? ' ' + merged : '');
    }
    if (line.stand === 'stopped') return this.stopNote(line);
    if (task.at === undefined || (task.status !== 'running' && task.status !== 'unknown')) return line.workflow;
    const step = w.step.replace('{at}', String(workflowStepAt(task))).replace('{count}', String(task.steps.length));
    const what = task.needsYou ? w.review : line.step;
    return line.workflow + ' · ' + step + (what ? (this.strings.language === 'zh-CN' ? '：' : ', ') + what : '');
  }

  private elapsed(line: LibraryTask): string {
    const minutes = Math.max(0, Math.floor((this.now - line.task.createdAt) / 60000));
    const template = minutes < 60 ? this.strings.ovMinutesShort :
      minutes < 1440 ? this.strings.ovHoursShort : this.words().day;
    return template.replace('%d', String(minutes < 60 ? minutes : Math.floor(minutes / (minutes < 1440 ? 60 : 1440))));
  }

  private resume(line: LibraryTask): void {
    if (!this.active) return;
    const id = line.task.hostId;
    // Recheck the task revision, connection and quota reset time at the tap.
    this.refresh();
    const step = currentRetryStep(this.page, line);
    if (step && this.store.hostOnline(id)) this.onRetryStep(id, line.task.id, step);
    else this.onOpenTask(id, line.task.id);
  }

  private canBrowse(): boolean {
    return this.instance.initialized && this.instance.policy.allowPublicMarketplace &&
      this.page.market.state !== 'hidden' && this.page.scope.project === undefined;
  }

  private browse(): void {
    const host = this.store.hosts.length > 1 ? this.page.scope.hostId ?? '' : '';
    if (this.canBrowse()) this.onOpenMarket(host, 'discover');
  }

  private installedRows(hostId: string): LibraryItem[] {
    return this.page.installed.find(group => group.hostId === hostId)?.rows ?? [];
  }

  private showingGroups(): boolean {
    return this.installedExpanded && this.page.installed.length > 1;
  }

  private openInstalled(hostId: string): void {
    if (this.active && this.canBrowse() && this.store.hostOnline(hostId) && this.installedRows(hostId).length) {
      this.onOpenMarket(hostId, 'installed');
    }
  }

  private showInstalled(): void {
    if (!this.active || !this.canBrowse()) return;
    if (this.page.installed.length === 1) this.openInstalled(this.page.installed[0].hostId);
    else this.installedExpanded = !this.installedExpanded;
  }

  private answer(row: LibraryItem, resolve: boolean): void {
    if (!this.active || !this.canBrowse() || !this.store.hostOnline(row.hostId)) return;
    const current = this.installedRows(row.hostId).find(r => r.revision === row.revision &&
      r.item.kind === row.item.kind && r.item.id === row.item.id);
    if (current && (!resolve || current.item.isProblem)) this.onMarketItem(row.hostId, current.item, resolve);
  }

  private marketNote(row: LibraryItem): string {
    const m = marketplaceStrings(this.strings.language);
    const item = row.item;
    if (item.kind === 'mcp' && item.status === 'needs_setup' && !item.attentionKind) {
      return marketControls(this.strings.language).notCheckedYet;
    }
    if (item.isProblem) return marketplaceAttentionReason(item, this.strings.language) || m.installedNeedsAttentionTitle;
    const kind = marketplaceCategoryLabel(item.kind, m);
    return row.updateAvailable ? kind + ' · ' + m.installedStatusUpdateAvailable : kind;
  }

  private marketKey(row: LibraryItem): string {
    return JSON.stringify([row.hostId, row.host, row.revision, row.item.kind, row.item.id, row.item.name,
      row.item.isProblem, this.marketNote(row), this.marketAction(row.item)]);
  }

  private marketAction(item: MarketplaceInstalledItem): string {
    const m = marketplaceStrings(this.strings.language);
    if (item.status === 'needs_sign_in') return m.installedActionSignIn;
    if (item.status === 'needs_review' || item.attentionKind === 'keys_held' ||
      (item.kind === 'plugin' && item.status === 'update_available')) return m.installedActionReview;
    return item.status === 'needs_setup' ? m.installedActionConfigure : m.installedActionFix;
  }

  private notice(note: LibraryNotice): string {
    const state = note.state === 'failed' ? this.words().failed :
      note.state === 'loading' ? providersThemesStrings(this.strings.language).loading : this.strings.hostsOffline;
    return note.name + ' · ' + state;
  }

  @Builder
  private Link(label: string, tap: () => void) {
    Text(label).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.control)
      .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button, maxWidth: '48%' })
      .wordBreak(WordBreak.BREAK_WORD).padding({ left: 6, right: 6, top: 5, bottom: 5 })
      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(label).onClick(tap);
  }

  @Builder
  private Notices(area: 'tasks' | 'market' | 'artifacts') {
    ForEach(area === 'tasks' ? this.page.tasks.notices : area === 'market' ?
      this.page.market.notices : this.page.artifacts.notices, (note: LibraryNotice) => {
      Row({ space: 6 }) {
        Text(this.notice(note)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2).layoutWeight(1);
        if (note.state === 'failed') {
          this.Link(this.strings.retry, (): void => this.onRetry(note.hostId, area));
        }
      }.width('100%').padding({ left: 12, right: 8, top: 6, bottom: 6 })
      .backgroundColor(this.palette.subtle).borderRadius(HomeSize.selectedRadius);
    }, (note: LibraryNotice, i: number) => note.hostId + String(i) + this.notice(note));
  }

  @Builder
  private Task(row: LibraryTask) {
    Row({ space: 8 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: row.stand !== 'finished' ? 'branch' : row.task.status === 'done' ? 'check-circle' : 'close',
          iconSize: HomeSize.endMark, tint: this.palette.ink2 })
          .accessibilityLevel('no-hide-descendants');
        Column({ space: 4 }) {
          Text(row.task.title).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink);
          Text(this.taskNote(row) + (this.allTasks && row.stand !== 'finished' && this.store.hosts.length > 1 ? ' · ' + row.host : ''))
            .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
          if (row.stand === 'finished') {
            Text(formatRelativeTimestamp(row.task.endedAt ?? row.task.updatedAt, this.strings.language, this.now))
              .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
          } else if (row.stand === 'running') {
            Text(this.elapsed(row)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
          } else if (row.stand === 'needsYou') {
            Text(homeNewSessionStrings(this.strings.language).reviewAction).fontSize(this.font(TypeSize.facts))
              .fontColor(this.palette.att).backgroundColor(this.palette.attTint)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 }).borderRadius(10);
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        if (row.stand !== 'stopped') {
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
      }.layoutWeight(1).constraintSize({ minHeight: HomeSize.row })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(row.task.title + ' ' + row.host + ' ' + this.heading(row.stand) + ' ' + this.taskNote(row))
      .accessibilityDescription(this.words().taskActions)
      .onClick((): void => this.onOpenTask(row.task.hostId, row.task.id))
      .gesture(LongPressGesture().onAction((): void => this.onTaskActions(row.task.hostId, row.task.id)));
      if (row.stand === 'stopped') {
        this.Link(botV2Strings(this.strings.language).continueAction, (): void => this.resume(row));
      }
    }.width('100%').padding({ top: 10, bottom: 10 }).opacity(row.online ? 1 : HomeSize.dimmed);
  }

  @Builder
  private Rows(rows: LibraryTask[]) {
    ForEach(rows, (row: LibraryTask) => {
      this.Task(row);
    }, (row: LibraryTask) => JSON.stringify([row, this.strings.language]));
  }

  @Builder
  private EmptyTasks() {
    Text(this.allTasks ? botV2Strings(this.strings.language).noTasksYet : this.words().noTasks)
      .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
    if (this.allTasks) {
      Text(this.words().startBody).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
      this.Link(this.strings.newSession, this.onCreate);
    } else {
      this.Link(this.words().start, this.onCreate);
    }
  }

  @Builder
  private TaskList() {
    if (this.page.tasks.state === 'empty' || this.page.state === 'empty') {
      this.EmptyTasks();
    } else if (this.page.tasks.state === 'offline' && this.store.hosts.every(h => !this.store.hostOnline(h.id))) {
      Text(this.words().noComputer).fontSize(this.font(TypeSize.title)).fontColor(this.palette.ink);
      Text(this.words().offlineTasks).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
    }
    this.Notices('tasks');
    ForEach(this.page.groups, (group: LibraryGroup) => {
      Row() {
        Text(this.heading(group.stand) + '  ' + group.total).fontSize(this.font(TypeSize.title))
          .fontWeight(FontWeight.Medium).fontColor(group.stand === 'needsYou' ? this.palette.att : this.palette.ink)
          .layoutWeight(1);
        if (group.total > group.rows.length) {
          this.Link(marketplaceStrings(this.strings.language).seeAll, (): void => {
            this.expanded = true;
            this.refresh();
          });
        }
      }.width('100%').constraintSize({ minHeight: BarSize.button });
      Column() {
        this.Rows(group.rows);
      }.width('100%').padding({ left: 14, right: 14 }).backgroundColor(this.palette.card)
      .borderRadius(DrawerSize.groupRadius);
    }, (group: LibraryGroup) => JSON.stringify(group));
  }

  // Opening a dock tab must not start a Web renderer for each visible artifact.
  @Builder
  private Thumbnail(art: ArtifactSummary, picture: image.PixelMap | undefined) {
    Stack() {
      if (picture) {
        Image(picture).objectFit(ImageFit.Contain).width('100%').height('100%')
          .accessibilityLevel('no');
      } else {
        Column({ space: 7 }) {
          YuyuIcon({ icon: art.kind === 'page' ? 'globe' : art.kind === 'slides' ? 'layers' :
            art.kind === 'sheet' ? 'chart' : art.kind === 'canvas' ? 'panel' : 'file',
            iconSize: 28, tint: this.palette.control }).accessibilityLevel('no-hide-descendants');
          Text(this.words().kinds[art.kind] ?? this.strings.tabArtifacts)
            .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
        }
      }
    }.width('100%').height(112).backgroundColor(this.palette.subtle).clip(true).borderRadius(10)
    .focusable(false).onKeyEventDispatch((): boolean => false)
    .hitTestBehavior(HitTestMode.BLOCK_DESCENDANTS);
  }

  @Builder
  private Preview(art: ArtifactSummary) {
    Column({ space: 6 }) {
      this.Thumbnail(art, cachedArtifactPreview(art, this.isDark));
      Text(art.title).fontSize(this.font(TypeSize.detail)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
      Column({ space: 2 }) {
        Text(art.hostName).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3)
          .wordBreak(WordBreak.BREAK_WORD);
        Text(formatRelativeTimestamp(art.updatedAt, this.strings.language, this.now))
          .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
      }.alignItems(HorizontalAlign.Start);
      if (art.writing) {
        Text(artifactCopy(this.strings.language).writing).fontSize(this.font(TypeSize.facts))
          .fontColor(this.palette.att).backgroundColor(this.palette.attTint).borderRadius(10).padding(4);
      }
    }.alignItems(HorizontalAlign.Start).width(this.store.textSizeIndex > 2 ? 210 : 164)
    .constraintSize({ minHeight: HomeSize.row }).padding(10).backgroundColor(this.palette.card)
    .borderRadius(HomeSize.selectedRadius).opacity(this.store.hostOnline(art.hostId) ? 1 : HomeSize.dimmed)
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText([art.title, art.hostName, formatRelativeTimestamp(art.updatedAt, this.strings.language, this.now),
      art.writing ? artifactCopy(this.strings.language).writing : ''].join(' ').trim())
    .onClick((): void => this.onOpenArtifact(art));
  }

  private openArtifacts(destination: ArtifactDestination): void {
    const scope = this.page.scope;
    this.onOpenArtifacts(destination, scope.hostId, scope.project);
  }

  @Builder
  private Artifacts() {
    Row() {
      Text(this.strings.tabArtifacts + (this.page.artifacts.total ? '  ' + this.page.artifacts.total : ''))
        .fontSize(this.font(TypeSize.title)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
      if (this.page.artifacts.total > 0) {
        this.Link(marketplaceStrings(this.strings.language).seeAll, (): void => this.openArtifacts('all'));
      }
    }.width('100%').constraintSize({ minHeight: BarSize.button });
    if (this.page.artifacts.rows.length) {
      Scroll() {
        Row({ space: 12 }) {
          ForEach(this.page.artifacts.rows, (art: ArtifactSummary) => {
            this.Preview(art);
          }, (art: ArtifactSummary) => JSON.stringify([art, this.store.hostOnline(art.hostId)]));
        }.alignItems(VerticalAlign.Top);
      }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off);
    } else if (this.page.artifacts.state === 'empty') {
      Column({ space: 4 }) {
        Text(this.words().noArtifacts).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
        this.Link(this.words().ask, this.onCreate);
      }.padding(14).width('100%').backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
    } else if (this.page.artifacts.state === 'offline') {
      Text(this.words().offline).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
    }
    this.Notices('artifacts');
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      this.Link(artifactCopy(this.strings.language).layoutByProject, (): void => this.openArtifacts('byProject'));
      this.Link(artifactCopy(this.strings.language).recentlyDeleted, (): void => this.openArtifacts('trash'));
    }.width('100%');
  }

  private routines(): Routine[] {
    const scope = this.page.scope;
    return (this.store.routines ?? []).filter((r: Routine): boolean =>
      this.store.hosts.some(h => h.id === r.hostId) && (!scope.hostId || r.hostId === scope.hostId) &&
      (scope.project === undefined || scope.project === r.projectPath))
      .sort((a: Routine, b: Routine): number => b.updatedAt - a.updatedAt).slice(0, 3);
  }

  @Builder
  private Routines() {
    Column({ space: 6 }) {
      Row() {
        Text(this.strings.tabRoutines)
          .fontSize(this.font(TypeSize.title)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
        this.Link(marketplaceStrings(this.strings.language).seeAll, this.onOpenRoutines);
      }.width('100%').constraintSize({ minHeight: BarSize.button });
      ForEach(this.routines(), (r: Routine) => {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'routines', iconSize: HomeSize.mark, tint: this.palette.ink2 }).accessibilityLevel('no');
          Column({ space: 2 }) {
            Text(r.name).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink);
            Text(this.store.hosts.find(h => h.id === r.hostId)?.name ?? '').fontSize(this.font(TypeSize.detail))
              .fontColor(this.palette.ink2);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 }).accessibilityLevel('no');
        }.width('100%').constraintSize({ minHeight: BarSize.button }).accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onOpenRoutine(r.hostId, r.id));
      }, (r: Routine): string => JSON.stringify([r.hostId, r.id, r.name]));
    }.width('100%').padding(14).borderRadius(DrawerSize.groupRadius).backgroundColor(this.palette.card);
  }

  @Builder
  private Tasks() {
    Row() {
      Text(this.words().tasks + (this.page.live ? '  ' + this.page.live : ''))
        .fontSize(this.font(TypeSize.title)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
      if (this.page.tasks.total > 0) {
        this.Link(marketplaceStrings(this.strings.language).seeAll, this.onOpenTasks);
      }
    }.width('100%').constraintSize({ minHeight: BarSize.button });
    if (this.page.tasks.rows.length || this.page.tasks.state === 'empty') {
      Column() {
        if (this.page.tasks.rows.length) {
          ForEach(this.page.tasks.rows, (row: LibraryTask) => { this.Task(row); },
            (row: LibraryTask) => JSON.stringify(row));
        } else {
          this.EmptyTasks();
        }
      }.width('100%').padding(14).borderRadius(DrawerSize.groupRadius).backgroundColor(this.palette.card);
    }
    this.Notices('tasks');
  }

  @Builder
  private MarketRow(row: LibraryItem) {
    Row({ space: 8 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: marketplaceKindIcon(row.item.kind), iconSize: HomeSize.mark, tint: this.palette.ink2 })
          .accessibilityLevel('no-hide-descendants');
        Column({ space: 3 }) {
          Text(row.item.name).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink);
          Text(this.marketNote(row) + (this.store.hosts.length > 1 && !this.page.scope.hostId &&
            !this.showingGroups() ? ' · ' + row.host : ''))
            .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        if (!row.item.isProblem) {
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 }).accessibilityLevel('no');
        }
      }.layoutWeight(1).constraintSize({ minHeight: BarSize.button })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(row.item.name + ' ' + this.marketNote(row) + ' ' + row.host)
      .onClick((): void => this.answer(row, false));
      if (row.item.isProblem) {
        this.Link(this.marketAction(row.item), (): void => this.answer(row, true));
      }
    }.width('100%').padding({ top: 6, bottom: 6 });
  }

  @Builder
  private InstalledGroups() {
    ForEach(this.page.installed, (group: LibraryInstalledGroup) => {
      Row({ space: 8 }) {
        Text(group.host).fontSize(this.font(TypeSize.detail)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).layoutWeight(1);
        Text(String(group.rows.length)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 }).accessibilityLevel('no');
      }.width('100%').constraintSize({ minHeight: BarSize.button }).accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.openInstalled(group.hostId));
      ForEach(this.installedRows(group.hostId), (row: LibraryItem) => {
        this.MarketRow(row);
      }, (row: LibraryItem) => this.marketKey(row));
    }, (group: LibraryInstalledGroup) => JSON.stringify([group.hostId, group.host, group.rows.length]));
  }

  private updateAction(): () => void {
    const items = this.page.updates;
    return (): void => {
      if (this.active && this.canBrowse() && !this.page.updating) this.onUpdate(items);
    };
  }

  @Builder
  private Marketplace() {
    Row() {
      Text(marketplaceStrings(this.strings.language).pageTitle + (this.page.market.total ? '  ' + this.page.market.total : ''))
        .fontSize(this.font(TypeSize.title)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).layoutWeight(1);
      this.Link(this.words().browse, (): void => this.browse());
    }.width('100%').constraintSize({ minHeight: BarSize.button });
    if (this.page.market.state === 'results' || this.page.market.state === 'empty') {
      Column({ space: 6 }) {
        if (!this.showingGroups()) {
          ForEach(this.page.market.rows, (row: LibraryItem) => {
            this.MarketRow(row);
          }, (row: LibraryItem) => this.marketKey(row));
        }
        if (this.page.updates.length > 0) {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'download', iconSize: HomeSize.mark, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
            Column({ space: 4 }) {
              Text(this.page.updates.length === 1 ? marketplaceStrings(this.strings.language).installedUpdatesCountOne :
                marketplaceStrings(this.strings.language).installedUpdatesCountMany.replace('{n}', String(this.page.updates.length)))
                .fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink);
              Text(formatTerminalNameList(this.page.updates.map(update => update.item.name), this.strings.language))
                .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            Text(this.page.updating ? marketplaceStrings(this.strings.language).installedUpdatingAll :
              this.page.updates.length === 1 ? marketplaceStrings(this.strings.language).installedActionUpdate :
              marketplaceStrings(this.strings.language).installedUpdateAll)
              .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.control)
              .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button, maxWidth: '44%' })
              .wordBreak(WordBreak.BREAK_WORD).enabled(!this.page.updating)
              .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.updateAction());
          }.width('100%');
        }
        if (this.page.market.total > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'marketplace', iconSize: HomeSize.mark, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
            Text(marketplaceStrings(this.strings.language).spaceInstalled).fontSize(this.font(TypeSize.row))
              .fontColor(this.palette.ink).layoutWeight(1);
            Text(String(this.page.market.total)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
            YuyuIcon({ icon: this.page.installed.length === 1 ? 'chevron-right' :
              this.installedExpanded ? 'chevron-up' : 'chevron-down', iconSize: 14, tint: this.palette.ink3 })
                .accessibilityLevel('no');
          }.width('100%').constraintSize({ minHeight: BarSize.button }).accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.showInstalled());
          if (this.showingGroups()) {
            this.InstalledGroups();
          }
        } else {
          Text(this.words().noMarket).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
          this.Link(this.words().browse, (): void => this.browse());
        }
      }.width('100%').padding(14).borderRadius(DrawerSize.groupRadius).backgroundColor(this.palette.card);
    } else if (this.page.market.state === 'offline') {
      Text(this.words().offline).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
    }
    this.Notices('market');
  }

  @Builder
  private Header() {
    if (this.allTasks) {
      Row({ space: BarSize.gap }) {
        GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark,
          buttonSize: BarSize.button, onTap: this.onBack });
        Column({ space: 3 }) {
          Text(this.words().tasks)
            .maxFontSize(this.font(TypeSize.navTitle)).minFontSize(Math.min(13, this.font(TypeSize.navTitle)))
            .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.store.hosts.length === 1 ? this.store.hosts[0].name : this.strings.allComputers)
            .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
        }.layoutWeight(1);
        if (this.page.tasks.state !== 'hidden') {
          GlassButton({ icon: 'plus', label: this.words().newTask, palette: this.palette, isDark: this.isDark,
            buttonSize: BarSize.button, onTap: this.onCreate });
        }
      }.width('100%').constraintSize({ minHeight: BarSize.top });
    } else {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
        Text(this.words().title)
          .maxFontSize(this.font(TypeSize.tabTitle)).minFontSize(Math.min(16, this.font(TypeSize.tabTitle)))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink);
        if (this.store.hosts.length) {
          TitlePill({ title: this.longFilter() ? usageFilterStrings(this.strings.language).filters : this.filterName(),
            menu: true, palette: this.palette, isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex,
            icon: this.page.scope.project ? 'folder' : this.page.scope.hostId ? 'computer' : 'layers' })
            .id('library-filter').constraintSize({ minHeight: BarSize.button, maxWidth: '100%' })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(usageFilterStrings(this.strings.language).filters + ' ' + this.filterName())
            .accessibilityDescription(this.menu ? (this.strings.language === 'zh-CN' ? '已展开' : 'Expanded') : '')
            .onClick((): void => this.showMenu());
        }
      }.width('100%').constraintSize({ minHeight: BarSize.top });
    }
  }

  private pairingAction(): () => void {
    const revision = this.restoration;
    return (): void => this.onAddComputer(revision);
  }

  @Builder
  private Content() {
    if (!this.allTasks && this.longFilter()) {
      Text(this.filterName()).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
    }
    if (this.store.hostsUnread || this.store.unreadableHostIds.length) {
      Text(this.strings.hostStorageFailed).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2);
      this.Link(this.strings.retry, (): void => this.onRetry());
    }
    if (this.page.state === 'loading') {
      Text(providersThemesStrings(this.strings.language).loading).fontSize(this.font(TypeSize.detail))
        .fontColor(this.palette.ink2);
    } else if (this.page.state !== 'failed') {
      if (this.page.state === 'empty') {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'library', iconSize: HomeSize.face, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
          Text(this.strings.addComputer).fontSize(this.font(TypeSize.title)).fontColor(this.palette.ink);
          Text(this.words().addBody).fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
          this.Link(this.strings.addComputer, this.pairingAction());
        }.width('100%').padding(20);
      } else if (this.allTasks) {
        this.TaskList();
      } else {
        if (this.page.artifacts.state !== 'hidden') {
          this.Artifacts();
        }
        if (this.page.tasks.state !== 'hidden') {
          this.Tasks();
        }
        this.Routines();
        if (this.canBrowse()) {
          this.Marketplace();
        }
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        this.Header();
        Scroll() {
          Column({ space: 8 }) {
            ForEach([this.strings.language], (lang: string) => { this.Content(); }, (lang: string) => lang);
          }.width('100%').padding({ bottom: 24 + this.bottomInset }).alignItems(HorizontalAlign.Start);
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off);
      }
      .width('100%').height('100%').constraintSize({ maxWidth: this.allTasks ? 700 : 760 })
      .padding({ left: BarSize.edge, right: BarSize.edge, top: this.topInset })
      .accessibilityLevel(this.menu ? 'no-hide-descendants' : 'auto');
      if (!this.allTasks) {
        PopMenu({ bottomInset: this.bottomInset, open: this.menu, anchor: this.anchor, entries: (): PopEntry[] => this.filters(),
          palette: this.palette, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
          reduceMotion: this.reduceMotion, closeLabel: partsWords(this.strings.language).closeMenu,
          onClose: (): void => { this.menu = false; } });
      }
    }.id('library-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((_: SizeOptions, size: SizeOptions): void => {
      this.stageWidth = Number(size.width);
      if (this.menu) this.showMenu();
    });
  }
}
