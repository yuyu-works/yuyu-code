// Liquid-glass bottom approval & action dock for Workflow Tasks,
// ported 1:1 from Kettu for iOS TaskDock.swift.
// Handles review, person, asking, blocked, stuck, and end_merge TaskNeedSummary
// items with multi-item paging.

import { isNoteOnlyReview, wordedText, workflowOutcomeName, workflowStepDisplayName } from '@yuyu/kit';
import type {
  HandedDocument,
  RoundView,
  TaskNeedSummary,
  TaskViewSummary,
  WorkflowOutcome,
  WorkflowStep,
} from '@yuyu/kit';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  blockedReasonText,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export function taskNeedKey(need: TaskNeedSummary): string {
  return `${need.kind}/${need.stepId ?? ''}/${need.roundId ?? ''}`;
}

@Component
export struct TaskDock {
  @Prop @Watch('onTaskViewChange') taskView: TaskViewSummary;
  /** The item it shows, by its key. The page may set it, too, to open another. */
  @Link @Watch('dropOldNote') shownNeed: string;
  @Prop @Watch('dropOldNote') hostId: string = '';
  @Prop hostOnline: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onReview?: (roundId: string, approve: boolean, note?: string) => Promise<boolean>;
  onAnswer?: (roundId: string, outcome: string, note?: string) => Promise<boolean>;
  onRetryStep?: (stepId: string, note?: string) => void;
  /** Someone else takes over a step that is stuck. */
  onPickAgent?: (stepId: string) => void;
  onCancelTask?: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenDocument?: (artifactId: string, version: number, title: string, reviewRoundId?: string) => void;

  @State noteText: string = '';
  /** The item the note was written for, so it is never sent with the answer to another. */
  private noteNeed: string = '';
  private noteRevision: number = 0;
  /** Where the item on screen was last, for the next to take its place once it is answered. */
  private shownAt: number = 0;

  aboutToAppear(): void {
    this.onTaskViewChange();
  }

  onTaskViewChange(): void {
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
    const owner = JSON.stringify([this.hostId, this.taskView.summary?.id, key]);
    if (owner === this.noteNeed) return;
    this.noteNeed = owner;
    this.editNote('');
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
    return this.taskView.needs;
  }

  private current(): TaskNeedSummary | undefined {
    const list = this.items();
    return list.length === 0 ? undefined : list[this.shownIndex()];
  }

  private turnPage(by: number): void {
    const list = this.items();
    if (list.length === 0) return;
    this.showAt((this.shownIndex() + by + list.length) % list.length);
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
      ? workflowOutcomeName(this.taskView, round.stepId, round.outcome, this.lang)
      : '';
    return [outcome, round.note ?? ''].filter((part: string): boolean => part.length > 0).join('\n');
  }

