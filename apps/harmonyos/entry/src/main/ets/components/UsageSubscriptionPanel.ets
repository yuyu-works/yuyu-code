import { common } from '@kit.AbilityKit';
import type { UsageLimitsCard, UsageLimitsPlace } from '../state/UsageLimitsModel';
import { usageLimitsText } from '../state/UsageLimitsFormat';
import { localSubscriptionDay, subscriptionDays, subscriptionRisk } from '../state/UsageSubscriptions';
import type { SaveSubscription, SubscriptionChange } from '../state/UsageSubscriptions';
import { limitsErrorText, subscriptionCopy, subscriptionDateLabel } from '../state/UsageSubscriptionText';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { SubscriptionAction, openSubscriptionWebsite, subscriptionWebsite } from './UsageSubscriptionRow';

@Component
export struct UsageSubscriptionPanel {
  @Prop @Watch('followAccount') card: UsageLimitsCard;
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;
  @Prop now: number;
  @Prop refreshing: boolean = false;
  @Prop loginNote: string = '';
  @Prop drawer: boolean = false;
  @Prop remaining: string = '';
  @Prop embedded: boolean = false;
  @Prop deviceLogin: boolean = false;
  onLogin: () => void = () => {};
  onSwitch: () => void = () => {};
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

  private stopped(): boolean {
    return this.card.subscription?.stoppedAt !== undefined;
  }

  private soon(): boolean {
    return subscriptionRisk(this.card, this.now) === 'soon';
  }

  private recheck(): boolean {
    const date = this.card.subscription?.date;
    return this.stopped() || (!this.card.loginRequired && date?.source === 'exact' && subscriptionDays(date.day, this.now) < 0);
  }

  private settings(): boolean {
    return !!this.card.subscription && !this.stopped() &&
      (!this.card.loginRequired || (this.card.targets?.length ?? 0) > 0);
  }

  private countLine(): string {
    const routines = this.card.subscription?.routines ?? 0;
    const bots = this.card.subscription?.bots ?? 0;
    const counts: string[] = [];
    if (routines > 0) counts.push(this.t(routines === 1 ? '1 routine' : `${routines} routines`, `${routines} 个定时任务`));
    if (bots > 0) counts.push(this.t(bots === 1 ? '1 Bot' : `${bots} Bots`, `${bots} 个 Bot`));
    if (!counts.length) return '';
    return counts.join(this.t(', ', '、')) + (this.stopped() ?
      this.t('. Resumes automatically after renewal.', '，续好以后自己接着跑') : '');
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

  private chosenDay(): string {
    return subscriptionDateLabel(this.pendingDay, this.language);
  }

  @Builder
  private DateConfirmation() {
    if (this.pendingDay) {
      Text(this.t(`Save ${this.chosenDay()} on ${this.names(this.card.targets ?? [])}?`,
        `选了 ${this.chosenDay()}，只记在 ${this.names(this.card.targets ?? [])} 上。`))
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
      Text(this.t('Use original date', '还用原来的日期')).fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.control).enabled(this.editable()).constraintSize({ minHeight: 44 })
        .onClick(() => this.save({ day: null }));
    }
  }

