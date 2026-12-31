import { AgentMark } from '../../components/AgentMark';
import { SubscriptionAction, subscriptionWebsite } from '../../components/UsageSubscriptionRow';
import { usageLimitsText } from '../../state/UsageLimitsFormat';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import type { QuotaItem, RingArc } from './QuotaBoard';
import { usageStyle } from './UsageStyle';

@Component
export struct QuotaRings {
  @Prop @Watch('draw') arcs: RingArc[] = [];
  @Prop @Watch('draw') diameter: number = 62;
  @Prop @Watch('draw') dark: boolean = false;
  @Prop @Watch('draw') empty: boolean = false;
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  private arc(radius: number, share: number, alpha: number): void {
    if (share <= 0) return;
    const c = this.context;
    c.beginPath();
    c.globalAlpha = alpha;
    c.arc(this.diameter / 2, this.diameter / 2, radius, -Math.PI / 2, Math.PI * (2 * share - 0.5));
    c.stroke();
  }

  private draw(): void {
    if (!this.ready) return;
    const c = this.context;
    c.clearRect(0, 0, this.diameter, this.diameter);
    const width = this.diameter >= 100 ? 8 : this.diameter <= 54 ? 4 : 5;
    c.lineWidth = width;
    c.lineCap = 'round';
    if (!this.arcs.length) {
      c.strokeStyle = usageStyle(this.dark).gray;
      c.lineWidth = this.empty ? 1.5 : width;
      if (this.empty) c.setLineDash([3, 4]);
      this.arc((this.diameter - width) / 2, 1, 1);
      c.setLineDash([]);
    }
    for (let i = 0; i < this.arcs.length; i++) {
      const arc = this.arcs[i];
      const radius = (this.diameter - width) / 2 - i * (width + 2);
      c.strokeStyle = usageStyle(this.dark).rings[arc.level];
      this.arc(radius, 1, this.dark ? 0.24 : 0.16);
      this.arc(radius, arc.elapsed, this.dark ? 0.26 : 0.20);
      this.arc(radius, arc.percent / 100, 1);
    }
  }

  build() {
    Canvas(this.context).width(this.diameter).height(this.diameter).onReady((): void => { this.ready = true; this.draw(); });
  }
}

@Component
export struct QuotaCard {
  @Prop item: QuotaItem;
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop step: number = 2;
  @Prop language: string = 'en';
  @Prop wide: boolean = false;
  @Prop large: boolean = false;
  @Prop narrow: boolean = false;
  @Prop online: boolean = false;
  @Prop compact: boolean = false;
  onOpen: () => void = () => {};
  onRetry: () => void = () => {};

  private t(en: string, zh: string): string { return usageLimitsText(this.language, en, zh); }
  private font(n: number): number { return scaledFont(n, this.step); }
  private diameter(): number { return this.compact ? 44 : this.large && this.step < 5 ? 104 : this.narrow ? 54 : 62; }
  private tier(): string { return this.item.card.tier ?? this.item.card.plan ?? ''; }
  private bottom(): string {
    return [this.wide ? '' : this.tier(), this.item.date].filter(s => !!s).join(' · ');
  }
  private failed(): boolean { return this.item.card.state === 'failed' || !!this.item.card.limitsError; }
  private noteColor(): string {
    if (this.item.facts.attention === 'login') return usageStyle(this.dark).warning;
    if (this.failed() || this.item.blocked || this.item.state === 'used') return this.palette.dangerStrong;
    return this.item.state === 'early' ? usageStyle(this.dark).warning : this.palette.ink2;
  }

