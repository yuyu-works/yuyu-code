// Dedicated Plan Approval card, LCS Plan Changes diff view, Full Plan sheet, and settled line,
// ported from Kettu for iOS AskCards.swift (PlanApprovalCard, PlanChanges) & FullPlanPage.swift.

import { backSteps } from '../state/BackSteps';
import type { RequestPlanEdit } from '../state/RequestStore';
import {
  diffPlanLines,
  parseMarkdown,
  permissionAllows,
  permissionOpenKey,
  planBuildOptions,
  planDiffStats,
  planFeedbackOption,
  preferredPlanOptionId,
  SIGHT_STEPS,
  TargetSight,
  wordedText,
} from '@yuyu/kit';
import type { PermissionOption, PermissionRequest, PlanDiffLine } from '@yuyu/kit';
import { pasteboard } from '@kit.BasicServicesKit';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { planOptionLabel, RequestChoiceMark, RequestDoneLine, RequestWaitingFooter } from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

@Component
export struct PlanApprovalCard {
  @Prop @Watch('syncSight') request: PermissionRequest;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State viewTab: 'plan' | 'changes' = 'plan';
  @State selectedOptionId: string = '';
  @State feedbackText: string = '';
  @State copied: boolean = false;
  @State fullPlanOpen: boolean = false;
  @State expandedSettled: boolean = false;
  @State private pendingRev: number = 0;
  private sight: TargetSight = new TargetSight();
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onRespond: (requestId: string, optionId: string, note?: string) => Promise<void> = async () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;
  planEdit?: RequestPlanEdit;
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private feedbackFieldId(): string {
    return this.fieldAnchorPrefix.length > 0 ? `${this.fieldAnchorPrefix}:plan-feedback` : '';
  }

  aboutToAppear(): void {
    const draft = this.planEdit?.draft;
    this.selectedOptionId = draft?.optionId || preferredPlanOptionId(this.request.options);
    this.feedbackText = draft?.feedback ?? '';
  }

  aboutToDisappear(): void {
    this.pending.dispose();
    this.sight.forget();
  }

  syncSight(): void {
    if (this.request.resolvedOptionId !== undefined) this.sight.forget();
    else this.sight.sync(permissionOpenKey(this.request), true);
  }

  private isBusy(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending('submit');
  }

  private isSpinning(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner('submit');
  }

  private planMarkdown(): string {
    return this.request.plan?.markdown ?? this.request.summary;
  }

  private previousMarkdown(): string | undefined {
    const prev = this.request.plan?.previous;
    if (prev === undefined || prev.trim().length === 0) return undefined;
    if (prev.trim() === this.planMarkdown().trim()) return undefined;
    return prev;
  }

  private diffLines(): PlanDiffLine[] {
    const prev = this.previousMarkdown();
    if (prev === undefined) return [];
    return diffPlanLines(prev, this.planMarkdown());
  }

  private buildChoices(): PermissionOption[] {
    return planBuildOptions(this.request.options);
  }

  private feedbackChoice(): PermissionOption | undefined {
    return planFeedbackOption(this.request.options);
  }

  private planTitle(): string {
    const s = requestStrings(this.strings.language);
    if (this.request.planVersion !== undefined && this.request.planVersion > 0) {
      return s.planVersion.replace('{n}', String(this.request.planVersion));
    }
    return s.planLabel;
  }

