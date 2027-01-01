// Visual decision cards & fullscreen comparison modal (`request_decision` / `decisions.answer` / `decisions.undo`),
// ported 1:1 from Kettu for iOS DecisionCards.swift & mobile-full-hifi g5-requests.

import { LengthMetrics } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import {
  AnswerNotShown,
  AnswerPause,
  decisionArtifactPreview,
  decisionCanUndo,
  decisionHasVisualPreviews,
  decisionOptionById,
  decisionOptionLetter,
  decisionShortLabel,
  defaultDecisionOptionId,
  isCurrentDecisionOption,
  orderedDecisionOptions,
  rawSessionIdOf,
  sendAnswer,
} from '@yuyu/kit';
import type {
  AnswerCheck,
  DecisionAnswerKind,
  DecisionCompareMode,
  DecisionEntry,
  DecisionOption,
  DecisionOptionPreview,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  encodeDecisionAnswerParams,
  encodeDecisionUndoParams,
  parseDecisionAnswerResult,
  parseDecisionUndoResult,
} from '../state/RequestProtocol';
import type { ThemePalette } from '../theme/Palette';
import { requestStrings } from '../theme/RequestStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import { YuyuIcon } from './YuyuIcon';
import {
  RequestAgentHeading,
  RequestChoiceMark,
  RequestDoneLine,
  RequestWaitingFooter,
} from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

/** Calls `decisions.answer` through `store.requestHost`. */
export async function submitDecisionAnswer(
  store: AppStore,
  hostId: string,
  fullSessionId: string,
  entryId: string,
  kind: DecisionAnswerKind,
  optionId?: string,
  note?: string,
): Promise<void> {
  const rawId = rawSessionIdOf(fullSessionId, hostId);
  const params = encodeDecisionAnswerParams(rawId, entryId, kind, optionId, note);
  const raw = await store.requestHost(hostId, 'decisions.answer', params as Object);
  parseDecisionAnswerResult(raw);
}

/** Calls `decisions.undo` through `store.requestHost` and shows feedback toast. */
export async function submitDecisionUndo(
  store: AppStore,
  hostId: string,
  fullSessionId: string,
  entryId: string,
  lang: AppLanguage,
): Promise<boolean> {
  const s = requestStrings(lang);
  const rawId = rawSessionIdOf(fullSessionId, hostId);
  const params = encodeDecisionUndoParams(rawId, entryId);
  const raw = await store.requestHost(hostId, 'decisions.undo', params as Object);
  const res = parseDecisionUndoResult(raw);
  if (res.dispatched) {
    showAppToast(s.decisionUndoUnavailable, '', undefined, 'alert-circle', 2.8);
    return false;
  }
  showAppToast(s.decisionUndoToast, '', undefined, 'undo', 2.4);
  return true;
}

// ============================================================================
// 1. DecisionPreviewView: image blob / artifact preview / sandboxed HTML / card
// ============================================================================

@Component
export struct DecisionPreviewView {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string = '';
  @Prop preview: DecisionOptionPreview = { kind: 'none' };
  @Prop fallbackBlobId: string = '';
  @Prop label: string = '';
  @Prop summary: string = '';
  @Prop compact: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  @State private htmlReady: boolean = false;
  private webController: webview.WebviewController = new webview.WebviewController();

  aboutToAppear(): void {
    this.ensureBlob();
  }

  private effectiveBlobId(): string {
    if (this.preview.pngBlob !== undefined && this.preview.pngBlob.length > 0) {
      return this.preview.pngBlob;
    }
    if (this.preview.kind === 'image') {
      if (this.preview.blob !== undefined && this.preview.blob.length > 0) return this.preview.blob;
      if (this.preview.blobId !== undefined && this.preview.blobId.length > 0) return this.preview.blobId;
    }
    return this.fallbackBlobId;
  }

  private ensureBlob(): void {
    const hash = this.effectiveBlobId();
    if (hash.length > 0 && this.fullSessionId.length > 0) {
      this.store.ensureSessionBlob(this.fullSessionId, hash);
    }
  }