  private stepOf(stepId: string | undefined): WorkflowStep | undefined {
    if (stepId === undefined || stepId.length === 0) return undefined;
    const steps = this.taskView.fullWorkflow?.steps ?? [];
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].id === stepId) return steps[i];
    }
    return undefined;
  }

  private roundOf(roundId: string | undefined): RoundView | undefined {
    if (roundId === undefined || roundId.length === 0) return undefined;
    const rounds = this.taskView.fullRounds ?? [];
    for (let i = 0; i < rounds.length; i++) {
      if (rounds[i].id === roundId) return rounds[i];
    }
    return undefined;
  }

  private stepTitleOf(stepId: string | undefined): string {
    if (stepId === undefined || stepId.length === 0) return workflowCopy(this.lang).endMergeOpen;
    if (this.taskView.fullWorkflow !== undefined) {
      return workflowStepDisplayName(this.taskView.fullWorkflow, stepId, this.lang);
    }
    const brief = this.taskView.workflow?.steps ?? [];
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
    return 'merge';
  }

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  private tintFor(item: TaskNeedSummary): string {
    if (item.kind === 'blocked' || item.kind === 'stuck') return this.approvalPalette().danger;
    return this.approvalPalette().fox;
  }

  private fullSessionId(raw: string): string {
    return raw.includes('/') ? raw : `${this.hostId}/${raw}`;
  }

  private editNote(text: string): void {
    this.noteRevision++;
    this.noteText = text;
  }

  private async answerRound(item: TaskNeedSummary, choice: boolean | string): Promise<void> {
    if (!item.roundId || this.busy || !this.hostOnline || this.shownNeed !== taskNeedKey(item)) return;
    const revision = this.noteRevision;
    const note = this.noteText.trim() || undefined;
    const sent = typeof choice === 'boolean' ? await this.onReview?.(item.roundId, choice, note) :
      await this.onAnswer?.(item.roundId, choice, note);
    // The user can change the note or move to another round while the answer is in flight.
    if (sent && this.noteRevision === revision) this.editNote('');
  }

  private clearNote(): string | undefined {
    const trimmed = this.noteText.trim();
    this.noteText = '';
    return trimmed.length > 0 ? trimmed : undefined;
  }

  build() {
    if (this.items().length > 0) {
      Column() {
        // Keyed, because a @Builder parameter passed by value does not refresh when the need changes.
        ForEach(
          this.shownNeeds(),
          (item: TaskNeedSummary) => {
            this.DockContent(item);
          },
          (item: TaskNeedSummary): string => JSON.stringify(item),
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
  private DockContent(item: TaskNeedSummary) {
    Column({ space: 10 }) {
      // Header + pager
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.iconFor(item), iconSize: 16, tint: this.tintFor(item) });
        Text(this.stepTitleOf(item.stepId))
          .fontSize(14)
          .fontWeight(600)
          .fontColor(this.approvalPalette().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.items().length > 1) {
          Row({ space: 6 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-left', iconSize: 14, tint: this.approvalPalette().ink2 });
            }
            .width(24)
            .height(24)
            .borderRadius(12)
            .backgroundColor(this.approvalPalette().subtle)
            .onClick((): void => {
              this.showAt((this.shownIndex() - 1 + this.items().length) % this.items().length);
            });

            Text(`${this.shownIndex() + 1}/${this.items().length}`)
              .fontSize(11.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink3);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.approvalPalette().ink2 });
            }
            .width(24)
            .height(24)
            .borderRadius(12)
            .backgroundColor(this.approvalPalette().subtle)
            .onClick((): void => {
              this.showAt((this.shownIndex() + 1) % this.items().length);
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
          .onChange((val: string): void => { this.editNote(val); });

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
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
            void this.answerRound(item, false);
          });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.busy) {
                TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 14, tint: '#FFFFFF' });
              }
              Text(workflowCopy(this.lang).reviewApprove)
                .fontSize(13.5)
                .fontWeight(600)
                .fontColor('#FFFFFF');
            }
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
            void this.answerRound(item, true);
          });
        }
        .width('100%');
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
          .onChange((val: string): void => { this.editNote(val); });

        if (this.outcomesForStep(item.stepId).length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(
              this.outcomesForStep(item.stepId),
              (oc: WorkflowOutcome, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Text(workflowOutcomeName(this.taskView, item.stepId ?? '', oc.name, this.lang))
                    .fontSize(13.5)
                    .fontWeight(idx === 0 ? 600 : 500)
                    .fontColor(idx === 0 ? '#FFFFFF' : this.approvalPalette().ink);
                }
                .height(36)
                .padding({ left: 14, right: 14 })
                .margin({ right: 8, bottom: 6 })
                .borderRadius(10)
                .backgroundColor(idx === 0 ? this.approvalPalette().control : this.approvalPalette().subtle)
                .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
                .onClick((): void => {
                  void this.answerRound(item, oc.name);
                });
              },
              (oc: WorkflowOutcome): string => oc.name,
            );
          }
          .width('100%');
        } else {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).personRespond)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
          .height(38)
          .width('100%')
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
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
        Text(item.blockedReason !== undefined
          ? blockedReasonText(item.blockedReason, this.lang)
          : (item.detail ?? workflowCopy(this.lang).stuckDetail))
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.approvalPalette().danger);

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).blockedNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.approvalPalette().ink)
          .placeholderColor(this.approvalPalette().faint)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => { this.noteText = val; });

        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'refresh', iconSize: 14, tint: '#FFFFFF' });
            Text(workflowCopy(this.lang).blockedRetry)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.approvalPalette().control)
        .enabled(this.hostOnline && !this.busy && item.stepId !== undefined)
        .onClick((): void => {
          if (this.onRetryStep !== undefined && item.stepId !== undefined) {
            this.onRetryStep(item.stepId, this.clearNote());
          }
        });
      } else if (item.kind === 'stuck') {
        Text(item.detail ?? workflowCopy(this.lang).stuckDetail)
          .fontSize(12.5)
          .fontColor(this.approvalPalette().ink2);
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
          .enabled(this.hostOnline && !this.busy)
          .onClick((): void => {
            if (this.onCancelTask !== undefined) this.onCancelTask();
          });

          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).stuckRetry)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.approvalPalette().control)
          .enabled(this.hostOnline && !this.busy && item.stepId !== undefined)
          .onClick((): void => {
            if (this.onRetryStep !== undefined && item.stepId !== undefined) {
              this.onRetryStep(item.stepId, this.clearNote());
            }
          });
        }
        .width('100%');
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
      } else {
        Text(wordedText(item.errorMessage, item.error ?? workflowCopy(this.lang).endMergeDetail, this.lang))
          .fontSize(12.5)
          .fontColor(this.approvalPalette().ink2);
        Button({ type: ButtonType.Normal }) {
          Text(workflowCopy(this.lang).endMergeOpen)
            .fontSize(13.5)
            .fontWeight(600)
            .fontColor('#FFFFFF');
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
      }
    }
    .width('100%')
    .padding(14)
    .alignItems(HorizontalAlign.Start)
    // From here on it stays on screen while others come and go.
    .onAppear((): void => { this.shownNeed = taskNeedKey(item); });
  }
}
