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
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  blockedReasonText,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

/** What tells one waiting item from another while others come and go. */
export function taskNeedKey(need: TaskNeedSummary): string {
  return `${need.kind}:${need.stepId ?? ''}:${need.roundId ?? ''}`;
}

@Component
export struct TaskDock {
  @Prop @Watch('dropOldNote') taskView: TaskViewSummary;
  /** The item it shows, by its key. The page may set it, too, to open another. */
  @Link @Watch('dropOldNote') shownNeed: string;
  @Prop hostId: string = '';
  @Prop hostOnline: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onReview?: (roundId: string, approve: boolean, note?: string) => void;
  onAnswer?: (roundId: string, outcome: string, note?: string) => void;
  onRetryStep?: (stepId: string, note?: string) => void;
  onCancelTask?: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenDocument?: (artifactId: string, version: number, title: string, reviewRoundId?: string) => void;

  @State noteText: string = '';
  /** The item the note was written for, so it is never sent with the answer to another. */
  private noteNeed: string = '';
  /** Where the item on screen was last, for the next to take its place once it is answered. */
  private shownAt: number = 0;

  aboutToAppear(): void {
    this.dropOldNote();
  }

  private dropOldNote(): void {
    this.shownAt = this.shownIndex();
    const need = this.current();
    const key = need !== undefined ? taskNeedKey(need) : '';
    if (key === this.noteNeed) return;
    this.noteNeed = key;
    this.noteText = '';
  }

  private items(): TaskNeedSummary[] {
    return this.taskView.needs;
  }

  private current(): TaskNeedSummary | undefined {
    const list = this.items();
    return list.length === 0 ? undefined : list[this.shownIndex()];
  }

  private shownIndex(): number {
    const list = this.items();
    const at = list.findIndex((need: TaskNeedSummary): boolean => taskNeedKey(need) === this.shownNeed);
    return at >= 0 ? at : Math.max(0, Math.min(this.shownAt, list.length - 1));
  }

