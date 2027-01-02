import type { LinkApproval } from './ElicitationCards';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  botJobOfResult,
  canonicalMediaFileKey,
  decisionEntryOf,
  FILE_ACCESS_TOOL,
  isKettuDividerEvent,
  isKettuInlineEvent,
  isPlanApproval,
  kettuEventOf,
  mediaBlobSourceKey,
  mediaCarriedSourceKey,
  openRequestFromEntry,
  parseArtifactLink,
  stepCheckDataOf,
  stepTime,
  stripLegacyBotContext,
  swarmReceiptOf,
  threadEntryAwaitsApproval,
  unknownEntryKindOf,
  workflowSourceId,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  AttachmentRecord,
  BotJob,
  CompactionStatus,
  ComputerAppChoice,
  ControlAskAnswer,
  ConversationRow,
  DecisionEntry,
  DeviceAccessChoice,
  ElicitationFormValue,
  ExtensionChangeDecision,
  ExtensionChangeRpcOutcome,
  FromHandoff,
  GenUiEntry,
  GenUiStateMap,
  HostModelProvider,
  ImageBlobRef,
  MarketPublishDecision,
  MarketPublishVisibility,
  McpChangeDecision,
  MediaItem,
  ModelChoiceOptionEntry,
  NoticeCardActions,
  RetryTarget,
  ProblemReportOutcome,
  ProjectHooksChoice,
  ProjectMcpChoice,
  QuestionAnswer,
  QuestionResult,
  RemoteDelegationEntry,
  SettingsChangeDecision,
  SiteAccessChoice,
  SurfaceAccessChoice,
  TaskSummary,
  ThreadEntry,
  WorkflowSuggestionItem,
} from '@yuyu/kit';
import type { RevisionTarget } from '../state/ArtifactRevision';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import type { TranscriptHit } from './TranscriptSearch';
import type { ReplyGalleryLoader } from '../state/ReplyGalleryCache';
import type { ThreadRefDirectory } from '../state/ThreadRefDirectory';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import type { ThreadHostMetaBox, ThreadPaletteBox, ThreadStringsBox } from './ThreadRowBoxes';
import { compactionLabel, sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import type { NewBotPrefill } from '../theme/BotV2Strings';
import type { AnswerOutcome } from '../state/RequestAnswerFeedback';
import { evaluateAnswerOutcome, formatRequestAnswerError } from '../state/RequestAnswerFeedback';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import {
  ControlAskCard,
  ControlNoteDivider,
  DeviceAccessCard,
  FileAccessCard,
  HostRequestCard,
  SurfaceAccessCard,
} from './AccessRequestCards';
import { ApprovalCard } from './ApprovalCard';
import { RoutineChangeCard } from './RoutineChangeCards';
import { BotChangeCard, BotDispatchCard, BotHandoffRow } from './BotThreadCards';
import {
  BotChannelReplyCard,
  BotDeliveryCard,
  BotEventLine,
  BotNoticeCard,
  BotReceiptCard,
  BotSshAccessCard,
  BotTargetAccessCard,
  BotWorkRequestCard,
} from './BotThreadCardsV2';
import { ChangesCard } from './ChangesCard';
import { DecisionThreadCard } from './DecisionCards';
import { ElicitationCard } from './ElicitationCards';
import { ExtensionChangeCard } from './ExtensionChangeCards';
import { MarkdownText } from './MarkdownText';
import { NoticeCard } from './NoticeCard';
import { PersonalAgentReceipts, PersonalAgentResultCard } from './PersonalAgentCards';
import type { BotJobSheetRequest } from './PersonalAgentSheets';
import { PlanApprovalCard } from './PlanApprovalCard';
import { ProblemReportCard, PublishCard } from './PublishReportCards';
import { QuestionCard } from './QuestionCard';
import { SshAccessCard, SshAlertCard, SshExecCard } from './SshSessionCards';
import { ThreadSubagentCard } from './SubagentViews';
import {
  McpChangeCard,
  MemoryProposalCard,
  PluginDenialLine,
  ProjectHooksCard,
  ProjectMcpCard,
  SettingsChangeCard,
} from './SystemRequestCards';
import { TakeoverLine } from './TakeoverLine';
import {
  YuyuDividerRow,
  YuyuEventLine,
  RemoteDelegationEntryCard,
  StepCheckCard,
  TurnFooter,
  UnknownEntryCard,
} from './ThreadParityCards';
import type { StepPickName } from './ThreadParityCards';
import {
  ThreadArtifactCard,
  ThreadCarriedRefsView,
  ThreadGitLine,
  ThreadSessionMessageCard,
} from './ThreadRichCards';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { GenUiCard } from './WorkflowGenUiCards';
import { WorkflowReturnCard } from './WorkflowReturnCard';
import { WorkflowSuggestionCard } from './WorkflowSuggestionCard';

const EMPTY_CONVERSATION_ROW: ConversationRow = { id: '', work: false, entries: [] };
const EMPTY_STEP_PICK_NAMES: StepPickName[] = [];

interface ShownImage {
  source: string;
  /** The picture whose original is still on its way. */
  waiting?: ImageBlobRef;
}

@Component
export struct ThreadEntryView {
  row: ConversationRow = EMPTY_CONVERSATION_ROW;
  anchorId: string = '';
  @Prop @Watch('revealSearchHit') searchTarget: boolean = false;
  @Prop searchHit: TranscriptHit | null = null;
  onSearchText?: (controller: TextController) => void;
  paletteBox?: ThreadPaletteBox = undefined;
  @Prop paletteVersion: number = 0;
  @Prop palette?: ThemePalette = undefined;
  stringsBox?: ThreadStringsBox = undefined;
  strings?: YuyuStrings = undefined;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop canEdit: boolean = false;
  @Prop canFork: boolean = false;
  @Prop online: boolean = true;
  @Prop hostName: string = '';
  @Prop agentName: string = '';
  @Prop takeoverAgentName: string = '';
  sessionId: string = '';
  hostId: string = '';
  @Prop isSubagentSession: boolean = false;
  @Prop parentAgentName: string = '';
  /** The names for the picks of a step check. */
  @Prop pickNames?: StepPickName[] = undefined;
  blobUrls?: Record<string, string> = undefined;
  readBlobUrl?: (key: string) => string | undefined = undefined;
  @Prop blobsRevision: number = 0;
  @Prop noticeActions: NoticeCardActions | undefined = undefined;
  @Prop noticeActionBusy: boolean = false;
  @Prop noticeCanSwitchAgent: boolean = false;
  @Prop noticeBackupName: string = '';
  hostMetaBox?: ThreadHostMetaBox = undefined;
  @Prop hostMetaVersion: number = 0;
  agentOptions: ModelChoiceOptionEntry[] = [];
  providers: HostModelProvider[] = [];
  hostAgents: LiveAgent[] = [];
  onEditFromHere: (entryId: string) => void = () => {};
  onForkFromEntry: (entryId: string) => void = () => {};
  onEnsureBlob: (hash: string) => void = () => {};
  onOpenLocalLink?: (rawTarget: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  onOpenGalleryImage?: (path: string) => void;
  galleryLoader?: ReplyGalleryLoader;
  threadRefs?: ThreadRefDirectory;
  onOpenMedia?: (item: MediaItem) => void;
  onOpenSession?: (fullSessionId: string) => void;
  onRetryNotice: (failure?: RetryTarget) => void = () => {};
  onResumeNotice: () => void = () => {};
  onSwitchAgentNotice: (failure?: RetryTarget) => void = () => {};
  onRetryNoticeWithBackup: (failure?: RetryTarget) => void = () => {};
  onViewUsageNotice: () => void = () => {};
  onOpenMcpServer?: (hostId: string, serverId: string) => void;
  @State expanded: boolean = false;
  @State canExpand: boolean = false;
  @State private userBubbleAvailableWidthVp: number = 0;

  private activePalette(): ThemePalette {
    const _v = this.paletteVersion;
    void _v;
    return this.paletteBox !== undefined ? this.paletteBox.current : this.palette!;
  }

  private activeLanguage(): AppLanguage {
    return this.stringsBox !== undefined ? this.language : (this.strings?.language ?? this.language);
  }

  private activeStrings(): YuyuStrings {
    const _lang = this.language;
    void _lang;
    return this.stringsBox !== undefined ? this.stringsBox.current : this.strings!;
  }

  private blobUrlFor(hash: string): string | undefined {
    const _rev = this.blobsRevision;
    void _rev;
    const key = `${this.sessionId}:${hash}`;
    if (this.readBlobUrl !== undefined) return this.readBlobUrl(key);
    return this.blobUrls !== undefined ? this.blobUrls[key] : undefined;
  }

  private activeAgentOptions(): ModelChoiceOptionEntry[] {
    const _v = this.hostMetaVersion;
    void _v;
    return this.hostMetaBox !== undefined ? this.hostMetaBox.agentOptions : this.agentOptions;
  }

  private activeProviders(): HostModelProvider[] {
    const _v = this.hostMetaVersion;
    void _v;
    return this.hostMetaBox !== undefined ? this.hostMetaBox.providers : this.providers;
  }

  private activeHostAgents(): LiveAgent[] {
    const _v = this.hostMetaVersion;
    void _v;
    return this.hostMetaBox !== undefined ? this.hostMetaBox.hostAgents : this.hostAgents;
  }

  aboutToAppear(): void {
    this.revealSearchHit();
    this.requestBlobs();
  }

  private requestBlobs(): void {
    const blobs = this.row?.entries?.[0]?.imageBlobs ?? [];
    for (let i = 0; i < blobs.length; i++) {
      if (this.blobUrlFor(blobs[i].hash) === undefined) {
        this.onEnsureBlob(blobs[i].hash);
      }
    }
  }

  /** The pictures in their order, each as its thumbnail until the original is here. */
  private shownImages(): ShownImage[] {
    const blobs = this.row.entries[0]?.imageBlobs ?? [];
    const out: ShownImage[] = (this.row.entries[0]?.images ?? [])
      .filter((source: string): boolean => !blobs.some((it: ImageBlobRef): boolean => it.thumb === source))
      .map((source: string): ShownImage => ({ source }));
    for (let i = 0; i < blobs.length; i++) {
      const url = this.blobUrlFor(blobs[i].hash) ?? '';
      const thumb = blobs[i].thumb ?? '';
      if (url.length > 0) out.push({ source: url });
      else if (thumb.length > 0) out.push({ source: thumb, waiting: blobs[i] });
    }
    return out;
  }

  private pendingBlobs(): ImageBlobRef[] {
    const blobs = this.row.entries[0]?.imageBlobs ?? [];
    const out: ImageBlobRef[] = [];
    for (let i = 0; i < blobs.length; i++) {
      if (this.blobUrlFor(blobs[i].hash) === undefined && (blobs[i].thumb ?? '').length === 0) {
        out.push(blobs[i]);
      }
    }
    return out;
  }

  revealSearchHit(): void {
    if (this.searchTarget) this.expanded = true;
  }

  private copyUserText(): void {
    const raw = this.row.botPromptText !== undefined
      ? this.row.botPromptText
      : stripLegacyBotContext(this.row.entries[0]?.text ?? '');
    if (raw.length === 0) return;
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, raw);
      void board.setData(data).then((): void => {
        showAppToast(this.activeStrings().actionCopied, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  @Builder
  private UserBubbleMenu() {
    Menu() {
      MenuItem({ content: sessionStrings(this.activeLanguage()).sideChatCopy })
        .onClick((): void => { this.copyUserText(); });
      if (this.canEdit && this.row.entries[0] !== undefined) {
        MenuItem({ content: sessionStrings(this.activeLanguage()).editFromHereAction })
          .onClick((): void => {
            const targetId = this.row.entries[0]?.id ?? '';
            if (targetId.length > 0) this.onEditFromHere(targetId);
          });
      }
    }
  }

  @Builder
  private Images() {
    ForEach(this.shownImages(), (image: ShownImage, index: number) => {
      Image(image.source)
        .constraintSize({ maxHeight: 260 })
        .objectFit(ImageFit.Contain)
        .autoResize(true)
        .interpolation(ImageInterpolation.Medium)
        .borderRadius(8)
        .onAppear((): void => { if (image.waiting !== undefined) this.onEnsureBlob(image.waiting.hash); })
        .onClick((): void => {
          if (image.waiting !== undefined) {
            this.onOpenMedia?.({
              sourceKey: mediaBlobSourceKey(this.sessionId, image.waiting.hash),
              canonicalKey: canonicalMediaFileKey(`${this.sessionId}:${image.waiting.hash}`),
              sourceKind: 'blob',
              mediaKind: 'image',
              name: `image-${index + 1}.png`,
              sessionId: this.sessionId,
              blobHash: image.waiting.hash,
              mimeType: image.waiting.mimeType,
              thumb: image.waiting.thumb,
            });
          } else if (this.onOpenMedia !== undefined) {
            const key = `${this.sessionId}/${this.row.entries[0]?.id ?? 'img'}#${index}`;
            this.onOpenMedia({
              sourceKey: mediaCarriedSourceKey(key),
              canonicalKey: canonicalMediaFileKey(key),
              sourceKind: 'carried',
              mediaKind: 'image',
              name: `image-${index + 1}.png`,
              sessionId: this.sessionId,
              dataUrl: image.source,
              carriedKey: key,
            });
          }
        });
    }, (image: ShownImage, index: number): string => `${this.blobsRevision}:${index}:${image.waiting?.hash ?? ''}`);
    ForEach(this.pendingBlobs(), (ref: ImageBlobRef) => {
      Row({ space: 6 }) {
        TurnDots({ phase: 'read', color: this.activePalette().ink3, dotGridSize: 14 });
        Text(this.activeLanguage() === 'zh-CN' ? '正在加载图片…' : 'Loading image…')
          .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.activePalette().threadMuted);
      }.padding({ left: 8, right: 8, top: 6, bottom: 6 }).borderRadius(8).backgroundColor(this.activePalette().card)
        .onAppear((): void => { this.onEnsureBlob(ref.hash); });
    }, (ref: ImageBlobRef): string => ref.hash);
    ForEach(this.row.entries[0].attachments ?? [], (attachment: AttachmentRecord) => {
      Text(attachment.name).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.activePalette().threadMuted);
    }, (attachment: AttachmentRecord, index: number): string => `${index}:${attachment.id}:${attachment.name}`);
  }

  @Builder
  private UserBubble() {
    Column({ space: 4 }) {
      Scroll() {
        Column({ space: 5 }) {
          MarkdownText({
            staticBlocks: this.row.markdown,
            searchHit: this.searchHit, onSearchText: this.onSearchText,
            user: true,
            threadRefs: this.threadRefs,
            availableWidthVp: this.userBubbleAvailableWidthVp,
            paletteBox: this.paletteBox,
            paletteVersion: this.paletteVersion,
            palette: this.paletteBox === undefined ? this.palette : undefined,
            language: this.activeLanguage(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
            galleryOnline: this.online,
            onOpenLocalLink: this.onOpenLocalLink,
            onOpenArtifactLink: this.onOpenArtifactLink,
            onOpenGalleryImage: this.onOpenGalleryImage,
            galleryLoader: this.galleryLoader,
          });
          this.Images();
        }.alignItems(HorizontalAlign.Start).onAreaChange((_old: Area, next: Area): void => {
          this.canExpand = Number(next.height) > scaledFont(21 * 6, this.textSizeIndex);
        });
      }
      .constraintSize({ maxHeight: this.expanded ? 100000 : scaledFont(21 * 6, this.textSizeIndex) })
      .enableScrollInteraction(false).scrollBar(BarState.Off).align(Alignment.TopStart);
      if (this.canExpand) {
        Button(this.expanded ? sessionStrings(this.activeLanguage()).showLess : sessionStrings(this.activeLanguage()).showMore)
          .height(28).padding(0).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.activePalette().control)
          .backgroundColor(Color.Transparent).onClick((): void => { this.expanded = !this.expanded; });
      }
    }.alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 9, bottom: 9 })
      .backgroundColor(this.activePalette().messageUserBg).borderRadius(this.activePalette().radii.messageUser)
      .bindContextMenu(this.UserBubbleMenu, ResponseType.LongPress);
    if (this.row.entries[0].steered === true) {
      Text(sessionStrings(this.activeLanguage()).steered).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.activePalette().threadMuted);
    }
  }

  private compactionText(): string {
    const entry = this.row.entries[0];
    const status: CompactionStatus = entry.compaction !== undefined
      ? entry.compaction.status
      : (entry.streaming === true ? 'in_progress' : 'completed');
    return compactionLabel(status, entry.compaction?.trigger, this.activeLanguage());
  }

  private stopLabel(): string {
    const entry = this.row.entries[0];
    const copy = sessionStrings(this.activeLanguage());
    const chinese = this.activeLanguage() === 'zh-CN';
    const duration = stepTime(this.row.turnDurationMs ?? entry.durationMs ?? 0, chinese);
    if (entry.stopReason === 'end_turn' || entry.stopReason === 'completed' || entry.stopReason === '') {
      return `${copy.turnEnd} ${duration}`;
    }
    let reason = copy.stopped;
    if (entry.stopReason === 'refusal') reason = chinese ? '已拒绝' : 'Refused';
    else if (entry.stopReason === 'max_tokens') reason = chinese ? '已在 token 上限处停止' : 'Stopped at the token limit';
    else if (entry.stopReason === 'cancelled') reason = chinese ? '已取消' : 'Cancelled';
    return `${reason} · ${duration}`;
  }

  build() {
    Column({ space: 5 }) {
      if (this.row.entries[0].kind === 'user' && isKettuDividerEvent(kettuEventOf(this.row.entries[0]))) {
        YuyuDividerRow({
          event: kettuEventOf(this.row.entries[0])!,
          fallbackText: this.row.entries[0].text ?? '',
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'user' && isKettuInlineEvent(kettuEventOf(this.row.entries[0]))) {
        YuyuEventLine({
          event: kettuEventOf(this.row.entries[0])!,
          senderTitle: this.row.entries[0].fromSessionTitle ?? '',
          hostId: this.hostId,
          threadRefs: this.threadRefs,
          onOpenSession: this.onOpenSession,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'tool' && stepCheckDataOf(this.row.entries[0]) !== undefined) {
        StepCheckCard({
          toolTitle: this.row.entries[0].tool?.name ?? 'report_step',
          checkData: stepCheckDataOf(this.row.entries[0])!,
          pickNames: this.pickNames ?? EMPTY_STEP_PICK_NAMES,
          durationLabel: this.row.entries[0].tool?.durationMs !== undefined
            ? stepTime(this.row.entries[0].tool.durationMs, this.activeLanguage() === 'zh-CN')
            : '',
          agentOptions: this.activeAgentOptions(),
          providers: this.activeProviders(),
          hostAgents: this.activeHostAgents(),
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'session_message' ||
        (this.row.entries[0].kind === 'user' &&
          (this.row.botPromptTitle !== undefined ||
            this.row.entries[0].fromSessionId !== undefined || this.row.entries[0].fromSessionEnded !== undefined ||
            this.row.entries[0].kettu === true || this.isSubagentSession))) {
        ThreadSessionMessageCard({
          entry: this.row.entries[0],
          markdown: this.row.markdown ?? [],
          botPromptTitle: this.row.botPromptTitle ?? '',
          isSubagentSession: this.isSubagentSession,
          parentAgentName: this.parentAgentName,
          hostId: this.hostId,
          palette: this.activePalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          galleryOnline: this.online,
          onOpenSession: this.onOpenSession,
          onOpenLocalLink: this.onOpenLocalLink,
          onOpenArtifactLink: this.onOpenArtifactLink,
          onOpenGalleryImage: this.onOpenGalleryImage,
          galleryLoader: this.galleryLoader,
          threadRefs: this.threadRefs,
        });
      } else if (this.row.entries[0].kind === 'user') {
        Column({ space: 4 }) { this.UserBubble(); }
          .alignItems(HorizontalAlign.End).padding({ left: 59 }).width('100%')
          .onAreaChange((_old: Area, next: Area): void => {
            // Available content width inside UserBubble = full row width - left indent (59) - bubble horizontal padding (14 * 2).
            const rowW = Number(next.width);
            if (!Number.isFinite(rowW) || rowW <= 0) return;
            const avail = Math.max(120, Math.floor(rowW - 59 - 28));
            if (Math.abs(avail - this.userBubbleAvailableWidthVp) >= 2) {
              this.userBubbleAvailableWidthVp = avail;
            }
          });
      } else if (this.row.entries[0].kind === 'assistant') {
        MarkdownText({
          staticBlocks: this.row.markdown,
          searchHit: this.searchHit, onSearchText: this.onSearchText,
          paletteBox: this.paletteBox,
          paletteVersion: this.paletteVersion,
          palette: this.paletteBox === undefined ? this.palette : undefined,
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          streaming: this.row.entries[0].streaming === true,
          galleryOnline: this.online,
          onOpenLocalLink: this.onOpenLocalLink,
          onOpenArtifactLink: this.onOpenArtifactLink,
          onOpenGalleryImage: this.onOpenGalleryImage,
          galleryLoader: this.galleryLoader,
          threadRefs: this.threadRefs,
        });
        if (this.row.id === this.row.entries[0].id) this.Images();
      } else if (this.row.entries[0].kind === 'git' && this.row.entries[0].gitEntry !== undefined) {
        ThreadGitLine({
          entry: this.row.entries[0].gitEntry,
          palette: this.activePalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          threadRefs: this.threadRefs,
        });
      } else if (this.row.entries[0].kind === 'control_note' && this.row.entries[0].controlNote !== undefined) {
        ControlNoteDivider({
          entry: this.row.entries[0].controlNote,
          agentName: this.agentName,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'bot_event' && this.row.entries[0].botEvent !== undefined) {
        BotEventLine({
          entry: this.row.entries[0].botEvent,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'plugin_denial' && this.row.entries[0].pluginDenial !== undefined) {
        PluginDenialLine({
          entry: this.row.entries[0].pluginDenial,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'changes' && this.row.fileChanges !== undefined && this.row.fileChanges.length > 0) {
        ChangesCard({
          changes: this.row.fileChanges,
          palette: this.activePalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'takeover' && this.row.entries[0].takeover !== undefined) {
        TakeoverLine({
          entry: this.row.entries[0].takeover,
          agentName: this.takeoverAgentName,
          palette: this.activePalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'turn_end') {
        TurnFooter({
          label: this.stopLabel(),
          replyMarkdown: this.row.replyMarkdown ?? '',
          replyEntryId: this.row.replyEntryId ?? this.row.entries[0].id,
          canFork: this.canFork,
          online: this.online,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          onFork: (entryId: string): void => this.onForkFromEntry(entryId),
        });
      } else if (this.row.entries[0].kind === 'compaction') {
        Text(this.compactionText()).fontColor(this.activePalette().threadMuted)
          .fontSize(scaledFont(12, this.textSizeIndex)).padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(12).backgroundColor(this.activePalette().subtle);
      } else if (this.row.entries[0].questionResults !== undefined) {
        ForEach(this.row.entries[0].questionResults, (result: QuestionResult) => {
          Column({ space: 4 }) {
            Text(result.question).fontColor(this.activePalette().ink2).fontSize(scaledFont(14, this.textSizeIndex));
            Text(result.answered ? result.answer ?? this.activeStrings().questionSubmitted : sessionStrings(this.activeLanguage()).skip)
              .fontColor(this.activePalette().threadMuted).fontSize(scaledFont(13, this.textSizeIndex));
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(10).backgroundColor(this.activePalette().subtle);
        }, (_result: QuestionResult, index: number): string => String(index));
      } else if (this.row.entries[0].kind === 'notice' && this.row.entries[0].dismissed !== true) {
        NoticeCard({
          entry: this.row.entries[0],
          actions: this.noticeActions,
          actionBusy: this.noticeActionBusy,
          canSwitchAgent: this.noticeCanSwitchAgent,
          backupName: this.noticeBackupName,
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenLocalLink: this.onOpenLocalLink,
          onOpenArtifactLink: this.onOpenArtifactLink,
          onRetry: (): void => this.onRetryNotice(this.noticeActions?.failure),
          onResume: (): void => this.onResumeNotice(),
          onSwitchAgent: (): void => this.onSwitchAgentNotice(this.noticeActions?.failure),
          onRetryWithBackup: (): void => this.onRetryNoticeWithBackup(this.noticeActions?.failure),
          onViewUsage: (): void => this.onViewUsageNotice(),
          onOpenMcpServer: this.onOpenMcpServer !== undefined && this.hostId.length > 0
            ? (serverId: string): void => {
              if (this.onOpenMcpServer !== undefined) this.onOpenMcpServer(this.hostId, serverId);
            }
            : undefined,
        });
      } else if (this.row.entries[0].kind === 'unsupported' && swarmReceiptOf(this.row.entries[0]) === undefined) {
        UnknownEntryCard({
          hostName: this.hostName,
          rawKind: unknownEntryKindOf(this.row.entries[0]) ?? '',
          palette: this.activePalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      }
    }.id(this.anchorId).width('100%').alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct StoreThreadEntryView {
  @ObjectLink store: AppStore;
  sessionId: string = '';
  hostId: string = '';
  @Prop hostName: string = '';
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop folder: string = '';
  @Prop running: boolean = false;
  @Prop answersInDock: boolean = false;
  /** The card moved a moment ago, as one near it was handled elsewhere; see `AnswerPause`. */
  @Prop answersWait: boolean = false;
  row: ConversationRow = EMPTY_CONVERSATION_ROW;
  anchorId: string = '';
  paletteBox?: ThreadPaletteBox = undefined;
  @Prop paletteVersion: number = 0;
  @Prop palette?: ThemePalette = undefined;
  stringsBox?: ThreadStringsBox = undefined;
  strings?: YuyuStrings = undefined;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  /** The entry the chat was just scrolled to. */
  @Prop highlightedEntryId: string = '';
  linkApproval?: () => LinkApproval;
  linkVisible: () => boolean = (): boolean => false;
  onResolvePermission: (requestId: string, optionId: string, note?: string) => Promise<void> = async () => {};
  onSubmitQuestion: (requestId: string, answers: QuestionAnswer[]) => Promise<void> = async () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotTasks: (hostId: string, botId: string) => void = () => {};
  onOpenNewBot: (hostId: string, prefill: NewBotPrefill) => void = () => {};
  onOpenRoutine?: (hostId: string, routineId: string) => void;
  /** Fills the composer after a workflow came back, for the user to finish and send. */
  onContinueWorkflow: () => void = () => {};
  /** Asks before a workflow that made something stops. */
  onAskStop: (taskId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenTaskDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onOpenArtifact?: (artifact: ArtifactSummary, resultSessionId?: string) => void;
  onOpenBotChat?: (hostId: string, botId: string, chatId: string) => void;
  onAskToRevise?: (target: RevisionTarget, prompt: string) => void;
  onShowEntry?: (entryId: string) => void;
  onOpenJobSheet?: (request: BotJobSheetRequest) => void;
  onOpenArtifactLink?: (rawUrl: string, hostId?: string) => void;
  onOpenMedia?: (item: MediaItem) => void;
  onOpenMcpServer?: (hostId: string, serverId: string) => void;
  onOpenDecisionCompare?: (entry: DecisionEntry, selectedOptionId: string) => void;
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private checkOutcome(outcome: AnswerOutcome | undefined): void {
    if (outcome === undefined) throw new Error(formatRequestAnswerError(undefined, this.activeLanguage()));
    const decision = evaluateAnswerOutcome(outcome, this.activeLanguage());
    if (!decision.leaveRequest) throw new Error(decision.message);
  }

  private waitsAfterMove(): boolean {
    const entry = this.row.entries[0];
    return this.answersWait && (openRequestFromEntry(entry) !== undefined || entry.workflowSuggestionId !== undefined);
  }

  private startedTask(taskId: string): TaskSummary | undefined {
    return this.store.tasks.find((task: TaskSummary): boolean =>
      task.id === taskId && task.hostId === this.hostId && workflowSourceId(task) === this.sessionId);
  }

  /** The workflow a suggestion here started, once there is something to say of it. */
  private startedFrom(cardId: string): string {
    const answer = this.workflowSuggestionFor(cardId)?.answer;
    const taskId = answer?.kind === 'started' ? answer.taskId ?? '' : '';
    if (taskId.length === 0) return '';
    return this.startedTask(taskId) !== undefined || this.store.activeThread.entries.some((entry: ThreadEntry): boolean =>
      entry.taskDelivery?.taskId === taskId) ? taskId : '';
  }

  /** The suggestion's own card in this conversation shows what became of the workflow. */
  private shownAtSuggestion(taskId: string): boolean {
    return this.store.activeThread.entries.some((entry: ThreadEntry): boolean =>
      entry.kind === 'tool' && entry.workflowSuggestionId !== undefined &&
        this.startedFrom(entry.workflowSuggestionId) === taskId);
  }

  /** Changes with what the lists hold of a workflow, for its card to read the rest again. */
  private taskStamp(taskId: string): string {
    const task = this.startedTask(taskId);
    let stamp = `${task?.updatedAt ?? 0}/${task?.status ?? ''}/${this.online}`;
    const steps = task?.steps ?? [];
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].heldByUser !== undefined) stamp += `/${steps[i].id}:${steps[i].heldByUser}`;
    }
    return stamp;
  }

  private workflowSuggestionFor(cardId: string): WorkflowSuggestionItem | undefined {
    const list = this.store.workflowSuggestionsFor(this.sessionId);
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === cardId) return list[i];
    }
    return undefined;
  }

  private settledReportForDelegation(delegationId: string): RemoteDelegationEntry | undefined {
    const entries: ThreadEntry[] = this.store.activeThread.entries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const rd = entries[i].remoteDelegation;
      if (rd !== undefined && rd.phase === 'report' && rd.delegationId === delegationId) {
        return rd;
      }
    }
    return undefined;
  }

  private hasMatchingFileAccessToolRow(): boolean {
    const entries: ThreadEntry[] = this.store.activeThread.entries;
    for (let i = 0; i < entries.length; i++) {
      const t = entries[i].tool;
      if (t !== undefined &&
        (t.name === FILE_ACCESS_TOOL || t.name.endsWith(`_${FILE_ACCESS_TOOL}`) || t.name.endsWith(`:${FILE_ACCESS_TOOL}`))) {
        return true;
      }
    }
    return false;
  }

  /** Work given to a Bot, in the chat of the Bot that gave it. */
  private showsReceipts(): boolean {
    const entry = this.row.entries[0];
    if (entry.kind !== 'bot_receipt' && entry.kind !== 'bot_handoff') return false;
    if (!this.store.hostSupportsPersonalAgent(this.hostId)) return false;
    if (entry.kind === 'bot_receipt') return entry.botReceipt !== undefined;
    return entry.botHandoff !== undefined && (entry.botHandoff.fromBot === true ||
      this.store.botJobContext(this.hostId, this.sessionId).chatBotId.length > 0);
  }

  private resultJob(result: FromHandoff): BotJob {
    return botJobOfResult(
      result, this.store.activeThread.entries, this.store.botJobContext(this.hostId, this.sessionId));
  }

  private isHighlighted(): boolean {
    return this.highlightedEntryId.length > 0 && this.highlightedEntryId === this.row.entries[0].id;
  }

  private sessionModeLabel(): string {
    const mode: string = this.store.activeSummary?.permissionMode ?? '';
    if (mode.length === 0) return '';
    const zh = this.activeLanguage() === 'zh-CN';
    if (mode === 'plan') return zh ? '计划模式' : 'Plan';
    if (mode === 'auto-edit' || mode === 'acceptEdits') return zh ? '自动编辑' : 'Auto-edit';
    if (mode === 'full-access' || mode === 'bypassPermissions') return zh ? '完全访问' : 'Full access';
    return mode;
  }

  private activePalette(): ThemePalette {
    const _v = this.paletteVersion;
    void _v;
    return this.paletteBox !== undefined ? this.paletteBox.current : this.palette!;
  }

  private activeLanguage(): AppLanguage {
    return this.stringsBox !== undefined ? this.language : (this.strings?.language ?? this.language);
  }

  private activeStrings(): YuyuStrings {
    const _lang = this.language;
    void _lang;
    return this.stringsBox !== undefined ? this.stringsBox.current : this.strings!;
  }

  private entryPalette(): ThemePalette {
    const entry = this.row.entries[0];
    const suggestion = entry.kind === 'tool' && entry.workflowSuggestionId !== undefined
      ? this.workflowSuggestionFor(entry.workflowSuggestionId)
      : undefined;
    return threadEntryAwaitsApproval(entry, suggestion)
      ? resolveProtectedPalette(this.isDark)
      : this.activePalette();
  }

  build() {
    Column({ space: 5 }) {
      if (this.row.entries[0].kind === 'permission' && this.row.entries[0].permission !== undefined) {
        if (isPlanApproval(this.row.entries[0].permission)) {
          PlanApprovalCard({
            request: this.row.entries[0].permission,
            palette: this.entryPalette(),
            strings: this.activeStrings(),
            online: this.online,
            answersInDock: this.answersInDock,
            fieldAnchorPrefix: this.anchorId,
            textSizeIndex: this.textSizeIndex,
            onRespond: (requestId: string, optionId: string, note?: string): Promise<void> =>
              this.onResolvePermission(requestId, optionId, note),
            onOpenArtifactLink: this.onOpenArtifactLink,
            onFieldFocus: this.onFieldFocus,
            onFieldBlur: this.onFieldBlur,
          });
        } else {
          ApprovalCard({
            request: this.row.entries[0].permission,
            agentId: this.agentId,
            agentName: this.agentName,
            folder: this.folder,
            palette: this.entryPalette(),
            strings: this.activeStrings(),
            online: this.online,
            isDark: this.isDark,
            answersInDock: this.answersInDock,
            fieldAnchorPrefix: this.anchorId,
            textSizeIndex: this.textSizeIndex,
            onRespond: (requestId: string, optionId: string, note?: string): Promise<void> =>
              this.onResolvePermission(requestId, optionId, note),
            onOpenArtifactLink: this.onOpenArtifactLink,
            onFieldFocus: this.onFieldFocus,
            onFieldBlur: this.onFieldBlur,
          });
        }
      } else if (this.row.entries[0].kind === 'elicitation' && this.row.entries[0].permission !== undefined) {
        ElicitationCard({
          request: this.row.entries[0].permission,
          hostName: this.hostName,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          online: this.online,
          isDark: this.isDark,
          answersInDock: this.answersInDock,
          fieldAnchorPrefix: this.anchorId,
          textSizeIndex: this.textSizeIndex,
          onSubmitForm: async (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> => {
            this.checkOutcome(await this.store.submitElicitationForm(this.sessionId, requestId, values));
          },
          onRespondOption: (requestId: string, optionId: string): Promise<void> =>
            this.onResolvePermission(requestId, optionId),
          linkApproval: this.linkApproval,
          onFieldFocus: this.onFieldFocus,
          onFieldBlur: this.onFieldBlur,
        });
      } else if (this.row.entries[0].kind === 'question' && this.row.entries[0].question !== undefined) {
        QuestionCard({
          question: this.row.entries[0].question,
          agentId: this.agentId,
          agentName: this.agentName,
          palette: this.entryPalette(),
          strings: this.activeStrings(),
          online: this.online,
          isDark: this.isDark,
          fieldAnchorPrefix: this.anchorId,
          textSizeIndex: this.textSizeIndex,
          onSubmit: (requestId: string, answers: QuestionAnswer[]): Promise<void> => this.onSubmitQuestion(requestId, answers),
          onFieldFocus: this.onFieldFocus,
          onFieldBlur: this.onFieldBlur,
        });
      } else if (this.row.entries[0].kind === 'device_access' && this.row.entries[0].deviceAccess !== undefined) {
        DeviceAccessCard({
          entry: this.row.entries[0].deviceAccess,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          agentId: this.agentId,
          agentName: this.agentName,
          running: this.running,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: DeviceAccessChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerDeviceAccess(this.sessionId, entryId, decision));
          },
          onRevoke: (deviceId: string): Promise<void> =>
            this.store.revokeDeviceAccess(this.sessionId, deviceId),
        });
      } else if (this.row.entries[0].kind === 'surface_access' && this.row.entries[0].surfaceAccess !== undefined) {
        SurfaceAccessCard({
          entry: this.row.entries[0].surfaceAccess,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          agentName: this.agentName,
          running: this.running,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: SurfaceAccessChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerSurfaceAccess(this.sessionId, entryId, decision));
          },
          onRevokeTerminal: (terminalId: string): Promise<void> =>
            this.store.revokeTerminalAccess(this.sessionId, terminalId),
        });
      } else if (this.row.entries[0].kind === 'host_request' && this.row.entries[0].hostRequest !== undefined) {
        HostRequestCard({
          entry: this.row.entries[0].hostRequest,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          agentId: this.agentId,
          agentName: this.agentName,
          hostName: this.hostName,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswerSite: async (entryId: string, decision: SiteAccessChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerBrowserOrigin(this.sessionId, entryId, decision));
          },
          onAnswerApp: async (entryId: string, decision: ComputerAppChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerComputerApp(this.sessionId, entryId, decision));
          },
          onDeclineSetup: async (entryId: string): Promise<void> => {
            this.checkOutcome(await this.store.declineComputerSetup(this.sessionId, entryId));
          },
        });
      } else if (this.row.entries[0].kind === 'control_ask' && this.row.entries[0].controlAsk !== undefined) {
        ControlAskCard({
          entry: this.row.entries[0].controlAsk,
          hostName: this.hostName,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, outcome: ControlAskAnswer): Promise<void> => {
            this.checkOutcome(await this.store.answerControlAsk(this.sessionId, entryId, outcome));
          },
        });
      } else if (this.row.entries[0].kind === 'project_mcp' && this.row.entries[0].projectMcp !== undefined) {
        ProjectMcpCard({
          entry: this.row.entries[0].projectMcp,
          agentName: this.agentName,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: ProjectMcpChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerProjectMcp(this.sessionId, entryId, decision, decision !== 'skip' ? ['folderTrust'] : undefined));
          },
        });
      } else if (this.row.entries[0].kind === 'project_hooks' && this.row.entries[0].projectHooks !== undefined) {
        ProjectHooksCard({
          entry: this.row.entries[0].projectHooks,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: ProjectHooksChoice): Promise<void> => {
            this.checkOutcome(await this.store.answerProjectHooks(this.sessionId, entryId, decision));
          },
        });
      } else if (this.row.entries[0].kind === 'extension_change' && this.row.entries[0].extensionChange !== undefined) {
        ExtensionChangeCard({
          entry: this.row.entries[0].extensionChange,
          undoState: this.store.extensionUndoState(this.sessionId, this.row.entries[0].extensionChange.id),
          onUndo: (entryId: string): Promise<void> => this.store.undoExtensionChange(this.sessionId, entryId),
          online: this.online,
          answersInDock: this.answersInDock,
          dismissed: this.store.isExtensionChangeDismissed(this.sessionId, this.row.entries[0].extensionChange.id),
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: (entryId: string, decision: ExtensionChangeDecision): Promise<ExtensionChangeRpcOutcome> =>
            this.store.answerExtensionChange(this.sessionId, entryId, decision, decision === 'confirm' ? ['allowedTools'] : undefined),
        });
      } else if (this.row.entries[0].kind === 'mcp_change' && this.row.entries[0].mcpChange !== undefined) {
        McpChangeCard({
          entry: this.row.entries[0].mcpChange,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          hostName: this.hostName,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: McpChangeDecision): Promise<void> => {
            this.checkOutcome(await this.store.answerMcpChange(this.sessionId, entryId, decision));
          },
          onUndo: (entryId: string): Promise<void> =>
            this.store.undoMcpChange(this.sessionId, entryId),
          onOpenMcpServer: this.onOpenMcpServer !== undefined
            ? (serverId: string): void => {
                if (this.onOpenMcpServer !== undefined) this.onOpenMcpServer(this.hostId, serverId);
              }
            : undefined,
        });
      } else if (this.row.entries[0].kind === 'settings_change' && this.row.entries[0].settingsChange !== undefined) {
        SettingsChangeCard({
          entry: this.row.entries[0].settingsChange,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          hostName: this.hostName,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, decision: SettingsChangeDecision): Promise<void> => {
            this.checkOutcome(await this.store.answerSettingsChange(this.sessionId, entryId, decision));
          },
          onUndo: (entryId: string): Promise<void> =>
            this.store.undoSettingsChange(this.sessionId, entryId),
        });
      } else if (this.row.entries[0].kind === 'memory' && this.row.entries[0].memoryWrite !== undefined) {
        MemoryProposalCard({
          entry: this.row.entries[0].memoryWrite,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: async (entryId: string, remember: boolean): Promise<void> => {
            this.checkOutcome(await this.store.answerMemory(this.sessionId, entryId, remember));
          },
        });
      } else if (this.row.entries[0].kind === 'problem_report' && this.row.entries[0].problemReport !== undefined) {
        ProblemReportCard({
          entry: this.row.entries[0].problemReport,
          hostName: this.hostName,
          online: this.online,
          cloudEnabled: this.store.isHostCloudEnabled(this.hostId),
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onSendReport: (entryId: string, description: string, errorText?: string): Promise<string> =>
            this.store.submitProblemReport(this.sessionId, entryId, description, errorText),
          onSkipReport: async (entryId: string, outcome: ProblemReportOutcome): Promise<void> => {
            this.checkOutcome(await this.store.answerReportOutcome(this.sessionId, entryId, outcome));
          },
        });
      } else if (this.row.entries[0].kind === 'market_publish' && this.row.entries[0].marketPublish !== undefined) {
        PublishCard({
          entry: this.row.entries[0].marketPublish,
          online: this.online,
          answersInDock: this.answersInDock,
          fieldAnchorPrefix: this.anchorId,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onAnswer: (
            entryId: string,
            decision: MarketPublishDecision,
            visibility?: MarketPublishVisibility,
            notes?: string,
            handle?: string,
          ): Promise<void> =>
            this.store.answerPublish(this.sessionId, entryId, decision, visibility, notes, handle),
          onFieldFocus: this.onFieldFocus,
          onFieldBlur: this.onFieldBlur,
        });
      } else if (this.row.entries[0].kind === 'genui' && this.row.entries[0].genUi !== undefined) {
        GenUiCard({
          store: this.store,
          hostId: this.hostId.length > 0 ? this.hostId : this.sessionId.split('/')[0],
          sessionId: this.sessionId,
          entry: this.row.entries[0].genUi,
          readLiveEntry: (sessionId: string, entryId: string): GenUiEntry | undefined =>
            this.store.threads[sessionId]?.entries.find((e: ThreadEntry): boolean =>
              e.kind === 'genui' && e.genUi?.id === entryId)?.genUi,
          onOpenArtifactLink: this.onOpenArtifactLink !== undefined && this.hostId.length > 0
            ? (url: string): void => this.onOpenArtifactLink?.(url, this.hostId) : undefined,
          online: this.online,
          fieldAnchorPrefix: this.anchorId,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onSaveState: (entryId: string, state: GenUiStateMap): Promise<boolean> =>
            this.store.genUiSaveState(this.sessionId, entryId, state),
          onSubmitAction: async (entryId: string, action: string, state: GenUiStateMap, label?: string, summary?: string): Promise<void> => {
            this.checkOutcome(await this.store.genUiSubmit(this.sessionId, entryId, action, state, label, summary));
          },
          onDismiss: async (entryId: string): Promise<void> => {
            this.checkOutcome(await this.store.genUiDismiss(this.sessionId, entryId));
          },
          onPromote: (entryId: string): Promise<string | undefined> =>
            this.store.genUiPromote(this.sessionId, entryId),
          onFieldFocus: this.onFieldFocus,
          onFieldBlur: this.onFieldBlur,
        });
      } else if (this.row.entries[0].kind === 'tool' && this.row.entries[0].workflowSuggestionId !== undefined &&
        this.workflowSuggestionFor(this.row.entries[0].workflowSuggestionId) !== undefined) {
        if (this.startedFrom(this.row.entries[0].workflowSuggestionId).length > 0) {
          WorkflowReturnCard({
            store: this.store,
            hostId: this.hostId,
            taskId: this.startedFrom(this.row.entries[0].workflowSuggestionId),
            sessionId: this.sessionId,
            cardId: this.row.entries[0].workflowSuggestionId,
            stamp: this.taskStamp(this.startedFrom(this.row.entries[0].workflowSuggestionId)),
            palette: this.entryPalette(),
            lang: this.activeLanguage(),
            onOpenTask: this.onOpenTask,
            onOpenDocument: this.onOpenTaskDocument,
            onOpenLink: (url: string): void => { this.onOpenArtifactLink?.(url, this.hostId); },
            onAskStop: (taskId: string): void => this.onAskStop(taskId),
            onContinue: (): void => this.onContinueWorkflow(),
          });
        } else {
          WorkflowSuggestionCard({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.sessionId,
            card: this.workflowSuggestionFor(this.row.entries[0].workflowSuggestionId)!,
            agentName: this.agentName,
            online: this.online,
            palette: this.entryPalette(),
            lang: this.activeLanguage(),
            isDark: this.isDark,
            onOpenMcpServer: this.onOpenMcpServer,
          });
        }
      } else if (this.row.entries[0].kind === 'bot_dispatch' && this.row.entries[0].botDispatch !== undefined) {
        BotDispatchCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].botDispatch,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
      } else if (this.row.entries[0].fromHandoff !== undefined) {
        PersonalAgentResultCard({
          store: this.store,
          hostId: this.hostId,
          result: this.row.entries[0].fromHandoff,
          job: this.resultJob(this.row.entries[0].fromHandoff),
          parentSessionId: this.sessionId,
          highlighted: this.isHighlighted(),
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifact: (art: ArtifactSummary): void => {
            if (this.onOpenArtifact !== undefined) this.onOpenArtifact(art, this.sessionId);
          },
          onOpenArtifactLink: this.onOpenArtifactLink,
          onAskToRevise: this.onAskToRevise,
          onOpenSheet: this.onOpenJobSheet,
        });
      } else if (this.showsReceipts()) {
        PersonalAgentReceipts({
          store: this.store,
          hostId: this.hostId,
          sessionId: this.sessionId,
          entry: this.row.entries[0],
          highlighted: this.isHighlighted(),
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenBotChat: (hId: string, bId: string, chatId: string): void => {
            if (this.onOpenBotChat !== undefined) this.onOpenBotChat(hId, bId, chatId);
          },
          onOpenArtifact: (art: ArtifactSummary): void => {
            if (this.onOpenArtifact !== undefined) this.onOpenArtifact(art);
          },
          onShowResult: (entryId: string): void => {
            if (this.onShowEntry !== undefined) this.onShowEntry(entryId);
          },
          onOpenSheet: this.onOpenJobSheet,
        });
      } else if (this.row.entries[0].kind === 'bot_handoff' && this.row.entries[0].botHandoff !== undefined) {
        BotHandoffRow({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].botHandoff,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
        });
      } else if (this.row.entries[0].kind === 'bot_change' && this.row.entries[0].botChange !== undefined) {
        BotChangeCard({
          store: this.store,
          fullSessionId: this.sessionId,
          hostId: this.hostId,
          entry: this.row.entries[0].botChange,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onEditFirstBot: (hId: string, prefill: NewBotPrefill): void => this.onOpenNewBot(hId, prefill),
        });
      } else if (this.row.entries[0].kind === 'bot_receipt' && this.row.entries[0].botReceipt !== undefined) {
        BotReceiptCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].botReceipt,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenBotTasks: (hId: string, bId: string): void => this.onOpenBotTasks(hId, bId),
        });
      } else if (this.row.entries[0].kind === 'bot_delivery' && this.row.entries[0].botDelivery !== undefined) {
        BotDeliveryCard({
          store: this.store,
          hostId: this.hostId,
          parentSessionId: this.sessionId,
          entry: this.row.entries[0].botDelivery,
          online: this.online,
          highlighted: this.isHighlighted(),
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifact: this.onOpenArtifact,
          onOpenSheet: this.onOpenJobSheet,
        });
      } else if (this.row.entries[0].kind === 'bot_notice' && this.row.entries[0].botNotice !== undefined) {
        BotNoticeCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].botNotice,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
        });
      } else if (this.row.entries[0].kind === 'bot_target_access' && this.row.entries[0].botTargetAccess !== undefined) {
        BotTargetAccessCard({
          store: this.store,
          fullSessionId: this.sessionId,
          entry: this.row.entries[0].botTargetAccess,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'bot_ssh_access' && this.row.entries[0].botSshAccess !== undefined) {
        BotSshAccessCard({
          store: this.store,
          fullSessionId: this.sessionId,
          entry: this.row.entries[0].botSshAccess,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'ssh_access' && this.row.entries[0].sshAccess !== undefined) {
        SshAccessCard({
          store: this.store,
          fullSessionId: this.sessionId,
          hostId: this.hostId,
          hostName: this.hostName,
          agentName: this.agentName,
          entry: this.row.entries[0].sshAccess,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'ssh_exec' && this.row.entries[0].sshExec !== undefined) {
        SshExecCard({
          store: this.store,
          fullSessionId: this.sessionId,
          hostName: this.hostName,
          agentName: this.agentName,
          entry: this.row.entries[0].sshExec,
          clockOffset: this.store.onPhoneClock(this.hostId, 0),
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'ssh_alert' && this.row.entries[0].sshAlert !== undefined) {
        SshAlertCard({
          entry: this.row.entries[0].sshAlert,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      } else if (this.row.entries[0].kind === 'bot_channel_reply' && this.row.entries[0].botChannelReply !== undefined) {
        BotChannelReplyCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].botChannelReply,
          online: this.online,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
        });
      } else if (this.row.entries[0].kind === 'bot_work_request' && this.row.entries[0].botWorkRequest !== undefined) {
        BotWorkRequestCard({
          store: this.store,
          linkVisible: this.linkVisible,
          onOpenArtifactLink: this.onOpenArtifactLink,
          hostId: this.hostId,
          sessionId: this.sessionId,
          entry: this.row.entries[0].botWorkRequest,
          inThread: true,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
        });
      } else if (this.row.entries[0].kind === 'routine_change' && this.row.entries[0].routineChange !== undefined) {
        RoutineChangeCard({
          store: this.store,
          sessionId: this.sessionId,
          hostId: this.hostId,
          entry: this.row.entries[0].routineChange,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          answersInDock: this.answersInDock,
          onOpenRoutine: this.onOpenRoutine,
        });
      } else if (this.row.entries[0].kind === 'task_delivery' && this.row.entries[0].taskDelivery !== undefined) {
        if (!this.shownAtSuggestion(this.row.entries[0].taskDelivery.taskId)) {
          WorkflowReturnCard({
            store: this.store,
            hostId: this.hostId,
            taskId: this.row.entries[0].taskDelivery.taskId,
            sessionId: this.sessionId,
            stamp: this.taskStamp(this.row.entries[0].taskDelivery.taskId),
            palette: this.entryPalette(),
            lang: this.activeLanguage(),
            onOpenTask: this.onOpenTask,
            onOpenDocument: this.onOpenTaskDocument,
            onOpenLink: (url: string): void => { this.onOpenArtifactLink?.(url, this.hostId); },
            onAskStop: (taskId: string): void => this.onAskStop(taskId),
            onContinue: (): void => this.onContinueWorkflow(),
          });
        }
      } else if (this.row.entries[0].kind === 'artifact' && this.row.entries[0].artifactEntry !== undefined) {
        ThreadArtifactCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0].artifactEntry,
          palette: this.entryPalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenArtifact: (art: ArtifactSummary): void => {
            if (this.onOpenArtifact !== undefined) this.onOpenArtifact(art);
          },
        });
      } else if (this.row.entries[0].kind === 'ref' && this.row.entries[0].carriedRefs !== undefined &&
        this.row.entries[0].carriedRefs.length > 0) {
        ThreadCarriedRefsView({
          store: this.store,
          hostId: this.hostId,
          sessionId: this.sessionId,
          projectPath: this.folder,
          refs: this.row.entries[0].carriedRefs,
          palette: this.entryPalette(),
          language: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          onOpenMedia: (item: MediaItem): void => {
            if (this.onOpenMedia !== undefined) this.onOpenMedia(item);
          },
        });
      } else if (this.row.entries[0].kind === 'subagent') {
        ThreadSubagentCard({
          store: this.store,
          hostId: this.hostId,
          entry: this.row.entries[0],
          palette: this.entryPalette(),
          strings: this.activeStrings(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
        });
      } else if (this.row.entries[0].kind === 'remote_delegation' && this.row.entries[0].remoteDelegation !== undefined) {
        RemoteDelegationEntryCard({
          store: this.store,
          entry: this.row.entries[0].remoteDelegation,
          settledReport: this.row.entries[0].remoteDelegation.phase === 'started'
            ? this.settledReportForDelegation(this.row.entries[0].remoteDelegation.delegationId)
            : undefined,
          hostId: this.hostId,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
        });
      } else if (this.row.entries[0].kind === 'file_access' && this.row.entries[0].fileAccess !== undefined) {
        FileAccessCard({
          entry: this.row.entries[0].fileAccess,
          agentId: this.agentId,
          agentName: this.agentName,
          hostName: this.hostName,
          sessionModeName: this.sessionModeLabel(),
          hasMatchingToolRow: this.hasMatchingFileAccessToolRow(),
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onDecline: async (entryId: string): Promise<void> => {
            this.checkOutcome(await this.store.declineFileAccess(this.sessionId, entryId));
          },
          onDismissFallback: (entryId: string): Promise<void> =>
            this.store.dismissFileAccessFallback(this.sessionId, entryId),
        });
      } else if ((this.row.entries[0].kind === 'decision' || this.row.entries[0].kind === 'unsupported') &&
        decisionEntryOf(this.row.entries[0]) !== undefined) {
        DecisionThreadCard({
          store: this.store,
          hostId: this.hostId,
          fullSessionId: this.sessionId,
          agentId: this.agentId,
          agentName: this.agentName,
          entry: decisionEntryOf(this.row.entries[0])!,
          online: this.online,
          answersInDock: this.answersInDock,
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenCompare: (dec: DecisionEntry, selectedId: string): void => {
            if (this.onOpenDecisionCompare !== undefined) {
              this.onOpenDecisionCompare(dec, selectedId);
            }
          },
        });
      } else if (this.row.entries[0].kind === 'swarm_receipt' ||
        (this.row.entries[0].kind === 'unsupported' && swarmReceiptOf(this.row.entries[0]) !== undefined)) {
        // Legacy Swarm receipt entries are retired in favor of the top-bar Swarm chip and lanes view.
      } else if (this.row.entries[0].kind === 'unsupported' && swarmReceiptOf(this.row.entries[0]) === undefined) {
        UnknownEntryCard({
          hostName: this.hostName,
          rawKind: unknownEntryKindOf(this.row.entries[0]) ?? '',
          palette: this.entryPalette(),
          lang: this.activeLanguage(),
          textSizeIndex: this.textSizeIndex,
        });
      }
    }.id(this.anchorId).width('100%').alignItems(HorizontalAlign.Start)
      .enabled(!this.waitsAfterMove())
      .opacity(this.waitsAfterMove() ? ANSWER_WAIT_OPACITY : 1);
  }
}