  @Builder
  private Renewal() {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Text(this.t('Renews automatically', '会自动续费')).fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(this.t('Skip advance reminders. You’ll still hear if it stops.', '到期前不提醒，没续上才告诉你'))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      // Rebind to the host's choice after a failed write as well as after a successful one.
      ForEach([this.card.subscription?.renews ?? false], (renews: boolean) => {
        Toggle({ type: ToggleType.Switch, isOn: renews })
          .selectedColor(this.palette.switchOn).enabled(this.editable())
          .accessibilityText(this.t('Renews automatically', '会自动续费'))
          .onChange((value: boolean) => this.save({ renews: value }));
      }, (renews: boolean): string => `${this.saving}/${renews}`);
    }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 10, bottom: 10 });
    if (this.card.subscription?.renewsSet) {
      Text(this.t('Use default renewal setting', '恢复默认续费设置')).fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.control).enabled(this.editable()).constraintSize({ minHeight: 32 })
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 }).onClick(() => this.save({ renews: null }));
    }
  }

  @Builder
  private Header() {
    Column({ space: 2 }) {
      Text(subscriptionCopy(this.card, this.now, this.language).heading)
        .fontSize(scaledFont(20, this.textSizeIndex)).fontWeight(FontWeight.Bold)
        .constraintSize({ minHeight: 27 }).fontColor(this.stopped() ? this.palette.danger :
          this.soon() || this.card.loginRequired ? this.palette.att : this.palette.ink);
      Text(this.card.loginRequired && !this.stopped() && this.loginNote ? this.loginNote :
        subscriptionCopy(this.card, this.now, this.language).note)
        .fontSize(scaledFont(13, this.textSizeIndex)).constraintSize({ minHeight: 18 })
        .fontColor(this.stopped() || this.soon() || this.card.loginRequired ? this.palette.ink2 : this.palette.ink3);
      if (this.recheck() || this.soon() || this.deviceLogin) {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.recheck()) {
            SubscriptionAction({ label: this.t('Check again', '重新检查'), palette: this.palette,
              textSizeIndex: this.textSizeIndex, available: !this.refreshing && this.card.places.some(place => place.connected),
              onTap: () => this.onRefresh() }).margin({ right: 8, top: 9 });
          } else if (this.soon()) {
            SubscriptionAction({ label: this.t('Change date', '改日期'), palette: this.palette,
              textSizeIndex: this.textSizeIndex, available: this.editable(), onTap: () => this.pick() })
              .margin({ right: 8, top: 9 });
          } else if (this.deviceLogin) {
            SubscriptionAction({ label: this.t('Sign in with device code', '用设备码登录'), palette: this.palette,
              textSizeIndex: this.textSizeIndex, onTap: () => this.onLogin() }).margin({ top: 9 });
          }
          if ((this.stopped() || this.soon()) && subscriptionWebsite(this.card.agentId)) {
            SubscriptionAction({ label: this.t('Open website', '打开官网'), websiteFor: this.card.agentId,
              language: this.language, palette: this.palette, textSizeIndex: this.textSizeIndex }).margin({ top: 9 });
          }
        }.width('100%');
      }
      if (this.soon() && this.pendingDay) {
        this.DateConfirmation();
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 14, bottom: 13 })
      .backgroundColor(this.stopped() ? this.palette.dangerTint :
        this.soon() || this.card.loginRequired ? this.palette.attTint : this.palette.card);
  }

  @Builder
  private SettingRow(manage: boolean) {
    if (this.settings()) {
      Divider().color(this.palette.lineSubtle);
    }
    Row({ space: 12 }) {
      Text(manage ? this.t('Manage subscription', '管理订阅') :
        this.card.subscription?.date ? this.t('Change date', '改日期') : this.t('Set expiry date', '填到期日'))
        .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
      YuyuIcon({ icon: manage ? 'external' : 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
    }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 10, bottom: 10 })
      .accessibilityGroup(true).enabled(manage || this.editable())
      .onClick((): void => {
        if (manage) {
          openSubscriptionWebsite(this.getUIContext().getHostContext() as common.UIAbilityContext,
            this.card.agentId, this.language);
        } else {
          this.pick();
        }
      });
  }

  @Builder
  private Impact() {
    if (this.countLine() || this.embedded) {
      if (this.settings()) {
        Divider().color(this.palette.lineSubtle);
      }
      Row({ space: 5 }) {
        if (this.countLine()) {
          Column({ space: 2 }) {
            Text(this.stopped() ? this.t('Already stopped', '已经停下来的') : this.t('Will stop at expiry', '到期后会停下来的'))
              .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink);
            Text(this.countLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).layoutWeight(1).margin({ right: 7 });
        }
        Text(this.t('Choose another account', '换个账号')).fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink2).constraintSize({ maxWidth: this.countLine() ? '42%' : '90%' });
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
      }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 10, bottom: 10 })
        .justifyContent(this.countLine() ? FlexAlign.End : FlexAlign.SpaceBetween).accessibilityGroup(true)
        .enabled(this.card.places.some(place => place.connected)).onClick((): void => this.onSwitch());
    }
  }

  @Builder
  private Overview() {
    Column() {
      if (this.card.subscription && !this.stopped() && !this.card.loginRequired) {
        Row({ space: 6 }) {
          Text(this.t('Subscription', '订阅')).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink);
          Blank();
          Text(this.card.subscription.date ? subscriptionCopy(this.card, this.now, this.language).heading :
            this.t('Set expiry date', '填到期日')).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
            .fontSize(scaledFont(14.5, this.textSizeIndex)).flexShrink(1);
          if (this.remaining) {
            Text(this.remaining).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).flexShrink(1);
          }
          if (this.editable()) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
          }
        }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 6, bottom: 6 })
          .accessibilityGroup(true).enabled(this.editable()).onClick((): void => this.pick());
        if (this.pendingDay) {
          this.DateConfirmation();
        }
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
      }
      Row({ space: 8 }) {
        Text(this.t('Computer', '电脑')).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink);
        Text(Array.from(new Set(this.card.places.map(p => p.hostName))).join(this.t(', ', '、')))
          .fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink3).layoutWeight(1).textAlign(TextAlign.End);
      }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 6, bottom: 6 }).accessibilityGroup(true);
      if (subscriptionWebsite(this.card.agentId) && !this.stopped()) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
        Row({ space: 6 }) {
          Text(this.t('Website', '官网')).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
          Text(this.t('Open', '打开')).fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink3);
          YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
        }.width('100%').constraintSize({ minHeight: 50 }).accessibilityGroup(true).onClick((): void => {
          openSubscriptionWebsite(this.getUIContext().getHostContext() as common.UIAbilityContext, this.card.agentId, this.language);
        });
      }
    }.width('100%').padding({ left: 16, right: 16 }).backgroundColor(this.palette.card).borderRadius(20);
  }

  build() {
    if (this.drawer) {
      Column({ space: 12 }) {
        this.Overview();
        if (this.settings() || this.card.limitsError || this.countLine() || this.failed.length) {
          this.Settings();
        }
      }.width('100%');
    } else {
      this.Settings();
    }
  }

  @Builder
  private Settings() {
    Column() {
      if (!this.drawer && (this.card.subscription || this.card.loginRequired)) {
        this.Header();
      }
      Column() {
        if (this.settings()) {
          if (!this.drawer && this.soon() && !this.pendingDay) {
            this.DateConfirmation();
          }
          this.Renewal();
          if (this.drawer && !this.pendingDay) {
            this.DateConfirmation();
          } else if (!this.drawer && !this.soon()) {
            this.SettingRow(false);
            this.DateConfirmation();
          }
        }
        if (this.stopped() || this.soon()) {
          this.Impact();
        } else if (!this.drawer && subscriptionWebsite(this.card.agentId) && (this.card.subscription || this.card.loginRequired)) {
          this.SettingRow(true);
        }
        if (this.card.limitsError) {
          Text(limitsErrorText(this.card, this.language)).fontColor(this.palette.dangerStrong)
            .fontSize(scaledFont(13, this.textSizeIndex)).padding({ top: 10, bottom: 10 });
        }
        if (this.saving) {
          Text(this.t('Saving…', '正在保存…')).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
        } else if (this.unavailable || (this.settings() && !this.editable())) {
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
      }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14 });
    }.width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.palette.card)
      .border({ width: this.embedded ? 0 : 1, color: this.palette.lineSubtle })
      .borderRadius(this.embedded ? 0 : 18).clip(true);
  }
}
