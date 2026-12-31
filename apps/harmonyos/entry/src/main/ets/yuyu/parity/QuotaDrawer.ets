import { AgentMark } from '../../components/AgentMark';
import { TurnDots } from '../../components/TurnDots';
import { UsageLimitsAccountPage } from '../../components/UsageLimitsAccountPage';
import { UsageSubscriptionPanel } from '../../components/UsageSubscriptionPanel';
import { subscriptionWebsite } from '../../components/UsageSubscriptionRow';
import { YuyuIcon } from '../../components/YuyuIcon';
import { usageLimitsText } from '../../state/UsageLimitsFormat';
import { subscriptionCopy } from '../../state/UsageSubscriptionText';
import type { SaveSubscription } from '../../state/UsageSubscriptions';
import type { UsageLimitsCard } from '../../state/UsageLimitsModel';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { quotaArc } from './QuotaBoard';
import type { QuotaItem, RingArc } from './QuotaBoard';
import { QuotaRings } from './QuotaCard';
import { usageStyle } from './UsageStyle';
import type { UsageAgentLink } from './YuyuUsageModel';
import { usageWords } from './YuyuUsageText';

@Component
export struct QuotaDrawer {
  @Prop item: QuotaItem;
  @Prop palette: ThemePalette;
  @Prop step: number = 2;
  @Prop dark: boolean = false;
  @Prop language: string = 'en';
  @Prop now: number = 0;
  @Prop left: boolean = false;
  @Prop busy: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop readFailed: boolean = false;
  @Prop links: UsageAgentLink[] = [];
  @State private exact: boolean = false;
  onClose: () => void = () => {};
  onStats: () => void = () => {};
  onSettings: (host: string, agent: string) => void = () => {};
  onLink: (link: UsageAgentLink) => void = () => {};
  onAction: () => void = () => {};
  onRefresh: () => void = () => {};
  onSpend: (card: UsageLimitsCard) => void = () => {};
  onSave: SaveSubscription = async () => { throw new Error('Subscription unavailable'); };

  private font(size: number): number { return scaledFont(size, this.step); }
  private t(en: string, zh: string): string { return usageLimitsText(this.language, en, zh); }

  private failed(): boolean { return this.item.card.state === 'failed' || !!this.item.card.limitsError; }

  private windows(): RingArc[] {
    if (this.item.blocked || this.item.card.state === 'notYet' || this.item.card.state === 'reading') return [];
    const arcs: RingArc[] = [];
    for (const group of this.item.facts.groups) {
      for (const w of group.windows) {
        const name = group.name ? group.name + ' ' + w.name : w.name;
        arcs.push(quotaArc(w, name, this.left, this.now, this.language));
      }
    }
    return arcs;
  }

  private when(at?: number | null): string {
    if (!at) return '';
    const date = new Date(at);
    const day = date.toLocaleDateString(this.language, { month: 'short', day: 'numeric', weekday: 'short' });
    return day + ' ' + date.toLocaleTimeString(this.language, { hour: '2-digit', minute: '2-digit' });
  }

  private color(level: number): string {
    const style = usageStyle(this.dark);
    return level === 2 ? style.danger : level === 1 ? style.warning : this.palette.ink;
  }

  private noteColor(): string {
    if (this.item.facts.attention === 'login') return this.color(1);
    if (this.failed() || this.item.blocked || this.item.state === 'used') return this.color(2);
    return this.color(this.item.state === 'early' ? 1 : 0);
  }

  private action(): string {
    if (this.item.facts.attention === 'stopped') return subscriptionWebsite(this.item.card.agentId) ?
      this.t('Open website', '打开官网') : '';
    if (this.item.facts.attention === 'login') return this.t('Sign in again', '重新登录');
    if (this.failed()) return this.t('Retry', '重试');
    return '';
  }

  private settings(): void {
    const place = this.item.card.places.find(p => p.connected);
    if (place) this.onSettings(place.hostId, place.agentId);
  }

