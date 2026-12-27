import { formattedPlanPercent, shownPlanPercent, usageLimitsScope, usageLimitsSpendable, usageLimitsWindows } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCardWindow, UsageLimitsPlace } from '../state/UsageLimitsModel';
import { usageLimitsBalanceExpiry, usageLimitsBalanceLabel, usageLimitsDate, usageLimitsDuration,
  usageLimitsMoney, usageLimitsReadAt, usageLimitsResetError, usageLimitsText,
  usageLimitsWindowName } from '../state/UsageLimitsFormat';
import { formatCountForLanguage } from '../state/LanguagePreferenceSync';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { UsageSubscriptionPanel } from './UsageSubscriptionPanel';
import type { SaveSubscription } from '../state/UsageSubscriptions';
import { PageTitleBar } from './PageTitleBar';
import { YuyuButton } from './YuyuControls';
import { UsageLimitsRings, usageLimitsColor } from './UsageLimitsRings';

@Component
export struct UsageLimitsAccountPage {
  @Prop @Watch('updateWindows') card: UsageLimitsCard | null = null;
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
    return [this.card?.provider ? '' : this.card?.places[0]?.harnessName ?? '', this.card?.email ?? '']
      .filter(part => part.length > 0).join(' · ');
  }

  private readLine(): string {
    if (this.card?.readAt === null || this.card?.readAt === undefined) return '';
    const date = usageLimitsReadAt(this.card.readAt, this.now, this.language);
    const host = this.card.places.find(place => place.hostId === this.card?.readOn);
    if (this.hostsCount > 1 && host) {
      return usageLimitsText(this.language, `Read ${date} on ${host.hostName}`, `${date} 由 ${host.hostName} 读取`);
    }
    return usageLimitsText(this.language, `Read ${date}`, `读取于 ${date}`);
  }

  private stoppedUsage(): string {
    const intro = usageLimitsText(this.language, 'Usage is unavailable while the plan is stopped.', '停了以后读不到额度。');
    const last = this.card?.readAt;
    if (last == null) return intro;
    const values = this.windows.map(item => usageLimitsWindowName(item.limit, this.language) + ' ' +
      formattedPlanPercent(item.percent, this.displayMode, item.reached)).join(' · ');
    const date = usageLimitsReadAt(last, this.now, this.language);
    return intro + ' ' + usageLimitsText(this.language, `Last read ${date}`, `上次读取于 ${date}`) + ' · ' + values;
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

  build() {
    Column() {
      PageTitleBar({ title: this.title || usageLimitsText(this.language, 'Plan limits', '套餐限额'),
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
            Row({ space: 12 }) {
              Text(this.accountLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
                .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
              YuyuButton({ text: this.refreshing ? usageLimitsText(this.language, 'Reading…', '正在读取…') :
                usageLimitsText(this.language, 'Read again', '重新读取'), compact: true, palette: this.palette,
                buttonStyle: 'subtle', textSizeIndex: this.textSizeIndex,
                enabledState: !this.refreshing && this.card.places.some(place => place.connected),
                onTap: () => this.onRefresh() }).width(116);
            }.width('100%');
            if (this.subscriptionDates && (this.card.subscription || this.card.loginRequired || this.card.limitsError)) {
              UsageSubscriptionPanel({ card: this.card, language: this.language, now: this.now, palette: this.palette,
                textSizeIndex: this.textSizeIndex, refreshing: this.refreshing, onRefresh: () => this.onRefresh(),
                onSave: this.onSaveSubscription });
            }
            if (this.subscriptionDates && this.card.subscription?.stoppedAt !== undefined) {
              Text(this.stoppedUsage()).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2)
                .padding(14).width('100%').backgroundColor(this.palette.card).borderRadius(16);
            } else if (this.windows.length > 0) {
              Row({ space: 18 }) {
                UsageLimitsRings({ windows: this.windows, palette: this.palette, ringSize: 128,
                  showRemaining: this.displayMode === 'left',
                  agentId: this.card.agentId, agentName: this.card.name, isDark: this.isDark })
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
              Row({ space: 8 }) {
                Column({ space: 1 }) {
                  Text(usageLimitsText(this.language, 'Windows', '用量窗口')).fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                  if (this.readLine().length > 0) {
                    Text(this.readLine()).fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.palette.ink3)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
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
                    .height(26)
                    .padding({ left: 10, right: 10 })
                    .onClick((): void => this.onDisplayModeChange('used'));
                  Button(usageLimitsText(this.language, 'Left', '剩余'), { type: ButtonType.Normal })
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(this.displayMode === 'left' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.displayMode === 'left' ? this.palette.ink : this.palette.ink3)
                    .backgroundColor(this.displayMode === 'left' ? this.palette.card : Color.Transparent)
                    .borderRadius(8)
                    .height(26)
                    .padding({ left: 10, right: 10 })
                    .onClick((): void => this.onDisplayModeChange('left'));
                }
                .padding(2)
                .borderRadius(10)
                .backgroundColor(this.palette.subtle);
              }.width('100%').alignItems(VerticalAlign.Center);
              Column() {
                ForEach(this.windows, (window: UsageLimitsCardWindow, index: number) => {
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
                  .padding({ left: usageLimitsScope(window.limit) !== null && this.windows.some(item => usageLimitsScope(item.limit) === null) ? 34 : 14,
                    right: 14, top: 12, bottom: 12 })
                  .border({ width: { top: index > 0 ? 0.5 : 0 }, color: this.palette.line }).accessibilityGroup(true);
                }, (window: UsageLimitsCardWindow): string => `${window.limit.window}:${window.percent}:${window.reached}:${this.displayMode}:${this.now}`);
              }.width('100%').backgroundColor(this.palette.card).borderRadius(16).clip(true);
            } else if (!this.subscriptionDates || this.card.balances.length === 0) {
              Text(this.subscriptionDates && (this.refreshing || this.card.state === 'reading') ?
                usageLimitsText(this.language, 'Reading…', '正在读取…') :
                this.card.state === 'failed' ? usageLimitsText(this.language, "Couldn't read the plan usage.", '无法读取计划用量。') :
                usageLimitsText(this.language, 'Not read yet', '尚未读取'))
                .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).padding(14);
            }
            if (this.card.balances.length > 0) {
              Text(usageLimitsText(this.language, 'Balance', '余额'))
                .fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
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
              Text(usageLimitsText(this.language, 'Rate-limit resets', '额度重置'))
                .fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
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
            Text(usageLimitsText(this.language, 'Used on', '用在'))
              .fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            Column() {
              ForEach(this.card.places, (place: UsageLimitsPlace, index: number) => {
                Row({ space: 11 }) {
                  Column({ space: 2 }) {
                    Text(place.hostName).fontSize(scaledFont(15.5, this.textSizeIndex)).fontColor(this.palette.ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(usageLimitsText(
                      this.language,
                      `as ${place.harnessName === place.agentName ? place.harnessName : `${place.harnessName} · ${place.agentName}`}`,
                      `作为 ${place.harnessName === place.agentName ? place.harnessName : `${place.harnessName} · ${place.agentName}`}`,
                    ))
                      .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start);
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
            }.width('100%').backgroundColor(this.palette.card).borderRadius(16).clip(true);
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
                Text('›').fontSize(22).fontColor(this.palette.faint);
              }.width('100%').padding(14);
            }.width('100%').backgroundColor(this.palette.card).borderRadius(16)
              .onClick(() => { if (this.card) this.onOpenUsage(this.card.hostId, this.card.agentId); });
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 16, right: 16, top: 8, bottom: 32 });
        }.align(Alignment.Top).width('100%').layoutWeight(1);
      }
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
