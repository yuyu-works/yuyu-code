import { LengthMetricsUnit } from '@kit.ArkUI';
import type { UsageLimitsCardWindow } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import { AgentBubble } from './AgentMark';

export function usageLimitsColor(window: UsageLimitsCardWindow, palette: ThemePalette): string {
  return window.level === 'bad' ? palette.limitBad : window.level === 'warn' ? palette.limitWarn : palette.limitOk;
}

@Component
export struct UsageLimitsRings {
  @Prop @Watch('redraw') windows: UsageLimitsCardWindow[] = [];
  @Prop @Watch('redraw') palette: ThemePalette;
  @Prop @Watch('redraw') ringSize: number = 50;
  @Prop @Watch('redraw') showRemaining: boolean = false;
  @Prop @Watch('redraw') agentId: string = '';
  @Prop agentName: string = '';
  @Prop isDark: boolean = false;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  private step(): number {
    const center = this.agentId ? 28 : 6;
    return Math.min(this.ringSize > 60 ? 15 : 7, (this.ringSize - center) / (2 * Math.max(1, this.windows.length)));
  }

  private strokeWidthVp(): number {
    if (this.windows.length === 0) {
      return Math.min(4, Math.max(2, this.ringSize * 0.12));
    }
    return Math.min(this.ringSize <= 20 ? 2.2 : this.ringSize <= 60 ? 4.5 : 11, this.step() * 0.68);
  }

  redraw(): void {
    if (!this.ready) { return; }
    const ctx = this.ctx;
    const ui = this.getUIContext();
    const sizePx = ui.vp2px(this.ringSize);
    if (sizePx <= 0) { return; }
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);

    const center = sizePx / 2;
    const linePx = ui.vp2px(this.strokeWidthVp());
    if (this.windows.length === 0) {
      const radius = Math.max(1, (sizePx - linePx) / 2);
      ctx.lineWidth = linePx;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = this.palette.ringTrack;
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2, false);
      ctx.stroke();
      return;
    }

    const stepPx = ui.vp2px(this.step());
    for (let index = 0; index < this.windows.length; index++) {
      const window = this.windows[index];
      const diameterPx = sizePx - 2 * index * stepPx;
      const radius = Math.max(1, (diameterPx - linePx) / 2);

      ctx.lineWidth = linePx;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = this.palette.ringTrack;
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2, false);
      ctx.stroke();

      const used = window.reached ? 100 : Math.min(100, Math.max(0, window.percent));
      const value = this.showRemaining ? Math.max(0, 100 - used) : used;
      const share = value / 100;
      if (share > 0) {
        ctx.lineWidth = linePx;
        ctx.strokeStyle = usageLimitsColor(window, this.palette);
        ctx.beginPath();
        if (share >= 1) {
          ctx.lineCap = 'butt';
          ctx.arc(center, center, radius, 0, Math.PI * 2, false);
        } else {
          ctx.lineCap = 'round';
          ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share, false);
        }
        ctx.stroke();
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Canvas(this.ctx)
        .width(this.ringSize)
        .height(this.ringSize)
        .onReady((): void => {
          this.ready = true;
          this.redraw();
        })
        .onAreaChange((): void => {
          this.redraw();
        })
        .accessibilityLevel('no');
      if (this.agentId) {
        AgentBubble({ agentId: this.agentId, agentName: this.agentName, isDark: this.isDark,
          ink: this.palette.ink, bubbleColor: this.palette.card, bubbleSize: 28 });
      }
    }
    .width(this.ringSize).height(this.ringSize).accessibilityLevel('no-hide-descendants');
  }
}
