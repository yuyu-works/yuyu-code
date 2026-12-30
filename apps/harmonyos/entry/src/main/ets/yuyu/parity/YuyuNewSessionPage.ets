// The route owns the draft, all pickers and the composer in both layouts.
import { waitingOnBackgroundText } from '@yuyu/kit';
import type { ArtifactSummary, PendingSystemShare, SessionSummary, StepPick, WorkflowEntry, WorkflowPace,
  WorkflowStep } from '@yuyu/kit';
import { AgentGuide } from '../../components/AgentGuide';
import { AgentBubble } from '../../components/AgentMark';
import { BackStep } from '../../components/BackStep';
import { GlassButton } from '../../components/GlassParts';
import { TurnDots } from '../../components/TurnDots';
import { TaskStepsCard } from '../../components/WorkflowSheet';
import type { WorktreeDraftChoice } from '../../components/WorktreeSheet';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import type { SessionRoleDraft } from '../../state/SessionRoles';
import type { DraftTile } from '../../state/AttachmentDraft';
import { homeNewSessionStrings } from '../../theme/HomeNewSessionStrings';
import { BarSize, HomeSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont, SERIF_FONT_FAMILY } from '../../theme/Typography';
import { formatRelativeTimestamp, workflowCopy } from '../../theme/WorkflowStrings';
import { NewSessionPanel, YuyuNewSessionPosition } from './YuyuNewSessionPosition';
import { homeWords } from './YuyuHomeText';
import { libraryWords } from './YuyuLibraryText';
import { personalAgentCopy } from '../YuyuPersonalAgentText';

type Choice = 'computer' | 'folder' | 'branch' | 'agent' | 'flowchart';

interface NoticeText {
  message: string;
  color: string;
}

@Component
export struct YuyuNewSessionPage {
  @ObjectLink store: AppStore;
  @Prop strings: YuyuStrings;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  route?: SessionRoleDraft;
  @Prop @Watch('resume') ready: boolean = false;
  @Prop panel: NewSessionPanel = 'none';
  @Prop stepId: string = '';
  @Prop projectPath: string = '';
  private sessionPosition: YuyuNewSessionPosition = new YuyuNewSessionPosition();
  private body: Scroller = new Scroller();
  private tray: Scroller = new Scroller();
  private mounted: boolean = false;
  current: () => boolean = () => false;
  onPosition: (position: YuyuNewSessionPosition) => void = () => {};
  onMenu: (menu: 'mode' | 'model' | 'commands') => void = () => {};
  onBrowse: () => void = () => {};
  onImport: () => void = () => {};
  onSettings: () => void = () => {};
  @Prop greeting: string = '';
  @Prop @Watch('emptyChanged') empty: boolean = true;
  @State private showRecent: boolean = false;
  @Prop sessions: SessionSummary[] = [];
  @Prop artifacts: ArtifactSummary[] = [];
  @Prop connected: boolean = false;
  @Prop computerCount: number = 0;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop projectName: string = '';
  @Prop noProject: boolean = false;
  @Prop projectNote: string = '';
  @Prop canPickWorktree: boolean = false;
  @Prop worktree: WorktreeDraftChoice = { mode: 'local', base: '', branch: '' };
  @Prop branch: string = '';
  @Prop changes: number = 0;
  @Prop loading: boolean = false;
  @Prop hasAgents: boolean = false;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop agentNote: string = '';
  @Prop roleLabel: string = '';
  @Prop hasWorkflowProject: boolean = false;
  @Prop workflowMode: boolean = false;
  @Prop @Watch('resume') workflow: WorkflowEntry | undefined = undefined;
  @Prop pace: WorkflowPace = 'balanced';
  @Prop pins: Record<string, StepPick> = {};
  @Prop sharing: boolean = false;
  @Prop inbox: PendingSystemShare[] = [];
  @Prop retryableFiles: DraftTile[] = [];
  @Prop canRetry: boolean = false;
  @Prop failure: string = '';
  @Prop shareUnconfirmed: boolean = false;
  @Prop startUnconfirmed: boolean = false;
  onBack: () => void = () => {};
  onResumeShare: (id: string) => void = () => {};
  onRetry: (key: string) => void = () => {};
  onSession: (id: string) => void = () => {};
  onArtifact: (item: ArtifactSummary) => void = () => {};
  onViewAll?: () => void;
  onAddComputer?: () => void;
  onComputer: () => void = () => {};
  onProject: () => void = () => {};
  onWorktree: () => void = () => {};
  onAgent: () => void = () => {};
  onAgentsChanged: () => void = () => {};
  onWorkflow: () => void = () => {};
  onPace: (pace: WorkflowPace) => void = () => {};
  onStep: (step: WorkflowStep) => void = () => {};
  onClearWorkflow: () => void = () => {};
  onStar: () => void = () => {};

