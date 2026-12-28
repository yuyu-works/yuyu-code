import type { Scene } from './SharePage';
import { ShareMotion } from './ShareMotion';

interface PictureLayer {
  id: number;
  scene: Scene;
  dark: boolean;
  image: Resource;
}

function picture(scene: Scene, dark: boolean): Resource {
  switch (scene) {
    case 'private': return $r('app.media.share_private');
    case 'code': return dark ? $r('app.media.share_code_dark') : $r('app.media.share_code');
    case 'public': return dark ? $r('app.media.share_public_dark') : $r('app.media.share_public');
    case 'busy': return dark ? $r('app.media.share_busy_dark') : $r('app.media.share_busy');
    case 'fail': return dark ? $r('app.media.share_fail_dark') : $r('app.media.share_fail');
    case 'none': return dark ? $r('app.media.share_none_dark') : $r('app.media.share_none');
    default: return dark ? $r('app.media.share_new_dark') : $r('app.media.share_new');
  }
}

@Component
export struct SharePicture {
  @Prop @Watch('motionChanged') still: boolean = false;
  @Prop @Watch('change') dark: boolean = false;
  @Prop @Watch('change') scene: Scene = 'new';
  @Prop sunset: boolean = false;
  onInk: (color: string) => void = () => {};
  @State private layers: PictureLayer[] = [];
  @State private progress: number = 0;
  private shown?: PictureLayer;
  private target?: PictureLayer;
  private sequence: number = 0;
  private waiting: boolean = false;
  private fade: ShareMotion = new ShareMotion();

  aboutToAppear(): void {
    this.change();
  }

  aboutToDisappear(): void {
    this.waiting = false;
    this.fade.stop();
  }

  private change(): void {
    const dark = this.dark && this.scene !== 'private';
    if (this.target && this.target.scene === this.scene && this.target.dark === dark) return;
    this.fade.stop();
    const retained = this.layers.find((layer: PictureLayer): boolean =>
      layer.scene === this.scene && layer.dark === dark);
    if (retained) {
      this.target = retained;
      if (this.waiting) this.finish(retained);
      else this.fadeTo(retained);
      return;
    }
    const next: PictureLayer = {
      id: ++this.sequence, scene: this.scene, dark, image: picture(this.scene, dark)
    };
    this.target = next;
    this.waiting = true;
    this.progress = 0;
    this.layers = this.shown ? [this.shown, next] : [next];
  }

  private decoded(layer: PictureLayer): void {
    if (!this.waiting || layer.id !== this.target?.id) return;
    this.waiting = false;
    this.fadeTo(layer);
  }

  private fadeTo(layer: PictureLayer): void {
    // A reversal can reuse both images and start at the fraction already on screen.
    const base = this.layers[0];
    const start = this.progress;
    const end = base.id === layer.id ? 0 : 1;
    const duration = Math.round(450 * Math.abs(end - start));
    if (this.layers.length === 1 || this.still || duration === 0) {
      this.finish(layer);
      return;
    }
    const top = this.layers[1];
    this.fade.play(this.getUIContext(), duration, (fraction: number): void => {
      if (fraction >= 1) {
        this.finish(layer);
        return;
      }
      this.progress = start + (end - start) * fraction;
      this.show(this.progress >= 0.5 ? top : base);
    });
  }

  private motionChanged(): void {
    if (this.still && !this.waiting && this.target) {
      this.fade.stop();
      this.finish(this.target);
    }
  }

  private finish(layer: PictureLayer): void {
    this.waiting = false;
    this.progress = 1;
    if (this.layers.length > 1) this.layers = [layer];
    this.show(layer);
  }

  private show(layer: PictureLayer): void {
    // Change ink on the same frame as the dominant image, without passing through gray.
    if (this.shown?.id === layer.id) return;
    this.shown = layer;
    this.onInk(layer.dark || layer.scene === 'private' || layer.scene === 'public' ? '#FFFFFF' : '#1c2750');
  }

  private opacityOf(layer: PictureLayer): number {
    return this.layers.length === 2 && this.layers[0].id === layer.id ? 1 : this.progress;
  }

  private zoom(layer: PictureLayer): number {
    return this.still ? 1 : 1.03 - this.opacityOf(layer) * 0.03;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // Keep the decoded Image at its original key, including when the new layer becomes the base.
      ForEach(this.layers, (layer: PictureLayer) => {
        Stack({ alignContent: Alignment.TopStart }) {
          Image(layer.image).syncLoad(false).width('100%').height('100%').objectFit(ImageFit.Fill)
            .scale({ x: this.zoom(layer), y: this.zoom(layer) })
            .onComplete((event) => {
              // Status 0 means the data arrived. Only 1 means it has been decoded.
              if (event?.loadingStatus === 1) this.decoded(layer);
            });
          if (layer.dark && layer.scene === 'code' && this.sunset) {
            Column().width('46%').height('100%')
              .radialGradient({ center: ['30%', '63%'], radius: '72%',
                colors: [['#94000000', 0.3], [Color.Transparent, 1]] });
          }
          if (!layer.dark && layer.scene === 'public') {
            Column().width('58%').height('44%')
              .linearGradient({ direction: GradientDirection.Bottom, colors: [[Color.Transparent, 0.55],
                ['#14000000', 0.78], ['#14000000', 0.94], [Color.Transparent, 1]] });
          }
        }.width('100%').height('100%').opacity(this.opacityOf(layer));
      }, (layer: PictureLayer): string => layer.id.toString());
    }
    .width('100%').aspectRatio(1.5).clip(true).accessibilityLevel('no-hide-descendants')
    .hitTestBehavior(HitTestMode.None);
  }
}
