// Floating liquid-glass dropdown menus opened from the session bar, ported 1:1 from Kettu for iOS
// (SessionScreen.swift, SessionMenuParts.swift, SessionViewers.swift, MenuCard.swift):
// - PanelMenu (`...` button): full-width glass card inset 16vp on left & right.
// - SessionMenu (title tap): centered 286vp glass card with agent header + 3 action groups + PR sub-menu.
// - ViewersMenu (eye count tap): centered 276vp glass card with connected devices & worktree shortcut.

import type {
  GitPanelStatus,
  HostModelProvider,
  HostSummary,
  ModelChoiceOptionEntry,
  SessionBoardWork,
  SessionConfig,
  ModelWords,
  PinMenuModel,
  PinMenuOption,
  PinScope,
  SessionPullRequest,
  SessionSummary,
  SessionThread,
  SessionViewer,
} from '@yuyu/kit';
import {
  IOS_PARITY_UI,
  buildPinMenuModel,
  canPinSessionSummary,
  canRemoveWorktree,
  canRetrySession,
  formatModelChoiceLabel,
  goneWorktreeHidesComposer,
  isBooleanOption,
  effectiveSessionPinScope,
  isSessionRunning,
  isWorktreeLive,
  menuPullRequestsOf,
  modelNameOnly,
  panelChangesDisplay,
  panelSubSessionsDisplay,
  pullRequestColor,
  pullRequestIcon,
  pullRequestStateLabel,
  rawSessionIdOf,
  resumeCommandOf,
  subSessionListOf,
} from '@yuyu/kit';
import type { PanelChangesBadge, PanelSubSessionsBadge } from '@yuyu/kit';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { pinPlaceLabel, pinStrings, pinUpdateFirstLabel } from '../theme/PinStrings';
import type { YuyuStrings } from '../theme/Strings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { UsageFormat } from './UsageFormat';
import { BackStep } from './BackStep';
import { ModelNameLine } from './ComposerParts';

export type SessionBarMenuKind = 'none' | 'session' | 'panel' | 'viewers';
export type SessionSheetPanelKind = 'files' | 'changes' | 'artifacts' | 'surfaces' | 'board' | 'requests';
export type SessionPanelKind = SessionSheetPanelKind | 'subSessions';

export function prStateColor(state: string | undefined, isDark: boolean): string {
  return pullRequestColor(state, isDark);
}

function menuGlassOptions(isDark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

@Component
struct GlassMenuRule {
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  build() {
    Row() {
      Row()
        .width('100%')
        .height(0.5)
        .backgroundColor(this.isDark ? '#1AFFFFFF' : this.palette.line);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 3, bottom: 3 });
  }
}

@Component
struct GlassMenuRow {
  @Prop icon: string = '';
  @Prop label: string = '';
  @Prop iconSize: number = 17;
  @Prop tint: string = '';
  @Prop trailingText: string = '';
  @Prop trailingColor: string = '';
  @Prop showChevron: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop rowMinHeight: number = 36;
  @Prop labelSize: number = 14.5;
  onPress: () => void = () => {};

  build() {
    Row({ space: 11 }) {
      if (this.icon.length > 0) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.icon,
            iconSize: this.iconSize,
            tint: this.tint.length > 0 ? this.tint : (this.isDark ? '#99FFFFFF' : this.palette.ink2),
          });
        }
        .width(20)
        .height(20);
      }
      Text(this.label)
        .fontSize(scaledFont(this.labelSize, this.textSizeIndex))
        .fontColor(this.tint.length > 0 ? this.tint : this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (this.trailingText.length > 0) {
        Text(this.trailingText)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.trailingColor.length > 0 ? this.trailingColor : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '45%' });
      }
      if (this.showChevron) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: this.rowMinHeight })
    .padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .borderRadius(11)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onPress());
  }
}

@Component
export struct SessionBarMenuLayer {
  @Prop @Watch('resetSubLevel') menu: SessionBarMenuKind = 'none';
  @Prop topOffset: number = 56;
  @Prop bottomClearance: number = 128;
  @Prop @Watch('sessionChanged') sessionId: string = '';
  @Prop summary: SessionSummary | undefined = undefined;
  @Prop thread: SessionThread | undefined = undefined;
  @Prop host: HostSummary | undefined = undefined;
  @Prop hostSessions: SessionSummary[] = [];
  @Prop board: SessionBoardWork | undefined = undefined;
  @Prop parentSession: SessionSummary | undefined = undefined;
  @Prop agentDisplayName: string = '';
  /** The words for the model the session runs on; null while unknown. */
  @Prop modelWords: ModelWords | null = null;
  @Prop hostAgents: LiveAgent[] = [];
  @Prop agentOptions: ModelChoiceOptionEntry[] = [];
  @Prop providers: HostModelProvider[] = [];
  @Prop viewers: SessionViewer[] = [];
  @Prop gitStatus: GitPanelStatus | undefined = undefined;
  @Prop sessionArtifactsCount: number = 0;
  @Prop projectArtifactsCount: number = 0;
  @Prop surfaceNames: string[] = [];
  @Prop showSurfaces: boolean = false;
  @Prop canFork: boolean = true;
  @Prop canMute: boolean = false;
  @Prop isMuted: boolean = false;
  @Prop showProject: boolean = false;
  @Prop hasBot: boolean = false;
  @Prop outlineCount: number = 0;
  @Prop supportsBranches: boolean = false;
  @Prop supportsSidebarPins: boolean = false;
  @Prop showComputerPinPlace: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private showingPullRequests: boolean = false;
  @State private showingSwitchAgents: boolean = false;
  @State private showingMore: boolean = false;
  @State private showingPinPlaces: boolean = false;
  @State private overlayWidth: number = 390;
  @State private overlayHeight: number = 800;