  aboutToAppear(): void {
    if (this.route && this.route.owner === this.store.workflowOwner()) {
      this.sessionPosition = YuyuNewSessionPosition.forRoute(this.route);
    }
    this.onPosition(this.sessionPosition);
    this.showRecent = this.sessionPosition.recent;
    this.mounted = true;
    this.resume();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.sessionPosition.recent = this.showRecent;
    if (!this.ready && this.panel === 'none') return;
    this.sessionPosition.panel = this.panel === 'none' ? undefined : {
      kind: this.panel, host: this.hostId, path: this.projectPath, agent: this.agentId,
      workflow: this.workflow?.id ?? '', step: this.stepId,
    };
  }

  // A pane can be replaced before the computer, project and workflow are available.
  // Reopen only the original panel, after rendering, without invoking a selection or a command.
  resume(): void {
    if (this.ready && this.sessionPosition.panel) {
      Promise.resolve().then((): void => this.resumePanel());
    }
  }

  private resumePanel(): void {
    const saved = this.sessionPosition.panel;
    if (!saved || !this.mounted || !this.ready || !this.current()) return;
    if (saved.kind === 'step' && this.workflowMode && !this.workflow &&
      !this.store.workflowsLoadedByHost[this.hostId] && !this.store.workflowsErrorByHost[this.hostId]) return;
    this.sessionPosition.panel = undefined;
    if (this.panel !== 'none' || saved.host !== this.hostId) return;
    if (saved.kind === 'computer' && this.computerCount > 0) this.onComputer();
    if (!this.connected) return;
    if (saved.kind === 'folder') this.onProject();
    if (saved.kind === 'agent' && this.hasAgents && !this.workflowMode) this.onAgent();
    if (saved.kind === 'flowchart' && this.workflowAvailable()) this.onWorkflow();
    if (saved.path !== this.projectPath) return;
    if (saved.kind === 'browse') this.onBrowse();
    if (saved.kind === 'import' && this.projectPath) this.onImport();
    if (saved.kind === 'branch' && this.canPickWorktree) this.onWorktree();
    if (saved.kind === 'settings' && this.canPickWorktree) this.onSettings();
    if (saved.kind === 'step' && this.workflowMode && this.workflow?.id === saved.workflow) {
      const step = this.workflow?.workflow?.steps.find((item: WorkflowStep): boolean => item.id === saved.step);
      if (step && step.by !== 'you') this.onStep(step);
    }
    if (this.workflowMode || saved.agent !== this.agentId) return;
    if (saved.kind === 'mode' || saved.kind === 'model' || saved.kind === 'commands') this.onMenu(saved.kind);
  }

  emptyChanged(): void {
    if (this.empty) this.showRecent = false;
  }

  private font(size: number): number {
    return scaledFont(size, this.store.textSizeIndex);
  }

  private workflowAvailable(): boolean {
    // An unsupported list call finishes without an error message. Actual errors offer Retry.
    return this.hasWorkflowProject && !this.sharing && (this.store.workflowsLoadedByHost[this.hostId] === true ||
      !!this.store.workflowsErrorByHost[this.hostId]);
  }

