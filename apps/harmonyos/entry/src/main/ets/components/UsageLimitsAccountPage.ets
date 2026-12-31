import { usageAlias } from '../yuyu/parity/UsageNames';
import { i18n } from '@kit.LocalizationKit';
import { formattedPlanPercent, shownPlanPercent, usageLimitsGroups, usageLimitsScope, usageLimitsSpendable, usageLimitsWindows } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCardWindow, UsageLimitsGroup, UsageLimitsPlace } from '../state/UsageLimitsModel';
import { usageLimitsBalanceExpiry, usageLimitsBalanceLabel, usageLimitsDate, usageLimitsDuration,
  usageLimitsMoney, usageLimitsResetError, usageLimitsText,
  usageLimitsShortName, usageLimitsWindowName } from '../state/UsageLimitsFormat';
import { formatCountForLanguage } from '../state/LanguagePreferenceSync';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { SubscriptionAction } from './UsageSubscriptionRow';
import { subscriptionReadTime } from '../state/UsageSubscriptionText';
import { usagePlanRead } from '../yuyu/parity/YuyuUsageText';
import { UsageSubscriptionPanel } from './UsageSubscriptionPanel';
import type { SaveSubscription } from '../state/UsageSubscriptions';
import { PageTitleBar } from './PageTitleBar';
import { YuyuButton } from './YuyuControls';
import { UsageLimitsRings, usageLimitsColor } from './UsageLimitsRings';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct UsageLimitsAccountPage {
  @Prop @Watch('updateWindows') card: UsageLimitsCard | null = null;
  @StorageProp('usageHideAccountNames') hidden: boolean = false;
  @Prop title: string = '';
  @Prop @Watch('updateWindows') now: number = Date.now();
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop displayMode: PlanLimitDisplayMode = 'used';
  @Prop hostsCount: number = 1;
  @Prop today: number | null = null;
  @Prop refreshing: boolean = false;
  @Prop subscriptionDates: boolean = false;
  @Prop loginPlace: UsageLimitsPlace | null = null;
  onSaveSubscription: SaveSubscription = async () => [];
  @Prop refreshFailed: boolean = false;
  @State private windows: UsageLimitsCardWindow[] = [];
  onDisplayModeChange: (mode: PlanLimitDisplayMode) => void = () => {};
  onRefresh: () => void = () => {};
  onBack: () => void = () => {};
  onOpenUsage: (hostId: string, agentId: string) => void = () => {};
  onOpenAgent: (hostId: string, agentId: string) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};

  aboutToAppear(): void { this.updateWindows(); }

  private updateWindows(): void { this.windows = usageLimitsWindows(this.card?.limits ?? [], this.now); }

  private accountLine(): string {
    if (this.hidden) return '';
    return [this.card?.provider ? '' : this.card?.places[0]?.harnessName ?? '', this.card?.email ?? this.card?.signInLabel ?? '']
      .filter(part => part.length > 0).join(' · ');
  }

  private readLine(): string {
    if (this.card?.readAt == null) return '';
    return usagePlanRead(this.card, this.now, this.language, i18n.System.is24HourClock(), this.hostsCount > 1);
  }

  private stopped(): boolean {
    return this.subscriptionDates && this.card?.subscription?.stoppedAt !== undefined;
  }

  private switchAccount(): void {
    const place = this.stopped() ? this.card?.stoppedPlaces?.[0] : undefined;
    const target = place ?? this.card?.places[0];
    if (target) this.onOpenAgent(target.hostId, target.agentId);
  }

  private stoppedUsage(): string {
    const last = this.card?.readAt;
    if (last == null) return '';
    const date = subscriptionReadTime(last, this.now, this.language);
    const values = this.windows.map((item: UsageLimitsCardWindow): string => {
      const name = usageLimitsShortName(item.limit, this.language).replace(/(\d)(天|小时)/, '$1 $2');
      const scope = usageLimitsScope(item.limit);
      const prefix = scope ? scope + ' ' : '';
      const used = formattedPlanPercent(Math.round(item.limit.usedPercent ?? 0), 'used', false);
      return prefix + usageLimitsText(this.language, `${name} ${used} used`, `${name}用了 ${used}`);
    });
    return usageLimitsText(this.language, `Last read ${date}` + (values.length ? ': ' + values.join(', ') : '') + '.',
      `最后一次是${date} 读的` + (values.length ? '：' + values.join('，') : '') + '。');
  }

  private ringWindows(): UsageLimitsCardWindow[] {
    const groups = usageLimitsGroups(this.card?.limits ?? [], this.now);
    return groups[0]?.windows ?? [];
  }

  @Builder
  private RingCard() {
    Row({ space: 24 }) {
      UsageLimitsRings({ windows: this.ringWindows(), subscriptionDates: true, palette: this.palette, ringSize: 128,
        showRemaining: this.displayMode === 'left', agentId: this.card!.agentId,
        agentName: this.hidden ? usageAlias(this.card!) : this.card!.name, isDark: this.isDark }).opacity(this.card!.state === 'failed' ? 0.45 : 1);
      Column({ space: 10 }) {
        ForEach(this.ringWindows(), (item: UsageLimitsCardWindow) => {
          Column() {
            Text(formattedPlanPercent(item.percent, this.displayMode, item.reached))
              .fontSize(scaledFont(24, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            Text(usageLimitsWindowName(item.limit, this.language))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
          }.alignItems(HorizontalAlign.Start).accessibilityGroup(true);
        });
      }.alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: '42%' });
    }.width('100%').padding({ top: 18, bottom: 20 }).justifyContent(FlexAlign.Center)
      .backgroundColor(this.palette.card).borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
  }

  private resetNote(): string {
    const resets = this.card?.resets;
    if (resets?.error) return usageLimitsResetError(resets.error, this.language);
    const credit = resets?.each?.[0];
    if (!credit) return '';
    return credit.until === undefined || credit.until === null ? usageLimitsText(this.language, "They don't expire", '永不过期') :
      usageLimitsText(this.language, `Soonest expires ${usageLimitsDate(credit.until, this.language)}`,
        `最早于 ${usageLimitsDate(credit.until, this.language)} 到期`);
  }

  private windowNote(window: UsageLimitsCardWindow): string {
    const resetsAt = window.limit.resetsAt;
    if (resetsAt !== undefined && resetsAt !== null && resetsAt > this.now) {
      return usageLimitsText(this.language,
        `Resets ${usageLimitsDate(resetsAt, this.language)} · in ${usageLimitsDuration(resetsAt - this.now, this.language)}`,
        `${usageLimitsDate(resetsAt, this.language)} 重置 · 还剩 ${usageLimitsDuration(resetsAt - this.now, this.language)}`);
    }
    const scope = usageLimitsScope(window.limit);
    return scope ? usageLimitsText(this.language, `Counts only while a session is on ${scope}`, `仅统计使用 ${scope} 的会话`) :
      usageLimitsText(this.language, 'Not started', '尚未开始');
  }

  @Builder
  private SectionTitle(label: string) {
    Text(label).fontSize(scaledFont(this.drawer ? 17 : this.subscriptionDates ? 13 : 14, this.textSizeIndex))
      .fontWeight(this.drawer ? FontWeight.Bold : FontWeight.Medium).fontColor(this.subscriptionDates && !this.drawer ? this.palette.ink3 : this.palette.ink)
      .margin({ left: this.drawer ? 4 : this.subscriptionDates ? 16 : 0 });
  }

  @Builder
  private WindowRows(windows: UsageLimitsCardWindow[]) {
    Column() {
      ForEach(windows, (window: UsageLimitsCardWindow, index: number) => {
        if (this.subscriptionDates && index > 0) {
          Divider().width('calc(100% - 28vp)').strokeWidth(0.5).color(this.palette.lineSubtle);
        }
        Column({ space: 7 }) {
          Row() {
            Text(usageLimitsWindowName(window.limit, this.language)).fontSize(scaledFont(15.5, this.textSizeIndex))
              .fontColor(this.palette.ink).layoutWeight(1);
            Text(formattedPlanPercent(window.percent, this.displayMode, window.reached)).fontSize(scaledFont(17, this.textSizeIndex))
              .fontWeight(FontWeight.Medium).fontColor(window.reached ? this.palette.dangerStrong : this.palette.ink);
          }.width('100%');
          Progress({ value: shownPlanPercent(window.percent, this.displayMode, window.reached), total: 100,
            type: ProgressType.Linear }).width('100%').height(6).color(usageLimitsColor(window, this.palette))
            .backgroundColor(this.palette.ringTrack);
          Text(this.windowNote(window)).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        .width('100%').alignItems(HorizontalAlign.Start)
        .padding({ left: !this.subscriptionDates && usageLimitsScope(window.limit) !== null && this.windows.some(item => usageLimitsScope(item.limit) === null) ? 34 : 14,
          right: 14, top: 12, bottom: 12 })
        .border({ width: { top: !this.subscriptionDates && index > 0 ? 0.5 : 0 }, color: this.palette.line }).accessibilityGroup(true);
      }, (window: UsageLimitsCardWindow): string => `${window.limit.window}:${window.percent}:${window.reached}:${this.displayMode}:${this.now}`);
    }.width('100%').backgroundColor(this.palette.card)
      .border({ width: this.subscriptionDates ? 1 : 0, color: this.palette.lineSubtle })
      .borderRadius(this.subscriptionDates ? 18 : 16).clip(true);
  }

  @Builder
  private Credits() {
    if (this.card) {
      if (this.card.balances.length > 0) {
        if (this.drawer) {
          this.SectionTitle(usageLimitsText(this.language, 'Available balance', '可用余额'));
        } else {
          this.SectionTitle(usageLimitsText(this.language, 'Balance', '余额'));
        }
        Column() {
          ForEach(this.card.balances, (balance: UsageLimitsBalance, index: number) => {
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(balance.label.length > 0 ? usageLimitsBalanceLabel(balance.label, this.language) : usageLimitsText(this.language, 'Balance', '余额'))
                  .fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink);
                if (usageLimitsBalanceExpiry(balance, this.now, this.language) !== null) {
                  Text(usageLimitsBalanceExpiry(balance, this.now, this.language) ?? '')
                    .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3);
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start);
              Text(usageLimitsMoney(balance, this.language))
                .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            }
            .width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .alignItems(VerticalAlign.Center)
            .border({ width: { top: index > 0 ? 0.5 : 0 }, color: this.palette.line });
          }, (balance: UsageLimitsBalance, index: number): string => `${index}:${balance.label}:${balance.amount}:${balance.currency}:${balance.qualifiedSymbol ?? ''}:${balance.expiresAt ?? ''}:${this.language}`);
        }.width('100%').backgroundColor(this.palette.card).borderRadius(16).clip(true);
      }
      if (this.card.resets !== null && (this.card.resets.count > 0 || !!this.card.resets.error)) {
        this.SectionTitle(usageLimitsText(this.language, 'Rate-limit resets', this.drawer ? '速率重置额度' : '额度重置'));
        Row({ space: 10 }) {
          Column({ space: 3 }) {
            Text(usageLimitsText(this.language, `${this.card.resets.count} resets`, `${this.card.resets.count} 次重置`))
              .fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink);
            Text(this.resetNote()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          if (usageLimitsSpendable(this.card.resets, this.now)) {
            YuyuButton({ text: usageLimitsText(this.language, 'Use one…', '使用一次…'), palette: this.palette,
              compact: true, buttonStyle: 'subtle', textSizeIndex: this.textSizeIndex,
              onTap: () => { if (this.card) this.onSpendReset(this.card); } }).width(100);
          }
        }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(16);
      }
    }
  }

  @Builder
  private Explanation() {
    if (this.card) {
      if (!this.stopped() && !(this.subscriptionDates && this.card.loginRequired)) {
        Text(this.refreshFailed || this.card.state === 'failed' ? usageLimitsText(this.language,
          "The plan usage couldn't be read. The figures above are the last ones read.", '无法读取计划用量。上方显示的是上次读取的结果。') :
          this.displayMode === 'left' ?
            usageLimitsText(this.language,
              'At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines go on hold before then and resume when it resets.',
              '剩余 0% 后，该账号的会话会等待窗口重置；你也可以切换到其他智能体继续。定时任务会在那之前先停着，额度恢复后接着跑。') :
            usageLimitsText(this.language,
              'At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines go on hold before then and resume when it resets.',
              '达到 100% 后，该账号的会话会等待窗口重置；你也可以切换到其他智能体继续。定时任务会在那之前先停着，额度恢复后接着跑。'))
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3).padding({ left: 4, right: 4 });
      }
    }
  }

  @Builder
  private Computers() {
    if (this.card) {
      this.SectionTitle(usageLimitsText(this.language, 'Used on', '用在'));
      Column() {
        ForEach(this.card.places, (place: UsageLimitsPlace, index: number) => {
          Row({ space: 11 }) {
            Column({ space: 2 }) {
              Text(place.hostName).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink)
                .maxLines(this.subscriptionDates ? undefined : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(usageLimitsText(
                this.language,
                `as ${this.hidden ? usageAlias(this.card!) : place.harnessName === place.agentName ? place.harnessName : `${place.harnessName} · ${place.agentName}`}`,
                `作为 ${this.hidden ? usageAlias(this.card!) : place.harnessName === place.agentName ? place.harnessName : `${place.harnessName} · ${place.agentName}`}`,
              ))
                .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
                .maxLines(this.subscriptionDates ? undefined : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            if (this.subscriptionDates) {
              Text(place.connected ? usageLimitsText(this.language, 'Online', '在线') :
                usageLimitsText(this.language, 'Offline', '离线'))
                .fontSize(scaledFont(13.5, this.textSizeIndex)).fontColor(this.palette.ink2);
              if (!this.card!.provider) {
                YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
              }
            } else {
              Text(place.connected
                ? usageLimitsText(this.language, 'Connected', '已连接')
                : usageLimitsText(this.language, 'Offline', '离线'))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(place.connected ? this.palette.success : this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(place.connected ? this.palette.successTint : this.palette.subtle)
                .borderRadius(999)
                .maxLines(1);
              if (!this.card!.provider) {
                Text('›').fontSize(22).fontColor(this.palette.faint);
              }
            }
          }
          .width('100%')
          .padding(14)
          .border({ width: { top: index > 0 ? 0.5 : 0 }, color: this.palette.line })
          .accessibilityGroup(true)
          .accessibilityDescription(place.connected ? usageLimitsText(this.language, 'Connected', '已连接') :
            usageLimitsText(this.language, 'Offline', '离线'))
          .onClick((): void => {
            if (this.card !== null && !this.card.provider) {
              this.onOpenAgent(place.hostId, place.agentId);
            }
          });
        }, (place: UsageLimitsPlace): string => `${place.hostId}/${place.agentId}/${place.connected}/${place.agentName}/${place.harnessName}/${place.hostName}`);
      }.width('100%').backgroundColor(this.palette.card)
        .border({ width: this.subscriptionDates ? 1 : 0, color: this.palette.lineSubtle })
        .borderRadius(this.subscriptionDates ? 18 : 16).clip(true);
    }
  }

  @Prop drawer: boolean = false;
  @BuilderParam drawerActions: () => void = this.Empty;

  @Builder
  private Empty() {}

  build() {
    if (this.drawer) {
      Column({ space: 12 }) {
        this.Explanation();
        this.Credits();
        this.drawerActions();
        this.Computers();
      }.width('100%').alignItems(HorizontalAlign.Start);
    } else {
      this.FullPage();
    }
  }

  @Builder
  private FullPage() {
    Column() {
      PageTitleBar({ title: this.hidden && this.card ? usageAlias(this.card) : this.title || usageLimitsText(this.language, 'Plan limits', '套餐限额'),
        backLabel: usageLimitsText(this.language, 'Back', '返回'), palette: this.palette,
        isDark: this.isDark, textStep: this.textSizeIndex, onBack: () => this.onBack() });
      if (this.card === null) {
        Column({ space: 8 }) {
          Text(usageLimitsText(this.language, 'No plan limits', '暂无套餐限额'))
            .fontSize(scaledFont(19, this.textSizeIndex)).fontColor(this.palette.ink);
          Text(usageLimitsText(this.language, 'This account no longer reports plan limits on this computer.',
            '该账号已不再通过这台电脑报告计划额度。')).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3);
        }.padding(24).width('100%').layoutWeight(1).justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 14 }) {
            if (this.subscriptionDates) {
              Row({ space: 10 }) {
                Text(this.accountLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
                  .layoutWeight(1);
                SubscriptionAction({ label: this.refreshing ? usageLimitsText(this.language, 'Reading…', '正在读取…') :
                  usageLimitsText(this.language, 'Read again', '重新读取'), palette: this.palette,
                  textSizeIndex: this.textSizeIndex, available: !this.refreshing && this.card.places.some(place => place.connected),
                  onTap: () => this.onRefresh() });
              }.width('100%');
            } else {
              Row({ space: 12 }) {
                Text(this.accountLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
                  .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                YuyuButton({ text: this.refreshing ? usageLimitsText(this.language, 'Reading…', '正在读取…') :
                  usageLimitsText(this.language, 'Read again', '重新读取'), compact: true, palette: this.palette,
                  buttonStyle: 'subtle', textSizeIndex: this.textSizeIndex,
                  enabledState: !this.refreshing && this.card.places.some(place => place.connected),
                  onTap: () => this.onRefresh() }).width(116);
              }.width('100%');
            }
            if (this.subscriptionDates && (this.card.subscription || this.card.loginRequired || this.card.limitsError)) {
              UsageSubscriptionPanel({ card: this.card, language: this.language, now: this.now, palette: this.palette,
                textSizeIndex: this.textSizeIndex, refreshing: this.refreshing, onRefresh: () => this.onRefresh(),
                deviceLogin: this.loginPlace !== null && !this.stopped(),
                onLogin: () => {
                  if (this.loginPlace) this.onOpenAgent(this.loginPlace.hostId, this.loginPlace.agentId);
                },
                onSwitch: () => this.switchAccount(), onSave: this.onSaveSubscription });
            }
            if (this.stopped()) {
              this.SectionTitle(usageLimitsText(this.language, 'Windows', '用量窗口'));
              Column({ space: 2 }) {
                Text(usageLimitsText(this.language, 'Usage unavailable while stopped', '停了以后读不到'))
                  .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
                if (this.card.readAt != null) {
                  Text(this.stoppedUsage()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
                }
              }.alignItems(HorizontalAlign.Start).padding(14).width('100%').backgroundColor(this.palette.card)
                .borderRadius(18).border({ width: 1, color: this.palette.lineSubtle });
            } else if (this.windows.length > 0 && !(this.subscriptionDates && this.card.loginRequired)) {
              if (this.subscriptionDates) {
                this.RingCard();
              } else {
                Row({ space: 18 }) {
                  UsageLimitsRings({ windows: this.windows, palette: this.palette, ringSize: 128,
                    showRemaining: this.displayMode === 'left',
                    agentId: this.card.agentId, agentName: this.hidden ? usageAlias(this.card) : this.card.name, isDark: this.isDark })
                    .opacity(this.card.state === 'failed' ? 0.45 : 1);
                  Column({ space: 9 }) {
                    ForEach(this.windows, (window: UsageLimitsCardWindow) => {
                      Row({ space: 8 }) {
                        Text(formattedPlanPercent(window.percent, this.displayMode, window.reached)).fontSize(scaledFont(17, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink).width(48);
                        Text(usageLimitsWindowName(window.limit, this.language)).fontSize(scaledFont(14, this.textSizeIndex))
                          .fontColor(this.palette.ink2).layoutWeight(1);
                      }.width('100%').accessibilityGroup(true);
                    }, (window: UsageLimitsCardWindow): string => `${window.limit.window}:${window.percent}:${window.reached}:${this.displayMode}`);
                  }.layoutWeight(1);
                }.width('100%').padding({ top: 4, bottom: 4 });
              }
              Row({ space: 8 }) {
                Column({ space: 1 }) {
                  this.SectionTitle(usageLimitsText(this.language, 'Windows', '用量窗口'));
                  if (this.readLine().length > 0) {
                    Text(this.readLine()).fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.palette.ink3)
                      .margin({ left: this.subscriptionDates ? 16 : 0 })
                      .maxLines(this.subscriptionDates ? undefined : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                Row({ space: 2 }) {
                  Button(usageLimitsText(this.language, 'Used', '已用'), { type: ButtonType.Normal })
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.displayMode === 'used' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.displayMode === 'used' ? this.palette.ink : this.palette.ink3)
                    .backgroundColor(this.displayMode === 'used' ? this.palette.card : Color.Transparent)
                    .borderRadius(8)
                    .height(this.subscriptionDates ? scaledFont(26, this.textSizeIndex) : 26)
                    .padding({ left: 10, right: 10 })
                    .constraintSize({ minWidth: 48 })
                    .responseRegion(minTouchRegion(26))
                    .onClick((): void => this.onDisplayModeChange('used'));
                  Button(usageLimitsText(this.language, 'Left', '剩余'), { type: ButtonType.Normal })
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.displayMode === 'left' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.displayMode === 'left' ? this.palette.ink : this.palette.ink3)
                    .backgroundColor(this.displayMode === 'left' ? this.palette.card : Color.Transparent)
                    .borderRadius(8)
                    .height(this.subscriptionDates ? scaledFont(26, this.textSizeIndex) : 26)
                    .padding({ left: 10, right: 10 })
                    .constraintSize({ minWidth: 48 })
                    .responseRegion(minTouchRegion(26))
                    .onClick((): void => this.onDisplayModeChange('left'));
                }
                .padding(2)
                .borderRadius(10)
                .backgroundColor(this.palette.subtle);
              }.width('100%').alignItems(VerticalAlign.Center);
              if (this.subscriptionDates) {
                ForEach(usageLimitsGroups(this.card.limits, this.now), (group: UsageLimitsGroup) => {
                  if (group.scope) {
                    this.SectionTitle(usageLimitsText(this.language, `${group.scope} only`, `只算 ${group.scope} 的`));
                  }
                  this.WindowRows(group.windows);
                });
              } else {
                this.WindowRows(this.windows);
              }
            } else if (!this.subscriptionDates || (!this.card.loginRequired && this.card.balances.length === 0 && !this.card.limitsError)) {
              Text(this.subscriptionDates && (this.refreshing || this.card.state === 'reading') ?
                usageLimitsText(this.language, 'Reading…', '正在读取…') :
                this.card.state === 'failed' ? usageLimitsText(this.language, "Couldn't read the plan usage.", '无法读取计划用量。') :
                usageLimitsText(this.language, 'Not read yet', '尚未读取'))
                .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).padding(14);
            }
            this.Credits();
            this.Explanation();
            this.Computers();
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                Text(usageLimitsText(this.language, 'Usage on this account', '此账号的用量')).layoutWeight(1)
                  .fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink);
                if (this.today !== null) {
                  Text(usageLimitsText(
                    this.language,
                    `${formatCountForLanguage(this.today, this.language)} today`,
                    `今日 ${formatCountForLanguage(this.today, this.language)}`,
                  ))
                    .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
                }
                if (this.subscriptionDates) {
                  YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
                } else {
                  Text('›').fontSize(22).fontColor(this.palette.faint);
                }
              }.width('100%').padding(14);
            }.width('100%').backgroundColor(this.palette.card)
              .border({ width: this.subscriptionDates ? 1 : 0, color: this.palette.lineSubtle })
              .borderRadius(this.subscriptionDates ? 18 : 16)
              .onClick(() => { if (this.card) this.onOpenUsage(this.card.hostId, this.card.agentId); });
          }.width('100%').constraintSize({ maxWidth: 680 }).alignItems(HorizontalAlign.Start).padding({ left: 16, right: 16, top: 8, bottom: 32 });
        }.align(Alignment.Top).width('100%').layoutWeight(1);
      }
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
