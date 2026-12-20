// Visual marks for composer tray and Session info sheet, ported 1:1 from Kettu for iOS
// (`StatusMarks.swift` and `ContextSheet.swift`): `ContextPie`, `LimitRing`, `StripesSwatch`, `ContextBar`.

import { LengthMetricsUnit } from '@kit.ArkUI';
import type { ContextCategory } from '../state/SessionInfoModel';
import { contextBufferStripeColor, contextPieColorKey, contextSourceColor } from '../state/SessionInfoModel';
import type { ThemePalette } from '../theme/Palette';

export function contextPieTint(share: number, palette: ThemePalette): string {
  switch (contextPieColorKey(share)) {
    case 'red': return palette.usageRed;
    case 'orange': return palette.usageOrange;
    case 'blue': return palette.usageBlue;
    default: return palette.usageGreen;
  }
}

export function limitLevelTint(level: 'ok' | 'warn' | 'bad', palette: ThemePalette): string {
  return level === 'bad' ? palette.limitBad : level === 'warn' ? palette.limitWarn : palette.limitOk;
}

/**
 * How full the context is, as a clockwise pie on a 16%-tinted disc in its semantic color:
 * green <50%, blue 50-79%, orange 80-94%, red >=95%.
 */
@Component
export struct ContextPie {
  @Prop @Watch('redraw') share: number = 0;
  @Prop @Watch('redraw') pieSize: number = 16;
  @Prop @Watch('redraw') palette: ThemePalette;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.pieSize);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);
    const clamped = Math.min(1, Math.max(0, Number.isFinite(this.share) ? this.share : 0));
    const color = contextPieTint(clamped, this.palette);
    const center = sizePx / 2;
    const radius = sizePx / 2;

    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2, false);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    if (clamped > 0) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (clamped >= 1) {
        ctx.arc(center, center, radius, 0, Math.PI * 2, false);
      } else {
        ctx.moveTo(center, center);
        ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamped, false);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  build() {
    Canvas(this.ctx)
      .width(this.pieSize)
      .height(this.pieSize)
      .accessibilityLevel('no')
      .onReady(() => {
        this.ready = true;
        this.redraw();
      });
  }
}

/**
 * A plan limit ring filled clockwise from 12 o'clock with round caps over `ringTrack`.
 */
@Component
export struct LimitRing {
  @Prop @Watch('redraw') percent: number = 0;
  @Prop @Watch('redraw') level: 'ok' | 'warn' | 'bad' = 'ok';
  @Prop @Watch('redraw') ringSize: number = 16;
  @Prop @Watch('redraw') strokeWidth: number = 0;
  @Prop @Watch('redraw') showRemaining: boolean = false;
  @Prop @Watch('redraw') palette: ThemePalette;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const ui = this.getUIContext();
    const sizePx = ui.vp2px(this.ringSize);
    const lineVp = this.strokeWidth > 0 ? this.strokeWidth : Math.max(2, this.ringSize / 7);
    const linePx = ui.vp2px(lineVp);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);

    const center = sizePx / 2;
    const radius = Math.max(1, (sizePx - linePx) / 2);
    const clamped = Math.min(100, Math.max(0, Number.isFinite(this.percent) ? this.percent : 0));
    const shown = this.showRemaining ? Math.max(0, 100 - clamped) : clamped;
    const share = shown / 100;

    ctx.lineWidth = linePx;
    ctx.strokeStyle = this.palette.ringTrack;
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2, false);
    ctx.stroke();

    if (share > 0) {
      ctx.lineWidth = linePx;
      ctx.lineCap = 'round';
      ctx.strokeStyle = limitLevelTint(this.level, this.palette);
      ctx.beginPath();
      ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share, false);
      ctx.stroke();
    }
  }

  build() {
    Canvas(this.ctx)
      .width(this.ringSize)
      .height(this.ringSize)
      .accessibilityLevel('no')
      .onReady(() => {
        this.ready = true;
        this.redraw();
      });
  }
}

/** Diagonal stripes swatch/bar for the autocompact buffer, matching iOS `Stripes`. */
@Component
export struct StripesView {
  @Prop @Watch('redraw') stripeColor: string = '#4F5761';
  @Prop @Watch('redraw') stripeWidth: number = 2;
  @Prop viewWidth: number = 9;
  @Prop viewHeight: number = 9;
  @Prop cornerRadius: number = 2.5;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const ui = this.getUIContext();
    const wPx = ui.vp2px(this.viewWidth);
    const hPx = ui.vp2px(this.viewHeight);
    const stepPx = Math.max(1, ui.vp2px(this.stripeWidth));
    ctx.resetTransform();
    ctx.clearRect(0, 0, wPx, hPx);
    ctx.strokeStyle = this.stripeColor;
    ctx.lineWidth = stepPx * 0.75;
    ctx.beginPath();
    let x = -hPx;
    while (x < wPx) {
      ctx.moveTo(x, hPx);
      ctx.lineTo(x + hPx, 0);
      x += stepPx * 2;
    }
    ctx.stroke();
  }

  build() {
    Canvas(this.ctx)
      .width(this.viewWidth)
      .height(this.viewHeight)
      .borderRadius(this.cornerRadius)
      .clip(true)
      .accessibilityLevel('no')
      .onReady(() => {
        this.ready = true;
        this.redraw();
      });
  }
}

/**
 * Stacked horizontal context bar (9vp capsule): per-source colored segments + striped autocompact
 * buffer when idle with a breakdown, else a single semantic-colored fill over `palette.selected`.
 */
@Component
export struct ContextBar {
  @Prop rows: ContextCategory[] = [];
  @Prop hasBreakdown: boolean = false;
  @Prop buffer: number = 0;
  @Prop used: number = 0;
  @Prop capacity: number = 1;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @State private trackWidth: number = 0;

  private segmentWidth(tokens: number): number {
    if (this.capacity <= 0 || this.trackWidth <= 0 || tokens <= 0) return 0;
    return Math.min(this.trackWidth, Math.max(1, this.trackWidth * tokens / this.capacity));
  }

  private usedShare(): number {
    return this.capacity > 0 ? Math.min(1, Math.max(0, this.used / this.capacity)) : 0;
  }

  build() {
    Row({ space: 1.5 }) {
      if (this.hasBreakdown && this.rows.length > 0) {
        ForEach(this.rows, (row: ContextCategory) => {
          Row()
            .width(this.segmentWidth(row.tokens))
            .height('100%')
            .backgroundColor(contextSourceColor(row.name, this.isDark));
        }, (row: ContextCategory): string => `${row.name}:${row.tokens}`);
        if (this.buffer > 0 && this.segmentWidth(this.buffer) > 0) {
          StripesView({
            stripeColor: contextBufferStripeColor(this.isDark),
            stripeWidth: 3,
            viewWidth: this.segmentWidth(this.buffer),
            viewHeight: 9,
            cornerRadius: 0,
          });
        }
      } else if (this.used > 0) {
        Row()
          .width(this.segmentWidth(this.used))
          .height('100%')
          .backgroundColor(contextPieTint(this.usedShare(), this.palette));
      }
    }
    .width('100%')
    .height(9)
    .borderRadius(4.5)
    .clip(true)
    .backgroundColor(this.palette.selected)
    .alignItems(VerticalAlign.Center)
    .onAreaChange((_old: Area, next: Area): void => {
      const nextWidth = Number(next.width);
      if (Math.abs(nextWidth - this.trackWidth) > 0.5) {
        this.trackWidth = nextWidth;
      }
    });
  }
}
