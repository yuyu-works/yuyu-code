// Overview v2 unified decision detail page (`OverviewDetailPage.ets`):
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

import {
  agentInboxPreferredImageBlob,
  agentInboxRecommendedOption,
  asksForAccess,
  batchAllowOnceOption,
  batchDenyOption,
  botDeliveryAvailableActions,
  containsArtifactLink,
  defaultAgentInboxAnswerLabel,
  extractLastAgentMessage,
  findBotDeliveryStuck,
  formatWaitingDuration,
  homeMessageViewModeOf,
  isSessionApproval,
  parseArtifactLink,
  parseMarkdown,
  permissionReasons,
  permissionRiskOf,
  permissionSubject,
  planBuildOptions,
  planFeedbackOption,
  preferredPlanOptionId,
  resolveHomeMessagePrimary,
  resolveHomeMessageSentFeedback,
} from '@yuyu/kit';
import type {
  AgentInboxAnswer,
  AgentInboxArtifact,
  AgentInboxFact,
  AgentInboxItem,
  AgentInboxOption,
  AgentInboxTone,
  BotDeliveryAction,
  BotDeliveryCheck,
  BotRequest,
  DecisionEntry,
  DiffFile,
  ElicitationFormValue,
  GenUiStateMap,
  HomeMessagePrimaryResolution,
  OpenRequest,
  PermissionOption,
  PermissionRequest,
  QuestionAnswer,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  permissionAnswerNote,
  shouldClearPendingOverviewNote,
  shouldLeaveOverviewDetail,
} from '../state/OverviewDecisionNote';
import type {
  OverviewDecisionNoteResult,
  OverviewPendingNoteKind,
  PendingOverviewNote,
  PermissionResolveResult,
} from '../state/OverviewDecisionNote';
import { overviewNoteStrings } from '../yuyu/YuyuOverviewNoteStrings';
import type { NeedItem } from '../state/RequestStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { stringsFor } from '../theme/Strings';
import { fmtOverviewCount, overviewStrings } from '../theme/OverviewStrings';
import type { OverviewStrings } from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from '../components/AgentMark';
import { AskedAccessRows, showsAskedAccess } from '../components/AskedAccessRows';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotChannelReplyCard, BotWorkRequestCard } from '../components/BotThreadCardsV2';
import { DecisionCompareSheet } from '../components/DecisionCards';
import { DiffBlock } from '../components/DiffBlock';
import { ElicitationCard } from '../components/ElicitationCards';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarkdownText } from '../components/MarkdownText';
import { OverviewContextSheet } from '../components/OverviewContextSheet';
import type { OverviewContextTab } from '../components/OverviewContextSheet';
import {
  basenameOfFolder,
  buildUnifiedReviewItems,
  reviewItemArtifacts,
  reviewItemFullSessionId,
  reviewItemIsMonoTitle,
  reviewItemProjectPath,
  reviewItemSubtitle,
  reviewItemTagLabel,
  reviewItemTitle,
  reviewItemTone,
} from '../components/OverviewReviewTypes';
import type { UnifiedReviewItem } from '../components/OverviewReviewTypes';
import { QuestionCard } from '../components/QuestionCard';
import { permissionOptionLabel } from '../components/RequestCardParts';
import { RequestDock } from '../components/RequestDock';
import { GenUiCard } from '../components/WorkflowGenUiCards';
import { confirmBotDiscard } from '../yuyu/YuyuBotDiscard';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

