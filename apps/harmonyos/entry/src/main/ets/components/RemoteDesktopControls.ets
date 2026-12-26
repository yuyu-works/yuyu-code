import { LengthMetricsUnit } from '@kit.ArkUI';
import { vibrator } from '@kit.SensorServiceKit';
import type { RemoteDesktopMouseButton } from '@yuyu/kit';
import {
  DESKTOP_DISC, DESKTOP_WHEEL_THUMB, DESKTOP_WHEEL_WIDTH, desktopTextScale, overlaps, within,
} from '../state/RemoteDesktopLayout';
import type { DesktopLayout, DesktopRect } from '../state/RemoteDesktopLayout';
import type { ToolbarView } from '../state/RemoteDesktopToolbarInput';
import { RemoteDesktopWheel } from '../state/RemoteDesktopWheel';
import { MOUSE_BODY, MOUSE_LEFT, MOUSE_RIGHT, MOUSE_SPLIT, MOUSE_WHEEL } from '../theme/DesktopIconData';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import { desktopControlsStrings } from '../yuyu/RemoteDesktopStrings';
import type { DesktopControlsStrings } from '../yuyu/RemoteDesktopStrings';
import { YuyuIcon } from './YuyuIcon';

// Black at 40% under white at 14%, which shows on a white window as well as on the black bars.
const GROUND: string = '#7C4A4A4A';
const PRESSED: string = '#8C5B9AFF';
const EDGE: string = '#33FFFFFF';
// Light with a dark outline, which shows on any picture.
const MOUSE_FILL: string = '#F4F5F7';
const MOUSE_INK: string = '#17191D';
const MOUSE_MARK: string = resolveProtectedPalette(false).control;
const MOUSE_SIZE: number = 34;

export function desktopHaptic(): void {
  try {
    vibrator.startVibration(
      { type: 'preset', effectId: 'haptic.effect.soft', count: 1 },
      { id: 0, usage: 'touch' },
    ).catch((): void => {});
  } catch {
    // Not every device can vibrate.
  }
}

@Component
struct DesktopMouseGlyph {
  button: RemoteDesktopMouseButton = 'left';
  private ctx: CanvasRenderingContext2D =
    new CanvasRenderingContext2D(new RenderingContextSettings(true), LengthMetricsUnit.PX);

  private paint(): void {
    const ctx = this.ctx;
    const scale = this.getUIContext().vp2px(MOUSE_SIZE) / 24;
    ctx.resetTransform();
    ctx.scale(scale, scale);
    ctx.clearRect(0, 0, 24, 24);
    const body = new Path2D(MOUSE_BODY);
    ctx.fillStyle = MOUSE_FILL;
    ctx.fill(body);
    ctx.fillStyle = MOUSE_MARK;
    ctx.fill(new Path2D(this.button === 'left' ? MOUSE_LEFT : this.button === 'right' ? MOUSE_RIGHT : MOUSE_WHEEL));
    ctx.strokeStyle = MOUSE_INK;
    ctx.lineWidth = 1.2;
    if (this.button !== 'middle') ctx.stroke(new Path2D(MOUSE_SPLIT));
    ctx.stroke(body);
  }

  build() {
    Canvas(this.ctx).width(MOUSE_SIZE).height(MOUSE_SIZE).onReady((): void => this.paint());
  }
}

@Component
struct DesktopMouseKey {
  @Prop spot: DesktopRect;
  @Prop floating: boolean;
  @Prop label: string;
  button: RemoteDesktopMouseButton = 'left';
  onPress: (down: boolean) => void = () => {};
  @State private pressed: boolean = false;
  private touchedAt: number = 0;

  aboutToDisappear(): void {
    if (this.pressed) this.onPress(false);
  }

  private press(down: boolean): void {
    if (this.pressed === down) return;
    this.pressed = down;
    if (down) desktopHaptic();
    this.onPress(down);
  }

  build() {
    Stack() {
      Column().width(DESKTOP_DISC).height(DESKTOP_DISC).borderRadius(DESKTOP_DISC / 2)
        .backgroundColor(this.pressed ? PRESSED : GROUND)
        .border({ width: 0.75, color: EDGE });
      DesktopMouseGlyph({ button: this.button });
    }
    .width(this.spot.width).height(this.spot.height).position({ x: this.spot.x, y: this.spot.y })
    .opacity(this.floating && !this.pressed ? 0.75 : 1)
    .accessibilityGroup(true).accessibilityText(this.label)
    .onTouch((event: TouchEvent): void => {
      event.stopPropagation();
      if (event.type === TouchType.Down) {
        this.press(true);
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.touchedAt = Date.now();
        this.press(false);
      }
    })
    // A screen reader clicks without a touch.
    .onClick((): void => {
      if (this.pressed || Date.now() - this.touchedAt < 500) return;
      this.press(true);
      this.press(false);
    });
  }
}

