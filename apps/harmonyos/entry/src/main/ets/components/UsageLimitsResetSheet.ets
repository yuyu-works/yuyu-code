import { usageAlias } from '../yuyu/parity/UsageNames';
import { util } from '@kit.ArkTS';
import { UsageLimitsResetRequest, usageLimitsWindows } from '../state/UsageLimitsModel';
import type { UsageLimitsAccountResets, UsageLimitsCard, UsageLimitsCredit } from '../state/UsageLimitsModel';
import { usageLimitsDate, usageLimitsDuration, usageLimitsSpendError, usageLimitsText,
  usageLimitsWindowName } from '../state/UsageLimitsFormat';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { usageWords } from '../yuyu/parity/YuyuUsageText';
import { YuyuButton } from './YuyuControls';

@Component
export struct UsageLimitsResetSheet {
  @Prop card: UsageLimitsCard;
  @StorageProp('usageHideAccountNames') hidden: boolean = false;
  @Prop title: string;
  @Prop connected: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop textSizeIndex: number = 2;
  @State private chosen: string = '';
  @State private busy: boolean = false;
  @State private failure: string = '';
  private request: UsageLimitsResetRequest = new UsageLimitsResetRequest();
  private confirmation: UsageLimitsCard | null = null;
  spendReset: (hostId: string, agentId: string, creditId: string, requestId: string) => Promise<string> =
    async () => { throw new Error('offline'); };
  refreshAfterReset: (card: UsageLimitsCard) => Promise<void> = async () => {};
  onBusyChange: (busy: boolean) => void = () => {};
  onCancel: () => void = () => {};
  onSpent: (card: UsageLimitsCard) => void = () => {};

  aboutToAppear(): void {
    this.confirmation = this.card;
    const first = this.credits().find(credit => (credit.until ?? Infinity) > Date.now());
    if (first) this.choose(first.id);
  }

  private snapshot(): UsageLimitsCard { return this.confirmation ?? this.card; }

  private credits(): UsageLimitsCredit[] { return this.snapshot().resets?.each ?? []; }

  private accountLine(): string {
    const card = this.snapshot();
    const place = card.places.find(item => item.hostId === card.resets?.hostId && item.agentId === card.resets?.agentId);
    if (this.hidden) return [usageAlias(card), place?.hostName ?? ''].filter(value => !!value).join(' · ');
    return [place?.harnessName ?? card.name, card.email ?? '', place?.hostName ?? ''].filter(value => value.length > 0).join(' · ');
  }

  private agentTitle(): string {
    const card = this.snapshot();
    const place = card.places.find(item => item.hostId === card.resets?.hostId && item.agentId === card.resets?.agentId);
    return this.hidden ? usageAlias(card) : place?.harnessName ?? this.title;
  }

  private lead(): string {
    const name = this.agentTitle();
    const windows = usageLimitsWindows(this.snapshot().limits, Date.now()).sort((a, b) => b.percent - a.percent);
    if (windows.length === 0) return usageLimitsText(this.language,
      `${name}’s usage windows start over now. This can’t be undone.`, `${name} 的用量窗口将立即重置。此操作无法撤销。`);
    const names = windows.map(window => `${usageLimitsWindowName(window.limit, this.language)} (${window.reached ? 100 : window.percent}%)`);
    return usageLimitsText(this.language,
      `${name}’s usage windows start over now. ${names.join(', ')} go back to 0%. This can’t be undone.`,
      `${name} 的用量窗口将立即重置。${names.join('、')} 将归零。此操作无法撤销。`);
  }

  private expiry(credit: UsageLimitsCredit): string {
    if (credit.until === undefined || credit.until === null) {
      return usageLimitsText(this.language, "Doesn't expire", '永不过期');
    }
    const date = usageLimitsDate(credit.until, this.language);
    return usageLimitsText(this.language, `Expires ${date}`, `${date} 到期`);
  }

  private expiryNote(credit: UsageLimitsCredit, index: number): string {
    const soonest = index === 0 ? usageLimitsText(this.language, 'Soonest', '最早到期') : '';
    if (credit.until === undefined || credit.until === null) return soonest;
    const left = credit.until - Date.now();
    if (left <= 0) return usageLimitsText(this.language, 'Expired', '已过期');
    const duration = usageLimitsDuration(left, this.language);
    return [soonest, usageLimitsText(this.language, `in ${duration}`, `还剩 ${duration}`)].filter(part => part).join(' · ');
  }