  private title(choice: Choice): string {
    const words = homeNewSessionStrings(this.strings.language);
    switch (choice) {
      case 'computer': return this.hostName || words.computerHeading;
      case 'folder': return this.noProject ? projectStrings(this.strings.language).noProject :
        this.projectName || words.chooseAProject;
      case 'branch':
        if (this.worktree.mode === 'worktree') {
          return this.worktree.branch || (this.worktree.base ?
            words.autoBranchFrom.replace('{base}', this.worktree.base) : words.newWorktree);
        }
        return (this.branch || words.localFolder) +
          (this.changes > 0 ? ' · ' + words.changedFilesCount.replace('{n}', String(this.changes)) : '');
      case 'agent': return (this.agentName || this.agentId || words.agentHeading) +
        (this.roleLabel ? ' · ' + this.roleLabel : '');
      case 'flowchart': return this.workflowMode ? words.chooseWorkflow : words.workflowTab;
    }
  }

  private choiceLabel(choice: Choice): string {
    const words = homeNewSessionStrings(this.strings.language);
    const name = choice === 'computer' ? words.computerHeading : choice === 'folder' ? words.projectHeading :
      choice === 'branch' ? words.whereItWorks : choice === 'agent' ? words.agentHeading : '';
    const label = this.title(choice);
    return name && name !== label ? name + ', ' + label : label;
  }

  private pick(choice: Choice): void {
    switch (choice) {
      case 'computer': this.onComputer(); break;
      case 'folder': this.onProject(); break;
      case 'branch': this.onWorktree(); break;
      case 'agent': this.onAgent(); break;
      case 'flowchart': this.onWorkflow(); break;
    }
  }

  @Builder
  private Chip(choice: Choice) {
    Row() {
      Row({ space: 5 }) {
        if (choice === 'agent') {
          AgentBubble({ agentId: this.agentId, agentName: this.agentName, isDark: this.isDark,
            bubbleColor: this.palette.subtle, ink: this.palette.ink, bubbleSize: 18 })
            .accessibilityLevel('no-hide-descendants');
        } else {
          YuyuIcon({ icon: choice === 'branch' && this.worktree.mode === 'worktree' ? 'git-fork' : choice,
            iconSize: 15, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
        Text(this.title(choice))
          .fontSize(this.font(TypeSize.facts))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
      .padding({ left: 10, right: 9, top: 6, bottom: 6 })
      .backgroundColor(this.palette.subtle)
      .borderRadius(20);
    }
    .constraintSize({ minHeight: HomeSize.row, minWidth: HomeSize.row })
    .accessibilityGroup(true)
    .accessibilityText(this.choiceLabel(choice))
    .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.pick(choice));
  }

  @Builder
  private ChoiceFade() {
    Column()
      .width(28)
      .height(HomeSize.row)
      .linearGradient({
        angle: 90,
        colors: [
          [this.palette.app ? '#00' + this.palette.app.slice(-6) : Color.Transparent, 0],
          [this.palette.app, 0.72],
          [this.palette.app, 1],
        ],
      })
      .hitTestBehavior(HitTestMode.None);
  }

  @Builder
  private Choices() {
    Scroll(this.tray) {
      Row({ space: 6 }) {
        if (this.computerCount > 0) {
          this.Chip('computer');
        }
        if (this.connected) {
          this.Chip('folder');
          if (this.canPickWorktree) {
            this.Chip('branch');
          }
          if (!this.workflowMode && !this.loading && this.hasAgents) {
            this.Chip('agent');
          }
          // The composer shows its own workflow picker when the host has saved workflows.
          if (!this.workflowMode && this.workflowAvailable() && this.store.startableWorkflows(this.hostId).length === 0) {
            this.Chip('flowchart');
          }
        }
      }
      .padding({ left: HomeSize.edge, right: 28 });
    }
    .width('100%')
    .constraintSize({ maxWidth: 760 })
    .initialOffset({ xOffset: this.sessionPosition.left, yOffset: 0 })
    .onDidScroll((): void => { this.sessionPosition.left = Math.max(0, this.tray.currentOffset().xOffset); })
    .scrollable(ScrollDirection.Horizontal)
    .align(Alignment.Start)
    .scrollBar(BarState.Off)
    .overlay(this.ChoiceFade(), { align: Alignment.End });
  }

  @Builder
  private Bar() {
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: 'back', label: this.strings.back, buttonSize: BarSize.button, palette: this.palette,
        isDark: this.isDark, onTap: (): void => this.onBack() });
      Text(this.workflowMode ? libraryWords(this.strings.language).newTask :
        this.empty ? '' : this.strings.newSession)
        .maxFontSize(this.font(TypeSize.navTitle)).minFontSize(Math.min(13, this.font(TypeSize.navTitle)))
        .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .textAlign(TextAlign.Center)
        .layoutWeight(1);
      if (!this.empty && !this.workflowMode && (this.sessions.length > 0 || (this.connected && this.artifacts.length > 0))) {
        GlassButton({ icon: this.showRecent ? 'chevron-up' : 'history', buttonSize: BarSize.button,
          label: this.showRecent ? workflowCopy(this.strings.language).close : this.historyLabel(),
          spokenState: this.showRecent ? this.historyLabel() +
            (this.strings.language === 'zh-CN' ? '，已展开' : ', expanded') : '',
          palette: this.palette, isDark: this.isDark, onTap: (): void => { this.showRecent = !this.showRecent; } });
      } else {
        Column().width(BarSize.button);
      }
    }
    .width('100%')
    .padding({ top: this.topInset + 4, bottom: 4, left: BarSize.edge, right: BarSize.edge });
  }

