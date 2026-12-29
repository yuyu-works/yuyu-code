// Unified inline agent question card with multi-question step switcher, recommended pills,
// radio/checkbox selection, custom answer row, and collapsible settled Q&A line —
// ported from Kettu for iOS AskCards.swift (QuestionCard) & QuestionCardModel.swift.

import {
  isQuestionPromptAnswered,
  questionHeaderNote,
  questionStepTitle,
  questionSummaryCounts,
  selectQuestionChoice,
  splitRecommendedLabel,
  writeQuestionText,
} from '@yuyu/kit';
import type { AgentQuestion, QuestionAnswer, QuestionChoice, QuestionPrompt, QuestionResult } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { RequestAgentHeading, RequestChoiceMark, RequestDoneLine } from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

/** The enclosing page may keep unfinished, non-secret answers across card replacements. */
export interface QuestionDraft {
  read: () => QuestionAnswer[];
  write: (answers: QuestionAnswer[]) => void;
  discard: () => void;
}

@Component
export struct QuestionCard {
  @Prop question: AgentQuestion;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  /** Inside a card that says who asks and has the frame. */
  @Prop nested: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State answers: QuestionAnswer[] = [];
  draft?: QuestionDraft;
  @State currentIndex: number = 0;
  @State expandedSettled: boolean = false;
  @State private pendingRev: number = 0;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onSubmit: (requestId: string, answers: QuestionAnswer[]) => Promise<void> = async () => {};
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private inputFieldId(): string {
    return this.fieldAnchorPrefix.length > 0 ? `${this.fieldAnchorPrefix}:q-input` : '';
  }

  aboutToAppear(): void {
    if (this.draft) this.answers = this.draft.read();
  }

  aboutToDisappear(): void {
    this.pending.dispose();
  }

  private isBusy(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending('question');
  }

  private isKeySpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private allPrompts(): QuestionPrompt[] {
    if (this.question.prompts !== undefined && this.question.prompts.length > 0) {
      return this.question.prompts;
    }
    return [this.question];
  }

  private safeIndex(): number {
    const list = this.allPrompts();
    if (list.length === 0) return 0;
    return Math.max(0, Math.min(this.currentIndex, list.length - 1));
  }

  private currentPrompt(): QuestionPrompt {
    const list = this.allPrompts();
    return list[this.safeIndex()];
  }

  private answer(index: number): QuestionAnswer {
    return this.answers.find((item: QuestionAnswer): boolean => item.question === index) ??
      { question: index, choices: [] };
  }

  private save(answer: QuestionAnswer): void {
    this.answers = this.answers.filter((item: QuestionAnswer): boolean => item.question !== answer.question).concat([answer]);
    if (this.draft) {
      const prompts = this.allPrompts();
      this.draft.write(this.answers.filter(item => prompts[item.question] && !prompts[item.question].secret));
    }
  }

  private toggle(prompt: QuestionPrompt, index: number, choice: number): void {
    if (this.question.submitted || this.isBusy() || !this.online) return;
    this.save(selectQuestionChoice(this.answer(index), choice, prompt.multiSelect));
  }

  private answeredCount(): number {
    let count = 0;
    const total = this.allPrompts().length;
    for (let i = 0; i < total; i++) {
      if (isQuestionPromptAnswered(this.answer(i))) count++;
    }
    return count;
  }