  private resolvedImageUrl(): string {
    // Reference sessionBlobsRevision so ArkUI re-renders once the blob resolves.
    const _rev = this.store.sessionBlobsRevision;
    void _rev;
    const hash = this.effectiveBlobId();
    if (hash.length === 0 || this.fullSessionId.length === 0) return '';
    return this.store.sessionBlobUrl(this.fullSessionId, hash) ?? '';
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.effectiveBlobId().length > 0) {
        if (this.resolvedImageUrl().length > 0) {
          Image(this.resolvedImageUrl())
            .width('100%')
            .height('100%')
            .objectFit(this.compact ? ImageFit.Cover : ImageFit.Contain)
            .autoResize(true)
            .interpolation(ImageInterpolation.Medium);
        } else {
          Column({ space: 6 }) {
            TurnDots({
              phase: 'search',
              color: this.palette.ink3,
              dotGridSize: this.compact ? 12 : 16,
              reduceMotion: this.store.reduceMotion,
            });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .onAppear((): void => this.ensureBlob());
        }
      } else if (this.preview.kind === 'html' && this.preview.html !== undefined && this.preview.html.length > 0) {
        Web({
          src: `data:text/html;charset=utf-8,${encodeURIComponent(this.preview.html)}`,
          controller: this.webController,
        })
          .javaScriptAccess(false)
          .domStorageAccess(false)
          .fileAccess(false)
          .blockNetwork(true)
          .width('100%')
          .height('100%')
          .hitTestBehavior(HitTestMode.None);
      } else if (this.preview.kind === 'artifact') {
        Column({ space: 6 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'artifacts', iconSize: this.compact ? 18 : 24, tint: this.palette.control });
          }
          .width(this.compact ? 34 : 44)
          .height(this.compact ? 34 : 44)
          .borderRadius(this.compact ? 10 : 12)
          .backgroundColor(this.palette.controlTint);

          Text(this.label)
            .fontSize(scaledFont(this.compact ? 12 : 14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          if (this.preview.path !== undefined && this.preview.path.length > 0) {
            Text(this.preview.path)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          } else if (this.summary.length > 0 && !this.compact) {
            Text(this.summary)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textAlign(TextAlign.Center)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .width('100%')
        .height('100%')
        .padding(10)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center);
      } else {
        Column({ space: 4 }) {
          YuyuIcon({ icon: 'layers', iconSize: this.compact ? 16 : 20, tint: this.palette.ink3 });
          Text(this.label.length > 0 ? this.label : requestStrings(this.lang).decisionPreviewFallback)
            .fontSize(scaledFont(this.compact ? 11.5 : 13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.summary.length > 0) {
            Text(this.summary)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textAlign(TextAlign.Center)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .width('100%')
        .height('100%')
        .padding(10)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.subtle)
    .clip(true);
  }
}

// ============================================================================
// 2. DecisionDoneLine: settled line with live countdown-aware Undo action
// ============================================================================

@Component
export struct DecisionDoneLine {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop entry: DecisionEntry;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  /** Now by the clock of the computer, which set the end of Undo. */
  @State private nowMs: number = 0;
  @State private pendingTick: number = 0;
  private undoTimer: number = -1;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    this.syncTimer();
  }

  aboutToDisappear(): void {
    clearInterval(this.undoTimer);
    this.undoTimer = -1;
    this.pendingActions.dispose();
  }

  private isUndoPending(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isPending('undo');
  }

  private isUndoSpinning(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner('undo');
  }

  private syncTimer(): void {
    clearInterval(this.undoTimer);
    this.undoTimer = -1;
    this.nowMs = this.store.hostClockNow(this.hostId);
    if (decisionCanUndo(this.entry, this.nowMs)) {
      this.undoTimer = setInterval((): void => {
        this.nowMs = this.store.hostClockNow(this.hostId);
        if (!decisionCanUndo(this.entry, this.nowMs)) {
          clearInterval(this.undoTimer);
          this.undoTimer = -1;
        }
      }, 1000);
    }
  }

  private summaryText(): string {
    const s = requestStrings(this.lang);
    const zh = this.lang === 'zh-CN';
    if (this.entry.status === 'withdrawn') {
      return this.entry.withdrawnReason !== undefined && this.entry.withdrawnReason.length > 0
        ? `${s.decisionWithdrawnLine} · ${this.entry.withdrawnReason}`
        : s.decisionWithdrawnLine;
    }
    if (this.entry.status === 'expired') {
      return s.decisionExpiredLine;
    }
    const ans = this.entry.answer;
    if (ans === undefined) return s.decisionPickedLine.replace('{label}', this.entry.title);
    if (ans.kind === 'none') {
      return ans.note !== undefined && ans.note.length > 0
        ? `${s.decisionNoneLine} · ${ans.note}`
        : s.decisionNoneLine;
    }
    if (ans.kind === 'revise') {
      return ans.note !== undefined && ans.note.length > 0
        ? `${s.decisionAnotherLine} · ${ans.note}`
        : s.decisionAnotherLine;
    }
    const ordered = orderedDecisionOptions(this.entry.options);
    const opt = decisionOptionById(ordered, ans.optionId);
    let label = ans.optionLabel ?? ans.optionId ?? '';
    if (opt !== undefined) {
      const letter = decisionOptionLetter(opt, ordered);
      if (isCurrentDecisionOption(opt)) {
        label = decisionShortLabel(opt, ordered, zh);
      } else if (letter.length > 0) {
        label = `${letter} · ${opt.label}`;
      } else {
        label = opt.label;
      }
    }
    return s.decisionPickedLine.replace('{label}', label);
  }

  private canUndoNow(): boolean {
    return this.online && !this.isUndoPending() && decisionCanUndo(this.entry, this.nowMs);
  }

  private showUndoTrailing(): boolean {
    return this.isUndoPending() || (this.online && decisionCanUndo(this.entry, this.nowMs));
  }

  private async runUndo(): Promise<void> {
    if (!this.canUndoNow()) return;
    await this.pendingActions.run(
      'undo',
      async (): Promise<void> => {
        await submitDecisionUndo(this.store, this.hostId, this.fullSessionId, this.entry.id, this.lang);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 3.0);
        },
      },
    );
  }

  build() {
    RequestDoneLine({
      icon: this.entry.status === 'answered'
        ? (this.entry.answer?.kind === 'pick' ? 'check-circle' : 'reply')
        : (this.entry.status === 'expired' ? 'clock' : 'minus-circle'),
      tone: this.entry.status === 'answered' ? 'ok' : 'muted',
      text: this.summaryText(),
      deviceName: this.entry.answer?.device?.name ?? '',
      trailingLabel: this.showUndoTrailing() ? requestStrings(this.lang).undo : '',
      trailingDisabled: this.isUndoPending() || !this.online,
      trailingBusy: this.isUndoSpinning(),
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onTrailingClick: (): void => { void this.runUndo(); },
    });
  }
}

// ============================================================================
// 3. DecisionThreadCard: inline thread card for waiting & settled decisions
// ============================================================================

@Component
export struct DecisionThreadCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop entry: DecisionEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenCompare: (entry: DecisionEntry, selectedOptionId: string) => void = () => {};

