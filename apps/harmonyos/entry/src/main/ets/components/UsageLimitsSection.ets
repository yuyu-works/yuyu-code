import { usageAlias } from '../yuyu/parity/UsageNames';
import { i18n } from '@kit.LocalizationKit';
import { formattedPlanPercent, usageLimitsBalanceOnly, usageLimitsGroups, usageLimitsHeading, usageLimitsLeadTightest,
  usageLimitsScope, usageLimitsSpendable, usageLimitsWide } from '../state/UsageLimitsModel';
import type { UsageExternalCard, UsageLimitsWindow } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsAgent, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCardWindow, UsageLimitsGroup } from '../state/UsageLimitsModel';
import { externalQuotaNote, externalWindowValue, usageLimitsWindowName } from '../state/UsageLimitsFormat';
import { usageLimitsBalanceExpiry, usageLimitsBalanceLabel, usageLimitsBalanceSummary, usageLimitsBalanceTotals,
  usageLimitsDuration, usageLimitsHasBalanceExpiry, usageLimitsMoney, usageLimitsResetError,
  usageLimitsResetShort, usageLimitsShortName, usageLimitsText } from '../state/UsageLimitsFormat';
import type { ThemePalette } from '../theme/Palette';
import { usageNumberFont, usageTracking } from '../theme/UsageNumbers';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { UsageLimitsRings } from './UsageLimitsRings';
import { UsageSubscriptionRow } from './UsageSubscriptionRow';
import type { UsageLimitsPhase } from '../state/UsageLimitsFeed';
import { subscriptionRisk } from '../state/UsageSubscriptions';
import { usagePlanRead } from '../yuyu/parity/YuyuUsageText';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct UsageLimitsSection {
  @Prop external: UsageExternalCard[] = [];
  @Prop @Watch('updateRows') cards: UsageLimitsCard[] = [];
  @Prop subscriptionDates: boolean = false;
  @Prop phase: UsageLimitsPhase = 'empty';
  @Prop failedHosts: string[] = [];
  @Prop busy: boolean = false;
  @State private revision: number = 0;
  onRetry: () => void = () => {};
  @Prop unreported: UsageLimitsAgent[] = [];
  @Prop now: number = Date.now();
  @Prop palette: ThemePalette;
  @Prop language: string = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop displayMode: PlanLimitDisplayMode = 'used';
  onDisplayModeChange: (mode: PlanLimitDisplayMode) => void = () => {};
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};

  private updateRows(): void {
    // Rebind the row and tap target without putting account data in the rendering key.
    if (this.subscriptionDates) this.revision++;
  }

  private priority(card: UsageLimitsCard): number {
    const risk = subscriptionRisk(card, this.now);
    if (risk === 'stopped') return 0;
    if (risk === 'login') return 1;
    if (risk === 'soon') return 2;
    return usageLimitsLeadTightest(card.limits, this.now)?.reached === true ? 3 : 4;
  }

  private rows(attention: boolean): UsageLimitsCard[] {
    return this.cards.filter(card => (this.priority(card) < 3) === attention)
      .sort((a, b) => this.priority(a) - this.priority(b));
  }

  @Builder
  private Group(attention: boolean) {
    if (this.rows(attention).length > 0) {
      if (attention || this.rows(true).length > 0) {
        Text((attention ? usageLimitsText(this.language, 'Needs your attention', '要你处理') :
          usageLimitsText(this.language, 'Other accounts', '其余')) + '  ' + this.rows(attention).length)
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2).margin({ top: 6, left: 4 });
      }
      Column() {
        ForEach(this.rows(attention), (card: UsageLimitsCard, index: number) => {
          if (index > 0) {
            Divider().width('calc(100% - 28vp)').strokeWidth(0.5).color(this.palette.lineSubtle);
          }
          UsageSubscriptionRow({ card: card, heading: usageLimitsHeading(card, this.cards), now: this.now,
            palette: this.palette, language: this.language, textSizeIndex: this.textSizeIndex, isDark: this.isDark,
            displayMode: this.displayMode, onOpen: () => this.onOpenCard(card) });
        }, (_card: UsageLimitsCard, index: number): string => `${this.revision}/${index}`);
      }.width('100%').backgroundColor(this.palette.card).borderRadius(18).clip(true)
        .border({ width: 1, color: this.palette.lineSubtle });
    }
  }

  @Builder
  private SubscriptionList() {
    if (this.phase === 'reading' || (this.busy && this.cards.length === 0)) {
      Text(usageLimitsText(this.language, 'Reading…', '正在读取…'))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
    } else if (this.phase === 'failed') {
      Row({ space: 8 }) {
        Text(this.failedHosts.join(' · ') + ' · ' + usageLimitsText(this.language,
          'Couldn’t read plan usage.', '无法读取套餐限额。'))
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.dangerStrong).layoutWeight(1);
        Button(usageLimitsText(this.language, 'Try again', '重试')).fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.control).backgroundColor(this.palette.subtle).enabled(!this.busy)
          .onClick((): void => this.onRetry());
      }.width('100%');
    } else if (this.phase === 'offline') {
      Text(usageLimitsText(this.language, 'No computers online.', '电脑已离线。'))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2);
    }
    this.Group(true);
    this.Group(false);
    if (this.cards.some(card => card.subscription?.date?.source === 'estimated')) {
      Text(usageLimitsText(this.language,
        'Approximate dates are based on the start date. Check the provider’s website. Tap an account to edit.',
        '写「约」的日期是按开通日推算的，实际以官网为准。点开账号可以改。'))
        .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3).margin({ left: 4 });
    }
  }

  private cardRows(): UsageLimitsCard[][] {
    const wide = this.cards.filter(card => usageLimitsWide(card, this.now));
    const narrow = this.cards.filter(card => !usageLimitsWide(card, this.now));
    const rows = wide.map(card => [card]);
    for (let index = 0; index < narrow.length; index += 2) rows.push(narrow.slice(index, index + 2));
    return rows;
  }

  private readLine(): string {
    const latest = Math.max(...this.cards.map(card => card.readAt ?? -Infinity));
    if (!Number.isFinite(latest)) return '';
    const card = this.cards.find(item => item.readAt === latest);
    return card ? usagePlanRead(card, this.now, this.language, i18n.System.is24HourClock(), false) : '';
  }

  private unreportedLine(): string {
    const names = Array.from(new Set(this.unreported.map(agent => agent.name)));
    if (this.language === 'zh-CN') {
      const joined = names.join('、');
      return `${joined}${/[A-Za-z0-9]$/.test(joined) ? ' ' : ''}未报告额度。`;
    }
    const joined = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    return `${joined} ${names.length === 1 ? 'does' : 'do'} not report limits.`;
  }

  build() {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        Column({ space: 1 }) {
          Row({ space: 6 }) {
            Text(usageLimitsText(this.language, 'Plan limits', '套餐限额'))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3);
            if (this.cards.length + this.external.length > 0) {
              Text(`${this.cards.length + this.external.length}`).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
            }
          }
          if (this.readLine().length > 0) {
            Text(this.readLine()).fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3)
              .maxLines(this.subscriptionDates ? undefined : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
        if (this.cards.length + this.external.length > 0) {
          Row({ space: 2 }) {
            Button(usageLimitsText(this.language, 'Used', '已用'), { type: ButtonType.Normal })
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(this.displayMode === 'used' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.displayMode === 'used' ? this.palette.ink : this.palette.ink3)
              .backgroundColor(this.displayMode === 'used' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .height(this.subscriptionDates ? scaledFont(26, this.textSizeIndex) : 26)
              .padding({ left: 10, right: 10 })
              .onClick((): void => this.onDisplayModeChange('used'));
            Button(usageLimitsText(this.language, 'Left', '剩余'), { type: ButtonType.Normal })
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(this.displayMode === 'left' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.displayMode === 'left' ? this.palette.ink : this.palette.ink3)
              .backgroundColor(this.displayMode === 'left' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .height(this.subscriptionDates ? scaledFont(26, this.textSizeIndex) : 26)
              .padding({ left: 10, right: 10 })
              .onClick((): void => this.onDisplayModeChange('left'));
          }
          .padding(2)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);
        }
      }.width('100%').alignItems(VerticalAlign.Center).padding({ left: 4 });
      if (this.subscriptionDates && (this.phase !== 'empty' || this.cards.length > 0 || this.busy)) {
        this.SubscriptionList();
      } else if (this.cards.length + this.external.length === 0) {
        Text(usageLimitsText(this.language,
          'No agent has reported plan limits yet. Accounts signed in with a Claude or ChatGPT subscription show here.',
          '还没有智能体报告计划额度。使用 Claude 或 ChatGPT 订阅登录的账号会显示在这里。'))
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2).padding({ left: 4, right: 4 });
      } else {
        ForEach(this.cardRows(), (row: UsageLimitsCard[]) => {
          Row({ space: 10 }) {
            ForEach(row, (card: UsageLimitsCard) => {
              UsageLimitsCardView({ card: card, cards: this.cards, now: this.now,
                palette: this.palette, language: this.language, isDark: this.isDark, textSizeIndex: this.textSizeIndex,
                displayMode: this.displayMode,
                onOpenCard: (selected: UsageLimitsCard) => this.onOpenCard(selected),
                onSpendReset: (selected: UsageLimitsCard) => this.onSpendReset(selected) }).layoutWeight(1);
            }, (card: UsageLimitsCard): string => card.key);
            if (row.length === 1 && !usageLimitsWide(row[0], this.now)) {
              Blank().layoutWeight(1);
            }
          }.width('100%').alignItems(VerticalAlign.Top);
        }, (row: UsageLimitsCard[]): string => row.map(card => card.key).join('\u0000'));
      }
      ForEach(this.external, (card: UsageExternalCard) => {
        ExternalQuotaCardView({ card, cards: this.external, now: this.now, palette: this.palette,
          language: this.language, textSizeIndex: this.textSizeIndex, displayMode: this.displayMode })
      }, (card: UsageExternalCard): string => card.key)
      if (this.unreported.length > 0) {
        Text(this.unreportedLine()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
          .padding({ left: 4, right: 4, top: 4 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}

@Component
struct UsageLimitsCardView {
  @StorageProp('usageHideAccountNames') hidden: boolean = false;
  @Prop card: UsageLimitsCard;
  @Prop @Watch('updateCard') cards: UsageLimitsCard[] = [];
  @Prop now: number;
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop isDark: boolean;
  @Prop textSizeIndex: number;
  @Prop displayMode: PlanLimitDisplayMode = 'used';
  @State private contentWidth: number = 0;
  onOpenCard: (card: UsageLimitsCard) => void = () => {};
  onSpendReset: (card: UsageLimitsCard) => void = () => {};

  private updateCard(): void {
    // A stable ForEach item receives fresh readings through the reactive array prop.
    const current = this.cards.find(card => card.key === this.card.key);
    if (current) this.card = current;
  }

  private windows(): UsageLimitsCardWindow[] {
    const windows: UsageLimitsCardWindow[] = [];
    for (const group of usageLimitsGroups(this.card.limits, this.now)) windows.push(...group.windows);
    return windows;
  }

  private name(window: UsageLimitsCardWindow): string {
    if (!usageLimitsWide(this.card, this.now)) {
      return usageLimitsScope(window.limit) ?? usageLimitsShortName(window.limit, this.language);
    }
    return usageLimitsShortName(window.limit, this.language);
  }

  private window(id: string): UsageLimitsCardWindow | undefined {
    return this.windows().find(window => window.limit.window === id);
  }

  private groupWindows(scope: string): UsageLimitsCardWindow[] {
    return usageLimitsWide(this.card, this.now) ?
      usageLimitsGroups(this.card.limits, this.now).find(group => (group.scope ?? '') === scope)?.windows ?? [] : this.windows();
  }

  private groupIndex(scope: string): number {
    return usageLimitsGroups(this.card.limits, this.now).findIndex(group => (group.scope ?? '') === scope);
  }

  private resetLine(id: string): string {
    const window = this.window(id);
    const reset = window?.limit.resetsAt ?? 0;
    if (reset <= this.now) return '';
    return window?.reached ? usageLimitsDuration(reset - this.now, this.language).replace(/ /g, '') :
      usageLimitsResetShort(reset, this.now, this.language);
  }

  private windowName(id: string): string {
    const window = this.window(id);
    return window ? this.name(window) : '';
  }

  private percent(id: string): string {
    const window = this.window(id);
    return formattedPlanPercent(window?.percent ?? 0, this.displayMode, window?.reached === true);
  }

  private ringWidth(): number {
    const width = usageLimitsWide(this.card, this.now) ? this.contentWidth / 2 - 10 : this.contentWidth;
    return width < 160 ? 40 : 44;
  }

  @Builder
  WindowGroup(scope: string) {
    Row({ space: 8 }) {
      UsageLimitsRings({
        windows: this.groupWindows(scope),
        palette: this.palette,
        ringSize: this.ringWidth(),
        showRemaining: this.displayMode === 'left',
      });
      Column({ space: 4 }) {
        if (this.groupWindows(scope).length === 1) {
          ForEach(this.groupWindows(scope).map((window: UsageLimitsCardWindow): string => window.limit.window), (id: string) => {
            Column({ space: 2 }) {
              Row({ space: 4 }) {
                Text(this.windowName(id)).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
                  .maxLines(1).flexShrink(0);
                Text(this.percent(id)).fontSize(scaledFont(13.5, this.textSizeIndex)).fontFamily(usageNumberFont())
                  .letterSpacing(usageTracking(scaledFont(13.5, this.textSizeIndex)))
                  .fontWeight(600).fontColor(this.window(id)?.reached ? this.palette.dangerStrong : this.palette.ink)
                  .maxLines(1).flexShrink(0);
              }.width('100%').alignItems(VerticalAlign.Center);
              if (this.resetLine(id)) {
                Text(this.resetLine(id)).fontSize(scaledFont(11.5, this.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
                  .minFontSize(scaledFont(9.5, this.textSizeIndex)).maxFontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }.width('100%').alignItems(HorizontalAlign.Start).accessibilityGroup(true)
              .accessibilityText(`${this.windowName(id)} ${this.percent(id)} ${this.resetLine(id)}`);
          }, (id: string): string => id);
        } else {
          ForEach(this.groupWindows(scope).map((window: UsageLimitsCardWindow): string => window.limit.window), (id: string) => {
            Row({ space: 3 }) {
              Text(this.windowName(id)).fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3)
                .maxLines(1).flexShrink(0);
              Text(this.percent(id)).fontSize(scaledFont(12, this.textSizeIndex)).fontFamily(usageNumberFont())
                .letterSpacing(usageTracking(scaledFont(12, this.textSizeIndex)))
                .fontWeight(600).fontColor(this.window(id)?.reached ? this.palette.dangerStrong : this.palette.ink)
                .textAlign(TextAlign.End).maxLines(1).flexShrink(0);
              if (this.resetLine(id)) {
                Text(this.resetLine(id)).fontSize(scaledFont(10.5, this.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
                  .minFontSize(scaledFont(8.5, this.textSizeIndex)).maxFontSize(scaledFont(10.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
              }
            }.width('100%').alignItems(VerticalAlign.Center).accessibilityGroup(true)
              .accessibilityText(`${this.windowName(id)} ${this.percent(id)} ${this.resetLine(id)}`);
          }, (id: string): string => id);
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').alignItems(VerticalAlign.Center);
  }

  build() {
    Column() {
      Column({ space: 10 }) {
        Row({ space: 6 }) {
          AgentBubble({ agentId: this.card.agentId, agentName: this.hidden ? usageAlias(this.card) : this.card.name, bubbleColor: this.palette.subtle,
            bubbleSize: 22, isDark: this.isDark, ink: this.palette.ink });
          Text(this.hidden ? usageAlias(this.card) : usageLimitsHeading(this.card, this.cards)).fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          if (this.card.state === 'failed') {
            YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
          }
          if (this.card.tier !== null) {
            Text(this.card.tier).fontSize(scaledFont(11.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: '42%' }).padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .backgroundColor(this.palette.subtle).borderRadius(7);
          }
        }.width('100%').alignItems(VerticalAlign.Center);
        if (usageLimitsWide(this.card, this.now)) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(usageLimitsGroups(this.card.limits, this.now).map((group: UsageLimitsGroup): string => group.scope ?? ''),
              (scope: string) => {
                Column({ space: 5 }) {
                  Text(scope || usageLimitsText(this.language, 'All models', '所有模型'))
                    .fontSize(scaledFont(12.5, this.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  this.WindowGroup(scope);
                }.width('50%').alignItems(HorizontalAlign.Start)
                  .padding({ left: this.groupIndex(scope) % 2 === 1 ? 10 : 0, right: this.groupIndex(scope) % 2 === 0 ? 10 : 0, bottom: 3 })
                  .border({ width: { left: this.groupIndex(scope) % 2 === 1 ? 0.5 : 0 }, color: this.palette.line });
              }, (scope: string): string => scope);
          }.width('100%');
        } else if (this.windows().length > 0) {
          this.WindowGroup('');
        } else if (usageLimitsBalanceOnly(this.card)) {
          if (usageLimitsHasBalanceExpiry(this.card.balances)) {
            ForEach(this.card.balances, (balance: UsageLimitsBalance, index: number) => {
              Column({ space: 2 }) {
                if (this.card.balances.length > 1 && balance.label.length > 0) {
                  Text(usageLimitsBalanceLabel(balance.label, this.language))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                Text(usageLimitsMoney(balance, this.language))
                  .fontSize(scaledFont(index === 0 ? 20 : 14, this.textSizeIndex))
                  .fontFamily(usageNumberFont()).letterSpacing(usageTracking(scaledFont(index === 0 ? 20 : 14, this.textSizeIndex)))
                  .fontWeight(600).fontColor(this.palette.ink);
                if (usageLimitsBalanceExpiry(balance, this.now, this.language) !== null) {
                  Text(usageLimitsBalanceExpiry(balance, this.now, this.language) ?? '')
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }.width('100%').alignItems(HorizontalAlign.Start);
            }, (balance: UsageLimitsBalance, index: number): string => `${index}:${balance.label}:${balance.amount}:${balance.currency}:${balance.qualifiedSymbol ?? ''}:${balance.expiresAt ?? ''}:${this.language}`);
          } else {
            ForEach(usageLimitsBalanceTotals(this.card.balances), (balance: UsageLimitsBalance, index: number) => {
              Text(usageLimitsMoney(balance, this.language)).fontSize(scaledFont(index === 0 ? 22 : 12, this.textSizeIndex))
                .fontFamily(usageNumberFont()).letterSpacing(usageTracking(scaledFont(index === 0 ? 22 : 12, this.textSizeIndex)))
                .fontWeight(600).fontColor(this.palette.ink);
            });
          }
        } else {
          Row({ space: 7 }) {
            if (this.card.state === 'reading') {
              TurnDots({ phase: 'fetch', color: this.palette.ink3, dotGridSize: 20 });
            } else {
              UsageLimitsRings({ palette: this.palette, ringSize: 34 });
            }
            Text(this.card.state === 'failed' ? usageLimitsText(this.language, "Couldn't read plan usage.", '无法读取计划用量。') :
              this.card.state === 'reading' ? usageLimitsText(this.language, 'Reading…', '正在读取…') :
              usageLimitsText(this.language, 'Not read yet', '尚未读取'))
              .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3).layoutWeight(1);
          }.width('100%');
        }
        if (this.card.resets?.error) {
          Text(usageLimitsResetError(this.card.resets.error, this.language))
            .fontSize(scaledFont(11, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding({ left: 12, right: 12, top: 12, bottom: 11 })
      .onAreaChange((_old: Area, area: Area): void => { this.contentWidth = Number(area.width) - 24; })
      .accessibilityDescription(usageLimitsBalanceOnly(this.card) ? '' : usageLimitsText(this.language, 'Open account details', '打开账号详情'))
      .onClick(() => { if (!usageLimitsBalanceOnly(this.card)) this.onOpenCard(this.card); });
      if ((this.card.limits.length > 0 && this.card.balances.length > 0) || (this.card.resets?.count ?? 0) > 0) {
        Row({ space: 4 }) {
          if (this.card.limits.length > 0 && this.card.balances.length > 0) {
            Text(usageLimitsHasBalanceExpiry(this.card.balances)
              ? this.card.balances.map((balance: UsageLimitsBalance): string =>
                (this.card.balances.length > 1 && balance.label.length > 0 ? `${usageLimitsBalanceLabel(balance.label, this.language)} ` : '')
                + usageLimitsBalanceSummary(balance, this.now, this.language)).join(' · ')
              : usageLimitsBalanceTotals(this.card.balances).map((balance: UsageLimitsBalance) => usageLimitsMoney(balance, this.language)).join(' · '))
              .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
              .maxLines(usageLimitsHasBalanceExpiry(this.card.balances) ? 2 : 1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          }
          if ((this.card.resets?.count ?? 0) > 0) {
            YuyuIcon({ icon: 'refresh', iconSize: 11, tint: this.palette.ink3 });
            Text(usageLimitsText(this.language, `${this.card.resets?.count ?? 0} resets`, `${this.card.resets?.count ?? 0} 次重置`))
              .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink2)
              .minFontSize(scaledFont(10, this.textSizeIndex)).maxFontSize(scaledFont(12, this.textSizeIndex))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
            Blank().layoutWeight(1);
            if (usageLimitsSpendable(this.card.resets, this.now)) {
              Button({ type: ButtonType.Capsule }) {
                Text(usageLimitsText(this.language, 'Use one', '使用一次'))
                  .fontSize(scaledFont(11.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk).maxLines(1);
              }
              .constraintSize({ minHeight: 34, minWidth: 48 }).padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor(this.palette.primaryBg).flexShrink(0)
              .responseRegion(minTouchRegion(34))
              .onClick(() => this.onSpendReset(this.card));
            }
          }
        }.width('100%').alignItems(VerticalAlign.Center).constraintSize({ minHeight: 38 }).backgroundColor(this.palette.hover)
          .border({ width: { top: 0.5 }, color: this.palette.line })
          .padding({ left: 12, right: 10, top: 6, bottom: 6 });
      }
    }.width('100%').borderRadius(18).clip(true).backgroundColor(this.palette.card)
      .border({ width: 1, color: this.palette.lineSubtle });
  }
}

@Component
struct ExternalQuotaCardView {
  @Prop card: UsageExternalCard;
  @Prop @Watch('updateCard') cards: UsageExternalCard[] = [];
  @Prop palette: ThemePalette;
  @Prop now: number;
  @Prop language: string;
  @Prop textSizeIndex: number;
  @Prop displayMode: PlanLimitDisplayMode;

  private updateCard(): void {
    const current = this.cards.find(item => item.key === this.card.key);
    if (current) this.card = current;
  }

  private title(): string {
    const pool = this.card.pooled;
    const count = pool === null ? '' : usageLimitsText(this.language, ' · ' + pool + ' accounts', ' · ' + pool + ' 个账号');
    return this.card.title + (this.card.tier ? ' · ' + this.card.tier : '') + count +
      (this.card.twin ? ' · ' + this.card.hostName : '');
  }

  private windowLine(item: UsageLimitsWindow): string {
    const name = usageLimitsWindowName(item, this.language);
    if (item.resetsAt == null) return name;
    return name + ' · ' + (item.resetsAt <= this.now ? usageLimitsText(this.language, 'Expired', '已过期') :
      usageLimitsResetShort(item.resetsAt, this.now, this.language));
  }

  build() {
    Column({ space: 7 }) {
      Text(this.title()).fontSize(scaledFont(14, this.textSizeIndex)).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink).width('100%')
      if (this.card.sourceTitle !== this.card.title) {
        Text(this.card.sourceTitle).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3)
      }
      ForEach(this.card.limits, (item: UsageLimitsWindow) => {
        Row({ space: 8 }) {
          Text(this.windowLine(item)).fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink2).layoutWeight(1)
          Text(externalWindowValue(item, this.displayMode)).fontSize(scaledFont(14, this.textSizeIndex))
            .fontFamily(usageNumberFont()).fontWeight(600).letterSpacing(usageTracking(scaledFont(14, this.textSizeIndex)))
            .fontColor(this.palette.ink)
        }.width('100%')
      })
      ForEach(this.card.balances, (balance: UsageLimitsBalance) => {
        Text() {
          if (balance.label) {
            Span(usageLimitsBalanceLabel(balance.label, this.language) + ' · ');
          }
          Span(usageLimitsMoney(balance, this.language)).fontFamily(usageNumberFont()).fontWeight(600)
            .letterSpacing(usageTracking(scaledFont(14, this.textSizeIndex)));
          if (usageLimitsBalanceExpiry(balance, this.now, this.language) !== null) {
            Span(' · ' + usageLimitsBalanceExpiry(balance, this.now, this.language));
          }
        }.fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink).width('100%')
      })
      if (externalQuotaNote(this.card, this.now, this.language)) {
        Text(externalQuotaNote(this.card, this.now, this.language))
          .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(18)
      .backgroundColor(this.palette.card).border({ width: 1, color: this.palette.lineSubtle })
  }
}
