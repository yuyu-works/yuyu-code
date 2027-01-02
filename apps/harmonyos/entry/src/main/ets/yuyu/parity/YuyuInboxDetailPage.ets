// Inbox decision and sender detail (`YuyuInboxDetailPage.ets`):
// Works both as a pushed full-screen phone page and as the embedded right stage in foldable/tablet
// split layout (`embedded: true`).
// - Top bar: queue progress counter (`1 / N`) + up/down stepping across review items
// - Single-layer reading surface (no nested box shells) covering every item type:
//   safe/risky/destructive permissions, plan approval, decisions, questions, MCP forms, access
//   cards, Bot worktree pending deliveries (Merge / Push & PR / Continue / Discard), and
//   non-blocking `agentInbox` messages (`hand_off`, `default_chosen`, `report`, `failed`)
// - Context chips (`Changes diff` / `Artifacts` / `Recent thread`) opening a native half-screen
//   `bindSheet` (`OverviewContextSheet`)
// - Sticky bottom unified action dock + Undo toast

import type { LinkApproval } from '../../components/ElicitationCards';
import {
  AnswerNotShown,
  AnswerPause,
  DrawnItem,
  ReviewDesk,
  askedRequestOf,
  agentInboxPreferredImageBlob,
  agentInboxRecommendedOption,
  ASKED_ACCESS_FOLD_LIMIT,
  askedAccess,
  asksForAccess,
  batchAllowOnceOption,
  batchDenyOption,
  botDeliveryAvailableActions,
  botDeliveryStoppedKind,
  containsArtifactLink,
  defaultAgentInboxAnswerLabel,
  extractLastAgentMessage,
  formatWaitingDuration,
  formatDurationShort,
  homeMessageSecondary,
  homeMessageViewModeOf,
  isDestructivePermission,
  isSessionApproval,
  KETTU_ALLOW_READ_ONLY_OPTION_ID,
  permissionAnswerKey,
  parseArtifactLink,
  parseMarkdown,
  botWorkEditMissing,
  boxAllowStep,
  foldedAllowStep,
  listHasHidden,
  permissionDiffHasHidden,
  permissionDiffs,
  permissionOpenKey,
  permissionRiskOf,
  permissionTarget,
  planBuildOptions,
  planFeedbackOption,
  preferredPlanOptionId,
  resolveInboxAttachments,
  resolveInboxHandOff,
  isInboxSessionArchived,
  resolveHomeMessagePrimary,
  resolveHomeMessageSentFeedback,
  sendAnswer,
  actionableTaskNeeds,
  taskNeedKey,
  textShownWhole,
  threadRefTargetOf,
} from '@yuyu/kit';
import type {
  AgentInboxAnswer,
  AgentInboxArtifact,
  AllowStep,
  ResolvedInboxAttachment,
  InboxSenderThread,
  AgentInboxItem,
  AgentInboxOption,
  AgentInboxTone,
  AnswerCheck,
  AskedRequest,
  BotDeliveryAction,
  BotDeliveryCheck,
  BotRequest,
  DecisionEntry,
  DiffFile,
  ElicitationFormValue,
  GenUiEntry,
  GenUiStateMap,
  HomeMessagePrimaryResolution,
  OpenRequest,
  TaskViewSummary,
  PermissionOption,
  PermissionRequest,
  QuestionAnswer,
  MarkdownBlock,
  MarkdownSpan,
  ReviewView,
  ThreadRefTarget,
} from '@yuyu/kit';
import type { AnswerOutcome, AppStore } from '../../state/AppStore';
import { evaluateAnswerOutcome } from '../../state/RequestAnswerFeedback';
import { botActionFailedLead, formatBotActionFailure } from '../../state/BotActionFeedback';
import type { BotActionError } from '../../state/BotActionFeedback';
import { HOST_FOREGROUND_KEY } from '../../entryability/EntryAbility';
import { NoticeSubjects } from '../../state/NotificationAnswers';
import { ownAnswers } from '../../state/HostSessions';
import { resolveThreadRefBotChat, ThreadRefDirectory } from '../../state/ThreadRefDirectory';
import {
  permissionAnswerNote,
  shouldClearPendingOverviewNote,
  shouldLeaveOverviewDetail,
} from '../../state/OverviewDecisionNote';
import type {
  OverviewDecisionNoteResult,
  OverviewPendingNoteKind,
  PendingOverviewNote,
  PermissionResolveResult,
} from '../../state/OverviewDecisionNote';
import { needWords } from './YuyuNeedText';
import { overviewNoteStrings } from '../YuyuOverviewNoteStrings';
import { missingTargetComputerKind, targetComputerNotPairedText } from '../YuyuWorkflowText';
import type { NeedItem } from '../../state/RequestStore';
import { discardQuestion } from '../../state/WorktreeQuestions';
import { resolveProtectedPalette } from '../../theme/Palette';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { stringsFor } from '../../theme/Strings';
import { damagedPairingsStrings } from '../../theme/DamagedPairingsStrings';
import { fmtOverviewCount, overviewStrings } from '../../theme/OverviewStrings';
import type { OverviewStrings } from '../../theme/OverviewStrings';
import { requestStrings } from '../../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../../theme/Typography';
import { ANSWER_WAIT_OPACITY, showSwitchedTitle } from '../../components/AnswerSwitch';
import { AgentBubble } from '../../components/AgentMark';
import { AskedAccessRows, showsAskedAccess } from '../../components/AskedAccessRows';
import { BotAvatarView } from '../../components/BotAvatarView';
import { BotChannelReplyCard, BotWorkRequestCard } from '../../components/BotThreadCardsV2';
import { DecisionCompareSheet } from '../../components/DecisionCards';
import { DiffBlock } from '../../components/DiffBlock';
import { DockActionRow } from '../../components/DockActionRow';
import type { DockAction } from '../../components/DockActionRow';
import { ElicitationCard } from '../../components/ElicitationCards';
import { YuyuIcon } from '../../components/YuyuIcon';
import { MarkdownText } from '../../components/MarkdownText';
import { PermissionTargetBox } from '../../components/PermissionTargetBox';
import { OverviewContextSheet } from '../../components/OverviewContextSheet';
import type { OverviewContextTab } from '../../components/OverviewContextSheet';
import {
  basenameOfFolder,
  buildUnifiedReviewItems,
  inboxReviewItem,
  inboxMessageReviewKey,
  overviewAlreadyAnswered,
  reviewItemAnswerId,
  reviewItemArtifacts,
  reviewItemFullSessionId,
  reviewItemIsMonoTitle,
  reviewItemProjectPath,
  reviewItemRevision,
  reviewItemSubtitle,
  reviewItemTagLabel,
  reviewItemTakes,
  reviewItemTitle,
  reviewItemTone,
} from '../../components/OverviewReviewTypes';
import type { UnifiedReviewItem } from '../../components/OverviewReviewTypes';
import type { QuestionDraft } from '../../components/QuestionCard';
import { QuestionCard } from '../../components/QuestionCard';
import { permissionOptionLabel, ReadOnlyStepScope } from '../../components/RequestCardParts';
import { RequestDock } from '../../components/RequestDock';
import { ReviewItemTitle } from '../../components/ReviewItemTitle';
import { GenUiCard } from '../../components/WorkflowGenUiCards';
import { askWorktreeRemoval } from '../../components/WorktreeRemovalSheet';
import { PopEntry, PopMenu, popMenuOptions } from '../../components/PopMenu';
import { BackArrow } from '../../components/BackStep';
import { confirmBotDiscard } from '../YuyuBotDiscard';
import { pendingErrorMessage } from '../YuyuPendingText';
import { rpcFailureWords } from '../YuyuServerCopy';
import { formatFileCount, yuyuUiCopy } from '../YuyuUiCopy';

