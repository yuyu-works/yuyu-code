// Yuyu Code brand badge & status indicator primitives.

import type { ThemePalette } from '../theme/Palette';

@Component
export struct FoxBadge {
  @Prop badgeSize: number = 40;
  @Prop palette: ThemePalette;

  build() {
    Image($r('app.media.startIcon'))
      .width(this.badgeSize)
      .height(this.badgeSize)
      .borderRadius(this.badgeSize * 0.26)
      .objectFit(ImageFit.Cover);
  }
}

@Component
export struct StatusDot {
  @Prop colorHex: string = '#FA5615';
  @Prop dotSize: number = 8;

  build() {
    Circle()
      .width(this.dotSize)
      .height(this.dotSize)
      .foregroundColor(this.colorHex);
  }
}