  onClose: () => void = () => {};
  onOpenPanel: (panel: SessionPanelKind) => void = () => {};
  onOpenFind: () => void = () => {};
  onOpenSideChat: () => void = () => {};
  onOpenInfo: () => void = () => {};
  onStartRename: () => void = () => {};
  onPickPinScope: (scope: PinScope | null) => void = () => {};
  onFork: () => void = () => {};
  onNewSubSession: () => void = () => {};
  onToggleUnread: () => void = () => {};
  onToggleMute: () => void = () => {};
  onOpenPullRequest: (url: string) => void = () => {};
  onStop: () => void = () => {};
  onRetry: () => void = () => {};
  onCopyResumeCommand: (cmd: string) => void = () => {};
  onCopySessionId: (id: string) => void = () => {};
  onRemoveWorktree: () => void = () => {};
  onArchive: () => void = () => {};
  onDelete: () => void = () => {};
  onOpenProject?: (hostId: string, path: string | null) => void;
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenBotChat: (botId: string) => void = () => {};
  onDetachBotSession: () => void = () => {};
  onOpenParentSession: (fullSessionId: string) => void = () => {};
  onSwitchAgent: (agentId: string) => void = () => {};
  onOpenOutline: () => void = () => {};
  onOpenBranches: () => void = () => {};
  onOpenExport: () => void = () => {};
  onOpenDelegate: () => void = () => {};

  sessionChanged(): void {
    if (IOS_PARITY_UI) this.resetSubLevel();
  }

  private back(): void {
    if (IOS_PARITY_UI && this.showingSwitchAgents) this.showingSwitchAgents = false;
    else if (IOS_PARITY_UI && this.showingPullRequests) this.showingPullRequests = false;
    else if (IOS_PARITY_UI && this.showingPinPlaces) this.showingPinPlaces = false;
    else if (IOS_PARITY_UI && this.showingMore) this.showingMore = false;
    else this.onClose();
  }

  resetSubLevel(): void {
    this.showingMore = false;
    this.showingPullRequests = false;
    this.showingSwitchAgents = false;
    this.showingPinPlaces = false;
  }

  private pinMenuModel(): PinMenuModel {
    const s = this.summary;
    const pinnable = canPinSessionSummary(s) && !this.isStep() && !this.hasParent() && !this.isBotWork() && !this.isSubAgent();
    const isScratch = s !== undefined && (s.scratch === true || s.projectPath.length === 0);
    return buildPinMenuModel({
      kind: 'session',
      currentScope: s !== undefined ? effectiveSessionPinScope(s.pinnedAt, s.pinScope) : null,
      showComputerPlace: this.showComputerPinPlace,
      supportsSidebarPins: this.supportsSidebarPins,
      hostName: this.host?.name ?? s?.hostName ?? '',
      isScratch,
      pinnable,
    });
  }

  private switchableAgents(): LiveAgent[] {
    const current = this.headerAgentId();
    return this.hostAgents.filter((a: LiveAgent): boolean => a.id !== current);
  }

  private maxCardHeight(): number {
    return Math.max(220, this.overlayHeight - this.topOffset - this.bottomClearance);
  }

  private cardBorderColor(): string {
    return this.isDark ? '#33FFFFFF' : this.palette.line;
  }

  private cardShadow(): ShadowOptions {
    return { radius: 28, color: this.isDark ? '#66000000' : '#26000000', offsetY: 14 };
  }

  private mutedIconTint(): string {
    return this.isDark ? '#99FFFFFF' : this.palette.ink2;
  }

  private isSubAgent(): boolean {
    return (this.thread?.origin ?? this.summary?.origin) === 'subagent';
  }

  private isStep(): boolean {
    return this.summary?.task !== undefined || this.summary?.origin === 'task';
  }

  private isBotWork(): boolean {
    return this.summary?.origin === 'bot_work' || this.summary?.bot?.role === 'work';
  }

  private hasParent(): boolean {
    return (this.summary?.parentId !== undefined && this.summary.parentId.length > 0) ||
      (this.thread?.parentId !== undefined && this.thread.parentId.length > 0);
  }

  private headerAgentId(): string {
    return this.thread?.agentId || this.summary?.agentId || '';
  }

  private headerAgentName(): string {
    if (this.agentDisplayName.length > 0) return this.agentDisplayName;
    if (this.summary !== undefined && this.summary.agentName.length > 0) return this.summary.agentName;
    return this.headerAgentId();
  }

