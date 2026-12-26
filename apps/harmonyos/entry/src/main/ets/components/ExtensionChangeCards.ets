// Inline thread card and RequestDock view for Marketplace `extension_change` approvals
// (install and switch), mirroring iOS ExtensionChangeCard.swift and Android ExtensionPreview.kt.

import {
  applyExtensionChangeRpcOutcome,
  beginExtensionChangeAnswer,
  canSubmitExtensionChangeAnswer,
  classifyExtensionChangeError,
  createExtensionChangeAnswerState,
  previewText,
  resolveExtensionChangeCardState,
  visibleText,
} from '@yuyu/kit';
import type {
  ExtensionChangeAnswerState,
  ExtensionChangeCardState,
  ExtensionChangeDecision,
  ExtensionChangeEntry,
  ExtensionChangeRpcOutcome,
  ExtensionUndoState,
} from '@yuyu/kit';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { scaledFont } from '../theme/Typography';
import {
  extensionChangeAlreadyAnsweredText,
  extensionUndoError,
  extensionUndoCheckLabel,
  EXTENSION_DOCK_PREVIEW_LIMIT,
  extensionChangeConfirmLabel,
  extensionChangeDeclineLabel,
  extensionChangeDockPreviewRows,
  extensionChangeErrorText,
  extensionChangeHeading,
  extensionChangeInFlightLabel,
  extensionChangePreviewRows,
  extensionDockHasHidden,
  extensionChangeRetryLabel,
  extensionChangeSettledLineText,
  extensionChangeStatusLabel,
  extensionPreviewRowKey,
} from '../yuyu/YuyuExtensionChangeText';
import type { ExtensionPreviewRow } from '../yuyu/YuyuExtensionChangeText';
import { RequestAgentHeading, RequestCountdown, RequestDoneLine, RequestWaitingFooter } from './RequestCardParts';
import type { DoneLineTone } from './RequestCardParts';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
struct ExtensionChangePreviewBody {
  @Prop entry: ExtensionChangeEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop compact: boolean = false;
  @Prop expanded: boolean = true;
  onExpand: () => void = () => {};

  private rows(): ExtensionPreviewRow[] {
    return this.compact
      ? extensionChangeDockPreviewRows(this.entry, this.lang)
      : extensionChangePreviewRows(this.entry, this.lang);
  }

  private visibleRows(): ExtensionPreviewRow[] {
    const all = this.rows();
    if (!this.compact || this.expanded) return all;
    return all.slice(0, EXTENSION_DOCK_PREVIEW_LIMIT);
  }

  private rowValueText(value: string): string {
    if (this.compact && !this.expanded) return previewText(value).text;
    return visibleText(value);
  }

