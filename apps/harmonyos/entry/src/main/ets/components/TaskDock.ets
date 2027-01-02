// Liquid-glass bottom approval & action dock for Workflow Tasks,
// ported 1:1 from Kettu for iOS TaskDock.swift.
// Handles review, person, asking, blocked, stuck, and end_merge TaskNeedSummary
// items with multi-item paging.

import { actionableTaskNeeds, taskRetryIdentity, AnswerPause, compareStableVersion, isNoteOnlyReview, parseStableVersionParts, stepSessionKey, wordedText, workflowOutcomeName, workflowStepDisplayName } from '@yuyu/kit';
import type {
  AskedRequest,
  DockEntry,
  HandedDocument,
  RoundView,
  TaskExtendLimit,
  TaskNeedKind,
  TaskNeedSummary,
  TaskViewSummary,
  WorkflowOutcome,
  WorkflowStep,
} from '@yuyu/kit';
import { resolveProtectedPalette } from '../theme/Palette';
import { HOST_FOREGROUND_KEY, KEYBOARD_UP_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import {
  taskBlockedElsewhereText,
  taskBlockedReasonText,
  taskStuckReasonText,
  taskUnknownNeedText,
} from '../yuyu/YuyuTaskStopText';
import { YuyuTaskPauseDock } from '../yuyu/YuyuTaskPauseDock';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export function taskNeedKey(need: TaskNeedSummary): string {
  return `${need.kind}/${need.stepId ?? ''}/${need.roundId ?? ''}`;
}

@Component
export struct TaskDock {
  @Link @Watch('onTaskViewChange') taskView: TaskViewSummary | undefined;
  // A detail reply can arrive before the parent's first store notification.
  readView?: () => TaskViewSummary | undefined;
  private snapshot(): TaskViewSummary {
    return (this.taskView ?? this.readView?.())!;
  }
  /** The item it shows, by its key. The page may set it, too, to open another. */
  @Link @Watch('onTaskViewChange') shownNeed: string;
  @Prop @Watch('onTaskViewChange') hostId: string = '';
  @Prop hostVersion: string = '';
  @Prop hostOnline: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop @Watch('onNotesChanged') notesRevision: number = 0;
  /** How these needs came to stand here; read once, when the dock comes up. */
  arrival: DockEntry = 'asked';
  readDraft?: (need: string) => string;
  onDraftChange?: (need: string, text: string) => void;
  /** Asked as an answer goes out. What it returns is called once the answer went, whatever the page shows by then. */
  onNoteGoes?: (need: string, text: string) => () => void;
  onReview?: (roundId: string, approve: boolean, note?: string) => Promise<boolean>;
  onAnswer?: (roundId: string, outcome: string, note?: string) => Promise<boolean>;
  agentNameOf?: (id: string) => string;
  onRetryStep?: (stepId: string, identity: string, note?: string) => Promise<boolean>;
  onExtend?: (by: TaskExtendLimit, note?: string) => Promise<boolean>;
  /** Someone else takes over a step that is stuck. */
  onPickAgent?: (stepId: string) => void;
  onCancelTask?: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenDocument?: (artifactId: string, version: number, title: string, reviewRoundId?: string) => void;
  onStepMoved?: () => void;

  @State noteText: string = '';
  /** The item the note was written for, so it is never sent with the answer to another. */
  private noteNeed: string = '';
  /** Where the item on screen was last, for the next to take its place once it is answered. */
  private shownAt: number = 0;
  /** Newly shown or switched task dock buttons wait a moment before taking taps; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @StorageProp(KEYBOARD_UP_KEY) @Watch('onKeyboardChanged') keyboardUp: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private lastTaskId: string = '';
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });

  aboutToAppear(): void {
    this.lastTaskId = `${this.hostId}/${this.snapshot().summary.id}`;
    this.pause.setActive(this.hostForeground);
    this.pause.comeUp(this.arrival, this.keyboardUp);
    this.onTaskViewChange();
  }

  aboutToDisappear(): void {
    this.pause.dispose();
  }

  onKeyboardChanged(): void {
    if (!this.keyboardUp) this.pause.keyboardGone();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  onNotesChanged(): void {
    if (this.readDraft === undefined) return;
    const item = this.current();
    if (item === undefined) return;
    this.noteText = this.readDraft(taskNeedKey(item));
  }

  onTaskViewChange(): void {
    const taskKey = `${this.hostId}/${this.snapshot().summary.id}`;
    if (this.lastTaskId.length > 0 && taskKey !== this.lastTaskId) {
      this.lastTaskId = taskKey;
      this.shownAt = 0;
      this.noteNeed = '';
      this.noteText = '';
      this.pause.leave();
    }
    this.dropOldNote();
  }

  private dropOldNote(): void {
    const list = this.items();
    const idx = this.shownIndex();
    this.shownAt = idx;
    const key = idx >= 0 && idx < list.length ? taskNeedKey(list[idx]) : '';
    if (key.length > 0 && key !== this.shownNeed) {
      this.shownNeed = key;
    }
    this.pauseIfMoved();
    const owner = JSON.stringify([this.hostId, this.snapshot().summary?.id, key]);
    if (owner === this.noteNeed) return;
    this.noteNeed = owner;
    this.noteText = this.readDraft?.(key) ?? '';
  }

  private askedNow(): AskedRequest | undefined {
    const list = this.items();
    if (list.length === 0) return undefined;
    const item = list[this.shownIndex()];
    // Answering one step on a task page never skips the pause for the next step.
    return { key: `${this.hostId}/${this.snapshot().summary.id}\n${taskNeedKey(item)}`, answers: [] };
  }

  private pauseIfMoved(): void {
    this.pause.show(this.askedNow());
  }

  private stepByHand(delta: number): void {
    const list = this.items();
    if (list.length <= 1 || this.pause.comesUp) return;
    this.pause.choose();
    this.showAt((this.shownIndex() + delta + list.length) % list.length);
    this.pauseIfMoved();
  }

  private showAt(index: number): void {
    const list = this.items();
    if (index < 0 || index >= list.length) return;
    const key = taskNeedKey(list[index]);
    this.shownAt = index;
    if (key === this.shownNeed) return;
    this.shownNeed = key;
    this.dropOldNote();
  }

  private shownIndex(): number {
    const list = this.items();
    if (list.length === 0) return 0;
    const at = list.findIndex((need: TaskNeedSummary): boolean => taskNeedKey(need) === this.shownNeed);
    return at >= 0 ? at : Math.max(0, Math.min(this.shownAt, list.length - 1));
  }

  private items(): TaskNeedSummary[] {
    return actionableTaskNeeds(this.snapshot(), true);
  }

  private current(): TaskNeedSummary | undefined {
    const list = this.items();
    return list.length === 0 ? undefined : list[this.shownIndex()];
  }

  /** The need on screen as a list of one, or empty when nothing waits. */
  private shownNeeds(): TaskNeedSummary[] {
    const list = this.items();
    if (list.length === 0) return [];
    return [list[this.shownIndex()]];
  }

  /** The words a review is about when its step handed in no document. */
  private noteToReview(item: TaskNeedSummary): string {
    const round = this.roundOf(item.roundId);
    if (round === undefined || !isNoteOnlyReview(round)) return '';
    const outcome = round.outcome !== undefined && round.outcome.length > 0
      ? workflowOutcomeName(this.snapshot(), round.stepId, round.outcome, this.lang)
      : '';
    return [outcome, round.note ?? ''].filter((part: string): boolean => part.length > 0).join('\n');
  }

  private stepOf(stepId: string | undefined): WorkflowStep | undefined {
    if (stepId === undefined || stepId.length === 0) return undefined;
    const steps = this.snapshot().fullWorkflow?.steps ?? [];
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].id === stepId) return steps[i];
    }
    return undefined;
  }

  private roundOf(roundId: string | undefined): RoundView | undefined {
    if (roundId === undefined || roundId.length === 0) return undefined;
    const rounds = this.snapshot().fullRounds ?? [];
    for (let i = 0; i < rounds.length; i++) {
      if (rounds[i].id === roundId) return rounds[i];
    }
    return undefined;
  }

  private stepTitleOf(stepId: string | undefined, kind?: TaskNeedKind): string {
    if (stepId === undefined || stepId.length === 0) {
      return kind === 'end_merge' ? workflowCopy(this.lang).endMergeOpen : workflowCopy(this.lang).statusWaiting;
    }
    const snapshot = this.snapshot();
    if (snapshot.fullWorkflow !== undefined) {
      return workflowStepDisplayName(snapshot.fullWorkflow, stepId, this.lang);
    }
    const brief = snapshot.workflow?.steps ?? [];
    for (let i = 0; i < brief.length; i++) {
      if (brief[i].id === stepId) return brief[i].name;
    }
    return stepId;
  }

  private reviewDocFor(item: TaskNeedSummary): HandedDocument | undefined {
    return this.roundOf(item.roundId)?.document;
  }

  private outcomesForStep(stepId: string | undefined): WorkflowOutcome[] {
    return this.stepOf(stepId)?.outcomes ?? [];
  }

  private iconFor(item: TaskNeedSummary): string {
    if (item.kind === 'review') return 'doc';
    if (item.kind === 'person') return 'hand';
    if (item.kind === 'asking') return 'chat-question';
    if (item.kind === 'blocked' || item.kind === 'stuck') return 'alert-circle';
    if (item.kind === 'circuit_breaker') return 'clock';
    if (item.kind === 'end_merge') return 'merge';
    return 'alert-circle';
  }

  private blockedSummary(item: TaskNeedSummary): string {
    if (item.blockedReason === undefined) return item.detail ?? workflowCopy(this.lang).stuckDetail;
    return taskBlockedReasonText(
      item.blockedReason,
      this.lang,
      this.agentNameOf,
      this.stepOf(item.stepId)?.by === 'agent',
    );
  }

  private blockedElsewhere(item: TaskNeedSummary): string {
    return item.blockedReason !== undefined ? (taskBlockedElsewhereText(item.blockedReason, this.lang) ?? '') : '';
  }

  private retryTitle(item: TaskNeedSummary): string {
    // For this reason tasks.retry grants one extra round and also accepts a note.
    if (item.stuckReason === 'send_back_limit' && parseStableVersionParts(this.hostVersion) !== null &&
      compareStableVersion(this.hostVersion, '0.2.14') >= 0) {
      return this.lang === 'zh-CN' ? '允许再退回 1 轮' : 'Allow 1 more round';
    }
    return workflowCopy(this.lang).blockedRetry;
  }

  private stuckSummary(item: TaskNeedSummary): string {
    return taskStuckReasonText(
      item.stuckReason,
      this.stepTitleOf(item.stepId, item.kind),
      this.lang,
      workflowCopy(this.lang).stuckDetail,
    );
  }

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  private tintFor(item: TaskNeedSummary): string {
    if (item.kind === 'blocked' || item.kind === 'stuck') return this.approvalPalette().danger;
    return this.approvalPalette().fox;
  }

  private fullSessionId(raw: string): string {
    return stepSessionKey(this.hostId, raw);
  }

  private needIdentity(item: TaskNeedSummary): string {
    if (item.kind === 'blocked' || item.kind === 'stuck') return taskRetryIdentity(this.snapshot(), item);
    return JSON.stringify([this.hostId, this.snapshot().summary.id, item]);
  }

  private canAnswer(identity: string): boolean {
    if (!this.hostForeground || !this.hostOnline || this.busy) return false;
    const item = this.current();
    if (this.answersWait) {
      if (this.pause.isOpening === false && !this.pause.isRevealing) this.onStepMoved?.();
      return false;
    }
    if (item === undefined || this.needIdentity(item) !== identity) {
      this.onStepMoved?.();
      return false;
    }
    return true;
  }

  private typeNote(need: string, text: string): void {
    // A field also reports the words it was given, which nobody typed.
    if (text === this.noteText) return;
    this.noteText = text;
    this.onDraftChange?.(need, text);
  }

  /** The note goes with an answer. What it returns lets go of the note, unless it was changed meanwhile. */
  private noteGoes(): () => void {
    const owner = this.noteNeed;
    const need = this.shownNeed;
    const text = this.noteText;
    const letGo = this.onNoteGoes?.(need, text);
    return (): void => {
      letGo?.();
      // The user can change the note or move to another step while the answer is in flight.
      if (this.noteNeed === owner && this.noteText === text) this.noteText = this.readDraft?.(need) ?? '';
    };
  }

  private async answerRound(item: TaskNeedSummary, choice: boolean | string): Promise<void> {
    if (!item.roundId || this.busy || !this.hostOnline) return;
    if (this.shownNeed !== taskNeedKey(item)) {
      this.onStepMoved?.();
      return;
    }
    const went = this.noteGoes();
    const note = this.noteText.trim() || undefined;
    const sent = typeof choice === 'boolean' ? await this.onReview?.(item.roundId, choice, note) :
      await this.onAnswer?.(item.roundId, choice, note);
    if (sent) went();
  }

  private async retryStep(stepId: string, identity: string): Promise<void> {
    const went = this.noteGoes();
    if (await this.onRetryStep?.(stepId, identity, this.noteText.trim() || undefined)) went();
  }

  private async extendLimit(by: TaskExtendLimit): Promise<void> {
    const went = this.noteGoes();
    if (await this.onExtend?.(by, this.noteText.trim() || undefined)) went();
  }

  build() {
    if (this.items().length > 0) {
      Column() {
        // Keyed, because a @Builder parameter passed by value does not refresh when the need changes.
        ForEach(
          this.shownNeeds(),
          (item: TaskNeedSummary) => {
            this.DockContent(item, this.needIdentity(item));
          },
          (item: TaskNeedSummary): string => this.needIdentity(item),
        );
      }
      .width('100%')
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.approvalPalette().card,
      })
      .border({ width: 0.75, color: this.isDark ? '#30FFFFFF' : this.approvalPalette().attRing })
      .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 4 })
      .clip(true);
    }
  }

  @Builder
  private DockContent(item: TaskNeedSummary, identity: string) {
    Column({ space: 10 }) {
      // Header + pager
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.iconFor(item), iconSize: 16, tint: this.tintFor(item) });
        Text(this.stepTitleOf(item.stepId, item.kind))
          .fontSize(14)
          .fontWeight(600)
          .fontColor(this.approvalPalette().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.items().length > 1) {
          Row({ space: 0 }) {
            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chevron-left', iconSize: 14, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(yuyuUiCopy(this.lang).previousItem)
            .onClick((): void => {
              this.stepByHand(-1);
            });

            Text(`${this.shownIndex() + 1}/${this.items().length}`)
              .fontSize(11.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink3);

            Stack({ alignContent: Alignment.Center }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width(48)
            .height(48)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(requestStrings(this.lang).next)
            .onClick((): void => {
              this.stepByHand(1);
            });
          }
          .alignItems(VerticalAlign.Center);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      // Kind-specific body & actions
      if (item.kind === 'review') {
        if (this.reviewDocFor(item) !== undefined) {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'doc', iconSize: 17, tint: this.approvalPalette().ink2 });
            Column({ space: 2 }) {
              Text(this.reviewDocFor(item)!.title)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Row({ space: 0 }) {
                Text(workflowCopy(this.lang).reviewVersionOnly
                  .replace('{v}', String(this.reviewDocFor(item)!.version)))
                  .fontSize(12)
                  .fontColor(this.approvalPalette().ink3);
                if (this.reviewDocFor(item)!.version > 1) {
                  Text(' · ')
                    .fontSize(12)
                    .fontColor(this.approvalPalette().ink3);
                  Text(this.lang === 'zh-CN'
                    ? `与第 ${this.reviewDocFor(item)!.version - 1} 版对比`
                    : `Compare with version ${this.reviewDocFor(item)!.version - 1}`)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().control)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }
              .alignItems(VerticalAlign.Center);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.approvalPalette().ink3 });
          }
          .width('100%')
          .padding({ left: 11, right: 10, top: 9, bottom: 9 })
          .borderRadius(12)
          .backgroundColor(this.approvalPalette().subtle)
          .border({ width: 0.5, color: this.approvalPalette().lineSubtle })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            const doc = this.reviewDocFor(item);
            if (this.onOpenDocument !== undefined && doc !== undefined) {
              this.onOpenDocument(doc.artifactId, doc.version, doc.title, item.roundId);
            }
          });
        } else if (this.noteToReview(item).length > 0) {
          Scroll() {
            Text(this.noteToReview(item))
              .width('100%')
              .fontSize(13)
              .lineHeight(18.5)
              .fontColor(this.approvalPalette().prose)
              .copyOption(CopyOptions.LocalDevice);
          }
          .width('100%')
          .constraintSize({ maxHeight: 120 })
          .align(Alignment.TopStart)
          .scrollBar(BarState.Auto);
        }

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).reviewNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.approvalPalette().ink)
          .placeholderColor(this.approvalPalette().faint)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => {
            if (this.shownNeed !== taskNeedKey(item)) return;
            this.typeNote(this.shownNeed, val);
          });

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'reply', iconSize: 14, tint: this.approvalPalette().ink });
              Text(workflowCopy(this.lang).reviewSendBack)
                .fontSize(13.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
            }
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().subtle)
          .enabled(this.hostOnline && !this.busy && !this.answersWait && item.roundId !== undefined)
          .onClick((): void => {
            if (!this.canAnswer(identity)) return;
            void this.answerRound(item, false);
          });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.busy) {
                TurnDots({ phase: 'chase', color: this.approvalPalette().onFill, dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 14, tint: this.approvalPalette().onFill });
              }
              Text(workflowCopy(this.lang).reviewApprove)
                .fontSize(13.5)
                .fontWeight(600)
                .fontColor(this.approvalPalette().onFill);
            }
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && !this.answersWait && item.roundId !== undefined)
          .onClick((): void => {
            if (!this.canAnswer(identity)) return;
            void this.answerRound(item, true);
          });
        }
        .width('100%')
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .onAreaChange((): void => this.pause.buttonsMoved());
      } else if (item.kind === 'person') {
        if ((this.stepOf(item.stepId)?.prompt ?? '').length > 0) {
          Text(this.stepOf(item.stepId)!.prompt)
            .fontSize(13)
            .lineHeight(18)
            .fontColor(this.approvalPalette().ink2)
            .maxLines(4)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).personNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.approvalPalette().ink)
          .placeholderColor(this.approvalPalette().faint)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => {
            if (this.shownNeed !== taskNeedKey(item)) return;
            this.typeNote(this.shownNeed, val);
          });

        if (this.outcomesForStep(item.stepId).length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(
              this.outcomesForStep(item.stepId),
              (oc: WorkflowOutcome, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Text(workflowOutcomeName(this.snapshot(), item.stepId ?? '', oc.name, this.lang))
                    .fontSize(13.5)
                    .fontWeight(idx === 0 ? 600 : 500)
                    .fontColor(idx === 0 ? this.approvalPalette().onFill : this.approvalPalette().ink);
                }
                .height(36)
                .padding({ left: 14, right: 14 })
                .margin({ right: 8, bottom: 6 })
                .borderRadius(10)
                .backgroundColor(idx === 0 ? this.approvalPalette().control : this.approvalPalette().subtle)
                .enabled(this.hostOnline && !this.busy && !this.answersWait && item.roundId !== undefined)
                .onClick((): void => {
                  if (!this.canAnswer(identity)) return;
                  void this.answerRound(item, oc.name);
                });
              },
              (oc: WorkflowOutcome): string => oc.name,
            );
          }
          .width('100%')
          .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
          .onAreaChange((): void => this.pause.buttonsMoved());
        } else {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).personRespond)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.approvalPalette().onFill);
          }
          .height(38)
          .width('100%')
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && !this.answersWait && item.roundId !== undefined)
          .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
          .onAreaChange((): void => this.pause.buttonsMoved())
          .onClick((): void => {
            if (!this.canAnswer(identity)) return;
            void this.answerRound(item, 'done');
          });
        }
      } else if (item.kind === 'asking') {
        Text(workflowCopy(this.lang).askingDetail)
          .fontSize(12.5)
          .fontColor(this.approvalPalette().ink2);
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'arrow-right', iconSize: 14, tint: this.approvalPalette().onFill });
            Text(workflowCopy(this.lang).askingOpenSession)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.approvalPalette().onFill);
          }
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .enabled(item.sessionId !== undefined && item.sessionId.length > 0)
        .onClick((): void => {
          if (this.onOpenSession !== undefined && item.sessionId !== undefined && item.sessionId.length > 0) {
            this.onOpenSession(this.fullSessionId(item.sessionId));
          }
        });
      } else if (item.kind === 'blocked') {
        Text(this.blockedSummary(item))
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.approvalPalette().danger);
        if (this.blockedElsewhere(item).length > 0) {
          Text(this.blockedElsewhere(item))
            .fontSize(12.5)
            .lineHeight(18)
            .fontColor(this.approvalPalette().ink2);
        }

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).blockedNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.approvalPalette().ink)
          .placeholderColor(this.approvalPalette().faint)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => {
            if (this.shownNeed !== taskNeedKey(item)) return;
            this.typeNote(this.shownNeed, val);
          });

        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.approvalPalette().onFill });
            Text(workflowCopy(this.lang).blockedRetry)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.approvalPalette().onFill);
          }
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .enabled(this.hostOnline && !this.busy && !this.answersWait && item.stepId !== undefined)
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .onAreaChange((): void => this.pause.buttonsMoved())
        .onClick((): void => {
          if (!this.canAnswer(identity)) return;
          if (item.stepId !== undefined) void this.retryStep(item.stepId, identity);
        });
      } else if (item.kind === 'stuck') {
        Text(this.stuckSummary(item))
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.approvalPalette().ink2);
        if (item.detail !== undefined && item.detail.length > 0) {
          Text(item.detail)
            .fontSize(12)
            .lineHeight(17)
            .fontColor(this.approvalPalette().ink3)
            .copyOption(CopyOptions.LocalDevice);
        }
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).stuckCancel)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().danger);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().dangerTint)
          .enabled(this.hostOnline && !this.busy && !this.answersWait)
          .onClick((): void => {
            if (!this.canAnswer(identity)) return;
            if (this.onCancelTask !== undefined) this.onCancelTask();
          });

          Button({ type: ButtonType.Normal }) {
            Text(this.retryTitle(item))
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.approvalPalette().onFill);
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && !this.answersWait && item.stepId !== undefined)
          .onClick((): void => {
            if (!this.canAnswer(identity)) return;
            if (item.stepId !== undefined) void this.retryStep(item.stepId, identity);
          });
        }
        .width('100%')
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .onAreaChange((): void => this.pause.buttonsMoved());
        if (this.stepOf(item.stepId)?.by === 'agent') {
          Button({ type: ButtonType.Normal }) {
            Text(returnCopy(this.lang).chooseWho)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink);
          }
          .height(38)
          .width('100%')
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().subtle)
          .enabled(this.hostOnline && !this.busy)
          .onClick((): void => {
            if (this.onPickAgent !== undefined && item.stepId !== undefined) this.onPickAgent(item.stepId);
          });
        }
      } else if (item.kind === 'circuit_breaker') {
        YuyuTaskPauseDock({
          pause: item.pause,
          noteText: this.noteText,
          palette: this.approvalPalette(),
          lang: this.lang,
          hostOnline: this.hostOnline,
          busy: this.busy,
          answersWait: this.answersWait,
          onNoteChange: (val: string): void => {
            if (this.shownNeed !== taskNeedKey(item)) return;
            this.typeNote(this.shownNeed, val);
          },
          onButtonsMoved: (): void => this.pause.buttonsMoved(),
          onSubmit: (): void => {
            if (!this.canAnswer(identity) || item.pause === undefined) return;
            const by: TaskExtendLimit = item.pause.kind === 'max_duration' ? { minutes: 30 } : { rounds: 5 };
            void this.extendLimit(by);
          },
        });
      } else if (item.kind === 'end_merge') {
        Text(wordedText(item.errorMessage, item.error ?? workflowCopy(this.lang).endMergeDetail, this.lang))
          .fontSize(12.5)
          .fontColor(this.approvalPalette().ink2);
        Button({ type: ButtonType.Normal }) {
          Text(workflowCopy(this.lang).endMergeOpen)
            .fontSize(13.5)
            .fontWeight(600)
            .fontColor(this.approvalPalette().onFill);
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .enabled(item.sessionId !== undefined && item.sessionId.length > 0)
        .onClick((): void => {
          if (this.onOpenSession !== undefined && item.sessionId !== undefined && item.sessionId.length > 0) {
            this.onOpenSession(this.fullSessionId(item.sessionId));
          }
        });
      } else {
        Text(taskUnknownNeedText(this.lang))
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.approvalPalette().ink2);
      }
    }
    .width('100%')
    .padding(14)
    .alignItems(HorizontalAlign.Start)
    // From here on it stays on screen while others come and go.
    .onAppear((): void => { this.shownNeed = taskNeedKey(item); });
  }
}