  private copyPlan(): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.planMarkdown());
      void pasteboard.getSystemPasteboard().setData(data);
      this.copied = true;
      setTimeout((): void => { this.copied = false; }, 1800);
    } catch { /* ignore */ }
  }

  private submitChoice(): void {
    if (!this.online || this.isBusy()) return;
    const trimmed = this.feedbackText.trim();
    const fb = this.feedbackChoice();
    const targetId = trimmed.length > 0 && fb !== undefined
      ? fb.optionId
      : (this.selectedOptionId.length > 0 ? this.selectedOptionId : preferredPlanOptionId(this.request.options));
    if (targetId.length === 0) return;
    const noteArg = trimmed.length > 0 && fb !== undefined ? trimmed : undefined;
    void this.pending.run(
      'submit',
      async (): Promise<void> => {
        await this.onRespond(this.request.requestId, targetId, noteArg);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private settledApproved(): boolean {
    if (this.request.resultKind === 'cancelled' || this.request.resultKind === 'withdrawn') return false;
    if (permissionAllows(this.request.resultKind)) return true;
    return false;
  }

  /** The mode the plan is built in. */
  private settledMode(): string {
    return wordedText(this.request.resultMessage, this.request.resultLabel ?? '', this.strings.language);
  }

  private settledSummaryText(): string {
    const s = requestStrings(this.strings.language);
    if (this.request.resultKind === 'cancelled') return s.cancelled;
    if (this.request.resultKind === 'withdrawn') return s.withdrawn;
    if (this.settledApproved()) {
      const mode = this.settledMode();
      return mode.length > 0 ? `${s.planApproved} · ${mode}` : s.planApproved;
    }
    if (this.request.answeredNote !== undefined && this.request.answeredNote.length > 0) {
      return `${s.planFeedbackSent}: ${this.request.answeredNote}`;
    }
    return s.planFeedbackSent;
  }

  @Builder
  private PlanChangesList() {
    Column({ space: 2 }) {
      ForEach(this.diffLines(), (line: PlanDiffLine, idx: number) => {
        Row({ space: 6 }) {
          Text(line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' ')
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(line.kind === 'added' ? this.palette.added : line.kind === 'removed' ? this.palette.removed : this.palette.faint)
            .width(10);
          Text(line.text.length > 0 ? line.text : ' ')
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(line.kind === 'removed' ? this.palette.threadMuted : this.palette.ink)
            .decoration({ type: line.kind === 'removed' ? TextDecorationType.LineThrough : TextDecorationType.None })
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 8, right: 8, top: 2, bottom: 2 })
        .backgroundColor(line.kind === 'added' ? this.palette.diffAdd : line.kind === 'removed' ? this.palette.diffDel : Color.Transparent)
        .borderRadius(4);
      }, (_line: PlanDiffLine, idx: number): string => `pl-${idx}`);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private FullPlanSheet() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(this.planTitle())
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);

        Button(this.copied ? requestStrings(this.strings.language).copied : requestStrings(this.strings.language).copy)
          .height(32)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(16)
          .onClick((): void => this.copyPlan());

        Button(requestStrings(this.strings.language).close)
          .height(32)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(16)
          .onClick((): void => { this.fullPlanOpen = false; });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 12 })
      .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle });

      if (this.previousMarkdown() !== undefined) {
        Row({ space: 6 }) {
          Button(requestStrings(this.strings.language).planTab)
            .height(30)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(this.viewTab === 'plan' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.viewTab === 'plan' ? this.palette.ink : this.palette.ink3)
            .backgroundColor(this.viewTab === 'plan' ? this.palette.card : Color.Transparent)
            .borderRadius(8)
            .onClick((): void => { this.viewTab = 'plan'; });

          Button(`${requestStrings(this.strings.language).changesTab} (+${planDiffStats(this.diffLines()).added} -${planDiffStats(this.diffLines()).removed})`)
            .height(30)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(this.viewTab === 'changes' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.viewTab === 'changes' ? this.palette.ink : this.palette.ink3)
            .backgroundColor(this.viewTab === 'changes' ? this.palette.card : Color.Transparent)
            .borderRadius(8)
            .onClick((): void => { this.viewTab = 'changes'; });
        }
        .padding(4)
        .margin({ left: 16, right: 16, top: 10 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(10);
      }

      Scroll() {
        Column() {
          if (this.viewTab === 'changes' && this.previousMarkdown() !== undefined) {
            this.PlanChangesList();
          } else {
            MarkdownText({
              blocks: parseMarkdown(this.planMarkdown()),
              palette: this.palette,
              language: this.strings.language,
              textSizeIndex: this.textSizeIndex,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.planPaper);
  }

  build() {
    if (this.request.resolvedOptionId !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.settledApproved() ? 'check-circle' : 'x-circle',
          tone: this.settledApproved() ? 'ok' : 'muted',
          text: this.settledSummaryText(),
          deviceName: this.request.answeredDevice?.name ?? '',
          trailingLabel: this.planMarkdown().length > 0
            ? (this.expandedSettled ? requestStrings(this.strings.language).hidePlan : requestStrings(this.strings.language).showPlan)
            : '',
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => { this.expandedSettled = !this.expandedSettled; },
        });

        if (this.settledApproved() && this.settledMode().length > 0) {
          Text(requestStrings(this.strings.language).planModeChanged.replace('{mode}', this.settledMode()))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadFaint)
            .padding({ left: 21 });
        }

        if (this.expandedSettled && this.planMarkdown().length > 0) {
          Column() {
            MarkdownText({
              blocks: parseMarkdown(this.planMarkdown()),
              palette: this.palette,
              language: this.strings.language,
              textSizeIndex: this.textSizeIndex,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(12)
          .backgroundColor(this.palette.planPaper)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.line });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        // Header row: Plan N badge, Plan/Changes toggle, Copy button
        Row({ space: 8 }) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'plan', iconSize: 15, tint: this.palette.ink });
            Text(this.planTitle())
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }

          if (this.previousMarkdown() !== undefined) {
            Row({ space: 2 }) {
              Text(requestStrings(this.strings.language).planTab)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(this.viewTab === 'plan' ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.viewTab === 'plan' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.viewTab === 'plan' ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.viewTab = 'plan'; });

              Text(requestStrings(this.strings.language).changesTab)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(this.viewTab === 'changes' ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.viewTab === 'changes' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .backgroundColor(this.viewTab === 'changes' ? this.palette.card : Color.Transparent)
                .borderRadius(7)
                .onClick((): void => { this.viewTab = 'changes'; });
            }
            .padding(2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(9);
          }

          Blank();

          Row({ space: 4 }) {
            YuyuIcon({ icon: this.copied ? 'check' : 'copy', iconSize: 14, tint: this.copied ? this.palette.ok : this.palette.ink3 });
            Text(this.copied ? requestStrings(this.strings.language).copied : requestStrings(this.strings.language).copy)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.copied ? this.palette.ok : this.palette.ink3);
          }
          .padding({ left: 7, right: 7, top: 4, bottom: 4 })
          .borderRadius(8)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.copyPlan());
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 11, bottom: 9 })
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

        // Plan content preview
        Column({ space: 8 }) {
          Column() {
            if (this.viewTab === 'changes' && this.previousMarkdown() !== undefined) {
              this.PlanChangesList();
            } else {
              MarkdownText({
                blocks: parseMarkdown(this.planMarkdown()),
                palette: this.palette,
                language: this.strings.language,
                textSizeIndex: this.textSizeIndex,
                onOpenArtifactLink: this.onOpenArtifactLink,
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .constraintSize({ maxHeight: 280 })
          .clip(true);

          Text(requestStrings(this.strings.language).showFullPlan)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ top: 2, bottom: 2 })
            .onClick((): void => { this.fullPlanOpen = true; });
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 13, right: 13, top: 10, bottom: 11 });

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 8 }) {
            ForEach(this.buildChoices(), (opt: PermissionOption) => {
              Row({ space: 9 }) {
                RequestChoiceMark({
                  multi: false,
                  checked: this.feedbackText.trim().length === 0 && this.selectedOptionId === opt.optionId,
                  palette: this.palette,
                });
                Column({ space: 2 }) {
                  Text(planOptionLabel(opt, this.strings.language))
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (opt.description !== undefined && opt.description.length > 0) {
                    Text(wordedText(opt.descriptionMessage, opt.description, this.strings.language))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.feedbackText.trim().length === 0 && this.selectedOptionId === opt.optionId
                ? this.palette.controlTint : Color.Transparent)
              .onClick((): void => {
                this.selectedOptionId = opt.optionId;
                this.feedbackText = '';
                this.planEdit?.save(opt.optionId, '', false);
              });
            }, (opt: PermissionOption): string => opt.optionId);

            if (this.feedbackChoice() !== undefined) {
              TextArea({
                text: this.feedbackText,
                placeholder: requestStrings(this.strings.language).keepPlanningPlaceholder,
              })
                .id(this.feedbackFieldId())
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.feedbackText.trim().length > 0 ? this.palette.controlTint : Color.Transparent)
                .borderRadius(10)
                .border({
                  width: 0.75,
                  style: this.feedbackText.trim().length > 0 ? BorderStyle.Solid : BorderStyle.Dashed,
                  color: this.feedbackText.trim().length > 0 ? this.palette.control : this.palette.lineStrong,
                })
                .constraintSize({ minHeight: 42, maxHeight: 100 })
                .enabled(this.online && !this.isBusy())
                .onFocus((): void => {
                  const id = this.feedbackFieldId();
                  if (id.length > 0) this.onFieldFocus(id);
                })
                .onBlur((): void => {
                  const id = this.feedbackFieldId();
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onDisAppear((): void => {
                  const id = this.feedbackFieldId();
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onChange((val: string): void => {
                  this.feedbackText = val;
                  this.planEdit?.save(this.selectedOptionId, val, false);
                });
            }

            Button() {
              Row({ space: 6 }) {
                if (this.isSpinning()) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
                }
                Text(this.feedbackText.trim().length > 0
                  ? requestStrings(this.strings.language).sendFeedback
                  : requestStrings(this.strings.language).startBuilding)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(40)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(11)
              .enabled(this.online && !this.isBusy())
              .opacity(this.online && (!this.isBusy() || this.isSpinning()) ? 1 : 0.55)
              .onClick((): void => this.submitChoice());

            Text(requestStrings(this.strings.language).planFootnote)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
          .width('100%')
          .padding(11);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            palette: this.palette,
            lang: this.strings.language,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.planPaper)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(permissionOpenKey(this.request), part, true);
      })
      .bindSheet($$this.fullPlanOpen, this.FullPlanSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.planPaper,
      });
    }
  }
}
