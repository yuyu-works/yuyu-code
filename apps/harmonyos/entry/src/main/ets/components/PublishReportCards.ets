// Problem Report & Marketplace Publish cards and settled lines,
// ported from Kettu for iOS ProblemReportCard.swift & PublishCard.swift.

import { backSteps } from '../state/BackSteps';
import { visibleInlineText, isNewMarketListing, isNewMarketVersion, isValidPublisherHandle } from '@yuyu/kit';
import type {
  MarketPublishAdds,
  MarketPublishChange,
  MarketPublishDecision,
  MarketPublishEntry,
  MarketPublishFile,
  MarketPublishFinding,
  MarketPublishProblem,
  MarketPublishVisibility,
  ProblemReportEntry,
  ProblemReportOutcome,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { formatRequestBytes, requestStrings } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { formatReportSubmitError } from '../yuyu/YuyuReportText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { YuyuIcon } from './YuyuIcon';
import { RequestAgentHeading, RequestDoneLine, RequestWaitingFooter } from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { marketHoldReasonLabel } from '../yuyu/YuyuServerCopy';

// MARK: Problem Report Card

@Component
export struct ProblemReportCard {
  @Prop entry: ProblemReportEntry;
  @Prop hostName: string = '';
  @Prop online: boolean = true;
  @Prop cloudEnabled: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State errorText: string = '';
  @State editOpen: boolean = false;
  @State draftDescription: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onSendReport: (entryId: string, description: string, errorText?: string) => Promise<string> = async () => '';
  onSkipReport: (entryId: string, outcome: ProblemReportOutcome) => Promise<void> = async () => {};

  aboutToAppear(): void {
    this.draftDescription = this.entry.details.length > 0 ? this.entry.details : this.entry.title;
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('report');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`report:${action}`);
  }

  private async sendNow(desc: string): Promise<void> {
    if (!this.online) return;
    this.errorText = '';
    await this.pendingActions.run(
      'report:send',
      async (): Promise<void> => {
        await this.onSendReport(this.entry.id, desc, this.entry.error);
        this.editOpen = false;
      },
      {
        groupKey: 'report',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = timedOut ? pendingErrorMessage(err, true, this.lang)
            : formatReportSubmitError(err, this.lang, yuyuUiCopy(this.lang).reportSendFailed);
          this.errorText = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async skip(): Promise<void> {
    if (!this.online) return;
    this.errorText = '';
    await this.pendingActions.run(
      'report:skip',
      async (): Promise<void> => {
        await this.onSkipReport(this.entry.id, { kind: 'skipped' });
      },
      {
        groupKey: 'report',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.errorText = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const out = this.entry.outcome;
    if (out?.kind === 'sent') return s.reportSentLine.replace('{id}', out.reportId ?? '');
    if (out?.kind === 'saved') return s.reportSavedLine.replace('{host}', this.hostName);
    return s.reportSkippedLine;
  }

  @Builder
  private EditReportSheet() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text(this.entry.title)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button(requestStrings(this.lang).close)
          .height(32)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(16)
          .onClick((): void => { this.editOpen = false; });
      }
      .width('100%');

      Text(requestStrings(this.lang).reportDescriptionLabel)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .width('100%');

      TextArea({ text: this.draftDescription })
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .constraintSize({ minHeight: 140, maxHeight: 280 })
        .onChange((val: string): void => { this.draftDescription = val; });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.isSpinning('send')) {
            TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
          }
          Text(this.isSpinning('send') ? requestStrings(this.lang).sendingReport :
            (this.cloudEnabled ? requestStrings(this.lang).sendToKettu :
              sessionStrings(this.lang).saveLocallyOnly.replace('{host}', this.hostName)))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk);
        }
      }
        .width('100%')
        .height(42)
        .backgroundColor(this.palette.primaryBg)
        .borderRadius(12)
        .enabled(this.online && !this.isBusy() && this.draftDescription.trim().length > 0)
        .onClick((): void => { void this.sendNow(this.draftDescription.trim()); });
    }
    .width('100%')
    .height('100%')
    .padding(16)
    .backgroundColor(this.palette.card);
  }

  build() {
    if (this.entry.outcome !== undefined) {
      RequestDoneLine({
        icon: this.entry.outcome.kind === 'skipped' ? 'x-circle' : 'check-circle',
        tone: this.entry.outcome.kind === 'skipped' ? 'muted' : 'ok',
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'bug',
            title: requestStrings(this.lang).reportTitle.replace('{title}', this.entry.title),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if (this.entry.details.length > 0) {
            Text(this.entry.details)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(6)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
          }
          if (this.entry.error !== undefined && this.entry.error.length > 0) {
            Text(this.entry.error)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.danger)
              .padding(8)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(9)
              .width('100%')
              .maxLines(3);
          }
          Text(this.cloudEnabled
            ? requestStrings(this.lang).reportPrivacyNote.replace('{host}', this.hostName)
            : sessionStrings(this.lang).reportSaveLocalNote.replace('{host}', this.hostName))
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 6 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.isSpinning('send')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
                }
                Text(this.isSpinning('send') ? requestStrings(this.lang).sendingReport :
                  (this.cloudEnabled ? requestStrings(this.lang).sendToKettu :
                    sessionStrings(this.lang).saveLocallyOnly.replace('{host}', this.hostName)))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .width('100%')
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.sendNow(this.draftDescription.trim() || this.entry.title); });
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('skip')) {
                    TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).dontSend)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.skip(); });
              Button(requestStrings(this.lang).editAndSend)
                .layoutWeight(1)
                .height(36)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { this.editOpen = true; });
            }
            .width('100%');
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.palette, lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing })
      .bindSheet($$this.editOpen, this.EditReportSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.MEDIUM,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.card,
      });
    }
  }
}

