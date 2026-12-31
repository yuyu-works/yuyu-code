import { TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';

/** How many wait for the user, in white on orange on the corner of a button. The button's own label says it too. */
@Component
export struct YuyuWaitCount {
  @Prop count: number = 0;
  @Prop palette: ThemePalette;
  /** Half over the edge of a round button and cut out of the page, not inside a group that clips what it holds. */
  @Prop overEdge: boolean = false;

  private across(): number {
    if (!this.overEdge) return -4;
    return this.count > 99 ? 13 : this.count > 9 ? 11 : 8;
  }

  build() {
    Text(this.count > 99 ? '99+' : String(this.count))
      .fontSize(TypeSize.small).maxFontScale(1).fontWeight(FontWeight.Bold).fontColor(Color.White).textAlign(TextAlign.Center)
      .padding({ left: 4, right: 4 })
      .constraintSize({ minWidth: this.overEdge ? 22 : 18, minHeight: this.overEdge ? 22 : 18 })
      .backgroundColor(this.palette.attDot).borderRadius(11)
      .border({ width: this.overEdge ? 2 : 0, color: this.palette.app })
      .offset({ x: this.across(), y: this.overEdge ? -5 : 2 })
      .hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
  }
}
