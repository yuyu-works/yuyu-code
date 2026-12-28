import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import { formattedPlanPercent, usageLimitsWindows } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCardWindow } from '../state/UsageLimitsModel';
import { usageLimitsBalanceLabel, usageLimitsBalanceSummary, usageLimitsResetError, usageLimitsResetShort,
  usageLimitsShortName, usageLimitsText } from '../state/UsageLimitsFormat';
import { limitsErrorText, subscriptionBadge, subscriptionDayLine, subscriptionNote } from '../state/UsageSubscriptionText';
import { subscriptionRisk } from '../state/UsageSubscriptions';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { UsageLimitsRings } from './UsageLimitsRings';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct SubscriptionWebsite {
  @Prop agentId: string;
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  build() {
    if (this.agentId.split('~')[0] === 'claude-code') {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 4 }) {
          Text(usageLimitsText(this.language, 'Open website', '打开官网'))
            .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.control);
          YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.control });
        }.padding({ left: 10, right: 10, top: 8, bottom: 8 });
      }.constraintSize({ minHeight: 44 }).backgroundColor(this.palette.subtle).borderRadius(12)
        .onClick((): void => {
          const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
          openGuardedExternalLink(context, 'https://claude.ai/settings/billing', this.language, { appLinkingOnly: false });
        });
    }
  }
}

@Component
export struct UsageSubscriptionRow {
  @Prop card: UsageLimitsCard;
  @Prop heading: string;
  @Prop now: number;
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop isDark: boolean;
  @Prop textSizeIndex: number;
  @Prop displayMode: PlanLimitDisplayMode;
  onOpen: () => void = () => {};

  private hosts(): string {
    return Array.from(new Set(this.card.places.map(place => place.hostName))).join(' · ');
  }

  private windows(): UsageLimitsCardWindow[] {
    return usageLimitsWindows(this.card.limits, this.now);
  }

  private windowLine(item: UsageLimitsCardWindow): string {
    const reset = item.limit.resetsAt ?? 0;
    const clock = reset > this.now ? ' · ' + usageLimitsResetShort(reset, this.now, this.language) : '';
    return usageLimitsShortName(item.limit, this.language) + ' ' +
      formattedPlanPercent(item.percent, this.displayMode, item.reached) + clock;
  }

  private balances(): string {
    return this.card.balances.map((balance: UsageLimitsBalance): string =>
      usageLimitsBalanceLabel(balance.label, this.language) + ' ' + usageLimitsBalanceSummary(balance, this.now, this.language))
      .join(' · ');
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        UsageLimitsRings({ windows: this.windows(), palette: this.palette, ringSize: 44,
          showRemaining: this.displayMode === 'left', agentId: this.card.agentId, agentName: this.card.name,
          isDark: this.isDark }).opacity(this.card.state === 'failed' ? 0.45 : 1);
        Column({ space: 5 }) {
          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
            Text(this.heading).fontSize(scaledFont(15.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).margin({ right: 6 });
            if (this.card.tier) {
              Text(this.card.tier).fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink2)
                .backgroundColor(this.palette.subtle).padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(7);
            }
            if (this.card.state === 'failed') {
              YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
            }
            if (subscriptionRisk(this.card, this.now) !== 'other') {
              Text(subscriptionBadge(this.card, this.now, this.language)).fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.dangerStrong : this.palette.warning)
                .backgroundColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.dangerTint : this.palette.warningTint)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 }).borderRadius(7).margin({ left: 4 });
            }
          }.width('100%');
          Text(this.hosts()).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
          if (this.card.subscription) {
            Text(subscriptionDayLine(this.card, this.now, this.language))
              .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink);
          }
          if (this.windows().length) {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.windows(), (item: UsageLimitsCardWindow) => {
                Text(this.windowLine(item)).fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(item.reached ? this.palette.dangerStrong : this.palette.ink2).margin({ right: 10 });
              });
            }.width('100%');
          }
          if (this.card.balances.length > 0) {
            Text(this.balances()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
          }
          if ((this.card.resets?.count ?? 0) > 0) {
            Text(usageLimitsText(this.language, `${this.card.resets?.count} resets`, `${this.card.resets?.count} 次重置`))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
          }
          if (this.card.resets?.error) {
            Text(usageLimitsResetError(this.card.resets.error, this.language))
              .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
          }
          if (this.card.state === 'failed') {
            Text(limitsErrorText(this.card, this.language)).fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.dangerStrong);
          } else if (this.card.state === 'reading' || this.card.state === 'notYet') {
            Text(this.card.state === 'reading' ? usageLimitsText(this.language, 'Reading…', '正在读取…') :
              usageLimitsText(this.language, 'Not read yet', '尚未读取'))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
          }
          if (subscriptionRisk(this.card, this.now) !== 'other') {
            Text(subscriptionNote(this.card, this.now, this.language)).fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        Text('›').fontSize(20).fontColor(this.palette.faint);
      }.width('100%').alignItems(VerticalAlign.Top).accessibilityGroup(true)
        .accessibilityDescription(usageLimitsText(this.language, 'Open account details', '打开账号详情'))
        .onClick((): void => this.onOpen());
      if (this.card.subscription && (subscriptionRisk(this.card, this.now) === 'stopped' ||
        subscriptionRisk(this.card, this.now) === 'soon')) {
        SubscriptionWebsite({ agentId: this.card.agentId, language: this.language, palette: this.palette,
          textSizeIndex: this.textSizeIndex });
      }
    }.width('100%').padding(14).alignItems(HorizontalAlign.End);
  }
}