  @State private selectedOptionId: string = '';
  @State private pendingTick: number = 0;
  @State private actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    this.selectedOptionId = defaultDecisionOptionId(this.entry.options);
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('decision');
  }

  private isSpinning(kind: DecisionAnswerKind): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`inline:${kind}`);
  }

  private ordered(): DecisionOption[] {
    return orderedDecisionOptions(this.entry.options);
  }

  private fallbackBlobForOption(opt: DecisionOption, index: number): string {
    const imgs = this.entry.fallbackImages;
    if (imgs === undefined || imgs.length === 0) return '';
    for (let i = 0; i < imgs.length; i++) {
      if (imgs[i].optionId !== undefined && imgs[i].optionId === opt.id) {
        return imgs[i].blobId;
      }
    }
    if (index >= 0 && index < imgs.length) return imgs[index].blobId;
    return '';
  }

  private contextText(): string {
    return this.entry.context ?? this.entry.prompt ?? '';
  }

  private selectedOption(): DecisionOption | undefined {
    const list = this.ordered();
    return decisionOptionById(list, this.selectedOptionId) ?? list[0];
  }

  private async submitInline(kind: DecisionAnswerKind, optionId?: string): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      `inline:${kind}`,
      async (): Promise<void> => {
        await submitDecisionAnswer(this.store, this.hostId, this.fullSessionId, this.entry.id, kind, optionId);
      },
      {
        groupKey: 'decision',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    if (this.entry.status !== 'waiting') {
      DecisionDoneLine({
        store: this.store,
        hostId: this.hostId,
        fullSessionId: this.fullSessionId,
        entry: this.entry,
        online: this.online,
        palette: this.palette,
        lang: this.lang,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          RequestAgentHeading({
            agentId: this.agentId,
            agentName: this.agentName,
            title: this.entry.title.length > 0 ? this.entry.title : requestStrings(this.lang).kindDecision,
            badgeText: requestStrings(this.lang).decisionOptionsCount.replace('{n}', String(this.entry.options.length)),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.contextText().length > 0) {
            Text(this.contextText())
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .lineHeight(scaledFont(19, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          }

          // Horizontal preview thumbnail strip
          if (this.ordered().length > 0) {
            Scroll() {
              Row({ space: 10 }) {
                ForEach(this.ordered(), (opt: DecisionOption, idx: number) => {
                  Column({ space: 6 }) {
                    Stack({ alignContent: Alignment.TopStart }) {
                      DecisionPreviewView({
                        store: this.store,
                        fullSessionId: this.fullSessionId,
                        preview: opt.preview,
                        fallbackBlobId: this.fallbackBlobForOption(opt, idx),
                        label: opt.label,
                        summary: opt.summary,
                        compact: true,
                        palette: this.palette,
                        lang: this.lang,
                        textSizeIndex: this.textSizeIndex,
                      });

                      // Option letter / Current badge pill
                      Text(decisionShortLabel(opt, this.ordered(), this.lang === 'zh-CN'))
                        .fontSize(scaledFont(10.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.selectedOptionId === opt.id ? this.palette.onFill : this.palette.ink)
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .borderRadius(999)
                        .backgroundColor(this.selectedOptionId === opt.id ? this.palette.control : this.palette.card)
                        .border({ width: 0.5, color: this.palette.line })
                        .margin({ left: 7, top: 7 });
                    }
                    .width(148)
                    .height(104)
                    .borderRadius(11)
                    .clip(true)
                    .border({
                      width: this.selectedOptionId === opt.id ? 1.5 : 0.5,
                      color: this.selectedOptionId === opt.id ? this.palette.control : this.palette.line,
                    });

                    Column({ space: 2 }) {
                      Row({ space: 4 }) {
                        Text(opt.label)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .layoutWeight(1);
                        if (opt.recommended === true) {
                          Text(requestStrings(this.lang).recommended)
                            .fontSize(scaledFont(10, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.control)
                            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                            .borderRadius(999)
                            .backgroundColor(this.palette.controlTint);
                        }
                      }
                      .width(148);

                      if (opt.summary.length > 0) {
                        Text(opt.summary)
                          .fontSize(scaledFont(11.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .maxLines(2)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .width(148);
                      }
                    }
                    .alignItems(HorizontalAlign.Start);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .onClick((): void => {
                    this.selectedOptionId = opt.id;
                    if (decisionHasVisualPreviews(this.entry)) {
                      this.onOpenCompare(this.entry, opt.id);
                    }
                  });
                }, (opt: DecisionOption): string => `${this.entry.id}:${opt.id}`);
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }

          if (decisionHasVisualPreviews(this.entry)) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'fit', iconSize: 13, tint: this.palette.control });
              Text(requestStrings(this.lang).decisionEnlargeCompare)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
            .padding({ left: 10, right: 12, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              this.onOpenCompare(this.entry, this.selectedOptionId);
            });
          }

          if (this.actionError.length > 0) {
            Text(this.actionError)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .width('100%');
          }

          // Inline fallback controls when rendered outside RequestDock (e.g., standalone card)
          if (!this.answersInDock && this.selectedOption() !== undefined) {
            Column({ space: 7 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.isSpinning('pick')) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.primaryInk,
                      dotGridSize: 13,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(requestStrings(this.lang).decisionPickAndGo.replace(
                    '{label}',
                    decisionShortLabel(this.selectedOption()!, this.ordered(), this.lang === 'zh-CN'),
                  ))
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
                .onClick((): void => { void this.submitInline('pick', this.selectedOption()!.id); });

              Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center,
                space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning('none')) {
                      TurnDots({
                        phase: 'chase',
                        color: this.palette.ink,
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    Text(requestStrings(this.lang).decisionNoneOfThese)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .textAlign(TextAlign.Center).flexShrink(1)
                      .fontColor(this.palette.ink);
                  }
                }
                  .width(scaledFont(80, this.textSizeIndex) + 'fp').flexGrow(1)
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(10)
                  .enabled(this.online && !this.isBusy())
                  .onClick((): void => { void this.submitInline('none'); });

                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning('revise')) {
                      TurnDots({
                        phase: 'chase',
                        color: this.palette.ink,
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    Text(requestStrings(this.lang).decisionAskAnother)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .textAlign(TextAlign.Center).flexShrink(1)
                      .fontColor(this.palette.ink);
                  }
                }
                  .width(scaledFont(88, this.textSizeIndex) + 'fp').flexGrow(1.1)
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(10)
                  .enabled(this.online && !this.isBusy())
                  .onClick((): void => { void this.submitInline('revise'); });
              }
              .width('100%');
            }
            .width('100%');
          }
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: this.answersInDock ? 4 : 12 })
        .alignItems(HorizontalAlign.Start);

        if (this.answersInDock) {
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.store.onPhoneClock(this.hostId, 0),
            closes: true,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}

// ============================================================================
// 4. DecisionDock: interactive option picker mounted inside RequestDock
// ============================================================================

@Component
export struct DecisionDock {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop @Watch('onEntryChanged') entry: DecisionEntry;
  @Prop online: boolean = true;
  @Prop busy: boolean = false;
  @Prop spinnerAction: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenCompare: (entry: DecisionEntry, selectedOptionId: string) => void = () => {};
  onSubmitDecision: (kind: DecisionAnswerKind, optionId?: string, note?: string) => void = () => {};

  @State private selectedId: string = '';
  @State private noteText: string = '';
  private lastEntryId: string = '';

  aboutToAppear(): void {
    this.syncSelection();
  }

  onEntryChanged(): void {
    this.syncSelection();
  }

  private syncSelection(): void {
    if (this.entry.id !== this.lastEntryId) {
      this.lastEntryId = this.entry.id;
      this.selectedId = defaultDecisionOptionId(this.entry.options);
      this.noteText = '';
    }
  }

  private ordered(): DecisionOption[] {
    return orderedDecisionOptions(this.entry.options);
  }

  private activeOption(): DecisionOption | undefined {
    const list = this.ordered();
    return decisionOptionById(list, this.selectedId) ?? list[0];
  }

  private primaryLabel(): string {
    const opt = this.activeOption();
    const s = requestStrings(this.lang);
    if (opt === undefined) return s.submit;
    const short = decisionShortLabel(opt, this.ordered(), this.lang === 'zh-CN');
    return s.decisionPickAndGo.replace('{label}', short);
  }

  build() {
    Column({ space: 8 }) {
      if ((this.entry.context ?? this.entry.prompt ?? '').length > 0) {
        Text(this.entry.context ?? this.entry.prompt ?? '')
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }

      // Scrollable radio option rows
      Scroll() {
        Column({ space: 6 }) {
          ForEach(this.ordered(), (opt: DecisionOption) => {
            Row({ space: 9 }) {
              RequestChoiceMark({
                multi: false,
                checked: this.selectedId === opt.id,
                palette: this.palette,
              });

              Column({ space: 2 }) {
                Row({ space: 6 }) {
                  Text(decisionShortLabel(opt, this.ordered(), this.lang === 'zh-CN'))
                    .fontSize(scaledFont(11, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.selectedId === opt.id ? this.palette.onFill : this.palette.ink2)
                    .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                    .borderRadius(6)
                    .backgroundColor(this.selectedId === opt.id ? this.palette.control : this.palette.subtle);

                  Text(opt.label)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);

                  if (opt.recommended === true) {
                    Text(requestStrings(this.lang).recommended)
                      .fontSize(scaledFont(10.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                      .borderRadius(999)
                      .backgroundColor(this.palette.controlTint);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (opt.summary.length > 0) {
                  Text(opt.summary)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%');
                }

                if (this.selectedId === opt.id && opt.then !== undefined && opt.then.length > 0) {
                  Text(opt.then)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.control)
                    .width('100%')
                    .margin({ top: 2 });
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(11)
            .backgroundColor(this.selectedId === opt.id ? this.palette.controlTint : this.palette.subtle)
            .border({
              width: this.selectedId === opt.id ? 1 : 0.5,
              color: this.selectedId === opt.id ? this.palette.control : this.palette.lineSubtle,
            })
            .onClick((): void => {
              this.selectedId = opt.id;
            });
          }, (opt: DecisionOption): string => `${this.entry.id}:${opt.id}`);
        }
        .width('100%');
      }
      .scrollable(ScrollDirection.Vertical)
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: 204 })
      .width('100%');

      TextInput({
        text: this.noteText,
        placeholder: requestStrings(this.lang).decisionNotePlaceholder,
      })
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .enabled(this.online && !this.busy)
        .onChange((val: string): void => { this.noteText = val; });

      // Primary pick button
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.spinnerAction === 'decision:pick') {
            TurnDots({
              phase: 'chase',
              color: this.palette.primaryInk,
              dotGridSize: 13,
              reduceMotion: this.store.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.primaryInk });
          }
          Text(this.primaryLabel())
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk);
        }
      }
      .width('100%')
      .height(44)
      .backgroundColor(this.palette.primaryBg)
      .borderRadius(13)
      .enabled(this.online && !this.busy && this.activeOption() !== undefined)
      .onClick((): void => {
        const opt = this.activeOption();
        if (opt !== undefined) {
          this.onSubmitDecision('pick', opt.id, this.noteText.trim().length > 0 ? this.noteText.trim() : undefined);
        }
      });

      // Scale the two starting widths with the labels. Keep the 1:1.1 split on each line that fits.
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center,
        space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
        if (decisionHasVisualPreviews(this.entry)) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'fit', iconSize: 13, tint: this.palette.control });
              Text(requestStrings(this.lang).decisionCompare)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .textAlign(TextAlign.Center).flexShrink(1)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
          }
          .constraintSize({ minHeight: 36 })
          .padding({ left: 10, right: 10 })
          .borderRadius(11)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => {
            this.onOpenCompare(this.entry, this.selectedId);
          });
        }

        Button({ type: ButtonType.Normal }) {
          Row({ space: 5 }) {
            if (this.spinnerAction === 'decision:none') {
              TurnDots({
                phase: 'chase',
                color: this.palette.ink,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(requestStrings(this.lang).decisionNoneOfThese)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .textAlign(TextAlign.Center).flexShrink(1)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
        }
          .width(scaledFont(80, this.textSizeIndex) + 'fp').flexGrow(1)
          .constraintSize({ minHeight: 36 })
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .borderRadius(11)
          .enabled(this.online && !this.busy)
          .onClick((): void => {
            this.onSubmitDecision('none', undefined, this.noteText.trim().length > 0 ? this.noteText.trim() : undefined);
          });

        Button({ type: ButtonType.Normal }) {
          Row({ space: 5 }) {
            if (this.spinnerAction === 'decision:revise') {
              TurnDots({
                phase: 'chase',
                color: this.palette.ink,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(requestStrings(this.lang).decisionAskAnother)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .textAlign(TextAlign.Center).flexShrink(1)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
        }
          .width(scaledFont(88, this.textSizeIndex) + 'fp').flexGrow(1.1)
          .constraintSize({ minHeight: 36 })
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .borderRadius(11)
          .enabled(this.online && !this.busy)
          .onClick((): void => {
            this.onSubmitDecision('revise', undefined, this.noteText.trim().length > 0 ? this.noteText.trim() : undefined);
          });
      }
      .width('100%');
    }
    .width('100%');
  }
}

// ============================================================================
// 5. DecisionCompareSheet: Fullscreen visual compare modal (Swipe / Side / Flip)
// ============================================================================

@Component
export struct DecisionCompareSheet {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop entry: DecisionEntry;
  @Prop initialOptionId: string = '';
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  /** Asked right before an answer is sent; throws to stop it. */
  check: AnswerCheck | undefined = undefined;
  pendingRead?: () => Promise<boolean> | undefined;
  onDismiss: () => void = () => {};
  onOpenArtifact?: (artifactId: string, version?: number) => void;
  onAnswered?: () => void;

  @State private mode: DecisionCompareMode = 'swipe';
  @State private leftId: string = '';
  @State private rightId: string = '';
  @State private selectedId: string = '';
  @State private swipeRatio: number = 0.5;
  @State private flipShowingRight: boolean = true;
  @State private stageWidth: number = 320;
  @State private dragStartRatio: number = 0.5;
  @State private pendingTick: number = 0;
  @State private errorText: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State private answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.pause.show({ key: `${this.fullSessionId}\n${this.entry.id}`, answers: [] });
    this.mode = this.entry.compare;
    const list = this.ordered();
    const initial = this.initialOptionId.length > 0
      ? this.initialOptionId
      : defaultDecisionOptionId(this.entry.options);
    this.selectedId = initial;
    if (list.length >= 2) {
      this.leftId = list[0].id;
      this.rightId = initial !== list[0].id ? initial : list[1].id;
    } else if (list.length === 1) {
      this.leftId = list[0].id;
      this.rightId = list[0].id;
    }
  }

  aboutToDisappear(): void {
    this.pause.dispose();
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('compare');
  }

  private isSpinning(kind: DecisionAnswerKind): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`compare:${kind}`);
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  private ordered(): DecisionOption[] {
    return orderedDecisionOptions(this.entry.options);
  }

  private leftOption(): DecisionOption | undefined {
    const list = this.ordered();
    return decisionOptionById(list, this.leftId) ?? list[0];
  }

  private rightOption(): DecisionOption | undefined {
    const list = this.ordered();
    return decisionOptionById(list, this.rightId) ?? (list.length > 1 ? list[1] : list[0]);
  }

  private selectedOption(): DecisionOption | undefined {
    const list = this.ordered();
    return decisionOptionById(list, this.selectedId) ?? this.rightOption() ?? list[0];
  }

  private fallbackBlobForOption(opt: DecisionOption | undefined): string {
    if (opt === undefined || this.entry.fallbackImages === undefined) return '';
    for (let i = 0; i < this.entry.fallbackImages.length; i++) {
      const img = this.entry.fallbackImages[i];
      if (img.optionId !== undefined && img.optionId === opt.id) return img.blobId;
    }
    const idx = this.ordered().findIndex((o: DecisionOption): boolean => o.id === opt.id);
    if (idx < 0 || idx >= this.entry.fallbackImages.length) return '';
    return this.entry.fallbackImages[idx].blobId;
  }

  private optionChipText(opt: DecisionOption | undefined): string {
    if (opt === undefined) return '';
    const zh = this.lang === 'zh-CN';
    const short = decisionShortLabel(opt, this.ordered(), zh);
    if (isCurrentDecisionOption(opt)) return short;
    return `${short} · ${opt.label}`;
  }

  private async pickSelected(kind: DecisionAnswerKind): Promise<void> {
    if (this.isBusy() || this.answersWait || !this.online) return;
    this.errorText = '';
    await this.pendingActions.run(
      `compare:${kind}`,
      async (): Promise<void> => {
        const optId = kind === 'pick' ? this.selectedOption()?.id : undefined;
        const reading = this.pendingRead?.();
        if (reading && !await reading) return;
        await sendAnswer(this.entry.id, this.check, (): Promise<void> =>
          submitDecisionAnswer(this.store, this.hostId, this.fullSessionId, this.entry.id, kind, optId));
        if (this.onAnswered !== undefined) this.onAnswered();
        this.onDismiss();
      },
      {
        groupKey: 'compare',
        onError: (err: Error, timedOut: boolean): void => {
          if (err instanceof AnswerNotShown) return;
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.errorText = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private ModePill(target: DecisionCompareMode, label: string) {
    Text(label)
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontWeight(this.mode === target ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.mode === target ? this.palette.ink : this.palette.ink3)
      .padding({ left: 12, right: 12, top: 6, bottom: 6 })
      .borderRadius(12)
      .backgroundColor(this.mode === target ? this.palette.card : Color.Transparent)
      .onClick((): void => { this.mode = target; });
  }

  @Builder
  private CompareStage() {
    if (this.mode === 'swipe' && this.leftOption() !== undefined && this.rightOption() !== undefined) {
      Stack({ alignContent: Alignment.TopStart }) {
        // Right option full background
        DecisionPreviewView({
          store: this.store,
          fullSessionId: this.fullSessionId,
          preview: this.rightOption()!.preview,
          fallbackBlobId: this.fallbackBlobForOption(this.rightOption()),
          label: this.rightOption()!.label,
          summary: this.rightOption()!.summary,
          compact: false,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
        });

        // Left option clipped horizontally at swipeRatio
        Row() {
          Column() {
            DecisionPreviewView({
              store: this.store,
              fullSessionId: this.fullSessionId,
              preview: this.leftOption()!.preview,
              fallbackBlobId: this.fallbackBlobForOption(this.leftOption()),
              label: this.leftOption()!.label,
              summary: this.leftOption()!.summary,
              compact: false,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
          }
          .width(this.stageWidth)
          .height('100%');
        }
        .width(Math.max(16, Math.round(this.stageWidth * this.swipeRatio)))
        .height('100%')
        .clip(true);

        // Divider line + drag handle
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(2)
            .height('100%')
            .backgroundColor('#FFFFFF')
            .shadow({ radius: 4, color: '#66000000' });

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'swap', iconSize: 15, tint: '#111111' });
          }
          .width(34)
          .height(34)
          .borderRadius(17)
          .backgroundColor('#FFFFFF')
          .shadow({ radius: 8, color: '#44000000', offsetY: 2 });
        }
        .width(34)
        .height('100%')
        .position({ x: Math.max(0, Math.round(this.stageWidth * this.swipeRatio) - 17), y: 0 });

        // Top corner badges
        Row() {
          Text(decisionShortLabel(this.leftOption()!, this.ordered(), this.lang === 'zh-CN'))
            .fontSize(11.5)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(999)
            .backgroundColor('#99000000');
          Blank();
          Text(decisionShortLabel(this.rightOption()!, this.ordered(), this.lang === 'zh-CN'))
            .fontSize(11.5)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(999)
            .backgroundColor('#99000000');
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 10 })
        .hitTestBehavior(HitTestMode.None);
      }
      .width('100%')
      .height(300)
      .borderRadius(16)
      .border({ width: 0.75, color: this.palette.line })
      .clip(true)
      .onAreaChange((_old: Area, next: Area): void => {
        const w = Number(next.width);
        if (w > 0) this.stageWidth = w;
      })
      .gesture(
        PanGesture({ direction: PanDirection.Horizontal, distance: 1 })
          .onActionStart((): void => {
            this.dragStartRatio = this.swipeRatio;
          })
          .onActionUpdate((ev: GestureEvent): void => {
            if (this.stageWidth <= 0) return;
            const next = this.dragStartRatio + ev.offsetX / this.stageWidth;
            this.swipeRatio = Math.max(0.05, Math.min(0.95, next));
          }),
      );
    } else if (this.mode === 'side' && this.leftOption() !== undefined && this.rightOption() !== undefined) {
      Row({ space: 8 }) {
        Column({ space: 6 }) {
          Stack({ alignContent: Alignment.TopStart }) {
            DecisionPreviewView({
              store: this.store,
              fullSessionId: this.fullSessionId,
              preview: this.leftOption()!.preview,
              fallbackBlobId: this.fallbackBlobForOption(this.leftOption()),
              label: this.leftOption()!.label,
              summary: this.leftOption()!.summary,
              compact: false,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
            Text(decisionShortLabel(this.leftOption()!, this.ordered(), this.lang === 'zh-CN'))
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor('#99000000')
              .margin({ left: 7, top: 7 });
          }
          .width('100%')
          .height(260)
          .borderRadius(14)
          .border({
            width: this.selectedId === this.leftOption()!.id ? 1.5 : 0.75,
            color: this.selectedId === this.leftOption()!.id ? this.palette.control : this.palette.line,
          })
          .clip(true)
          .onClick((): void => { this.selectedId = this.leftOption()!.id; });

          Text(this.leftOption()!.label)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Center);

        Column({ space: 6 }) {
          Stack({ alignContent: Alignment.TopStart }) {
            DecisionPreviewView({
              store: this.store,
              fullSessionId: this.fullSessionId,
              preview: this.rightOption()!.preview,
              fallbackBlobId: this.fallbackBlobForOption(this.rightOption()),
              label: this.rightOption()!.label,
              summary: this.rightOption()!.summary,
              compact: false,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.textSizeIndex,
            });
            Text(decisionShortLabel(this.rightOption()!, this.ordered(), this.lang === 'zh-CN'))
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(999)
              .backgroundColor('#99000000')
              .margin({ left: 7, top: 7 });
          }
          .width('100%')
          .height(260)
          .borderRadius(14)
          .border({
            width: this.selectedId === this.rightOption()!.id ? 1.5 : 0.75,
            color: this.selectedId === this.rightOption()!.id ? this.palette.control : this.palette.line,
          })
          .clip(true)
          .onClick((): void => { this.selectedId = this.rightOption()!.id; });

          Text(this.rightOption()!.label)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Center);
      }
      .width('100%');
    } else if (this.leftOption() !== undefined && this.rightOption() !== undefined) {
      // Flip mode: tap preview to alternate between Left and Right
      Stack({ alignContent: Alignment.Bottom }) {
        DecisionPreviewView({
          store: this.store,
          fullSessionId: this.fullSessionId,
          preview: (this.flipShowingRight ? this.rightOption()! : this.leftOption()!).preview,
          fallbackBlobId: this.fallbackBlobForOption(this.flipShowingRight ? this.rightOption() : this.leftOption()),
          label: (this.flipShowingRight ? this.rightOption()! : this.leftOption()!).label,
          summary: (this.flipShowingRight ? this.rightOption()! : this.leftOption()!).summary,
          compact: false,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
        });

        Row({ space: 6 }) {
          YuyuIcon({ icon: 'swap', iconSize: 13, tint: '#FFFFFF' });
          Text(`${decisionShortLabel(
            this.flipShowingRight ? this.rightOption()! : this.leftOption()!,
            this.ordered(),
            this.lang === 'zh-CN',
          )} · ${requestStrings(this.lang).decisionTapToFlip}`)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF');
        }
        .padding({ left: 11, right: 11, top: 5, bottom: 5 })
        .borderRadius(999)
        .backgroundColor('#B3000000')
        .margin({ bottom: 12 });
      }
      .width('100%')
      .height(300)
      .borderRadius(16)
      .border({ width: 0.75, color: this.palette.line })
      .clip(true)
      .onClick((): void => {
        this.flipShowingRight = !this.flipShowingRight;
      });
    }
  }

  build() {
    Column({ space: 0 }) {
      // Top bar
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink });
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onDismiss());

        Text(this.entry.title.length > 0 ? this.entry.title : requestStrings(this.lang).kindDecision)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (decisionArtifactPreview(this.entry, this.selectedId) !== undefined && this.onOpenArtifact !== undefined) {
          Text(requestStrings(this.lang).decisionOpenInArtifact)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(12)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              const target = decisionArtifactPreview(this.entry, this.selectedId);
              if (target !== undefined && this.onOpenArtifact !== undefined) {
                this.onDismiss();
                this.onOpenArtifact(target.artifactId, target.version);
              }
            });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center);

      // Mode segmented bar
      Row() {
        Row({ space: 3 }) {
          this.ModePill('swipe', requestStrings(this.lang).decisionModeSwipe);
          this.ModePill('side', requestStrings(this.lang).decisionModeSide);
          this.ModePill('flip', requestStrings(this.lang).decisionModeFlip);
        }
        .padding(3)
        .borderRadius(15)
        .backgroundColor(this.palette.subtle);
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .padding({ bottom: 10 });

      Scroll() {
        Column({ space: 12 }) {
          this.CompareStage();

          if (this.mode === 'swipe') {
            Text(requestStrings(this.lang).decisionDragToCompare)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .textAlign(TextAlign.Center);
          }

          // Option selector strip to pick active right-side comparison & choice
          if (this.ordered().length > 0) {
            Column({ space: 6 }) {
              ForEach(this.ordered(), (opt: DecisionOption) => {
                Row({ space: 9 }) {
                  RequestChoiceMark({
                    multi: false,
                    checked: this.selectedId === opt.id,
                    palette: this.palette,
                  });
                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(this.optionChipText(opt))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .layoutWeight(1);
                      if (opt.recommended === true) {
                        Text(requestStrings(this.lang).recommended)
                          .fontSize(scaledFont(10.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control)
                          .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.controlTint);
                      }
                    }
                    .width('100%');
                    if (opt.summary.length > 0) {
                      Text(opt.summary)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .width('100%');
                    }
                    if (this.selectedId === opt.id && opt.then !== undefined && opt.then.length > 0) {
                      Text(opt.then)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.control)
                        .width('100%');
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top)
                .padding({ left: 11, right: 11, top: 9, bottom: 9 })
                .borderRadius(12)
                .backgroundColor(this.selectedId === opt.id ? this.palette.controlTint : this.palette.card)
                .border({
                  width: this.selectedId === opt.id ? 1 : 0.5,
                  color: this.selectedId === opt.id ? this.palette.control : this.palette.line,
                })
                .onClick((): void => {
                  this.selectedId = opt.id;
                  if (opt.id !== this.leftId) {
                    this.rightId = opt.id;
                  } else if (this.ordered().length > 1) {
                    const other = this.ordered().find((o: DecisionOption): boolean => o.id !== opt.id);
                    if (other !== undefined) {
                      this.leftId = opt.id;
                      this.rightId = other.id;
                    }
                  }
                });
              }, (opt: DecisionOption): string => `cmp:${opt.id}`);
            }
            .width('100%');
          }

          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .width('100%');
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 16 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      // Footer CTA when decision is still waiting
      if (this.entry.status === 'waiting' && this.selectedOption() !== undefined) {
        Column({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.isSpinning('pick')) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.primaryInk,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.primaryInk });
              }
              Text(requestStrings(this.lang).decisionPickAndGo.replace(
                '{label}',
                decisionShortLabel(this.selectedOption()!, this.ordered(), this.lang === 'zh-CN'),
              ))
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk);
            }
          }
          .width('100%')
          .height(44)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(13)
          .enabled(this.online && !this.isBusy() && !this.answersWait)
          .onClick((): void => { void this.pickSelected('pick'); });

          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center,
            space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('none')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.ink,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).decisionNoneOfThese)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .textAlign(TextAlign.Center).flexShrink(1)
                  .fontColor(this.palette.ink);
              }
            }
              .width(scaledFont(80, this.textSizeIndex) + 'fp').flexGrow(1)
              .constraintSize({ minHeight: 36 })
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .enabled(this.online && !this.isBusy() && !this.answersWait)
              .onClick((): void => { void this.pickSelected('none'); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('revise')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.ink,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(requestStrings(this.lang).decisionAskAnother)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .textAlign(TextAlign.Center).flexShrink(1)
                  .fontColor(this.palette.ink);
              }
            }
              .width(scaledFont(88, this.textSizeIndex) + 'fp').flexGrow(1.1)
              .constraintSize({ minHeight: 36 })
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .enabled(this.online && !this.isBusy() && !this.answersWait)
              .onClick((): void => { void this.pickSelected('revise'); });
          }
          .width('100%');
        }
        .width('100%')
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
        .padding({ left: 16, right: 16, top: 10, bottom: 16 + this.bottomInset })
        .backgroundColor(this.palette.card)
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
