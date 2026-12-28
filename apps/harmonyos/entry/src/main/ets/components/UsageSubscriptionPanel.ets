import type { UsageLimitsCard, UsageLimitsPlace } from '../state/UsageLimitsModel';
import { usageLimitsDate, usageLimitsText } from '../state/UsageLimitsFormat';
import { localSubscriptionDay, subscriptionDays, subscriptionRisk } from '../state/UsageSubscriptions';
import type { SaveSubscription, SubscriptionChange } from '../state/UsageSubscriptions';
import { limitsErrorText, subscriptionBadge, subscriptionDayLine, subscriptionNote } from '../state/UsageSubscriptionText';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { SubscriptionWebsite } from './UsageSubscriptionRow';

@Component
export struct UsageSubscriptionPanel {
  @Prop @Watch('followAccount') card: UsageLimitsCard;
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;
  @Prop now: number;
  @Prop refreshing: boolean = false;
  @Prop loginNote: string = '';
  onRefresh: () => void = () => {};
  onSave: SaveSubscription = async () => [];
  @State private pendingDay: string = '';
  @State private saving: boolean = false;
  @State private failed: UsageLimitsPlace[] = [];
  @State private unavailable: boolean = false;
  private retryChange: SubscriptionChange | undefined = undefined;
  private closed: boolean = false;

  private owner: string = '';

  aboutToAppear(): void { this.owner = this.card.key; }
  aboutToDisappear(): void { this.closed = true; }

  private followAccount(): void {
    if (this.owner === this.card.key) return;
    this.owner = this.card.key;
    this.pendingDay = '';
    this.failed = [];
    this.retryChange = undefined;
    this.saving = false;
    this.unavailable = false;
  }

  private t(en: string, zh: string): string {
    return usageLimitsText(this.language, en, zh);
  }

  private editable(): boolean {
    return (this.card.targets?.length ?? 0) > 0 && !this.saving;
  }

  private source(): string {
    const date = this.card.subscription?.date;
    if (!date) return '';
    if (date.source === 'estimated') return this.t('Estimated from the start date. Check the provider’s website.',
      '按开通日推算，实际以官网为准。');
    if (date.source === 'user') return this.t('Entered by you', '你填的');
    return this.t('From the provider’s sign-in information', '来自官网登录信息');
  }

  private countLine(): string {
    const plan = this.card.subscription;
    const counts: string[] = [];
    if (plan?.routines !== undefined) counts.push(this.t(`Scheduled tasks: ${plan.routines}`, `${plan.routines} 个定时任务`));
    if (plan?.bots !== undefined) counts.push(this.t(`Bots affected: ${plan.bots}`, `${plan.bots} 个 Bot`));
    return counts.join(' · ');
  }

  private names(places: UsageLimitsPlace[]): string {
    return Array.from(new Set(places.map(place => place.hostName))).join(' · ');
  }

  private pick(): void {
    if (!this.editable()) return;
    const key = this.card.key;
    const day = this.pendingDay || this.card.subscription?.date?.day;
    const selected = new Date(this.now);
    if (day) {
      const parts = day.split('-').map(Number);
      selected.setFullYear(parts[0], parts[1] - 1, parts[2]);
    }
    CalendarPickerDialog.show({
      selected: selected,
      onAccept: (picked: Date): void => {
        if (!this.closed && this.card.key === key) this.pendingDay = localSubscriptionDay(picked);
      },
    });
  }

  private async save(change: SubscriptionChange, retry?: UsageLimitsPlace[]): Promise<void> {
    if (this.closed || !this.editable()) return;
    const key = this.card.key;
    this.saving = true;
    this.unavailable = false;
    this.failed = [];
    try {
      const failed = await this.onSave(key, change, retry);
      if (!this.closed && this.card.key === key) {
        this.failed = failed;
        this.retryChange = failed.length ? change : undefined;
        if (change.day !== undefined) this.pendingDay = '';
      }
    } catch {
      if (!this.closed && this.card.key === key) this.unavailable = true;
    } finally {
      if (!this.closed && this.card.key === key) this.saving = false;
    }
  }

