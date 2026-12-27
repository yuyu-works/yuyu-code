import type { Scene } from './SharePage';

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
  @Prop still: boolean = false;
  @Prop @Watch('change') dark: boolean = false;
  @Prop @Watch('change') scene: Scene = 'new';
  @Prop sunset: boolean = false;
  @State private previous: Resource | undefined = undefined;
  @State private current: Resource = $r('app.media.share_new');
  @State private progress: number = 1;
  private generation: number = 0;

  aboutToAppear(): void {
    this.current = picture(this.scene, this.dark);
  }

  private change(): void {
    const generation = ++this.generation;
    this.previous = this.still ? undefined : this.current;
    this.current = picture(this.scene, this.dark);
    this.progress = this.still ? 1 : 0;
    if (!this.still) {
      this.getUIContext().animateTo({ duration: 450, curve: Curve.EaseInOut, onFinish: (): void => {
        if (this.generation === generation) this.previous = undefined;
      } }, (): void => { this.progress = 1; });
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.previous) {
        Image(this.previous).syncLoad(false).width('100%').height('100%').objectFit(ImageFit.Fill);
      }
      Image(this.current).syncLoad(false).width('100%').height('100%').objectFit(ImageFit.Fill)
        .scale({ x: 1.03 - this.progress * 0.03, y: 1.03 - this.progress * 0.03 }).opacity(this.progress);
      if (this.dark && this.scene === 'code' && this.sunset) {
        Column().width('46%').height('100%')
          .radialGradient({ center: ['30%', '63%'], radius: '72%',
            colors: [['#94000000', 0.3], [Color.Transparent, 1]] });
      }
      if (!this.dark && this.scene === 'public') {
        Column().width('58%').height('44%')
          .linearGradient({ direction: GradientDirection.Bottom, colors: [[Color.Transparent, 0.55],
            ['#14000000', 0.78], ['#14000000', 0.94], [Color.Transparent, 1]] });
      }
    }
    .width('100%').aspectRatio(1.5).clip(true).accessibilityLevel('no-hide-descendants')
    .hitTestBehavior(HitTestMode.None);
  }
}
