// Global swipeable RequestSheet modal pager allowing every pending request across all computers
// to be answered in-place without leaving the current screen.

import type { LinkApproval } from './ElicitationCards';
import {
  AnswerNotShown,
  AnswerPause,
  askedRequestOf,
  DrawnItem,
  extractLastAgentMessage,
  inboxFilterMatches,
  inboxNeedCategoryOf,
  IOS_PARITY_UI,
  pagerIndex,
  planBuildOptions,
  planFeedbackOption,
  requestAnswerId,
  requestTakes,
  SecondTap,
  sendAnswer,
  taskNeedKey,
} from '@yuyu/kit';
import type {
  AnswerCheck,
  AskedRequest,
  ArtifactSummary,
  DecisionEntry,
  ElicitationFormValue,
  GenUiEntry,
  GenUiStateMap,
  InboxNeedFilter,
  OpenRequest,
  QuestionAnswer,
  TaskViewSummary,
} from '@yuyu/kit';
import type { AnswerOutcome, AppStore } from '../state/AppStore';
import { accountScopeKey, accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import { needCardIdentity } from '../yuyu/parity/YuyuNeedModel';
import type { BotActionError } from '../state/BotActionFeedback';
import {
  evaluateAnswerOutcome,
  formatRequestAnswerError,
  isNotFoundAnswerError,
} from '../state/RequestAnswerFeedback';
import { HostRequestNotStarted, ownAnswers } from '../state/HostSessions';
import type { RevisionTarget } from '../state/ArtifactRevision';
import { backSteps } from '../state/BackSteps';
import { pendingPlanKey } from '../state/RequestStore';
import type { NeedItem, PendingSessionAskState, RequestPlanDraft, RequestPlanEdit } from '../state/RequestStore';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import { overviewStrings } from '../theme/OverviewStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { routineCopy } from '../theme/RoutineStrings';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { ANSWER_WAIT_OPACITY, showSwitchedTitle } from './AnswerSwitch';
import { EmbeddedArtifactViewer } from './ArtifactLinkHosts';
import type { LinkedArtifact } from './ArtifactLinkHosts';
import { BotChannelReplyCard, BotDeliveryCard, BotWorkRequestCard } from './BotThreadCardsV2';
import { DecisionCompareSheet } from './DecisionCards';
import { ElicitationCard } from './ElicitationCards';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { QuestionCard, QuestionDraft } from './QuestionCard';
import { NeedSourceMark } from './RequestBar';
import { needItemSummary } from './RequestCopy';
import { ReviewItemTitle } from './ReviewItemTitle';
import { RequestDock } from './RequestDock';
import { TurnDots } from './TurnDots';
import { GenUiCard } from './WorkflowGenUiCards';
import { Scrim } from './Scrim';

function formatShortRelativeClock(ts: number, lang: AppLanguage): string {
  if (ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return lang === 'zh-CN' ? '刚刚' : 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return lang === 'zh-CN' ? `${mins} 分钟前` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return lang === 'zh-CN' ? `${hrs} 小时前` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return lang === 'zh-CN' ? `${days} 天前` : `${days}d`;
}

@Component
export struct RequestSheet {
  @ObjectLink @Watch('onItemsChanged') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  @Prop initialItemId: string = '';
  // An inline card never pages to a neighbour, even when its request disappears.
  inlineCurrent?: () => boolean;
  inlineLinkVisible?: () => boolean;
  private linkVisit: number = 0;
  private cleared?: () => boolean;
  onOpenArtifactLink?: (url: string, host: string) => void;
  questionDraft?: QuestionDraft;
  @Prop @Watch('syncProtection') inlineVisible: boolean = true;
  @BuilderParam inlineTask?: (item: NeedItem, view: TaskViewSummary) => void;
  private protectedPage: string = '';
  private pagerCurrent?: () => boolean;
  @Prop scopeHostId: string | null = null;
  @Prop inboxFilter: InboxNeedFilter = 'all';
  @State activeIndex: number = 0;
  /** The request shown took the place of one handled elsewhere a moment ago; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @State titleOpacity: number = 1;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
    const item = this.current();
    if (waits && !this.pause.isOpening && !this.pause.isRevealing && item !== undefined) {
      const summary = needItemSummary(item, this.askStateFor(item), this.taskViewFor(item), this.lang);
      showSwitchedTitle(this.getUIContext(), `${item.title}, ${summary}`, this.store.reduceMotion,
        (opacity: number): void => { this.titleOpacity = opacity; });
    }
  });
  /** `NeedItem.id` of the item shown: it stays while others come and go around it. */
  @State shownId: string = '';
  /** The item on the screen, as its title tells; see `ReviewItemTitle`. */
  private drawn: DrawnItem = new DrawnItem();
  @State redraws: number = 0;
  @State justSaidExpanded: boolean = false;
  @State compareDecision: DecisionEntry | null = null;
  @State compareInitialOptionId: string = '';
  @State compareHostId: string = '';
  @State compareSessionId: string = '';
  private compareItem: NeedItem | undefined = undefined;
  private compareRequest: OpenRequest | undefined = undefined;
  private closed: boolean = false;
  private compareCheck: AnswerCheck | undefined = undefined;
  private secondTap: SecondTap = new SecondTap();
  private answering: boolean = false;
  @State private preview: LinkedArtifact | undefined = undefined;
  @State private previewOpen: boolean = false;
  private pendingLink: number | undefined = undefined;
  private linkAnswerId: string = '';
  onDismiss: () => void = () => {};
  onOpenItem: (item: NeedItem) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onRevise?: (target: RevisionTarget, prompt: string) => void;

  aboutToAppear(): void {
    this.closed = false;
    this.cleared = undefined;
    if (!this.inlineCurrent) this.store.refreshPendingAsks();
    const list = this.items();
    if (this.initialItemId.length > 0) {
      const found = list.findIndex((it: NeedItem): boolean => it.id === this.initialItemId);
      if (found >= 0) {
        this.activeIndex = found;
      }
    }
    this.shownId = this.pagerId(this.current());
    this.secondTap.choose(this.shownAnswerId());
    this.pause.setActive(this.hostForeground);
    this.pauseIfMoved();
    this.syncProtection();
    this.ensureJustSaidLoaded();
  }

  private pagerStamp(item: NeedItem | undefined): string {
    if (this.closed || !this.store.requestSheetOpen || !item?.hostOnline || !this.hostForeground ||
      !this.store.inForeground || securityLock.isLocked) return '';
    const request = this.activeRequestOf(item);
    if (!request) return '';
    const home = item.botHomeHostId;
    return JSON.stringify([this.store.requestSheetVisit, accountScopeKey(), accountSession.sessionGeneration,
      this.store.workflowOwner(), securityLock.lockCount, this.store.hostPairingKey(item.hostId),
      this.store.hostConnectionGeneration(item.hostId), home ? this.store.hostPairingKey(home) : '',
      home ? this.store.hostConnectionGeneration(home) : 0, needCardIdentity(item, request)]);
  }

  // A swipe back to the same request starts a new visit. Unrelated inbox updates do not.
  private protectPager(): void {
    const item = this.closed ? undefined : this.current();
    const stamp = this.pagerStamp(item);
    if (stamp === this.protectedPage) return;
    this.pagerCurrent = undefined;
    this.protectedPage = stamp;
    if (this.closed) return;
    this.redraws++;
    if (!stamp || !item) return;
    const request = this.activeRequestOf(item);
    const current = (): boolean => {
      if (this.pagerCurrent !== current || this.answersWait || this.pagerStamp(this.current()) !== stamp) return false;
      const state = this.askStateFor(item);
      return !state?.loading && !state?.failure && !state?.answeredHere &&
        !state?.answeredRequestIds?.includes(request?.id ?? '') &&
        (!item.sessionId || !this.store.readingPendingAsks(item.sessionId));
    };
    this.pagerCurrent = current;
  }

  // A source opened over this page answers the same request with its own checks.
  private syncProtection(): void {
    if (IOS_PARITY_UI && !this.inlineCurrent) {
      this.protectPager();
      return;
    }
  }

  /** Stays on the item shown, or takes the one in its place once it is gone. */
  onItemsChanged(): void {
    const index = this.safeIndex();
    const item = this.items()[index];
    if (this.pendingLink !== undefined && (!item || this.linkAnswerId !== this.answerIdOf(item))) {
      this.resetPreview();
    }
    const id = this.pagerId(item);
    if (this.activeIndex !== index) this.activeIndex = index;
    this.pauseIfMoved();
    if (IOS_PARITY_UI && !this.inlineCurrent) this.protectPager();
    if (this.shownId === id) {
      // Start the tap guard when a new grant revision appears under the same pager item.
      if (item?.request?.kind === 'bot_target_access') this.secondTap.show(this.answerIdOf(item), Date.now());
      return;
    }
    this.shownId = id;
    this.secondTap.show(this.shownAnswerId(), Date.now());
    this.justSaidExpanded = false;
    this.ensureJustSaidLoaded();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.cancelLink();
    this.pause.dispose();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
    if (IOS_PARITY_UI && !this.inlineCurrent) this.protectPager();
  }

  private pauseIfMoved(): void {
    const item = this.current();
    this.pause.show(item === undefined ? undefined : this.askedOf(item));
  }

  private askedOf(item: NeedItem): AskedRequest {
    const req = this.activeRequestOf(item);
    if (req !== undefined) return askedRequestOf(item.sessionId ?? item.id, req);
    if (item.task !== undefined) {
      const view = this.taskViewFor(item);
      const need = view !== undefined && view.needs.length > 0 ? view.needs[0] : undefined;
      if (need !== undefined) {
        return { key: `${item.id}\n${taskNeedKey(need)}`, answers: [], loading: false };
      }
    }
    return { key: item.id, answers: [], loading: true };
  }

  private pagerId(item?: NeedItem): string {
    if (!item) return '';
    return this.scopeHostId === null && this.store.requestSheetGroup ?
      this.store.requestSheetKey(item.hostId, item.id) : item.id;
  }

  private items(): NeedItem[] {
    const raw = this.scopeHostId !== null
      ? this.store.globalNeedItems([this.scopeHostId])
      : this.store.globalNeedItems();
    if (this.inlineCurrent) {
      const match = raw.filter(item => item.hostId === this.scopeHostId && item.id === this.initialItemId);
      return match.length === 1 ? match : [];
    }
    const group = this.scopeHostId === null ? this.store.requestSheetGroup : null;
    if (group) {
      // A pending session placeholder can expand into several requests during the read.
      return raw.filter((item: NeedItem): boolean => group.has(this.pagerId(item)) ||
        (!!item.sessionId && group.has(this.store.requestSheetKey(item.hostId, item.sessionId))));
    }
    if (this.inboxFilter === 'all') return raw;
    return raw.filter((item: NeedItem): boolean =>
      inboxFilterMatches(inboxNeedCategoryOf(item.request, item.session?.needsYouReason), this.inboxFilter));
  }

  private safeIndex(): number {
    const list = this.items();
    if (list.length === 0) return 0;
    if (this.shownId.length > 0) {
      // A session is listed by its requests once they are read.
      const expanded = list.findIndex((it: NeedItem): boolean =>
        this.pagerId(it) === this.shownId || this.pagerId(it).startsWith(`${this.shownId}::`));
      if (expanded >= 0) return expanded;
    }
    return pagerIndex(list.map((it: NeedItem): string => this.pagerId(it)), this.shownId, this.activeIndex);
  }

  private current(): NeedItem | undefined {
    const list = this.items();
    if (list.length === 0) return undefined;
    return list[this.safeIndex()];
  }

  private step(delta: number): void {
    const len = this.items().length;
    if (len <= 1) return;
    this.linkVisit++;
    this.resetPreview();
    const next = (this.safeIndex() + delta + len) % len;
    this.activeIndex = next;
    this.shownId = this.pagerId(this.items()[next]);
    this.secondTap.choose(this.shownAnswerId());
    this.pause.choose();
    this.pauseIfMoved();
    if (IOS_PARITY_UI && !this.inlineCurrent) this.protectPager();
    this.justSaidExpanded = false;
    this.ensureJustSaidLoaded();
  }

  private askStateFor(item: NeedItem): PendingSessionAskState | undefined {
    if (item.sessionId === undefined) return undefined;
    return this.store.pendingAsksBySession[item.sessionId];
  }

  private taskViewFor(item: NeedItem): TaskViewSummary | undefined {
    if (item.task === undefined) return undefined;
    return this.store.taskViewFor(item.hostId, item.task.id);
  }

  private activeRequestOf(item: NeedItem): OpenRequest | undefined {
    if (item.request !== undefined) return item.request;
    const state = this.askStateFor(item);
    if (state !== undefined && state.requests.length > 0) {
      return state.requests[0];
    }
    return undefined;
  }

  /** Names the item together with what it asks; the title drawn for it carries this. */
  private answerIdOf(item: NeedItem, originalRequest?: OpenRequest): string {
    const request = originalRequest ?? this.activeRequestOf(item);
    const id = JSON.stringify([item.hostId, item.sessionId ?? '', item.id, requestAnswerId(request)]);
    const work = request?.entry?.botWorkRequest;
    const form = request?.entry?.genUi;
    const plan = work?.step?.permission ?? request?.entry?.permission;
    if (plan?.plan === undefined && form === undefined) return id;
    // A replacement step or form can reuse the outer entry while its preview is open.
    return JSON.stringify([this.store.workflowOwner(), item.hostId, item.sessionId, id,
      this.store.hostPairingKey(item.hostId), work?.workHostId ? this.store.hostPairingKey(work.workHostId) : '',
      work?.id, work?.workHostId, work?.workSessionId, work?.step?.id, plan?.requestId, plan?.planVersion, form?.id]);
  }

  private planEdit(item: NeedItem, request: OpenRequest): RequestPlanEdit | undefined {
    const plan = request.entry?.botWorkRequest?.step?.permission ?? request.entry?.permission;
    if (!plan?.plan || !item.sessionId) return undefined;
    const key = pendingPlanKey(request);
    if (!key) return undefined;
    const scope = this.answerIdOf(item);
    const original = this.askStateFor(item);
    const resolutionScope = original?.resolutionScope;
    if (!resolutionScope || original?.answeredHere) return undefined;
    const saved = original?.planDrafts?.get(key);
    const edit: RequestPlanEdit = {
      save: (optionId: string, feedback: string, keepMode: boolean): void => {
        const state = this.askStateFor(item);
        if (this.drawn.id !== scope || !state || state.resolutionScope !== resolutionScope || state.answeredHere) return;
        const current = state.requests.find(r => r.id === request.id);
        if (!current || (current !== request && pendingPlanKey(current) !== key)) return;
        if (!state.planDrafts) state.planDrafts = new Map<string, RequestPlanDraft>();
        state.planDrafts.set(key, { scope, optionId, feedback, keepMode });
      },
    };
    if (saved?.scope === scope) {
      const valid = planBuildOptions(plan.options).some(option => option.optionId === saved.optionId);
      const acceptsFeedback = planFeedbackOption(plan.options) !== undefined;
      edit.draft = {
        scope, optionId: valid ? saved.optionId : '', feedback: acceptsFeedback ? saved.feedback : '',
        keepMode: acceptsFeedback && saved.keepMode,
      };
    }
    return edit;
  }

  private shownAnswerId(): string {
    const item = this.current();
    return item === undefined ? '' : this.answerIdOf(item);
  }

  /**
   * A builder keeps the item it was called with, so this is the `ForEach` key of all that is drawn
   * from it: another item is drawn anew as a whole, name, request and buttons.
   */
  private revisionOf(item: NeedItem): string {
    const state = this.askStateFor(item);
    const entry = this.activeRequestOf(item)?.entry;
    const step = entry?.botWorkRequest?.step?.permission;
    const plan = step?.plan !== undefined ? step : undefined;
    // A refresh keeps the current request visible. Rebuilding it would cancel an edit in progress.
    const reading = plan !== undefined || entry?.permission?.plan !== undefined || entry?.genUi !== undefined
      ? undefined : state;
    return [
      `${this.redraws}`, this.answerIdOf(item), item.title, item.projectName, item.hostName, `${item.hostOnline}`,
      `${reading?.loading === true}`, `${reading?.failure !== undefined}`,
      needItemSummary(item, state, this.taskViewFor(item), this.lang),
      // Its changes, plan and answers may change while the line that names it stays.
      JSON.stringify(entry?.permission ?? plan) ?? '',
    ].join('\u0001');
  }

  /** Goes along with an answer of `item` to where it is sent, and stops it there when another item is shown. */
  private checkFor(item: NeedItem): AnswerCheck {
    const id = this.answerIdOf(item);
    const pager = this.pagerCurrent;
    const req = this.activeRequestOf(item);
    const permission = JSON.stringify(req?.entry?.permission);
    return (sentTo: string): void => {
      const shown = this.current();
      if (this.closed || (IOS_PARITY_UI && !this.inlineCurrent && !pager?.())) throw new AnswerNotShown('');
      if ((!this.inlineCurrent || (this.inlineVisible && this.inlineCurrent())) && this.hostForeground && !this.answersWait &&
        shown !== undefined && shown.hostOnline &&
        this.answerIdOf(shown) === id && this.drawn.id === id &&
        JSON.stringify(this.activeRequestOf(shown)?.entry?.permission) === permission &&
        req !== undefined && requestTakes(req, sentTo)) {
        // Without a word: the first tap was sent.
        if (this.secondTap.drops(id, Date.now())) throw new AnswerNotShown('');
        return;
      }
      this.redraws += 1;
      const text = overviewStrings(this.lang).detailItemChanged;
      this.store.showToast(text, '', undefined, 'alert');
      throw new AnswerNotShown(text);
    };
  }

  // Only a dismissal caused by the host settling the last request keeps the link alive.
  private dismissIfClear(): void {
    if (this.closed || !this.store.requestSheetOpen || this.current()) return;
    const page = backSteps.page;
    const tab = backSteps.tab;
    this.cleared = (): boolean => page === backSteps.page && tab === backSteps.tab;
    this.onDismiss();
  }

  private linkPage(): () => boolean {
    if (this.inlineLinkVisible) return this.inlineLinkVisible;
    const store = this.store;
    const sheet = store.requestSheetVisit;
    const visit = this.linkVisit;
    return (): boolean => sheet === store.requestSheetVisit && visit === this.linkVisit &&
      (this.cleared ? this.cleared() : !this.closed && store.requestSheetOpen);
  }

  private linkFor(item: NeedItem, req: OpenRequest): LinkApproval {
    const key = this.answerIdOf(item, req);
    const original = this.askStateFor(item);
    const pager = this.pagerCurrent;
    const permission = JSON.stringify(req.entry?.permission);
    return { store: this.store, sessionId: item.sessionId!, visible: this.linkPage(), check: this.checkFor(item),
      current: (): boolean => !this.closed && !this.answering && !this.answersWait && this.hostForeground &&
        (this.inlineCurrent ? this.inlineVisible && this.inlineCurrent() : !IOS_PARITY_UI || pager?.() === true) &&
        key === this.shownAnswerId() && this.drawn.id === key &&
        JSON.stringify(this.activeRequestOf(this.current()!)?.entry?.permission) === permission,
      finish: (): void => this.handleAnswered(item, req, original) };
  }

  /** Sends an answer given on a card that does not take the check itself, then moves on. */
  private async answerOnCard(item: NeedItem, send: (check: AnswerCheck) => Promise<AnswerOutcome>): Promise<void> {
    if (this.closed || this.answering || this.answersWait || !this.hostForeground) return;
    const req = this.activeRequestOf(item);
    const key = this.answerIdOf(item);
    const draft = req?.kind === 'questions' ? this.questionDraft : undefined;
    this.answering = true;
    const original = this.askStateFor(item);
    try {
      const outcome = await send(this.checkFor(item));
      if (outcome === undefined) return;
      const decision = evaluateAnswerOutcome(outcome, this.lang);
      // The reply can arrive after a disconnect has removed this card.
      if (decision.leaveRequest) draft?.discard();
      if (this.closed || key !== this.shownAnswerId()) return;
      if (!decision.leaveRequest) {
        if (item.sessionId !== undefined) this.store.clearActionIssue(item.sessionId);
        if (decision.message.length > 0) {
          this.store.showToast(decision.message, '', undefined, 'alert', 4.5);
        }
        return;
      }
    } catch (err) {
      const gone = isNotFoundAnswerError(err as Object);
      if (gone) draft?.discard();
      if (this.closed || key !== this.shownAnswerId() || err instanceof AnswerNotShown) return;
      if (req?.kind === 'mcp_ask' && err instanceof HostRequestNotStarted) throw err;
      if (isNotFoundAnswerError(err as Object)) {
        this.store.showToast(this.store.requestsGoneText());
        this.handleAnswered(item, req, original);
        return;
      }
      if (item.sessionId !== undefined) this.store.clearActionIssue(item.sessionId);
      this.store.showToast(formatRequestAnswerError(err as BotActionError, this.lang), '', undefined, 'alert', 4.5);
      return;
    } finally {
      this.answering = false;
    }
    this.handleAnswered(item, req, original);
  }

  private lastAgentMessageFor(item: NeedItem): string {
    if (item.sessionId === undefined) return '';
    const thread = this.store.threads[item.sessionId];
    const outputs = this.store.sessionOutputsFor(item.hostId, item.sessionId);
    return extractLastAgentMessage(thread?.entries, outputs?.reply);
  }

  private ensureJustSaidLoaded(): void {
    // The list uses cached context. Only the single open pager fetches extra output.
    if (this.inlineCurrent) return;
    const item = this.current();
    if (item === undefined || item.sessionId === undefined || !item.hostOnline) return;
    const req = this.activeRequestOf(item);
    if (req === undefined || req.kind !== 'permission') return;
    if (this.lastAgentMessageFor(item).length > 0) return;
    void this.store.refreshSessionOutputs(item.hostId, item.sessionId, item.session?.updatedAt ?? item.askedAt);
  }

  private justSaidFadeStart(): string {
    return '#00' + this.approvalPalette().subtle.substring(1);
  }

  private handleAnswered(item: NeedItem, req: OpenRequest | undefined, original?: PendingSessionAskState): void {
    // A pending session can already have another first request when the old reply arrives.
    if (this.closed || req === undefined || this.shownAnswerId() !== this.answerIdOf(item, req) ||
      (this.inlineCurrent && !this.inlineCurrent())) return;
    const index = this.safeIndex();
    if (item.sessionId !== undefined) {
      const formId = req.kind === 'mcp_ask' ? req.entry?.permission?.requestId : undefined;
      this.store.markRequestAnsweredOptimistically(item.sessionId, req.id, formId, original);
    }
    this.justSaidExpanded = false;
    if (this.items().length === 0) {
      this.onDismiss();
    } else {
      this.activeIndex = index;
      this.onItemsChanged();
      this.ensureJustSaidLoaded();
    }
  }

  private cancelLink(): void {
    if (this.pendingLink === undefined) return;
    this.store.dropArtifactLink(this.pendingLink);
    this.pendingLink = undefined;
    this.linkAnswerId = '';
  }

  private resetPreview(): void {
    this.cancelLink();
    this.previewOpen = false;
    this.preview = undefined;
  }

  private artifactOpener(item: NeedItem): ((url: string, workHostId?: string) => void) | undefined {
    if (item.hostId.length === 0) return undefined;
    const id = this.answerIdOf(item);
    return (url: string, workHostId?: string): void => {
      if (id !== this.drawn.id || id !== this.shownAnswerId()) return;
      if (this.inlineCurrent && this.onOpenArtifactLink) {
        if (this.inlineVisible && this.inlineCurrent()) this.onOpenArtifactLink(url, workHostId || item.hostId);
        return;
      }
      const link = this.store.openArtifactLink(url, workHostId || item.hostId,
        (art: ArtifactSummary, inTrash: boolean, place: string): void => {
          if (link !== this.pendingLink || id !== this.shownAnswerId()) return;
          this.preview = { art, inTrash, place };
          this.previewOpen = true;
        });
      this.linkAnswerId = id;
      this.pendingLink = link;
    };
  }

  // Leave the request mounted so its local feedback and pending form save survive the preview.
  @Builder
  private ArtifactPreview() {
    if (this.preview !== undefined) {
      EmbeddedArtifactViewer({
        store: this.store,
        art: this.preview.art,
        inTrash: this.preview.inTrash,
        initialPlace: this.preview.place,
        openLatest: true,
        palette: this.palette,
        language: this.lang,
        isDark: this.isDark,
        onClose: (): void => { this.previewOpen = false; },
        onOpenSession: (sessionId: string): void => {
          this.onDismiss();
          this.onOpenSession(sessionId);
        },
        onRevise: this.onRevise,
      });
    }
  }

  private jumpLabel(item: NeedItem): string {
    const ps = projectStrings(this.lang);
    if (item.kind === 'bot_work' && item.botName !== undefined && item.botName.length > 0) {
      return ps.openBotName.replace('{name}', item.botName);
    }
    if (item.kind === 'task') {
      return ps.openTask;
    }
    if (item.kind === 'routine_run') {
      return routineCopy(this.lang).openRun;
    }
    return ps.openSession;
  }

  private headerSubtitle(item: NeedItem): string {
    const parts: string[] = [];
    if (item.projectName.length > 0) parts.push(item.projectName);
    if (item.parentTitle !== undefined && item.parentTitle.length > 0) parts.push(item.parentTitle);
    parts.push(item.hostName);
    const clock = formatShortRelativeClock(item.askedAt, this.lang);
    if (clock.length > 0) parts.push(clock);
    return parts.join(' · ');
  }

  @Builder
  private JustSaidBlock(message: string) {
    Column({ space: 4 }) {
      Text(requestStrings(this.lang).itJustSaid)
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().ink3);

      Stack({ alignContent: Alignment.Bottom }) {
        Text(message)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .lineHeight(scaledFont(18.5, this.textSizeIndex))
          .fontColor(this.approvalPalette().ink2)
          .maxLines(this.justSaidExpanded ? 500 : 3)
          .textOverflow({ overflow: TextOverflow.Clip })
          .width('100%');

        if (!this.justSaidExpanded) {
          Column()
            .width('100%')
            .height(22)
            .hitTestBehavior(HitTestMode.None)
            .linearGradient({
              angle: 180,
              colors: [
                [this.justSaidFadeStart(), 0],
                [this.approvalPalette().subtle, 1],
              ],
            });
        }
      }
      .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 9, bottom: 9 })
    .borderRadius(12)
    .backgroundColor(this.approvalPalette().subtle)
    .border({ width: 0.5, color: this.approvalPalette().lineSubtle })
    .margin({ bottom: 10 })
    .onClick((): void => {
      this.justSaidExpanded = !this.justSaidExpanded;
    });
  }

  @Builder
  private ResolvedRequestBody(item: NeedItem, req: OpenRequest) {
    Column({ space: 0 }) {
      if (!req.answeredInline && item.sessionId !== undefined) {
        RequestDock({
          store: this.store,
          linkVisible: this.linkPage(),
          sessionId: item.sessionId,
          hostId: item.hostId,
          hostName: item.hostName,
          agentName: item.session?.agentName ?? '',
          folder: item.folder,
          requests: [req],
          planEdit: this.planEdit(item, req),
          online: item.hostOnline,
          palette: this.approvalPalette(),
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          hideReplyInstead: true,
          inSheet: true,
          isBotWork: item.kind === 'bot_work',
          onOpenRequest: (): void => {
            this.onDismiss();
            this.onOpenSession(item.sessionId!);
          },
          check: this.checkFor(item),
          onAnswered: (): void => this.handleAnswered(item, req),
          onOpenDecisionCompare: (decEntry: DecisionEntry, selectedOptionId: string): void => {
            this.compareItem = item;
            this.compareRequest = req;
            this.compareCheck = this.checkFor(item);
            this.compareDecision = decEntry;
            this.compareInitialOptionId = selectedOptionId;
            this.compareHostId = item.hostId;
            this.compareSessionId = item.sessionId ?? '';
          },
          onOpenArtifactLink: this.artifactOpener(item),
        });
      } else if (req.kind === 'questions' && req.entry?.question !== undefined && item.sessionId !== undefined) {
        QuestionCard({
          question: req.entry.question,
          draft: this.questionDraft,
          agentId: item.session?.agentId ?? '',
          agentName: item.session?.agentName ?? '',
          palette: this.approvalPalette(),
          strings: stringsFor(this.lang),
          textSizeIndex: this.textSizeIndex,
          online: item.hostOnline,
          isDark: this.isDark,
          onSubmit: (requestId: string, answers: QuestionAnswer[]): Promise<void> =>
            this.answerOnCard(item, (check: AnswerCheck): Promise<AnswerOutcome> =>
              this.store.submitQuestion(item.sessionId!, requestId, answers, check)),
        });
      } else if (req.kind === 'mcp_ask' && req.entry?.permission !== undefined && item.sessionId !== undefined) {
        ElicitationCard({
          request: req.entry.permission,
          palette: this.approvalPalette(),
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          online: item.hostOnline,
          isDark: this.isDark,
          onSubmitForm: (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> =>
            this.answerOnCard(item, (check: AnswerCheck): Promise<AnswerOutcome> =>
              this.store.submitElicitationForm(item.sessionId!, requestId, values, check)),
          onRespondOption: (requestId: string, optionId: string): Promise<void> =>
            this.answerOnCard(item, (check: AnswerCheck): Promise<AnswerOutcome> =>
              this.store.resolvePermission(item.sessionId!, requestId, optionId, undefined, check)),
          linkApproval: (): LinkApproval => this.linkFor(item, req),
        });
      } else if (req.kind === 'bot_channel_reply' && req.entry?.botChannelReply !== undefined) {
        BotChannelReplyCard({
          store: this.store,
          hostId: item.hostId,
          entry: req.entry.botChannelReply,
          online: item.hostOnline,
          palette: this.approvalPalette(),
          lang: this.lang,
          isDark: this.isDark,
          check: this.checkFor(item),
          onAnswered: (): void => this.handleAnswered(item, req),
        });
      } else if (req.kind === 'bot_work_request' && req.entry?.botWorkRequest !== undefined &&
        item.sessionId !== undefined) {
        BotWorkRequestCard({
          store: this.store,
          linkVisible: this.linkPage(),
          planEdit: this.planEdit(item, req),
          onOpenArtifactLink: this.artifactOpener(item),
          hostId: item.hostId,
          sessionId: item.sessionId,
          entry: req.entry.botWorkRequest,
          palette: this.approvalPalette(),
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => {
            this.onDismiss();
            this.onOpenSession(fid);
          },
          check: this.checkFor(item),
          onAnswered: (): void => this.handleAnswered(item, req),
        });
      } else if (req.kind === 'bot_delivery' && req.entry?.botDelivery !== undefined) {
        BotDeliveryCard({
          store: this.store,
          hostId: item.hostId,
          entry: req.entry.botDelivery,
          online: item.hostOnline,
          palette: this.approvalPalette(),
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fid: string): void => {
            this.onDismiss();
            this.onOpenSession(fid);
          },
          check: this.checkFor(item),
          onAnswered: (): void => this.handleAnswered(item, req),
        });
      } else if (req.kind === 'genui' && req.entry?.genUi !== undefined && item.sessionId !== undefined) {
        GenUiCard({
          store: this.store,
          hostId: item.hostId,
          sessionId: item.sessionId!,
          entry: req.entry.genUi,
          readLiveEntry: (sessionId: string, entryId: string): GenUiEntry | undefined =>
            this.store.pendingAsksBySession[sessionId]?.requests.find((r: OpenRequest): boolean =>
              r.kind === 'genui' && r.entry?.genUi?.id === entryId)?.entry?.genUi,
          onOpenArtifactLink: this.artifactOpener(item),
          online: item.hostOnline,
          palette: this.approvalPalette(),
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onSaveState: (entryId: string, state: GenUiStateMap): Promise<boolean> =>
            this.store.genUiSaveState(item.sessionId!, entryId, state),
          onSubmitAction: async (
            entryId: string,
            action: string,
            state: GenUiStateMap,
            label?: string,
            summary?: string,
          ): Promise<boolean> => {
            let sent = false;
            await this.answerOnCard(item, async (check: AnswerCheck): Promise<AnswerOutcome> => {
              const outcome = await sendAnswer(entryId, check, (): Promise<AnswerOutcome> =>
                this.store.genUiSubmit(item.sessionId!, entryId, action, state, label, summary));
              sent = evaluateAnswerOutcome(outcome, this.lang).leaveRequest;
              return outcome;
            });
            return sent;
          },
          onDismiss: async (entryId: string): Promise<boolean> => {
            let sent = false;
            await this.answerOnCard(item, async (check: AnswerCheck): Promise<AnswerOutcome> => {
              const outcome = await sendAnswer(entryId, check, (): Promise<AnswerOutcome> =>
                this.store.genUiDismiss(item.sessionId!, entryId));
              sent = evaluateAnswerOutcome(outcome, this.lang).leaveRequest;
              return outcome;
            });
            return sent;
          },
          onPromote: (entryId: string): Promise<string | undefined> =>
            this.store.genUiPromote(item.sessionId!, entryId),
        });
      } else {
        Column({ space: 8 }) {
          Text(needItemSummary(item, this.askStateFor(item), undefined, this.lang))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .width('100%')
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.approvalPalette().subtle);
        }
        .width('100%');
      }
    }
    .width('100%');
  }

  @Builder
  private NeedBody(item: NeedItem) {
    if (!item.hostOnline) {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 16, tint: this.approvalPalette().warning });
          Text(projectStrings(this.lang).requestOfflineHost.replace('{host}', item.hostName))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.approvalPalette().subtle);
      }
      .width('100%');
    } else if (item.kind === 'task' && item.task !== undefined) {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'flowchart', iconSize: 16, tint: this.approvalPalette().att });
          Text(needItemSummary(item, undefined, this.taskViewFor(item), this.lang))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.approvalPalette().subtle);
      }
      .width('100%');
    } else if (this.activeRequestOf(item) !== undefined) {
      Column({ space: 0 }) {
        if (this.activeRequestOf(item)!.kind === 'permission' && this.lastAgentMessageFor(item).length > 0) {
          this.JustSaidBlock(this.lastAgentMessageFor(item));
        }
        this.ResolvedRequestBody(item, this.activeRequestOf(item)!);
      }
      .width('100%');
    } else if (this.askStateFor(item)?.loading === true) {
      Row({ space: 10 }) {
        TurnDots({
          phase: 'chase',
          color: this.approvalPalette().ink3,
          dotGridSize: 14,
          reduceMotion: this.store.reduceMotion,
        });
        Text(projectStrings(this.lang).readingRequest)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.approvalPalette().ink2);
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .padding({ top: 24, bottom: 24 });
    } else {
      Column({ space: 8 }) {
        Text(needItemSummary(item, this.askStateFor(item), undefined, this.lang))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.approvalPalette().ink2)
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.approvalPalette().subtle);
        if (item.sessionId !== undefined && this.askStateFor(item)?.failure !== undefined) {
          Button(projectStrings(this.lang).retry, { type: ButtonType.Normal })
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(10)
            .height(36)
            .onClick((): void => {
              this.store.refreshPendingAsks([item.sessionId!]);
            });
        }
      }
      .width('100%');
    }
  }

  @Builder
  private ItemPage(item: NeedItem) {
    Column({ space: 0 }) {
      // NeedHead: source mark, title, project/host/clock subtitle
      Row({ space: 10 }) {
        NeedSourceMark({
          store: this.store,
          item: item,
          markSize: 34,
          palette: this.approvalPalette(),
          isDark: this.isDark,
          showAskDot: true,
          ringColor: this.approvalPalette().card,
        });
        Column({ space: 2 }) {
          ReviewItemTitle({
            title: item.title,
            itemId: this.answerIdOf(item),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            lines: 1,
            titleSize: 15,
            weight: FontWeight.Medium,
            drawn: this.drawn,
          })
            .opacity(this.titleOpacity);
          Row({ space: 5 }) {
            HostIcon({
              platform: item.hostPlatform,
              iconSize: 11,
              tint: this.approvalPalette().ink3,
            });
            Text(this.headerSubtitle(item))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 14 })
      .alignItems(VerticalAlign.Center);

      // Scrollable interactive body
      Scroll() {
        Column() {
          this.NeedBody(item);
        }
        .width('100%')
        .enabled(!this.answersWait)
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .padding({ left: 16, right: 16, bottom: 12 });
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: 460 })
      .width('100%');

      // Footer jump action: "Open session" / "Open <Bot>" / "Open task"
      Row() {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            Text(this.jumpLabel(item))
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink);
            YuyuIcon({ icon: 'external', iconSize: 14, tint: this.approvalPalette().ink2 });
          }
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .height(44)
        .borderRadius(14)
        .backgroundColor(this.approvalPalette().subtle)
        .onClick((): void => {
          this.onDismiss();
          this.onOpenItem(item);
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 24 + this.bottomInset })
      .border({ width: { top: 0.5 }, color: this.approvalPalette().line });
    }
    .width('100%');
  }

  @Builder
  private InlineCard(item: NeedItem) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        NeedSourceMark({
          store: this.store, item: item, markSize: 34, palette: this.approvalPalette(), isDark: this.isDark,
          showAskDot: false, ringColor: this.approvalPalette().card,
        });
        Column({ space: 3 }) {
          ReviewItemTitle({
            title: item.title, itemId: this.answerIdOf(item), palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex, titleSize: 15, weight: FontWeight.Medium, drawn: this.drawn,
          });
          Text(this.headerSubtitle(item)).fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink3);
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        YuyuIcon({ icon: 'external', iconSize: 14, tint: this.approvalPalette().ink2 });
      }
      .width('100%').constraintSize({ minHeight: 44 })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(item.title + ' ' + this.jumpLabel(item))
      .onClick((): void => this.onOpenItem(item));
      Column() {
        if (this.inlineTask && item.task && item.hostOnline && this.taskViewFor(item)?.needs.length) {
          this.inlineTask(item, this.taskViewFor(item)!);
        } else {
          this.NeedBody(item);
        }
      }
      .width('100%').enabled(item.hostOnline && !this.answersWait)
      .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
    }
    .width('100%').padding({ left: 15, right: 15, top: 10, bottom: 14 })
    .backgroundColor(this.approvalPalette().card).borderRadius(24)
    .border({ width: 0.5, color: this.approvalPalette().line });
  }

  @Builder
  private Pager() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      if (this.current() === undefined) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'check', iconSize: 22, tint: this.approvalPalette().ok });
          Text(projectStrings(this.lang).allClear)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink);
        }
        .width('100%')
        .padding({ top: 28, bottom: 36 + this.bottomInset })
        .backgroundColor(this.approvalPalette().card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .onAppear((): void => {
          setTimeout((): void => this.dismissIfClear(), 450);
        });
      } else {
        Column({ space: 0 }) {
          // Handle bar
          Column()
            .width(36)
            .height(4)
            .borderRadius(2)
            .backgroundColor(this.approvalPalette().faint)
            .margin({ top: 10, bottom: 10 });

          // Top bar: "Needs you", 1/N pager controls, close button
          Row({ space: 8 }) {
            Text(projectStrings(this.lang).needsYouTitle)
              .fontSize(scaledFont(17, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink)
              .layoutWeight(1);

            if (this.items().length > 1) {
              Row({ space: 0 }) {
                Stack({ alignContent: Alignment.Center }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'chevron-left', iconSize: 13, tint: this.approvalPalette().ink2 })
                      .accessibilityLevel('no-hide-descendants');
                  }
                  .width(30)
                  .height(30)
                  .borderRadius(15)
                  .backgroundColor(this.approvalPalette().subtle);
                }
                .width(48)
                .height(48)
                .accessibilityGroup(true)
                .accessibilityRole(AccessibilityRoleType.BUTTON)
                .accessibilityText(yuyuUiCopy(this.lang).previousItem)
                .onClick((): void => this.step(-1));

                Text(`${this.safeIndex() + 1} / ${this.items().length}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink2);

                Stack({ alignContent: Alignment.Center }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.approvalPalette().ink2 })
                      .accessibilityLevel('no-hide-descendants');
                  }
                  .width(30)
                  .height(30)
                  .borderRadius(15)
                  .backgroundColor(this.approvalPalette().subtle);
                }
                .width(48)
                .height(48)
                .accessibilityGroup(true)
                .accessibilityRole(AccessibilityRoleType.BUTTON)
                .accessibilityText(requestStrings(this.lang).next)
                .onClick((): void => this.step(1));
              }
              .alignItems(VerticalAlign.Center);
            }

            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'close', iconSize: 15, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(32)
              .height(32)
              .borderRadius(16)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(requestStrings(this.lang).close)
            .onClick((): void => this.onDismiss());
          }
          .width('100%')
          .padding({ left: 18, right: 16, bottom: 12 })
          .alignItems(VerticalAlign.Center);

          // Name, request and the way to it, always of one item
          ForEach([this.current()!], (item: NeedItem) => {
            this.ItemPage(item);
          }, (item: NeedItem): string => this.revisionOf(item));
        }
        .width('100%')
        .backgroundColor(this.approvalPalette().card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.approvalPalette().line })
        .shadow({ radius: 28, color: '#33000000', offsetY: -6 })
        .gesture(
          PanGesture({ direction: PanDirection.Horizontal, distance: 32 })
            .onActionEnd((event: GestureEvent): void => {
              if (this.items().length <= 1) return;
              if (event.offsetX < -32) this.step(1);
              else if (event.offsetX > 32) this.step(-1);
            }),
        );
      }

      if (this.compareDecision !== null) {
        this.Compare();
      }
    }
    .width('100%')
    .height('100%')
    .bindSheet($$this.previewOpen, this.ArtifactPreview, {
      height: SheetSize.LARGE,
      showClose: false,
      backgroundColor: this.palette.card,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }

  @Builder
  private Compare() {
    if (this.compareDecision !== null) {
      DecisionCompareSheet({
        store: this.store,
        hostId: this.compareHostId,
        fullSessionId: this.compareSessionId,
        entry: this.compareDecision,
        initialOptionId: this.compareInitialOptionId,
        online: this.current()?.hostOnline ?? true,
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textSizeIndex,
        isDark: this.isDark,
        onDismiss: (): void => {
          this.compareDecision = null;
        },
        check: this.compareCheck,
        onAnswered: (): void => {
          const answered = this.compareItem;
          this.compareDecision = null;
          if (answered !== undefined) this.handleAnswered(answered, this.compareRequest);
        },
      });
    }
  }

  build() {
    if (this.inlineCurrent) {
      Column() {
        ForEach(this.items(), (item: NeedItem) => {
          this.InlineCard(item);
        }, (item: NeedItem): string => this.revisionOf(item) +
          (item.task ? JSON.stringify([this.taskViewFor(item)?.summary.updatedAt, this.taskViewFor(item)?.needs]) : ''));
      }.width('100%')
      .bindContentCover(this.compareDecision !== null, this.Compare, {
        onDisappear: (): void => { this.compareDecision = null; },
      });
    } else {
      this.Pager();
    }
  }
}