  private send(skipAll: boolean): void {
    if (!this.online || this.isBusy()) return;
    const key = skipAll ? 'skip' : 'submit';
    const payload = skipAll ? [] : this.answers.filter((item: QuestionAnswer): boolean => isQuestionPromptAnswered(item));
    void this.pending.run(
      key,
      async (): Promise<void> => {
        await this.onSubmit(this.question.requestId, payload);
      },
      {
        groupKey: 'question',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private settledResults(): QuestionResult[] {
    return this.question.answeredQuestions ?? [];
  }

  private settledSummaryText(): string {
    const s = requestStrings(this.strings.language);
    if (this.question.questionEnd === 'cancelled') return s.questionCancelled;
    if (this.question.questionEnd === 'interrupted') return s.questionInterrupted;
    if (this.question.questionEnd === 'replaced') return s.questionReplaced;
    if (this.question.resultKind === 'cancelled') return s.cancelled;
    if (this.question.resultKind === 'withdrawn') return s.withdrawn;
    const results = this.settledResults();
    if (results.length === 0) return s.answered;
    const counts = questionSummaryCounts(results);
    if (counts.answered === 0) return s.skipped;
    if (counts.total === 1) {
      const first = results[0];
      if (first.answer !== undefined && first.answer.length > 0) return `${s.answered} · ${first.answer}`;
      return s.answered;
    }
    if (counts.answered === counts.total) return s.answered;
    return s.answeredCount.replace('{done}', String(counts.answered)).replace('{total}', String(counts.total));
  }

  private endedUnanswered(): boolean {
    return this.question.questionEnd !== undefined ||
      this.question.resultKind === 'cancelled' || this.question.resultKind === 'withdrawn';
  }

  private headingText(): string {
    const s = requestStrings(this.strings.language);
    const agent = this.agentName.length > 0 ? this.agentName : (this.agentId.length > 0 ? this.agentId : 'Agent');
    return s.asks.replace('{agent}', agent);
  }

  build() {
    if (this.question.submitted) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.endedUnanswered()
            ? 'minus-circle'
            : (this.settledResults().length > 0 && questionSummaryCounts(this.settledResults()).answered === 0
              ? 'minus-circle' : 'check-circle'),
          tone: this.endedUnanswered()
            ? 'muted'
            : (this.settledResults().length > 0 && questionSummaryCounts(this.settledResults()).answered === 0
              ? 'muted' : 'ok'),
          text: this.settledSummaryText(),
          deviceName: this.question.answeredDevice?.name ?? '',
          trailingLabel: this.settledResults().length > 0
            ? (this.expandedSettled ? requestStrings(this.strings.language).hideAnswers : requestStrings(this.strings.language).showAnswers)
            : '',
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => { this.expandedSettled = !this.expandedSettled; },
        });

        if (this.question.questionEnd !== undefined && this.question.prompt.length > 0) {
          Text(this.question.prompt)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.threadFaint)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .padding({ left: 21 });
        }

        if (this.expandedSettled && this.settledResults().length > 0) {
          Column({ space: 8 }) {
            ForEach(this.settledResults(), (result: QuestionResult, idx: number) => {
              Column({ space: 3 }) {
                Text(result.question)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .width('100%');
                if (!result.answered) {
                  Text(requestStrings(this.strings.language).skipped)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.palette.threadFaint);
                } else if (result.answer === undefined) {
                  Row({ space: 5 }) {
                    YuyuIcon({ icon: 'lock', iconSize: 12, tint: this.palette.threadFaint });
                    Text(requestStrings(this.strings.language).secretHidden)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.threadFaint);
                  }
                } else {
                  Text(result.answer)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (_r: QuestionResult, idx: number): string => `qa-${idx}`);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(11)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          if (!this.nested) {
            RequestAgentHeading({
              agentId: this.agentId,
              agentName: this.agentName,
              title: this.headingText(),
              badgeText: this.allPrompts().length > 1
                ? requestStrings(this.strings.language).questionOf
                    .replace('{index}', String(this.safeIndex() + 1))
                    .replace('{total}', String(this.allPrompts().length))
                : '',
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
              isDark: this.isDark,
            });
          }

          // Multi-question step switcher pills using Flex Wrap (never horizontal Scroll)
          if (this.allPrompts().length > 1) {
            Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
              ForEach(this.allPrompts(), (p: QuestionPrompt, idx: number) => {
                Row({ space: 4 }) {
                  if (isQuestionPromptAnswered(this.answer(idx))) {
                    YuyuIcon({ icon: 'check', iconSize: 11, tint: this.palette.ok });
                  }
                  Text(questionStepTitle(p, idx, this.strings.language === 'zh-CN'))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(idx === this.safeIndex() ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(idx === this.safeIndex() ? this.palette.control : this.palette.ink2)
                    .maxLines(1);
                }
                .padding({ left: 9, right: 9, top: 5, bottom: 5 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(999)
                .backgroundColor(idx === this.safeIndex() ? this.palette.controlTint : this.palette.subtle)
                .border({
                  width: 0.75,
                  color: idx === this.safeIndex() ? this.palette.control : Color.Transparent,
                })
                .onClick((): void => { this.currentIndex = idx; });
              }, (_p: QuestionPrompt, idx: number): string => `step-${idx}`);
            }
            .width('100%');
          }

          // Active question body
          Column({ space: 6 }) {
            if (questionHeaderNote(this.currentPrompt()) !== undefined) {
              Text(questionHeaderNote(this.currentPrompt()) ?? '')
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%');
            }

            Text(this.currentPrompt().prompt)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .width('100%');

            ForEach(this.currentPrompt().choices, (choice: QuestionChoice, choiceIndex: number) => {
              Row({ space: 9 }) {
                RequestChoiceMark({
                  multi: this.currentPrompt().multiSelect,
                  checked: this.answer(this.safeIndex()).choices.includes(choiceIndex),
                  palette: this.palette,
                });
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(splitRecommendedLabel(choice.label).text)
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    if (splitRecommendedLabel(choice.label).recommended) {
                      Text(requestStrings(this.strings.language).recommended)
                        .fontSize(scaledFont(11, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .backgroundColor(this.palette.controlTint)
                        .borderRadius(999);
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (choice.description !== undefined && choice.description.length > 0) {
                    Text(choice.description)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top)
              .padding({ left: 10, right: 10, top: 9, bottom: 9 })
              .borderRadius(10)
              .backgroundColor(this.answer(this.safeIndex()).choices.includes(choiceIndex)
                ? this.palette.controlTint : Color.Transparent)
              .onClick((): void => this.toggle(this.currentPrompt(), this.safeIndex(), choiceIndex));
            }, (choice: QuestionChoice, choiceIndex: number): string => `${this.safeIndex()}-${choice.id}-${choiceIndex}`);

            if (this.currentPrompt().allowsText === true || this.currentPrompt().secret === true ||
              this.currentPrompt().choices.length === 0) {
              Row({ space: 8 }) {
                if (this.currentPrompt().secret === true) {
                  YuyuIcon({ icon: 'lock', iconSize: 14, tint: this.palette.ink3 });
                }
                TextInput({
                  text: this.answer(this.safeIndex()).text ?? '',
                  placeholder: this.currentPrompt().choices.length > 0
                    ? requestStrings(this.strings.language).somethingElse
                    : requestStrings(this.strings.language).typeAnswer,
                })
                  .type(this.currentPrompt().secret === true ? InputType.Password : InputType.Normal)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(Color.Transparent)
                  .layoutWeight(1)
                  .enabled(this.online && !this.isBusy())
                  .onFocus((): void => {
                    const id = this.inputFieldId();
                    if (id.length > 0) this.onFieldFocus(id);
                  })
                  .onBlur((): void => {
                    const id = this.inputFieldId();
                    if (id.length > 0) this.onFieldBlur(id);
                  })
                  .onDisAppear((): void => {
                    const id = this.inputFieldId();
                    if (id.length > 0) this.onFieldBlur(id);
                  })
                  .onChange((text: string): void => {
                    this.save(writeQuestionText(this.answer(this.safeIndex()), text, this.currentPrompt().multiSelect));
                  });
              }
              .id(this.inputFieldId())
              .width('100%')
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(10)
              .backgroundColor((this.answer(this.safeIndex()).text?.trim().length ?? 0) > 0
                ? this.palette.controlTint : Color.Transparent)
              .border({
                width: 0.75,
                style: (this.answer(this.safeIndex()).text?.trim().length ?? 0) > 0 ? BorderStyle.Solid : BorderStyle.Dashed,
                color: (this.answer(this.safeIndex()).text?.trim().length ?? 0) > 0 ? this.palette.control : this.palette.lineStrong,
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding(this.nested ? 0 : 12);

        if (!this.nested) {
          Divider().color(this.palette.line).strokeWidth(0.5);
        }

        // Footer actions: Skip | Back / Next / Submit
        Row({ space: 8 }) {
          Button() {
            Row({ space: 5 }) {
              if (this.isKeySpinning('skip')) {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12 });
              }
              Text(requestStrings(this.strings.language).skip)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
            .height(36)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .padding({ left: 12, right: 12 })
            .enabled(this.online && !this.isBusy())
            .opacity(this.online && (!this.isBusy() || this.isKeySpinning('skip')) ? 1 : 0.55)
            .onClick((): void => this.send(true));

          Blank();

          if (this.allPrompts().length > 1 && this.safeIndex() > 0) {
            Button(requestStrings(this.strings.language).back)
              .height(36)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .padding({ left: 12, right: 12 })
              .enabled(!this.isBusy())
              .onClick((): void => { this.currentIndex = Math.max(0, this.safeIndex() - 1); });
          }

          if (this.allPrompts().length > 1 && this.safeIndex() < this.allPrompts().length - 1) {
            Button(requestStrings(this.strings.language).next)
              .height(36)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .padding({ left: 14, right: 14 })
              .enabled(!this.isBusy())
              .onClick((): void => { this.currentIndex = Math.min(this.allPrompts().length - 1, this.safeIndex() + 1); });
          } else {
            Button() {
              Row({ space: 6 }) {
                if (this.isKeySpinning('submit')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(this.answeredCount() > 1
                  ? requestStrings(this.strings.language).submitAnswers.replace('{n}', String(this.answeredCount()))
                  : requestStrings(this.strings.language).submit)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .height(36)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .padding({ left: 16, right: 16 })
              .enabled(this.online && !this.isBusy() && this.answeredCount() > 0)
              .opacity(this.online && this.answeredCount() > 0 && (!this.isBusy() || this.isKeySpinning('submit')) ? 1 : 0.55)
              .onClick((): void => this.send(false));
          }
        }
        .width('100%')
        .padding({
          left: this.nested ? 0 : 10,
          right: this.nested ? 0 : 10,
          top: 10,
          bottom: this.nested ? 0 : 10,
        })
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .backgroundColor(this.nested ? Color.Transparent : this.palette.card)
      .borderRadius(this.nested ? 0 : 16)
      .border({ width: this.nested ? 0 : 1, color: this.palette.attRing });
    }
  }
}
