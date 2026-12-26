// The switch of every row: a soft square made for a finger. The thumb widens the moment it is
// touched, follows a drag with the track's colour blending as it goes, and springs to its side on
// release. It dresses the system's `Toggle`, which keeps the state and what a screen reader says.

import { curves } from '@kit.ArkUI';
import { vibrator } from '@kit.SensorServiceKit';

const INSET: number = 2;

export class SoftSwitch implements ContentModifier<ToggleConfiguration> {
  onColor: string;
  track: string;
  /** A size down, for a dense menu. */
  small: boolean;

  constructor(onColor: string, track: string, small: boolean = false) {
    this.onColor = onColor;
    this.track = track;
    this.small = small;
  }

  applyContent(): WrappedBuilder<[ToggleConfiguration]> {
    return wrapBuilder(SoftSwitchContent);
  }
}

@Builder
function SoftSwitchContent(config: ToggleConfiguration) {
  SoftSwitchFace({
    on: config.isOn,
    usable: config.enabled,
    onColor: (config.contentModifier as SoftSwitch).onColor,
    track: (config.contentModifier as SoftSwitch).track,
    small: (config.contentModifier as SoftSwitch).small,
    onFlip: (next: boolean): void => config.triggerChange(next),
  })
}

@Component
struct SoftSwitchFace {
  @Prop @Watch('follow') on: boolean = false;
  @Prop usable: boolean = true;
  @Prop onColor: string = '';
  @Prop track: string = '';
  @Prop small: boolean = false;
  onFlip: (next: boolean) => void = () => {};
  /** Where the thumb stands between off, 0, and on, 1. */
  @State private place: number = 0;
  @State private pressed: boolean = false;
  private dragging: boolean = false;

  aboutToAppear(): void {
    this.place = this.on ? 1 : 0;
  }

  follow(): void {
    if (!this.dragging && this.place !== (this.on ? 1 : 0)) this.settle(this.on);
  }

  private wide(): number {
    return this.small ? 36 : 42;
  }

  private tall(): number {
    return this.small ? 22 : 26;
  }

  private held(): number {
    return this.small ? 25 : 29;
  }

  private thumb(): number {
    return this.pressed ? this.held() : this.tall() - INSET * 2;
  }

  private press(): void {
    if (this.pressed) return;
    this.getUIContext().animateTo({ curve: curves.springMotion(0.22, 0.8) }, (): void => { this.pressed = true; });
  }

  private settle(on: boolean): void {
    this.dragging = false;
    this.getUIContext().animateTo({ curve: curves.springMotion(0.3, 0.68) }, (): void => {
      this.place = on ? 1 : 0;
      this.pressed = false;
    });
  }

  private release(next: boolean): void {
    this.settle(next);
    if (next === this.on) return;
    try {
      vibrator.startVibration({ type: 'preset', effectId: 'haptic.effect.soft', count: 1 }, { id: 0, usage: 'touch' })
        .catch((): void => {});
    } catch {
      // A device without a motor.
    }
    this.onFlip(next);
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column()
        .width('100%')
        .height('100%')
        .borderRadius(this.small ? 7.5 : 9)
        .backgroundColor(this.track);
      Column()
        .width('100%')
        .height('100%')
        .borderRadius(this.small ? 7.5 : 9)
        .backgroundColor(this.onColor)
        .opacity(this.place);
      Column()
        .width(this.thumb())
        .height(this.pressed ? this.tall() + 2 : this.tall() - INSET * 2)
        .borderRadius(this.pressed ? (this.small ? 7.5 : 9) : (this.small ? 5.5 : 7))
        .backgroundColor('#FFFFFF')
        .shadow({ radius: this.pressed ? 10 : 3, color: this.pressed ? '#33000000' : '#38000000', offsetY: this.pressed ? 2 : 1 })
        .translate({ x: INSET + this.place * (this.wide() - INSET * 2 - this.thumb()) });
    }
    .width(this.wide())
    .height(this.tall())
    .opacity(this.usable ? 1 : 0.45)
    .responseRegion({ x: -10, y: -10, width: this.wide() + 20, height: this.tall() + 20 })
    .accessibilityLevel('no')
    .onTouch((event: TouchEvent): void => {
      if (!this.usable) return;
      if (event.type === TouchType.Down) this.press();
      // A scroll takes the touch away without the end of a drag or a tap.
      else if (event.type === TouchType.Cancel) this.settle(this.on);
      else if (event.type === TouchType.Up && !this.dragging) this.settle(this.on);
    })
    .gesture(GestureGroup(GestureMode.Exclusive,
      PanGesture({ direction: PanDirection.Horizontal, distance: 3 })
        .onActionStart((): void => { this.dragging = true; })
        .onActionUpdate((event: GestureEvent): void => {
          const from = this.on ? 1 : 0;
          const travel = this.wide() - INSET * 2 - this.held();
          this.place = Math.min(1, Math.max(0, from + event.offsetX / travel));
        })
        .onActionEnd((): void => this.release(this.place > 0.5))
        .onActionCancel((): void => this.settle(this.on)),
      TapGesture()
        .onAction((): void => this.release(!this.on)),
    ), this.usable ? GestureMask.Normal : GestureMask.IgnoreInternal);
  }
}