  @Builder
  private Name() {
    Row({ space: 5 }) {
      AgentMark({ agentId: this.item.card.agentId, agentName: this.item.facts.agent, isDark: this.dark,
        ink: this.palette.ink, markSize: 18 }).opacity(this.item.blocked ? 0.4 : 1);
      Text(this.item.name).fontColor(this.palette.ink).fontSize(this.font(14)).fontWeight(FontWeight.Medium)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER).layoutWeight(1);
      if (this.wide && this.tier()) {
        Text(this.tier()).fontColor(this.palette.ink3).fontSize(this.font(12)).maxLines(1).flexShrink(1);
      }
    }.width('100%');
  }

  @Builder
  private Reading() {
    Row({ space: this.large ? 18 : 7 }) {
      QuotaRings({ arcs: this.item.arcs, dark: this.dark, diameter: this.diameter(), empty: this.item.card.state !== 'reading' });
      Column({ space: this.large ? 7 : 2 }) {
        ForEach(this.item.arcs, (arc: RingArc, i: number) => {
          Row({ space: 2 }) {
            Text(arc.name).fontColor(this.palette.ink2).fontSize(this.font(this.large ? 14 : 11))
              .maxLines(1).minFontSize(8).maxFontSize(this.font(this.large ? 14 : 11)).layoutWeight(1);
            Text(arc.percent + '%').fontSize(this.font(this.large ? 22 : 15)).fontFamily(usageNumberFont())
              .letterSpacing(usageTracking(this.large ? 22 : 15)).fontColor(arc.level === 2 ? usageStyle(this.dark).danger :
                arc.level === 1 ? usageStyle(this.dark).warning : this.palette.ink)
              .maxLines(1).minFontSize(10).maxFontSize(this.font(this.large ? 22 : 15)).flexShrink(1);
          }.width('100%');
          if (this.large && arc.reset) {
            Text(arc.reset).fontColor(this.palette.ink2).fontSize(this.font(12));
          }
        }, (arc: RingArc, i: number): string => i + JSON.stringify(arc));
        if (this.item.card.state === 'reading' && !this.item.arcs.length) {
          Row().width('75%').height(10).borderRadius(5).backgroundColor(usageStyle(this.dark).gray);
          Row().width('60%').height(10).borderRadius(5).backgroundColor(usageStyle(this.dark).gray);
        }
        if (this.item.blocked) {
          Text(this.item.note).fontSize(this.font(13)).fontColor(this.noteColor());
        }
        if (this.item.extra && !this.item.blocked && this.large) {
          Text('+' + this.item.extra).fontColor(this.palette.ink3).fontSize(this.font(11));
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').opacity(!this.item.blocked && this.failed() ? 0.48 : 1);
  }

  @Builder
  private Notes() {
    if (this.item.note && !this.item.blocked && (!this.large || this.item.state !== 'ok' || !this.item.arcs.length)) {
      Text(this.item.note).fontColor(this.noteColor()).fontSize(this.font(13));
    }
    if (this.bottom()) {
      Text(this.bottom()).fontColor(this.item.facts.attention === 'soon' ? usageStyle(this.dark).warning : this.palette.ink2)
        .fontSize(this.font(12)).maxLines(2);
    }
    if (this.item.extra && !this.large) {
      Text('+' + this.item.extra).fontColor(this.palette.ink3).fontSize(this.font(11));
    }
    if (this.item.balance) {
      Text(this.item.balance).fontColor(this.palette.ink2).fontSize(this.font(13));
    }
    if (this.item.hosts && (this.large || this.item.card.signInLabel || this.item.card.places.length > 1)) {
      Text(this.item.hosts).fontSize(this.font(12)).fontColor(this.palette.ink3);
    }
  }

  build() {
    Column({ space: 5 }) {
      if (this.compact) {
        Row({ space: 9 }) {
          AgentMark({ agentId: this.item.card.agentId, agentName: this.item.facts.agent, isDark: this.dark,
            ink: this.palette.ink, markSize: 26 }).opacity(this.item.blocked ? 0.4 : 1);
          Column({ space: 3 }) {
            Text(this.item.name).fontColor(this.palette.ink).fontWeight(FontWeight.Medium)
              .fontSize(this.font(15)).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER);
            Text(this.item.blocked ? this.item.note : this.bottom() || this.item.hosts)
              .fontColor(this.item.blocked ? this.noteColor() : this.palette.ink2).fontSize(this.font(12));
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          if (!this.item.blocked) {
            Column({ space: 3 }) {
              Text(this.item.note).fontSize(this.font(13)).fontColor(this.noteColor());
              Text(this.item.focus).fontSize(this.font(12)).maxLines(1).fontColor(this.palette.ink2);
            }.alignItems(HorizontalAlign.End).constraintSize({ maxWidth: '46%' });
          } else if (this.item.facts.attention === 'stopped' && subscriptionWebsite(this.item.card.agentId)) {
            SubscriptionAction({ label: this.t('Open website', '打开官网'), websiteFor: this.item.card.agentId,
              language: this.language, palette: this.palette, textSizeIndex: this.step });
          }
        }.width('100%');
      } else {
        this.Name();
        this.Reading();
        this.Notes();
      }
      if (!this.compact && this.item.facts.attention === 'stopped' && subscriptionWebsite(this.item.card.agentId)) {
        SubscriptionAction({ label: this.t('Open website', '打开官网'), websiteFor: this.item.card.agentId,
          language: this.language, palette: this.palette, textSizeIndex: this.step });
      } else if (!this.item.blocked && this.failed() && this.online) {
        Text(this.t('Retry', '重试')).fontSize(this.font(14)).fontColor(usageStyle(this.dark).blue)
          .padding(6).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onRetry);
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ top: 13, bottom: 13, left: 14, right: 14 })
      .constraintSize({ minHeight: this.compact ? 60 : this.large ? 190 : 166 })
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.onOpen);
  }
}