  @Builder
  private Header() {
    Row({ space: 9 }) {
      AgentMark({ agentId: this.item.card.agentId, agentName: this.item.facts.agent,
        isDark: this.dark, ink: this.palette.ink, markSize: 26 });
      Text(this.item.name).fontColor(this.palette.ink).fontSize(this.font(20)).fontWeight(600)
        .wordBreak(WordBreak.BREAK_ALL).flexShrink(1);
      if (this.item.tier) {
        Text(this.item.tier).fontSize(this.font(14)).fontColor(this.palette.ink3)
          .constraintSize({ maxWidth: '28%' });
      }
      Blank();
      Row() {
        YuyuIcon({ icon: 'close', iconSize: 19, tint: this.palette.ink2 });
      }.width(40).height(40).justifyContent(FlexAlign.Center).borderRadius(20)
        .backgroundColor(usageStyle(this.dark).rail).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(usageWords(this.language).close).onClick((): void => this.onClose());
    }.width('100%').padding({ bottom: 20 });
  }

  @Builder
  private Summary() {
    Row({ space: this.step > 4 ? 12 : 26 }) {
      QuotaRings({ arcs: this.item.arcs, diameter: 128, dark: this.dark, faint: this.palette.faint,
        empty: this.item.blocked || this.item.card.state === 'notYet' }).opacity(this.failed() ? 0.42 : 1);
      Column({ space: 6 }) {
        if (this.item.primary) {
          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.End }) {
            if (this.item.primary.usedUp) {
              Text(this.t('Used up', '已用完')).fontSize(this.font(25)).fontWeight(600)
                .fontColor(this.color(this.item.primary.level));
            } else {
              Text() {
                Span(String(this.item.primary.percent)).fontSize(this.font(46)).letterSpacing(usageTracking(this.font(46)));
                Span('%').fontSize(this.font(24)).letterSpacing(usageTracking(this.font(24)));
              }.fontFamily(usageNumberFont()).fontWeight(600).fontColor(this.color(this.item.primary.level));
            }
            Text(this.item.primary.name).fontSize(this.font(15)).fontColor(this.palette.ink3)
              .margin({ left: 7, bottom: 6 });
          }.width('100%').opacity(this.failed() ? 0.42 : 1);
        }
        if (this.item.note) {
          Text(this.item.note).fontColor(this.noteColor()).fontWeight(FontWeight.Medium).fontSize(this.font(15));
        }
        if (this.item.facts.attention === 'stopped') {
          Text(subscriptionCopy(this.item.card, this.now, this.language).heading)
            .fontSize(this.font(13)).fontColor(this.palette.ink3);
        } else if (this.failed() || this.item.primary?.at) {
          Text(this.failed() ? this.item.age : this.when(this.item.primary?.at))
            .fontSize(this.font(13)).fontColor(this.palette.ink3);
        }
        if (this.action()) {
          Text(this.action()).fontSize(this.font(13.5)).fontWeight(600).fontColor(this.palette.ink)
            .padding({ left: 15, right: 15, top: 6, bottom: 6 }).constraintSize({ minHeight: 34 })
            .backgroundColor(usageStyle(this.dark).rail).borderRadius(17).accessibilityRole(AccessibilityRoleType.BUTTON)
            .enabled(this.item.blocked || !this.busy).onClick((): void => this.onAction());
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').padding({ left: 10, right: 10, bottom: 22 });
  }

  @Builder
  private Windows() {
    Column() {
      ForEach(this.windows(), (arc: RingArc, i: number) => {
        if (i > 0) {
          Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
        }
        Row({ space: 8 }) {
          Text(arc.name).fontSize(this.font(15.5)).fontColor(this.palette.ink).flexShrink(1);
          Blank();
          Text(this.exact && arc.at ? this.when(arc.at) : arc.reset)
            .fontSize(this.font(14)).fontColor(this.palette.ink3).flexShrink(1).textAlign(TextAlign.End);
          Text(arc.usedUp ? this.t('Used up', '已用完') : arc.percent + '%').fontSize(this.font(16))
            .fontFamily(arc.usedUp ? 'sans-serif' : usageNumberFont()).fontWeight(600).textAlign(TextAlign.End)
            .letterSpacing(arc.usedUp ? 0 : usageTracking(this.font(16)))
            .constraintSize({ minWidth: 54 }).fontColor(this.color(arc.level));
        }.width('100%').constraintSize({ minHeight: 50 }).padding({ top: 7, bottom: 7 })
          .accessibilityGroup(true).accessibilityDescription(arc.reset + ' ' + this.when(arc.at));
      }, (arc: RingArc, i: number): string => i + JSON.stringify(arc) + this.language + this.dark);
    }.width('100%').padding({ left: 16, right: 16 }).backgroundColor(this.palette.card).borderRadius(20)
      .opacity(this.failed() ? 0.42 : 1).margin({ bottom: 12 }).onClick((): void => { this.exact = !this.exact; });
  }

  @Builder
  private Action(label: string, tap: () => void, read: boolean = false) {
    Row({ space: 8 }) {
      Text(label).fontSize(this.font(15.5)).fontColor(this.palette.ink).layoutWeight(1);
      if (read && this.busy) {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.reduceMotion });
      } else if (read && this.item.card.readAt) {
        Text(this.t('Last ', '上次 ') + new Date(this.item.card.readAt).toLocaleTimeString(this.language,
          { hour: '2-digit', minute: '2-digit' })).fontSize(this.font(13)).fontColor(this.palette.ink3);
      } else {
        YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 });
      }
    }.width('100%').constraintSize({ minHeight: 50 }).accessibilityGroup(true)
      .enabled(!read || !this.busy).onClick((): void => tap());
  }

  @Builder
  private Actions() {
    Column() {
      this.Action(this.t('View usage for this account', '看这个账号的用量'), this.onStats);
      if (!this.item.card.provider && this.item.card.places.some(p => p.connected)) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
        this.Action(this.t('Account settings', '账号设置'), (): void => this.settings());
      }
      ForEach(this.links, (link: UsageAgentLink) => {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
        this.Action((link.kind === 'signIn' ? usageWords(this.language).signIn : usageWords(this.language).verify) +
          ' · ' + link.hostName, (): void => this.onLink(link));
      }, (link: UsageAgentLink): string => JSON.stringify(link));
      if (this.item.card.places.some(p => p.connected)) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle);
        this.Action(this.t('Read again', '重新读一次'), this.onRefresh, true);
        if (this.readFailed && !this.failed()) {
          Text(usageWords(this.language).failed).fontSize(this.font(13)).fontColor(this.color(2)).margin({ bottom: 10 });
        }
      }
    }.width('100%').padding({ left: 16, right: 16 }).backgroundColor(this.palette.card).borderRadius(20);
  }

  build() {
    Column() {
      Row().width(36).height(5).backgroundColor(this.palette.faint).borderRadius(3).margin({ top: 7, bottom: 4 });
      Scroll() {
        Column() {
          this.Header();
          this.Summary();
          if (this.windows().length) {
            this.Windows();
          }
          UsageSubscriptionPanel({ card: this.item.card, language: this.language, palette: this.palette,
            textSizeIndex: this.step, now: this.now, refreshing: this.busy, drawer: true, remaining: this.item.remaining,
            onSwitch: (): void => this.settings(), onSave: this.onSave });
          UsageLimitsAccountPage({ drawer: true, drawerActions: (): void => this.Actions(), card: this.item.card, palette: this.palette,
            language: this.language, textSizeIndex: this.step, now: this.now, isDark: this.dark, subscriptionDates: true,
            displayMode: this.left ? 'left' : 'used', onOpenAgent: this.onSettings, onSpendReset: this.onSpend })
            .margin({ top: 12 });
        }.width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 16, right: 16, bottom: 36 });
      }.width('100%').layoutWeight(1).align(Alignment.Top);
    }.width('100%').height('100%').backgroundColor(this.palette.desk)
      .borderRadius({ topLeft: 32, topRight: 32 }).clip(true);
  }
}