  @Builder
  private Notice(words: NoticeText) {
    Text(words.message)
      .fontSize(this.font(TypeSize.facts))
      .fontColor(words.color)
      .textAlign(TextAlign.Center)
      .width('100%');
  }

  @Builder
  private Shares() {
    if (!this.sharing) {
      ForEach(this.inbox, (item: PendingSystemShare) => {
        Text(personalAgentCopy(this.strings.language).shareResume + ' · ' + (item.note || item.payload.items[0]?.title || ''))
          .fontSize(this.font(TypeSize.detail))
          .fontColor(this.palette.control)
          .width('100%')
          .padding(12)
          .constraintSize({ minHeight: HomeSize.row })
          .backgroundColor(this.palette.controlTint)
          .borderRadius(14)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onResumeShare(item.payload.id));
      }, (item: PendingSystemShare): string => JSON.stringify([item.payload.id, item.note,
        item.payload.items[0]?.title, this.strings.language]));
    }
    ForEach(this.retryableFiles, (tile: DraftTile) => {
      Text(personalAgentCopy(this.strings.language).shareReupload.replace('{name}', tile.name))
        .fontSize(this.font(TypeSize.detail))
        .fontColor(this.palette.control)
        .width('100%')
        .padding(12)
        .constraintSize({ minHeight: HomeSize.row })
        .backgroundColor(this.palette.controlTint)
        .borderRadius(14)
        .enabled(this.canRetry)
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onRetry(tile.key));
    }, (tile: DraftTile): string => JSON.stringify([tile.key, tile.name, this.strings.language]));
    if (this.failure) {
      this.Notice({ message: this.failure, color: this.palette.dangerStrong });
    }
    if (this.shareUnconfirmed) {
      this.Notice({ message: personalAgentCopy(this.strings.language).shareSendUnconfirmed, color: this.palette.dangerStrong });
    }
    if (this.startUnconfirmed) {
      this.Notice({ message: personalAgentCopy(this.strings.language).newSessionUnconfirmed, color: this.palette.dangerStrong });
    }
  }

  @Builder
  private Steps() {
    if (this.workflow !== undefined) {
      TaskStepsCard({
        store: this.store, hostId: this.hostId, workflow: this.workflow!,
        pace: this.pace, pins: this.pins, palette: this.palette, lang: this.strings.language,
        onChangePace: (value: WorkflowPace): void => this.onPace(value),
        onTapStep: (step: WorkflowStep): void => this.onStep(step),
        onClearWorkflow: (): void => this.onClearWorkflow(),
      });
    } else {
      if (this.workflowAvailable()) {
        this.Chip('flowchart');
      } else if (this.store.workflowsLoadedByHost[this.hostId] === undefined) {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16, reduceMotion: this.store.reduceMotion });
      }
      Text(homeNewSessionStrings(this.strings.language).sessionTab)
        .fontSize(this.font(TypeSize.detail))
        .fontColor(this.palette.control)
        .constraintSize({ minHeight: HomeSize.row, minWidth: HomeSize.row })
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onClearWorkflow());
    }
  }

  private historyLabel(): string {
    const words = homeNewSessionStrings(this.strings.language);
    return [this.sessions.length ? words.pickUpHeading : '', this.connected && this.artifacts.length ?
      words.latestArtifactsHeading : ''].filter((label: string): boolean => label.length > 0).join(', ');
  }

  private status(row: SessionSummary): NoticeText {
    const words = homeNewSessionStrings(this.strings.language);
    if (row.phase === 'needs_you' || row.status === 'awaiting_permission' || row.pendingRequestCount > 0 ||
      row.attention === 'permission') {
      return { message: words.statusWaiting, color: this.palette.att };
    }
    if (row.phase === 'background') {
      return { message: waitingOnBackgroundText(this.strings.language), color: this.palette.ink2 };
    }
    if (row.phase === 'running' || row.status === 'starting' || row.status === 'running') {
      return { message: words.statusWorking, color: this.palette.att };
    }
    if (row.phase === 'error' || row.status === 'failed' || row.attention === 'error') {
      return { message: words.statusError, color: this.palette.dangerStrong };
    }
    if (row.status === 'auth_required') return { message: words.statusSignIn, color: this.palette.warning };
    const pr = row.pr ? '#' + row.pr.number : '';
    const unread = row.unread || row.attention === 'unread' ? homeWords(this.strings.language).unread : '';
    return { message: [pr, unread].filter(part => !!part).join(' · '), color: this.palette.ink2 };
  }

  private sessionDetail(row: SessionSummary): string[] {
    const place = row.scratch || !row.projectName ? projectStrings(this.strings.language).noProject : row.projectName;
    const location = [place, this.computerCount > 1 ? row.hostName : ''].filter((word: string): boolean => !!word).join(' · ');
    return [location, formatRelativeTimestamp(row.updatedAt, this.strings.language)];
  }

  @Builder
  private Detail(parts: string[]) {
    Flex({ wrap: FlexWrap.Wrap }) {
      if (parts[0]) {
        Text(parts[0]).fontSize(this.font(TypeSize.small)).fontColor(this.palette.ink3)
          .wordBreak(WordBreak.BREAK_WORD).margin({ right: 6 });
      }
      Text(parts[1]).fontSize(this.font(TypeSize.small)).fontColor(this.palette.ink3);
    }.width('100%');
  }

  private sessionKey(row: SessionSummary): string {
    return JSON.stringify([row.id, row.agentId, row.agentName, row.title, row.unread, this.sessionDetail(row),
      this.status(row)]);
  }

  @Builder
  private Sessions() {
    Column() {
      Text(homeNewSessionStrings(this.strings.language).pickUpHeading)
        .fontSize(this.font(TypeSize.detail)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3)
        .constraintSize({ minHeight: 32 });
      ForEach(this.sessions, (row: SessionSummary) => {
        Row({ space: 10 }) {
          AgentBubble({ agentId: row.agentId, agentName: row.agentName, isDark: this.isDark,
            bubbleColor: this.palette.subtle, ink: this.palette.ink, bubbleSize: HomeSize.mark })
            .accessibilityLevel('no-hide-descendants');
          Column({ space: 2 }) {
            Text(row.title)
              .fontSize(this.font(TypeSize.row)).fontWeight(row.unread ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.palette.ink).wordBreak(WordBreak.BREAK_WORD);
            this.Detail(this.sessionDetail(row));
          }
          .alignItems(HorizontalAlign.Start).layoutWeight(1);
          if (this.status(row).message) {
            Text(this.status(row).message)
              .fontSize(this.font(TypeSize.facts)).fontColor(this.status(row).color)
              .constraintSize({ maxWidth: '38%' }).wordBreak(WordBreak.BREAK_WORD).textAlign(TextAlign.End);
          }
        }
        .width('100%').constraintSize({ minHeight: HomeSize.row }).padding({ top: 6, bottom: 6 })
        .accessibilityGroup(true)
        .accessibilityText([row.title, this.sessionDetail(row).join(', '), this.status(row).message,
          row.unread ? (this.strings.language === 'zh-CN' ? '未读' : 'Unread') : '']
          .filter((word: string): boolean => !!word).join(', '))
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onSession(row.id));
      }, (row: SessionSummary): string => this.sessionKey(row));
    }
    .width('100%').alignItems(HorizontalAlign.Start);
  }

  private artifactDetail(item: ArtifactSummary): string[] {
    const place = !item.scratch && item.project ? item.project : item.hostName;
    return [place, formatRelativeTimestamp(item.updatedAt, this.strings.language)];
  }

  private openArtifact(item: ArtifactSummary): void {
    // An edit can change the preview target without changing the row on the page.
    const current = this.artifacts.find((art: ArtifactSummary): boolean => art.id === item.id && art.hostId === item.hostId);
    if (current) this.onArtifact(current);
  }

  @Builder
  private Artifacts() {
    Column() {
      Row({ space: 10 }) {
        Text(homeNewSessionStrings(this.strings.language).latestArtifactsHeading)
          .fontSize(this.font(TypeSize.detail)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3)
          .layoutWeight(1);
        if (this.onViewAll !== undefined) {
          Row({ space: 3 }) {
            Text(homeNewSessionStrings(this.strings.language).viewAllAction)
              .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.control).flexShrink(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control })
              .accessibilityLevel('no-hide-descendants');
          }
          .width('44%').constraintSize({ minHeight: HomeSize.row, minWidth: HomeSize.row })
          .justifyContent(FlexAlign.End).accessibilityGroup(true)
          .accessibilityText(homeNewSessionStrings(this.strings.language).viewAllAction)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onViewAll?.());
        }
      }
      .width('100%').constraintSize({ minHeight: 32 });
      ForEach(this.artifacts, (item: ArtifactSummary) => {
        Row({ space: 10 }) {
          Stack() {
            YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: this.palette.control })
              .accessibilityLevel('no-hide-descendants');
          }.width(HomeSize.mark);
          Column({ space: 2 }) {
            Text(item.title).fontSize(this.font(TypeSize.row)).fontColor(this.palette.ink).wordBreak(WordBreak.BREAK_WORD);
            this.Detail(this.artifactDetail(item));
          }
          .alignItems(HorizontalAlign.Start).layoutWeight(1);
          Text(homeNewSessionStrings(this.strings.language).artifactVersion.replace('{v}', String(item.version)))
            .fontSize(this.font(TypeSize.small)).fontColor(this.palette.ink2)
            .padding({ left: 7, right: 7, top: 3, bottom: 3 }).backgroundColor(this.palette.subtle).borderRadius(8);
        }
        .width('100%').constraintSize({ minHeight: HomeSize.row }).padding({ top: 6, bottom: 6 })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.openArtifact(item));
      }, (item: ArtifactSummary): string => JSON.stringify([item.hostId, item.id, item.version, item.title,
        this.artifactDetail(item), this.strings.language]));
    }
    .width('100%');
  }

  @Builder
  private Opening() {
    if (this.empty) {
      Row({ space: 10 }) {
        Image($r('app.media.onboarding_fox')).width(this.font(30)).height(this.font(30)).accessibilityLevel('no');
        Text(this.greeting).fontFamily(SERIF_FONT_FAMILY).fontSize(this.font(26))
          .letterSpacing(-0.4).fontColor(this.palette.ink).wordBreak(WordBreak.BREAK_WORD).layoutWeight(1);
      }
      .width('100%').padding({ top: 6 });
    }
    if (!this.connected) {
      YuyuIcon({ icon: 'wifi-off', iconSize: 22, tint: this.palette.warning })
        .accessibilityLevel('no-hide-descendants');
      this.Notice({ message: homeNewSessionStrings(this.strings.language).noComputerConnectedTitle, color: this.palette.ink });
      this.Notice({ message: homeNewSessionStrings(this.strings.language).noComputerConnectedBody, color: this.palette.ink2 });
      if (this.onAddComputer !== undefined) {
        Text(this.strings.addComputer)
          .fontSize(this.font(TypeSize.detail))
          .fontColor(this.palette.control)
          .constraintSize({ minHeight: HomeSize.row })
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onAddComputer?.());
      }
    } else if (this.loading) {
      TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16, reduceMotion: this.store.reduceMotion });
    } else if (!this.hasAgents) {
      AgentGuide({ store: this.store, hostId: this.hostId, palette: this.palette, lang: this.strings.language,
        onChanged: (): void => this.onAgentsChanged() });
    }
    if (this.empty || this.showRecent) {
      if (this.sessions.length > 0) {
        this.Sessions();
      }
      if (this.connected && this.artifacts.length > 0) {
        this.Artifacts();
      }
    }
  }

  build() {
    Column() {
      BackStep({ over: false, covers: false, onBack: (): void => this.onBack() });
      this.Bar();
      Scroll(this.body) {
        Column({ space: 14 }) {
          this.Shares();
          if (this.connected && this.workflowMode) {
            this.Steps();
          } else {
            this.Opening();
          }
          if (this.projectNote) {
            this.Notice({ message: this.projectNote, color: this.palette.ink2 });
          }
          if (!this.workflowMode && this.agentNote) {
            this.Notice({ message: this.agentNote, color: this.palette.ink2 });
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: 760 })
        .padding({ left: HomeSize.edge, right: HomeSize.edge, top: 8, bottom: 16 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .initialOffset({ xOffset: 0, yOffset: this.sessionPosition.top })
      .onDidScroll((): void => { this.sessionPosition.top = Math.max(0, this.body.currentOffset().yOffset); })
      .scrollBar(BarState.Off);
      if (this.store.shouldShowStarPrompt() && this.empty) {
        Row({ space: 8 }) {
          if (this.store.starBusy) {
            TurnDots({ color: this.palette.ink3, dotGridSize: 14, phase: 'fetch', reduceMotion: this.store.reduceMotion });
          } else {
            YuyuIcon({ icon: 'star-filled', iconSize: 14, tint: this.palette.fox })
              .accessibilityLevel('no-hide-descendants');
          }
          Text(this.store.starBusy ? this.strings.starStarring : this.strings.starQuietPrompt)
            .fontSize(this.font(TypeSize.facts))
            .fontColor(this.palette.ink2)
            .layoutWeight(1)
            .constraintSize({ minHeight: HomeSize.row })
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onStar());
          Stack() {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(BarSize.button).height(BarSize.button).responseRegion({ x: -2, y: -2, width: 48, height: 48 })
          .accessibilityGroup(true).accessibilityText(workflowCopy(this.strings.language).close)
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.store.dismissStarPrompt());
        }
        .width('100%')
        .constraintSize({ maxWidth: 760 })
        .padding({ left: HomeSize.edge, right: 6 });
      }
      this.Choices();
    }
    .width('100%')
    .height('100%');
  }
}