function dockBlurOptions(dark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

@Component
export struct OverviewDetailPage {
  @ObjectLink store: AppStore;
  /** Before `rowId`, which is looked up in it, since ArkUI hands changed props over in this order. */
  @Prop hostScope: string | null = null;
  /** Key of the active unified review item (`need.id`, `bot-delivery:...`, or `msg:...`). */
  @Prop @Watch('onTargetChanged') rowId: string = '';
  @Prop hostId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop embedded: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onSelectKey?: (key: string) => void;
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenTask: (hostId: string, taskId: string) => void = () => {};
  onOpenBot?: (hostId: string, botId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, title: string, version?: number) => void;
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onOpenLink?: (url: string) => void;

  @State currentKey: string = '';
  /** The item on screen, if any. It stays until the reader moves on, so no other takes its place under a finger. */
  @State shown: UnifiedReviewItem[] = [];
  @State selectedOptionId: string = '';
  @State noteText: string = '';
  @State submitting: boolean = false;
  @State pendingNote: PendingOverviewNote | null = null;
  @State retryingNote: boolean = false;
  @State contextSheetOpen: boolean = false;
  @State contextSheetTab: OverviewContextTab = 'diff';
  @State compareDecision: DecisionEntry | null = null;
  @State compareInitialOptionId: string = '';
  @State compareHostId: string = '';
  @State compareSessionId: string = '';

  aboutToAppear(): void {
    this.currentKey = this.rowId;
    this.syncDraftForActiveItem();
  }

  onTargetChanged(): void {
    if (this.rowId !== this.currentKey) {
      this.currentKey = this.rowId;
      this.syncDraftForActiveItem();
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

  private queueItems(): UnifiedReviewItem[] {
    return buildUnifiedReviewItems(this.store, this.hostScope, Date.now());
  }

  /** Where the item on screen is, or -1 once it is answered. A session is listed by its requests once they are read. */
  private indexIn(items: UnifiedReviewItem[]): number {
    const key = this.currentKey;
    return items.findIndex((it: UnifiedReviewItem): boolean => it.key === key || it.key.startsWith(`${key}::`));
  }

  private activeIndexIn(items: UnifiedReviewItem[]): number {
    return items.length === 0 ? -1 : Math.max(0, this.indexIn(items));
  }

  private activeItemIn(items: UnifiedReviewItem[]): UnifiedReviewItem | undefined {
    const idx = this.activeIndexIn(items);
    return idx >= 0 ? items[idx] : undefined;
  }

  private syncDraftForActiveItem(): void {
    this.noteText = '';
    this.selectedOptionId = '';
    const items = this.queueItems();
    const item = this.activeItemIn(items);
    this.shown = item === undefined ? [] : [item];
    if (item === undefined) return;
    this.currentKey = item.key;
    if (item.kind === 'message' && item.inboxItem !== undefined) {
      const msg = item.inboxItem;
      if (msg.unread) {
        void this.store.markAgentInboxRead(item.hostId, msg.id, false);
      }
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
    }
    const fullSid = reviewItemFullSessionId(item);
    if (fullSid !== undefined && this.store.hostOnline(item.hostId)) {
      void this.store.refreshSessionOutputs(item.hostId, fullSid, item.askedAt);
    }
  }

  /** An empty page takes up what came, and the item on screen what has been read of it since. */
  private followQueue(items: UnifiedReviewItem[]): void {
    const at = this.indexIn(items);
    if (this.shown.length === 0) {
      this.syncDraftForActiveItem();
    } else if (at >= 0) {
      this.currentKey = items[at].key;
      this.shown = [items[at]];
    }
    if (this.onSelectKey !== undefined) {
      this.onSelectKey(this.currentKey);
    }
  }

  private stepQueue(delta: number, items: UnifiedReviewItem[]): void {
    if (items.length <= 1) return;
    const idx = this.activeIndexIn(items);
    const nextIdx = (idx + delta + items.length) % items.length;
    const nextKey = items[nextIdx].key;
    this.currentKey = nextKey;
    if (this.onSelectKey !== undefined) {
      this.onSelectKey(nextKey);
    }
    this.syncDraftForActiveItem();
  }

  private advanceAfterResolve(resolvedKey: string): void {
    const remaining = this.queueItems().filter((it: UnifiedReviewItem): boolean => it.key !== resolvedKey);
    if (remaining.length === 0) {
      this.currentKey = '';
      this.noteText = '';
      this.selectedOptionId = '';
      if (shouldLeaveOverviewDetail(0, this.pendingNote !== null, this.embedded)) {
        this.onBack();
        return;
      }
      this.shown = [];
      if (this.onSelectKey !== undefined) {
        this.onSelectKey('');
      }
      return;
    }
    this.currentKey = remaining[0].key;
    if (this.onSelectKey !== undefined) {
      this.onSelectKey(remaining[0].key);
    }
    this.syncDraftForActiveItem();
  }

  private toneFg(tone: AgentInboxTone): string {
    if (tone === 'danger') return this.palette.dangerStrong;
    if (tone === 'wait') return this.palette.attDot;
    if (tone === 'ok') return this.palette.ok;
    return this.palette.info;
  }

  private toneBg(tone: AgentInboxTone): string {
    if (tone === 'danger') return this.palette.dangerTint;
    if (tone === 'wait') return this.palette.attTint;
    if (tone === 'ok') return this.palette.successTint;
    return this.palette.infoTint;
  }

  private openContextSheet(tab: OverviewContextTab): void {
    this.contextSheetTab = tab;
    this.contextSheetOpen = true;
  }

  private activeRequestOf(need: NeedItem): OpenRequest | undefined {
    if (need.request !== undefined) return need.request;
    if (need.sessionId !== undefined) {
      const state = this.store.pendingAsksBySession[need.sessionId];
      if (state !== undefined && state.requests.length > 0) return state.requests[0];
    }
    return undefined;
  }

  /** Names the item and what it asks now: a builder keeps what it was first given until this changes. */
  private shownKey(item: UnifiedReviewItem): string {
    const request = item.needItem !== undefined ? this.activeRequestOf(item.needItem) : undefined;
    const delivery = item.botRequest?.delivery;
    return `${item.key}\n${request?.id ?? ''}${delivery !== undefined ? JSON.stringify(delivery) : ''}`;
  }

  private inlineDiffOf(item: UnifiedReviewItem): DiffFile | undefined {
    if (item.kind !== 'blocking' || item.needItem === undefined) return undefined;
    const req = this.activeRequestOf(item.needItem);
    const perm = (req?.asks ?? req)?.entry?.permission;
    if (perm === undefined) return undefined;
    if (perm.diff !== undefined) return perm.diff;
    if (perm.diffs !== undefined && perm.diffs.length > 0) return perm.diffs[0];
    return undefined;
  }

  private artifactsLabel(artifacts: AgentInboxArtifact[]): string {
    const s = overviewStrings(this.lang);
    return artifacts.length === 1
      ? s.ctxArtifact.replace('{title}', artifacts[0].title)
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
    const req = this.activeRequestOf(item.needItem);
    return req !== undefined && req.kind === 'permission' && req.entry?.permission !== undefined;
  }

  private isPlanApproval(item: UnifiedReviewItem): boolean {
    if (item.kind !== 'blocking' || item.needItem === undefined) return false;
    const req = this.activeRequestOf(item.needItem);
    return req !== undefined && req.kind === 'plan' && req.entry?.permission?.plan !== undefined;
  }

  private grantLabel(opt: PermissionOption): string {
    const s = overviewStrings(this.lang);
    return isSessionApproval(opt.optionId, opt.kind) ? s.detailAllowSession : s.detailAllowAlways;
  }

  private findAllowAlwaysOption(perm: PermissionRequest): PermissionOption | undefined {
    for (let i = 0; i < perm.options.length; i++) {
      const opt = perm.options[i];
      if (opt.kind === 'allow_always' || isSessionApproval(opt.optionId, opt.kind)) {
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
    if (this.retryingNote || this.submitting || this.pendingNote === null) return;
    const pending = this.pendingNote;
    this.retryingNote = true;
    try {
      const result: OverviewDecisionNoteResult = await this.store.deliverOverviewDecisionNote(
        pending.sessionId,
        pending.note,
        pending.allows,
        pending.pendingItemId,
        pending.pendingRequestId,
      );
      if (result.delivered) {
        if (this.pendingNote?.permissionRequestId === pending.permissionRequestId &&
          this.pendingNote.pendingRequestId === pending.pendingRequestId) {
          this.pendingNote = null;
        }
        this.store.showToast(pending.successLabel, pending.undoLabel, pending.onUndo, 'check-circle', 4);
        if (shouldLeaveOverviewDetail(this.queueItems().length, this.pendingNote !== null, this.embedded)) {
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
          pending.onUndo,
        );
      }
    } catch (err) {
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
          pending.onUndo,
        );
      }
    } finally {
      this.retryingNote = false;
    }
  }

  private undoApprovalAction(sessionId: string, s: OverviewStrings): () => void {
    return (): void => {
      void this.store.sendMessage(sessionId, s.detailUndoPrompt, 'now')
        .then((ok: boolean): void => {
          this.store.showToast(ok ? s.toastUndone : s.toastUndoFailed);
        })
        .catch((): void => {
          this.store.showToast(s.toastUndoFailed);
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
    if (this.submitting || need.sessionId === undefined) return;
    this.submitting = true;
    const s = overviewStrings(this.lang);
    const note = this.noteText.trim();
    const isDeny = option.tone === 'danger' || option.kind === 'reject_once' || option.kind === 'reject_always';
    const inlineNote = permissionAnswerNote(note, option.takesNote);
    try {
      const res: PermissionResolveResult = await this.store.resolvePermissionOutcome(
        need.sessionId,
        perm.requestId,
        option.optionId,
        inlineNote,
      );
      if (res.status === 'failed') {
        this.store.showToast(res.error ?? yuyuUiCopy(this.lang).requestFailed);
        return;
      }
      this.store.markRequestAnsweredOptimistically(need.sessionId, need.request?.id);
      if (res.status === 'already_answered') {
        this.advanceAfterResolve(item.key);
        return;
      }
      if (shouldClearPendingOverviewNote(this.pendingNote?.permissionRequestId, perm.requestId)) {
        this.pendingNote = null;
      }
      const noteResult: OverviewDecisionNoteResult | undefined = note.length > 0 && inlineNote === undefined
        ? await this.store.deliverOverviewDecisionNote(need.sessionId, note, !isDeny)
        : undefined;
      const answerLabel = option.label.length > 0
        ? permissionOptionLabel(option, this.lang)
        : (isDeny ? s.detailAnsweredDenied : s.detailAnsweredAllowed);
      this.store.recordOverviewResolved({
        key: item.key,
        hostId: item.hostId,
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
      const undoAction = !isDeny ? this.undoApprovalAction(targetSessionId, s) : undefined;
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
          !isDeny ? s.detailUndo : '',
          undoAction,
        );
      } else {
        this.store.showToast(answerLabel, !isDeny ? s.detailUndo : '', undoAction, 'check-circle', 4);
      }
      this.advanceAfterResolve(item.key);
    } finally {
      this.submitting = false;
    }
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
      optionId = preferredPlanOptionId(perm.options) ?? planBuildOptions(perm.options)[0]?.optionId ?? perm.options[0]?.optionId ?? '';
    } else {
      const fb = planFeedbackOption(perm.options) ?? batchDenyOption(perm);
      optionId = fb?.optionId ?? '';
    }
    if (optionId.length === 0) return;

    this.submitting = true;
    const selectedOption: PermissionOption | undefined = perm.options.find(
      (option: PermissionOption): boolean => option.optionId === optionId,
    );
    const inlineNote = permissionAnswerNote(note, selectedOption?.takesNote);
    try {
      const res: PermissionResolveResult = await this.store.resolvePermissionOutcome(
        need.sessionId,
        perm.requestId,
        optionId,
        inlineNote,
      );
      if (res.status === 'failed') {
        this.store.showToast(res.error ?? yuyuUiCopy(this.lang).requestFailed);
        return;
      }
      this.store.markRequestAnsweredOptimistically(need.sessionId, need.request?.id);
      if (res.status === 'already_answered') {
        this.advanceAfterResolve(item.key);
        return;
      }
      if (shouldClearPendingOverviewNote(this.pendingNote?.permissionRequestId, perm.requestId)) {
        this.pendingNote = null;
      }
      const noteResult: OverviewDecisionNoteResult | undefined = note.length > 0 && inlineNote === undefined
        ? await this.store.deliverOverviewDecisionNote(need.sessionId, note, approve)
        : undefined;
      const label = approve ? s.detailApprovePlan : s.detailRequestChanges;
      this.store.recordOverviewResolved({
        key: item.key,
        hostId: item.hostId,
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
      const undoAction = approve ? this.undoApprovalAction(sid, s) : undefined;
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
          approve ? s.detailUndo : '',
          undoAction,
        );
      } else {
        this.store.showToast(label, approve ? s.detailUndo : '', undoAction, 'check-circle', 4);
      }
      this.advanceAfterResolve(item.key);
    } finally {
      this.submitting = false;
    }
  }

  private async submitBotDelivery(
    item: UnifiedReviewItem,
    req: BotRequest,
    action: BotDeliveryAction,
  ): Promise<void> {
    if (this.submitting) return;
    this.submitting = true;
    const s = overviewStrings(this.lang);
    try {
      await this.store.botDeliveryAction(item.hostId, req.id, action);
      const actionLabel = action === 'merge'
        ? (req.delivery?.base ? s.detailBotDeliveryMerge.replace('{base}', req.delivery.base) : s.detailBotDeliveryMergeAny)
        : (action === 'push_pr'
          ? s.detailBotDeliveryPushPr
          : (action === 'continue' ? s.detailBotDeliveryContinue : s.detailBotDeliveryDiscard));
      this.store.recordOverviewResolved({
        key: item.key,
        hostId: item.hostId,
        hostName: item.hostName,
        title: reviewItemTitle(item, this.lang),
        answerLabel: actionLabel,
        declined: action === 'discard',
        at: Date.now(),
        sessionId: reviewItemFullSessionId(item),
        botId: req.botId,
        projectName: req.projectName || basenameOfFolder(req.projectPath ?? ''),
      });
      this.store.showToast(s.toastBotDeliveryDone, '', undefined, 'check-circle', 3);
      this.advanceAfterResolve(item.key);
    } catch (err) {
      this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName));
    } finally {
      this.submitting = false;
    }
  }

  private async submitAgentInbox(
    item: UnifiedReviewItem,
    msg: AgentInboxItem,
    answer: AgentInboxAnswer,
    explicitLabel?: string,
  ): Promise<void> {
    if (this.submitting) return;
    this.submitting = true;
    const s = overviewStrings(this.lang);
    const zh = this.lang === 'zh-CN';
    const label = explicitLabel ?? defaultAgentInboxAnswerLabel(msg, answer, zh);
    try {
      if (answer === 'archive') {
        await this.store.archiveAgentInbox(item.hostId, msg.id);
      } else {
        await this.store.answerAgentInbox(item.hostId, msg.id, answer, label);
      }
      const feedback = resolveHomeMessageSentFeedback(msg, answer);
      const toastText = feedback === 'archived'
        ? s.detailSentArchived
        : (feedback === 'kept_default'
          ? s.detailSentKeptDefault
          : (feedback === 'declined' ? s.detailSentDeclined : s.detailSentTitle));
      const hostId = item.hostId;
      const msgId = msg.id;
      this.store.showToast(
        toastText,
        s.detailUndo,
        (): void => {
          void this.store.reopenAgentInbox(hostId, msgId)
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
      this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName));
    } finally {
      this.submitting = false;
    }
  }

  private async deferActiveItem(item: UnifiedReviewItem): Promise<void> {
    if (this.submitting) return;
    const s = overviewStrings(this.lang);
    if (item.kind === 'message' && item.inboxItem !== undefined) {
      this.submitting = true;
      try {
        await this.store.laterAgentInbox(item.hostId, item.inboxItem.id);
        this.store.showToast(s.toastMovedToEnd);
        this.advanceAfterResolve(item.key);
      } catch (err) {
        this.store.showToast(rpcFailureWords(err, this.lang, yuyuUiCopy(this.lang).requestFailed, item.hostName));
      } finally {
        this.submitting = false;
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

  private openItemSource(item: UnifiedReviewItem): void {
    if (item.kind === 'blocking' && item.needItem !== undefined) {
      const n = item.needItem;
      if (n.kind === 'task' && n.task !== undefined) {
        this.onOpenTask(n.hostId, n.task.id);
        return;
      }
      if (n.kind === 'bot_work' && n.botId !== undefined && this.onOpenBot !== undefined) {
        const homeId = n.botHomeHostId ?? n.hostId;
        if (this.store.hasPairedHost(homeId)) {
          this.onOpenBot(homeId, n.botId);
          return;
        }
      }
    }
    if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
      const fullSid = reviewItemFullSessionId(item);
      if (fullSid !== undefined) {
        this.onOpenSession(fullSid);
      } else if (this.onOpenBot !== undefined) {
        this.onOpenBot(item.botRequest.hostId, item.botRequest.botId);
      }
      return;
    }
    if (item.kind === 'message' && item.inboxItem !== undefined && item.inboxItem.taskId !== undefined) {
      this.onOpenTask(item.hostId, item.inboxItem.taskId);
      return;
    }
    const sid = reviewItemFullSessionId(item);
    if (sid !== undefined) this.onOpenSession(sid);
  }

  private openSourceLabel(item: UnifiedReviewItem): string {
    const s = overviewStrings(this.lang);
    if (item.kind === 'blocking' && item.needItem?.kind === 'task') return s.detailOpenTask;
    if (item.kind === 'blocking' && item.needItem?.kind === 'bot_work') {
      const homeId = item.needItem.botHomeHostId ?? item.needItem.hostId;
      return this.store.hasPairedHost(homeId) ? s.detailOpenBot : s.detailOpenSession;
    }
    if (item.kind === 'message' && item.inboxItem?.taskId !== undefined) return s.detailOpenTask;
    return s.detailOpenSession;
  }

  build() {
    this.PageRoot();
  }

  @Builder
  private PageRoot() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Top bar with queue progress counter & up/down steppers
        ForEach([this.queueItems()], (items: UnifiedReviewItem[]) => {
          this.DetailTopBar(items);
        }, (items: UnifiedReviewItem[]): string => items.map((it: UnifiedReviewItem): string => this.shownKey(it)).join('\n'));

        ForEach(
          this.pendingNote !== null ? [this.pendingNote] : [],
          (pending: PendingOverviewNote) => {
            this.PendingNoteBanner(pending);
          },
          (pending: PendingOverviewNote): string =>
            `${pending.permissionRequestId}\n${pending.pendingRequestId ?? ''}\n${pending.pendingItemId ?? ''}\n${pending.failureDetail}\n${this.lang}\n${this.retryingNote ? '1' : '0'}\n${this.submitting ? '1' : '0'}`,
        );

        if (this.shown.length === 0) {
          this.EmptyStage();
        }
        ForEach(this.shown, (item: UnifiedReviewItem) => {
          this.DetailStageScroll(item);
        }, (item: UnifiedReviewItem): string => this.shownKey(item));
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);

      // Sticky bottom unified action dock (for plain permission, plan, bot delivery, and agentInbox)
      ForEach(this.shown, (item: UnifiedReviewItem) => {
        if (this.showsUnifiedBottomDock(item)) {
          this.StickyActionDock(item);
        }
      }, (item: UnifiedReviewItem): string => this.shownKey(item));

      // Half-screen native bindSheet context preview (`Changes diff` / `Artifacts` / `Recent thread`)
      Column()
        .width(0)
        .height(0)
        .bindSheet($$this.contextSheetOpen, this.ContextSheetBuilder(this.shown[0]), {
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
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          onDismiss: (): void => { this.compareDecision = null; },
        });
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private ContextSheetBuilder(item: UnifiedReviewItem | undefined) {
    OverviewContextSheet({
      store: this.store,
      initialTab: this.contextSheetTab,
      hostId: item?.hostId ?? '',
      sessionId: item !== undefined ? (reviewItemFullSessionId(item) ?? '') : '',
      projectPath: item !== undefined ? reviewItemProjectPath(item) : '',
      inlineDiff: item !== undefined ? this.inlineDiffOf(item) : undefined,
      artifacts: item !== undefined ? reviewItemArtifacts(item, this.store) : [],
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
          this.onOpenArtifactLink(rawUrl, item?.hostId ?? this.hostId);
        }
      },
      onOpenSession: (sid: string): void => this.onOpenSession(sid),
    });
  }

  private showsUnifiedBottomDock(item: UnifiedReviewItem): boolean {
    if (item.kind === 'bot_delivery' || item.kind === 'message') return true;
    return this.isPlainPermission(item) || this.isPlanApproval(item);
  }

  @Builder
  private DetailTopBar(items: UnifiedReviewItem[]) {
    Row({ space: 8 }) {
      if (!this.embedded) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'back', iconSize: 18, tint: this.palette.ink });
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onBack());
      }

      if (items.length > 0 && this.activeIndexIn(items) >= 0) {
        Row({ space: 6 }) {
          Text(`${this.activeIndexIn(items) + 1} / ${items.length}`)
            .fontSize(scaledFont(13, this.textStep()))
            .fontFamily(MONO_FONT_FAMILY)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'chevron-up',
              iconSize: 15,
              tint: items.length > 1 ? this.palette.ink : this.palette.faint,
            });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle)
          .enabled(items.length > 1)
          .onClick((): void => this.stepQueue(-1, items));

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'chevron-down',
              iconSize: 15,
              tint: items.length > 1 ? this.palette.ink : this.palette.faint,
            });
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle)
          .enabled(items.length > 1)
          .onClick((): void => this.stepQueue(1, items));
        }
        .alignItems(VerticalAlign.Center);
      }

      Blank();

      if (this.shown.length > 0) {
        Row({ space: 4 }) {
          Text(this.openSourceLabel(this.shown[0]))
            .fontSize(scaledFont(12.5, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
          YuyuIcon({ icon: 'external', iconSize: 12, tint: this.palette.control });
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(999)
        .backgroundColor(this.palette.controlTint)
        .onClick((): void => this.openItemSource(this.shown[0]));
      }
    }
    .width('100%')
    .padding({
      left: 16,
      right: 16,
      top: this.embedded ? 10 : (this.topInset + 8),
      bottom: 10,
    })
    .backgroundColor(this.palette.app)
    .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Center)
    // Drawn anew when the queue changes.
    .onAppear((): void => this.followQueue(items));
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
            .fontColor(this.palette.dangerStrong);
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
          .fontColor(this.palette.dangerStrong)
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

      Text(overviewStrings(this.lang).queueCaughtUpTitle)
        .fontSize(scaledFont(16, this.textStep()))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);

      Text(overviewStrings(this.lang).queueEmptyNoSelection)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontColor(this.palette.ink3)
        .textAlign(TextAlign.Center);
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
      Column({ space: 16 }) {
        // Unified reading header (status pill + waiting duration + title + source subtitle)
        this.StageHeader(item);

        // Context preview chips bar (Diff / Artifacts / Recent thread -> native bindSheet)
        this.ContextChipsRow(item);

        Divider().color(this.palette.lineSubtle);

        // Type-specific single-layer reading body
        if (item.kind === 'blocking' && item.needItem !== undefined) {
          this.BlockingBody(item, item.needItem);
        } else if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
          this.BotDeliveryBody(item.botRequest);
        } else if (item.kind === 'message' && item.inboxItem !== undefined) {
          this.AgentInboxBody(item, item.inboxItem);
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 680 })
      .padding({
        left: 18,
        right: 18,
        top: 16,
        bottom: this.showsUnifiedBottomDock(item) ? (this.bottomInset + 148) : (this.bottomInset + 32),
      })
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .layoutWeight(1)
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
          .fontColor(this.toneFg(reviewItemTone(item)))
          .padding({ left: 9, right: 9, top: 3, bottom: 3 })
          .borderRadius(999)
          .backgroundColor(this.toneBg(reviewItemTone(item)));

        if (item.deferred) {
          Text(overviewStrings(this.lang).tagDeferred)
            .fontSize(scaledFont(11, this.textStep()))
            .fontColor(this.palette.ink3)
            .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
            .borderRadius(999)
            .backgroundColor(this.palette.subtle);
        }

        Blank();

        Text(formatWaitingDuration(item.askedAt, Date.now(), this.lang === 'zh-CN'))
          .fontSize(scaledFont(12, this.textStep()))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (item.kind === 'message' && containsArtifactLink(reviewItemTitle(item, this.lang))) {
        MarkdownText({
          blocks: parseMarkdown(reviewItemTitle(item, this.lang)),
          palette: this.palette,
          language: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
          onOpenArtifactLink: (rawUrl: string): void => {
            if (this.onOpenArtifactLink !== undefined) {
              this.onOpenArtifactLink(rawUrl, item.hostId);
            }
          },
        });
      } else {
        Text(reviewItemTitle(item, this.lang))
          .fontSize(scaledFont(19, this.textStep()))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .lineHeight(scaledFont(25, this.textStep()))
          // A command is whole below, with its own line breaks.
          .maxLines(reviewItemIsMonoTitle(item, this.lang) ? 3 : 500)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }

      if (reviewItemSubtitle(item, this.store.hosts.length > 1).length > 0) {
        Text(reviewItemSubtitle(item, this.store.hosts.length > 1))
          .fontSize(scaledFont(13, this.textStep()))
          .fontColor(this.palette.ink3);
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
    this.BlockingRequestView(item, need, this.activeRequestOf(need));
  }

  @Builder
  private BlockingRequestView(item: UnifiedReviewItem, need: NeedItem, req: OpenRequest | undefined) {
    if (req !== undefined && req.kind === 'permission' && req.entry?.permission !== undefined) {
      this.PlainPermissionBody(item, need, req.entry.permission);
    } else if (req !== undefined && req.kind === 'plan' && req.entry?.permission?.plan !== undefined) {
      this.PlanBody(item, req.entry.permission);
    } else if (req !== undefined && !req.answeredInline && need.sessionId !== undefined) {
      RequestDock({
        store: this.store,
        sessionId: need.sessionId,
        hostId: need.hostId,
        hostName: need.hostName,
        agentName: need.session?.agentName ?? '',
        folder: need.folder,
        requests: [req],
        online: need.hostOnline,
        palette: this.palette,
        lang: this.lang,
        textSizeIndex: this.textStep(),
        isDark: this.isDark,
        hideReplyInstead: true,
        inSheet: true,
        onAnswered: (): void => {
          this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
          this.store.recordOverviewResolved({
            key: item.key,
            hostId: item.hostId,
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
      QuestionCard({
        question: req.entry.question,
        agentId: need.session?.agentId ?? '',
        agentName: need.session?.agentName ?? '',
        palette: this.palette,
        strings: stringsFor(this.lang),
        textSizeIndex: this.textStep(),
        online: need.hostOnline,
        isDark: this.isDark,
        onSubmit: async (requestId: string, answers: QuestionAnswer[]): Promise<void> => {
          await this.store.submitQuestion(need.sessionId!, requestId, answers);
          this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
          this.advanceAfterResolve(item.key);
        },
      });
    } else if (req !== undefined && req.kind === 'mcp_ask' && req.entry?.permission !== undefined && need.sessionId !== undefined) {
      ElicitationCard({
        request: req.entry.permission,
        palette: this.palette,
        lang: this.lang,
        textSizeIndex: this.textStep(),
        online: need.hostOnline,
        isDark: this.isDark,
        onSubmitForm: async (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> => {
          await this.store.submitElicitationForm(need.sessionId!, requestId, values);
          this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
          this.advanceAfterResolve(item.key);
        },
        onRespondOption: async (requestId: string, optionId: string): Promise<void> => {
          await this.store.resolvePermission(need.sessionId!, requestId, optionId);
          this.store.markRequestAnsweredOptimistically(need.sessionId!, req.id);
          this.advanceAfterResolve(item.key);
        },
      });
    } else if (req !== undefined && req.kind === 'bot_channel_reply' && req.entry?.botChannelReply !== undefined) {
      BotChannelReplyCard({
        store: this.store,
        hostId: need.hostId,
        entry: req.entry.botChannelReply,
        online: need.hostOnline,
        palette: this.palette,
        lang: this.lang,
        onAnswered: (): void => this.advanceAfterResolve(item.key),
      });
    } else if (req !== undefined && req.kind === 'bot_work_request' && req.entry?.botWorkRequest !== undefined &&
      need.sessionId !== undefined) {
      BotWorkRequestCard({
        store: this.store,
        hostId: need.hostId,
        sessionId: need.sessionId,
        entry: req.entry.botWorkRequest,
        palette: this.palette,
        lang: this.lang,
        isDark: this.isDark,
        onOpenSession: (fid: string): void => this.onOpenSession(fid),
        onAnswered: (): void => this.advanceAfterResolve(item.key),
      });
    } else if (req !== undefined && req.kind === 'genui' && req.entry?.genUi !== undefined && need.sessionId !== undefined) {
      GenUiCard({
        entry: req.entry.genUi,
        online: need.hostOnline,
        palette: this.palette,
        lang: this.lang,
        textSizeIndex: this.textStep(),
        isDark: this.isDark,
        onSaveState: (entryId: string, state: GenUiStateMap): Promise<void> =>
          this.store.genUiSaveState(need.sessionId!, entryId, state),
        onSubmitAction: async (
          entryId: string,
          action: string,
          state: GenUiStateMap,
          label?: string,
          summary?: string,
        ): Promise<void> => {
          await this.store.genUiSubmit(need.sessionId!, entryId, action, state, label, summary);
          this.advanceAfterResolve(item.key);
        },
        onDismiss: async (entryId: string): Promise<void> => {
          await this.store.genUiDismiss(need.sessionId!, entryId);
          this.advanceAfterResolve(item.key);
        },
        onPromote: (entryId: string): Promise<string | undefined> =>
          this.store.genUiPromote(need.sessionId!, entryId),
      });
    } else {
      Column({ space: 10 }) {
        Text(need.title)
          .fontSize(scaledFont(14.5, this.textStep()))
          .lineHeight(scaledFont(21, this.textStep()))
          .fontColor(this.palette.ink2);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private LastAgentMessage(item: UnifiedReviewItem) {
    if (this.lastAgentMsgOf(item).length > 0) {
      if (containsArtifactLink(this.lastAgentMsgOf(item))) {
        MarkdownText({
          blocks: parseMarkdown(this.lastAgentMsgOf(item)),
          palette: this.palette,
          language: this.lang,
          textSizeIndex: this.textStep(),
          isDark: this.isDark,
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
          .fontColor(this.palette.prose);
      }
    }
  }

  @Builder
  private PermissionFacts(need: NeedItem, perm: PermissionRequest) {
    // Command / target facts
    Column({ space: 8 }) {
      if (perm.toolKind === 'execute') {
        Text(permissionSubject(perm, need.folder, this.lang))
          .fontSize(scaledFont(12.5, this.textStep()))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.codeBlock)
          .borderRadius(10)
          .border({ width: 0.5, color: this.palette.lineSubtle });
      } else if (perm.filePath !== undefined && perm.filePath.length > 0) {
        this.FactRow(overviewStrings(this.lang).detailFactDirectory, perm.filePath, true);
      }
      if (need.folder.length > 0) {
        this.FactRow(overviewStrings(this.lang).detailFactDirectory, need.folder, true);
      }
      ForEach(permissionReasons(perm, need.folder), (reason: string) => {
        Text(reason.trim())
          .fontSize(scaledFont(13.5, this.textStep()))
          .lineHeight(scaledFont(19.5, this.textStep()))
          .fontColor(this.palette.ink2);
      }, (reason: string): string => reason);
      if (showsAskedAccess(perm, this.lang)) {
        AskedAccessRows({
          permission: perm,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textStep(),
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PlainPermissionBody(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    Column({ space: 14 }) {
      if (permissionRiskOf(perm) === 'destructive') {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.dangerStrong });
          Column({ space: 3 }) {
            Text(overviewStrings(this.lang).detailDestructiveTitle)
              .fontSize(scaledFont(13.5, this.textStep()))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.dangerStrong);
            Text(overviewStrings(this.lang).detailDestructiveBody)
              .fontSize(scaledFont(12.5, this.textStep()))
              .lineHeight(scaledFont(18, this.textStep()))
              .fontColor(this.palette.ink);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
        }
        .width('100%')
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.palette.dangerTint)
        .border({ width: 0.75, color: this.palette.dangerBorder })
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

      if (perm.diff !== undefined) {
        DiffBlock({
          diff: perm.diff,
          palette: this.palette,
          textSizeIndex: this.textStep(),
        });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PlanBody(item: UnifiedReviewItem, perm: PermissionRequest) {
    Column({ space: 12 }) {
      if (perm.plan !== undefined && perm.plan.markdown.trim().length > 0) {
        MarkdownText({
          blocks: parseMarkdown(perm.plan.markdown),
          palette: this.palette,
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
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  // -------------------------------------------------------------------------
  // Bot Worktree Pending Delivery Body
  // -------------------------------------------------------------------------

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
        Text(
          req.delivery.held === true
            ? overviewStrings(this.lang).detailBotDeliveryHeld
            : (findBotDeliveryStuck(req.delivery) !== null
              ? overviewStrings(this.lang).detailBotDeliveryStuck.replace('{project}', req.projectName || basenameOfFolder(req.projectPath ?? ''))
              : overviewStrings(this.lang).detailBotDeliveryNoRule)
        )
          .fontSize(scaledFont(14, this.textStep()))
          .lineHeight(scaledFont(20.5, this.textStep()))
          .fontColor(this.palette.prose);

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
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.lineSubtle });

        // Verification checks list
        if (req.delivery.checks.length > 0) {
          Column({ space: 6 }) {
            Text(overviewStrings(this.lang).detailBotDeliveryChecks)
              .fontSize(scaledFont(12, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);

            ForEach(
              req.delivery.checks,
              (chk: BotDeliveryCheck) => {
                Row({ space: 8 }) {
                  YuyuIcon({
                    icon: chk.ok ? 'check-circle' : 'x-circle',
                    iconSize: 14,
                    tint: chk.ok ? this.palette.ok : this.palette.danger,
                  });
                  Text(chk.count !== undefined ? `${chk.name} (${chk.count})` : chk.name)
                    .fontSize(scaledFont(13, this.textStep()))
                    .fontColor(this.palette.ink);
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

  @Builder
  private AgentInboxBody(item: UnifiedReviewItem, msg: AgentInboxItem) {
    Column({ space: 14 }) {
      if (msg.kind === 'default_chosen') {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'info', iconSize: 15, tint: this.palette.info });
          Text(overviewStrings(this.lang).detailDefaultChosenHint)
            .fontSize(scaledFont(13, this.textStep()))
            .lineHeight(scaledFont(18.5, this.textStep()))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(11)
        .borderRadius(12)
        .backgroundColor(this.palette.infoTint)
        .alignItems(VerticalAlign.Top);
      }

      if (msg.context !== undefined && msg.context.trim().length > 0) {
        MarkdownText({
          blocks: parseMarkdown(msg.context),
          palette: this.palette,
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

      // Selectable options list
      if (msg.options !== undefined && msg.options.length > 0) {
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

      // Grouped facts
      if (msg.facts !== undefined && msg.facts.length > 0) {
        Column({ space: 0 }) {
          ForEach(
            msg.facts,
            (fact: AgentInboxFact, idx: number) => {
              Column() {
                if (idx > 0) Divider().color(this.palette.lineSubtle);
                this.FactRow(fact.label, fact.value, fact.mono === true);
              }
              .width('100%');
            },
            (fact: AgentInboxFact): string => `${fact.label}:${fact.value}`,
          );
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 4, bottom: 4 })
        .borderRadius(12)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.lineSubtle });
      }

      // External action link
      if (msg.link !== undefined) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'link', iconSize: 15, tint: this.palette.control });
          Column({ space: 2 }) {
            Text(msg.link.label)
              .fontSize(scaledFont(13.5, this.textStep()))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (msg.link.subtitle !== undefined && msg.link.subtitle.length > 0) {
              Text(msg.link.subtitle)
                .fontSize(scaledFont(12, this.textStep()))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          YuyuIcon({ icon: 'external', iconSize: 13, tint: this.palette.control });
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(12)
        .backgroundColor(this.palette.controlTint)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if (msg.link !== undefined) {
            this.handleItemUrl(msg.link.url, item.hostId);
          }
        });
      }

      // Quick-reply suggestion chips
      if (msg.suggestions !== undefined && msg.suggestions.length > 0) {
        Column({ space: 6 }) {
          Text(overviewStrings(this.lang).detailSuggestions)
            .fontSize(scaledFont(12, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(
              msg.suggestions,
              (sug: string) => {
                Text(sug)
                  .fontSize(scaledFont(12.5, this.textStep()))
                  .fontColor(this.palette.ink)
                  .padding({ left: 11, right: 11, top: 6, bottom: 6 })
                  .borderRadius(999)
                  .backgroundColor(this.palette.subtle)
                  .border({ width: 0.5, color: this.palette.line })
                  .margin({ right: 6, bottom: 6 })
                  .onClick((): void => {
                    this.noteText = sug;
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
            Column().width(9).height(9).borderRadius(4.5).backgroundColor(this.palette.control);
          }
        }
        .width(18)
        .height(18)
        .borderRadius(9)
        .border({
          width: 1.5,
          color: this.selectedOptionId === opt.id ? this.palette.control : this.palette.lineStrong,
        });

        Text(opt.title)
          .fontSize(scaledFont(14.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);

        if (opt.recommended === true) {
          Text(overviewStrings(this.lang).detailRecommended)
            .fontSize(scaledFont(11, this.textStep()))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ok)
            .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
            .borderRadius(999)
            .backgroundColor(this.palette.successTint);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (opt.summary !== undefined && opt.summary.length > 0) {
        if (containsArtifactLink(opt.summary)) {
          Column() {
            MarkdownText({
              blocks: parseMarkdown(opt.summary),
              palette: this.palette,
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
          .padding({ left: 26 })
          .alignItems(HorizontalAlign.Start);
        } else {
          Text(opt.summary)
            .fontSize(scaledFont(13, this.textStep()))
            .lineHeight(scaledFont(18.5, this.textStep()))
            .fontColor(this.palette.ink2)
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
                  .fontColor(this.palette.ok);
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
                  .fontColor(this.palette.danger);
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
    .backgroundColor(this.selectedOptionId === opt.id ? this.palette.selected : this.palette.card)
    .border({
      width: this.selectedOptionId === opt.id ? 1.25 : 0.75,
      color: this.selectedOptionId === opt.id ? this.palette.control : this.palette.lineSubtle,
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
        .fontColor(this.palette.ink3)
        .constraintSize({ minWidth: 64 });
      Text(value)
        .fontSize(scaledFont(12.5, this.textStep()))
        .fontFamily(mono ? MONO_FONT_FAMILY : undefined)
        .fontColor(this.palette.ink)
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
            placeholder: this.isPlanApproval(item)
              ? overviewStrings(this.lang).detailNotePlaceholderPlan
              : (item.kind === 'message' && item.inboxItem !== undefined && homeMessageViewModeOf(item.inboxItem) === 'question'
                ? overviewStrings(this.lang).detailAnswerPlaceholder
                : overviewStrings(this.lang).detailNotePlaceholder),
          })
            .height(38)
            .fontSize(scaledFont(13.5, this.textStep()))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .padding({ left: 12, right: 12 })
            .onChange((val: string): void => { this.noteText = val; });
        }

        // Action buttons tailored to item kind
        if (item.kind === 'blocking' && item.needItem !== undefined && this.isPlainPermission(item)) {
          this.PlainPermissionDockButtons(item, item.needItem, this.activeRequestOf(item.needItem)!.entry!.permission!);
        } else if (item.kind === 'blocking' && item.needItem !== undefined && this.isPlanApproval(item)) {
          this.PlanDockButtons(item, item.needItem, this.activeRequestOf(item.needItem)!.entry!.permission!);
        } else if (item.kind === 'bot_delivery' && item.botRequest !== undefined) {
          this.BotDeliveryDockButtons(item, item.botRequest);
        } else if (item.kind === 'message' && item.inboxItem !== undefined) {
          this.AgentInboxDockButtons(item, item.inboxItem);
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 680 })
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, dockBlurOptions(this.isDark, this.palette.card))
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 12, color: this.isDark ? '#40000000' : '#16000000', offsetY: 3 })
      .clip(true);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ left: 12, right: 12, bottom: this.embedded ? 12 : (this.bottomInset + 10) });
  }

  @Builder
  private PlainPermissionDockButtons(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    Row({ space: 8 }) {
      Text(overviewStrings(this.lang).detailLater)
        .fontSize(scaledFont(13, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => { void this.deferActiveItem(item); });

      if (batchDenyOption(perm) !== undefined) {
        Text(overviewStrings(this.lang).detailDeny)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.dangerTint)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.submitPlainPermission(item, need, perm, batchDenyOption(perm)!); });
      }

      if (this.findAllowAlwaysOption(perm) !== undefined) {
        Text(this.grantLabel(this.findAllowAlwaysOption(perm)!))
          .fontSize(scaledFont(13, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .padding({ left: 11, right: 11, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.submitPlainPermission(item, need, perm, this.findAllowAlwaysOption(perm)!); });
      }

      if (batchAllowOnceOption(perm) !== undefined || perm.options.length > 0) {
        Text(overviewStrings(this.lang).detailAllowOnce)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(permissionRiskOf(perm) === 'destructive' ? this.palette.danger : this.palette.control)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => {
            const opt = batchAllowOnceOption(perm) ?? perm.options[0];
            void this.submitPlainPermission(item, need, perm, opt);
          });
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private PlanDockButtons(item: UnifiedReviewItem, need: NeedItem, perm: PermissionRequest) {
    Row({ space: 8 }) {
      Text(overviewStrings(this.lang).detailRequestChanges)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line })
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => { void this.submitPlanDecision(item, need, perm, false); });

      Text(overviewStrings(this.lang).detailApprovePlan)
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .textAlign(TextAlign.Center)
        .layoutWeight(1)
        .padding({ top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.control)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => { void this.submitPlanDecision(item, need, perm, true); });
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private BotDeliveryDockButtons(item: UnifiedReviewItem, req: BotRequest) {
    this.BotDeliveryActionsRow(
      item,
      req,
      req.delivery !== undefined ? botDeliveryAvailableActions(req.delivery) : [],
    );
  }

  @Builder
  private BotDeliveryActionsRow(item: UnifiedReviewItem, req: BotRequest, actions: BotDeliveryAction[]) {
    Row({ space: 8 }) {
      if (actions.includes('discard') || req.delivery?.held === true) {
        Text(overviewStrings(this.lang).detailBotDeliveryDiscard)
          .fontSize(scaledFont(13, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.dangerStrong)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.dangerTint)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => {
            if (this.submitting) return;
            confirmBotDiscard(this.getUIContext(), this.palette, this.lang,
              (): void => { void this.submitBotDelivery(item, req, 'discard'); });
          });
      }

      if (actions.includes('push_pr') || req.delivery?.held === true) {
        Text(overviewStrings(this.lang).detailBotDeliveryPushPr)
          .fontSize(scaledFont(13, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line })
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.submitBotDelivery(item, req, 'push_pr'); });
      }

      if (actions.includes('continue') || req.delivery?.held === true) {
        Text(overviewStrings(this.lang).detailBotDeliveryContinue)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.control)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.submitBotDelivery(item, req, 'continue'); });
      } else {
        Text(req.delivery?.base && req.delivery.base.length > 0
          ? overviewStrings(this.lang).detailBotDeliveryMerge.replace('{base}', req.delivery.base)
          : overviewStrings(this.lang).detailBotDeliveryMergeAny)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.control)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => { void this.submitBotDelivery(item, req, 'merge'); });
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private AgentInboxDockButtons(item: UnifiedReviewItem, msg: AgentInboxItem) {
    Row({ space: 8 }) {
      Text(overviewStrings(this.lang).detailLater)
        .fontSize(scaledFont(13, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => { void this.deferActiveItem(item); });

      if (homeMessageViewModeOf(msg) === 'approval' || msg.kind === 'failed') {
        Text(msg.kind === 'failed' ? overviewStrings(this.lang).detailArchive : overviewStrings(this.lang).detailDecline)
          .fontSize(scaledFont(13.5, this.textStep()))
          .fontWeight(FontWeight.Medium)
          .fontColor(msg.kind === 'failed' ? this.palette.ink : this.palette.dangerStrong)
          .padding({ left: 13, right: 13, top: 10, bottom: 10 })
          .borderRadius(11)
          .backgroundColor(msg.kind === 'failed' ? this.palette.subtle : this.palette.dangerTint)
          .opacity(this.submitting ? 0.5 : 1)
          .onClick((): void => {
            void this.submitAgentInbox(item, msg, msg.kind === 'failed' ? 'archive' : 'decline');
          });
      }

      Text(this.primaryLabel(msg))
        .fontSize(scaledFont(13.5, this.textStep()))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .textAlign(TextAlign.Center)
        .layoutWeight(1)
        .padding({ top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.control)
        .opacity(this.submitting ? 0.5 : 1)
        .onClick((): void => this.handlePrimaryInboxSubmit(item, msg));
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }
}
