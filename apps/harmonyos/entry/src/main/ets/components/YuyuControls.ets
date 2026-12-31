// Shared controls ported from Kettu for Android YuyuControls.kt (YuyuButton / YuyuCard).

import type { ThemePalette } from '../theme/Palette';
import { YuyuType, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { minTouchRegion } from '../theme/TouchRegion';

export type YuyuButtonStyle = 'primary' | 'inkFill' | 'danger' | 'subtle' | 'ghost';

@Component
export struct YuyuButton {
  @Prop text: string = '';
  @Prop palette: ThemePalette;
  @Prop buttonStyle: YuyuButtonStyle = 'primary';
  @Prop icon: string = '';
  @Prop enabledState: boolean = true;
  @Prop compact: boolean = false;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  private bg(): ResourceColor {
    switch (this.buttonStyle) {
      case 'inkFill':
        return this.palette.inkFill;
      case 'danger':
        return this.palette.dangerTint;
      case 'subtle':
        return this.palette.subtle;
      case 'ghost':
        return Color.Transparent;
      default:
        return this.palette.primaryBg;
    }
  }

  private fg(): string {
    switch (this.buttonStyle) {
      case 'inkFill':
        return this.palette.onFill;
      case 'danger':
        return this.palette.dangerStrong;
      case 'subtle':
        return this.palette.ink;
      case 'ghost':
        return this.palette.ink2;
      default:
        return this.palette.primaryInk;
    }
  }

  build() {
    Row({ space: 6 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: this.compact ? 15 : 18, tint: this.fg() });
      }
      Text(this.text)
        .fontSize(scaledFont(this.compact ? YuyuType.buttonSmall.size : YuyuType.button.size, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.fg())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .width('100%')
    .constraintSize({ minHeight: this.compact ? 32 : 44 })
    .padding({
      left: this.compact ? 11 : 16,
      right: this.compact ? 11 : 16,
      top: this.compact ? 6 : 10,
      bottom: this.compact ? 6 : 10,
    })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(this.buttonStyle === 'subtle' ? this.palette.card : this.bg())
    .borderRadius(this.compact ? 8 : 12)
    .border(
      this.buttonStyle === 'danger'
        ? { width: 0.5, color: this.palette.dangerBorder }
        : (this.buttonStyle === 'subtle' ? { width: 0.5, color: this.palette.line } : { width: 0 }),
    )
    .opacity(this.enabledState ? 1 : 0.45)
    .enabled(this.enabledState)
    .responseRegion(minTouchRegion(this.compact ? 32 : 44))
    .onClick(() => {
      this.onTap();
    });
  }
}
