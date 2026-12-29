import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import { formattedPlanPercent, usageLimitsGroups } from '../state/UsageLimitsModel';
import type { PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCardWindow, UsageLimitsGroup } from '../state/UsageLimitsModel';
import { usageLimitsBalanceLabel, usageLimitsBalanceSummary, usageLimitsResetError, usageLimitsResetShort,
  usageLimitsShortName, usageLimitsText } from '../state/UsageLimitsFormat';
import { limitsErrorText, subscriptionCopy, subscriptionNote } from '../state/UsageSubscriptionText';
import { subscriptionRisk } from '../state/UsageSubscriptions';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { UsageLimitsRings } from './UsageLimitsRings';
import { YuyuIcon } from './YuyuIcon';

export function subscriptionWebsite(agentId: string): string {
  const harness = agentId.split('~')[0];
  if (harness === 'claude-code') return 'https://claude.ai/settings/billing';
  if (harness === 'codex') return 'https://chatgpt.com/#settings/Billing';
  return '';
}

export function openSubscriptionWebsite(context: common.UIAbilityContext, agentId: string, language: string): void {
  const url = subscriptionWebsite(agentId);
  if (url) openGuardedExternalLink(context, url, language, { appLinkingOnly: false });
}

@Component
export struct SubscriptionAction {
  @Prop label: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;
  @Prop available: boolean = true;
  @Prop websiteFor: string = '';
  @Prop language: string = 'en';
  onTap: () => void = () => {};

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 4 }) {
        Text(this.label).fontSize(scaledFont(13.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).flexShrink(1);
        if (this.websiteFor) {
          YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink });
        }
      }.padding({ left: 11, right: 11 }).constraintSize({ minHeight: 32 });
    }.backgroundColor(this.palette.card).padding(0).enabled(this.available)
      .border({ width: 0.5, color: this.palette.lineStrong }).borderRadius(8)
      .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
      .responseRegion({ x: 0, y: -8, width: '100%', height: 48 })
      .onClick((): void => {
        if (this.websiteFor) {
          openSubscriptionWebsite(this.getUIContext().getHostContext() as common.UIAbilityContext,
            this.websiteFor, this.language);
        } else {
          this.onTap();
        }
      });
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
    const names = Array.from(new Set(this.card.places.map(place => place.hostName)));
    if (this.card.signInLabel) names.unshift(this.card.signInLabel);
    return names.join(' · ');
  }

  @State private narrow: boolean = false;

  private inactive(): boolean {
    return this.card.loginRequired === true || this.card.subscription?.stoppedAt !== undefined;
  }

  private ringWindows(): UsageLimitsCardWindow[] {
    if (this.inactive()) return [];
    return usageLimitsGroups(this.card.limits, this.now)[0]?.windows.slice(0, 2) ?? [];
  }

  private stacked(): boolean {
    return this.narrow || this.textSizeIndex >= 5;
  }

  private reset(item: UsageLimitsCardWindow): string {
    const at = item.limit.resetsAt ?? 0;
    return at > this.now ? usageLimitsResetShort(at, this.now, this.language) : '';
  }

  private balances(): string {
    return this.card.balances.map((balance: UsageLimitsBalance): string =>
      usageLimitsBalanceLabel(balance.label, this.language) + ' ' + usageLimitsBalanceSummary(balance, this.now, this.language))
      .join(' · ');
  }

  @Builder
  private Identity() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      Text(this.heading).fontSize(scaledFont(15.5, this.textSizeIndex)).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink).margin({ right: 6 }).constraintSize({ minHeight: 21 });
      if (this.card.tier) {
        Text(this.card.tier).fontSize(scaledFont(11, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
          .padding({ left: 6, right: 6, top: 1, bottom: 1 }).borderRadius(6);
      }
      if (!this.inactive() && this.card.state === 'failed') {
        YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
      }
    }.width('100%');
    Text(this.hosts()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
      .constraintSize({ minHeight: 18 });
  }

  @Builder
  private Due() {
    Column() {
      if (subscriptionRisk(this.card, this.now) !== 'other') {
        Text(subscriptionCopy(this.card, this.now, this.language).title)
          .fontSize(scaledFont(12, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.danger : this.palette.att)
          .backgroundColor(this.card.subscription?.stoppedAt !== undefined ? this.palette.dangerTint : this.palette.attTint)
          .padding({ left: 8, right: 8 }).constraintSize({ minHeight: 20 }).borderRadius(7);
      } else {
        Text(subscriptionCopy(this.card, this.now, this.language).title)
          .fontSize(scaledFont(13.5, this.textSizeIndex)).constraintSize({ minHeight: 21 })
          .fontColor(this.card.subscription?.date ? this.palette.ink : this.palette.control);
      }
      if (subscriptionCopy(this.card, this.now, this.language).detail) {
        Text(subscriptionCopy(this.card, this.now, this.language).detail)
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3)
          .constraintSize({ minHeight: 18 }).textAlign(this.stacked() ? TextAlign.Start : TextAlign.End);
      }
    }.alignItems(this.stacked() ? HorizontalAlign.Start : HorizontalAlign.End)
      .constraintSize({ maxWidth: this.stacked() ? '100%' : '53%' });
  }

  @Builder
  private Windows() {
    ForEach(usageLimitsGroups(this.card.limits, this.now), (group: UsageLimitsGroup, index: number) => {
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
        if (group.scope) {
          Text(group.scope).fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink2)
            .margin({ right: 14 });
        }
        ForEach(group.windows, (item: UsageLimitsCardWindow) => {
          Text() {
            Span(usageLimitsShortName(item.limit, this.language) + ' ').fontColor(this.palette.ink3);
            Span(formattedPlanPercent(item.percent, this.displayMode, item.reached)).fontWeight(600)
              .fontColor(item.level === 'bad' ? this.palette.limitBad :
                item.level === 'warn' ? this.palette.limitWarn : this.palette.ink);
            if (index === 0 && this.reset(item)) {
              Span(' ' + this.reset(item)).fontColor(this.palette.ink3);
            }
          }.fontSize(scaledFont(12.5, this.textSizeIndex)).constraintSize({ minHeight: 18 }).margin({ right: 14 });
        });
      }.width('100%').margin({ top: 4 });
    });
  }

  @Builder
  private Message() {
    Text(subscriptionNote(this.card, this.now, this.language)).fontSize(scaledFont(13.5, this.textSizeIndex))
      .fontColor(this.palette.ink2).accessibilityLevel('no').onClick((): void => this.onOpen());
  }

  @Builder
  private Website() {
    if (subscriptionRisk(this.card, this.now) !== 'login' && subscriptionWebsite(this.card.agentId)) {
      SubscriptionAction({ label: usageLimitsText(this.language, 'Open website', '打开官网'),
        websiteFor: this.card.agentId, language: this.language, palette: this.palette, textSizeIndex: this.textSizeIndex });
    }
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        UsageLimitsRings({ windows: this.ringWindows(), subscriptionDates: true,
          palette: this.palette, ringSize: 44, showRemaining: this.displayMode === 'left',
          agentId: this.card.agentId, agentName: this.card.name, isDark: this.isDark })
          .grayscale(this.inactive() ? 1 : 0).opacity(this.inactive() ? 0.6 : this.card.state === 'failed' ? 0.45 : 1);
        Column() {
          Row({ space: 4 }) {
            Column() {
              this.Identity();
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            if (!this.stacked() && (this.card.subscription || this.card.loginRequired)) {
              this.Due();
            }
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint }).margin({ top: 3 });
          }.width('100%').alignItems(VerticalAlign.Top);
          if (this.stacked() && (this.card.subscription || this.card.loginRequired)) {
            this.Due();
          }
          if (!this.inactive()) {
            this.Windows();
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
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      }.width('100%').alignItems(VerticalAlign.Top).accessibilityGroup(true)
        .accessibilityDescription(subscriptionNote(this.card, this.now, this.language) +
          usageLimitsText(this.language, ' Open account details', '打开账号详情'))
        .onClick((): void => this.onOpen());
      // Keep the website outside both the tap target and the accessibility group.
      if (subscriptionRisk(this.card, this.now) !== 'other') {
        if (this.stacked()) {
          Column({ space: 6 }) {
            this.Message();
            this.Website();
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 56, top: 6 });
        } else {
          Row({ space: 10 }) {
            Column() {
              this.Message();
            }.layoutWeight(1).alignItems(HorizontalAlign.Start);
            this.Website();
          }.width('100%').padding({ left: 56, top: 6 });
        }
      }
    }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 13 })
      .onAreaChange((_old: Area, area: Area): void => { this.narrow = Number(area.width) < 330; });
  }
}
