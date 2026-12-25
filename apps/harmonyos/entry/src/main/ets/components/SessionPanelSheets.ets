// Interactive sheets opened from the session bar's panel menu (`...`) and title menu:
// - SessionPanelSheet: Files, Changes, Artifacts, Terminals & Devices, Board, Requests.
// - PullRequestPreviewSheet: Displays GitHub PR status, checks, diff size, and link actions.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import type {
  ArtifactSummary,
  BackgroundTask,
  DiffFile,
  DiffLine,
  MobileDeviceInfo,
  SessionBrowserTab,
  SessionSummary,
  TerminalInfoFull,
} from '@yuyu/kit';
import {
  browserTabDisplayName,
  browserTabSubtitle,
  directSubagentsOf,
  isSessionAtWork,
  pullRequestIcon,
  pullRequestStateLabel,
  rawSessionIdOf,
  sessionFolderOf,
  sessionNeedsAnswer,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type {
  GitChangedFile,
  GitFileDiffResult,
  GitPullRequestDetail,
  HostFileContent,
  HostMobileDevice,
  HostTerminalInfo,
  ModelRequestsOverviewData,
  ModelRequestsPageData,
  ModelRequestSummaryItem,
  ModelRequestTurnGroup,
} from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { TurnDots } from './TurnDots';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { ArtifactPreview } from './ArtifactPreview';
import { ChangesPage } from './ChangesPage';
import { DiffBlock } from './DiffBlock';
import { FilesPage } from './FilesPage';
import { YuyuIcon } from './YuyuIcon';
import { prStateColor } from './SessionBarMenus';
import type { SessionSheetPanelKind } from './SessionBarMenus';
import { SiteIconBadge } from './SiteIconBadge';
import { SwarmMemberMark } from './SwarmMarks';
import { UsageFormat } from './UsageFormat';
import { ArtifactViewerPage } from '../pages/ArtifactViewerPage';
import { DeviceViewerPage } from '../pages/DeviceViewerPage';
import { SurfacesPage } from '../pages/SurfacesPage';
import { TerminalPage } from '../pages/TerminalPage';
import { modelRequestStatusLabel } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from './BackStep';

function buildUnifiedDiff(result: GitFileDiffResult): DiffFile {
  const oldLines = result.oldText !== undefined ? result.oldText.split('\n') : [];
  const newLines = result.newText !== undefined ? result.newText.split('\n') : [];
  let prefix = 0;
  let suffix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  const removed = oldLines.length - prefix - suffix;
  const added = newLines.length - prefix - suffix;
  const lines: DiffLine[] = [];
  for (let i = Math.max(0, prefix - 3); i < prefix; i++) {
    lines.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: oldLines[i] });
  }
  for (let i = prefix; i < prefix + removed; i++) {
    lines.push({ kind: 'remove', oldLine: i + 1, text: oldLines[i] });
  }
  for (let i = prefix; i < prefix + added; i++) {
    lines.push({ kind: 'add', newLine: i + 1, text: newLines[i] });
  }
  for (let i = 0; i < Math.min(suffix, 3); i++) {
    lines.push({
      kind: 'context',
      oldLine: prefix + removed + 1 + i,
      newLine: prefix + added + 1 + i,
      text: newLines[prefix + added + i],
    });
  }
  return { path: result.path, added, removed, lines };
}

@Component
export struct SessionPanelSheet {
  @ObjectLink store: AppStore;
  @Prop panel: SessionSheetPanelKind = 'files';
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop hostIdOverride: string = '';
  @Prop projectPathOverride: string = '';
  @Prop embedded: boolean = false;

  // Files state
  @State private loading: boolean = false;
  @State private errorText: string = '';
  @State private filePaths: string[] = [];
  @State private filesTruncated: boolean = false;
  @State private fileFilter: string = '';
  @State private selectedFile: HostFileContent | undefined = undefined;
  @State private fileBusy: boolean = false;

  // Changes state
  @State private changedFiles: GitChangedFile[] = [];
  @State private selectedDiff: GitFileDiffResult | undefined = undefined;
  @State private diffBusy: boolean = false;

  // Artifacts state
  @State private detailArtifact: ArtifactSummary | undefined = undefined;
  @State private artifactScope: 'project' | 'session' = 'project';
  // Interactive Surfaces state (Terminals & Mobile Devices)
  @State private activeTerminalId: string = '';
  @State private activeTerminalInfo: TerminalInfoFull | null = null;
  @State private activeDevice: MobileDeviceInfo | null = null;
  @State private surfaceBusy: boolean = false;
  @State private fullTerminals: TerminalInfoFull[] = [];
  @State private fullDevices: MobileDeviceInfo[] = [];

  // Board task output state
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

