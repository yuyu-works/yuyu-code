import type { ShareAccess } from '@yuyu/kit';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { TurnDots } from '../../components/TurnDots';
import { YuyuIcon } from '../../components/YuyuIcon';
import { accessIcon, atLevel } from './ShareLayout';
import { levelHint, levelName } from './SharePageText';
import { minTouchRegion } from '../../theme/TouchRegion';

@Component
export struct ShareLevels {
  @Prop palette: ThemePalette;
  @Prop step: number = 2;
  @Prop scaleFactor: number = 1;
  @Prop zh: boolean = true;
  @Prop selected: ShareAccess = 'private';
  @Prop pending: ShareAccess | undefined = undefined;
  @Prop enabledState: boolean = true;
  @Prop live: boolean = false;
  @Prop still: boolean = false;
  @Prop serial: number = 0;
  onPick: (serial: number, value: ShareAccess) => void = () => {};
  @State private widthVp: number = 350;
  @State private drag: ShareAccess | undefined = undefined;
  private pressed: number = -1;
  private startX: number = 0;

  private icons(): boolean {
    return this.scaleFactor * (this.zh ? 60 : 86) + 31 <= (this.widthVp - 6) / 3;
  }

  private heightVp(): number {
    const wraps = (this.zh ? 62 : 89) * this.scaleFactor > (this.widthVp - 6) / 3 - 8;
    const stacked = this.pending !== undefined && !this.icons();
    return Math.max(48, (wraps ? 41 : 22) * this.scaleFactor + 14 + (stacked ? 17 + 4 : 0));
  }

  private pick(value: ShareAccess): void {
    const serial = this.pressed < 0 ? this.serial : this.pressed;
    this.pressed = -1;
    this.drag = undefined;
    if (this.enabledState && value !== this.selected) this.onPick(serial, value);
  }

  private place(): number {
    const level = this.live ? this.selected : (this.drag ?? this.selected);
    return level === 'private' ? 0 : level === 'code' ? 1 : 2;
  }

  @Builder
  private Level(level: ShareAccess) {
    Flex({ justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center,
      direction: this.icons() ? FlexDirection.Row : FlexDirection.Column }) {
      if (this.pending === level) {
        TurnDots({ dotGridSize: 17, color: this.palette.ink2, reduceMotion: this.still })
          .flexShrink(0).margin({ right: this.icons() ? 6 : 0, bottom: this.icons() ? 0 : 4 });
      } else if (this.icons()) {
        YuyuIcon({ icon: accessIcon(level), iconSize: 17, tint: this.selected === level ? this.palette.ink : this.palette.ink2 })
          .margin({ right: 6 });
      }
      Text(levelName(level, this.zh)).fontSize(scaledFont(15, this.step)).fontWeight(FontWeight.Medium)
        .fontColor(this.selected === level ? this.palette.ink : this.palette.ink2)
        .textAlign(TextAlign.Center).flexShrink(1);
    }
    .layoutWeight(1).height('100%').padding({ left: 3, right: 3 })
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilitySelected(this.selected === level)
    .accessibilityText(levelName(level, this.zh) + (this.pending === level ? (this.zh ? '，正在换' : ', changing') : ''))
    .accessibilityDescription(levelHint(level, this.zh))
    .responseRegion(minTouchRegion(42))
    .onClick((): void => this.pick(level));
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column().width((this.widthVp - 6) / 3).height('100%').backgroundColor(this.palette.raised)
        .borderRadius(11).shadow({ radius: 1, color: this.palette.line, offsetY: 1 })
        .translate({ x: this.place() * (this.widthVp - 6) / 3 })
        .animation({ duration: this.still ? 0 : 220, curve: Curve.EaseOut });
      Row() {
        this.Level('private');
        this.Level('code');
        this.Level('public');
      }.width('100%').height('100%');
    }
    .width('100%').height(this.heightVp()).padding(3).borderRadius(14).backgroundColor(this.palette.subtle)
    .enabled(this.enabledState).opacity(this.enabledState || this.pending ? 1 : 0.55)
    .onAreaChange((_old: Area, next: Area): void => { this.widthVp = Number(next.width); })
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) {
        this.pressed = this.serial;
        this.startX = event.changedTouches[0].x;
      } else if (event.type === TouchType.Cancel) {
        this.pressed = -1;
        this.drag = undefined;
      }
    })
    .priorityGesture(PanGesture({ direction: PanDirection.Horizontal, distance: 5 })
      .onActionUpdate((event: GestureEvent): void => {
        this.drag = atLevel(this.startX + event.offsetX, this.widthVp);
      })
      .onActionEnd((event: GestureEvent): void => {
        if (this.pressed >= 0) this.pick(atLevel(this.startX + event.offsetX, this.widthVp));
      })
      .onActionCancel((): void => { this.drag = undefined; this.pressed = -1; }));
  }
}