  build() {
    Column({ space: 6 }) {
      ForEach(this.visibleRows(), (row: ExtensionPreviewRow, idx: number) => {
        Row({ space: 8 }) {
          Text(visibleText(row.label))
            .fontSize(scaledFont(this.compact ? 11.5 : 12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width(84)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.rowValueText(row.value))
            .fontSize(scaledFont(this.compact ? 12 : 12.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .wordBreak(WordBreak.BREAK_ALL)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);
      }, (row: ExtensionPreviewRow, idx: number): string => extensionPreviewRowKey(this.entry.id, this.lang, idx, row));
      if (this.compact && extensionDockHasHidden(this.rows(), this.expanded)) {
        Text(requestStrings(this.lang).targetOpen)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ top: 2, bottom: 2 })
          .onClick((): void => this.onExpand());
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.compact ? this.palette.card : this.palette.subtle)
    .borderRadius(11)
    .border({
      width: this.compact ? 0.5 : 0,
      color: this.compact ? this.palette.lineSubtle : Color.Transparent,
    })
    .alignItems(HorizontalAlign.Start);
  }
}

/** Inline thread card for `extension_change` entries (waiting approval or settled receipt). */
@Component
export struct ExtensionChangeCard {
  @Prop @Watch('onEntryChanged') entry: ExtensionChangeEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop dismissed: boolean = false;
  @Prop undoState: ExtensionUndoState = 'idle';
  onUndo?: (entryId: string) => Promise<void>;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State answerState: ExtensionChangeAnswerState = createExtensionChangeAnswerState();
  private lastEntryId: string = '';
  onAnswer: (entryId: string, decision: ExtensionChangeDecision) => Promise<ExtensionChangeRpcOutcome> =
    async (): Promise<ExtensionChangeRpcOutcome> => {
      const ok: ExtensionChangeRpcOutcome = { kind: 'ok' };
      return ok;
    };

  aboutToAppear(): void {
    this.lastEntryId = this.entry.id;
  }

  onEntryChanged(): void {
    if (this.entry.id !== this.lastEntryId) {
      this.lastEntryId = this.entry.id;
      this.answerState = createExtensionChangeAnswerState();
    }
  }

  private effectiveAnswerState(): ExtensionChangeAnswerState {
    if (this.dismissed && this.answerState.phase === 'idle') {
      const answered: ExtensionChangeAnswerState = { phase: 'already_answered' };
      return answered;
    }
    return this.answerState;
  }

  private cardState(): ExtensionChangeCardState {
    return resolveExtensionChangeCardState(this.entry, this.effectiveAnswerState());
  }

  private undoLabel(): string {
    if (!this.entry.canUndo || !this.onUndo || this.undoState === 'conflict' || this.undoState === 'unsupported') return '';
    return this.undoState === 'uncertain' ? extensionUndoCheckLabel(this.lang) : requestStrings(this.lang).undo;
  }

  private settledIcon(state: ExtensionChangeCardState): string {
    if (state.kind === 'installed' || state.kind === 'applied' || state.kind === 'needs_setup') {
      return 'check-circle';
    }
    if (state.kind === 'declined' || state.kind === 'failed_outcome') {
      return 'x-circle';
    }
    return 'marketplace';
  }

  private settledTone(state: ExtensionChangeCardState): DoneLineTone {
    if (state.tone === 'ok') return 'ok';
    if (state.tone === 'danger') return 'danger';
    return 'muted';
  }

  private errorMessageText(): string {
    const st = this.cardState();
    return extensionChangeErrorText(st.offline, st.errorMessage, this.lang, st.errorCode, st.errorReason);
  }

  private retryDecision(): ExtensionChangeDecision | undefined {
    return this.cardState().decision;
  }

  private confirmButtonText(): string {
    const st = this.cardState();
    if (st.busy && st.decision === 'confirm') {
      return extensionChangeInFlightLabel(this.entry, 'confirm', this.lang);
    }
    return extensionChangeConfirmLabel(this.entry, this.lang);
  }

  private declineButtonText(): string {
    const st = this.cardState();
    if (st.busy && st.decision === 'decline') {
      return extensionChangeInFlightLabel(this.entry, 'decline', this.lang);
    }
    return extensionChangeDeclineLabel(this.lang);
  }

  private async submit(decision: ExtensionChangeDecision): Promise<void> {
    if (!this.online || !canSubmitExtensionChangeAnswer(this.entry, this.effectiveAnswerState())) return;
    const entryId = this.entry.id;
    this.answerState = beginExtensionChangeAnswer(this.entry, this.answerState, decision);
    try {
      const outcome = await this.onAnswer(entryId, decision);
      if (this.entry.id === entryId) {
        this.answerState = applyExtensionChangeRpcOutcome(this.answerState, outcome);
      }
    } catch (err) {
      const hostErr = err instanceof HostCallError ? err : undefined;
      const msg = err instanceof Error ? err.message : '';
      if (this.entry.id === entryId) {
        const failed = classifyExtensionChangeError(hostErr?.code, hostErr?.reason, msg);
        this.answerState = applyExtensionChangeRpcOutcome(this.answerState, failed);
      }
    }
  }

  build() {
    if (this.cardState().settled) {
      if (this.cardState().kind === 'approved_pending') {
        Row({ space: 7 }) {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 13 });
          Text(extensionChangeSettledLineText(this.entry, this.cardState(), this.lang))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if ((this.cardState().deviceName ?? '').length > 0) {
            Text(this.cardState().deviceName ?? '')
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.threadFaint)
              .maxLines(1);
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 26 })
        .alignItems(VerticalAlign.Center);
      } else {
        RequestDoneLine({
          trailingLabel: this.undoLabel(),
          trailingDisabled: !this.online,
          trailingBusy: this.undoState === 'busy',
          onTrailingClick: (): void => {
            if (this.online && this.undoState !== 'busy' && this.undoLabel()) void this.onUndo?.(this.entry.id);
          },
          icon: this.settledIcon(this.cardState()),
          tone: this.settledTone(this.cardState()),
          text: extensionChangeSettledLineText(this.entry, this.cardState(), this.lang),
          deviceName: this.cardState().deviceName ?? '',
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
        });
        if (this.entry.canUndo && extensionUndoError(this.undoState, this.lang)) {
          Text(extensionUndoError(this.undoState, this.lang))
            .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.danger);
        }
      }
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'marketplace',
            title: extensionChangeHeading(this.entry, this.lang),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          ExtensionChangePreviewBody({
            entry: this.entry,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            compact: false,
          });
        }
        .width('100%')
        .padding(12);

        if (this.cardState().kind === 'approved_pending') {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Row({ space: 7 }) {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 13 });
            Text(extensionChangeStatusLabel(this.cardState(), this.lang))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 8, bottom: 9 })
          .alignItems(VerticalAlign.Center);
        } else if (this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt,
            closes: true,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        } else {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 8 }) {
            if (this.cardState().kind === 'failed_retry') {
              Row({ space: 8 }) {
                Text(this.errorMessageText())
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
                if (this.cardState().canRetry && this.retryDecision() !== undefined) {
                  Text(extensionChangeRetryLabel(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .opacity(this.online ? 1 : 0.45)
                    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                    .borderRadius(8)
                    .backgroundColor(this.palette.controlTint)
                    .onClick((): void => {
                      const decision = this.retryDecision();
                      if (decision !== undefined) {
                        void this.submit(decision);
                      }
                    });
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }

            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.cardState().busy && this.cardState().decision === 'decline') {
                    TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                  }
                  Text(this.declineButtonText())
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.danger)
                    .maxLines(1);
                }
              }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(10)
              .enabled(this.online && this.cardState().interactive)
              .onClick((): void => { void this.submit('decline'); });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.cardState().busy && this.cardState().decision === 'confirm') {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                  }
                  Text(this.confirmButtonText())
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .maxLines(1);
                }
              }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && this.cardState().interactive)
              .onClick((): void => { void this.submit('confirm'); });
            }
            .width('100%');

            if (this.entry.expiresAt > 0) {
              Row() {
                Blank();
                RequestCountdown({
                  expiresAt: this.entry.expiresAt,
                  closes: true,
                  palette: this.palette,
                  lang: this.lang,
                  textSizeIndex: this.textSizeIndex,
                });
              }
              .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 8, bottom: 10 });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(14)
      .border({ width: 1, color: this.palette.attRing })
      .alignItems(HorizontalAlign.Start);
    }
  }
}