@Component
struct DesktopWheelKey {
  @Prop spot: DesktopRect;
  @Prop floating: boolean;
  @Prop label: string;
  @Prop motion: number;
  onScroll: (deltaY: number) => void = () => {};
  @State private thumb: number = 0;
  @State private held: boolean = false;
  private finger: number = -1;
  private wheel: RemoteDesktopWheel = new RemoteDesktopWheel((deltaY: number): void => this.onScroll(deltaY));

  aboutToDisappear(): void {
    this.wheel.stop();
  }

  private letGo(): void {
    this.finger = -1;
    this.held = false;
    this.wheel.stop();
    this.getUIContext().animateTo({ duration: this.motion, curve: Curve.EaseOut }, (): void => { this.thumb = 0; });
  }

  private touch(event: TouchEvent): void {
    event.stopPropagation();
    if (event.type === TouchType.Down && this.finger === -1) {
      const down = event.changedTouches[0];
      this.finger = down.id;
      this.held = true;
      desktopHaptic();
      // A page that still glides stops now, not only once the wheel turns.
      this.onScroll(0);
      this.thumb = this.wheel.start(down.y - this.spot.height / 2);
      return;
    }
    const finger = event.changedTouches.find((touch: TouchObject): boolean => touch.id === this.finger);
    if (event.type === TouchType.Cancel || (event.type === TouchType.Up && finger)) this.letGo();
    else if (event.type === TouchType.Move && finger) this.thumb = this.wheel.move(finger.y - this.spot.height / 2);
  }

  build() {
    Stack() {
      Column().width(DESKTOP_WHEEL_WIDTH).height('100%').borderRadius(DESKTOP_WHEEL_WIDTH / 2)
        .backgroundColor(this.held ? PRESSED : GROUND)
        .border({ width: 0.75, color: EDGE });
      Column() {
        YuyuIcon({ icon: 'chevron-up', iconSize: 15, tint: MOUSE_MARK });
        YuyuIcon({ icon: 'chevron-down', iconSize: 15, tint: MOUSE_MARK });
      }
      .width(DESKTOP_WHEEL_WIDTH - 4).height(DESKTOP_WHEEL_THUMB).justifyContent(FlexAlign.Center)
      .borderRadius(DESKTOP_WHEEL_WIDTH / 2 - 2).backgroundColor(MOUSE_FILL)
      .border({ width: 1, color: MOUSE_INK }).translate({ y: this.thumb });
    }
    .width(this.spot.width).height(this.spot.height).position({ x: this.spot.x, y: this.spot.y })
    .opacity(this.floating && !this.held ? 0.75 : 1)
    .accessibilityGroup(true).accessibilityText(this.label)
    .onTouch((event: TouchEvent): void => this.touch(event));
  }
}

@Component
struct DesktopBarCell {
  @Prop palette: ThemePalette;
  @Prop spot: DesktopRect;
  @Prop icon: string;
  @Prop label: string;
  // The longest of the four names that has to stay on one line.
  @Prop ems: number;
  @Prop active: boolean = false;
  @Prop dimmed: boolean = false;
  @Prop bottom: number = 0;
  onTap: () => void = () => {};

  private ink(): string {
    if (this.dimmed) return this.palette.disabled;
    return this.active ? this.palette.primaryInk : this.palette.ink;
  }

  build() {
    Column({ space: 5 }) {
      YuyuIcon({ icon: this.icon, iconSize: 26, tint: this.ink() });
      Text(this.label).fontSize(13).maxFontScale(desktopTextScale(this.spot.width - 6, 13, this.ems)).maxLines(2)
        .textAlign(TextAlign.Center).fontColor(this.ink());
    }
    .width(this.spot.width).height(this.spot.height).position({ x: this.spot.x, y: this.spot.y })
    .padding({ left: 3, right: 3, bottom: this.bottom }).justifyContent(FlexAlign.Center)
    .stateStyles({ normal: { .opacity(1) }, pressed: { .opacity(0.5) } })
    .accessibilityGroup(true).accessibilityText(this.label.replace(/\u2060/g, ''))
    .accessibilitySelected(this.active)
    .onClick((): void => this.onTap());
  }
}