  private headerModelName(): string {
    const config = this.thread?.config ?? [];
    const modelOpt = config.find((opt: SessionConfig): boolean => opt.category === 'model' && !isBooleanOption(opt));
    let rawValue = '';
    if (modelOpt !== undefined) {
      rawValue = typeof modelOpt.value === 'string' ? modelOpt.value : '';
      const choice = modelOpt.choices.find((c): boolean => c.value === rawValue);
      if (choice !== undefined && choice.name.length > 0) return choice.name;
    } else {
      rawValue = this.summary?.model ?? '';
    }
    if (rawValue.length === 0) return '';
    return formatModelChoiceLabel(
      this.headerAgentId(),
      rawValue,
      this.agentOptions,
      this.providers,
    ) ?? rawValue;
  }

  private headerModelWords(): ModelWords {
    return this.modelWords ?? modelNameOnly(this.headerModelName());
  }

  private headerTokens(): string {
    const usage = this.thread?.usage;
    if (usage === undefined) return '';
    return sessionStrings(this.strings.language).tokensSuffix
      .replace('{count}', UsageFormat.count(usage.used, this.strings.language));
  }

  private pullRequests(): SessionPullRequest[] {
    return menuPullRequestsOf(this.summary);
  }

  private resumeCommand(): string | null {
    return this.summary !== undefined ? resumeCommandOf(this.summary) : null;
  }

  private isRunningNow(): boolean {
    const st = this.thread?.status;
    if (st !== undefined) return st === 'running' || st === 'awaiting_permission';
    return this.summary !== undefined && isSessionRunning(this.summary);
  }

  private canRetryNow(): boolean {
    if (this.thread === undefined) return false;
    const connected = this.host?.signal === 'connected' ||
      (this.host !== undefined && this.host.signal === undefined && this.host.connection !== 'offline');
    return canRetrySession(this.thread, connected, this.summary);
  }

  private artifactsBadge(): string {
    const shown = this.sessionArtifactsCount > 0 ? this.sessionArtifactsCount : this.projectArtifactsCount;
    return shown > 0 ? `${shown}` : '';
  }

  private changesBadge(): PanelChangesBadge {
    const st = this.gitStatus;
    if (st === undefined || !st.hasRepo) {
      return panelChangesDisplay(null, 0, 0, this.strings.language);
    }
    return panelChangesDisplay(st.changeCount, st.changes.insertions, st.changes.deletions, this.strings.language);
  }

  private subSessionsBadge(): PanelSubSessionsBadge {
    const list = subSessionListOf(this.hostSessions, this.sessionId);
    return panelSubSessionsDisplay(list, this.strings.language);
  }

  private boardBadge(): string {
    const work = this.board;
    if (work === undefined) return '';
    if (work.live && work.unnamed) return this.strings.language === 'zh-CN' ? '运行中' : 'Running';
    const count = work.runningCount;
    if (count <= 0) return '';
    return sessionStrings(this.strings.language).runningCount.replace('{count}', `${count}`);
  }

  private surfacesBadge(): string {
    return this.surfaceNames.length > 0 ? this.surfaceNames.join(' · ') : '';
  }

  private worktreeChangesNote(): string {
    const copy = sessionStrings(this.strings.language);
    const st = this.gitStatus;
    if (st === undefined || !st.hasRepo) return copy.worktreeLabel;
    const files: number = st.changeCount;
    if (files === 0) return copy.worktreeNoChanges;
    return copy.worktreeFilesChanged.replace('{count}', `${files}`);
  }

  private viewerName(viewer: SessionViewer): string {
    const copy = sessionStrings(this.strings.language);
    if (viewer.kind === 'host') return this.host?.name || this.summary?.hostName || copy.aDevice;
    return viewer.name && viewer.name.length > 0 ? viewer.name : copy.aDevice;
  }

  private viewerIcon(viewer: SessionViewer): string {
    if (viewer.kind === 'host') return 'laptop';
    return 'computer';
  }

  private viewerNote(viewer: SessionViewer): string {
    if (viewer.kind === 'host') return sessionStrings(this.strings.language).kettuOnComputer;
    return '';
  }