/** Docked variant rendered inside RequestDock when an `extension_change` waits for answer. */
@Component
export struct ExtensionChangeDock {
  @Prop entry: ExtensionChangeEntry;
  @Prop answerState: ExtensionChangeAnswerState;
  @Prop online: boolean = true;
  @Prop dockBusy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State expandedKey: string = '';
  onSubmit: (decision: ExtensionChangeDecision) => void = () => {};

  private expandKey(): string {
    return `${this.entry.id}\n${this.entry.action}\n${this.entry.install?.title ?? ''}\n${this.entry.items.length}`;
  }

  private isExpanded(): boolean {
    return this.expandedKey === this.expandKey();
  }

  private hasHiddenPreview(): boolean {
    return extensionDockHasHidden(extensionChangeDockPreviewRows(this.entry, this.lang), this.isExpanded());
  }

  private cardState(): ExtensionChangeCardState {
    return resolveExtensionChangeCardState(this.entry, this.answerState);
  }

  private errorMessageText(): string {
    const st = this.cardState();
    return extensionChangeErrorText(st.offline, st.errorMessage, this.lang, st.errorCode, st.errorReason);
  }

  private retryDecision(): ExtensionChangeDecision | undefined {
    return this.cardState().decision;
  }

  private confirmButtonText(): string {
    const st = this.cardState();
    if (st.busy && st.decision === 'confirm') {
      return extensionChangeInFlightLabel(this.entry, 'confirm', this.lang);
    }
    return extensionChangeConfirmLabel(this.entry, this.lang);
  }

