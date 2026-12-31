// Interactive sheets opened from the session bar's panel menu (`...`) and title menu:
// - SessionPanelSheet: Files, Changes, Artifacts, Terminals & Devices, Board, Requests.

import type {
  ArtifactSummary,
  BackgroundTask,
  DiffFile,
  GitFileDiffView,
  MobileDeviceInfo,
  RanModel,
  SessionBrowserTab,
  SessionSummary,
  SessionThread,
  TerminalInfoFull,
} from '@yuyu/kit';
import {
  IOS_PARITY_UI,
  elapsed,
  isSubSessionFailed,
  isSubSessionRunning,
  isSubSessionWaiting,
  modelLine,
  modelNameOnly,
  permissionTitle,
  rawSessionIdOf,
  resolveGitFileDiffView,
  sessionFolderOf,
  subagentDisplayTitle,
  browserTabDisplayName,
  browserTabSubtitle,
  exitCodeFromSummary,
  hostFailureReason,
  boardAgentRunning,
  boardAgentWaiting,
  SessionBoardWork,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type {
  GitChangedFile,
  GitFileDiffResult,
  HostFileContent,
  HostMobileDevice,
  HostTerminalInfo,
  ModelRequestsOverviewData,
  ModelRequestsPageData,
  ModelRequestSummaryItem,
  ModelRequestTurnGroup,
} from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { formatCount } from '../state/CountWords';
import { TurnDots } from './TurnDots';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { boardStatusLabel } from '../yuyu/BoardStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { ArtifactPreview } from './ArtifactPreview';
import { ChangesPage } from './ChangesPage';
import { SwarmMemberMark } from './SwarmMarks';
import { ModelNameLine } from './ComposerParts';
import { DiffBlock } from './DiffBlock';
import { FilesPage } from './FilesPage';
import { YuyuIcon } from './YuyuIcon';
import type { SessionSheetPanelKind } from './SessionBarMenus';
import { SiteIconBadge } from './SiteIconBadge';
import {
  SubagentLeadingMark,
  SubagentLineView,
  SubagentRowView,
  SubagentStateMark,
  formatSubagentTook,
  formatSubagentTools,
  isLargeTextScale,
  subagentStateWord,
} from './SubagentRows';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import { UsageFormat } from './UsageFormat';
import { EmbeddedArtifactViewer } from './ArtifactLinkHosts';
import { DeviceViewerPage } from '../pages/DeviceViewerPage';
import { SurfacesPage } from '../pages/SurfacesPage';
import { modelRequestStatusLabel } from '../yuyu/YuyuServerCopy';
import { gitFileDiffNoticeText, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from './BackStep';

export function panelThread(store: AppStore, sessionId: string): SessionThread | undefined {
  if (sessionId.length === 0) return undefined;
  if (store.activeThread.sessionId === sessionId) return store.activeThread;
  const cached = store.threads[sessionId];
  return cached?.sessionId === sessionId ? cached : undefined;
}

@Component
export struct SessionPanelSheet {
  @ObjectLink @Watch('followTaskOutput') store: AppStore;
  @Prop @Watch('panelChanged') panel: SessionSheetPanelKind = 'files';
  @Prop @Watch('panelChanged') sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop @Watch('panelChanged') hostIdOverride: string = '';
  @Prop @Watch('panelChanged') projectPathOverride: string = '';
  @Prop embedded: boolean = false;

  // Files state
  @State private loading: boolean = false;
  @State private fileRefresh: number = 0;
  @State private errorText: string = '';
  @State private filePaths: string[] = [];
  @State private filesTruncated: boolean = false;
  @State private fileFilter: string = '';
  @State private selectedFile: HostFileContent | undefined = undefined;
  @State private fileBusy: boolean = false;

  // Changes state
  @State private changedFiles: GitChangedFile[] = [];
  @State private selectedDiff: GitFileDiffResult | undefined = undefined;
  @State private selectedDiffView: GitFileDiffView | null = null;
  @State private diffBusy: boolean = false;

  // Artifacts state
  @State private detailArtifact: ArtifactSummary | undefined = undefined;
  @State private artifactScope: 'project' | 'session' = 'project';
  // Interactive Surfaces state (Terminals & Mobile Devices)
  @State private activeDevice: MobileDeviceInfo | null = null;
  @State private fullTerminals: TerminalInfoFull[] = [];
  @State private fullDevices: MobileDeviceInfo[] = [];

  // Board task output state
  private taskOutputId: string = '';
  private reloadTaskOutput: boolean = false;
  @State private taskOutputTitle: string = '';
  @State private taskOutputText: string = '';
  @State private taskOutputBusy: boolean = false;

  // Requests state
  @State private reqOverview: ModelRequestsOverviewData | null = null;
  @State private reqPage: ModelRequestsPageData | null = null;
  @State private rawExpandedId: string = '';
  @State private rawJsonText: string = '';
  @State private rawBusy: boolean = false;

  onClose: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onHandoffToComposer?: (prompt: string) => void;

  private onScreen: boolean = false;
  private panelRead: number = 0;
  private contentRead: number = 0;

  private panelChanged(): void {
    if (!this.onScreen) return;
    this.closeSubView();
    this.filePaths = [];
    this.filesTruncated = false;
    this.fileFilter = '';
    this.changedFiles = [];
    this.fullTerminals = [];
    this.fullDevices = [];
    this.reqPage = null;
    this.reqOverview = null;
    this.rawExpandedId = '';
    this.rawJsonText = '';
    this.rawBusy = false;
    void this.loadPanel();
  }

  aboutToAppear(): void {
    this.onScreen = true;
    void this.loadPanel();
  }

  aboutToDisappear(): void {
    this.onScreen = false;
    if (this.taskOutputId.length > 0) this.closeSubView();
    this.panelRead++;
    this.contentRead++;
  }

  private hostId(): string {
    const slash = this.sessionId.indexOf('/');
    if (this.hostIdOverride.length > 0) {
      if (slash > 0 && !this.sessionId.startsWith(this.hostIdOverride + '/')) return '';
      return this.hostIdOverride;
    }
    return slash > 0 ? this.sessionId.substring(0, slash) : '';
  }

  private folder(): string {
    if (this.projectPathOverride.length > 0) return this.projectPathOverride;
    return sessionFolderOf(this.store.findSession(this.sessionId), panelThread(this.store, this.sessionId));
  }

  private projectPath(): string {
    if (this.projectPathOverride.length > 0) return this.projectPathOverride;
    return this.store.findSession(this.sessionId)?.projectPath || panelThread(this.store, this.sessionId)?.projectPath || '';
  }

  private wbCopy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.strings.language);
  }

  private sessionArtifacts(): ArtifactSummary[] {
    const hId = this.hostId();
    const rawId = rawSessionIdOf(this.sessionId);
    if (rawId.length === 0) return [];
    return this.store.artifacts.filter((a: ArtifactSummary): boolean =>
      a.hostId === hId && a.sessionId === rawId);
  }

  private filteredArtifacts(): ArtifactSummary[] {
    if (this.artifactScope === 'session' && this.sessionId.length > 0) {
      return this.sessionArtifacts();
    }
    return this.projectArtifacts();
  }

  private zh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private panelSubtitle(): string {
    if (this.panel !== 'board' || this.hasSubView()) return '';
    const copy = sessionStrings(this.strings.language);
    const work = this.store.boardWork(this.sessionId);
    if (!work.live) return '';
    const waiting = work.agents.filter((s: SessionSummary): boolean => boardAgentWaiting(s)).length;
    const running = work.runningCount;
    const parts: string[] = [];
    if (running > 0) parts.push(copy.runningCount.replace('{count}', String(running)));
    if (waiting > 0) parts.push(formatCount(waiting, copy.needsYouCount, copy.needYouCount));
    return parts.join(' · ');
  }

  private panelTitle(): string {
    const copy = sessionStrings(this.strings.language);
    switch (this.panel) {
      case 'files': return copy.panelFiles;
      case 'changes': return copy.panelChanges;
      case 'artifacts': return copy.panelArtifacts;
      case 'surfaces': return copy.panelSurfaces;
      case 'board': return copy.panelBoard;
      case 'requests': return copy.panelRequests;
    }
  }

  private async loadPanel(): Promise<void> {
    const read = ++this.panelRead;
    // FilesPage owns both live and offline listings. A parent read would block it when disconnected.
    if (this.panel === 'files') {
      this.loading = false;
      this.errorText = '';
      this.fileRefresh++;
      return;
    }
    this.loading = true;
    this.errorText = '';
    const hId = this.hostId();
    const dir = this.folder();
    if (hId.length === 0) {
      this.loading = false;
      return;
    }
    try {
      if (this.panel === 'changes') {
        if (dir.length > 0) {
          const files = await this.store.gitChanges(hId, dir);
          if (read === this.panelRead) this.changedFiles = files;
        }
      } else if (this.panel === 'artifacts') {
        await this.store.refreshArtifacts(hId);
      } else if (this.panel === 'surfaces') {
        const res = await Promise.all([
          this.store.refreshSurfaces(hId),
          this.store.refreshBrowserTabs(this.sessionId),
          this.store.listTerminalsFull(hId, dir.length > 0 ? dir : undefined).catch((): TerminalInfoFull[] => []),
          this.store.listMobileDevicesFull(hId).catch((): MobileDeviceInfo[] => []),
        ]);
        if (read !== this.panelRead) return;
        this.fullTerminals = res[2];
        this.fullDevices = res[3];
      } else if (this.panel === 'requests') {
        const pair = await Promise.all([
          this.store.fetchModelRequestsOverview(this.sessionId),
          this.store.fetchModelRequests(this.sessionId),
        ]);
        if (read !== this.panelRead) return;
        this.reqOverview = pair[0];
        this.reqPage = pair[1];
      }
    } catch (error) {
      if (read === this.panelRead) this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      if (read === this.panelRead) this.loading = false;
    }
  }

  private async openFile(path: string): Promise<void> {
    const read = ++this.contentRead;
    this.fileBusy = true;
    this.errorText = '';
    try {
      const file = await this.store.readProjectFile(this.hostId(), this.folder(), path);
      if (read === this.contentRead) this.selectedFile = file;
    } catch (error) {
      if (read === this.contentRead) this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      if (read === this.contentRead) this.fileBusy = false;
    }
  }

  private async openFileDiff(file: GitChangedFile): Promise<void> {
    const read = ++this.contentRead;
    this.diffBusy = true;
    this.errorText = '';
    try {
      const diff = await this.store.gitFileDiff(this.hostId(), this.folder(), file.path, file.oldPath ?? null);
      if (read === this.contentRead) this.setSelectedDiff(diff);
    } catch (error) {
      if (read === this.contentRead) this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      if (read === this.contentRead) this.diffBusy = false;
    }
  }

  private followTaskOutput(): void {
    if (!this.onScreen || this.panel !== 'board' || this.taskOutputId.length === 0) return;
    const work = this.store.boardWork(this.sessionId);
    if (!work.live) {
      if (!this.reloadTaskOutput) {
        this.contentRead++;
        this.reloadTaskOutput = true;
        this.taskOutputBusy = false;
      }
      return;
    }
    const task = work.tasks.find((item: BackgroundTask): boolean => item.id === this.taskOutputId);
    if (task === undefined) this.closeSubView();
    else if (this.reloadTaskOutput) void this.openTaskOutput(task);
  }

  private async openTaskOutput(task: BackgroundTask): Promise<void> {
    if (!this.store.boardWork(this.sessionId).live) return;
    const read = ++this.contentRead;
    if (this.taskOutputId !== task.id) this.taskOutputText = '';
    this.reloadTaskOutput = false;
    this.taskOutputId = task.id;
    this.taskOutputTitle = task.title || task.command || task.id;
    this.taskOutputBusy = true;
    try {
      const res = await this.store.readTaskOutput(this.sessionId, task.id);
      if (read === this.contentRead) this.taskOutputText = res.output;
    } catch (error) {
      if (read === this.contentRead) this.taskOutputText = error instanceof Error ? error.message : String(error);
    } finally {
      if (read === this.contentRead) this.taskOutputBusy = false;
    }
  }

  private requestModel(req: ModelRequestSummaryItem): RanModel {
    if (req.model !== undefined && req.model.length > 0) return this.store.ranModelOf(this.sessionId, req.model);
    return { words: modelNameOnly(this.reqPage?.source || sessionStrings(this.strings.language).model), effort: '' };
  }

  private async toggleRequestRaw(req: ModelRequestSummaryItem): Promise<void> {
    const read = ++this.contentRead;
    if (this.rawExpandedId === req.id) {
      this.rawExpandedId = '';
      this.rawBusy = false;
      this.rawJsonText = '';
      return;
    }
    this.rawExpandedId = req.id;
    this.rawBusy = true;
    this.rawJsonText = '';
    try {
      const text = await this.store.fetchModelRequestRaw(this.sessionId, req.raw, false);
      if (read === this.contentRead) this.rawJsonText = text;
    } catch (error) {
      if (read === this.contentRead) this.rawJsonText = error instanceof Error ? error.message : String(error);
    } finally {
      if (read === this.contentRead) this.rawBusy = false;
    }
  }

  private filteredFiles(): string[] {
    const q = this.fileFilter.trim().toLowerCase();
    const list = q.length === 0 ? this.filePaths :
      this.filePaths.filter((p: string): boolean => p.toLowerCase().includes(q));
    return list.slice(0, 200);
  }

  private projectArtifacts(): ArtifactSummary[] {
    const hId = this.hostId();
    const proj = this.projectPath();
    const rawId = rawSessionIdOf(this.sessionId);
    return this.store.artifacts.filter((a: ArtifactSummary): boolean =>
      a.hostId === hId && ((proj.length > 0 && a.project === proj) || a.sessionId === rawId));
  }

  private sessionTerminals(): HostTerminalInfo[] {
    const rawId = rawSessionIdOf(this.sessionId);
    const list = this.store.sessionTerminalsByHost[this.hostId()] ?? [];
    const mine = list.filter((t: HostTerminalInfo): boolean => t.sessionId === rawId);
    return mine.length > 0 ? mine : list;
  }

  private sessionDevices(): HostMobileDevice[] {
    const rawId = rawSessionIdOf(this.sessionId);
    const list = this.store.sessionDevicesByHost[this.hostId()] ?? [];
    const mine = list.filter((d: HostMobileDevice): boolean => d.sessionId === rawId);
    return mine.length > 0 ? mine : list;
  }

  private hasSubView(): boolean {
    return this.selectedFile !== undefined || this.selectedDiff !== undefined ||
      this.detailArtifact !== undefined || this.taskOutputTitle.length > 0 ||
      this.activeDevice !== null;
  }

  private closeSubView(): void {
    this.contentRead++;
    this.diffBusy = false;
    this.fileBusy = false;
    this.taskOutputBusy = false;
    this.selectedFile = undefined;
    this.setSelectedDiff(undefined);
    this.taskOutputId = '';
    this.reloadTaskOutput = false;
    this.detailArtifact = undefined;
    this.taskOutputTitle = '';
    this.taskOutputText = '';
    this.activeDevice = null;
  }

  build() {
    Column({ space: 0 }) {
      // Top bar (hidden when embedded in Workbench Sheet / Tablet Pane)
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.hasSubView()) {
            Row() {
              BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.closeSubView() });
            }
            .width(36)
            .height(36)
            .justifyContent(FlexAlign.Center)
            .borderRadius(18)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.back)
            .onClick((): void => this.closeSubView());
          }
          Column({ space: 1 }) {
            Text(this.hasSubView()
              ? (this.selectedFile?.path || this.selectedDiff?.path || this.detailArtifact?.title || this.taskOutputTitle)
              : this.panelTitle())
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.panelSubtitle().length > 0) {
              Text(this.panelSubtitle())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (!this.hasSubView() && this.panel !== 'board' &&
            (this.panel !== 'files' || this.store.hostOnline(this.hostId()))) {
            Row() {
              YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(36)
            .height(36)
            .justifyContent(FlexAlign.Center)
            .borderRadius(18)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.strings.acctRefresh)
            .onClick((): void => { void this.loadPanel(); });
          }

          Row() {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(36)
          .height(36)
          .justifyContent(FlexAlign.Center)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.nsClose)
          .onClick((): void => this.onClose());
        }
        .width('100%')
        .padding({ left: 18, right: 14, top: 18, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle);
      }

      if (this.loading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else if (this.errorText.length > 0) {
        Column({ space: 10 }) {
          Text(this.errorText)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .textAlign(TextAlign.Center);
          Button(this.strings.retry)
            .height(34)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .onClick((): void => { void this.loadPanel(); });
        }
        .width('100%')
        .layoutWeight(1)
        .padding(24)
        .justifyContent(FlexAlign.Center);
      } else if (this.panel === 'files') {
        FilesPage({
          store: this.store,
          hostId: this.hostId(),
          projectPath: this.folder(),
          sessionId: this.sessionId,
          refreshVersion: this.fileRefresh,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          onMentionPath: (rel: string): void => {
            if (this.onHandoffToComposer !== undefined) {
              this.onHandoffToComposer(`@${rel} `);
              this.onClose();
            }
          },
        }).layoutWeight(1).width('100%');
      } else if (this.panel === 'changes') {
        ChangesPage({
          store: this.store,
          hostId: this.hostId(),
          projectPath: this.folder(),
          palette: this.palette,
          language: this.strings.language,
          onHandoffToComposer: (prompt: string): void => {
            if (this.onHandoffToComposer !== undefined) {
              this.onHandoffToComposer(prompt);
              this.onClose();
            }
          },
        }).layoutWeight(1).width('100%');
      } else if (this.panel === 'artifacts' || (this.panel === 'board' && this.detailArtifact !== undefined)) {
        this.ArtifactsBody();
      } else if (this.panel === 'surfaces') {
        this.SurfacesBody();
      } else if (this.panel === 'board') {
        this.BoardBody();
      } else if (this.panel === 'requests') {
        this.RequestsBody();
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  // MARK: Files

  @Builder
  private FilesBody() {
    if (this.fileBusy) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
    } else if (this.selectedFile !== undefined) {
      Scroll() {
        Column({ space: 8 }) {
          if (this.selectedFile.kind === 'text' && this.selectedFile.text !== undefined) {
            Text(this.selectedFile.text)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          } else if (this.selectedFile.kind === 'too-large') {
            Text(this.zh() ? '文件过大，无法直接预览。' : 'This file is too large to preview.')
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          } else {
            Text(this.zh() ? '二进制或媒体文件，无法以文本预览。' : 'Binary or media file cannot be shown as text.')
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');
    } else {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 16, tint: this.palette.ink3 });
          TextInput({ text: this.fileFilter, placeholder: this.zh() ? '筛选文件…' : 'Filter files…' })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .constraintSize({ minHeight: 38 })
            .padding({ top: 6, bottom: 6 })
            .onChange((val: string): void => { this.fileFilter = val; });
        }
        .padding({ left: 12, right: 12, top: 2, bottom: 2 })
        .margin({ left: 16, right: 16, top: 10 })
        .constraintSize({ minHeight: 40 })
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

        if (this.filteredFiles().length === 0) {
          Column() {
            Text(this.zh() ? '没有找到文件' : 'No files')
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center);
        } else {
          List({ space: 2 }) {
            ForEach(this.filteredFiles(), (filePath: string) => {
              ListItem() {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'file', iconSize: 16, tint: this.palette.ink3 });
                  Text(filePath)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
                }
                .width('100%')
                .constraintSize({ minHeight: 42 })
                .padding({ left: 16, right: 16, top: 8, bottom: 8 })
                .onClick((): void => { void this.openFile(filePath); });
              }
            }, (filePath: string): string => filePath);
          }
          .width('100%')
          .layoutWeight(1);
        }
      }
      .width('100%')
      .layoutWeight(1);
    }
  }

  // MARK: Changes

  private setSelectedDiff(diff: GitFileDiffResult | undefined): void {
    this.selectedDiff = diff;
    this.selectedDiffView = diff !== undefined ? resolveGitFileDiffView(diff) : null;
  }

  private selectedDiffKind(): string {
    return this.selectedDiffView !== null ? this.selectedDiffView.kind : '';
  }

  private selectedDiffFile(): DiffFile {
    const view = this.selectedDiffView;
    if (view !== null && (view.kind === 'patch' || view.kind === 'full')) {
      return view.diff;
    }
    return { path: this.selectedDiff?.path ?? '', added: 0, removed: 0, lines: [] };
  }

  private selectedDiffNotice(): string {
    const view = this.selectedDiffView;
    return view !== null ? gitFileDiffNoticeText(view, this.strings.language) : '';
  }

  @Builder
  private ChangesBody() {
    if (this.diffBusy) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
    } else if (this.selectedDiff !== undefined) {
      Scroll() {
        Column({ space: 10 }) {
          if (this.selectedDiffKind() === 'patch' || this.selectedDiffKind() === 'full') {
            if (this.selectedDiffKind() === 'patch') {
              Text(yuyuUiCopy(this.strings.language).diffPartialPatchNotice)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);
            }
            DiffBlock({
              diff: this.selectedDiffFile(),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              language: this.strings.language,
            });
          } else {
            Text(this.selectedDiffNotice())
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
        }
        .width('100%')
        .padding(16);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');
    } else if (this.changedFiles.length === 0) {
      Column() {
        Text(sessionStrings(this.strings.language).noChanges)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .width('100%')
      .layoutWeight(1)
      .justifyContent(FlexAlign.Center);
    } else {
      List({ space: 2 }) {
        ForEach(this.changedFiles, (file: GitChangedFile) => {
          ListItem() {
            Row({ space: 10 }) {
              Text(file.status.substring(0, 1).toUpperCase())
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(file.status === 'deleted' ? this.palette.dangerStrong :
                  (file.status === 'added' || file.status === 'untracked') ? this.palette.ok : this.palette.control)
                .width(18)
                .textAlign(TextAlign.Center);
              Text(file.path)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              if ((file.insertions ?? 0) > 0 || (file.deletions ?? 0) > 0) {
                Row({ space: 5 }) {
                  if ((file.insertions ?? 0) > 0) {
                    Text(`+${file.insertions}`)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ok);
                  }
                  if ((file.deletions ?? 0) > 0) {
                    Text(`\u2212${file.deletions}`)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong);
                  }
                }
              }
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 16, right: 16, top: 8, bottom: 8 })
            .onClick((): void => { void this.openFileDiff(file); });
          }
        }, (file: GitChangedFile): string => file.path);
      }
      .width('100%')
      .layoutWeight(1);
    }
  }

  // MARK: Artifacts

  @Builder
  private ArtifactsBody() {
    if (this.detailArtifact !== undefined) {
      Column() {
        EmbeddedArtifactViewer({
          store: this.store,
          art: this.detailArtifact,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          ownToasts: !this.embedded,
          onClose: (): void => { this.detailArtifact = undefined; },
          onOpenSession: (fullId: string): void => {
            this.onClose();
            this.onOpenSession(fullId);
          },
        });
      }
      .width('100%')
      .layoutWeight(1);
    } else {
      Column({ space: 0 }) {
        // Scope filter pills: `This session (N)` / `In this project (M)` (default: In this project)
        if (this.sessionId.length > 0) {
          Row({ space: 8 }) {
            Text(`${this.wbCopy().artifactsThisSession} (${this.sessionArtifacts().length})`)
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.artifactScope === 'session' ? this.palette.onFill : this.palette.ink2)
              .padding({ left: 11, right: 11, top: 6, bottom: 6 })
              .borderRadius(999)
              .backgroundColor(this.artifactScope === 'session' ? this.palette.inkFill : this.palette.subtle)
              .onClick((): void => { this.artifactScope = 'session'; });

            Text(`${this.wbCopy().artifactsInProject} (${this.projectArtifacts().length})`)
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.artifactScope === 'project' ? this.palette.onFill : this.palette.ink2)
              .padding({ left: 11, right: 11, top: 6, bottom: 6 })
              .borderRadius(999)
              .backgroundColor(this.artifactScope === 'project' ? this.palette.inkFill : this.palette.subtle)
              .onClick((): void => { this.artifactScope = 'project'; });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 10, bottom: 10 });
        }

        if (this.filteredArtifacts().length === 0) {
          Column({ space: 6 }) {
            YuyuIcon({ icon: 'artifacts', iconSize: 28, tint: this.palette.faint });
            Text(this.artifactScope === 'session' && this.sessionId.length > 0
              ? this.wbCopy().artifactsEmptySession
              : this.wbCopy().artifactsEmptyProject)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink);
            Text(this.wbCopy().artifactsEmptyDetail)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center);
          }
          .width('100%')
          .layoutWeight(1)
          .padding(28)
          .justifyContent(FlexAlign.Center);
        } else {
          List({ space: 8 }) {
            ForEach(this.filteredArtifacts(), (art: ArtifactSummary) => {
              ListItem() {
                Row({ space: 12 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: this.palette.iconInk });
                  }
                  .width(36)
                  .height(36)
                  .borderRadius(10)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.lineSubtle });

                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(art.title || art.id)
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .layoutWeight(1);
                      if (this.artifactScope === 'project' && this.sessionId.length > 0 && art.sessionId === rawSessionIdOf(this.sessionId)) {
                        Text(this.wbCopy().artifactsThisSession)
                          .fontSize(10.5)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink2)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.subtle);
                      }
                    }.width('100%').alignItems(VerticalAlign.Center);

                    Text(`v${art.version} · ${art.kind}`)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => { this.detailArtifact = art; });
              }
              .padding({ left: 16, right: 16 });
            }, (art: ArtifactSummary): string => `${art.id}:${art.version}:${this.artifactScope}`);
          }
          .padding({ top: 4, bottom: 16 })
          .width('100%')
          .layoutWeight(1);
        }
      }
      .width('100%')
      .layoutWeight(1);
    }
  }

  private sessionBrowserTabs(): SessionBrowserTab[] {
    return this.store.browserTabsForSession(this.sessionId);
  }

  // MARK: Surfaces (Browser tabs, Terminals & Devices)

  @Builder
  private SurfacesBody() {
    SurfacesPage({
      store: this.store,
      hostId: this.hostId(),
      sessionId: this.sessionId,
      projectPath: this.folder(),
      initialFocus: 'auto',
      palette: this.palette,
      language: this.strings.language,
      isDark: this.isDark,
      embedded: true,
      onClose: (): void => { if (!this.embedded) this.onClose(); },
      onReferenceInConversation: (snippet: string): void => {
        if (this.onHandoffToComposer !== undefined) {
          this.onHandoffToComposer(snippet);
          this.onClose();
        }
      },
    }).layoutWeight(1).width('100%');
  }

  // MARK: Board (Sub-agents + Background tasks)

  @Builder
  private BoardBody() {
    if (this.taskOutputTitle.length > 0) {
      Scroll() {
        Column() {
          if (!this.store.boardWork(this.sessionId).live) {
            Text(boardStatusLabel(this.store.boardWork(this.sessionId).status, this.strings.language))
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .margin({ bottom: 8 });
          }
          if (this.taskOutputBusy) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
          } else {
            Text(this.taskOutputText || (this.zh() ? '没有输出' : 'No output'))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }
        .width('100%')
        .padding(16);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');
    } else {
      BoardRows({
        store: this.store,
        work: this.store.boardWork(this.sessionId),
        sessionId: this.sessionId,
        palette: this.palette,
        strings: this.strings,
        isDark: this.isDark,
        onClose: this.onClose,
        onOpenSession: this.onOpenSession,
        artifacts: this.sessionArtifacts(),
        onArtifact: (art: ArtifactSummary): void => { this.taskOutputId = ''; this.detailArtifact = art; },
        onOutput: (task: BackgroundTask): void => { void this.openTaskOutput(task); },
      }).layoutWeight(1).width('100%');
    }
  }

  // MARK: Model Requests

  private emptyRequestsText(): string {
    const totals = this.reqOverview;
    if (IOS_PARITY_UI && totals && (totals.requests !== 0 || (totals.costUsd ?? 0) > 0 ||
      (totals.input ?? 0) + (totals.cacheRead ?? 0) + (totals.cacheWrite ?? 0) + (totals.output ?? 0) > 0)) {
      return this.zh() ? '电脑没有给出逐条明细' : 'No per-request details from this computer';
    }
    return this.zh() ? '暂无模型请求记录' : 'No model requests recorded';
  }

  private hasRequestDetails(): boolean {
    const turns = this.reqPage?.turns ?? [];
    return IOS_PARITY_UI ? turns.some((turn: ModelRequestTurnGroup): boolean => turn.requests.length > 0) :
      turns.length > 0;
  }

  @Builder
  private RequestsBody() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.reqOverview !== null) {
          Row({ space: 16 }) {
            if (this.reqOverview.requests !== undefined) {
              Column({ space: 2 }) {
                Text(`${this.reqOverview.requests}`)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                Text(this.zh() ? '请求数' : 'Requests')
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start);
            }
            if (this.reqOverview.costUsd !== undefined) {
              Column({ space: 2 }) {
                Text(UsageFormat.usd(this.reqOverview.costUsd))
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                Text(this.zh() ? '估算费用' : 'Est. cost')
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start);
            }
            if ((this.reqOverview.input ?? 0) + (this.reqOverview.cacheRead ?? 0) + (this.reqOverview.output ?? 0) > 0) {
              Column({ space: 2 }) {
                Text(UsageFormat.count(
                  (this.reqOverview.input ?? 0) + (this.reqOverview.cacheRead ?? 0) +
                  (this.reqOverview.cacheWrite ?? 0) + (this.reqOverview.output ?? 0), this.strings.language))
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                Text(yuyuUiCopy(this.strings.language).tokensLabel)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start);
            }
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle);
        }

        if (IOS_PARITY_UI && (this.reqPage === null || this.reqOverview === null)) {
          Text(this.zh() ? '未能读取模型请求记录' : 'Could not load model requests')
            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.danger);
          Button(this.strings.retry)
            .fontColor(this.palette.control).backgroundColor(this.palette.subtle)
            .onClick((): void => { void this.loadPanel(); });
        } else if (!this.hasRequestDetails()) {
          Text(this.emptyRequestsText())
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .textAlign(TextAlign.Center)
            .padding({ top: 36 });
        }
        if (this.reqPage !== null && this.hasRequestDetails()) {
          ForEach(this.reqPage.turns, (turn: ModelRequestTurnGroup) => {
            Column({ space: 8 }) {
              if (turn.prompt.length > 0) {
                Text(turn.prompt)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%');
              }
              ForEach(turn.requests, (req: ModelRequestSummaryItem) => {
                Column({ space: 6 }) {
                  Row({ space: 8 }) {
                    Row() {
                      ModelNameLine({
                        words: this.requestModel(req).words,
                        note: this.requestModel(req).effort,
                        textSize: scaledFont(13.5, this.store.textSizeIndex),
                        nameWeight: FontWeight.Medium,
                        nameColor: this.palette.ink,
                        originColor: this.palette.ink3,
                      });
                    }
                    .layoutWeight(1);
                    Text(modelRequestStatusLabel(req.status, this.strings.language))
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(req.status === 'failed' ? this.palette.dangerStrong : this.palette.ink3);
                  }
                  .width('100%');

                  Row({ space: 12 }) {
                    if ((req.input ?? 0) + (req.cacheRead ?? 0) > 0) {
                      Text(yuyuUiCopy(this.strings.language).tokensInputShort.replace(
                        '{count}',
                        UsageFormat.count((req.input ?? 0) + (req.cacheRead ?? 0) + (req.cacheWrite ?? 0), this.strings.language),
                      ))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    if ((req.output ?? 0) > 0) {
                      Text(yuyuUiCopy(this.strings.language).tokensOutputShort.replace(
                        '{count}',
                        UsageFormat.count(req.output ?? 0, this.strings.language),
                      ))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    if (req.sentAt !== undefined && req.endedAt !== undefined && req.endedAt > req.sentAt) {
                      Text(`${((req.endedAt - req.sentAt) / 1000).toFixed(1)}s`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .width('100%');

                  if (this.rawExpandedId === req.id) {
                    if (this.rawBusy) {
                      TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
                    } else if (this.rawJsonText.length > 0) {
                      Text(this.rawJsonText.slice(0, 4000))
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2)
                        .copyOption(CopyOptions.LocalDevice)
                        .width('100%')
                        .padding(8)
                        .borderRadius(8)
                        .backgroundColor(this.palette.codeBlock);
                    }
                  }
                }
                .width('100%')
                .padding(12)
                .borderRadius(12)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => {
                  if (req.raw.length > 0) void this.toggleRequestRaw(req);
                });
              }, (req: ModelRequestSummaryItem): string => req.id);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }, (turn: ModelRequestTurnGroup): string => turn.id);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16);
    }
    .align(Alignment.Top)
    .layoutWeight(1)
    .width('100%');
  }
}

@Component
struct BoardWaitingSubagentRow {
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @ObjectLink store: AppStore;
  @Prop @Watch('onSummaryChanged') summary: SessionSummary;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop swarmMember: SwarmSidebarMember | undefined = undefined;
  onOpen: () => void = () => {};
  private watchedId: string = '';

  aboutToAppear(): void {
    this.watchedId = this.summary.id;
    this.store.followSubagentDetail(this.summary);
  }

  aboutToDisappear(): void {
    if (this.watchedId.length > 0) {
      this.store.cancelPendingSubagentRead(this.watchedId);
      this.watchedId = '';
    }
  }

  onSummaryChanged(): void {
    if (this.watchedId !== this.summary.id) {
      if (this.watchedId.length > 0) {
        this.store.cancelPendingSubagentRead(this.watchedId);
      }
      this.watchedId = this.summary.id;
      this.store.followSubagentDetail(this.summary);
    } else {
      this.store.refreshSubagentDetail(this.summary);
    }
  }

  private ran(): RanModel | null {
    return this.store.subSessionModelOf(this.summary, this.store.subagentDetailOf(this.summary.id));
  }

  private title(): string {
    if (this.swarmMember !== undefined && this.swarmMember.name.length > 0) return this.swarmMember.name;
    const copy = sessionStrings(this.strings.language);
    return subagentDisplayTitle(this.summary, copy.subagent, copy.newSessionFallback);
  }

  private wantsText(): string {
    const copy = sessionStrings(this.strings.language);
    const ask = this.store.subagentDetailOf(this.summary.id)?.pendingAsk;
    if (ask === undefined) return copy.boardWaitingForYou;
    if (ask.kind === 'execute' && ask.preview.length > 0) {
      return copy.boardWantsToRun.replace('{cmd}', (): string => ask.preview);
    }
    const title = ask.permission !== undefined ? permissionTitle(ask.permission, this.strings.language) : ask.title;
    const preview = ask.preview.length > 0 && ask.preview !== ask.title ? ask.preview : title;
    return preview.length > 0 ? preview : copy.boardWaitingForYou;
  }

  private spokenInfo(): string {
    const lang = this.strings.language;
    const sep = lang === 'zh-CN' ? '，' : ', ';
    const detail = this.store.subagentDetailOf(this.summary.id);
    const ran = this.ran();
    const modelSpoken = ran !== null
      ? [modelLine(ran.words), ran.effort].filter((p: string): boolean => p.length > 0).join(' ')
      : '';
    const agentName = this.store.agentNameForHost(this.summary.hostId, this.summary.agentId) || this.summary.agentName;
    const took = formatSubagentTook(this.store, this.summary, detail, 'waiting', Date.now(), lang);
    const parts: string[] = [
      this.title(),
      agentName,
      modelSpoken,
      subagentStateWord('waiting', lang),
      this.wantsText(),
      formatSubagentTools(detail?.tools, lang),
      took,
    ].filter((p: string): boolean => p.length > 0);
    return parts.join(sep);
  }

  private isLarge(): boolean {
    return isLargeTextScale(this.store.textSizeIndex, this.systemFontScale);
  }

  build() {
    if (this.isLarge()) {
      Column({ space: 8 }) {
        Row({ space: 11 }) {
          SubagentLeadingMark({
            agentId: this.summary.agentId,
            agentName: this.summary.agentName,
            accountColor: this.store.agentDotColor(this.summary.hostId, this.summary.agentId),
            isDark: this.isDark,
            ink: this.palette.ink,
            markSize: 23,
            markWidth: 28,
            inBubble: false,
            dotRingColor: this.palette.attTint,
            swarmMember: this.swarmMember,
          });
          Column({ space: 2 }) {
            Text(this.title())
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(3);
            if (this.ran() !== null) {
              SubagentLineView({
                modelWords: this.ran()!.words,
                effort: this.ran()!.effort,
                textSize: scaledFont(13, this.store.textSizeIndex),
                inkColor: this.palette.ink2,
                quietColor: this.palette.ink3,
                wraps: true,
                reserveHeight: false,
              });
            }
            Text(this.wantsText())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.att);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .accessibilityGroup(true)
        .accessibilityText(this.spokenInfo());

        Button(sessionStrings(this.strings.language).boardReview, { type: ButtonType.Normal })
          .height(32)
          .padding({ left: 14, right: 14 })
          .borderRadius(10)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .onClick((): void => this.onOpen());
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 13, right: 12, top: 10, bottom: 10 })
      .backgroundColor(this.palette.attTint)
      .onClick((): void => this.onOpen());
    } else {
      Row({ space: 11 }) {
        Row({ space: 11 }) {
          SubagentLeadingMark({
            agentId: this.summary.agentId,
            agentName: this.summary.agentName,
            accountColor: this.store.agentDotColor(this.summary.hostId, this.summary.agentId),
            isDark: this.isDark,
            ink: this.palette.ink,
            markSize: 23,
            markWidth: 28,
            inBubble: false,
            dotRingColor: this.palette.attTint,
            swarmMember: this.swarmMember,
          });

          Column({ space: 2 }) {
            Text(this.title())
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.ran() !== null) {
              SubagentLineView({
                modelWords: this.ran()!.words,
                effort: this.ran()!.effort,
                textSize: scaledFont(13, this.store.textSizeIndex),
                inkColor: this.palette.ink2,
                quietColor: this.palette.ink3,
                wraps: false,
                reserveHeight: false,
              });
            }
            Text(this.wantsText())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.att)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText(this.spokenInfo());

        Button(sessionStrings(this.strings.language).boardReview, { type: ButtonType.Normal })
          .height(32)
          .padding({ left: 13, right: 13 })
          .borderRadius(10)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .flexShrink(0)
          .onClick((): void => this.onOpen());
      }
      .width('100%')
      .constraintSize({ minHeight: 68 })
      .padding({ left: 13, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(this.palette.attTint)
      .onClick((): void => this.onOpen());
    }
  }
}

// A builder keeps its arguments from the first draw. A component follows the current board instead.
@Component
struct BoardRows {
  @ObjectLink store: AppStore;
  @Prop work: SessionBoardWork;
  @Prop sessionId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean;
  onClose: () => void = (): void => {};
  onOpenSession: (id: string) => void = (): void => {};
  @Prop artifacts: ArtifactSummary[] = [];
  onArtifact: (art: ArtifactSummary) => void = (): void => {};
  onOutput: (task: BackgroundTask) => void = (): void => {};

  private zh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private failed(sub: SessionSummary): boolean {
    return sub.status === 'failed' || sub.phase === 'error' || sub.attention === 'error' ||
      sub.lastTurnReason === 'failed' || sub.lastTurnReason === 'limit';
  }

  private unlisted(): string {
    if (this.work.unnamed) return this.zh() ? '仍在后台运行' : 'Still running in background';
    const tasks = this.work.taskCount - this.work.runningTasks.length;
    const agents = this.work.agentCount - this.work.runningAgents.length;
    const parts: string[] = [];
    if (tasks > 0) parts.push(this.zh() ? `${tasks} 个后台任务` : `${tasks} background task${tasks === 1 ? '' : 's'}`);
    if (agents > 0) parts.push(this.zh() ? `${agents} 个子智能体` : `${agents} sub-agent${agents === 1 ? '' : 's'}`);
    return parts.length === 0 ? '' : (this.zh() ? '暂无明细 · ' : 'No details yet · ') + parts.join(' · ');
  }

  private swarmMemberForSubagent(sub: SessionSummary): SwarmSidebarMember | undefined {
    const members = this.store.swarmSidebarMembersFor(this.sessionId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === sub.id || members[i].summary?.id === sub.id) {
        return members[i];
      }
    }
    return undefined;
  }

  private backgroundStatus(task: BackgroundTask): string {
    switch (task.status) {
      case 'running': return this.zh() ? '运行中' : 'Running';
      case 'completed':
      case 'failed': {
        const copy = sessionStrings(this.strings.language);
        const status = task.status === 'failed' ? copy.failed : (this.zh() ? '已完成' : 'Completed');
        const code = exitCodeFromSummary(task.summary);
        const detail = code === undefined ? hostFailureReason(task) :
          copy.boardExitCode.replace('{code}', String(code));
        return detail ? status + ' · ' + detail : status;
      }
      case 'stopped': return this.zh() ? '已停止' : 'Stopped';
      default: return this.zh() ? '状态未知' : 'Unknown status';
    }
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        if (!this.work.live) {
          Text(boardStatusLabel(this.work.status, this.strings.language, true))
            .fontColor(this.palette.ink3);
        } else if (this.unlisted().length > 0) {
          Text(this.unlisted()).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2);
        } else if (this.work.agents.length === 0 &&
          this.work.tasks.length === 0 && this.artifacts.length === 0) {
          Text(this.zh() ? '当前没有子智能体或后台命令' : 'No sub-agents or background commands')
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .textAlign(TextAlign.Center)
            .padding({ top: 48 });
        }

        if (this.work.live && this.work.agents.length > 0) {
          Text(this.zh() ? '子智能体' : 'Sub-agents')
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          ForEach(this.work.agents, (sub: SessionSummary) => {
            if (boardAgentWaiting(sub)) {
              BoardWaitingSubagentRow({
                store: this.store, summary: sub, palette: this.palette, strings: this.strings, isDark: this.isDark,
                swarmMember: this.swarmMemberForSubagent(sub),
                onOpen: (): void => {
                  this.onClose();
                  this.onOpenSession(sub.id);
                },
              });
            } else {
              Row({ space: 10 }) {
                if (this.swarmMemberForSubagent(sub) !== undefined) {
                  SwarmMemberMark({
                    name: this.swarmMemberForSubagent(sub)!.name,
                    colorKey: this.swarmMemberForSubagent(sub)!.colorKey,
                    markSize: 20,
                    isDark: this.isDark,
                  });
                } else {
                  YuyuIcon({ icon: 'subagent', iconSize: 17, tint: this.palette.iconInk });
                }
                Column({ space: 2 }) {
                  Text(this.swarmMemberForSubagent(sub)?.name ?? sub.title)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(sub.agentName)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
                if (this.failed(sub) && !boardAgentRunning(sub) && !boardAgentWaiting(sub)) {
                  Text(this.zh() ? '失败' : 'Failed')
                    .fontSize(scaledFont(11, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.dangerStrong)
                    .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                    .borderRadius(999)
                    .backgroundColor(this.palette.dangerTint);
                } else if (this.swarmMemberForSubagent(sub) !== undefined) {
                  if (boardAgentWaiting(sub)) {
                    Text(this.zh() ? '等你处理' : 'Needs you')
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.att)
                      .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                      .borderRadius(999)
                      .backgroundColor(this.palette.attTint);
                  } else if (boardAgentRunning(sub)) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.fox,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                } else {
                  Text(boardAgentWaiting(sub)
                    ? (this.zh() ? '等你处理' : 'Needs you')
                    : sub.phase === 'background'
                      ? (this.zh() ? '后台任务' : 'Background')
                      : boardAgentRunning(sub)
                        ? (this.zh() ? '运行中' : 'Running')
                        : (this.zh() ? '已完成' : 'Done'))
                    .fontSize(scaledFont(11, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(boardAgentWaiting(sub) ? this.palette.att
                      : sub.phase === 'background' ? this.palette.ink2
                      : boardAgentRunning(sub) ? this.palette.fox
                      : this.palette.ok)
                    .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                    .borderRadius(999)
                    .backgroundColor(boardAgentWaiting(sub) || boardAgentRunning(sub)
                      ? this.palette.attTint
                      : sub.phase === 'background'
                        ? this.palette.card
                        : this.palette.successTint);
                }
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => {
                this.onClose();
                this.onOpenSession(sub.id);
              });
            }
          }, (sub: SessionSummary): string =>
            `${sub.id}:${sub.status}:${sub.pendingRequestCount}:${sub.attention}:${sub.phase}:${sub.needsYouReason}:` +
            `${sub.lastTurnReason}:${sub.title}:${sub.agentName}:${sub.updatedAt}:${this.store.swarmRevision}`);
        }

        if (this.work.live && this.work.tasks.length > 0) {
          Text(this.zh() ? '后台任务' : 'Background tasks')
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          ForEach(this.work.tasks, (task: BackgroundTask) => {
            Row({ space: 10 }) {
              YuyuIcon({
                icon: 'terminal',
                iconSize: 17,
                tint: task.status === 'running' ? this.palette.fox :
                  task.status === 'failed' ? this.palette.dangerStrong : this.palette.ink3,
              });
              Column({ space: 2 }) {
                Text(task.title || task.command || task.id)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(this.backgroundStatus(task))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
              if (task.status === 'running') {
                Button(sessionStrings(this.strings.language).stopAction)
                  .height(28)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(10)
                  .padding({ left: 10, right: 10 })
                  .onClick((): void => { void this.store.stopBackgroundTask(this.sessionId, task.id); });
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { this.onOutput(task); });
          }, (task: BackgroundTask): string => `${this.sessionId}:${task.id}:${task.status}:${task.title}:${task.command}:${task.summary}`);
        }
        if (this.work.live && this.artifacts.length > 0) {
          Text(sessionStrings(this.strings.language).boardArtifacts)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 22, bottom: 6 });

          ForEach(this.artifacts, (art: ArtifactSummary) => {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'artifacts', iconSize: 16, tint: this.palette.control });
              Text(art.title || art.id)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(`v${art.version}`)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .flexShrink(0);
            }
            .width('100%')
            .constraintSize({ minHeight: 36 })
            .padding({ left: 20, right: 20, top: 4, bottom: 4 })
            .alignItems(VerticalAlign.Center)
            .stateStyles({ pressed: { .backgroundColor(this.palette.hover) } })
            .onClick((): void => { this.onArtifact(art); });
          }, (art: ArtifactSummary): string => `ba:${art.id}:${art.version}`);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16);
    }
    .align(Alignment.Top)
    .height('100%')
    .width('100%');
  }
}
