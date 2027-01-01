import { AgentMark } from '../../components/AgentMark';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { usageNumberFont, usageTracking } from '../../theme/UsageNumbers';
import { QuotaRings } from './QuotaCard';
import type { QuotaItem } from './QuotaBoard';
import { usageStyle } from './UsageStyle';
import {
  pickUsageTileRings,
  USAGE_TILE_RING_DIAMETER,
  USAGE_TILE_SPARK_HEIGHT,
  usageSparkBars,
  usageTileRingArcs,
  usageTileRingEmpty,
  usageTileRingLabel,
  usageTileRingTone,
} from './UsageTileModel';
import type { TileRingSelection } from './UsageTileModel';

@Component
export struct UsageTileSpark {
  @Prop @Watch('draw') values: number[] = [];
  @Prop @Watch('draw') palette: ThemePalette;
  private context: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private canvasWidth: number = 0;
  private canvasHeight: number = USAGE_TILE_SPARK_HEIGHT;

  private draw(): void {
    if (!this.ready) return;
    const c = this.context;
    const width = c.width > 0 ? c.width : this.canvasWidth;
    const height = c.height > 0 ? c.height : this.canvasHeight;
    if (width <= 0 || height <= 0) return;
    c.clearRect(0, 0, width, height);
    const bars = usageSparkBars(this.values, width, height);
    for (const bar of bars) {
      c.fillStyle = bar.today ? this.palette.limitOk : this.palette.lineStrong;
      c.beginPath();
      c.roundRect(bar.x, bar.y, bar.width, bar.height, Math.min(1.5, bar.width / 2));
      c.fill();
    }
  }

  build() {
    Canvas(this.context)
      .width('100%')
      .height(USAGE_TILE_SPARK_HEIGHT)
      .accessibilityLevel('no')
      .onReady((): void => {
        this.ready = true;
        this.draw();
      })
      .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
        this.canvasWidth = Number(next.width) || 0;
        this.canvasHeight = Number(next.height) || USAGE_TILE_SPARK_HEIGHT;
        this.draw();
      });
  }
}

@Component
export struct UsageTileRings {
  @Prop items: QuotaItem[] = [];
  @Prop total: number = 0;
  @Prop @Watch('resetMeasured') contentWidth: number = 134;
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop step: number = 2;
  @Prop language: string = 'en';
  @State private measuredWidth: number = 0;

  private resetMeasured(): void {
    this.measuredWidth = 0;
  }

  private labelColor(item: QuotaItem): string {
    const tone = usageTileRingTone(item);
    if (tone === 'stopped') return usageStyle(this.dark).danger;
    if (tone === 'login') return usageStyle(this.dark).warning;
    return this.palette.ink3;
  }

  private selection(): TileRingSelection {
    const room = this.measuredWidth > 0 ? this.measuredWidth : this.contentWidth;
    return pickUsageTileRings(this.items, this.total, room, this.step);
  }

  build() {
    Row({ space: this.selection().plan.gap }) {
      ForEach(this.selection().shown, (item: QuotaItem) => {
        Column({ space: 2 }) {
          Stack({ alignContent: Alignment.Center }) {
            QuotaRings({
              arcs: usageTileRingArcs(item),
              diameter: USAGE_TILE_RING_DIAMETER,
              dark: this.dark,
              empty: usageTileRingEmpty(item),
              faint: this.palette.faint,
            });
            AgentMark({
              agentId: item.card.agentId,
              agentName: item.facts.agent,
              isDark: this.dark,
              ink: this.palette.ink,
              markSize: 14,
            }).grayscale(item.blocked ? 1 : 0).opacity(item.blocked ? 0.45 : 1);
          }.width(USAGE_TILE_RING_DIAMETER).height(USAGE_TILE_RING_DIAMETER);
          Text(usageTileRingLabel(item, this.language))
            .fontFamily(usageNumberFont(usageTileRingLabel(item, this.language)))
            .fontWeight(item.primary && !item.blocked ? 600 : FontWeight.Normal)
            .fontSize(scaledFont(11, this.step))
            .minFontSize(scaledFont(8.5, this.step))
            .maxFontSize(scaledFont(11, this.step))
            .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST)
            .letterSpacing(usageTracking(scaledFont(11, this.step), usageTileRingLabel(item, this.language)))
            .fontColor(this.labelColor(item))
            .maxLines(1)
            .textAlign(TextAlign.Center)
            .width(this.selection().plan.cellWidth)
            .accessibilityLevel('no');
        }.width(this.selection().plan.cellWidth).alignItems(HorizontalAlign.Center);
      }, (item: QuotaItem): string => item.id + ':' + item.stamp + ':' + this.language + ':' + this.step + ':' + this.selection().plan.cellWidth);
      if (this.selection().more > 0) {
        Row() {
          Text('+' + this.selection().more)
            .fontFamily(usageNumberFont())
            .fontWeight(600)
            .fontSize(scaledFont(12, this.step))
            .letterSpacing(usageTracking(scaledFont(12, this.step)))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .accessibilityLevel('no');
        }.height(USAGE_TILE_RING_DIAMETER).alignItems(VerticalAlign.Center);
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .accessibilityLevel('no-hide-descendants')
    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
      const width = Number(next.width);
      if (width > 0 && Math.abs(width - this.measuredWidth) > 0.5) {
        this.measuredWidth = width;
      }
    });
  }
}