  private declineButtonText(): string {
    const st = this.cardState();
    if (st.busy && st.decision === 'decline') {
      return extensionChangeInFlightLabel(this.entry, 'decline', this.lang);
    }
    return extensionChangeDeclineLabel(this.lang);
  }

  build() {
    Column({ space: 8 }) {
      Scroll() {
        ExtensionChangePreviewBody({
          entry: this.entry,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          compact: true,
          expanded: this.isExpanded(),
          onExpand: (): void => { this.expandedKey = this.expandKey(); },
        });
      }
      .width('100%')
      .constraintSize({ maxHeight: this.isExpanded() ? 320 : 180 })
      .scrollBar(BarState.On);

      if (this.cardState().kind === 'already_answered') {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'info', iconSize: 13, tint: this.palette.ink3 });
          Text(extensionChangeAlreadyAnsweredText(this.lang))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .alignItems(VerticalAlign.Center);
      } else if (this.cardState().kind === 'approved_pending') {
        Row({ space: 8 }) {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 14 });
          Text(extensionChangeStatusLabel(this.cardState(), this.lang))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ top: 6, bottom: 6 });
      } else {
        if (this.cardState().kind === 'failed_retry') {
          Row({ space: 8 }) {
            Text(this.errorMessageText())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .layoutWeight(1);
            if (this.cardState().canRetry && this.retryDecision() !== undefined) {
              Text(extensionChangeRetryLabel(this.lang))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .opacity(this.online && !this.dockBusy && this.cardState().interactive ? 1 : 0.45)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .borderRadius(8)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => {
                  const decision = this.retryDecision();
                  if (decision !== undefined && this.online && !this.dockBusy && this.cardState().interactive) {
                    this.onSubmit(decision);
                  }
                });
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Column({ space: 7 }) {
          if (this.hasHiddenPreview()) {
            Button(requestStrings(this.lang).targetOpen)
              .width('100%')
              .height(44)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(13)
              .onClick((): void => { this.expandedKey = this.expandKey(); });
          } else {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.cardState().busy && this.cardState().decision === 'confirm') {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
                } else {
                  YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.primaryInk });
                }
                Text(this.confirmButtonText())
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .maxLines(1);
              }
            }
            .width('100%')
            .height(44)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(13)
            .enabled(this.online && !this.dockBusy && this.cardState().interactive)
            .onClick((): void => { this.onSubmit('confirm'); });
          }

          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.cardState().busy && this.cardState().decision === 'decline') {
                TurnDots({ phase: 'chase', color: this.palette.dangerStrong, dotGridSize: 13 });
              } else {
                YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.dangerStrong });
              }
              Text(this.declineButtonText())
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1);
            }
          }
          .width('100%')
          .height(38)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .borderRadius(12)
          .enabled(this.online && !this.dockBusy && this.cardState().interactive)
          .onClick((): void => { this.onSubmit('decline'); });
        }
        .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
