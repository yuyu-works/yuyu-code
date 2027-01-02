// Sea illustration backdrop and sky tiles for onboarding steps.

import type { ThemePalette } from '../theme/Palette';
import {
  chooseTileMetrics,
  computeSeaFrame,
  harborTileMetrics,
  SeaImageFrame,
  SeaScene,
} from './OnboardingSeaLayout';
import { YuyuIcon } from './YuyuIcon';

export function seaSceneMedia(scene: SeaScene): Resource {
  switch (scene) {
    case 'arrive':
      return $r('app.media.onboarding_sea_arrive');
    case 'light':
      return $r('app.media.onboarding_sea_light');
    case 'harbor':
      return $r('app.media.onboarding_sea_harbor');
    default:
      return $r('app.media.onboarding_sea_calm');
  }
}

@Component
export struct OnboardingSeaStage {
  @Prop @Watch('reframe') scene: SeaScene = 'calm';
  @Prop dark: boolean = false;
  @Prop @Watch('reframe') stageHeight: number = 340;
  @Prop initialWidth: number = 0;
  @Prop alignContent: Alignment = Alignment.Center;
  @BuilderParam content: () => void = this.emptyContent;
  @State private measuredW: number = 0;
  @State private measuredH: number = 0;
  @State private frameW: number = 0;
  @State private frameH: number = 0;
  @State private frameX: number = 0;
  @State private frameY: number = 0;

  @Builder
  emptyContent() {
  }

  aboutToAppear(): void {
    // A new step shares the previous card's width. Avoid painting a centered cover crop first.
    if (this.initialWidth > 0) {
      this.measuredW = this.initialWidth;
      this.reframe();
    }
  }

  private reframe(): void {
    if (this.measuredW <= 0) {
      return;
    }
    const h = this.measuredH > 0 ? this.measuredH : this.stageHeight;
    const next: SeaImageFrame = computeSeaFrame(this.scene, this.measuredW, h);
    this.frameW = next.width;
    this.frameH = next.height;
    this.frameX = next.x;
    this.frameY = next.y;
  }

  build() {
    Stack({ alignContent: this.alignContent }) {
      if (this.measuredW > 0 && this.frameW > 0) {
        Image(seaSceneMedia(this.scene))
          .width(this.frameW)
          .height(this.frameH)
          .objectFit(ImageFit.Fill)
          .position({ x: this.frameX, y: this.frameY })
          .syncLoad(true)
          .accessibilityLevel('no');
      } else {
        Image(seaSceneMedia(this.scene))
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover)
          .syncLoad(true)
          .accessibilityLevel('no');
      }

      this.content();
    }
    .width('100%')
    .height(this.stageHeight)
    .clip(true)
    .onAreaChange((_oldArea: Area, newArea: Area): void => {
      const w = Number(newArea.width);
      const h = Number(newArea.height);
      if (w > 0 && (Math.abs(w - this.measuredW) > 0.5 || Math.abs(h - this.measuredH) > 0.5)) {
        this.measuredW = w;
        this.measuredH = h;
        this.reframe();
      }
    });
  }
}

@Component
export struct OnboardingSkyTile {
  @Prop icon: string = 'computer';
  @Prop tileSize: number = 48;
  @Prop iconSize: number = 24;
  @Prop cornerRadius: number = 13;
  @Prop angle: number = 0;
  @Prop dark: boolean = false;
  @Prop palette: ThemePalette;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({ icon: this.icon, iconSize: this.iconSize, tint: this.palette.ink });
    }
    .width(this.tileSize)
    .height(this.tileSize)
    .borderRadius(this.cornerRadius)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 16, color: this.dark ? '#66000000' : '#221E325A', offsetY: 6 })
    .rotate({ angle: this.angle })
    .accessibilityLevel('no-hide-descendants');
  }
}

@Component
export struct OnboardingChooseTiles {
  @Prop stageHeight: number = 165;
  @Prop topOffset: number = 0;
  @Prop dark: boolean = false;
  @Prop palette: ThemePalette;

  build() {
    Row() {
      OnboardingSkyTile({
        icon: 'computer',
        tileSize: chooseTileMetrics(this.stageHeight).size,
        iconSize: chooseTileMetrics(this.stageHeight).iconSize,
        cornerRadius: chooseTileMetrics(this.stageHeight).radius,
        angle: -6,
        dark: this.dark,
        palette: this.palette,
      });
      Blank();
      OnboardingSkyTile({
        icon: 'database',
        tileSize: chooseTileMetrics(this.stageHeight).size,
        iconSize: chooseTileMetrics(this.stageHeight).iconSize,
        cornerRadius: chooseTileMetrics(this.stageHeight).radius,
        angle: 5,
        dark: this.dark,
        palette: this.palette,
      })
        .margin({ top: chooseTileMetrics(this.stageHeight).rightOffset });
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({
      left: chooseTileMetrics(this.stageHeight).sidePad,
      right: chooseTileMetrics(this.stageHeight).sidePad,
      top: chooseTileMetrics(this.stageHeight).topPad + this.topOffset,
    });
  }
}

@Component
export struct OnboardingHarborTile {
  @Prop stageHeight: number = 150;
  @Prop topOffset: number = 0;
  @Prop dark: boolean = false;
  @Prop palette: ThemePalette;

  build() {
    OnboardingSkyTile({
      icon: 'computer',
      tileSize: harborTileMetrics(this.stageHeight).size,
      iconSize: harborTileMetrics(this.stageHeight).iconSize,
      cornerRadius: harborTileMetrics(this.stageHeight).radius,
      angle: 6,
      dark: this.dark,
      palette: this.palette,
    })
      .margin({
        top: harborTileMetrics(this.stageHeight).topPad + this.topOffset,
        right: harborTileMetrics(this.stageHeight).rightPad,
      });
  }
}
