// Yuyu Code brand badge, flat fish mark & status indicator primitives.

import type { ThemePalette } from '../theme/Palette';

@Component
export struct YuyuFish {
  @Prop fishSize: number = 30;
  @Prop syncLoadImage: boolean = false;

  build() {
    Image($r('app.media.start_window_icon'))
      .width(this.fishSize)
      .height(this.fishSize)
      .objectFit(ImageFit.Contain)
      .syncLoad(this.syncLoadImage)
      .accessibilityLevel('no');
  }
}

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
