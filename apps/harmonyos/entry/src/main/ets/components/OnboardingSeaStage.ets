// Sea illustration backdrop and sky tiles for onboarding steps.

import type { ThemePalette } from '../theme/Palette';
import {
  chooseTileMetrics,
  computeSeaFrame,
  harborTileMetrics,
  seaBackdropColor,
  SeaImageFrame,
  SeaScene,
} from './OnboardingSeaLayout';
import { YuyuIcon } from './YuyuIcon';

interface SeaStageLayer {
  id: number;
  scene: SeaScene;
  dark: boolean;
}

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
  @Prop @Watch('onVisualChanged') scene: SeaScene = 'calm';
  @Prop @Watch('onVisualChanged') dark: boolean = false;
  @Prop @Watch('reframe') stageHeight: number = 340;
  @Prop initialWidth: number = 0;
  @Prop alignContent: Alignment = Alignment.Center;
  @BuilderParam content: () => void = this.emptyContent;
  @State private measuredW: number = 0;
  @State private measuredH: number = 0;
  @State private frameW: number = 0;
  @State private layers: SeaStageLayer[] = [];
  @State private readyLayerId: number = 0;
  private layerSeq: number = 0;

  @Builder
  emptyContent() {
  }

  aboutToAppear(): void {
    this.syncLayers();
    // A new step shares the previous card's width. Avoid painting a centered cover crop first.
    if (this.initialWidth > 0) {
      this.measuredW = this.initialWidth;
      this.reframe();
    }
  }

  private onVisualChanged(): void {
    this.syncLayers();
    this.reframe();
  }

  private syncLayers(): void {
    const current = this.layers.length > 0 ? this.layers[this.layers.length - 1] : undefined;
    if (current !== undefined && current.scene === this.scene && current.dark === this.dark) {
      return;
    }
    const next: SeaStageLayer = {
      id: ++this.layerSeq,
      scene: this.scene,
      dark: this.dark,
    };
    const base = this.layers.length > 0 ? this.layers[0] : undefined;
    const keepBase = base !== undefined &&
      base.dark === this.dark &&
      (this.layers.length > 1 || base.id === this.readyLayerId);
    if (keepBase && base !== undefined) {
      this.layers = [base, next];
    } else {
      this.readyLayerId = 0;
      this.layers = [next];
    }
  }

  private markLayerDecoded(id: number): void {
    if (this.layers.length === 0) return;
    const target = this.layers[this.layers.length - 1];
    if (target.id !== id) return;
    this.readyLayerId = id;
    if (this.layers.length > 1) {
      this.layers = [target];
    }
  }

  private isLayerVisible(layer: SeaStageLayer): boolean {
    if (this.layers.length > 1 && this.layers[0].id === layer.id) {
      return true;
    }
    return layer.id === this.readyLayerId;
  }

  private reframe(): void {
    if (this.measuredW <= 0) {
      return;
    }
    const h = this.measuredH > 0 ? this.measuredH : this.stageHeight;
    const next: SeaImageFrame = computeSeaFrame(this.scene, this.measuredW, h);
    this.frameW = next.width;
  }

  private frameFor(scene: SeaScene): SeaImageFrame | undefined {
    if (this.measuredW <= 0 || this.frameW <= 0) return undefined;
    const h = this.measuredH > 0 ? this.measuredH : this.stageHeight;
    return computeSeaFrame(scene, this.measuredW, h);
  }

  private layerWidth(scene: SeaScene): Length {
    const frame = this.frameFor(scene);
    return frame !== undefined ? frame.width : '100%';
  }

  private layerHeight(scene: SeaScene): Length {
    const frame = this.frameFor(scene);
    return frame !== undefined ? frame.height : '100%';
  }

  private layerPosition(scene: SeaScene): Position {
    const frame = this.frameFor(scene);
    return frame !== undefined ? { x: frame.x, y: frame.y } : { x: 0, y: 0 };
  }

  build() {
    Stack({ alignContent: this.alignContent }) {
      ForEach(this.layers, (layer: SeaStageLayer) => {
        Image(seaSceneMedia(layer.scene))
          .width(this.layerWidth(layer.scene))
          .height(this.layerHeight(layer.scene))
          .objectFit(this.measuredW > 0 && this.frameW > 0 ? ImageFit.Fill : ImageFit.Cover)
          .position(this.layerPosition(layer.scene))
          .syncLoad(false)
          .autoResize(true)
          .interpolation(ImageInterpolation.Medium)
          .opacity(this.isLayerVisible(layer) ? 1 : 0)
          .onComplete((event) => {
            // loadingStatus 0 means data loaded; 1 means decoding succeeded.
            if (event?.loadingStatus === 1) {
              this.markLayerDecoded(layer.id);
            }
          })
          .accessibilityLevel('no');
      }, (layer: SeaStageLayer): string => layer.id.toString());

      this.content();
    }
    .width('100%')
    .height(this.stageHeight)
    .backgroundColor(seaBackdropColor(this.dark))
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
