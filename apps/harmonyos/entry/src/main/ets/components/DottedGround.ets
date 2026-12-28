// The dotted paper workflows are drawn on, and the arrow between two of their steps.

import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';

/** Fills its place with dots; whatever stands on it goes over it. */
@Component
export struct DottedGround {
  @Prop gap: number = 14;
  @Prop dot: number = 0.7;
  @Prop @Watch('draw') palette: ThemePalette;
  @Prop @Watch('draw') isDark: boolean = false;
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  draw(): void {
    if (!this.ready) return;
    const wide = this.ctx.width;
    const tall = this.ctx.height;
    this.ctx.clearRect(0, 0, wide, tall);
    this.ctx.fillStyle = withAlpha(this.palette.ink, this.isDark ? 0.12 : 0.15);
    this.ctx.beginPath();
    for (let x = this.gap / 2; x < wide; x += this.gap) {
      for (let y = this.gap / 2; y < tall; y += this.gap) {
        this.ctx.moveTo(x + this.dot, y);
        this.ctx.arc(x, y, this.dot, 0, Math.PI * 2);
      }
    }
    this.ctx.fill();
  }

  build() {
    // It is ready again, and blank, whenever its size changed.
    Canvas(this.ctx)
      .width('100%')
      .height('100%')
      .onReady((): void => {
        this.ready = true;
        this.draw();
      })
      .hitTestBehavior(HitTestMode.None)
      .accessibilityLevel('no');
  }
}

@Component
export struct StepArrow {
  @Prop @Watch('draw') color: string = '';
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;

  draw(): void {
    if (!this.ready) return;
    this.ctx.clearRect(0, 0, 18, 12);
    this.ctx.strokeStyle = this.color;
    this.ctx.lineWidth = 1;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    this.ctx.moveTo(1, 6);
    this.ctx.lineTo(17, 6);
    this.ctx.moveTo(12.5, 1.5);
    this.ctx.lineTo(17, 6);
    this.ctx.lineTo(12.5, 10.5);
    this.ctx.stroke();
  }

  build() {
    Canvas(this.ctx)
      .width(18)
      .height(12)
      .onReady((): void => {
        this.ready = true;
        this.draw();
      })
      .hitTestBehavior(HitTestMode.None)
      .accessibilityLevel('no');
  }
}