  private choose(id: string): void {
    if (this.busy || this.chosen === id) return;
    this.request.select(id, (): string => util.generateRandomUUID());
    this.chosen = this.request.creditId;
    this.failure = '';
  }

  private async confirm(): Promise<void> {
    const card = this.snapshot();
    const resets = card.resets;
    if (this.busy || !this.connected || resets === null || !this.chosen) return;
    const target: UsageLimitsAccountResets = {
      count: resets.count, each: resets.each, observedAt: resets.observedAt, error: resets.error,
      hostId: resets.hostId, agentId: resets.agentId, connected: this.connected,
    };
    this.busy = true;
    this.failure = '';
    this.onBusyChange(true);
    let completed = false;
    try {
      const code = await this.request.spend(target, this.spendReset);
      completed = code === 'reset';
      if (!completed) {
        const words = usageWords(this.language);
        if (code === 'unsupported') this.failure = words.unsupported;
        else if (code === 'not_sent') this.failure = words.resetNotSent;
        else if (code === 'other') this.failure = words.resetUnknown;
        else this.failure = usageLimitsSpendError(code, this.agentTitle(), this.language);
      } else {
        try {
          await this.refreshAfterReset(card);
        } catch { /* refresh is best-effort */ }
      }
    } catch {
      this.failure = usageWords(this.language).resetUnknown;
    } finally {
      this.busy = false;
      this.onBusyChange(false);
    }
    if (completed) this.onSpent(card);
  }

  build() {
    Column({ space: 14 }) {
      Column({ space: 3 }) {
        Text(usageLimitsText(this.language, 'Use a rate-limit reset', '使用一次额度重置'))
          .fontSize(scaledFont(20, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        Text(this.accountLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
      }.width('100%').alignItems(HorizontalAlign.Start);
      Scroll() {
        Column({ space: 10 }) {
          Text(this.lead()).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
          Text(usageLimitsText(this.language, 'Which reset', '选择重置次数'))
            .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3);
          Column() {
            ForEach(this.credits(), (credit: UsageLimitsCredit, index: number) => {
              Row({ space: 9 }) {
                Radio({ value: credit.id, group: 'usage-limit-reset' }).checked(this.chosen === credit.id)
                  .radioStyle({ checkedBackgroundColor: this.palette.control, uncheckedBorderColor: this.palette.lineStrong })
                  .width(22).height(22).accessibilityText(this.expiry(credit))
                  .onChange((checked: boolean) => { if (checked) this.choose(credit.id); });
                Column({ space: 3 }) {
                  Text(this.expiry(credit)).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink);
                  if (this.expiryNote(credit, index)) {
                    Text(this.expiryNote(credit, index)).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3);
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start);
              }.width('100%').constraintSize({ minHeight: 48 }).padding({ left: 12, right: 12, top: 7, bottom: 7 })
                .border({ width: { top: index > 0 ? 0.5 : 0 }, color: this.palette.line })
                .enabled(!this.busy && (credit.until ?? Infinity) > Date.now())
                .onClick(() => this.choose(credit.id));
            }, (credit: UsageLimitsCredit): string => credit.id);
          }.width('100%').backgroundColor(this.palette.card).borderRadius(16);
          if (this.failure || !this.connected) {
            Text(this.failure || usageLimitsText(this.language, 'Connect to the computer that read this reset to use it.',
              '请连接读取此重置次数的电脑后再使用。'))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.failure ? this.palette.dangerStrong : this.palette.ink3);
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }.width('100%').layoutWeight(1).align(Alignment.Top);
      Row({ space: 8 }) {
        YuyuButton({ text: usageLimitsText(this.language, 'Cancel', '取消'), palette: this.palette, buttonStyle: 'subtle',
          textSizeIndex: this.textSizeIndex, enabledState: !this.busy, onTap: () => this.onCancel() }).layoutWeight(1);
        YuyuButton({ text: this.busy ? usageLimitsText(this.language, 'Using reset…', '正在重置…') :
          this.failure ? usageLimitsText(this.language, 'Try again', '重试') : usageLimitsText(this.language, 'Use reset', '使用重置'),
          palette: this.palette, buttonStyle: 'primary', textSizeIndex: this.textSizeIndex,
          enabledState: !this.busy && this.chosen.length > 0 && this.connected,
          onTap: (): void => { void this.confirm(); } }).layoutWeight(1);
      }.width('100%');
    }.width('100%').height('100%').padding({ left: 16, right: 16, top: 16, bottom: 20 })
      .alignItems(HorizontalAlign.Start).backgroundColor(this.palette.desk);
  }
}
