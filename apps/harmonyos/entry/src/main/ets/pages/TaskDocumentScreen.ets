// Workflow Task document reader with Markdown rendering, version compare diff
// (vN vs vN-1 via diffPlanLines), artifact comment threads, and liquid-glass
// Send back / Approve review bar.
// Ported 1:1 from Kettu for iOS TaskDocumentScreen.swift.

import {
  AnswerPause,
  ARTIFACT_COMMENT_MAX_CHARS,
  diffPlanLines,
  parseMarkdown,
  planDiffStats,
  saveStepNote,
  stepNoteKey,
  stepNoteSent,
  taskNeedKey,
} from '@yuyu/kit';
import type {
  ArtifactCommentAnchor,
  ArtifactCommentMessage,
  MarkdownBlock,
  ArtifactCommentThreadFull,
  PlanDiffLine,
  PlanDiffStats,
  TaskNeedSummary,
} from '@yuyu/kit';
import type { HostWireEvent } from '../state/LiveSessions';
import { parseArtifactVersionEvent } from '../state/ArtifactsProtocol';
import { documentVersionChanged, passageAnchor, postDocumentComment, readDocumentHead, taskDocumentOwner, threadStamp,
  writeDocumentThreads, documentFailure, unmarkedComments } from '../yuyu/YuyuDocumentComments';
import type { DocumentAction, DocumentHead, DocumentWrite } from '../yuyu/YuyuDocumentComments';
import { documentWords } from '../yuyu/YuyuDocumentText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatRelativeTimestamp,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { ANSWER_WAIT_OPACITY } from '../components/AnswerSwitch';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarkdownText } from '../components/MarkdownText';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';
import { minTouchRegion } from '../theme/TouchRegion';

interface CommentChange {
  id: string;
}