  aboutToAppear(): void {
    void this.loadPanel();
  }

  private hostId(): string {
    if (this.hostIdOverride.length > 0) return this.hostIdOverride;
    const h = this.store.activeSummary?.hostId;
    if (h !== undefined && h.length > 0) return h;
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(0, slash) : '';
  }

  private folder(): string {
    if (this.projectPathOverride.length > 0) return this.projectPathOverride;
    return sessionFolderOf(this.store.activeSummary, this.store.activeThread);
  }

  private projectPath(): string {
    if (this.projectPathOverride.length > 0) return this.projectPathOverride;
    return this.store.activeSummary?.projectPath || this.store.activeThread.projectPath || '';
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
    this.loading = true;
    this.errorText = '';
    const hId = this.hostId();
    const dir = this.folder();
    try {
      if (this.panel === 'files') {
        if (dir.length > 0) {
          const res = await this.store.listProjectFiles(hId, dir);
          this.filePaths = res.paths;
          this.filesTruncated = res.truncated;
        }
      } else if (this.panel === 'changes') {
        if (dir.length > 0) {
          this.changedFiles = await this.store.gitChanges(hId, dir);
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
        this.fullTerminals = res[2];
        this.fullDevices = res[3];
      } else if (this.panel === 'requests') {
        const pair = await Promise.all([
          this.store.fetchModelRequestsOverview(this.sessionId),
          this.store.fetchModelRequests(this.sessionId),
        ]);
        this.reqOverview = pair[0];
        this.reqPage = pair[1];
      }
    } catch (error) {
      this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
    }
  }

  private async openFile(path: string): Promise<void> {
    this.fileBusy = true;
    this.errorText = '';
    try {
      this.selectedFile = await this.store.readProjectFile(this.hostId(), this.folder(), path);
    } catch (error) {
      this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      this.fileBusy = false;
    }
  }

  private async openFileDiff(file: GitChangedFile): Promise<void> {
    this.diffBusy = true;
    this.errorText = '';
    try {
      this.selectedDiff = await this.store.gitFileDiff(this.hostId(), this.folder(), file.path, file.oldPath ?? null);
    } catch (error) {
      this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      this.diffBusy = false;
    }
  }

  private async openTaskOutput(task: BackgroundTask): Promise<void> {
    this.taskOutputTitle = task.title || task.command || task.id;
    this.taskOutputBusy = true;
    this.taskOutputText = '';
    try {
      const res = await this.store.readTaskOutput(this.sessionId, task.id);
      this.taskOutputText = res.output;
    } catch (error) {
      this.taskOutputText = error instanceof Error ? error.message : String(error);
    } finally {
      this.taskOutputBusy = false;
    }
  }

  private async toggleRequestRaw(req: ModelRequestSummaryItem): Promise<void> {
    if (this.rawExpandedId === req.id) {
      this.rawExpandedId = '';
      this.rawJsonText = '';
      return;
    }
    this.rawExpandedId = req.id;
    this.rawBusy = true;
    this.rawJsonText = '';
    try {
      this.rawJsonText = await this.store.fetchModelRequestRaw(this.sessionId, req.raw, false);
    } catch (error) {
      this.rawJsonText = error instanceof Error ? error.message : String(error);
    } finally {
      this.rawBusy = false;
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

  private hostSessions(): SessionSummary[] {
    return this.store.allHostSessions(this.hostId());
  }

  private async createAndOpenTerminal(folderRel: string = ''): Promise<void> {
    if (this.surfaceBusy) return;
    const hId = this.hostId();
    const dir = this.folder();
    if (hId.length === 0 || dir.length === 0) return;
    this.surfaceBusy = true;
    try {
      const rawSid = rawSessionIdOf(this.sessionId);
      const created = await this.store.terminalCreate(hId, dir, 80, 24, rawSid, folderRel.length > 0 ? folderRel : undefined);
      if (created !== null) {
        this.activeTerminalInfo = created;
        this.activeTerminalId = created.id;
        this.fullTerminals = this.fullTerminals.concat([created]);
      }
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.surfaceBusy = false;
    }
  }

  private hasSubView(): boolean {
    return this.selectedFile !== undefined || this.selectedDiff !== undefined ||
      this.detailArtifact !== undefined || this.taskOutputTitle.length > 0 ||
      this.activeTerminalId.length > 0 || this.activeDevice !== null;
  }

  private closeSubView(): void {
    this.selectedFile = undefined;
    this.selectedDiff = undefined;
    this.detailArtifact = undefined;
    this.taskOutputTitle = '';
    this.taskOutputText = '';
    this.activeTerminalId = '';
    this.activeTerminalInfo = null;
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
            .width(34)
            .height(34)
            .justifyContent(FlexAlign.Center)
            .borderRadius(17)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.closeSubView());
          }
          Text(this.hasSubView()
            ? (this.selectedFile?.path || this.selectedDiff?.path || this.detailArtifact?.title || this.taskOutputTitle)
            : this.panelTitle())
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (!this.hasSubView() && this.panel !== 'board') {
            Row() {
              YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 });
            }
            .width(34)
            .height(34)
            .justifyContent(FlexAlign.Center)
            .borderRadius(17)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { void this.loadPanel(); });
          }

          Row() {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 });
          }
          .width(34)
          .height(34)
          .justifyContent(FlexAlign.Center)
          .borderRadius(17)
          .backgroundColor(this.palette.subtle)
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
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          onMentionPath: (rel: string): void => {
            if (this.onHandoffToComposer !== undefined) {
              this.onHandoffToComposer(`@${rel} `);
              this.onClose();
            }
          },
          onOpenInTerminal: (folderRel: string): void => {
            void this.createAndOpenTerminal(folderRel);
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
      } else if (this.panel === 'artifacts') {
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
            .height(34)
            .onChange((val: string): void => { this.fileFilter = val; });
        }
        .padding({ left: 12, right: 12 })
        .margin({ left: 16, right: 16, top: 10 })
        .height(38)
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

  @Builder
  private ChangesBody() {
    if (this.diffBusy) {
      Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
    } else if (this.selectedDiff !== undefined) {
      Scroll() {
        Column({ space: 10 }) {
          if (this.selectedDiff.binary) {
            Text(this.zh() ? '二进制文件差异' : 'Binary file diff')
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          } else if (this.selectedDiff.tooLarge) {
            Text(this.zh() ? '差异过大，无法完整显示。' : 'Diff is too large to display.')
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          } else {
            DiffBlock({
              diff: buildUnifiedDiff(this.selectedDiff),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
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
        ArtifactViewerPage({
          store: this.store,
          art: this.detailArtifact,
          palette: this.palette,
          language: this.strings.language,
          isDark: this.isDark,
          onClose: (): void => { this.detailArtifact = undefined; },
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
                    YuyuIcon({ icon: 'artifacts', iconSize: 18, tint: this.palette.control });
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
                          .fontColor(this.palette.control)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.controlTint);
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
      onReferenceInConversation: (snippet: string): void => {
        if (this.onHandoffToComposer !== undefined) {
          this.onHandoffToComposer(snippet);
          this.onClose();
        }
      },
    }).layoutWeight(1).width('100%');
  }

  // MARK: Board (Sub-agents + Background tasks)

  private swarmMemberForSubagent(sub: SessionSummary): SwarmSidebarMember | undefined {
    const members = this.store.swarmSidebarMembersFor(this.sessionId);
    for (let i = 0; i < members.length; i++) {
      if (members[i].sessionId === sub.id || members[i].summary?.id === sub.id) {
        return members[i];
      }
    }
    return undefined;
  }

  @Builder
  private BoardBody() {
    if (this.taskOutputTitle.length > 0) {
      Scroll() {
        Column() {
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
      Scroll() {
        Column({ space: 14 }) {
          if (directSubagentsOf(this.hostSessions(), this.sessionId).length === 0 &&
            (this.store.activeThread.background ?? []).length === 0) {
            Text(this.zh() ? '当前没有子智能体或后台命令' : 'No sub-agents or background commands')
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding({ top: 48 });
          }

          if (directSubagentsOf(this.hostSessions(), this.sessionId).length > 0) {
            Text(this.zh() ? '子智能体' : 'Sub-agents')
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            ForEach(directSubagentsOf(this.hostSessions(), this.sessionId), (sub: SessionSummary) => {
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
                if (this.swarmMemberForSubagent(sub) !== undefined) {
                  if (this.swarmMemberForSubagent(sub)!.needsYou) {
                    Text(this.zh() ? '等你处理' : 'Needs you')
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.att)
                      .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                      .borderRadius(999)
                      .backgroundColor(this.palette.attTint);
                  } else if (this.swarmMemberForSubagent(sub)!.working) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.fox,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                } else {
                  Text(sessionNeedsAnswer(sub)
                    ? (this.zh() ? '等你处理' : 'Needs you')
                    : sub.phase === 'background'
                      ? (this.zh() ? '后台任务' : 'Background')
                      : isSessionAtWork(sub)
                        ? (this.zh() ? '运行中' : 'Running')
                        : (this.zh() ? '已完成' : 'Done'))
                    .fontSize(scaledFont(11, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(sessionNeedsAnswer(sub) ? this.palette.att
                      : sub.phase === 'background' ? this.palette.ink2
                      : isSessionAtWork(sub) ? this.palette.fox
                      : this.palette.ok)
                    .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                    .borderRadius(999)
                    .backgroundColor(sessionNeedsAnswer(sub) || isSessionAtWork(sub)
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
            }, (sub: SessionSummary): string => `${sub.id}:${sub.status}:${sub.pendingRequestCount}:${this.store.swarmRevision}`);
          }

          if ((this.store.activeThread.background ?? []).length > 0) {
            Text(this.zh() ? '后台任务' : 'Background tasks')
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            ForEach(this.store.activeThread.background ?? [], (task: BackgroundTask) => {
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
                  Text(task.summary || task.status)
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
              .onClick((): void => { void this.openTaskOutput(task); });
            }, (task: BackgroundTask): string => `${task.id}:${task.status}`);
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

  // MARK: Model Requests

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

        if (this.reqPage === null || this.reqPage.turns.length === 0) {
          Text(this.zh() ? '暂无模型请求记录' : 'No model requests recorded')
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .textAlign(TextAlign.Center)
            .padding({ top: 36 });
        } else {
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
                    Text(req.model || this.reqPage?.source || sessionStrings(this.strings.language).model)
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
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
export struct PullRequestPreviewSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop prUrl: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @State private detail: GitPullRequestDetail | undefined = undefined;
  @State private loading: boolean = true;
  @State private errorText: string = '';
  onClose: () => void = () => {};
  onCopied: () => void = () => {};

  aboutToAppear(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      this.detail = await this.store.fetchPullRequest(this.hostId, this.prUrl);
    } catch (error) {
      this.errorText = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
    }
  }

  private openExternal(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (this.prUrl.length > 0) {
      openGuardedExternalLink(context, this.prUrl, this.strings.language);
    }
  }

  private copyUrl(): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.prUrl);
      void pasteboard.getSystemPasteboard().setData(data);
      this.onCopied();
    } catch { /* ignore */ }
  }

  build() {
    Column({ space: 14 }) {
      Row({ space: 10 }) {
        Text(this.detail !== undefined ? `#${this.detail.number}` : sessionStrings(this.strings.language).pullRequests)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 });
        }
        .width(32)
        .height(32)
        .justifyContent(FlexAlign.Center)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ top: 18 });

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .width('100%').height(140).justifyContent(FlexAlign.Center);
      } else if (this.detail !== undefined) {
        Column({ space: 10 }) {
          Text(this.detail.title)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .width('100%');

          Row({ space: 8 }) {
            Row({ space: 5 }) {
              YuyuIcon({
                icon: pullRequestIcon(this.detail.state),
                iconSize: 14,
                tint: prStateColor(this.detail.state, this.isDark),
              });
              Text(pullRequestStateLabel(this.detail.state, this.strings.language))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(prStateColor(this.detail.state, this.isDark));
            }
            .padding({ left: 10, right: 10, top: 4, bottom: 4 })
            .borderRadius(10)
            .backgroundColor(this.palette.subtle);

            Text(`${this.detail.owner}/${this.detail.repo}`)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%');

          Text(`${this.detail.head} → ${this.detail.base}`)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink2)
            .width('100%');

          if (this.detail.additions !== undefined || this.detail.deletions !== undefined) {
            Row({ space: 10 }) {
              Text(`+${this.detail.additions ?? 0}`)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ok);
              Text(`\u2212${this.detail.deletions ?? 0}`)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong);
              if (this.detail.changedFiles !== undefined) {
                Text(`${this.detail.changedFiles} ${this.strings.language === 'zh-CN' ? '个文件' : 'files'}`)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .width('100%');
          }

          if (this.detail.checksState !== 'none') {
            Text(yuyuUiCopy(this.strings.language).prChecksSummary
              .replace('{passed}', String(this.detail.checksPassed))
              .replace('{failed}', String(this.detail.checksFailed))
              .replace('{pending}', String(this.detail.checksPending)))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.detail.checksFailed > 0 ? this.palette.dangerStrong : this.palette.ink2)
              .width('100%');
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      } else if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      Row({ space: 10 }) {
        Button(this.strings.language === 'zh-CN' ? '复制链接' : 'Copy link')
          .layoutWeight(1)
          .height(44)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(14)
          .onClick((): void => this.copyUrl());
        Button(this.strings.language === 'zh-CN' ? '在浏览器中打开' : 'Open in browser')
          .layoutWeight(1)
          .height(44)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.inkFill)
          .borderRadius(14)
          .onClick((): void => this.openExternal());
      }
      .width('100%')
      .padding({ bottom: 16 });
    }
    .width('100%')
    .padding({ left: 20, right: 20 })
    .backgroundColor(this.palette.card);
  }
}