  @Builder
  private DateEditor() {
    Button(this.card.subscription?.date ? this.t('Change date', '改日期') : this.t('Set date', '填日期'))
      .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control).backgroundColor(this.palette.subtle)
      .constraintSize({ minHeight: 44 }).enabled(this.editable()).onClick((): void => this.pick());
    if (this.pendingDay) {
      Text(this.t(`Save ${this.pendingDay} on ${this.names(this.card.targets ?? [])}?`,
        `选了 ${this.pendingDay}，只记在 ${this.names(this.card.targets ?? [])} 上。`))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink);
      if (subscriptionDays(this.pendingDay, this.now) < 0) {
        Text(this.t('This date has passed. You can still save it.', '这个日期已经过了，仍可保存。'))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.warning);
      }
      Flex({ wrap: FlexWrap.Wrap }) {
        Button(this.t('Save', '保存')).fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.primaryInk).backgroundColor(this.palette.primaryBg).enabled(this.editable())
          .constraintSize({ minHeight: 44 }).onClick(() => this.save({ day: this.pendingDay }));
        Button(this.t('Cancel', '取消')).fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).enabled(!this.saving)
          .constraintSize({ minHeight: 44 }).onClick((): void => { this.pendingDay = ''; });
      }
    } else if (this.card.subscription?.date?.source === 'user') {
      Button(this.t('Clear date', '清除手填日期')).fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.control).backgroundColor(this.palette.subtle).enabled(this.editable())
        .constraintSize({ minHeight: 44 }).onClick(() => this.save({ day: null }));
    }
  }

  @Builder
  private Renewal() {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Text(this.t('Renews automatically', '会自动续费')).fontSize(scaledFont(15.5, this.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(this.t('Skip advance reminders. You’ll still hear if it stops.', '到期前不提醒，没续上才告诉你。'))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      // Rebind to the host's choice after a failed write as well as after a successful one.
      ForEach([this.card.subscription?.renews ?? false], (renews: boolean) => {
        Toggle({ type: ToggleType.Switch, isOn: renews })
          .selectedColor(this.palette.switchOn).enabled(this.editable())
          .accessibilityText(this.t('Renews automatically', '会自动续费'))
          .onChange((value: boolean) => this.save({ renews: value }));
      }, (renews: boolean): string => `${this.saving}/${renews}`);
    }.width('100%');
    if (this.card.subscription?.renewsSet) {
      Button(this.t('Use default renewal setting', '恢复默认续费设置')).fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.control).backgroundColor(this.palette.subtle).enabled(this.editable())
        .constraintSize({ minHeight: 44 }).onClick(() => this.save({ renews: null }));
    }
  }

  build() {
    Column({ space: 10 }) {
      if (subscriptionRisk(this.card, this.now) !== 'other') {
        Text(subscriptionBadge(this.card, this.now, this.language)).fontWeight(FontWeight.Medium)
          .fontColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.dangerStrong : this.palette.warning)
          .backgroundColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.dangerTint : this.palette.warningTint)
          .fontSize(scaledFont(14, this.textSizeIndex)).padding({ left: 8, right: 8, top: 3, bottom: 3 }).borderRadius(8);
        Text(this.loginNote && subscriptionRisk(this.card, this.now) === 'login' ?
          this.loginNote : subscriptionNote(this.card, this.now, this.language))
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
      if (this.card.limitsError) {
        Text(limitsErrorText(this.card, this.language)).fontColor(this.palette.dangerStrong)
          .fontSize(scaledFont(13, this.textSizeIndex));
      }
      if (this.card.subscription) {
        if (this.card.subscription.stoppedAt !== undefined) {
          Text(this.t('Detected ', '发现时间 ') + usageLimitsDate(this.card.subscription.stoppedAt, this.language))
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        Text(subscriptionDayLine(this.card, this.now, this.language)).fontSize(scaledFont(19, this.textSizeIndex))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
        if (this.source()) {
          Text(this.source()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        if (this.card.subscription.stoppedAt !== undefined ||
          (this.card.subscription.date && subscriptionDays(this.card.subscription.date.day, this.now) < 0)) {
          Button(this.t('Check again', '重新检查')).fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.primaryInk).backgroundColor(this.palette.primaryBg)
            .enabled(!this.refreshing && this.card.places.some(place => place.connected))
            .constraintSize({ minHeight: 44 }).onClick((): void => this.onRefresh());
        }
        if (this.countLine() && (this.card.subscription.stoppedAt !== undefined ||
          subscriptionRisk(this.card, this.now) === 'soon')) {
          Text((this.card.subscription.stoppedAt !== undefined ? this.t('Already stopped', '已经停下来的') :
            this.t('Will stop at expiry', '到期后会停下来的')) + ' · ' + this.countLine())
            .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
        }
        Divider().color(this.palette.lineSubtle);
        this.Renewal();
        this.DateEditor();
        SubscriptionWebsite({ agentId: this.card.agentId, language: this.language, palette: this.palette,
          textSizeIndex: this.textSizeIndex });
        if (this.saving) {
          Text(this.t('Saving…', '正在保存…')).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        } else if (this.unavailable || !this.editable()) {
          Text(this.t('No matching computer is online', '还没有能修改这个账号的在线电脑'))
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        if (this.failed.length > 0) {
          Text(this.t(`Couldn’t save on ${this.names(this.failed)}.`, `未能在 ${this.names(this.failed)} 上保存。`))
            .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.dangerStrong);
          Button(this.t('Try again', '重试')).fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.control).backgroundColor(this.palette.subtle).enabled(this.editable())
            .constraintSize({ minHeight: 44 }).onClick((): void => {
              if (this.retryChange) void this.save(this.retryChange, this.failed);
            });
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14).backgroundColor(this.palette.card).borderRadius(18);
  }
}