@Component
export struct TaskDocumentScreen {
  @ObjectLink @Watch('checkOwner') store: AppStore;
  @Prop ownerAtOpen: string = '';
  @Prop @Watch('openDocument') hostId: string = '';
  @Prop taskId: string = '';
  @Prop @Watch('openDocument') artifactId: string = '';
  @Prop @Watch('openDocument') version: number = 1;
  @Prop docTitle: string = '';
  @Prop @Watch('onReviewRoundChanged') reviewRoundId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onReviewed?: () => void;
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State markdown: string = '';
  @State private blocks: MarkdownBlock[] = [];
  @State private passage: ArtifactCommentAnchor | null = null;
  @State private commentText: string = '';
  @State prevMarkdown: string | null = null;
  @State loading: boolean = true;
  @State showDiff: boolean = false;
  @State comments: ArtifactCommentThreadFull[] = [];
  @State showComments: boolean = false;
  @State reviewNote: string = '';
  @State submitting: boolean = false;
  @State errorText: string = '';
  /** Newly opened review bar waits a moment before taking taps; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });

  @State private head: DocumentHead | null = null;
  @State private commentBusy: boolean = false;
  @State private commentError: string = '';
  @State private replying: string = '';
  @State private replyText: string = '';
  private replyDrafts: Map<string, string> = new Map();
  @State private markPending: string[] = [];
  @State private sentAwaitingRefresh: Set<string> = new Set();
  private commentChanges: number = 0;
  @State private obsolete: boolean = false;
  @State private commentsRevision: number = 0;
  private pageId: number = 0;
  @State private opened: boolean = false;
  private owner: string = '';
  private noteTouched: boolean = false;
  private stopWatching?: () => void;

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.onReviewRoundChanged();
    this.opened = true;
    this.openDocument();
  }

  aboutToDisappear(): void {
    this.pause.dispose();
    this.closeDocument();
  }

  private reviewNoteKey(): string {
    if (this.reviewRoundId.length === 0 || this.taskId.length === 0) return '';
    const scope = this.store.overviewResolutionScope(this.hostId);
    if (scope.length === 0) return '';
    const view = this.store.taskViewFor(this.hostId, this.taskId);
    if (view === undefined) return '';
    const need = view.needs.find((item: TaskNeedSummary): boolean =>
      item.kind === 'review' && item.roundId === this.reviewRoundId);
    if (need === undefined) return '';
    return stepNoteKey(this.hostId, scope, this.taskId, view.summary.createdAt, taskNeedKey(need));
  }

  private flushNoteRevision(): void {
    if (!this.noteTouched) return;
    this.noteTouched = false;
    this.store.workflowNoteRevision++;
  }

  private closeDocument(): void {
    this.opened = false;
    this.flushNoteRevision();
    this.replyDrafts.clear();
    this.sentAwaitingRefresh.clear();
    this.pageId++;
    this.stopWatching?.();
    this.stopWatching = undefined;
  }

  private sameDocument(page: number): boolean {
    return this.opened && page === this.pageId && this.owner === taskDocumentOwner(this.store, this.hostId);
  }

  private checkOwner(): void {
    if (!this.opened || !this.owner || this.owner === taskDocumentOwner(this.store, this.hostId)) return;
    this.closeDocument();
    this.commentBusy = false;
    this.comments = [];
    this.head = null;
    this.replyText = '';
    this.reviewNote = '';
    this.markPending = [];
    this.markdown = '';
    this.blocks = [];
    this.passage = null;
    this.commentText = '';
    this.prevMarkdown = null;
    this.loading = false;
    this.errorText = documentWords(this.lang).owner;
  }

  private openDocument(): void {
    if (!this.opened) return;
    this.flushNoteRevision();
    this.replyDrafts.clear();
    this.sentAwaitingRefresh.clear();
    this.pageId++;
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.owner = this.ownerAtOpen || taskDocumentOwner(this.store, this.hostId);
    this.checkOwner();
    if (!this.opened) return;
    this.comments = [];
    this.head = null;
    this.commentError = '';
    this.commentBusy = false;
    this.markPending = [];
    this.replying = '';
    this.replyText = '';
    this.reviewNote = '';
    const savedKey = this.reviewNoteKey();
    if (savedKey.length > 0) this.reviewNote = this.store.inboxNotes.get(savedKey)?.text ?? '';
    this.obsolete = false;
    this.markdown = '';
    this.blocks = [];
    this.passage = null;
    this.commentText = '';
    this.prevMarkdown = null;
    const host = this.hostId;
    const id = this.artifactId;
    const page = this.pageId;
    const owner = this.owner;
    const unsubscribe = this.store.onHostEvent((hostId: string, event: HostWireEvent): void => {
      if (hostId !== host || !this.sameDocument(page)) return;
      if (event.type === 'artifacts.version') {
        const v = parseArtifactVersionEvent(event.raw);
        if (v?.id === id && v.version > this.version) this.obsolete = true;
      } else if (event.type === 'artifacts.comments' && (event.raw as CommentChange).id === id) {
        this.commentChanges++;
      }
    });
    void this.store.watchArtifact(host, id).catch((): void => {});
    this.stopWatching = (): void => {
      unsubscribe();
      if (owner === taskDocumentOwner(this.store, host)) void this.store.unwatchArtifact(host, id).catch((): void => {});
    };
    void this.loadAll();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  onReviewRoundChanged(): void {
    if (this.reviewRoundId.length > 0 && this.taskId.length > 0) {
      this.pause.show({ key: `${this.hostId}/${this.taskId}/${this.reviewRoundId}`, answers: [] });
    } else {
      this.pause.show(undefined);
    }
  }

  private async loadAll(): Promise<void> {
    const page = this.pageId;
    const host = this.hostId;
    const id = this.artifactId;
    const version = this.version;
    this.loading = true;
    this.errorText = '';
    try {
      const text = await this.store.readArtifactDocumentMarkdown(host, id, version);
      if (!this.sameDocument(page)) return;
      this.markdown = text ?? '';
      this.blocks = parseMarkdown(this.markdown, { trackSource: true, allowReplyCards: false });
      if (version > 1) {
        const prev = await this.store.readArtifactDocumentMarkdown(host, id, version - 1);
        if (!this.sameDocument(page)) return;
        this.prevMarkdown = prev;
      }
    } catch (e) {
      if (this.sameDocument(page)) this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.checkOwner();
      if (this.sameDocument(page)) this.loading = false;
    }
    if (this.sameDocument(page)) await this.refreshComments();
  }

  private async reloadComments(page: number, host: string, id: string): Promise<void> {
    // A change can overtake a snapshot. Coalesce changes into one more read without replaying the write.
    for (let attempt = 0; attempt < 2; attempt++) {
      const changes = this.commentChanges;
      const rows = await this.store.readArtifactCommentsFull(host, id);
      if (!this.sameDocument(page)) return;
      if (changes !== this.commentChanges) continue;
      this.comments = rows;
      this.commentsRevision++;
      this.sentAwaitingRefresh.clear();
      return;
    }
    throw new Error(documentWords(this.lang).changed);
  }

  private async refreshComments(): Promise<void> {
    const page = this.pageId;
    if (!this.sameDocument(page) || this.commentBusy) return;
    this.commentBusy = true;
    this.commentError = '';
    try {
      await this.reloadComments(page, this.hostId, this.artifactId);
      if (!this.sameDocument(page)) return;
      const head = await readDocumentHead(this.store, this.hostId, this.artifactId);
      if (!this.sameDocument(page)) return;
      if (!head || head.version !== this.version) this.obsolete = true;
      else if (this.head && (head.sessionId !== this.head.sessionId || head.project !== this.head.project)) {
        this.commentError = documentWords(this.lang).session;
      } else {
        this.head = head;
        this.markPending = unmarkedComments(this.store, head, this.comments, this.lang);
      }
    } catch (err) {
      if (this.sameDocument(page)) this.commentError = rpcFailureWords(err, this.lang);
    } finally {
      this.checkOwner();
      if (this.sameDocument(page)) this.commentBusy = false;
    }
  }

  private stale(): boolean {
    return this.obsolete || documentVersionChanged(this.store, this.hostId, this.artifactId, this.version);
  }

  private canComment(): boolean {
    return this.head !== null && !this.loading && !this.commentBusy && !this.submitting && !this.stale();
  }

  private reviewing(): boolean {
    if (this.reviewRoundId.length > 0) return true;
    const task = this.store.taskViewFor(this.hostId, this.taskId);
    if (!task?.fullRounds) return false;
    return task.fullRounds.some(round => round.document?.artifactId === this.artifactId &&
      round.document.version === this.version && task.needs.some(need => need.kind === 'review' && need.roundId === round.id));
  }

  private writeTarget(page: number, forwarding: boolean = false): DocumentWrite {
    const host = this.hostId;
    const head = this.head;
    const version = this.version;
    if (!head || !this.sameDocument(page) || head.id !== this.artifactId || head.version !== version) {
      throw new Error(documentWords(this.lang).version);
    }
    const allowed = this.store.hostWriteGuard(host);
    const current = (): boolean => this.sameDocument(page) && this.hostId === host && head.id === this.artifactId &&
      this.version === version && !this.stale() && (!forwarding || !this.reviewing()) && allowed();
    return { hostId: host, head, language: this.lang, current };
  }

  private pendingThread(thread: ArtifactCommentThreadFull): boolean {
    return thread.resolvedAt === null && thread.sentAt === null && !this.sentAwaitingRefresh.has(thread.id);
  }

  private pendingThreads(markOnly: boolean): ArtifactCommentThreadFull[] {
    const received = new Set<string>(this.markPending);
    return this.comments.filter(t => this.pendingThread(t) && received.has(t.id) === markOnly);
  }

  private async threadAction(threads: ArtifactCommentThreadFull[], action: DocumentAction): Promise<void> {
    if (!this.canComment() || !threads.length) return;
    const thread = threads[0];
    if (threads.length === 1 && !this.comments.some(t => t.id === thread.id && threadStamp(t) === threadStamp(thread))) return;
    const sending = action === 'send' || action === 'mark';
    if (sending && this.reviewing()) return;
    if (sending && threads.length === 1 && (!this.pendingThread(thread) ||
      this.markPending.includes(thread.id) !== (action === 'mark'))) return;
    const text = this.replyText;
    if (action === 'reply' && (this.replying !== thread.id || !text.trim())) return;
    const page = this.pageId;
    this.commentBusy = true;
    this.commentError = '';
    let delivered = false;
    try {
      const target = this.writeTarget(page, sending);
      const warning = await writeDocumentThreads(this.store, target, threads, action, text.trim(), (): void => {
        if (this.sameDocument(page)) this.markPending = unmarkedComments(this.store, target.head, this.comments, this.lang);
      });
      if (!this.sameDocument(page)) return;
      if (this.replying === thread.id && this.replyText === text && (action === 'reply' || action === 'resolve')) {
        if (action === 'reply') this.replyDrafts.delete(thread.id);
        this.replying = '';
        this.replyText = '';
      }
      this.commentError = warning;
      delivered = sending && !warning;
      await this.reloadComments(page, target.hostId, target.head.id);
      if (!this.sameDocument(page)) return;
      this.markPending = unmarkedComments(this.store, target.head, this.comments, this.lang);
      if (delivered) {
        const selected = new Set<string>(threads.map(t => t.id));
        const pendingReplies = this.pendingThreads(false).some(t => selected.has(t.id) &&
          t.comments.some(c => c.authorSession === null && c.sentAt === null));
        const words = documentWords(this.lang);
        this.store.showToast(pendingReplies ? words.sentWithPendingReplies : words.sent);
      }
    } catch (err) {
      if (!this.sameDocument(page)) return;
      if (delivered) {
        // The mark succeeded. Keep the old rows out of both send lists until a fresh read.
        for (const t of threads) this.sentAwaitingRefresh.add(t.id);
        this.markPending = this.markPending.filter(id => !this.sentAwaitingRefresh.has(id));
        const words = documentWords(this.lang);
        this.store.showToast(words.sent);
        this.commentError = words.changed;
      } else if (!this.commentError) {
        this.commentError = documentFailure(err as Error, this.lang, sending);
      }
    } finally {
      this.checkOwner();
      if (this.sameDocument(page)) this.commentBusy = false;
    }
  }

  private selectPassage(block: MarkdownBlock, words: string): void {
    if (this.showComments || this.showDiff || this.commentText || !this.sameDocument(this.pageId)) return;
    this.passage = passageAnchor(this.blocks, block, words, this.version);
    if (!this.passage) {
      this.store.showToast(documentWords(this.lang).missing);
      return;
    }
    if (this.head) this.commentError = '';
  }

  private async postComment(): Promise<void> {
    const anchor = this.passage;
    const page = this.pageId;
    const draft = this.commentText;
    const body = draft.trim();
    if (!anchor || !body || !this.canComment() || this.showComments || this.showDiff) return;
    this.commentError = '';
    this.commentBusy = true;
    try {
      const write = this.writeTarget(page);
      await postDocumentComment(this.store, write, anchor, this.markdown, body);
      if (!this.sameDocument(page)) return;
      if (this.passage === anchor && this.commentText === draft) {
        this.passage = null;
        this.commentText = '';
        this.showComments = true;
      }
      await this.reloadComments(page, write.hostId, write.head.id);
    } catch (err) {
      if (this.sameDocument(page)) this.commentError = documentFailure(err as Error, this.lang, false);
    } finally {
      this.checkOwner();
      if (this.sameDocument(page)) this.commentBusy = false;
    }
  }

  private diffLines(): PlanDiffLine[] {
    if (this.prevMarkdown === null) return [];
    return diffPlanLines(this.prevMarkdown, this.markdown);
  }

  private diffStats(): PlanDiffStats {
    return planDiffStats(this.diffLines());
  }

  private openCommentCount(): number {
    let n = 0;
    for (let i = 0; i < this.comments.length; i++) {
      if (this.comments[i].resolvedAt === null) n++;
    }
    return n;
  }

  private async submitReview(approve: boolean): Promise<void> {
    if (!this.sameDocument(this.pageId) || this.commentBusy || this.submitting || this.answersWait ||
      this.reviewRoundId.length === 0 || this.taskId.length === 0) return;
    const noteKey = this.reviewNoteKey();
    const sentNote = this.reviewNote;
    this.submitting = true;
    this.errorText = '';
    try {
      const note = sentNote.trim().length > 0 ? sentNote.trim() : undefined;
      await this.store.reviewTaskRound(this.hostId, this.taskId, this.reviewRoundId, approve, note);
      if (noteKey.length > 0) {
        stepNoteSent(this.store.inboxNotes, noteKey, sentNote);
        this.noteTouched = true;
        // Left before the answer: the page below has already read the note again.
        if (!this.opened) this.flushNoteRevision();
      }
      if (this.onReviewed !== undefined) this.onReviewed();
      this.onBack();
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
      this.submitting = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Header bar
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onBack());

          Column({ space: 1 }) {
            Text(this.docTitle.length > 0 ? this.docTitle : this.artifactId)
              .fontSize(15.5)
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${workflowCopy(this.lang).documentVersionLabel}${this.version}`)
              .fontSize(11.5)
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.version > 1 && this.prevMarkdown !== null) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'git-compare', iconSize: 14, tint: this.showDiff ? this.palette.onFill : this.palette.ink2 });
              Text(workflowCopy(this.lang).documentCompare)
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.showDiff ? this.palette.onFill : this.palette.ink2);
            }
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.showDiff ? this.palette.control : this.palette.subtle)
            .onClick((): void => { this.showDiff = !this.showDiff; });
          }

          if (this.opened) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.showComments ? this.palette.onFill : this.palette.ink2 });
              Text(String(this.openCommentCount() > 0 ? this.openCommentCount() : this.comments.length))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.showComments ? this.palette.onFill : this.palette.ink2);
            }
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.showComments ? this.palette.control : this.palette.subtle)
            .onClick((): void => { this.showComments = !this.showComments; });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        if (this.loading) {
          Column({ space: 10 }) {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          Scroll() {
            Column({ space: 14 }) {
              if (this.errorText.length > 0) {
                Text(this.errorText)
                  .fontSize(12.5)
                  .fontColor(this.palette.danger)
                  .padding(10)
                  .width('100%')
                  .borderRadius(10)
                  .backgroundColor(this.palette.dangerTint);
              }

              if (this.showComments) {
                this.CommentsSection();
              } else if (this.showDiff && this.prevMarkdown !== null) {
                this.DiffSection();
              } else {
                Column() {
                  Text(this.stale() ? documentWords(this.lang).version : documentWords(this.lang).select)
                    .fontSize(12).fontColor(this.stale() ? this.palette.danger : this.palette.ink3)
                    .margin({ bottom: 10 });
                  MarkdownText({
                    blocks: this.blocks,
                    onSelectWords: (block: MarkdownBlock, words: string): void => this.selectPassage(block, words),
                    palette: this.palette,
                    language: this.lang,
                    textSizeIndex: this.textSizeIndex,
                    isDark: this.isDark,
                    onOpenArtifactLink: this.onOpenArtifactLink,
                  });
                }
                .width('100%')
                .padding(16)
                .borderRadius(14)
                .backgroundColor(this.palette.planPaper)
                .border({ width: 0.75, color: this.palette.lineSubtle })
                .alignItems(HorizontalAlign.Start);
              }
            }
            .width('100%')
            .padding({
              left: 16,
              right: 16,
              top: 14,
              bottom: this.passage || this.reviewRoundId.length > 0 ? this.bottomInset + 166 : this.bottomInset + 32,
            })
            .alignItems(HorizontalAlign.Start);
          }
          .align(Alignment.Top)
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      if (this.passage && !this.showComments && !this.showDiff) {
        this.PassageComposer();
      } else if (this.reviewRoundId.length > 0 && this.taskId.length > 0) {
        this.ReviewBar();
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private DiffSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(`v${this.version - 1} → v${this.version}`)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Text(`+${this.diffStats().added}`)
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.palette.added);
        Text(`-${this.diffStats().removed}`)
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.palette.removed);
      }
      .width('100%');

      if (this.diffStats().added === 0 && this.diffStats().removed === 0) {
        Text(workflowCopy(this.lang).documentNoChanges)
          .fontSize(13)
          .fontColor(this.palette.ink3)
          .padding(14)
          .width('100%')
          .borderRadius(12)
          .backgroundColor(this.palette.card);
      } else {
        Column({ space: 0 }) {
          ForEach(
            this.diffLines(),
            (line: PlanDiffLine, idx: number) => {
              Row({ space: 6 }) {
                Text(line.kind === 'added' ? '+' : (line.kind === 'removed' ? '-' : ' '))
                  .fontSize(12)
                  .fontFamily('monospace')
                  .fontColor(line.kind === 'added'
                    ? this.palette.added
                    : (line.kind === 'removed' ? this.palette.removed : this.palette.faint))
                  .width(12);
                Text(line.text.length > 0 ? line.text : ' ')
                  .fontSize(12)
                  .lineHeight(17)
                  .fontFamily('monospace')
                  .fontColor(line.kind === 'added'
                    ? this.palette.added
                    : (line.kind === 'removed' ? this.palette.removed : this.palette.prose))
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 2, bottom: 2 })
              .backgroundColor(line.kind === 'added'
                ? this.palette.diffAdd
                : (line.kind === 'removed' ? this.palette.diffDel : Color.Transparent))
              .alignItems(VerticalAlign.Top);
            },
            (line: PlanDiffLine, idx: number): string => `${idx}:${line.kind}:${line.text.slice(0, 20)}`,
          );
        }
        .width('100%')
        .padding({ top: 8, bottom: 8 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private CommentsSection() {
    Column({ space: 10 }) {
      Row() {
        Text(workflowCopy(this.lang).documentCommentsTitle)
          .fontSize(13).fontWeight(600).fontColor(this.palette.ink3).layoutWeight(1);
        Text(documentWords(this.lang).refresh)
          .fontSize(13).fontColor(this.palette.control).height(36).enabled(!this.commentBusy)
          .onClick((): void => { void this.refreshComments(); });
      }.width('100%');
      if (this.stale() || this.commentError) {
        Text(this.stale() ? documentWords(this.lang).version : this.commentError)
          .fontSize(13).fontColor(this.palette.danger).width('100%');
      } else if (!this.commentBusy && this.comments.length === 0) {
        Text(documentWords(this.lang).empty).fontSize(13).fontColor(this.palette.ink2);
      }

      ForEach(
        this.comments,
        (thr: ArtifactCommentThreadFull) => {
          Column({ space: 8 }) {
            Row({ space: 6 }) {
              Text(thr.resolvedAt !== null ? workflowCopy(this.lang).documentResolved : workflowCopy(this.lang).documentOpenComments)
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(thr.resolvedAt !== null ? this.palette.ok : this.palette.control)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(thr.resolvedAt !== null ? this.palette.successTint : this.palette.controlTint);
            }

            if (thr.anchor.text.length > 0) {
              Text(`“${thr.anchor.text}”`)
                .fontSize(12.5)
                .fontStyle(FontStyle.Italic)
                .fontColor(this.palette.ink2)
                .width('100%')
                .padding({ left: 9, right: 9, top: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);
            }

            ForEach(
              thr.comments,
              (cm: ArtifactCommentMessage) => {
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(cm.authorSession !== null ? documentWords(this.lang).agent : documentWords(this.lang).you)
                      .fontSize(12)
                      .fontWeight(600)
                      .fontColor(this.palette.ink);
                    if (cm.createdAt > 0) {
                      Text(formatRelativeTimestamp(cm.createdAt, this.lang))
                        .fontSize(11)
                        .fontColor(this.palette.faint);
                    }
                  }
                  Text(cm.body)
                    .fontSize(13)
                    .lineHeight(18)
                    .fontColor(this.palette.prose);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              },
              (cm: ArtifactCommentMessage, idx: number): string => `${cm.n ?? idx}:${cm.createdAt}`,
            );
            Row({ space: 12 }) {
              if (thr.resolvedAt === null) {
                Text(documentWords(this.lang).reply)
                  .fontSize(13).fontColor(this.palette.control).height(36)
                  .enabled(this.canComment())
                  .onClick((): void => {
                    this.replying = this.replying === thr.id ? '' : thr.id;
                    this.replyText = this.replyDrafts.get(this.replying) ?? '';
                  });
              }
              Text(thr.resolvedAt === null ? documentWords(this.lang).resolve : documentWords(this.lang).reopen)
                .fontSize(13).fontColor(this.palette.ink2).height(36)
                .enabled(this.canComment())
                .onClick((): void => { void this.threadAction([thr], thr.resolvedAt === null ? 'resolve' : 'reopen'); });
              if (thr.sentAt !== null && thr.resolvedAt === null) {
                Text(documentWords(this.lang).sent).fontSize(12).fontColor(this.palette.ok).layoutWeight(1);
              }
            }.width('100%');

            if (thr.resolvedAt === null && this.replying === thr.id) {
              Row({ space: 8 }) {
                TextInput({ text: this.replyText, placeholder: documentWords(this.lang).replyHint })
                  .placeholderColor(this.palette.ink2).fontColor(this.palette.ink)
                  .fontSize(14).maxLength(ARTIFACT_COMMENT_MAX_CHARS).layoutWeight(1)
                  .onChange((value: string): void => {
                    if (this.replying !== thr.id || !this.sameDocument(this.pageId)) return;
                    this.replyText = value;
                    if (value) this.replyDrafts.set(thr.id, value);
                    else this.replyDrafts.delete(thr.id);
                  });
                Button(documentWords(this.lang).sendReply)
                  .constraintSize({ minHeight: 40 }).padding({ left: 12, right: 12, top: 8, bottom: 8 })
                  .responseRegion(minTouchRegion(40)).fontSize(13).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                  .enabled(this.canComment() && this.replyText.trim().length > 0)
                  .onClick((): void => { void this.threadAction([thr], 'reply'); });
              }.width('100%');
            }

            if (!this.reviewing() && this.pendingThread(thr) && this.head?.sessionId) {
              if (this.markPending.includes(thr.id)) {
                Button(documentWords(this.lang).retryMark)
                  .height(36).fontSize(13).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .enabled(this.canComment()).onClick((): void => { void this.threadAction([thr], 'mark'); });
              } else {
                Button(documentWords(this.lang).forward)
                  .height(36).fontSize(13).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                  .enabled(this.canComment()).onClick((): void => { void this.threadAction([thr], 'send'); });
              }
            }
          }
          .width('100%')
          .padding(13)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .alignItems(HorizontalAlign.Start);
        },
        (thr: ArtifactCommentThreadFull): string => `${thr.id}:${this.commentsRevision}`,
      );
      if (!this.reviewing() && this.head?.sessionId) {
        if (this.pendingThreads(true).length > 0) {
          Button(documentWords(this.lang).retryMarks(this.pendingThreads(true).length))
            .width('100%').height(44).fontSize(14).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .enabled(this.canComment() && this.store.hostOnline(this.hostId))
            .onClick((): void => { void this.threadAction(this.pendingThreads(true), 'mark'); });
        }
        if (this.pendingThreads(false).length > 0) {
          Button(documentWords(this.lang).sendOpen(this.pendingThreads(false).length))
            .width('100%').height(44).fontSize(14).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
            .enabled(this.canComment() && this.store.hostOnline(this.hostId))
            .onClick((): void => { void this.threadAction(this.pendingThreads(false), 'send'); });
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private PassageComposer() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(`“${this.passage?.text ?? ''}”`)
          .fontSize(13).fontColor(this.palette.ink2)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
        Text(documentWords(this.lang).cancel)
          .fontSize(13).fontColor(this.palette.control).height(36).enabled(!this.commentBusy)
          .onClick((): void => {
            this.passage = null;
            this.commentText = '';
            this.commentError = '';
          });
      }.width('100%');
      if (this.stale() || this.commentError) {
        Text(this.stale() ? documentWords(this.lang).version : this.commentError)
          .fontSize(13).fontColor(this.palette.danger).width('100%');
      }
      Row({ space: 8 }) {
        TextInput({ text: this.commentText, placeholder: documentWords(this.lang).hint })
          .placeholderColor(this.palette.ink2).fontColor(this.palette.ink)
          .fontSize(14).maxLength(ARTIFACT_COMMENT_MAX_CHARS).layoutWeight(1)
          .enabled(!this.commentBusy)
          .onChange((value: string): void => { this.commentText = value; });
        Button(documentWords(this.lang).add)
          .constraintSize({ minHeight: 40 }).padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .responseRegion(minTouchRegion(40)).fontSize(13).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
          .enabled(this.canComment() && this.commentText.trim().length > 0)
          .onClick((): void => { void this.postComment(); });
      }.width('100%');
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 10, bottom: this.bottomInset + 12 })
    .backgroundColor(this.palette.card)
    .border({ width: { top: 0.5 }, color: this.palette.lineSubtle });
  }

  @Builder
  private ReviewBar() {
    Column() {
      Column({ space: 8 }) {
        TextInput({ text: this.reviewNote, placeholder: workflowCopy(this.lang).reviewNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => {
            this.reviewNote = val;
            if (!this.opened) return;
            const key = this.reviewNoteKey();
            if (key.length === 0 || (this.store.inboxNotes.get(key)?.text ?? '') === val) return;
            saveStepNote(this.store.inboxNotes, key, val);
            this.noteTouched = true;
          });

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).reviewSendBack)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .enabled(!this.submitting && !this.answersWait && !this.commentBusy && this.opened)
          .onClick((): void => { void this.submitReview(false); });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.submitting) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
              }
              Text(workflowCopy(this.lang).reviewApprove)
                .fontSize(13.5)
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.palette.control)
          .enabled(!this.submitting && !this.answersWait && !this.commentBusy && this.opened)
          .onClick((): void => { void this.submitReview(true); });
        }
        .width('100%')
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
      }
      .width('100%')
      .padding(12)
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 0.75, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#18000000', offsetY: 4 })
      .clip(true);
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 });
  }
}
