// Stroke icon renderer for the Hugeicons set shared with Kettu for Android / iOS.
// Paths live in a 24x24 viewport and are drawn with Path2D so any tint works. Path2D reads
// SVG path data in px, so the whole context works in px and is scaled from the vp icon size.

import { LengthMetricsUnit } from '@kit.ArkUI';
import { IconPathData, YUYU_ICON_PATHS } from '../theme/YuyuIconData';
import { SESSION_ICON_PATHS } from '../theme/SessionIconData';
import { PROJECT_ICON_PATHS } from '../theme/ProjectIconData';
import { DESKTOP_ICON_PATHS } from '../theme/DesktopIconData';
import { HOME_ICON_PATHS } from '../theme/HomeIconData';

@Component
export struct YuyuIcon {
  @Prop @Watch('redraw') icon: string = 'check';
  @Prop @Watch('redraw') iconSize: number = 20;
  @Prop @Watch('redraw') tint: string = '#1F1F1F';
  /** How wide its lines are, in the 24 units it is drawn in; 0 for its own. */
  @Prop @Watch('redraw') lineWidth: number = 0;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) {
      return;
    }
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.iconSize);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);
    const scale = sizePx / 24;
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const paths: IconPathData[] = YUYU_ICON_PATHS.get(this.icon) ??
      SESSION_ICON_PATHS.get(this.icon) ??
      PROJECT_ICON_PATHS.get(this.icon) ??
      DESKTOP_ICON_PATHS.get(this.icon) ??
      HOME_ICON_PATHS.get(this.icon) ?? [];
    for (let i = 0; i < paths.length; i++) {
      const p = new Path2D(paths[i].d);
      if (paths[i].filled) {
        ctx.fillStyle = this.tint;
        ctx.fill(p);
      } else {
        ctx.strokeStyle = this.tint;
        ctx.lineWidth = this.lineWidth > 0 ? this.lineWidth : paths[i].strokeWidth;
        ctx.stroke(p);
      }
    }
  }

  build() {
    Canvas(this.ctx)
      .width(this.iconSize)
      .height(this.iconSize)
      .onReady(() => {
        this.ready = true;
        this.redraw();
      });
  }
}