function dockBlurOptions(dark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

interface PendingDecisionNote extends PendingOverviewNote {
  canSend: () => boolean;
  current: () => boolean;
  onDelivered: () => void;
}

// A second visit to the same card shares the outstanding write until the computer replies.
const inboxAnswers = new WeakMap<AppStore, Set<string>>();

@Component
export struct YuyuInboxDetailPage {
  private closed: boolean = false;
  @ObjectLink @Watch('onQueueChanged') store: AppStore;
  /** Before `rowId`, which is looked up in it, since ArkUI hands changed props over in this order. */
  @Prop @Watch('onQueueChanged') hostScope: string | null = null;
  @Prop @Watch('onForegroundChanged') pageVisible: boolean = true;
  visitCurrent: (readOnly?: boolean) => boolean = () => true;
  @BuilderParam taskCard?: (row: NeedItem, view: TaskViewSummary) => void;
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  /** Key of the review item to open (`need.id`, `bot-delivery:...`, or `msg:...`); see `view` for the one shown. */
  @Prop @Watch('onTargetChanged') rowId: string = '';
  @Prop @Watch('syncThreadRefs') hostId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop embedded: boolean = false;
  @Prop palette: ThemePalette;
  @Prop @Watch('syncThreadRefs') lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  onBack: () => void = () => {};
  onSelectKey?: (key: string) => void;
  onThreadAction: (thread: InboxSenderThread, action: string) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenBot?: (hostId: string, botId: string) => void;
  onOpenBotChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenBotTasks: (hostId: string, botId: string, requestId?: string) => void = () => {};
  onOpenDocument?: (hostId: string, artifactId: string, title: string, version?: number) => void;
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onOpenLink?: (url: string) => void;
  onRepairPairing?: () => void;

  /** The one source of what the page shows and what its buttons act on; see `ReviewDesk`. */
  @State view: ReviewView<UnifiedReviewItem> = { index: -1, count: 0, gone: false };
  @State selectedOptionId: string = '';
  @State noteText: string = '';
  @State questionDraftKey: string | undefined = '';
  private draftVisit: number = 0;
  @State openedKey: string = '';
  @State accessOpenedKey: string = '';
  @State diffOpenedKey: string = '';
  @State submitting: boolean = false;
  private answerId: string = '';
  @State private stageHeight: number = 0;
  @State private scrollWhileFocused: boolean | null = null;
  @State dockHeight: number = 0;
  @State dockRowWidth: number = 0;
  @State pendingNote: PendingDecisionNote | null = null;
  @State retryingNote: boolean = false;
  @State contextSheetOpen: boolean = false;
  @State contextSheetItem: UnifiedReviewItem | undefined = undefined;
  @State contextSheetTab: OverviewContextTab = 'diff';
  @State compareDecision: DecisionEntry | null = null;
  @State compareInitialOptionId: string = '';
  @State compareHostId: string = '';
  @State compareSessionId: string = '';
  private compareCheck: AnswerCheck | undefined = undefined;
  private compareRead?: () => Promise<boolean> | undefined;

  private desk: ReviewDesk<UnifiedReviewItem> = new ReviewDesk<UnifiedReviewItem>(
    (item: UnifiedReviewItem): string => item.key,
    reviewItemAnswerId,
    reviewItemTakes,
  );
  /** The item on the screen, as its title tells; see `ReviewItemTitle`. */
  private drawn: DrawnItem = new DrawnItem();
  /** Counts how often the item was drawn anew because the screen did not match its buttons. */
  @State redraws: number = 0;
  private refreshTimer: number = -1;
  private threadRefs: ThreadRefDirectory = new ThreadRefDirectory();
  /** What the page shows began to ask something else by itself a moment ago; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @State titleOpacity: number = 1;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
    const item = this.view.item;
    if (waits && !this.pause.isOpening && !this.pause.isRevealing && item !== undefined) {
      showSwitchedTitle(this.getUIContext(), reviewItemTitle(item, this.lang), this.store.reduceMotion,
        (opacity: number): void => { this.titleOpacity = opacity; });
    }
  });

  aboutToAppear(): void {
    this.closed = false;
    this.threadRefs.onOpen = (target: ThreadRefTarget): void => this.openThreadRef(target);
    this.desk.open(this.rowId, this.queueItems());
    this.view = this.desk.view;
    this.syncThreadRefs();
    this.onForegroundChanged();
    this.pause.show(this.askedNow());
    this.syncDraftForActiveItem();
  }

  aboutToDisappear(): void {
    this.closed = true;
    clearTimeout(this.refreshTimer);
    this.pause.dispose();
    this.threadRefs.dispose();
  }

  private syncThreadRefs(): void {
    if (this.closed) return;
    const hostId = this.view.item?.hostId ?? (this.hostId || (this.hostScope ?? ''));
    if (hostId.length === 0) return;
    this.threadRefs.syncLists(this.store, hostId, this.lang);
  }

  private openThreadRef(target: ThreadRefTarget): void {
    if (this.closed || !this.pageVisible || !this.visitCurrent(true)) return;
    const record = this.threadRefs.find(target);
    if (record === null) return;
    const session = record.session;
    if (session !== undefined) {
      const targetChat = resolveThreadRefBotChat(this.store, session);
      if (targetChat !== undefined) {
        this.onOpenBotChat(targetChat.hostId, targetChat.botId, targetChat.chatId);
        return;
      }
      this.onOpenSession(session.id);
    } else if (record.request !== undefined) {
      this.onOpenBotTasks(record.request.hostId, record.request.botId, record.request.id);
    }
  }

  private hasRichLink(text: string): boolean {
    if (containsArtifactLink(text)) return true;
    if (!text.includes('://') && !text.includes('`')) return false;
    return parseMarkdown(text).some((block: MarkdownBlock): boolean =>
      block.spans.some((span: MarkdownSpan): boolean => threadRefTargetOf(span) !== null) ||
      (block.rows !== undefined && block.rows.some((row: MarkdownSpan[][]): boolean =>
        row.some((cell: MarkdownSpan[]): boolean =>
          cell.some((span: MarkdownSpan): boolean => threadRefTargetOf(span) !== null)))));
  }

  onForegroundChanged(): void {
    if (this.pageVisible) this.pause.setActive(this.hostForeground);
    else this.pause.setActive(false);
  }

  private askedNow(): AskedRequest | undefined {
    const item = this.view.item;
    if (item === undefined) return undefined;
    const need = item.needItem;
    if (need?.request !== undefined) {
      const kind = need.request.kind;
      const asked = askedRequestOf(need.sessionId ?? need.id, need.request, kind === 'decision' || kind.startsWith('bot_'));
      asked.key += reviewItemAnswerId(item);
      return asked;
    }
    if (need?.task !== undefined) {
      const view = this.store.taskViewFor(need.hostId, need.task.id);
      const stepNeed = view !== undefined ? actionableTaskNeeds(view)[0] : undefined;
      if (stepNeed !== undefined) {
        return { key: `${need.id}\n${taskNeedKey(stepNeed)}`, answers: [], loading: false, waitsAfterAnswer: true };
      }
    }
    const id = reviewItemAnswerId(item);
    const name = item.botRequest?.id ?? item.inboxItem?.id ?? '';
    return { key: id.length > 0 ? id : item.key, answers: [name], loading: id.length === 0,
      waitsAfterAnswer: item.kind === 'bot_delivery' || item.kind === 'message' };
  }

  onTargetChanged(): void {
    if (this.rowId === this.desk.key) return;
    this.linkVisit++;
    this.desk.open(this.rowId, this.queueItems());
    this.openedKey = '';
    this.accessOpenedKey = '';
    this.diffOpenedKey = '';
    this.pause.leave();
    this.showDesk(false);
    this.contextSheetOpen = false;
    this.compareDecision = null;
    this.syncDraftForActiveItem();
  }

  /** Several changes made at once are read once. */
  onQueueChanged(): void {
    this.syncThreadRefs();
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout((): void => this.refreshQueue(), 0);
  }

  private refreshQueue(): void {
    if (this.closed) return;
    // A local optimistic answer is not a new request the user has reviewed.
    if (this.submitting && this.view.item?.kind === 'message') return;
    this.desk.refresh(this.queueItems(), this.submitting);
    this.showDesk(false);
  }

  /** Draws what the desk shows now; `moved` when it is another item than before. */
  private showDesk(moved: boolean): void {
    const next = this.desk.view;
    const before = this.view;
    const same = (before.item === undefined ? '' : reviewItemRevision(before.item, this.lang)) ===
      (next.item === undefined ? '' : reviewItemRevision(next.item, this.lang));
    if (!same || before.index !== next.index || before.count !== next.count || before.gone !== next.gone) {
      this.view = next;
    }
    this.syncThreadRefs();
    this.pause.show(this.askedNow());
    const previousId = before.item === undefined ? '' : reviewItemAnswerId(before.item);
    const nextId = next.item === undefined ? '' : reviewItemAnswerId(next.item);
    if (moved || before.item?.key !== next.item?.key || previousId !== nextId) {
      this.contextSheetOpen = false;
      this.compareDecision = null;
      this.openedKey = '';
      this.accessOpenedKey = '';
      this.diffOpenedKey = '';
      this.syncDraftForActiveItem();
    }
    if (!this.pendingNote && this.desk.key !== this.rowId && this.onSelectKey !== undefined) {
      this.onSelectKey(this.desk.key);
    }
  }

  private textStep(): number {
    return this.store.textSizeIndex;
  }

  private handleItemUrl(url: string, hostId: string): void {
    if (parseArtifactLink(url) !== null && this.onOpenArtifactLink !== undefined) {
      this.onOpenArtifactLink(url, hostId);
      return;
    }
    if (this.onOpenLink !== undefined) {
      this.onOpenLink(url);
    }
  }

  private senderThread(): InboxSenderThread | undefined {
    if (!this.rowId.startsWith('msg:')) return undefined;
    return this.store.inboxThreads().find(row => row.hostId === this.hostId &&
      row.allItems.some(msg => inboxMessageReviewKey(row.hostId, msg.id) === this.rowId));
  }

  private queueItems(): UnifiedReviewItem[] {
    if (!this.rowId.startsWith('msg:')) return buildUnifiedReviewItems(this.store, this.hostScope);
    const thread = this.senderThread();
    if (!thread) return [];
    return thread.allItems.map(msg => inboxReviewItem(this.store, thread.hostId, msg));
  }

  /**
   * Checked at the tap: the item the button belongs to is the one on the screen, and it still asks
   * the same. Otherwise nothing is sent and the page shows how things are now.
   */
  private mayAnswer(item: UnifiedReviewItem): boolean {
    if (this.closed || !this.hostForeground || !this.pageVisible || !this.visitCurrent() || this.answersWait) return false;
    if (item.needItem?.sessionId && !item.needItem.hostOnline) {
      this.store.showToast(requestStrings(this.lang).batchOfflineError, '', undefined, 'alert');
      return false;
    }
    if (this.desk.mayAnswer(item, this.drawn.id, this.queueItems())) return true;
    this.reloadItem();
    return false;
  }

  private readyForAnswer(item: UnifiedReviewItem): boolean {
    const need = item.needItem;
    if (!need?.sessionId) return true;
    const pending = this.store.pendingAsksBySession[need.sessionId];
    return need.hostOnline && !pending?.failure && pending?.readKey !== '' &&
      !this.store.readingPendingAsks(need.sessionId);
  }

  // Embedded cards reserve their own buttons. The ordinary, up-to-date path stays synchronous.
  private pendingRead(item: UnifiedReviewItem): Promise<boolean> | undefined {
    return this.readyForAnswer(item) ? undefined : this.waitForAnswerRead(item);
  }

  /** Keep the tapped action reserved while a retained card catches up with its computer. */
  private async waitForAnswerRead(item: UnifiedReviewItem): Promise<boolean> {
    const sessionId = item.needItem?.sessionId;
    if (!sessionId) return true;
    const visit = this.linkVisit;
    const shown = this.desk.idOf(item);
    const connected = this.store.overviewBatchGuard(item.hostId);
    if (!this.store.readingPendingAsks(sessionId)) this.store.refreshPendingAsks([sessionId], true);
    const error = await this.store.waitForPendingAsks(sessionId);
    if (this.closed || !this.hostForeground || !this.pageVisible || !this.visitCurrent() ||
      visit !== this.linkVisit || !this.store.isCurrentOverviewResolution(item)) return false;
    if (error || !connected() || !this.readyForAnswer(item)) {
      this.store.showToast(error || needWords(this.lang).failed, '', undefined, 'alert', 4.5);
      return false;
    }
    if (shown !== this.desk.idOf(item)) {
      this.reloadItem();
      return false;
    }
    return this.mayAnswer(item);
  }

  /** Goes along with an answer of `item` to where it is sent, and stops it there. */
  private checkFor(item: UnifiedReviewItem): AnswerCheck {
    const shown = this.desk.idOf(item);
    const visit = this.linkVisit;
    return (sentTo: string): void => {
      if (!this.closed && this.hostForeground && this.pageVisible && this.visitCurrent() && !this.answersWait &&
        visit === this.linkVisit && shown === this.desk.idOf(item) &&
        (item.kind === 'message' || this.desk.mayAnswer(item, this.drawn.id, this.queueItems())) &&
        this.desk.maySend(item, this.drawn.id, sentTo) && this.store.isCurrentOverviewResolution(item) &&
        (!item.needItem || !overviewAlreadyAnswered(this.store, item.needItem))) {
        if (this.readyForAnswer(item)) return;
        this.store.showToast(needWords(this.lang).failed, '', undefined, 'alert');
        throw new AnswerNotShown(sentTo);
      }
      this.reloadItem();
      throw new AnswerNotShown(overviewStrings(this.lang).detailItemChanged);
    };
  }

  /** Nothing was sent. Says so, and draws the item anew, text and buttons. */
  private reloadItem(): void {
    this.store.showToast(overviewStrings(this.lang).detailItemChanged, '', undefined, 'alert');
    this.redraws += 1;
    this.refreshQueue();
  }

  /** Without a receipt, let the refreshed queue decide when to leave this request. */
  private acceptCardAnswer(outcome: AnswerOutcome | undefined): boolean {
    if (outcome === undefined) return false;
    if (outcome.gone === true) return false;
    const decision = evaluateAnswerOutcome(outcome, this.lang);
    if (!decision.leaveRequest) {
      this.store.showToast(decision.message, '', undefined, 'alert', 4.5);
      return false;
    }
    return true;
  }

  private beginAnswer(item: UnifiedReviewItem): boolean {
    const id = reviewItemAnswerId(item);
    const pending = inboxAnswers.get(this.store) ?? new Set<string>();
    if (pending.has(id)) return false;
    pending.add(id);
    inboxAnswers.set(this.store, pending);
    this.answerId = id;
    this.submitting = true;
    return true;
  }

  private async answerOnCard(item: UnifiedReviewItem, send: (check: AnswerCheck) => Promise<boolean>): Promise<void> {
    if (this.submitting || !this.mayAnswer(item) || !this.beginAnswer(item)) return;
    try {
      if (!this.readyForAnswer(item) && !await this.waitForAnswerRead(item)) return;
      if (!await send(this.checkFor(item))) return;
      // A new form can occupy the same row before the previous receipt arrives.
      if (item.needItem?.request?.kind === 'mcp_ask' && this.queueItems().some(row => row.key === item.key)) return;
      this.advanceAfterResolve(item.key);
    } catch (err) {
      if (!(err instanceof AnswerNotShown)) {
        this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName),
          '', undefined, 'alert', 4.5);
      }
    } finally {
      this.endSubmitting();
    }
  }

  private endSubmitting(): void {
    if (this.answerId) inboxAnswers.get(this.store)?.delete(this.answerId);
    this.answerId = '';
    this.submitting = false;
    this.refreshQueue();
  }

  private decisionNoteKey(item: UnifiedReviewItem): string | undefined {
    const need = item.needItem;
    const key = permissionAnswerKey(need?.sessionId, need?.request);
    return key === undefined ? undefined : item.hostId + '/decision/' + key;
  }

  // A retry confirms the original edit, even if the same words were typed again while it waited.
  private submittedNote(item: UnifiedReviewItem, note: string): () => void {
    const key = this.decisionNoteKey(item);
    const submitted = key === undefined ? undefined : this.store.inboxNotes.get(key);
    return (): void => {
      if (key !== undefined && note.length > 0 && submitted?.text.trim() === note &&
        this.store.inboxNotes.get(key) === submitted) this.store.inboxNotes.delete(key);
    };
  }

  private editNote(text: string): void {
    this.noteText = text;
    const item = this.view.item;
    if (item === undefined || !this.store.isCurrentOverviewResolution(item)) return;
    const key = item.kind === 'message' && item.inboxItem !== undefined
      ? item.hostId + '/message/' + item.inboxItem.id : this.decisionNoteKey(item);
    if (key === undefined) return;
    if (text.length === 0) this.store.inboxNotes.delete(key);
    else this.store.inboxNotes.set(key, { text });
  }

  // QuestionCard reads once on mount. Resolve a possible notification draft before mounting
  // the editor so a late lookup can never replace text the user has already started typing.
  private prepareQuestionDraft(item: UnifiedReviewItem, need: NeedItem): void {
    const question = (need.request?.asks ?? need.request)?.entry?.question;
    if (!question || question.secret || question.prompts?.some(prompt => prompt.secret)) return;
    const prefix = need.hostId + '/notice/';
    for (const key of this.store.inboxNotes.keys()) {
      if (!key.startsWith(prefix)) continue;
      this.questionDraftKey = undefined;
      const visit = this.draftVisit;
      const answer = reviewItemAnswerId(item);
      void NoticeSubjects.replyKey(need, this.store.workflowOwner(), id => this.store.hostPairingKey(id))
        .then((result: string): void => {
          if (this.closed || this.draftVisit !== visit) return;
          const active = this.view.item;
          this.questionDraftKey = active !== undefined && active.key === item.key && this.store.isCurrentOverviewResolution(item) &&
            reviewItemAnswerId(active) === answer && this.store.inboxNotes.has(result) ? result : '';
        }).catch((): void => {
          if (!this.closed && this.draftVisit === visit) this.questionDraftKey = '';
        });
      return;
    }
  }

  private questionDraft(item: UnifiedReviewItem): QuestionDraft | undefined {
    const key = this.questionDraftKey;
    if (!key) return undefined;
    const visit = this.draftVisit;
    let saved = this.store.inboxNotes.get(key);
    const current = (): boolean => !this.closed && this.draftVisit === visit &&
      this.store.isCurrentOverviewResolution(item) && this.store.inboxNotes.get(key) === saved;
    const write = (answers: QuestionAnswer[]): void => {
      if (!current()) return;
      const text = answers.find(answer => answer.question === 0)?.text ?? '';
      if (text.length > 0) this.store.inboxNotes.set(key, { text });
      else this.store.inboxNotes.delete(key);
      saved = this.store.inboxNotes.get(key);
    };
    return {
      read: (): QuestionAnswer[] => current() && saved?.text ? [{ question: 0, choices: [], text: saved.text }] : [],
      write,
      discard: (): void => write([]),
    };
  }

  private syncDraftForActiveItem(): void {
    this.draftVisit++;
    this.questionDraftKey = '';
    this.noteText = '';
    this.selectedOptionId = '';
    const item = this.view.item;
    if (item === undefined) return;
    if (item.kind === 'message' && item.inboxItem !== undefined) {
      const msg = item.inboxItem;
      this.noteText = this.store.inboxNotes.get(item.hostId + '/message/' + msg.id)?.text ?? '';
      const rec = agentInboxRecommendedOption(msg);
      if (rec !== undefined && msg.kind === 'default_chosen') {
        this.selectedOptionId = rec.id;
      }
      // Pre-load option visual preview blobs lazily.
      const opts = msg.options ?? [];
      const fullSid = reviewItemFullSessionId(item);
      if (fullSid !== undefined) {
        for (let i = 0; i < opts.length; i++) {
          const p = opts[i].preview;
          if (p !== undefined) {
            const hash = agentInboxPreferredImageBlob(p);
            if (hash !== undefined) {
              this.store.ensureSessionBlob(fullSid, hash);
            }
          }
        }
      }
    } else if (item.kind === 'blocking') {
      const need = item.needItem;
      if (need && (need.request?.asks ?? need.request)?.kind === 'questions') this.prepareQuestionDraft(item, need);
      const key = this.decisionNoteKey(item);
      if (key !== undefined) this.noteText = this.store.inboxNotes.get(key)?.text ?? '';
    }
    const fullSid = reviewItemFullSessionId(item);
    if (fullSid !== undefined && this.store.hostOnline(item.hostId)) {
      void this.store.refreshSessionOutputs(item.hostId, fullSid, item.askedAt);
    }
  }

  private linkVisit: number = 0;

  private linkPage(): () => boolean {
    const visit = this.linkVisit;
    return (): boolean => !this.closed && this.pageVisible && this.visitCurrent() && visit === this.linkVisit;
  }

  private stepQueue(delta: number): void {
    this.linkVisit++;
    this.desk.step(delta, this.queueItems());
    this.pause.choose();
    this.showDesk(true);
  }

  private advanceAfterResolve(resolvedKey: string): void {
    if (this.closed || this.desk.key !== resolvedKey) return;
    const live = this.queueItems();
    if (this.answerId && live.some(row => row.key === resolvedKey && reviewItemAnswerId(row) !== this.answerId)) return;
    if (this.view.item?.kind === 'message' && live.some(row =>
      row.key === resolvedKey && row.inboxItem?.status === 'done')) {
      this.desk.refresh(live);
      this.showDesk(false);
      return;
    }
    const more = this.desk.moveOn(resolvedKey, live);
    this.showDesk(true);
    if (!more && shouldLeaveOverviewDetail(0, this.pendingNote !== null, this.embedded)) {
      this.onBack();
    }
  }

  private toneBg(tone: AgentInboxTone): string {
    if (tone === 'danger') return this.palette.dangerTint;
    if (tone === 'wait') return this.palette.attTint;
    if (tone === 'ok') return this.palette.successTint;
    return this.palette.infoTint;
  }

  private openContextSheet(tab: OverviewContextTab): void {
    this.contextSheetItem = this.view.item;
    this.contextSheetTab = tab;
    this.contextSheetOpen = true;
  }

  private inlineDiffOf(item: UnifiedReviewItem): DiffFile | undefined {
    if (item.kind !== 'blocking' || item.needItem === undefined) return undefined;
    const req = item.needItem.request;
    const perm = (req?.asks ?? req)?.entry?.permission;
    if (perm === undefined) return undefined;
    if (perm.diff !== undefined) return perm.diff;
    if (perm.diffs !== undefined && perm.diffs.length > 0) return perm.diffs[0];
    return undefined;
  }

  private artifactsLabel(artifacts: AgentInboxArtifact[]): string {
    const s = overviewStrings(this.lang);
    return artifacts.length === 1
      ? s.ctxArtifact.replace('{title}', artifacts[0]?.title ?? '')
      : fmtOverviewCount(s.ctxArtifacts, artifacts.length);
  }

  private lastAgentMsgOf(item: UnifiedReviewItem): string {
    const fullSid = reviewItemFullSessionId(item);
    if (fullSid === undefined) return '';
    const thread = this.store.threads[fullSid];
    const outputs = this.store.sessionOutputsFor(item.hostId, fullSid);
    return extractLastAgentMessage(thread?.entries, outputs?.reply);
  }

  private isPlainPermission(item: UnifiedReviewItem): boolean {
    if (item.kind !== 'blocking' || item.needItem === undefined) return false;
    const req = item.needItem.request;
    return req !== undefined && req.kind === 'permission' && req.entry?.permission !== undefined;
  }

  private isPlanApproval(item: UnifiedReviewItem): boolean {
    if (item.kind !== 'blocking' || item.needItem === undefined) return false;
    const req = item.needItem.request;
    return req !== undefined && req.kind === 'plan' && req.entry?.permission?.plan !== undefined;
  }

  private grantLabel(opt: PermissionOption): string {
    if (opt.optionId === KETTU_ALLOW_READ_ONLY_OPTION_ID && opt.kind === 'allow_always') {
      return permissionOptionLabel(opt, this.lang);
    }
    const s = overviewStrings(this.lang);
    return isSessionApproval(opt.optionId, opt.kind) ? s.detailAllowSession : s.detailAllowAlways;
  }

  private targetOpen(perm: PermissionRequest): boolean {
    return this.openedKey === permissionOpenKey(perm);
  }

  private setTargetOpen(perm: PermissionRequest, open: boolean): void {
    const wasOpen = this.targetOpen(perm);
    this.openedKey = open ? permissionOpenKey(perm) : '';
    if (open && !wasOpen) this.pause.reveal();
  }

  private accessOpen(perm: PermissionRequest): boolean {
    return this.accessOpenedKey === permissionOpenKey(perm);
  }

  private diffOpen(perm: PermissionRequest): boolean {
    return this.diffOpenedKey === permissionOpenKey(perm);
  }

  private hasHiddenDiff(perm: PermissionRequest): boolean {
    return permissionDiffHasHidden(perm, this.diffOpen(perm));
  }

  private allowStep(perm: PermissionRequest, folder: string = '', need?: NeedItem): AllowStep {
    if (need !== undefined && botWorkEditMissing(need.request, need.kind === 'bot_work')) {
      return 'elsewhere';
    }
    let step = boxAllowStep(perm, this.targetOpen(perm), false, folder);
    // This page already presents a single request. An explicit prompt still needs a tap
    // on Allow once, but only folded content needs another tap to reveal it first.
    if (step === 'open' && (perm.mustAsk || perm.commandInput !== undefined)) {
      const target = permissionTarget(perm, folder);
      if (textShownWhole(target.text, false) && textShownWhole(target.detail, false) &&
        textShownWhole(target.repeatedInput ?? '', false)) {
        step = 'now';
      }
    }
    if (step === 'now' && asksForAccess(perm) && askedAccess(perm, this.lang).length === 0) {
      return 'elsewhere';
    }
    const hiddenAccess = listHasHidden(askedAccess(perm, this.lang).length, ASKED_ACCESS_FOLD_LIMIT, this.accessOpen(perm));
    return foldedAllowStep(step, hiddenAccess || this.hasHiddenDiff(perm));
  }

  private needsReview(perm: PermissionRequest): boolean {
    return perm.mustAsk === true || permissionRiskOf(perm) !== 'safe';
  }

  private findAllowAlwaysOption(perm: PermissionRequest): PermissionOption | undefined {
    if (isDestructivePermission(perm) || this.needsReview(perm)) return undefined;
    for (let i = 0; i < perm.options.length; i++) {
      const opt = perm.options[i];
      if ((opt.kind === 'allow_always' || isSessionApproval(opt.optionId, opt.kind)) && opt.takesNote !== true) {
        return opt;
      }
    }
    return undefined;
  }

  private pendingNoteHeading(kind: OverviewPendingNoteKind): string {
    const s = overviewNoteStrings(this.lang);
    if (kind === 'denied') return s.deniedNoteFailed;
    if (kind === 'plan') return s.planNoteFailed;
    return s.allowedNoteFailed;
  }

  private noteFailureDetail(error: Error | undefined, hostName: string): string {
    return rpcFailureWords(error, this.lang, yuyuUiCopy(this.lang).requestFailed, hostName);
  }

  private setPendingNote(
    permissionRequestId: string,
    sessionId: string,
    hostName: string,
    note: string,
    allows: boolean,
    pendingItemId: string | null,
    pendingRequestId: string | null,
    failureKind: OverviewPendingNoteKind,
    failureDetail: string,
    successLabel: string,
    undoLabel: string,
    onDelivered: () => void,
    canSend: () => boolean,
    current: () => boolean,
    onUndo?: () => void,
  ): void {
    this.pendingNote = {
      permissionRequestId,
      sessionId,
      hostName,
      note,
      allows,
      pendingItemId,
      pendingRequestId,
      failureKind,
      failureDetail,
      successLabel,
      undoLabel,
      onDelivered,
      canSend,
      current,
      onUndo,
    };
  }

  private dismissPendingNote(): void {
    this.pendingNote = null;
    if (shouldLeaveOverviewDetail(this.queueItems().length, false, this.embedded)) {
      this.onBack();
    }
  }

  private async retryPendingNote(): Promise<void> {
    if (this.closed || !this.hostForeground || !this.pageVisible || !this.visitCurrent() ||
      this.retryingNote || this.submitting || this.pendingNote === null) return;
    const pending = this.pendingNote;
    const visible = this.linkPage();
    if (!pending.canSend()) {
      this.store.showToast(overviewStrings(this.lang).detailItemChanged, '', undefined, 'alert');
      return;
    }
    this.retryingNote = true;
    try {
      const result: OverviewDecisionNoteResult = await this.store.deliverOverviewDecisionNote(
        pending.sessionId,
        pending.note,
        pending.allows,
        pending.pendingItemId,
        pending.pendingRequestId,
        pending.canSend,
      );
      if (!pending.current()) return;
      if (result.delivered) {
        pending.onDelivered();
        if (this.pendingNote?.permissionRequestId === pending.permissionRequestId &&
          this.pendingNote.pendingRequestId === pending.pendingRequestId) {
          this.pendingNote = null;
        }
        const undo = pending.canSend() ? pending.onUndo : undefined;
        this.store.showToast(pending.successLabel, undo ? pending.undoLabel : '', undo, 'check-circle', 4);
        if (visible() && shouldLeaveOverviewDetail(this.queueItems().length, this.pendingNote !== null, this.embedded)) {
          this.onBack();
        }
        return;
      }
      if (this.pendingNote?.permissionRequestId === pending.permissionRequestId &&
        this.pendingNote.pendingRequestId === pending.pendingRequestId) {
        this.setPendingNote(
          pending.permissionRequestId,
          pending.sessionId,
          pending.hostName,
          pending.note,
          pending.allows,
          result.pendingItemId,
          result.pendingRequestId,
          pending.failureKind,
          this.noteFailureDetail(result.error, pending.hostName),
          pending.successLabel,
          pending.undoLabel,
          pending.onDelivered,
          pending.canSend,
          pending.current,
          pending.onUndo,
        );
      }
    } catch (err) {
      if (!pending.current()) return;
      if (this.pendingNote?.permissionRequestId === pending.permissionRequestId &&
        this.pendingNote.pendingRequestId === pending.pendingRequestId) {
        this.setPendingNote(
          pending.permissionRequestId,
          pending.sessionId,
          pending.hostName,
          pending.note,
          pending.allows,
          pending.pendingItemId,
          pending.pendingRequestId,
          pending.failureKind,
          rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, pending.hostName),
          pending.successLabel,
          pending.undoLabel,
          pending.onDelivered,
          pending.canSend,
          pending.current,
          pending.onUndo,
        );
      }
    } finally {
      this.retryingNote = false;
    }
  }

  // Notes and undo are separate writes to the session. The original request may already be gone.
  private decisionTurn(sessionId: string, current: () => boolean): () => boolean {
    const store = this.store;
    const before = store.findSession(sessionId);
    const created = before?.createdAt;
    const started = before?.startedAt;
    return (): boolean => {
      if (!current()) return false;
      if (!before) return true;
      const live = store.findSession(sessionId);
      return !!live && live.createdAt === created &&
        (started === undefined || live.startedAt === undefined || live.startedAt === started);
    };
  }

  private undoApprovalAction(sessionId: string, s: OverviewStrings, canSend: () => boolean, current: () => boolean): () => void {
    let used = false;
    return (): void => {
      if (used || !current()) return;
      used = true;
      if (!canSend()) {
        this.store.showToast(s.detailItemChanged, '', undefined, 'alert');
        return;
      }
      // The undo itself can start another turn before its receipt arrives.
      void this.store.deliverOverviewDecisionNote(sessionId, s.detailUndoPrompt, false, null, null, canSend)
        .then((result: OverviewDecisionNoteResult): void => {
          if (current()) this.store.showToast(result.delivered ? s.toastUndone : s.toastUndoFailed);
        })
        .catch((): void => {
          if (current()) this.store.showToast(s.toastUndoFailed);
        });
    };
  }

  // -------------------------------------------------------------------------
  // Action Handlers with Undo Toast
  // -------------------------------------------------------------------------

  private async submitPlainPermission(
    item: UnifiedReviewItem,
    need: NeedItem,
    perm: PermissionRequest,
    option: PermissionOption,
  ): Promise<void> {
    if (this.submitting || need.sessionId === undefined || !this.mayAnswer(item)) return;
    const s = overviewStrings(this.lang);
    const note = this.noteText.trim();
    const isDeny = option.tone === 'danger' || option.kind === 'reject_once' || option.kind === 'reject_always';
    if (!isDeny && this.needsReview(perm) && option.optionId !== batchAllowOnceOption(perm)?.optionId) {
      return;
    }
    if (option.optionId !== batchDenyOption(perm)?.optionId && this.allowStep(perm, need.folder, need) !== 'now') {
      if (this.allowStep(perm, need.folder, need) === 'open') {
        this.setTargetOpen(perm, true);
      }
      return;
    }
    if (!this.beginAnswer(item)) return;
    const inlineNote = permissionAnswerNote(note, option.takesNote);
    const onDelivered = this.submittedNote(item, note);
    const active = this.store.overviewBatchGuard(item.hostId);
    const current = (): boolean => active() && this.store.isCurrentOverviewResolution(item);
    const turn = this.decisionTurn(need.sessionId, current);
    const answerKey = permissionAnswerKey(need.sessionId, need.request) ?? item.key;
    try {
      if (!this.readyForAnswer(item) && !await this.waitForAnswerRead(item)) return;
      const original = this.store.pendingAsksBySession[need.sessionId];
      const res: PermissionResolveResult = await this.store.resolvePermissionOutcome(
        need.sessionId,
        perm.requestId,
        option.optionId,
        inlineNote,
        this.checkFor(item),
      );
      if (!this.store.isCurrentOverviewResolution(item)) return;
      if (res.status === 'failed') {
        const err = res.error !== undefined && res.error.length > 0 ? res.error : yuyuUiCopy(this.lang).requestFailed;
        this.store.showToast(pendingErrorMessage(new Error(err), false, this.lang));
        return;
      }
      this.store.markRequestAnsweredOptimistically(need.sessionId, need.request?.id, perm.requestId, original);
      if (res.status === 'already_answered') {
        this.store.refreshPendingAsks([need.sessionId], true);
        this.store.showToast(needWords(this.lang).elsewhere);
        this.advanceAfterResolve(item.key);
        return;
      }
      if (this.pendingNote?.sessionId === need.sessionId &&
        shouldClearPendingOverviewNote(this.pendingNote.permissionRequestId, perm.requestId)) {
        this.pendingNote = null;
      }
      const noteResult: OverviewDecisionNoteResult | undefined = note.length > 0 && inlineNote === undefined
        ? await this.store.deliverOverviewDecisionNote(need.sessionId, note, !isDeny, undefined, undefined, turn)
        : undefined;
      if (!current()) return;
      if (inlineNote !== undefined || noteResult?.delivered) onDelivered();
      const answerLabel = option.label.length > 0
        ? permissionOptionLabel(option, this.lang)
        : (isDeny ? s.detailAnsweredDenied : s.detailAnsweredAllowed);
      this.store.recordOverviewResolved({
        key: answerKey,
        hostId: item.hostId,
        resolutionScope: item.resolutionScope,
        hostName: item.hostName,
        title: reviewItemTitle(item, this.lang),
        answerLabel,
        declined: isDeny,
        at: Date.now(),
        sessionId: need.sessionId,
        agentId: need.session?.agentId,
        agentName: need.session?.agentName,
        botId: need.botId,
        projectName: need.projectName,
        note: inlineNote !== undefined || noteResult?.delivered === true ? note : undefined,
      });

      const targetSessionId = need.sessionId;
      const undoAction = !isDeny && turn() ? this.undoApprovalAction(targetSessionId, s, turn, current) : undefined;
      if (noteResult !== undefined && !noteResult.delivered) {
        this.setPendingNote(
          perm.requestId,
          targetSessionId,
          item.hostName,
          note,
          !isDeny,
          noteResult.pendingItemId,
          noteResult.pendingRequestId,
          isDeny ? 'denied' : 'allowed',
          this.noteFailureDetail(noteResult.error, item.hostName),
          answerLabel,
          undoAction ? s.detailUndo : '',
          onDelivered,
          turn,
          current,
          undoAction,
        );
      } else {
        this.store.showToast(answerLabel, undoAction ? s.detailUndo : '', undoAction, 'check-circle', 4);
      }
      this.advanceAfterResolve(item.key);
    } catch (err) {
      if (!(err instanceof AnswerNotShown)) throw err as Error;
    } finally {
      this.endSubmitting();
    }
  }

  private planApprovalId(perm: PermissionRequest): string {
    if ((perm.clippedDetails?.length ?? 0) > 0) return '';
    if (!this.needsReview(perm)) return preferredPlanOptionId(perm.options);
    // A preferred plan mode must not turn an individual approval into a standing grant.
    return preferredPlanOptionId(perm.options.filter((opt: PermissionOption): boolean =>
      opt.kind === 'allow_once' && !isSessionApproval(opt.optionId, opt.kind)));
  }

  private async submitPlanDecision(
    item: UnifiedReviewItem,
    need: NeedItem,
    perm: PermissionRequest,
    approve: boolean,
  ): Promise<void> {
    if (this.submitting || need.sessionId === undefined) return;
    const s = overviewStrings(this.lang);
    const note = this.noteText.trim();
    let optionId = '';
    if (approve) {
      optionId = this.planApprovalId(perm);
    } else {
      const fb = planFeedbackOption(perm.options) ?? batchDenyOption(perm);
      optionId = fb?.optionId ?? '';
    }
    if (optionId.length === 0 || !this.mayAnswer(item)) return;

    if (!this.beginAnswer(item)) return;
    const selectedOption: PermissionOption | undefined = perm.options.find(
      (option: PermissionOption): boolean => option.optionId === optionId,
    );
    const inlineNote = permissionAnswerNote(note, selectedOption?.takesNote);
    const onDelivered = this.submittedNote(item, note);
    const active = this.store.overviewBatchGuard(item.hostId);
    const current = (): boolean => active() && this.store.isCurrentOverviewResolution(item);
    const turn = this.decisionTurn(need.sessionId, current);
    const answerKey = permissionAnswerKey(need.sessionId, need.request) ?? item.key;
    try {
      if (!this.readyForAnswer(item) && !await this.waitForAnswerRead(item)) return;
      const original = this.store.pendingAsksBySession[need.sessionId];
      const res: PermissionResolveResult = await this.store.resolvePermissionOutcome(
        need.sessionId,
        perm.requestId,
        optionId,
        inlineNote,
        this.checkFor(item),
      );
      if (!this.store.isCurrentOverviewResolution(item)) return;
      if (res.status === 'failed') {
        const err = res.error !== undefined && res.error.length > 0 ? res.error : yuyuUiCopy(this.lang).requestFailed;
        this.store.showToast(pendingErrorMessage(new Error(err), false, this.lang));
        return;
      }
      this.store.markRequestAnsweredOptimistically(need.sessionId, need.request?.id, perm.requestId, original);
      if (res.status === 'already_answered') {
        this.store.refreshPendingAsks([need.sessionId], true);
        this.store.showToast(needWords(this.lang).elsewhere);
        this.advanceAfterResolve(item.key);
        return;
      }
      if (this.pendingNote?.sessionId === need.sessionId &&
        shouldClearPendingOverviewNote(this.pendingNote.permissionRequestId, perm.requestId)) {
        this.pendingNote = null;
      }
      const noteResult: OverviewDecisionNoteResult | undefined = note.length > 0 && inlineNote === undefined
        ? await this.store.deliverOverviewDecisionNote(need.sessionId, note, approve, undefined, undefined, turn)
        : undefined;
      if (!current()) return;
      if (inlineNote !== undefined || noteResult?.delivered) onDelivered();
      const label = approve ? s.detailApprovePlan : s.detailRequestChanges;
      this.store.recordOverviewResolved({
        key: answerKey,
        hostId: item.hostId,
        resolutionScope: item.resolutionScope,
        hostName: item.hostName,
        title: reviewItemTitle(item, this.lang),
        answerLabel: label,
        declined: !approve,
        at: Date.now(),
        sessionId: need.sessionId,
        agentId: need.session?.agentId,
        agentName: need.session?.agentName,
        botId: need.botId,
        projectName: need.projectName,
        note: inlineNote !== undefined || noteResult?.delivered === true ? note : undefined,
      });
      const sid = need.sessionId;
      const undoAction = approve && turn() ? this.undoApprovalAction(sid, s, turn, current) : undefined;
      if (noteResult !== undefined && !noteResult.delivered) {
        this.setPendingNote(
          perm.requestId,
          sid,
          item.hostName,
          note,
          approve,
          noteResult.pendingItemId,
          noteResult.pendingRequestId,
          'plan',
          this.noteFailureDetail(noteResult.error, item.hostName),
          label,
          undoAction ? s.detailUndo : '',
          onDelivered,
          turn,
          current,
          undoAction,
        );
      } else {
        this.store.showToast(label, undoAction ? s.detailUndo : '', undoAction, 'check-circle', 4);
      }
      this.advanceAfterResolve(item.key);
    } catch (err) {
      if (!(err instanceof AnswerNotShown)) throw err as Error;
    } finally {
      this.endSubmitting();
    }
  }

  private botAnswerFailed(error: BotActionError): void {
    this.store.showToast(formatBotActionFailure(botActionFailedLead('bot_answer_request', this.lang),
      error, this.lang), '', undefined, 'alert', 4.5);
  }

  private async submitBotDelivery(
    item: UnifiedReviewItem,
    req: BotRequest,
    action: BotDeliveryAction,
  ): Promise<void> {
    if (this.submitting || !this.mayAnswer(item) || !this.beginAnswer(item)) return;
    try {
      // The Bot's own computer keeps the request, also when the work ran on another one.
      if (action === 'discard') {
        const question = await discardQuestion(this.store, {
          hostId: req.hostId, requestId: req.id, targetHostId: req.targetHostId, sessionId: req.sessionId,
          branch: req.branch, summary: req.delivery?.summary || req.title,
        }, this.lang, this.checkFor(item));
        // Reading the worktree took a while, and the request may be settled by now.
        if (!this.mayAnswer(item)) return;
        if (question !== undefined) {
          question.onRemoved = (text: string): void => this.finishBotDelivery(item, req, action, text);
          askWorktreeRemoval(question);
          return;
        }
        confirmBotDiscard(this.getUIContext(), this.approvalPalette(), this.lang,
          (): void => { void this.sendBotDeliveryAction(item, req, 'discard'); },
          (): boolean => !this.closed && this.mayAnswer(item));
        return;
      }
      await this.store.botDeliveryAction(req.hostId, req.id, action, undefined, this.checkFor(item));
      this.finishBotDelivery(item, req, action, overviewStrings(this.lang).toastBotDeliveryDone);
    } catch (err) {
      if (err instanceof AnswerNotShown) return;
      this.botAnswerFailed(err as BotActionError);
    } finally {
      this.endSubmitting();
    }
  }

  private async sendBotDeliveryAction(
    item: UnifiedReviewItem,
    req: BotRequest,
    action: BotDeliveryAction,
  ): Promise<void> {
    if (this.submitting || !this.mayAnswer(item) || !this.beginAnswer(item)) return;
    try {
      await this.store.botDeliveryAction(req.hostId, req.id, action, undefined, this.checkFor(item));
      this.finishBotDelivery(item, req, action, overviewStrings(this.lang).toastBotDeliveryDone);
    } catch (err) {
      if (err instanceof AnswerNotShown) return;
      this.botAnswerFailed(err as BotActionError);
    } finally {
      this.endSubmitting();
    }
  }

  private finishBotDelivery(item: UnifiedReviewItem, req: BotRequest, action: BotDeliveryAction, toast: string): void {
    if (!this.store.isCurrentOverviewResolution(item)) return;
    const actionLabel = this.botDeliveryActionLabel(req, action);
    this.store.recordOverviewResolved({
      key: item.key,
      hostId: item.hostId,
      resolutionScope: item.resolutionScope,
      hostName: item.hostName,
      title: reviewItemTitle(item, this.lang),
      answerLabel: actionLabel,
      declined: action === 'discard',
      at: Date.now(),
      sessionId: reviewItemFullSessionId(item),
      botId: req.botId,
      projectName: req.projectName || basenameOfFolder(req.projectPath ?? ''),
    });
    if (toast.length > 0) this.store.showToast(toast, '', undefined, 'check-circle', 3);
    this.advanceAfterResolve(item.key);
  }

  private async submitAgentInbox(
    item: UnifiedReviewItem,
    msg: AgentInboxItem,
    answer: AgentInboxAnswer,
    explicitLabel?: string,
  ): Promise<void> {
    if (this.submitting || !this.mayAnswer(item)) return;
    this.submitting = true;
    const s = overviewStrings(this.lang);
    const zh = this.lang === 'zh-CN';
    const label = explicitLabel ?? defaultAgentInboxAnswerLabel(msg, answer, zh);
    const key = item.hostId + '/message/' + msg.id;
    const submitted = this.store.inboxNotes.get(key);
    const owner = this.store.overviewBatchGuard(item.hostId);
    try {
      const receipt = answer === 'archive'
        ? await this.store.archiveAgentInbox(item.hostId, msg.id, this.checkFor(item))
        : await this.store.answerAgentInbox(item.hostId, msg.id, answer, label, this.checkFor(item));
      if (!this.store.isCurrentOverviewResolution(item)) return;
      if (typeof answer !== 'string' && submitted !== undefined && answer.text === submitted.text.trim() &&
        this.store.inboxNotes.get(key) === submitted) {
        this.store.inboxNotes.delete(key);
      }
      const feedback = resolveHomeMessageSentFeedback(msg, answer);
      const toastText = feedback === 'archived'
        ? s.detailSentArchived
        : (feedback === 'kept_default'
          ? s.detailSentKeptDefault
          : (feedback === 'declined' ? s.detailSentDeclined : s.detailSentTitle));
      const hostId = item.hostId;
      const msgId = msg.id;
      const acknowledged = JSON.stringify(receipt.done);
      let used = false;
      this.store.showToast(
        toastText,
        s.detailUndo,
        (): void => {
          if (used) return;
          used = true;
          void this.store.reopenAgentInbox(hostId, msgId, (): void => {
            const live = this.store.agentInboxState.byKey[hostId + '/' + msgId]?.item;
            if (!owner() || !this.store.isCurrentOverviewResolution(item) || live?.sessionId !== msg.sessionId ||
              live?.status !== 'done' || JSON.stringify(live.done) !== acknowledged) throw new AnswerNotShown(s.detailItemChanged);
          })
            .then((): void => {
              this.store.showToast(s.toastReopened);
            })
            .catch((): void => {
              this.store.showToast(s.toastUndoFailed);
            });
        },
        'check-circle',
        4,
      );
      this.advanceAfterResolve(item.key);
    } catch (err) {
      if (err instanceof AnswerNotShown) return;
      this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName));
    } finally {
      this.endSubmitting();
    }
  }

  private async followUp(item: UnifiedReviewItem, msg: AgentInboxItem): Promise<void> {
    const text = this.noteText.trim();
    if (!text || this.submitting || !this.mayAnswer(item)) return;
    const key = item.hostId + '/message/' + msg.id;
    const draft = this.store.inboxNotes.get(key);
    this.submitting = true;
    try {
      await this.store.replyToCompletedInbox(item.hostId, msg.id, text, this.checkFor(item));
      if (!this.store.isCurrentOverviewResolution(item)) return;
      if (draft && draft.text.trim() === text && this.store.inboxNotes.get(key) === draft) {
        this.store.inboxNotes.delete(key);
        if (this.view.item?.key === item.key && this.noteText === draft.text) this.noteText = '';
      }
      this.store.showToast(needWords(this.lang).sent);
    } catch (err) {
      if (!(err instanceof AnswerNotShown)) this.store.showToast(needWords(this.lang).writeFailed, '', undefined, 'alert');
    } finally {
      this.endSubmitting();
    }
  }

  private async deferActiveItem(item: UnifiedReviewItem): Promise<void> {
    if (this.submitting || !this.mayAnswer(item)) return;
    const s = overviewStrings(this.lang);
    if (item.kind === 'message' && item.inboxItem !== undefined) {
      this.submitting = true;
      try {
        const id = item.inboxItem.id;
        // A newer report can keep the sender in place when an older hand-off is deferred.
        const position = (): number => this.store.inboxThreads().findIndex(row =>
          row.hostId === item.hostId && row.allItems.some(message => message.id === id));
        const before = position();
        await this.store.laterAgentInbox(item.hostId, id, undefined, this.checkFor(item));
        this.store.showToast(before >= 0 && position() > before ? s.toastMovedToEnd : s.tagDeferred);
        this.advanceAfterResolve(item.key);
      } catch (err) {
        this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName));
      } finally {
        this.endSubmitting();
      }
      return;
    }
    this.store.deferOverviewItem(item.key);
    this.store.showToast(s.toastMovedToEnd);
    this.advanceAfterResolve(item.key);
  }

  /** What the main button sends with the option and the note as they are now. */
  private primaryAnswer(msg: AgentInboxItem): HomeMessagePrimaryResolution {
    return resolveHomeMessagePrimary(msg, {
      option: this.selectedOptionId.length > 0 ? this.selectedOptionId : undefined,
      text: this.noteText,
    });
  }

  private inboxSecondaryAction(msg: AgentInboxItem): 'archive' | 'decline' | undefined {
    return homeMessageSecondary(msg, this.primaryAnswer(msg).action);
  }

  private primaryLabel(msg: AgentInboxItem): string {
    const s = overviewStrings(this.lang);
    const action = this.primaryAnswer(msg).action;
    if (action === 'archive') return s.detailArchive;
    if (action === 'approve') return s.detailApprove;
    return action === 'keep_default' ? s.detailKeepDefault : s.detailSend;
  }

  private handlePrimaryInboxSubmit(item: UnifiedReviewItem, msg: AgentInboxItem): void {
    const s = overviewStrings(this.lang);
    const res = this.primaryAnswer(msg);
    if (!res.ready || res.answer === null) {
      this.store.showToast(res.nudge === 'write_answer' ? s.detailNudgeWriteAnswer : s.detailNudgePickOption);
      return;
    }
    void this.submitAgentInbox(item, msg, res.answer);
  }

  private canOpenBotOnHost(hostId: string, botId: string): boolean {
    if (!hostId || !botId || !this.store.hasPairedHost(hostId)) return false;
    return this.store.botById(hostId, botId) !== undefined || !this.store.hasCurrentBotList(hostId);
  }

  private showMissingTargetComputerToast(targetHost: string): void {
    const kind = missingTargetComputerKind(targetHost, this.store.hostsUnread, this.store.unreadableHostIds);
    if (kind === 'unpaired') {
      this.store.showToast(targetComputerNotPairedText(this.lang), '', undefined, 'alert');
      return;
    }
    const damaged = damagedPairingsStrings(this.lang);
    const message = kind === 'unread' ? damaged.closedTitle : damaged.oneDamaged;
    const repair = this.onRepairPairing;
    if (repair !== undefined) {
      this.store.showToast(message, stringsFor(this.lang).hostsTitle, repair, 'alert', 6);
    } else {
      this.store.showToast(message, '', undefined, 'alert');
    }
  }

  private openSessionChecked(fullSid: string): void {
    const slash = fullSid.indexOf('/');
    const targetHost = slash > 0 ? fullSid.substring(0, slash) : '';
    if (targetHost.length > 0 && this.store.hostById(targetHost) === undefined) {
      this.showMissingTargetComputerToast(targetHost);
      return;
    }
    this.onOpenSession(fullSid);
  }

  private openItemSource(item: UnifiedReviewItem): void {
    if (item.kind === 'blocking' && item.needItem !== undefined) {
      const n = item.needItem;
      if (n.kind === 'task' && n.task !== undefined) {
        this.onOpenTask(n.hostId, n.task.id);
        return;
      }
      if (n.kind === 'bot_work' && n.botId !== undefined && this.onOpenBot !== undefined) {
        const homeId = n.botHomeHostId ?? n.hostId;
        if (this.canOpenBotOnHost(homeId, n.botId)) {
          this.onOpenBot(homeId, n.botId);
          return;
        }
      }
    }
    if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
      const fullSid = reviewItemFullSessionId(item);
      if (fullSid !== undefined) {
        this.openSessionChecked(fullSid);
      } else if (this.onOpenBot !== undefined) {
        const reqHost = item.botRequest.hostId;
        if (reqHost.length > 0 && this.store.hostById(reqHost) === undefined) {
          this.showMissingTargetComputerToast(reqHost);
        } else if (this.canOpenBotOnHost(reqHost, item.botRequest.botId)) {
          this.onOpenBot(reqHost, item.botRequest.botId);
        }
      }
      return;
    }
    if (item.kind === 'message' && item.inboxItem?.routineId) {
      this.onOpenRoutine(item.hostId, item.inboxItem.routineId);
      return;
    }
    if (item.kind === 'message' && item.inboxItem !== undefined && item.inboxItem.taskId !== undefined) {
      this.onOpenTask(item.hostId, item.inboxItem.taskId);
      return;
    }
    const sid = reviewItemFullSessionId(item);
    if (sid !== undefined) this.openSessionChecked(sid);
  }

  private openSourceLabel(item: UnifiedReviewItem | undefined): string {
    if (item === undefined) return '';
    const s = overviewStrings(this.lang);
    if (item.kind === 'blocking' && item.needItem?.kind === 'task') return s.detailOpenTask;
    if (item.kind === 'blocking' && item.needItem?.kind === 'bot_work') {
      const homeId = item.needItem.botHomeHostId ?? item.needItem.hostId;
      const botId = item.needItem.botId ?? '';
      return this.canOpenBotOnHost(homeId, botId) ? s.detailOpenBot : s.detailOpenSession;
    }
    if (item.kind === 'bot_delivery' && item.botRequest !== undefined &&
      reviewItemFullSessionId(item) === undefined) {
      const reqHost = item.botRequest.hostId;
      if (this.onOpenBot === undefined || reqHost.length === 0) return '';
      if (this.store.hostById(reqHost) === undefined) return s.detailOpenBot;
      return this.canOpenBotOnHost(reqHost, item.botRequest.botId) ? s.detailOpenBot : '';
    }
    if (item.kind === 'message' && item.inboxItem?.routineId) return needWords(this.lang).openRoutine;
    if (item.kind === 'message' && item.inboxItem?.taskId !== undefined) return s.detailOpenTask;
    return s.detailOpenSession;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Top bar with queue progress counter & up/down steppers
        this.DetailTopBar();

        ForEach(
          this.pendingNote !== null ? [this.pendingNote] : [],
          (pending: PendingOverviewNote) => {
            this.PendingNoteBanner(pending);
          },
          (pending: PendingOverviewNote): string =>
            `${pending.permissionRequestId}\n${pending.pendingRequestId ?? ''}\n${pending.pendingItemId ?? ''}\n${pending.failureDetail}\n${this.lang}\n${this.retryingNote ? '1' : '0'}\n${this.submitting ? '1' : '0'}`,
        );

        if (this.view.item === undefined) {
          this.EmptyStage();
        } else {
          Stack({ alignContent: Alignment.Bottom }) {
            // A builder keeps the item it was called with. The key draws the text and the buttons
            // anew, together, for every other item and whenever this one changes.
            ForEach(
              this.stageItems(),
              (item: UnifiedReviewItem) => { this.Stage(item); },
              (item: UnifiedReviewItem): string => `${this.redraws}/${reviewItemRevision(item, this.lang)}`,
            );
          }
          .width('100%')
          .layoutWeight(1);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.approvalPalette().app);

      // Half-screen native bindSheet context preview (`Changes diff` / `Artifacts` / `Recent thread`)
      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.contextSheetOpen, this.ContextSheetBuilder(), {
          height: SheetSize.MEDIUM,
          dragBar: true,
          backgroundColor: this.palette.card,
          showClose: false,
        });

      // Full-screen decision compare modal when triggered from a blocking decision card
      if (this.compareDecision !== null) {
        DecisionCompareSheet({
          store: this.store,
          entry: this.compareDecision,
          initialOptionId: this.compareInitialOptionId,
          hostId: this.compareHostId,
          fullSessionId: this.compareSessionId,
          palette: this.approvalPalette(),
          lang: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          check: this.compareCheck,
          pendingRead: this.compareRead,
          onDismiss: (): void => { this.compareDecision = null; },
        });
      }
    }
    .width('100%')
    .height('100%');
  }

  // Keep at least 120 vp for reading after the buttons wrap and the navigation bar takes its space.
  private scrollActions(): boolean {
    // Keyboard resize must not move the focused input to a different parent.
    return this.scrollWhileFocused ?? (this.stageHeight > 0 && this.stageHeight - this.dockHeight < 120);
  }

  @Builder
  private Stage(item: UnifiedReviewItem) {
    Stack({ alignContent: Alignment.Bottom }) {
      this.DetailStageScroll(item);

      if (this.showsUnifiedBottomDock(item) && !this.scrollActions()) {
        this.StickyActionDock(item);
      }
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_before: Area, now: Area): void => {
      const height = Number(now.height);
      if (height > 0 && Math.abs(height - this.stageHeight) >= 1) this.stageHeight = height;
    });
  }

  @Builder
  private ContextSheetBuilder() {
    OverviewContextSheet({
      store: this.store,
      initialTab: this.contextSheetTab,
      hostId: this.contextSheetItem?.hostId ?? '',
      sessionId: this.contextSheetItem !== undefined ? (reviewItemFullSessionId(this.contextSheetItem) ?? '') : '',
      projectPath: this.contextSheetItem !== undefined ? reviewItemProjectPath(this.contextSheetItem) : '',
      inlineDiff: this.contextSheetItem !== undefined ? this.inlineDiffOf(this.contextSheetItem) : undefined,
      artifacts: this.contextSheetItem !== undefined ? reviewItemArtifacts(this.contextSheetItem, this.store) : [],
      palette: this.palette,
      lang: this.lang,
      textSizeIndex: this.textStep(),
      isDark: this.isDark,
      onClose: (): void => { this.contextSheetOpen = false; },
      onOpenArtifact: (hId: string, artId: string, title: string, version: number): void => {
        if (this.onOpenDocument !== undefined) {
          this.onOpenDocument(hId, artId, title, version);
        }
      },
      onOpenArtifactLink: (rawUrl: string): void => {
        if (this.onOpenArtifactLink !== undefined) {
          this.onOpenArtifactLink(rawUrl, this.contextSheetItem?.hostId ?? this.hostId);
        }
      },
      onOpenSession: (sid: string): void => this.openSessionChecked(sid),
    });
  }

  /** The item shown, as the one entry of the stage's list. */
  private stageItems(): UnifiedReviewItem[] {
    return this.view.item === undefined ? [] : [this.view.item];
  }

  private canStep(): boolean {
    return this.view.count > (this.view.item === undefined ? 0 : 1);
  }

  private showsUnifiedBottomDock(item: UnifiedReviewItem): boolean {
    if (item.kind === 'message') return item.inboxItem?.status === 'open' || !!item.inboxItem?.sessionId;
    if (item.kind === 'bot_delivery') return true;
    return this.isPlainPermission(item) || this.isPlanApproval(item);
  }

  private senderOptions(): PopEntry[] {
    const thread = this.senderThread();
    if (!thread || !this.visitCurrent()) return [];
    const words = needWords(this.lang);
    const act = (action: string): void => {
      if (!this.closed && this.visitCurrent() && this.senderThread()?.id === thread.id && !this.submitting) {
        this.onThreadAction(thread, action);
      }
    };
    const entries: PopEntry[] = [PopEntry.row(words.markUnread, '', () => act('unread'))];
    if (thread.supportsSenderActions) {
      entries.push(PopEntry.row(thread.isMuted ? words.unmute : words.mute, '',
        () => act(thread.isMuted ? 'unmute' : 'mute')));
      entries.push(PopEntry.row(words.remove, '', () => act('remove')).dangerous());
    }
    return entries;
  }

  @Builder
  private SenderMenu() {
    PopMenu({ entries: (): PopEntry[] => this.senderOptions(), palette: this.approvalPalette(),
      textSizeIndex: this.textStep(), isDark: this.isDark, reduceMotion: this.store.reduceMotion });
  }

  @Builder
  private PagerActions() {
    Row({ space: 4 }) {
      if (!this.embedded) {
        Stack({ alignContent: Alignment.Center }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(44)
        .height(44)
        .borderRadius(22)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onBack());
      }

      if (this.view.count > 0) {
        Row({ space: 2 }) {
          Text(`${this.view.item === undefined ? '–' : this.view.index + 1} / ${this.view.count}`)
            .fontSize(scaledFont(13, this.textStep()))
            .fontFamily(MONO_FONT_FAMILY)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'chevron-up',
              iconSize: 15,
              tint: this.canStep() ? this.palette.ink : this.palette.faint,
            });
          }
          .width(44)
          .height(44)
          .borderRadius(22)
          .backgroundColor(this.palette.subtle)
          .enabled(this.canStep())
          .onClick((): void => this.stepQueue(-1));

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'chevron-down',
              iconSize: 15,
              tint: this.canStep() ? this.palette.ink : this.palette.faint,
            });
          }
          .width(44)
          .height(44)
          .borderRadius(22)
          .backgroundColor(this.palette.subtle)
          .enabled(this.canStep())
          .onClick((): void => this.stepQueue(1));
        }
        .alignItems(VerticalAlign.Center);
      }
    }
  }

  @Builder
  private SourceActions() {
    Row({ space: 4 }) {
      if (this.view.item !== undefined && this.openSourceLabel(this.view.item).length > 0) {
        Row({ space: 4 }) {
          Text(this.openSourceLabel(this.view.item))
            .flexShrink(1)
            .fontSize(scaledFont(12.5, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
          YuyuIcon({ icon: 'external', iconSize: 12, tint: this.palette.control });
        }
        .constraintSize({ minHeight: 44 }).flexShrink(1)
        .padding({ left: 8, right: 8, top: 6, bottom: 6 })
        .borderRadius(999)
        .backgroundColor(this.palette.controlTint)
        .onClick((): void => { if (this.view.item !== undefined) this.openItemSource(this.view.item); });
      }
      if (this.view.item?.kind === 'message' && this.store.isHostConnected(this.hostId)) {
        Stack() {
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
        }
        .width(44).height(44).borderRadius(22).backgroundColor(this.palette.subtle)
        .accessibilityText(stringsFor(this.lang).ovMore).accessibilityRole(AccessibilityRoleType.BUTTON)
        .bindMenu(this.SenderMenu(), popMenuOptions(this.palette));
      }
    }
  }

  @Builder
  private DetailTopBar() {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
      this.PagerActions();
      this.SourceActions();
    }
    .width('100%')
    .padding({
      left: 16,
      right: 16,
      top: this.embedded ? 10 : (this.topInset + 8),
      bottom: 10,
    })
    .backgroundColor(this.palette.app)
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle });
  }

  @Builder
  private PendingNoteBanner(pending: PendingOverviewNote) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
        Column({ space: 2 }) {
          Text(this.pendingNoteHeading(pending.failureKind))
            .fontSize(scaledFont(13, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          if (pending.failureDetail.length > 0) {
            Text(pending.failureDetail)
              .fontSize(scaledFont(12, this.textStep()))
              .lineHeight(scaledFont(17, this.textStep()))
              .fontColor(this.palette.ink2);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      Row({ space: 8 }) {
        Blank();
        Text(overviewNoteStrings(this.lang).dismiss)
          .fontSize(scaledFont(12, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => this.dismissPendingNote());

        Text(overviewNoteStrings(this.lang).sendNote)
          .fontSize(scaledFont(12, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.dangerBorder })
          .enabled(!this.retryingNote && !this.submitting)
          .opacity(this.retryingNote || this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.retryPendingNote(); });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .backgroundColor(this.palette.dangerTint)
    .border({ width: { bottom: 0.5 }, color: this.palette.dangerBorder })
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private EmptyStage() {
    Column({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'check-circle', iconSize: 24, tint: this.palette.ok });
      }
      .width(46)
      .height(46)
      .borderRadius(23)
      .backgroundColor(this.palette.successTint);

      Text(this.view.gone && this.view.count > 0
        ? overviewStrings(this.lang).detailItemGone : overviewStrings(this.lang).queueCaughtUpTitle)
        .fontSize(scaledFont(16, this.textStep()))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);

      if (this.view.gone && this.view.count > 0) {
        Text(overviewStrings(this.lang).detailItemGoneNext)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
          .padding({ left: 18, right: 18, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.control)
          .margin({ top: 4 })
          .onClick((): void => this.stepQueue(1));
      } else {
        Text(overviewStrings(this.lang).queueEmptyNoSelection)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
      }
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .padding(24);
  }

  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------

  @Builder
  private DetailStageScroll(item: UnifiedReviewItem) {
    Scroll() {
      Column() {
        Column({ space: 16 }) {
          this.StageHeader(item);
          this.ContextChipsRow(item);
          Divider().color(this.palette.lineSubtle);

          Column() {
            if (item.kind === 'blocking' && item.needItem !== undefined) {
              this.BlockingBody(item, item.needItem);
            } else if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
              this.BotDeliveryBody(item.botRequest);
            } else if (item.kind === 'message' && item.inboxItem !== undefined) {
              this.AgentInboxBody(item, item.inboxItem);
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .enabled(!this.answersWait)
          .opacity(this.answersWait && !this.showsUnifiedBottomDock(item) ? ANSWER_WAIT_OPACITY : 1);
        }
        .width('100%')
        .constraintSize({ maxWidth: 680 })
        .padding({
          left: 18,
          right: 18,
          top: 16,
          bottom: this.showsUnifiedBottomDock(item) ? (this.scrollActions() ? 16 : this.dockHeight + 16) : this.bottomInset + 32,
        })
        .alignItems(HorizontalAlign.Start);
        if (this.showsUnifiedBottomDock(item) && this.scrollActions()) {
          this.StickyActionDock(item);
        }
      }
      .width('100%');
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private StageHeader(item: UnifiedReviewItem) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(reviewItemTagLabel(item, this.lang))
          .fontSize(scaledFont(11.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink)
          .padding({ left: 9, right: 9, top: 3, bottom: 3 })
          .borderRadius(999)
          .backgroundColor(this.toneBg(reviewItemTone(item)));

        if (item.deferred) {
          Text(overviewStrings(this.lang).tagDeferred)
            .fontSize(scaledFont(11, this.textStep()))
            .fontColor(this.approvalPalette().ink3)
            .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
            .borderRadius(999)
            .backgroundColor(this.approvalPalette().subtle);
        }

        Blank();

        Text(formatWaitingDuration(item.askedAt, Date.now(), this.lang === 'zh-CN'))
          .fontSize(scaledFont(12, this.textStep()))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.approvalPalette().ink3);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (item.kind === 'message' && containsArtifactLink(reviewItemTitle(item, this.lang))) {
        Stack() {
          ReviewItemTitle({
            title: '',
            itemId: this.desk.idOf(item),
            palette: this.approvalPalette(),
            textSizeIndex: this.textStep(),
            lines: 1,
            drawn: this.drawn,
          })
            .width(0)
            .height(0)
            .visibility(Visibility.None);
          MarkdownText({
            blocks: parseMarkdown(reviewItemTitle(item, this.lang)),
            palette: this.approvalPalette(),
            language: this.lang,
            textSizeIndex: this.textStep(),
            isDark: this.isDark,
            onOpenArtifactLink: (rawUrl: string): void => {
              if (this.onOpenArtifactLink !== undefined) {
                this.onOpenArtifactLink(rawUrl, item.hostId);
              }
            },
          });
        }
        .width('100%')
        .alignContent(Alignment.TopStart)
        .opacity(this.titleOpacity);
      } else {
        ReviewItemTitle({
          title: reviewItemTitle(item, this.lang),
          itemId: this.desk.idOf(item),
          palette: this.approvalPalette(),
          textSizeIndex: this.textStep(),
          // The whole command stands in the body.
          lines: reviewItemIsMonoTitle(item, this.lang) ? 3 : 1000,
          drawn: this.drawn,
        }).opacity(this.titleOpacity);
      }

      if (reviewItemSubtitle(item, this.store.hosts.length > 1).length > 0) {
        Text(reviewItemSubtitle(item, this.store.hosts.length > 1))
          .fontSize(scaledFont(13, this.textStep()))
          .fontColor(this.approvalPalette().ink3);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private ContextChipsRow(item: UnifiedReviewItem) {
    Scroll() {
      Row({ space: 8 }) {
        // Diff chip
        if (this.inlineDiffOf(item) !== undefined || reviewItemProjectPath(item).length > 0) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'git-compare', iconSize: 13, tint: this.palette.ink2 });
            Text(
              item.kind === 'bot_delivery' && item.botRequest?.delivery?.files !== undefined
                ? fmtOverviewCount(overviewStrings(this.lang).ctxDiffFiles, item.botRequest.delivery.files)
                : overviewStrings(this.lang).ctxDiff
            )
              .fontSize(scaledFont(12.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => this.openContextSheet('diff'));
        }

        // Artifacts chip
        if (reviewItemArtifacts(item, this.store).length > 0) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'doc', iconSize: 13, tint: this.palette.control });
            Text(this.artifactsLabel(reviewItemArtifacts(item, this.store)))
              .fontSize(scaledFont(12.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .maxLines(1)
              .constraintSize({ maxWidth: 190 })
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .borderRadius(999)
          .backgroundColor(this.palette.controlTint)
          .border({ width: 0.5, color: this.palette.lineSubtle })
          .onClick((): void => this.openContextSheet('artifact'));
        }

        // Recent thread chip
        if (reviewItemFullSessionId(item) !== undefined) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'chat', iconSize: 13, tint: this.palette.ink2 });
            Text(overviewStrings(this.lang).ctxThread)
              .fontSize(scaledFont(12.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .borderRadius(999)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => this.openContextSheet('thread'));
        }
      }
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%');
  }

  // -------------------------------------------------------------------------
  // Blocking Request Body
  // -------------------------------------------------------------------------

  @Builder
  private BlockingBody(item: UnifiedReviewItem, need: NeedItem) {
    this.BlockingRequestView(item, need, need.request);
  }

  @Builder
  private BlockingRequestView(item: UnifiedReviewItem, need: NeedItem, req: OpenRequest | undefined) {
    if (!req && need.task && this.taskCard && this.store.taskViewFor(need.hostId, need.task.id)) {
      this.taskCard(need, this.store.taskViewFor(need.hostId, need.task.id)!);
    } else if (req !== undefined && req.kind === 'permission' && req.entry?.permission !== undefined) {
      this.PlainPermissionBody(item, need, req.entry.permission);
    } else if (req !== undefined && req.kind === 'plan' && req.entry?.permission?.plan !== undefined) {
      this.PlanBody(item, req.entry.permission);
    } else if (req !== undefined && !req.answeredInline && need.sessionId !== undefined) {
      RequestDock({
        store: this.store,
        linkVisible: this.linkPage(),
        sessionId: need.sessionId,
        hostId: need.hostId,
        hostName: need.hostName,
        agentName: need.session?.agentName ?? '',
        folder: need.folder,
        isBotWork: need.kind === 'bot_work',
        requests: [req],
        online: need.hostOnline,
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textStep(),
        isDark: this.isDark,
        hideReplyInstead: true,
        inSheet: true,
        onOpenRequest: (): void => { if (need.sessionId !== undefined) this.openSessionChecked(need.sessionId); },
        pendingRead: () => this.pendingRead(item),
        check: this.checkFor(item),
        onAnswered: (): void => {
          if (!this.store.isCurrentOverviewResolution(item)) return;
          this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
          this.store.recordOverviewResolved({
            key: permissionAnswerKey(need.sessionId, req) ?? item.key,
            hostId: item.hostId,
            resolutionScope: item.resolutionScope,
            hostName: item.hostName,
            title: reviewItemTitle(item, this.lang),
            answerLabel: overviewStrings(this.lang).detailAnsweredDone,
            declined: false,
            at: Date.now(),
            sessionId: need.sessionId,
            agentId: need.session?.agentId,
            agentName: need.session?.agentName,
            botId: need.botId,
            projectName: need.projectName,
          });
          this.advanceAfterResolve(item.key);
        },
        onOpenDecisionCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
          this.compareCheck = this.checkFor(item);
          this.compareRead = () => this.pendingRead(item);
          this.compareDecision = decEntry;
          this.compareInitialOptionId = selectedOptionId;
          this.compareHostId = need.hostId;
          this.compareSessionId = need.sessionId ?? '';
        },
        onOpenArtifactLink: (rawUrl: string): void => {
          if (this.onOpenArtifactLink !== undefined) {
            this.onOpenArtifactLink(rawUrl, need.hostId);
          }
        },
      });
    } else if (req !== undefined && req.kind === 'questions' && req.entry?.question !== undefined && need.sessionId !== undefined) {
      if (this.questionDraftKey !== undefined) {
        QuestionCard({
          question: req.entry.question,
          draft: this.questionDraft(item),
          agentId: need.session?.agentId ?? '',
          agentName: need.session?.agentName ?? '',
          palette: this.approvalPalette(),
          strings: stringsFor(this.lang),
          textSizeIndex: this.textStep(),
          online: need.hostOnline,
          isDark: this.isDark,
          onSubmit: (requestId: string, answers: QuestionAnswer[]): Promise<void> =>
            this.answerOnCard(item, async (check: AnswerCheck): Promise<boolean> => {
              const key = this.questionDraftKey;
              const submitted = key ? this.store.inboxNotes.get(key) : undefined;
              const question = JSON.stringify(req.entry?.question);
              const outcome = await this.store.submitQuestion(need.sessionId!, requestId, answers, check);
              if (!this.store.isCurrentOverviewResolution(item) || !this.acceptCardAnswer(outcome)) return false;
              if (key && submitted && this.store.inboxNotes.get(key) === submitted &&
                answers.find(answer => answer.question === 0)?.text?.trim() === submitted.text.trim()) {
                this.store.inboxNotes.delete(key);
              }
              // The list may gain a sibling while the same entry may also receive a different prompt.
              const live = this.store.pendingAsksBySession[need.sessionId!];
              if (live && !live.loading && live.requests.some(row => row.id === req.id &&
                row.entry?.question?.requestId === requestId && JSON.stringify(row.entry?.question) === question)) {
                this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
              }
              return true;
            }),
        });
      }
    } else if (req !== undefined && req.kind === 'mcp_ask' && req.entry?.permission !== undefined && need.sessionId !== undefined) {
      ElicitationCard({
        request: req.entry.permission,
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textStep(),
        online: need.hostOnline,
        isDark: this.isDark,
        onSubmitForm: (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> =>
          this.answerOnCard(item, async (check: AnswerCheck): Promise<boolean> => {
            const original = this.store.pendingAsksBySession[need.sessionId!];
            const outcome = await this.store.submitElicitationForm(need.sessionId!, requestId, values, check);
            if (!this.acceptCardAnswer(outcome)) return false;
            this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id, requestId, original);
            return true;
          }),
        linkApproval: (): LinkApproval => {
          const original = this.store.pendingAsksBySession[need.sessionId!];
          return { store: this.store, sessionId: need.sessionId!, visible: this.linkPage(), check: this.checkFor(item),
            pendingRead: () => this.pendingRead(item),
            current: (): boolean => !this.closed && this.hostForeground && !this.answersWait && !this.submitting &&
              this.desk.maySend(item, this.drawn.id, req.entry!.permission!.requestId) &&
              this.store.isCurrentOverviewResolution(item),
            finish: (): void => {
              this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id, req.entry!.permission!.requestId, original);
              if (!this.queueItems().some(row => row.key === item.key)) this.advanceAfterResolve(item.key);
            } };
        },
        onRespondOption: (requestId: string, optionId: string): Promise<void> =>
          this.answerOnCard(item, async (check: AnswerCheck): Promise<boolean> => {
            const original = this.store.pendingAsksBySession[need.sessionId!];
            const result = await this.store.resolvePermissionOutcome(need.sessionId!, requestId, optionId, undefined, check);
            if (result.status === 'failed') {
              this.store.showToast(result.error || yuyuUiCopy(this.lang).requestFailed, '', undefined, 'alert');
              return false;
            }
            this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id, requestId, original);
            return result.status === 'answered' || result.status === 'already_answered';
          }),
      });
    } else if (req !== undefined && req.kind === 'bot_channel_reply' && req.entry?.botChannelReply !== undefined) {
      BotChannelReplyCard({
        store: this.store,
        hostId: need.hostId,
        entry: req.entry.botChannelReply,
        pendingRead: () => this.pendingRead(item),
        online: need.hostOnline,
        palette: this.approvalPalette(),
        lang: this.lang,
        isDark: this.isDark,
        check: this.checkFor(item),
        onAnswered: (): void => this.advanceAfterResolve(item.key),
      });
    } else if (req !== undefined && req.kind === 'bot_work_request' && req.entry?.botWorkRequest !== undefined &&
      need.sessionId !== undefined) {
      if (this.questionDraftKey !== undefined) {
        BotWorkRequestCard({
          store: this.store,
          questionDraft: this.questionDraft(item),
          linkVisible: this.linkPage(),
          onOpenArtifactLink: this.onOpenArtifactLink,
          hostId: need.hostId,
          sessionId: need.sessionId,
          entry: req.entry.botWorkRequest,
          pendingRead: () => this.pendingRead(item),
          palette: this.approvalPalette(),
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => this.openSessionChecked(fid),
          check: this.checkFor(item),
          onAnswered: (): void => this.advanceAfterResolve(item.key),
        });
      }
    } else if (req !== undefined && req.kind === 'genui' && req.entry?.genUi !== undefined && need.sessionId !== undefined) {
      GenUiCard({
        store: this.store,
        hostId: need.hostId,
        sessionId: need.sessionId!,
        entry: req.entry.genUi,
        readLiveEntry: (sessionId: string, entryId: string): GenUiEntry | undefined =>
          this.store.pendingAsksBySession[sessionId]?.requests.find((r: OpenRequest): boolean =>
            r.kind === 'genui' && r.entry?.genUi?.id === entryId)?.entry?.genUi,
        onOpenArtifactLink: this.onOpenArtifactLink !== undefined && need.hostId.length > 0
          ? (url: string): void => this.onOpenArtifactLink?.(url, need.hostId) : undefined,
        online: need.hostOnline,
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textStep(),
        isDark: this.isDark,
        onSaveState: (entryId: string, state: GenUiStateMap): Promise<boolean> =>
          this.store.genUiSaveState(need.sessionId!, entryId, state),
        onSubmitAction: async (
          entryId: string,
          action: string,
          state: GenUiStateMap,
          label?: string,
          summary?: string,
        ): Promise<boolean> => {
          let sent = false;
          await this.answerOnCard(item, async (check: AnswerCheck): Promise<boolean> => {
            const outcome = await sendAnswer(entryId, check, (): Promise<AnswerOutcome> =>
              this.store.genUiSubmit(need.sessionId!, entryId, action, state, label, summary));
            const leave = this.acceptCardAnswer(outcome);
            sent = leave || outcome?.gone === true;
            return leave;
          });
          return sent;
        },
        onDismiss: async (entryId: string): Promise<boolean> => {
          let sent = false;
          await this.answerOnCard(item, async (check: AnswerCheck): Promise<boolean> => {
            const outcome = await sendAnswer(entryId, check, (): Promise<AnswerOutcome> =>
              this.store.genUiDismiss(need.sessionId!, entryId));
            const leave = this.acceptCardAnswer(outcome);
            sent = leave || outcome?.gone === true;
            return leave;
          });
          return sent;
        },
        onPromote: (entryId: string): Promise<string | undefined> =>
          this.store.genUiPromote(need.sessionId!, entryId),
      });
    } else {
      Column({ space: 10 }) {
        Text(need.title)
          .fontSize(scaledFont(14.5, this.textStep()))
          .lineHeight(scaledFont(21, this.textStep()))
          .fontColor(this.approvalPalette().ink2);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private LastAgentMessage(item: UnifiedReviewItem) {
    if (this.lastAgentMsgOf(item).length > 0) {
      if (this.hasRichLink(this.lastAgentMsgOf(item))) {
        MarkdownText({
          blocks: parseMarkdown(this.lastAgentMsgOf(item)),
          palette: this.approvalPalette(),
          language: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          threadRefs: this.threadRefs,
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) {
              this.onOpenArtifactLink(rawUrl, item.hostId);
            }
          },
        });
      } else {
        Text(this.lastAgentMsgOf(item))
          .fontSize(scaledFont(14, this.textStep()))
          .lineHeight(scaledFont(20.5, this.textStep()))
          .fontColor(this.approvalPalette().prose);
      }
    }
  }

  @Builder
  private PermissionFacts(need: NeedItem, perm: PermissionRequest) {
    // Command / target facts
    Column({ space: 8 }) {
      PermissionTargetBox({
        request: perm,
        folder: need.folder,
        open: this.targetOpen(perm),
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textStep(),
        onOpenChange: (open: boolean): void => this.setTargetOpen(perm, open),
      });
      if (need.folder.length > 0) {
        this.FactRow(overviewStrings(this.lang).detailFactDirectory, need.folder, true);
      }
      if (showsAskedAccess(perm, this.lang)) {
        AskedAccessRows({
          permission: perm,
          palette: this.approvalPalette(),
          lang: this.lang,
          textSizeIndex: this.textStep(),
          expanded: this.accessOpen(perm),
          onExpandedChange: (open: boolean): void => {
            if (open && !this.accessOpen(perm)) this.pause.reveal();
            this.accessOpenedKey = open ? permissionOpenKey(perm) : '';
          },
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PermissionNotice(perm: PermissionRequest, need?: NeedItem) {
    if ((perm.clippedDetails?.length ?? 0) > 0 ||
      (need && this.needsReview(perm) && this.allowStep(perm, need.folder, need) === 'open')) {
      Text((perm.clippedDetails?.length ?? 0) > 0 ? needWords(this.lang).clipped : needWords(this.lang).reviewFirst)
        .fontSize(scaledFont(14, this.textStep())).fontColor(this.approvalPalette().ink)
        .padding(12).borderRadius(12).backgroundColor(this.approvalPalette().dangerTint);
    }
  }

  @Builder
  private PlainPermissionBody(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    Column({ space: 14 }) {
      this.PermissionNotice(perm, need);
      if (permissionRiskOf(perm) === 'destructive') {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.approvalPalette().dangerStrong });
          Column({ space: 3 }) {
            Text(overviewStrings(this.lang).detailDestructiveTitle)
              .fontSize(scaledFont(13.5, this.textStep()))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.approvalPalette().ink);
            Text(overviewStrings(this.lang).detailDestructiveBody)
              .fontSize(scaledFont(12.5, this.textStep()))
              .lineHeight(scaledFont(18, this.textStep()))
              .fontColor(this.approvalPalette().ink);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.approvalPalette().dangerTint)
        .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
        .alignItems(VerticalAlign.Top);
      }

      if (asksForAccess(perm) || perm.toolKind === 'execute') {
        // The answers stay in view below, so what they would allow comes before a long message.
        this.PermissionFacts(need, perm);
        this.LastAgentMessage(item);
      } else {
        this.LastAgentMessage(item);
        this.PermissionFacts(need, perm);
      }

      if (permissionDiffs(perm).length > 0) {
        Column({ space: 8 }) {
          if (permissionDiffs(perm).length > 1) {
            Text(formatFileCount(permissionDiffs(perm).length, this.lang))
              .fontSize(scaledFont(12.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink2);
          }
          if (this.hasHiddenDiff(perm)) {
            Column() {
              DiffBlock({
                diff: permissionDiffs(perm)[0],
                palette: this.approvalPalette(),
                textSizeIndex: this.textStep(),
                language: this.lang,
              });
            }
            .width('100%')
            .constraintSize({ maxHeight: 190 })
            .clip(true);

            Text(requestStrings(this.lang).showFullDiff)
              .fontSize(scaledFont(13.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().control)
              .padding({ top: 2, bottom: 2 })
              .onClick((): void => { this.diffOpenedKey = permissionOpenKey(perm); this.pause.reveal(); });
          } else {
            ForEach(permissionDiffs(perm), (diff: DiffFile, idx: number) => {
              DiffBlock({
                diff,
                palette: this.approvalPalette(),
                textSizeIndex: this.textStep(),
                language: this.lang,
              });
            }, (diff: DiffFile, idx: number): string => `ov-diff-${diff.path}:${idx}`);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PlanBody(item: UnifiedReviewItem, perm: PermissionRequest) {
    Column({ space: 12 }) {
      this.PermissionNotice(perm);
      if (perm.plan !== undefined && perm.plan.markdown.trim().length > 0) {
        MarkdownText({
          blocks: parseMarkdown(perm.plan.markdown),
          palette: this.approvalPalette(),
          language: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          threadRefs: this.threadRefs,
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) {
              this.onOpenArtifactLink(rawUrl, item.hostId);
            }
          },
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  // -------------------------------------------------------------------------
  // Bot Worktree Pending Delivery Body
  // -------------------------------------------------------------------------

  private botDeliveryLeadText(req: BotRequest): string {
    const s = overviewStrings(this.lang);
    const stopped = req.delivery !== undefined ? botDeliveryStoppedKind(req.delivery) : null;
    if (stopped === 'merge') return s.detailBotDeliveryMergeStopped;
    if (stopped === 'pr') return s.detailBotDeliveryPrStopped;
    if (stopped === 'steps') {
      return s.detailBotDeliveryStuck.replace('{project}', req.projectName || basenameOfFolder(req.projectPath ?? ''));
    }
    return req.delivery?.held === true ? s.detailBotDeliveryHeld : s.detailBotDeliveryNoRule;
  }

  private botDeliveryStatsText(req: BotRequest): string {
    const d = req.delivery;
    if (d === undefined) return '';
    const parts: string[] = [];
    if (d.files !== undefined) {
      parts.push(fmtOverviewCount(overviewStrings(this.lang).detailBotDeliveryFiles, d.files));
    }
    if (d.added !== undefined || d.removed !== undefined) {
      parts.push(`+${d.added ?? 0} / −${d.removed ?? 0}`);
    }
    return parts.join(' · ');
  }

  @Builder
  private BotDeliveryBody(req: BotRequest) {
    Column({ space: 14 }) {
      if (req.delivery !== undefined) {
        Text(this.botDeliveryLeadText(req))
          .fontSize(scaledFont(14, this.textStep()))
          .lineHeight(scaledFont(20.5, this.textStep()))
          .fontColor(this.approvalPalette().prose);

        // Structured facts
        Column({ space: 0 }) {
          if (req.delivery.base !== undefined && req.delivery.base.length > 0) {
            this.FactRow(overviewStrings(this.lang).detailBotDeliveryBase, req.delivery.base, true);
          }
          if (req.delivery.files !== undefined || req.delivery.added !== undefined || req.delivery.removed !== undefined) {
            this.FactRow(overviewStrings(this.lang).detailBotDeliveryStats, this.botDeliveryStatsText(req), true);
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .borderRadius(12)
        .backgroundColor(this.approvalPalette().subtle)
        .border({ width: 0.5, color: this.approvalPalette().lineSubtle });

        // Verification checks list
        if (req.delivery.checks.length > 0) {
          Column({ space: 6 }) {
            Text(overviewStrings(this.lang).detailBotDeliveryChecks)
              .fontSize(scaledFont(12, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink3);

            ForEach(
              req.delivery.checks,
              (chk: BotDeliveryCheck) => {
                Row({ space: 8 }) {
                  YuyuIcon({
                    icon: chk.ok ? 'check-circle' : 'x-circle',
                    iconSize: 14,
                    tint: chk.ok ? this.approvalPalette().ok : this.approvalPalette().danger,
                  });
                  Text(chk.count !== undefined ? `${chk.name} (${chk.count})` : chk.name)
                    .fontSize(scaledFont(13, this.textStep()))
                    .fontColor(this.approvalPalette().ink);
                }
                .alignItems(VerticalAlign.Center);
              },
              (chk: BotDeliveryCheck): string => `${chk.name}:${chk.ok}`,
            );
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  // -------------------------------------------------------------------------
  // Non-Blocking `agentInbox` Body (`hand_off` / `default_chosen` / `report` / `failed`)
  // -------------------------------------------------------------------------

  private replies(item: UnifiedReviewItem, msg: AgentInboxItem): string[] {
    const answer = msg.done?.answer;
    const replies: string[] = [];
    if (answer && typeof answer !== 'string') {
      const selected = msg.options?.find(option => option.id === answer.option);
      const text = answer.text?.trim() || selected?.title || answer.option;
      if (text) replies.push(text);
    }
    const key = item.hostId + '/' + msg.id + '/' + msg.createdAt;
    for (const text of this.store.inboxReplies.get(key) ?? []) {
      if (replies[replies.length - 1] !== text) replies.push(text);
    }
    return replies;
  }

  private archived(item: UnifiedReviewItem, msg: AgentInboxItem): boolean {
    const id = reviewItemFullSessionId(item);
    return !!id && isInboxSessionArchived(this.store.findSession(id), msg);
  }

  private attachments(item: UnifiedReviewItem, msg: AgentInboxItem): ResolvedInboxAttachment[] {
    const id = reviewItemFullSessionId(item);
    return resolveInboxAttachments(msg, id ? this.store.findSession(id) : undefined, !!id);
  }

  private openAttachment(item: UnifiedReviewItem, attachment: ResolvedInboxAttachment): void {
    if (this.closed || !this.pageVisible || !this.visitCurrent(true) || !this.store.isCurrentOverviewResolution(item)) return;
    if (attachment.url) this.handleItemUrl(attachment.url, item.hostId);
    else if (attachment.artifact) {
      const art = attachment.artifact;
      this.onOpenDocument?.(item.hostId, art.id, art.title, art.version);
    } else if (attachment.opensSession) {
      const sessionId = reviewItemFullSessionId(item);
      if (sessionId) this.openSessionChecked(sessionId);
    }
  }

  @Builder
  private AgentInboxBody(item: UnifiedReviewItem, msg: AgentInboxItem) {
    Column({ space: 14 }) {
      if (msg.finished) {
        Text(needWords(this.lang).steps.replace('{n}', String(msg.finished.steps)) + ' · ' +
          formatDurationShort(msg.finished.durationMs, this.lang === 'zh-CN'))
          .fontColor(this.approvalPalette().ink2).fontSize(scaledFont(13, this.textStep()));
      }
      if (msg.notDone) this.FactRow(needWords(this.lang).notDone, msg.notDone, false);
      if (this.archived(item, msg)) {
        Text(needWords(this.lang).archived + ' · ' + needWords(this.lang).restored)
          .fontColor(this.approvalPalette().ink).fontSize(scaledFont(13, this.textStep()));
      }
      if (msg.done?.label && typeof msg.done.answer === 'string') {
        this.FactRow(needWords(this.lang).sent, msg.done.label, false);
      }
      if (msg.status === 'open' && msg.kind === 'default_chosen') {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'info', iconSize: 15, tint: this.approvalPalette().info });
          Text(overviewStrings(this.lang).detailDefaultChosenHint)
            .fontSize(scaledFont(13, this.textStep()))
            .lineHeight(scaledFont(18.5, this.textStep()))
            .fontColor(this.approvalPalette().ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(11)
        .borderRadius(12)
        .backgroundColor(this.approvalPalette().infoTint)
        .alignItems(VerticalAlign.Top);
      }

      if (msg.context !== undefined && msg.context.trim().length > 0) {
        MarkdownText({
          blocks: parseMarkdown(msg.context),
          palette: this.approvalPalette(),
          language: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          threadRefs: this.threadRefs,
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) {
              this.onOpenArtifactLink(rawUrl, item.hostId);
            }
          },
        });
      }

      // Selectable options list
      if (msg.status === 'open' && msg.options !== undefined && msg.options.length > 0) {
        Column({ space: 8 }) {
          ForEach(
            msg.options,
            (opt: AgentInboxOption) => {
              this.InboxOptionCard(item, opt);
            },
            (opt: AgentInboxOption): string => `${opt.id}:${this.selectedOptionId === opt.id}`,
          );
        }
        .width('100%');
      }

      ForEach(this.attachments(item, msg), (entry: ResolvedInboxAttachment) => {
        Row({ space: 8 }) {
          this.FactRow(entry.title, entry.state ?? entry.subtitle ?? '', entry.mono === true);
          if (entry.url || entry.artifact || entry.opensSession) {
            YuyuIcon({ icon: 'external', iconSize: 13, tint: this.approvalPalette().control });
          }
        }.width('100%').padding(10).borderRadius(12)
          .backgroundColor(this.approvalPalette().subtle)
          .onClick(() => this.openAttachment(item, entry));
      }, (entry: ResolvedInboxAttachment): string => JSON.stringify(entry));

      ForEach(this.replies(item, msg), (text: string) => {
        Text(text).fontColor(this.approvalPalette().ink).fontSize(scaledFont(15, this.textStep()))
          .padding(12).borderRadius(14).backgroundColor(this.approvalPalette().controlTint)
          .alignSelf(ItemAlign.End);
      }, (text: string, index: number): string => index + '/' + text);

      if (this.view.count > 1) {
        Text(needWords(this.lang).earlier).fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink).fontSize(scaledFont(14, this.textStep()));
        ForEach(this.queueItems().filter(row => row.key !== item.key), (row: UnifiedReviewItem) => {
          Text(row.inboxItem?.title ?? '').width('100%').padding(10).borderRadius(10)
            .backgroundColor(this.approvalPalette().subtle).fontColor(this.approvalPalette().ink)
            .onClick((): void => { if (!this.submitting && this.visitCurrent(true)) this.onSelectKey?.(row.key); });
        }, (row: UnifiedReviewItem): string => reviewItemRevision(row, this.lang));
      }

      // Quick-reply suggestion chips
      if (msg.status === 'open' && msg.suggestions !== undefined && msg.suggestions.length > 0) {
        Column({ space: 6 }) {
          Text(overviewStrings(this.lang).detailSuggestions)
            .fontSize(scaledFont(12, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink3);
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(
              msg.suggestions,
              (sug: string) => {
                Text(sug)
                  .fontSize(scaledFont(12.5, this.textStep()))
                  .fontColor(this.approvalPalette().ink)
                  .padding({ left: 11, right: 11, top: 6, bottom: 6 })
                  .borderRadius(999)
                  .backgroundColor(this.approvalPalette().subtle)
                  .border({ width: 0.5, color: this.approvalPalette().line })
                  .margin({ right: 6, bottom: 6 })
                  .onClick((): void => {
                    this.editNote(sug);
                  });
              },
              (sug: string): string => sug,
            );
          }
          .width('100%');
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private InboxOptionCard(item: UnifiedReviewItem, opt: AgentInboxOption) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Stack({ alignContent: Alignment.Center }) {
          if (this.selectedOptionId === opt.id) {
            Column().width(9).height(9).borderRadius(4.5).backgroundColor(this.approvalPalette().control);
          }
        }
        .width(18)
        .height(18)
        .borderRadius(9)
        .border({
          width: 1.5,
          color: this.selectedOptionId === opt.id ? this.approvalPalette().control : this.approvalPalette().lineStrong,
        });

        Text(opt.title)
          .fontSize(scaledFont(14.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink)
          .layoutWeight(1);

        if (opt.recommended === true) {
          Text(overviewStrings(this.lang).detailRecommended)
            .fontSize(scaledFont(11, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().control)
            .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
            .borderRadius(999)
            .backgroundColor(this.approvalPalette().controlTint);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (opt.summary !== undefined && opt.summary.length > 0) {
        if (this.hasRichLink(opt.summary)) {
          Column() {
            MarkdownText({
              blocks: parseMarkdown(opt.summary),
              palette: this.approvalPalette(),
              language: this.lang,
              textSizeIndex: this.textStep(),
              isDark: this.isDark,
              threadRefs: this.threadRefs,
              onOpenArtifactLink: (rawUrl: string): void => {
                if (this.onOpenArtifactLink !== undefined) {
                  this.onOpenArtifactLink(rawUrl, item.hostId);
                }
              },
            });
          }
          .width('100%')
          .padding({ left: 26 })
          .alignItems(HorizontalAlign.Start);
        } else {
          Text(opt.summary)
            .fontSize(scaledFont(13, this.textStep()))
            .lineHeight(scaledFont(18.5, this.textStep()))
            .fontColor(this.approvalPalette().ink2)
            .padding({ left: 26 });
        }
      }

      if (opt.preview !== undefined) {
        this.OptionPreviewImage(item, opt);
      }

      if ((opt.pros !== undefined && opt.pros.length > 0) || (opt.cons !== undefined && opt.cons.length > 0)) {
        Column({ space: 3 }) {
          if (opt.pros !== undefined) {
            ForEach(
              opt.pros,
              (p: string) => {
                Text(`+ ${p}`)
                  .fontSize(scaledFont(12, this.textStep()))
                  .fontColor(this.approvalPalette().ok);
              },
              (p: string): string => `pro:${p}`,
            );
          }
          if (opt.cons !== undefined) {
            ForEach(
              opt.cons,
              (c: string) => {
                Text(`− ${c}`)
                  .fontSize(scaledFont(12, this.textStep()))
                  .fontColor(this.approvalPalette().danger);
              },
              (c: string): string => `con:${c}`,
            );
          }
        }
        .width('100%')
        .padding({ left: 26, top: 2 })
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.selectedOptionId === opt.id ? this.approvalPalette().selected : this.approvalPalette().card)
    .border({
      width: this.selectedOptionId === opt.id ? 1.25 : 0.75,
      color: this.selectedOptionId === opt.id ? this.approvalPalette().control : this.approvalPalette().lineSubtle,
    })
    .alignItems(HorizontalAlign.Start)
    .onClick((): void => {
      this.selectedOptionId = this.selectedOptionId === opt.id ? '' : opt.id;
    });
  }

  @Builder
  private OptionPreviewImage(item: UnifiedReviewItem, opt: AgentInboxOption) {
    this.OptionPreviewResolved(
      reviewItemFullSessionId(item) ?? '',
      opt.preview !== undefined ? (agentInboxPreferredImageBlob(opt.preview) ?? '') : '',
    );
  }

  @Builder
  private OptionPreviewResolved(fullSid: string, hash: string) {
    if (fullSid.length > 0 && hash.length > 0 && this.store.sessionBlobUrl(fullSid, hash) !== undefined) {
      Image(this.store.sessionBlobUrl(fullSid, hash)!)
        .width('100%')
        .height(140)
        .objectFit(ImageFit.Cover)
        .borderRadius(8)
        .margin({ left: 26, top: 4 });
    }
  }

  @Builder
  private FactRow(label: string, value: string, mono: boolean) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontColor(this.approvalPalette().ink3)
        .constraintSize({ minWidth: 64 });
      Text(value)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontFamily(mono ? MONO_FONT_FAMILY : undefined)
        .fontColor(this.approvalPalette().ink)
        .layoutWeight(1)
        .textAlign(TextAlign.End)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .width('100%')
    .padding({ top: 7, bottom: 7 })
    .alignItems(VerticalAlign.Top);
  }

  // -------------------------------------------------------------------------
  // Sticky Bottom Unified Action Dock
  // -------------------------------------------------------------------------

  @Builder
  private StickyActionDock(item: UnifiedReviewItem) {
    Column({ space: 0 }) {
      Column({ space: 8 }) {
        // Optional note / answer input for permissions, plans, and agentInbox items
        if (item.kind !== 'bot_delivery') {
          TextInput({
            text: this.noteText,
            placeholder: item.inboxItem?.status === 'done' ? needWords(this.lang).reply : this.isPlanApproval(item)
              ? overviewStrings(this.lang).detailNotePlaceholderPlan
              : (item.kind === 'message' && item.inboxItem !== undefined && homeMessageViewModeOf(item.inboxItem) === 'question'
                ? overviewStrings(this.lang).detailAnswerPlaceholder
                : overviewStrings(this.lang).detailNotePlaceholder),
          })
            .height(38)
            .fontSize(scaledFont(13.5, this.textStep()))
            .fontColor(this.approvalPalette().ink)
            .placeholderColor(this.approvalPalette().ink2)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(10)
            .padding({ left: 12, right: 12 })
            .onFocus((): void => { this.scrollWhileFocused = this.scrollActions(); })
            .onBlur((): void => { this.scrollWhileFocused = null; })
            .onDisAppear((): void => { this.scrollWhileFocused = null; })
            .onChange((val: string): void => { this.editNote(val); });
        }

        // Action buttons tailored to item kind
        if (item.kind === 'blocking' && item.needItem !== undefined && this.isPlainPermission(item)) {
          this.PlainPermissionDockButtons(item, item.needItem, item.needItem.request!.entry!.permission!);
        } else if (item.kind === 'blocking' && item.needItem !== undefined && this.isPlanApproval(item)) {
          this.PlanDockButtons(item, item.needItem, item.needItem.request!.entry!.permission!);
        } else if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
          this.BotDeliveryDockButtons(item, item.botRequest);
        } else if (item.kind === 'message' && item.inboxItem !== undefined) {
          if (item.inboxItem.status === 'done') {
            Button(needWords(this.lang).reply).enabled(!this.submitting && !!this.noteText.trim())
              .width('100%').onClick(() => { void this.followUp(item, item.inboxItem!); });
          } else {
            this.AgentInboxDockButtons(item, item.inboxItem);
          }
        }
      }
      .enabled(!this.answersWait)
      .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
      .width('100%')
      .constraintSize({ maxWidth: 680 })
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, dockBlurOptions(this.isDark, this.approvalPalette().card))
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.approvalPalette().line })
      .shadow({ radius: 12, color: this.isDark ? '#40000000' : '#16000000', offsetY: 3 })
      .clip(true);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 12, right: 12, bottom: Math.max(12, this.bottomInset + 10) })
    .onAreaChange((_before: Area, now: Area): void => {
      const height = Number(now.height);
      if (height > 0 && Math.abs(height - this.dockHeight) >= 1) this.dockHeight = height;
    });
  }

  private permissionActions(need: NeedItem, perm: PermissionRequest): DockAction[] {
    const s = overviewStrings(this.lang);
    const actions: DockAction[] = [{ id: 'later', label: s.detailLater, tone: 'plain' }];
    const deny = batchDenyOption(perm);
    if (deny !== undefined) {
      const label = deny.kind === 'reject_always' ? s.detailDenyAlways : s.detailDeny;
      actions.push({ id: 'deny', label, tone: 'danger' });
    }
    const step = this.allowStep(perm, need.folder, need);
    if (step !== 'now') {
      const rs = requestStrings(this.lang);
      if (step === 'open') actions.push({ id: 'open', label: rs.targetOpen, tone: 'main' });
      if ((step === 'elsewhere' || step === 'never') && need.sessionId) {
        actions.push({ id: 'open_session', label: rs.open, tone: 'main' });
      }
      return actions;
    }
    const always = this.findAllowAlwaysOption(perm);
    const once = batchAllowOnceOption(perm);
    if (always !== undefined) {
      actions.push({ id: 'always', label: this.grantLabel(always), tone: 'plain' });
    }
    if (once !== undefined) {
      actions.push({
        id: 'once',
        label: s.detailAllowOnce,
        tone: permissionRiskOf(perm) === 'destructive' ? 'main_danger' : 'main',
      });
    } else if (always === undefined && need.sessionId !== undefined) {
      actions.push({ id: 'open_session', label: requestStrings(this.lang).open, tone: 'main' });
    }
    return actions;
  }

  private onPermissionAction(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest, id: string): void {
    if (id === 'later') {
      void this.deferActiveItem(item);
      return;
    }
    if (id === 'open_session') {
      if (need.sessionId !== undefined) this.openSessionChecked(need.sessionId);
      return;
    }
    if (id === 'open') {
      if (this.allowStep(perm, need.folder, need) !== 'elsewhere') {
        const key = permissionOpenKey(perm);
        if (this.targetOpen(perm)) this.pause.reveal();
        this.setTargetOpen(perm, true);
        this.accessOpenedKey = key;
        this.diffOpenedKey = key;
      } else if (need.sessionId !== undefined) {
        this.openSessionChecked(need.sessionId);
      }
      return;
    }
    let option: PermissionOption | undefined = undefined;
    if (id === 'deny') option = batchDenyOption(perm);
    else if (id === 'always') option = this.findAllowAlwaysOption(perm);
    else if (id === 'once') option = batchAllowOnceOption(perm);
    if (option !== undefined) void this.submitPlainPermission(item, need, perm, option);
  }

  @Builder
  private PlainPermissionDockButtons(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    if (this.findAllowAlwaysOption(perm)?.optionId === KETTU_ALLOW_READ_ONLY_OPTION_ID &&
      this.allowStep(perm, need.folder, need) === 'now') {
      ReadOnlyStepScope({
        options: perm.options, lang: this.lang, palette: this.approvalPalette(), textSizeIndex: this.textStep(),
      });
    }
    DockActionRow({
      actions: this.permissionActions(need, perm),
      rowWidth: this.dockRowWidth,
      busy: this.submitting,
      palette: this.approvalPalette(),
      textSizeIndex: this.textStep(),
      onAction: (id: string): void => this.onPermissionAction(item, need, perm, id),
    });
  }

  @Builder
  private PlanDockButtons(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    Row({ space: 8 }) {
      Text(overviewStrings(this.lang).detailRequestChanges)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().ink)
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().subtle)
        .border({ width: 0.5, color: this.approvalPalette().line })
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => { void this.submitPlanDecision(item, need, perm, false); });

      Text(this.planApprovalId(perm) ? overviewStrings(this.lang).detailApprovePlan : requestStrings(this.lang).open)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().onFill)
        .textAlign(TextAlign.Center)
        .layoutWeight(1)
        .padding({ top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => {
          if (!this.planApprovalId(perm)) {
            if (need.sessionId) this.openSessionChecked(need.sessionId);
          } else {
            void this.submitPlanDecision(item, need, perm, true);
          }
        });
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  private botDeliveryActions(req: BotRequest): BotDeliveryAction[] {
    return req.delivery !== undefined ? botDeliveryAvailableActions(req.delivery) : [];
  }

  private botDeliveryActionLabel(req: BotRequest, action: BotDeliveryAction): string {
    const s = overviewStrings(this.lang);
    if (action === 'continue') return s.detailBotDeliveryContinue;
    if (action === 'push_pr') return s.detailBotDeliveryPushPr;
    if (action === 'discard') return s.detailBotDeliveryDiscard;
    const base = req.delivery?.base ?? '';
    return base.length > 0 ? s.detailBotDeliveryMerge.replace('{base}', base) : s.detailBotDeliveryMergeAny;
  }

  private deliveryDockActions(req: BotRequest): DockAction[] {
    const available = this.botDeliveryActions(req);
    const actions: DockAction[] = [];
    if (available.includes('discard')) {
      actions.push({ id: 'discard', label: this.botDeliveryActionLabel(req, 'discard'), tone: 'danger' });
    }
    if (available.includes('push_pr')) {
      actions.push({ id: 'push_pr', label: this.botDeliveryActionLabel(req, 'push_pr'), tone: 'plain' });
    }
    if (available.includes('continue')) {
      actions.push({ id: 'continue', label: this.botDeliveryActionLabel(req, 'continue'), tone: 'main' });
    } else if (available.includes('merge')) {
      actions.push({ id: 'merge', label: this.botDeliveryActionLabel(req, 'merge'), tone: 'main' });
    }
    return actions;
  }

  @Builder
  private BotDeliveryDockButtons(item: UnifiedReviewItem, req: BotRequest) {
    DockActionRow({
      actions: this.deliveryDockActions(req),
      rowWidth: this.dockRowWidth,
      busy: this.submitting,
      palette: this.approvalPalette(),
      textSizeIndex: this.textStep(),
      onAction: (id: string): void => { void this.submitBotDelivery(item, req, id as BotDeliveryAction); },
    });
  }

  @Builder
  private AgentInboxDockButtons(item: UnifiedReviewItem, msg: AgentInboxItem) {
    Row({ space: 8 }) {
      Text(overviewStrings(this.lang).detailLater)
        .fontSize(scaledFont(13, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().ink2)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().subtle)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => { void this.deferActiveItem(item); });

      if (msg.kind === 'hand_off' && homeMessageViewModeOf(msg) !== 'approval' &&
        !this.noteText.trim() && !this.selectedOptionId) {
        Text(needWords(this.lang).done).fontSize(scaledFont(13.5, this.textStep()))
          .fontColor(this.approvalPalette().ink).padding(10).borderRadius(11)
          .backgroundColor(this.approvalPalette().subtle)
          .onClick((): void => {
            const result = resolveInboxHandOff(msg, msg.options?.find(option => option.id === this.selectedOptionId));
            void this.submitAgentInbox(item, msg, result.answer, result.label);
          });
      }
      if (this.inboxSecondaryAction(msg) !== undefined) {
        Text(this.inboxSecondaryAction(msg) === 'archive' ? overviewStrings(this.lang).detailArchive : overviewStrings(this.lang).detailDecline)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink)
          .padding({ left: 13, right: 13, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.inboxSecondaryAction(msg) === 'archive' ? this.approvalPalette().subtle : this.approvalPalette().dangerTint)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => {
            const answer = this.inboxSecondaryAction(msg);
            if (answer !== undefined) void this.submitAgentInbox(item, msg, answer);
          });
      }

      Text(this.primaryLabel(msg))
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().onFill)
        .textAlign(TextAlign.Center)
        .layoutWeight(1)
        .padding({ top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => this.handlePrimaryInboxSubmit(item, msg));
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }
}