// MARK: Marketplace Publish Card

@Component
export struct PublishCard {
  @Prop entry: MarketPublishEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State visibilityChoice: MarketPublishVisibility = 'public';
  @State releaseNotes: string = '';
  @State handleInput: string = '';
  @State filesOpen: boolean = false;
  @State problemsOpen: boolean = false;
  @State private pendingTick: number = 0;
  @State errorText: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (
    entryId: string,
    decision: MarketPublishDecision,
    visibility?: MarketPublishVisibility,
    notes?: string,
    handle?: string,
  ) => Promise<void> = async () => {};
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private pubFieldId(name: string): string {
    return this.fieldAnchorPrefix.length > 0 ? `${this.fieldAnchorPrefix}:pub-${name}` : '';
  }

  aboutToAppear(): void {
    this.visibilityChoice = this.entry.visibility;
    this.releaseNotes = this.entry.notes ?? '';
    this.handleInput = this.entry.suggestedPublisher ?? '';
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('publish');
  }

  private isSpinning(decision: MarketPublishDecision): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`pub:${decision}`);
  }

  private needsHandle(): boolean {
    return this.entry.action === 'publish' &&
      this.entry.suggestedPublisher !== undefined && this.entry.suggestedPublisher.length > 0;
  }

  private handleValid(): boolean {
    if (!this.needsHandle()) return true;
    return isValidPublisherHandle(this.handleInput);
  }

  private headingText(): string {
    const s = requestStrings(this.lang);
    if (this.entry.action === 'unlist') return s.unlistTitle.replace('{name}', visibleInlineText(this.entry.item.name));
    if (this.entry.action === 'delete') return s.publishDeleteTitle.replace('{name}', visibleInlineText(this.entry.item.name));
    if (isNewMarketVersion(this.entry) && this.entry.version !== undefined) {
      return s.publishVersionTitle.replace('{name}', visibleInlineText(this.entry.item.name)).replace('{version}', visibleInlineText(this.entry.version));
    }
    return s.publishNewTitle.replace('{name}', visibleInlineText(this.entry.item.name));
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'publishing') return s.publishingNow;
    if (out.kind === 'unlisting') return s.unlistingNow;
    if (out.kind === 'deleting') return s.publishDeletingNow;
    if (out.kind === 'published') {
      return s.publishedLine.replace('{handle}', out.handle ?? '').replace('{version}', out.version ?? '');
    }
    if (out.kind === 'held') {
      const base = s.publishedHeldLine.replace('{handle}', out.handle ?? '').replace('{version}', out.version ?? '');
      return out.holdReason !== undefined && out.holdReason.length > 0
        ? `${base} · ${marketHoldReasonLabel(out.holdReason, this.lang)}`
        : base;
    }
    if (out.kind === 'unlisted') return s.unlistedLine.replace('{name}', visibleInlineText(this.entry.item.name));
    if (out.kind === 'deleted') return s.publishDeletedLine.replace('{name}', visibleInlineText(this.entry.item.name));
    if (out.kind === 'failed') {
      const tmpl = this.entry.action === 'delete' ? s.publishDeleteFailedLine : s.publishFailedLine;
      return tmpl.replace('{message}', out.message ?? s.failed);
    }
    if (out.kind === 'later') {
      return (this.entry.action === 'delete' ? s.publishDeleteLaterLine : s.publishLaterLine)
        .replace('{name}', visibleInlineText(this.entry.item.name));
    }
    return out.rawKind !== undefined && out.rawKind.length > 0 ? `${visibleInlineText(this.entry.item.name)} · ${out.rawKind}` : visibleInlineText(this.entry.item.name);
  }

  private isOutcomeSuccess(): boolean {
    const k = this.entry.outcome?.kind;
    return k === 'published' || k === 'held' || k === 'unlisted' || k === 'deleted';
  }

  private isOutcomeInFlight(): boolean {
    const k = this.entry.outcome?.kind;
    return k === 'publishing' || k === 'unlisting' || k === 'deleting';
  }

  private hasOutcomeDetails(): boolean {
    return (this.entry.outcome?.problems?.length ?? 0) > 0 || (this.entry.outcome?.findings?.length ?? 0) > 0;
  }

  private outcomeTrailingLabel(): string {
    const s = requestStrings(this.lang);
    if ((this.entry.outcome?.problems?.length ?? 0) > 0) {
      return this.problemsOpen ? s.hideProblems : s.showProblems;
    }
    if ((this.entry.outcome?.findings?.length ?? 0) > 0) {
      return this.problemsOpen ? s.hideFindings : s.showFindings;
    }
    return '';
  }

  private async submit(decision: MarketPublishDecision): Promise<void> {
    if (!this.online) return;
    if (decision === 'confirm' && !this.handleValid()) {
      this.errorText = requestStrings(this.lang).publisherHandleInvalid;
      return;
    }
    this.errorText = '';
    await this.pendingActions.run(
      `pub:${decision}`,
      async (): Promise<void> => {
        const vis = isNewMarketListing(this.entry) ? this.visibilityChoice : undefined;
        const notes = isNewMarketVersion(this.entry) ? this.releaseNotes : undefined;
        const handle = this.needsHandle() ? this.handleInput.trim().replace(/^@/, '') : undefined;
        await this.onAnswer(this.entry.id, decision, vis, notes, handle);
      },
      {
        groupKey: 'publish',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.errorText = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.isOutcomeSuccess()
            ? 'check-circle'
            : (this.isOutcomeInFlight() ? 'clock' : 'x-circle'),
          tone: this.isOutcomeSuccess()
            ? 'ok'
            : (this.entry.outcome.kind === 'failed' ? 'danger' : 'muted'),
          text: this.settledText(),
          deviceName: this.entry.device?.name ?? '',
          trailingLabel: this.outcomeTrailingLabel(),
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => { this.problemsOpen = !this.problemsOpen; },
        });

        if (this.problemsOpen && this.hasOutcomeDetails()) {
          Column({ space: 5 }) {
            ForEach(this.entry.outcome.problems ?? [], (p: MarketPublishProblem, idx: number) => {
              Column({ space: 1 }) {
                if (p.path !== undefined && p.path.length > 0) {
                  Text(p.path)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.danger);
                }
                Text(p.message)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (_p: MarketPublishProblem, idx: number): string => `pp-${idx}`);
            ForEach(this.entry.outcome.findings ?? [], (f: MarketPublishFinding, idx: number) => {
              Column({ space: 1 }) {
                if (f.path !== undefined && f.path.length > 0) {
                  Text(f.path)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                Text(`• ${f.message}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .width('100%');
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (_f: MarketPublishFinding, idx: number): string => `pfd-${idx}`);
          }
          .width('100%')
          .padding(10)
          .backgroundColor((this.entry.outcome.problems?.length ?? 0) > 0 ? this.palette.dangerTint : this.palette.subtle)
          .borderRadius(11);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          RequestAgentHeading({
            icon: 'marketplace',
            title: this.headingText(),
            badgeText: this.entry.item.kind,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.entry.item.description.length > 0) {
            Text(this.entry.item.description)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          }

          // Visibility selector for new listings (shown inline only when dock isn't answering)
          if (!this.answersInDock && isNewMarketListing(this.entry)) {
            Column({ space: 5 }) {
              Text(requestStrings(this.lang).visibilityLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Row({ space: 4 }) {
                ForEach(['public', 'unlisted', 'private'] as MarketPublishVisibility[], (vis: MarketPublishVisibility) => {
                  Text(vis === 'public'
                    ? requestStrings(this.lang).visPublic
                    : (vis === 'unlisted' ? requestStrings(this.lang).visUnlisted : requestStrings(this.lang).visPrivate))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(this.visibilityChoice === vis ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.visibilityChoice === vis ? this.palette.ink : this.palette.ink3)
                    .padding({ top: 6, bottom: 6 })
                    .backgroundColor(this.visibilityChoice === vis ? this.palette.card : Color.Transparent)
                    .borderRadius(8)
                    .onClick((): void => { this.visibilityChoice = vis; });
                }, (vis: MarketPublishVisibility): string => vis);
              }
              .width('100%')
              .padding(3)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // First-time publisher handle input
          if (!this.answersInDock && this.needsHandle()) {
            Column({ space: 4 }) {
              Text(requestStrings(this.lang).publisherHandleLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Row({ space: 4 }) {
                Text('@')
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
                TextInput({ text: this.handleInput, placeholder: 'handle' })
                  .id(this.pubFieldId('handle'))
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(Color.Transparent)
                  .layoutWeight(1)
                  .onFocus((): void => {
                    const id = this.pubFieldId('handle');
                    if (id.length > 0) this.onFieldFocus(id);
                  })
                  .onBlur((): void => {
                    const id = this.pubFieldId('handle');
                    if (id.length > 0) this.onFieldBlur(id);
                  })
                  .onDisAppear((): void => {
                    const id = this.pubFieldId('handle');
                    if (id.length > 0) this.onFieldBlur(id);
                  })
                  .onChange((val: string): void => {
                    this.handleInput = val;
                    this.errorText = '';
                  });
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(10);
              Text(requestStrings(this.lang).publisherHandleHint)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // Editable release notes for new versions
          if (!this.answersInDock && isNewMarketVersion(this.entry)) {
            Column({ space: 4 }) {
              Text(requestStrings(this.lang).releaseNotesLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              TextArea({
                text: this.releaseNotes,
                placeholder: requestStrings(this.lang).releaseNotesPlaceholder,
              })
                .id(this.pubFieldId('notes'))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .constraintSize({ minHeight: 54, maxHeight: 120 })
                .onFocus((): void => {
                  const id = this.pubFieldId('notes');
                  if (id.length > 0) this.onFieldFocus(id);
                })
                .onBlur((): void => {
                  const id = this.pubFieldId('notes');
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onDisAppear((): void => {
                  const id = this.pubFieldId('notes');
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onChange((val: string): void => { this.releaseNotes = val; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // Summary facts: adds, runs, files/changes disclosure
          Column({ space: 5 }) {
            ForEach(this.entry.adds, (a: MarketPublishAdds, idx: number) => {
              Row({ space: 8 }) {
                Text(a.label)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width(72);
                Text(a.items.join(', '))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%');
            }, (_a: MarketPublishAdds, idx: number): string => `add-${idx}`);

            if (this.entry.runs.length > 0) {
              Row({ space: 8 }) {
                Text(requestStrings(this.lang).runsLabel)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width(72);
                Text(this.entry.runs.join('\n'))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            }

            if (this.entry.files.length > 0 || (this.entry.changes?.length ?? 0) > 0) {
              Row({ space: 6 }) {
                Text((this.entry.changes?.length ?? 0) > 0
                  ? requestStrings(this.lang).changesLabel.replace('{n}', String(this.entry.changes!.length))
                  : requestStrings(this.lang).filesLabel
                      .replace('{n}', String(this.entry.files.length))
                      .replace('{size}', formatRequestBytes(this.entry.bytes)))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
                Text(this.filesOpen ? requestStrings(this.lang).hideFiles : requestStrings(this.lang).showFiles)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .onClick((): void => { this.filesOpen = !this.filesOpen; });
              }
              .width('100%');
            }

            if (this.filesOpen) {
              if ((this.entry.changes?.length ?? 0) > 0) {
                ForEach(this.entry.changes ?? [], (ch: MarketPublishChange, idx: number) => {
                  Row({ space: 6 }) {
                    Text(ch.status === 'added' ? '+' : ch.status === 'removed' ? '-' : '~')
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(ch.status === 'added' ? this.palette.added
                        : (ch.status === 'removed' ? this.palette.removed : this.palette.control));
                    Text(ch.path)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%');
                }, (_ch: MarketPublishChange, idx: number): string => `pch-${idx}`);
              } else {
                ForEach(this.entry.files, (f: MarketPublishFile, idx: number) => {
                  Row({ space: 6 }) {
                    Text(f.path)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                    Text(formatRequestBytes(f.size))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%');
                }, (_f: MarketPublishFile, idx: number): string => `pf-${idx}`);
              }
            }
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.subtle)
          .borderRadius(11);

          if (this.errorText.length > 0) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.dangerStrong });
              Text(this.errorText)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%');
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);

          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('later')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).notNow)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('later'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('confirm')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.entry.action === 'unlist' || this.entry.action === 'delete'
                      ? this.palette.dangerStrong : this.palette.primaryInk,
                    dotGridSize: 12,
                  });
                }
                Text(this.entry.action === 'unlist'
                  ? requestStrings(this.lang).unlistAction
                  : (this.entry.action === 'delete'
                    ? requestStrings(this.lang).publishDeleteAction
                    : requestStrings(this.lang).publishAction))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.entry.action === 'unlist' || this.entry.action === 'delete'
                    ? this.palette.dangerStrong : this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.entry.action === 'unlist' || this.entry.action === 'delete'
                ? this.palette.dangerTint : this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy() && this.handleValid())
              .onClick((): void => { void this.submit('confirm'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.palette, lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing });
    }
  }
}