  build() {
    if (this.menu !== 'none') {
      Stack({ alignContent: Alignment.Top }) {
        BackStep({ over: false, onBack: (): void => this.back() });
        if (this.menu === 'panel') {
          this.PanelMenuCard();
        } else if (this.menu === 'session' && this.summary !== undefined) {
          this.SessionMenuCard();
        } else if (this.menu === 'viewers') {
          this.ViewersMenuCard();
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor('#01000000')
      .onAreaChange((_old: Area, next: Area): void => {
        const w = Number(next.width);
        const h = Number(next.height);
        if (w > 0) this.overlayWidth = w;
        if (h > 0) this.overlayHeight = h;
      })
      .onClick((): void => this.onClose());
    }
  }

  // MARK: Panel Menu (`...` button, full-width inset 16vp)

  @Builder
  private PanelMenuCard() {
    Column() {
      Column() {
        Scroll() {
        Column() {
          GlassMenuRow({
            icon: 'folder',
            label: sessionStrings(this.strings.language).panelFiles,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenPanel('files'); },
          });
          this.PanelChangesRow();
          GlassMenuRow({
            icon: 'artifacts',
            label: sessionStrings(this.strings.language).panelArtifacts,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            trailingText: this.artifactsBadge(),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenPanel('artifacts'); },
          });
          if (this.showSurfaces) {
            GlassMenuRow({
              icon: 'terminal',
              label: sessionStrings(this.strings.language).panelSurfaces,
              iconSize: 18,
              rowMinHeight: 40,
              labelSize: 15,
              isDark: this.isDark,
              trailingText: this.surfacesBadge(),
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
              onPress: (): void => { this.onClose(); this.onOpenPanel('surfaces'); },
            });
          }

          GlassMenuRule({ palette: this.palette, isDark: this.isDark });

          GlassMenuRow({
            icon: 'task-daily',
            label: sessionStrings(this.strings.language).panelBoard,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            trailingText: this.boardBadge(),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenPanel('board'); },
          });
          if (!this.isSubAgent()) {
            this.PanelSubSessionsRow();
          }
          GlassMenuRow({
            icon: 'activity',
            label: sessionStrings(this.strings.language).panelRequests,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenPanel('requests'); },
          });

          GlassMenuRule({ palette: this.palette, isDark: this.isDark });

          if (this.thread?.sideChat !== undefined) {
            GlassMenuRow({
              icon: 'side-chat',
              label: sessionStrings(this.strings.language).sideChat,
              iconSize: 18,
              rowMinHeight: 40,
              labelSize: 15,
              isDark: this.isDark,
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
              onPress: (): void => { this.onClose(); this.onOpenSideChat(); },
            });
          }
          GlassMenuRow({
            icon: 'search',
            label: sessionStrings(this.strings.language).findInSession,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenFind(); },
          });
          GlassMenuRow({
            icon: 'info',
            label: sessionStrings(this.strings.language).sessionInfo,
            iconSize: 18,
            rowMinHeight: 40,
            labelSize: 15,
            isDark: this.isDark,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            onPress: (): void => { this.onClose(); this.onOpenInfo(); },
          });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: this.maxCardHeight() - 10 })
      .width('100%');
    }
    .width('100%')
    .padding(5)
    .backgroundColor(this.isDark ? '#12FFFFFF' : Color.Transparent);
    }
    .width(Math.max(240, this.overlayWidth - 28))
    .margin({ top: this.topOffset })
    .borderRadius(22)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, menuGlassOptions(this.isDark, this.palette.raised))
    .border({ width: 0.5, color: this.cardBorderColor() })
    .shadow(this.cardShadow())
    .clip(true)
    .onClick((): void => {});
  }

  @Builder
  private PanelChangesRow() {
    Row({ space: 11 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'git-compare', iconSize: 18, tint: this.mutedIconTint() });
      }
      .width(20)
      .height(20);
      Text(sessionStrings(this.strings.language).panelChanges)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .layoutWeight(1);
      if (this.changesBadge().kind === 'diff') {
        Row({ space: 6 }) {
          Text(`+${this.changesBadge().insertions}`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ok);
          Text(`\u2212${this.changesBadge().deletions}`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong);
        };
      } else if (this.changesBadge().kind === 'text' && this.changesBadge().text.length > 0) {
        Text(this.changesBadge().text)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 40 })
    .padding({ left: 12, right: 12, top: 7, bottom: 7 })
    .borderRadius(11)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => { this.onClose(); this.onOpenPanel('changes'); });
  }

  @Builder
  private PanelSubSessionsRow() {
    Row({ space: 11 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'subsession', iconSize: 18, tint: this.mutedIconTint() });
      }
      .width(20)
      .height(20);
      Text(sessionStrings(this.strings.language).panelSubSessions)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .layoutWeight(1);
      if (this.subSessionsBadge().waiting > 0) {
        Text(this.subSessionsBadge().text)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att);
      } else if (this.subSessionsBadge().text.length > 0) {
        Text(this.subSessionsBadge().text)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 40 })
    .padding({ left: 12, right: 12, top: 7, bottom: 7 })
    .borderRadius(11)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => { this.onClose(); this.onOpenPanel('subSessions'); });
  }

  // MARK: Session Title Menu (centered 286vp glass card)

  @Builder
  private FindAction() {
    GlassMenuRow({
      icon: 'search',
      label: sessionStrings(this.strings.language).findInSession,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onOpenFind(); },
    });
  }

  @Builder
  private OutlineBranchAndSideChat() {
    GlassMenuRow({
      icon: 'plan',
      label: sessionStrings(this.strings.language).outlineAction,
      trailingText: this.outlineCount > 0 ? `${this.outlineCount}` : '',
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onOpenOutline(); },
    });
    if (this.supportsBranches) {
      GlassMenuRow({
        icon: 'branch',
        label: sessionStrings(this.strings.language).branchesAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onOpenBranches(); },
      });
    }
    if (this.thread?.sideChat !== undefined) {
      GlassMenuRow({
        icon: 'side-chat',
        label: sessionStrings(this.strings.language).sideChat,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onOpenSideChat(); },
      });
    }
  }

  @Builder
  private InfoAction() {
    GlassMenuRow({
      icon: 'info',
      label: sessionStrings(this.strings.language).sessionInfo,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onOpenInfo(); },
    });
  }

  @Builder
  private NameAndPin() {
    GlassMenuRow({
      icon: 'edit',
      label: sessionStrings(this.strings.language).renameAction,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onStartRename(); },
    });
    if (this.pinMenuModel().canPin) {
      GlassMenuRow({
        icon: 'pin',
        label: pinStrings(this.strings.language).pinAction,
        showChevron: true,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.showingPinPlaces = true; },
      });
    }
  }

  @Builder
  private ForkAction() {
    if (this.canFork) {
      GlassMenuRow({
        icon: 'git-fork',
        label: sessionStrings(this.strings.language).forkAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onFork(); },
      });
    }
  }

  @Builder
  private NewChildAction() {
    GlassMenuRow({
      icon: 'subsession',
      label: sessionStrings(this.strings.language).newSubSession,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onNewSubSession(); },
    });
  }

  @Builder
  private ReadAction() {
    GlassMenuRow({
      icon: 'circle',
      label: this.summary?.unread
        ? sessionStrings(this.strings.language).markAsRead
        : sessionStrings(this.strings.language).markAsUnread,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onToggleUnread(); },
    });
  }

  @Builder
  private MuteAction() {
    if (this.canMute) {
      GlassMenuRow({
        icon: this.isMuted ? 'bell' : 'bell-off',
        label: this.isMuted
          ? sessionStrings(this.strings.language).unmuteAction
          : sessionStrings(this.strings.language).muteAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onToggleMute(); },
      });
    }
  }

  @Builder
  private PullRequestActions() {
    if (this.pullRequests().length > 1) {
      GlassMenuRow({
        icon: 'pr',
        label: sessionStrings(this.strings.language).pullRequests,
        trailingText: `${this.pullRequests().length}`,
        showChevron: true,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.showingPullRequests = true; },
      });
    } else if (this.pullRequests().length === 1) {
      GlassMenuRow({
        icon: 'pr',
        label: sessionStrings(this.strings.language).openPullRequest.replace(
          '{n}', `${this.pullRequests()[0].number}`),
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => {
          const url = this.pullRequests()[0].url;
          this.onClose();
          this.onOpenPullRequest(url);
        },
      });
    }
  }

  @Builder
  private SwitchAndDelegate() {
    if (!this.isSubAgent() && !this.isStep() && !this.isRunningNow() &&
      !goneWorktreeHidesComposer(this.summary) && this.switchableAgents().length > 0) {
      GlassMenuRow({
        icon: 'swap',
        label: sessionStrings(this.strings.language).switchAgentAction,
        showChevron: true,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.showingSwitchAgents = true; },
      });
    }
    if (!this.isSubAgent() && !this.isStep()) {
      GlassMenuRow({
        icon: 'computer',
        label: sessionStrings(this.strings.language).delegateAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onOpenDelegate(); },
      });
    }
  }

  @Builder
  private StopAndRetry() {
    if (this.isRunningNow()) {
      GlassMenuRow({
        icon: 'stop',
        label: sessionStrings(this.strings.language).stopAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onStop(); },
      });
    }
    if (this.canRetryNow()) {
      GlassMenuRow({
        icon: 'refresh',
        label: sessionStrings(this.strings.language).retryAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onRetry(); },
      });
    }
  }

  @Builder
  private CopyResumeAction() {
    if (this.resumeCommand() !== null) {
      GlassMenuRow({
        icon: 'copy',
        label: sessionStrings(this.strings.language).copyResumeCommand,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => {
          const cmd = this.resumeCommand();
          this.onClose();
          if (cmd !== null) this.onCopyResumeCommand(cmd);
        },
      });
    }
  }

  @Builder
  private ExportAction() {
    GlassMenuRow({
      icon: 'upload',
      label: sessionStrings(this.strings.language).exportAction,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => { this.onClose(); this.onOpenExport(); },
    });
  }

  @Builder
  private CopyAndRemoveActions() {
    GlassMenuRow({
      icon: 'copy',
      label: sessionStrings(this.strings.language).copySessionId,
      isDark: this.isDark,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onPress: (): void => {
        const rawId = rawSessionIdOf(this.summary?.id ?? this.sessionId);
        this.onClose();
        this.onCopySessionId(rawId);
      },
    });
    if (!this.isStep() && !this.hasParent() && canRemoveWorktree(this.summary?.worktree)) {
      GlassMenuRow({
        icon: 'folder-remove',
        label: sessionStrings(this.strings.language).removeWorktreeAction,
        isDark: this.isDark,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        onPress: (): void => { this.onClose(); this.onRemoveWorktree(); },
      });
    }
  }

  @Builder
  private MoreSubMenu() {
    Scroll() {
      Column() {
        GlassMenuRow({
          icon: 'back',
          label: sessionStrings(this.strings.language).more,
          isDark: this.isDark,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onPress: (): void => this.back(),
        });
        GlassMenuRule({ palette: this.palette, isDark: this.isDark });
        this.OutlineBranchAndSideChat();
        this.NewChildAction();
        this.ForkAction();
        this.SwitchAndDelegate();
        this.ReadAction();
        GlassMenuRule({ palette: this.palette, isDark: this.isDark });
        this.CopyResumeAction();
        this.CopyAndRemoveActions();
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
    .scrollBar(BarState.Off)
    .constraintSize({ maxHeight: this.maxCardHeight() - 10 })
    .width('100%');
  }

  @Builder
  private SessionMenuCard() {
    Column() {
      Column() {
      if (this.showingPullRequests) {
        this.PullRequestsSubMenu();
      } else if (this.showingSwitchAgents) {
        this.SwitchAgentsSubMenu();
      } else if (this.showingPinPlaces) {
        this.PinPlacesSubMenu();
      } else if (IOS_PARITY_UI && this.showingMore) {
        this.MoreSubMenu();
      } else {
        Scroll() {
          Column() {
            // Agent header
            if (this.headerAgentId().length > 0) {
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  if (agentMarkMedia(this.headerAgentId(), this.isDark) !== null) {
                    Image(agentMarkMedia(this.headerAgentId(), this.isDark) as Resource)
                      .width(17)
                      .height(17)
                      .objectFit(ImageFit.Contain);
                  } else {
                    Text(this.headerAgentName().substring(0, 1).toUpperCase())
                      .fontSize(12.5)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                  }
                }
                .width(28)
                .height(28)
                .borderRadius(8)
                .backgroundColor(this.isDark ? '#18191D' : this.palette.card)
                .border({ width: 0.5, color: this.isDark ? '#22FFFFFF' : this.palette.line });

                Column({ space: 1 }) {
                  Text(this.headerAgentName())
                    .fontSize(scaledFont(14.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  if (this.headerModelWords().name.length > 0) {
                    ModelNameLine({
                      words: this.headerModelWords(),
                      textSize: scaledFont(11.5, this.textSizeIndex),
                      nameColor: this.palette.ink3,
                      originColor: this.palette.ink3,
                      dotted: true,
                    });
                  }
                  if (this.headerTokens().length > 0) {
                    Text(this.headerTokens())
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1);
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .alignItems(VerticalAlign.Center);

              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            }

            if (IOS_PARITY_UI && this.summary?.task?.taskId && this.onOpenTask) {
              GlassMenuRow({
                icon: 'flowchart',
                label: projectStrings(this.strings.language).openTask,
                isDark: this.isDark,
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
                onPress: (): void => {
                  const summary = this.summary;
                  if (!summary?.task?.taskId || summary.id !== this.sessionId) return;
                  this.onClose();
                  this.onOpenTask?.(summary.hostId, summary.task.taskId);
                },
              });
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            } else if (this.isBotWork()) {
              if (this.hasBot && this.summary?.bot?.botId) {
                GlassMenuRow({
                  icon: 'bot',
                  label: sessionStrings(this.strings.language).openBotChat,
                  isDark: this.isDark,
                  palette: this.palette,
                  textSizeIndex: this.textSizeIndex,
                  onPress: (): void => {
                    const botId = this.summary?.bot?.botId ?? '';
                    this.onClose();
                    if (botId.length > 0) this.onOpenBotChat(botId);
                  },
                });
              }
              GlassMenuRow({
                icon: 'unlink',
                label: sessionStrings(this.strings.language).moveToRegularSession,
                isDark: this.isDark,
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
                onPress: (): void => { this.onClose(); this.onDetachBotSession(); },
              });
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            } else if (this.parentSession !== undefined) {
              GlassMenuRow({
                icon: 'back',
                label: sessionStrings(this.strings.language).backToParent.replace('{title}', this.parentSession.title),
                isDark: this.isDark,
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
                onPress: (): void => {
                  const id = this.parentSession?.id ?? '';
                  this.onClose();
                  if (id.length > 0) this.onOpenParentSession(id);
                },
              });
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            }

            if (IOS_PARITY_UI) {
              if (this.showProject) {
                GlassMenuRow({
                  icon: 'folder',
                  label: homeNewSessionStrings(this.strings.language).openProject,
                  isDark: this.isDark,
                  palette: this.palette,
                  textSizeIndex: this.textSizeIndex,
                  onPress: (): void => {
                    const session = this.summary;
                    if (!session || session.id !== this.sessionId) return;
                    this.onClose();
                    this.onOpenProject?.(session.hostId, session.scratch ? null : session.projectPath);
                  },
                });
              }
              if (this.isRunningNow() || this.canRetryNow()) {
                this.StopAndRetry();
              }
              if (this.showProject || this.isRunningNow() || this.canRetryNow()) {
                GlassMenuRule({ palette: this.palette, isDark: this.isDark });
              }
              this.NameAndPin();
              this.MuteAction();
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
              this.FindAction();
              this.InfoAction();
              this.ExportAction();
              this.PullRequestActions();
              GlassMenuRow({
                icon: 'more',
                label: sessionStrings(this.strings.language).more,
                showChevron: true,
                isDark: this.isDark,
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
                onPress: (): void => { this.showingMore = true; },
              });
            } else {
              this.FindAction();
              this.OutlineBranchAndSideChat();
              this.InfoAction();
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
              this.NameAndPin();
              this.ForkAction();
              this.NewChildAction();
              this.ReadAction();
              this.MuteAction();
              this.PullRequestActions();
              this.SwitchAndDelegate();
              this.StopAndRetry();
              GlassMenuRule({ palette: this.palette, isDark: this.isDark });
              this.CopyResumeAction();
              this.ExportAction();
              this.CopyAndRemoveActions();
            }
            if (!this.isStep()) {
              if (IOS_PARITY_UI) {
                GlassMenuRule({ palette: this.palette, isDark: this.isDark });
              }
              if (!this.hasParent()) {
                GlassMenuRow({
                  icon: 'archive',
                  label: sessionStrings(this.strings.language).archiveAction,
                  isDark: this.isDark,
                  palette: this.palette,
                  textSizeIndex: this.textSizeIndex,
                  onPress: (): void => { this.onClose(); this.onArchive(); },
                });
              }
              GlassMenuRow({
                icon: 'trash',
                label: sessionStrings(this.strings.language).deleteAction,
                tint: this.palette.dangerStrong,
                isDark: this.isDark,
                palette: this.palette,
                textSizeIndex: this.textSizeIndex,
                onPress: (): void => { this.onClose(); this.onDelete(); },
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: this.maxCardHeight() - 10 })
        .width('100%');
      }
      }
      .width('100%')
      .padding(5)
      .backgroundColor(this.isDark ? '#12FFFFFF' : Color.Transparent);
    }
    .width(Math.min(264, Math.max(228, Math.round(this.overlayWidth * 0.68))))
    .margin({ top: this.topOffset })
    .borderRadius(22)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, menuGlassOptions(this.isDark, this.palette.raised))
    .border({ width: 0.5, color: this.cardBorderColor() })
    .shadow(this.cardShadow())
    .clip(true)
    .onClick((): void => {});
  }

  @Builder
  private PinPlacesSubMenu() {
    Column() {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'back', iconSize: 16, tint: this.palette.ink2 });
        Text(pinStrings(this.strings.language).pinAction)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .constraintSize({ minHeight: 38 })
      .padding({ left: 10, right: 12, top: 6, bottom: 6 })
      .borderRadius(10)
      .onClick((): void => { this.showingPinPlaces = false; });

      GlassMenuRule({ palette: this.palette, isDark: this.isDark });

      ForEach(this.pinMenuModel().options, (opt: PinMenuOption) => {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(pinPlaceLabel(opt.scope, this.strings.language))
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(opt.checked ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(opt.disabled ? this.palette.faint : this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });

            if (opt.disabled && opt.needsHostUpdateName !== undefined && opt.needsHostUpdateName.length > 0) {
              Text(pinUpdateFirstLabel(opt.needsHostUpdateName, this.strings.language))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.faint)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (opt.checked) {
            YuyuIcon({
              icon: 'check',
              iconSize: 15,
              tint: opt.disabled ? this.palette.faint : this.palette.control,
            });
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 38 })
        .padding({ left: 12, right: 12, top: 7, bottom: 7 })
        .borderRadius(11)
        .alignItems(VerticalAlign.Center)
        .enabled(!opt.disabled)
        .onClick((): void => {
          if (!opt.disabled && this.pinMenuModel().options.some((current: PinMenuOption): boolean =>
            current.scope === opt.scope && !current.disabled)) {
            this.onClose();
            this.onPickPinScope(opt.scope);
          }
        });
      }, (opt: PinMenuOption): string =>
        `${this.sessionId}:${opt.scope}:${opt.checked ? 1 : 0}:${opt.disabled ? 1 : 0}:${opt.needsHostUpdateName ?? ''}`);

      if (this.pinMenuModel().showUnpin) {
        GlassMenuRule({ palette: this.palette, isDark: this.isDark });

        Row() {
          Text(pinStrings(this.strings.language).unpinAction)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(1)
            .layoutWeight(1);
        }
        .width('100%')
        .constraintSize({ minHeight: 38 })
        .padding({ left: 12, right: 12, top: 7, bottom: 7 })
        .borderRadius(11)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          this.onClose();
          this.onPickPinScope(null);
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private SwitchAgentsSubMenu() {
    Column() {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'back', iconSize: 16, tint: this.palette.ink2 });
        Text(sessionStrings(this.strings.language).switchAgentAction)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ left: 10, right: 12, top: 8, bottom: 8 })
      .onClick((): void => { this.showingSwitchAgents = false; });

      GlassMenuRule({ palette: this.palette, isDark: this.isDark });

      ForEach(this.switchableAgents(), (agent: LiveAgent) => {
        GlassMenuRow({
          icon: 'bot',
          label: agent.name,
          isDark: this.isDark,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onPress: (): void => {
            this.onClose();
            this.onSwitchAgent(agent.id);
          },
        });
      }, (agent: LiveAgent): string => agent.id);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PullRequestsSubMenu() {
    Column() {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'back', iconSize: 16, tint: this.palette.ink2 });
        Text(sessionStrings(this.strings.language).pullRequests)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .constraintSize({ minHeight: 38 })
      .padding({ left: 10, right: 10, top: 4, bottom: 4 })
      .borderRadius(10)
      .onClick((): void => { this.showingPullRequests = false; });

      GlassMenuRule({ palette: this.palette, isDark: this.isDark });

      Scroll() {
        Column() {
          ForEach(this.pullRequests(), (pr: SessionPullRequest) => {
            Row({ space: 9 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: pullRequestIcon(pr.state ?? 'open'),
                  iconSize: 18,
                  tint: pr.state ? prStateColor(pr.state, this.isDark) : this.palette.ink3,
                });
              }
              .width(22)
              .height(22)
              .margin({ top: 2 });

              Column({ space: 1 }) {
                Text(`#${pr.number}`)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Row({ space: 6 }) {
                  if (pr.state !== undefined && pr.state.length > 0) {
                    Text(pullRequestStateLabel(pr.state, this.strings.language))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(prStateColor(pr.state, this.isDark));
                  }
                  Text(`${pr.owner}/${pr.repo}`)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (pr.failing) {
                YuyuIcon({ icon: 'x-circle', iconSize: 14, tint: this.palette.dangerStrong });
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: 10, right: 10, top: 7, bottom: 7 })
            .borderRadius(12)
            .onClick((): void => {
              this.onClose();
              this.onOpenPullRequest(pr.url);
            });
          }, (pr: SessionPullRequest): string => pr.url);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: this.maxCardHeight() - 60 })
      .width('100%');
    }
    .width('100%');
  }

  // MARK: Viewers Menu (eye count tap, centered 276vp glass card)

  @Builder
  private ViewersMenuCard() {
    Column() {
      Column() {
        Text(sessionStrings(this.strings.language).openOnDevices.replace('{count}', `${this.viewers.length + 1}`))
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .width('100%')
        .padding({ left: 12, right: 12, top: 6, bottom: 4 });

      Scroll() {
        Column() {
          Row({ space: 11 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'phone', iconSize: 19, tint: this.palette.ink2 });
            }
            .width(22)
            .height(22);
            Column({ space: 1 }) {
              Text(sessionStrings(this.strings.language).thisDevice)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1);
              Text(sessionStrings(this.strings.language).kettuOnHarmony)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }
          .width('100%')
          .constraintSize({ minHeight: 44 })
          .padding({ left: 12, right: 12 });

          ForEach(this.viewers, (viewer: SessionViewer, idx: number) => {
            Row({ space: 11 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: this.viewerIcon(viewer), iconSize: 19, tint: this.palette.ink2 });
              }
              .width(22)
              .height(22);
              Column({ space: 1 }) {
                Text(this.viewerName(viewer))
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                if (this.viewerNote(viewer).length > 0) {
                  Text(this.viewerNote(viewer))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 12, right: 12 });
          }, (viewer: SessionViewer, idx: number): string => `${viewer.kind}-${viewer.id ?? idx}`);

          if (this.pullRequests().length > 0) {
            GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            Row({ space: 11 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: pullRequestIcon(this.pullRequests()[0].state ?? 'open'),
                  iconSize: 18,
                  tint: prStateColor(this.pullRequests()[0].state, this.isDark),
                });
              }
              .width(22)
              .height(22);
              Text(sessionStrings(this.strings.language).openPullRequest.replace(
                '{n}',
                `${this.pullRequests()[0].number}`,
              ))
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 12, right: 12 })
            .borderRadius(12)
            .onClick((): void => {
              const url = this.pullRequests()[0].url;
              this.onClose();
              this.onOpenPullRequest(url);
            });
          }

          if (isWorktreeLive(this.summary?.worktree) && this.summary?.worktree !== undefined) {
            GlassMenuRule({ palette: this.palette, isDark: this.isDark });
            Row({ space: 11 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'branch', iconSize: 19, tint: this.palette.ink2 });
              }
              .width(22)
              .height(22);
              Column({ space: 1 }) {
                Text(this.summary.worktree.branch)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(this.worktreeChangesNote())
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 12, right: 12 })
            .borderRadius(12)
            .onClick((): void => {
              this.onClose();
              this.onOpenPanel('changes');
            });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: this.maxCardHeight() - 40 })
      .width('100%');
      }
      .width('100%')
      .padding(5)
      .backgroundColor(this.isDark ? '#12FFFFFF' : Color.Transparent);
    }
    .width(Math.min(264, Math.max(228, Math.round(this.overlayWidth * 0.68))))
    .margin({ top: this.topOffset })
    .borderRadius(22)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, menuGlassOptions(this.isDark, this.palette.raised))
    .border({ width: 0.5, color: this.cardBorderColor() })
    .shadow(this.cardShadow())
    .clip(true)
    .onClick((): void => {});
  }
}
