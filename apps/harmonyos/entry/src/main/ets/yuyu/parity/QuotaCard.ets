import { AgentMark } from '../../components/AgentMark';
import { subscriptionWebsite } from '../../components/UsageSubscriptionRow';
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
  @Prop @Watch('draw') faint: string = '';
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  private arc(radius: number, share: number, alpha: number): void {
    if (share <= 0 || radius <= 0) return;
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
    const style = usageStyle(this.dark);
    const scale = this.diameter / 62;
    const width = this.diameter >= 128 ? 10 : this.diameter >= 100 ? 8 : (this.arcs.length > 2 ? 5.5 : 6) * scale;
    const gap = this.diameter >= 128 ? 3.5 : this.diameter >= 100 ? 3 : 1.5 * scale;
    c.lineWidth = width;
    c.lineCap = 'butt';
    if (!this.arcs.length) {
      c.strokeStyle = this.empty ? this.faint || style.gray : style.rail;
      if (this.empty) {
        c.lineWidth = 2;
        c.setLineDash([2, 4.6]);
      }
      this.arc((this.diameter - width) / 2, 1, this.empty ? 0.75 : 1);
      c.setLineDash([]);
    }
    for (let i = 0; i < Math.min(this.arcs.length, 3); i++) {
      const arc = this.arcs[i];
      const radius = (this.diameter - width) / 2 - i * (width + gap);
      c.strokeStyle = style.rings[arc.level];
      c.lineCap = 'butt';
      this.arc(radius, 1, this.dark ? 0.24 : 0.16);
      this.arc(radius, arc.elapsed, this.dark ? 0.26 : 0.20);
      c.lineCap = 'round';
      this.arc(radius, arc.percent / 100, 1);
    }
  }

  build() {
    Canvas(this.context).width(this.diameter).height(this.diameter)
      .onReady((): void => { this.ready = true; this.draw(); }).onSizeChange((): void => this.draw());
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
  @Prop minHeight: number = 0;
  onOpen: () => void = () => {};
  onAction: () => void = () => {};

  private t(en: string, zh: string): string { return usageLimitsText(this.language, en, zh); }
  private font(n: number): number { return scaledFont(n, this.step); }
  private diameter(): number { return this.large ? 104 : this.narrow ? 54 : 62; }
  private below(): boolean {
    return !this.large && !this.wide && (this.step > 2 || this.item.tier.length > 4);
  }
  private bottom(): string { return this.below() ? this.item.subtitle : this.item.date; }
  private failed(): boolean {
    return !this.item.blocked && (this.item.card.state === 'failed' || !!this.item.card.limitsError);
  }
  private soon(): boolean { return this.item.facts.attention === 'soon'; }
  private noteColor(normal: string): string {
    const style = usageStyle(this.dark);
    if (this.item.facts.attention === 'login') return style.warning;
    if (this.failed() || this.item.blocked || this.item.state === 'used') return style.danger;
    return this.item.state === 'early' ? style.warning : normal;
  }
  private figure(arc: RingArc): string {
    return arc.usedUp ? this.t('Used up', '已用完') : arc.percent + '%';
  }
  private readingSize(): number { return this.font(this.large ? 15 : this.narrow ? 12.5 : 13); }
  private hasAction(): boolean { return this.item.blocked || this.failed() || (this.compact && this.soon()); }
  private details(): boolean {
    return !this.failed() && this.item.facts.attention !== 'login' && !subscriptionWebsite(this.item.card.agentId);
  }
  private actionLabel(): string {
    if (this.item.facts.attention === 'login') return this.t('Sign in again', '重新登录');
    if (this.failed()) return this.t('Retry', '重试');
    return this.details() ? this.t('Details', '查看详情') : this.t('Open website', '打开官网');
  }

  @Builder
  private Action() {
    Text(this.actionLabel()).fontSize(this.font(13.5)).fontWeight(600).fontColor(this.palette.ink)
      .textAlign(TextAlign.Center).letterSpacing(-0.15)
      .padding({ top: 4, bottom: 4, left: this.failed() ? 15 : 12, right: this.failed() ? 15 : 12 })
      .constraintSize({ minHeight: 34, minWidth: this.compact || this.failed() ? 0 : '100%',
        maxWidth: this.compact ? '48%' : this.failed() ? '55%' : '100%' })
      .backgroundColor(usageStyle(this.dark).rail).borderRadius(17)
      .accessibilityRole(AccessibilityRoleType.BUTTON).enabled(!this.failed() || this.online)
      .opacity(this.failed() && !this.online ? 0.5 : 1)
      .onClick((): void => { if (this.details()) this.onOpen(); else this.onAction(); });
  }

  @Builder
  private Name() {
    Row({ space: this.large ? 9 : this.narrow ? 6 : 7 }) {
      AgentMark({ agentId: this.item.card.agentId, agentName: this.item.facts.agent, isDark: this.dark,
        ink: this.palette.ink, markSize: this.large ? 21 : 18 })
        .grayscale(this.item.blocked ? 1 : 0).opacity(this.item.blocked ? 0.45 : 1);
      Text(this.item.name).fontColor(this.palette.ink).fontSize(this.font(this.large ? 17 : this.narrow ? 13.5 : 14.5))
        .fontWeight(600).letterSpacing(this.large ? -0.35 : this.narrow ? -0.4 : -0.25)
        .minFontSize(this.font(this.large ? 15 : 11.5)).maxFontSize(this.font(this.large ? 17 : this.narrow ? 13.5 : 14.5))
        .maxLines(this.step >= 5 ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .ellipsisMode(EllipsisMode.CENTER).layoutWeight(1);
      if (!this.below() && this.item.tier) {
        Text(this.item.tier).fontColor(this.palette.ink3).fontSize(this.font(this.large ? 13 : 12))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '36%' });
      }
    }.width('100%').constraintSize({ minHeight: this.large ? 24 : 20 });
  }

  @Builder
  private Window(arc: RingArc) {
    Column() {
      Row({ space: 2 }) {
        Text(arc.name).fontColor(this.large ? this.palette.ink : this.palette.ink3).fontSize(this.readingSize())
          .minFontSize(this.font(10.5)).maxFontSize(this.readingSize())
          .maxLines(arc.name.length <= 4 ? 1 : undefined)
          .letterSpacing(this.narrow ? -0.2 : -0.1).layoutWeight(1);
        Text(this.figure(arc)).fontSize(this.readingSize()).fontFamily(arc.usedUp ? 'sans-serif' : usageNumberFont())
          .fontWeight(600).letterSpacing(arc.usedUp ? 0 : usageTracking(this.readingSize()))
          .fontColor(arc.level === 2 ? usageStyle(this.dark).danger :
            arc.level === 1 ? usageStyle(this.dark).warning : this.palette.ink);
      }.width('100%').constraintSize({ minHeight: this.font(!this.large && this.narrow ? 18 : 20) });
      if (this.large && arc.reset) {
        Text(arc.reset).fontColor(this.palette.ink3).fontSize(this.font(12.5)).lineHeight(this.font(16));
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Reading() {
    Row({ space: this.large ? 20 : this.narrow ? 6 : 10 }) {
      QuotaRings({ arcs: this.item.arcs, dark: this.dark, diameter: this.diameter(),
        empty: this.item.card.state !== 'reading', faint: this.palette.faint });
      Column({ space: this.large ? 9 : 0 }) {
        if (this.item.blocked || this.item.card.state === 'notYet') {
          Text(this.item.note).fontSize(this.font(this.item.blocked ? 15 : 12.5))
            .minFontSize(this.font(11)).maxFontSize(this.font(this.item.blocked ? 15 : 12.5))
            .maxLines(this.item.blocked && this.language.startsWith('zh') ? 1 : undefined)
            .fontWeight(this.item.blocked ? 600 : 400).fontColor(this.noteColor(this.palette.ink3));
        } else if (!this.item.arcs.length && this.item.card.state === 'reading') {
          Row().width(30).height(9).borderRadius(5).backgroundColor(usageStyle(this.dark).rail);
          Row().width(30).height(9).borderRadius(5).backgroundColor(usageStyle(this.dark).rail).margin({ top: 10 });
        } else {
          ForEach(this.item.arcs, (arc: RingArc) => {
            this.Window(arc);
          }, (arc: RingArc, i: number): string => i + JSON.stringify(arc));
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').margin({ top: this.large ? 14 : 12, bottom: this.large ? 14 : 12 })
      .opacity(this.failed() && this.item.arcs.length ? 0.42 : 1);
  }

  @Builder
  private DateRow() {
    if (this.large && this.bottom()) {
      Divider().strokeWidth(0.5).color(usageStyle(this.dark).line);
      Row({ space: 8 }) {
        Text(this.bottom()).fontColor(this.soon() ? usageStyle(this.dark).warning : this.palette.ink2)
          .fontSize(this.font(13.5)).layoutWeight(1);
        if (!this.soon() && this.item.remaining) {
          Text(this.item.remaining).fontSize(this.font(13)).fontColor(this.palette.ink3)
            .constraintSize({ maxWidth: '45%' }).textAlign(TextAlign.End);
        }
      }.width('100%').padding({ top: 12 });
    } else if (this.bottom()) {
      Text(this.bottom()).fontColor(this.soon() ? usageStyle(this.dark).warning : this.palette.ink3)
        .fontSize(this.font(this.narrow ? 12 : 12.5)).lineHeight(this.font(17)).letterSpacing(-0.1);
    }
  }

  @Builder
  private Footer() {
    if (this.item.blocked) {
      this.Action();
    } else if (this.failed()) {
      Row({ space: 4 }) {
        Column() {
          Text(this.item.note).fontColor(usageStyle(this.dark).danger).fontSize(this.font(this.narrow ? 12 : 12.5))
            .lineHeight(this.font(17));
          if (this.item.age) {
            Text(this.item.age).fontSize(this.font(this.narrow ? 12 : 12.5)).fontColor(this.palette.ink3)
              .lineHeight(this.font(17));
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        this.Action();
      }.width('100%');
    } else {
      Column() {
        if (this.item.note && (!this.large || this.item.state !== 'ok' || !this.item.arcs.length)) {
          Text(this.item.card.state === 'notYet' ? this.t('No report yet', '还没报告') : this.item.note)
            .fontColor(this.noteColor(this.palette.ink2)).fontSize(this.font(this.narrow ? 12 : 12.5))
            .lineHeight(this.font(17)).letterSpacing(-0.1);
        }
        this.DateRow();
        if (this.item.balance) {
          Text() {
            Span(this.t('Balance ', '余额 '));
            Span(this.item.balance).fontFamily(usageNumberFont()).fontWeight(600)
              .letterSpacing(usageTracking(this.font(12.5)));
          }.fontSize(this.font(12.5)).fontColor(this.palette.ink3).lineHeight(this.font(17));
        }
      }.width('100%').alignItems(HorizontalAlign.Start);
    }
  }

  private statusFirst(): boolean {
    return !this.item.primary || ((this.item.state === 'early' || this.item.state === 'used') && !!this.item.note);
  }
  private contextLine(): string {
    return this.statusFirst() ? this.item.focus : [this.item.primary?.name, this.item.note].filter(s => !!s).join(' · ');
  }
  private actionDetail(): string {
    const detail = this.failed() ? this.item.age : this.item.tier;
    return detail ? ' · ' + detail : '';
  }

  @Builder
  private DirectoryRow() {
    Row({ space: 10 }) {
      AgentMark({ agentId: this.item.card.agentId, agentName: this.item.facts.agent, isDark: this.dark,
        ink: this.palette.ink, markSize: 26 });
      Column({ space: 1 }) {
        Text(this.item.name).fontColor(this.palette.ink).fontWeight(600).letterSpacing(-0.32)
          .fontSize(this.font(16)).lineHeight(this.font(21)).maxLines(this.step >= 5 ? 2 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER);
        if (this.hasAction()) {
          Text() {
            Span(this.soon() && !this.failed() ? this.item.date : this.item.note)
              .fontWeight(500).fontColor(this.noteColor(usageStyle(this.dark).warning));
            Span(this.actionDetail()).fontColor(this.palette.ink3);
          }.fontSize(this.font(13)).lineHeight(this.font(17));
        } else if (this.item.subtitle) {
          Text(this.item.subtitle).fontSize(this.font(13)).lineHeight(this.font(17)).fontColor(this.palette.ink3);
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      if (this.hasAction()) {
        this.Action();
      } else {
        Column({ space: 1 }) {
          if (this.statusFirst()) {
            Text(this.item.note).fontSize(this.font(15.5)).fontWeight(600).textAlign(TextAlign.End)
              .lineHeight(this.font(19)).fontColor(this.noteColor(this.palette.ink));
          } else {
            Text(this.figure(this.item.primary!)).fontFamily(usageNumberFont()).fontSize(this.font(15.5))
              .letterSpacing(usageTracking(this.font(15.5))).fontWeight(600).fontColor(this.noteColor(this.palette.ink));
          }
          if (this.contextLine()) {
            Text() {
              if (this.statusFirst() && this.item.primary && !this.item.primary.usedUp) {
                Span(this.item.primary.name + ' ');
                Span(this.figure(this.item.primary)).fontFamily(usageNumberFont()).fontWeight(600)
                  .letterSpacing(usageTracking(this.font(12.5)));
              } else {
                Span(this.contextLine());
              }
            }.fontSize(this.font(12.5)).lineHeight(this.font(16))
              .fontColor(this.palette.ink3).textAlign(TextAlign.End);
          }
        }.alignItems(HorizontalAlign.End).constraintSize({ maxWidth: '48%' });
      }
    }.width('100%').padding({ left: 16, right: 16, top: 9, bottom: 9 }).constraintSize({ minHeight: 66 });
  }

  build() {
    Column() {
      if (this.compact) {
        this.DirectoryRow();
      } else {
        Column() {
          this.Name();
          this.Reading();
        }.width('100%');
        this.Footer();
      }
    }.alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.SpaceBetween).width('100%')
      .padding({ top: this.compact ? 0 : this.large ? 16 : this.narrow ? 12 : 13,
        bottom: this.compact ? 0 : this.large ? 14 : this.narrow ? 12 : 13,
        left: this.compact ? 0 : this.large ? 18 : this.narrow ? 12 : 14,
        right: this.compact ? 0 : this.large ? 18 : this.narrow ? 12 : 14 })
      .constraintSize({ minHeight: this.compact || this.large ? 0 : Math.max(this.minHeight, this.narrow ? 156 : 166) })
      .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onOpen());
  }
}