  private turnPage(by: number): void {
    const list = this.items();
    this.shownNeed = taskNeedKey(list[(this.shownIndex() + by + list.length) % list.length]);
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

  private tintFor(item: TaskNeedSummary): string {
    if (item.kind === 'blocked' || item.kind === 'stuck') return this.palette.danger;
    return this.palette.fox;
  }

  private fullSessionId(raw: string): string {
    return raw.includes('/') ? raw : `${this.hostId}/${raw}`;
  }

  private clearNote(): string | undefined {
    const trimmed = this.noteText.trim();
    this.noteText = '';
    return trimmed.length > 0 ? trimmed : undefined;
  }

  build() {
    if (this.current() !== undefined) {
      Column() {
        // A builder keeps what it was first given, so each need gets a dock of its own.
        ForEach(this.items().slice(this.shownIndex(), this.shownIndex() + 1), (item: TaskNeedSummary) => {
          this.DockContent(item);
        }, (item: TaskNeedSummary): string => JSON.stringify(item));
      }
      .width('100%')
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 0.75, color: this.isDark ? '#30FFFFFF' : this.palette.attRing })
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
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.items().length > 1) {
          Row({ space: 6 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-left', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(24)
            .height(24)
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              this.turnPage(-1);
            });

            Text(`${this.shownIndex() + 1}/${this.items().length}`)
              .fontSize(11.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(24)
            .height(24)
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              this.turnPage(1);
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
            YuyuIcon({ icon: 'doc', iconSize: 17, tint: this.palette.ink2 });
            Column({ space: 2 }) {
              Text(this.reviewDocFor(item)!.title)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Row({ space: 0 }) {
                Text(workflowCopy(this.lang).reviewVersionOnly
                  .replace('{v}', String(this.reviewDocFor(item)!.version)))
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
                if (this.reviewDocFor(item)!.version > 1) {
                  Text(' · ')
                    .fontSize(12)
                    .fontColor(this.palette.ink3);
                  Text(this.lang === 'zh-CN'
                    ? `与第 ${this.reviewDocFor(item)!.version - 1} 版对比`
                    : `Compare with version ${this.reviewDocFor(item)!.version - 1}`)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }
              .alignItems(VerticalAlign.Center);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }
          .width('100%')
          .padding({ left: 11, right: 10, top: 9, bottom: 9 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.lineSubtle })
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
              .fontColor(this.palette.prose)
              .copyOption(CopyOptions.LocalDevice);
          }
          .width('100%')
          .constraintSize({ maxHeight: 120 })
          .align(Alignment.TopStart)
          .scrollBar(BarState.Auto);
        }

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).reviewNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => { this.noteText = val; });

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'reply', iconSize: 14, tint: this.palette.ink });
              Text(workflowCopy(this.lang).reviewSendBack)
                .fontSize(13.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
            if (this.onReview !== undefined && item.roundId !== undefined) {
              this.onReview(item.roundId, false, this.clearNote());
            }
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
          .backgroundColor(this.palette.control)
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
            if (this.onReview !== undefined && item.roundId !== undefined) {
              this.onReview(item.roundId, true, this.clearNote());
            }
          });
        }
        .width('100%');
      } else if (item.kind === 'person') {
        if ((this.stepOf(item.stepId)?.prompt ?? '').length > 0) {
          Text(this.stepOf(item.stepId)!.prompt)
            .fontSize(13)
            .lineHeight(18)
            .fontColor(this.palette.ink2)
            .maxLines(4)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).personNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => { this.noteText = val; });

        if (this.outcomesForStep(item.stepId).length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(
              this.outcomesForStep(item.stepId),
              (oc: WorkflowOutcome, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Text(workflowOutcomeName(this.taskView, item.stepId ?? '', oc.name, this.lang))
                    .fontSize(13.5)
                    .fontWeight(idx === 0 ? 600 : 500)
                    .fontColor(idx === 0 ? '#FFFFFF' : this.palette.ink);
                }
                .height(36)
                .padding({ left: 14, right: 14 })
                .margin({ right: 8, bottom: 6 })
                .borderRadius(10)
                .backgroundColor(idx === 0 ? this.palette.control : this.palette.subtle)
                .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
                .onClick((): void => {
                  if (this.onAnswer !== undefined && item.roundId !== undefined) {
                    this.onAnswer(item.roundId, oc.name, this.clearNote());
                  }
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
          .backgroundColor(this.palette.control)
          .enabled(this.hostOnline && !this.busy && item.roundId !== undefined)
          .onClick((): void => {
            if (this.onAnswer !== undefined && item.roundId !== undefined) {
              this.onAnswer(item.roundId, 'done', this.clearNote());
            }
          });
        }
      } else if (item.kind === 'asking') {
        Text(workflowCopy(this.lang).askingDetail)
          .fontSize(12.5)
          .fontColor(this.palette.ink2);
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'arrow-right', iconSize: 14, tint: '#FFFFFF' });
            Text(workflowCopy(this.lang).askingOpenSession)
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.palette.fox)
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
          .fontColor(this.palette.danger);

        TextInput({ text: this.noteText, placeholder: workflowCopy(this.lang).blockedNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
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
        .backgroundColor(this.palette.control)
        .enabled(this.hostOnline && !this.busy && item.stepId !== undefined)
        .onClick((): void => {
          if (this.onRetryStep !== undefined && item.stepId !== undefined) {
            this.onRetryStep(item.stepId, this.clearNote());
          }
        });
      } else if (item.kind === 'stuck') {
        Text(item.detail ?? workflowCopy(this.lang).stuckDetail)
          .fontSize(12.5)
          .fontColor(this.palette.ink2);
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).stuckCancel)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.danger);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.palette.dangerTint)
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
          .backgroundColor(this.palette.control)
          .enabled(this.hostOnline && !this.busy && item.stepId !== undefined)
          .onClick((): void => {
            if (this.onRetryStep !== undefined && item.stepId !== undefined) {
              this.onRetryStep(item.stepId, this.clearNote());
            }
          });
        }
        .width('100%');
      } else {
        Text(wordedText(item.errorMessage, item.error ?? workflowCopy(this.lang).endMergeDetail, this.lang))
          .fontSize(12.5)
          .fontColor(this.palette.ink2);
        Button({ type: ButtonType.Normal }) {
          Text(workflowCopy(this.lang).endMergeOpen)
            .fontSize(13.5)
            .fontWeight(600)
            .fontColor('#FFFFFF');
        }
        .height(38)
        .width('100%')
        .borderRadius(11)
        .backgroundColor(this.palette.control)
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