@Component
export struct RemoteDesktopControls {
  @Prop palette: ThemePalette;
  @Prop language: string;
  @Prop plan: DesktopLayout;
  // The keys that need the computer say why they do nothing without it.
  @Prop ready: boolean;
  @Prop buttons: boolean;
  @Prop zoomed: boolean;
  // The picture reaches under the toolbar.
  @Prop shaded: boolean;
  @Prop panelOpen: boolean;
  @Prop motion: number;
  onView: (view: ToolbarView) => void = () => {};
  onKeyboard: () => void = () => {};
  onPanel: () => void = () => {};
  onPress: (button: RemoteDesktopMouseButton, down: boolean) => void = () => {};
  onScroll: (deltaY: number) => void = () => {};

  private copy(): DesktopControlsStrings { return desktopControlsStrings(this.language); }

  // "All windows" may take two lines at the side.
  private ems(): number { return this.plan.sideways ? 4.45 : 6.1; }

  private inReach(spot: DesktopRect): boolean {
    return !this.panelOpen || !overlaps(spot, this.plan.panel);
  }

  private floats(spot: DesktopRect): boolean {
    return this.zoomed || within(spot, this.plan.picture);
  }

  @Builder
  private MouseKeys() {
    Stack() {
      if (this.inReach(this.plan.left)) {
        DesktopMouseKey({
          spot: this.plan.left, floating: this.floats(this.plan.left), label: this.copy().left, button: 'left',
          onPress: (down: boolean): void => this.onPress('left', down),
        });
      }
      if (this.inReach(this.plan.right)) {
        DesktopMouseKey({
          spot: this.plan.right, floating: this.floats(this.plan.right), label: this.copy().right, button: 'right',
          onPress: (down: boolean): void => this.onPress('right', down),
        });
      }
      if (this.inReach(this.plan.middle)) {
        DesktopMouseKey({
          spot: this.plan.middle, floating: this.floats(this.plan.middle), label: this.copy().middle, button: 'middle',
          onPress: (down: boolean): void => this.onPress('middle', down),
        });
      }
      if (this.inReach(this.plan.wheel)) {
        DesktopWheelKey({
          spot: this.plan.wheel, floating: this.floats(this.plan.wheel), label: this.copy().wheel, motion: this.motion,
          onScroll: (deltaY: number): void => this.onScroll(deltaY),
        });
      }
    }
    .width('100%').height('100%').hitTestBehavior(HitTestMode.None)
    .transition(TransitionEffect.OPACITY.animation({ duration: this.motion }));
  }

  build() {
    Stack() {
      if (this.shaded) {
        Column().width(this.plan.sideways ? this.plan.bar.width : '100%').height('100%')
          .position({ x: this.plan.sideways ? this.plan.bar.x : 0, y: this.plan.bar.y })
          .backgroundColor('#B3000000').hitTestBehavior(HitTestMode.None);
      }
      if (this.buttons) {
        this.MouseKeys();
      }
      DesktopBarCell({
        palette: this.palette, spot: this.plan.cells[0], icon: 'all-windows', label: this.copy().windows, ems: this.ems(),
        bottom: this.plan.sideways ? this.plan.cells[0].height - this.plan.cells[1].height : 0,
        dimmed: !this.ready, onTap: (): void => this.onView('windows'),
      });
      DesktopBarCell({
        palette: this.palette, spot: this.plan.cells[1], icon: 'show-desktop', label: this.copy().desktop, ems: this.ems(),
        dimmed: !this.ready, onTap: (): void => this.onView('desktop'),
      });
      DesktopBarCell({
        palette: this.palette, spot: this.plan.cells[2], icon: 'keyboard', label: this.copy().keyboard, ems: this.ems(),
        dimmed: !this.ready, onTap: (): void => this.onKeyboard(),
      });
      DesktopBarCell({
        palette: this.palette, spot: this.plan.cells[3], icon: 'sliders', label: this.copy().controls, ems: this.ems(),
        active: this.panelOpen, onTap: (): void => this.onPanel(),
      });
    }
    .width('100%').height('100%').hitTestBehavior(HitTestMode.None);
  }
}
