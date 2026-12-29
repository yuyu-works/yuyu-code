// Every half sheet: a drawer out of the screen's bottom edge, touching the left, right and bottom
// edges and round only at the top. Drag down, tap outside or go back to put it away; drag up for
// more when it has more. In a wide window it is a card under the control that opened it.
// A side drawer instead follows a horizontal drag back to its own edge.

import { curves } from '@kit.ArkUI';
import { BOTTOM_INSET_KEY, SYSTEM_REDUCE_MOTION_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { backSteps } from '../state/BackSteps';
import { BarSize, DrawerSize, Motion, TypeSize } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import { scaledFont } from '../theme/Typography';
import { GlassButton } from './GlassParts';

/** The control a card hangs from, in vp of the window. */
export interface DrawerAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

@Component
export struct Drawer {
  @Prop side: 'bottom' | 'left' | 'right' = 'bottom';
  /** Whether it is wanted; it leaves with its motion once this turns false. */
  @Prop @Watch('onWanted') open: boolean = false;
  /** Its height at rest without the bottom inset; 0 for as tall as its content. */
  @Prop half: number = 0;
  /** The height it is pulled up to, 0 when it has no more. */
  @Prop tall: number = 0;
  @Link pulledUp: boolean;
  @Prop anchor: DrawerAnchor | undefined = undefined;
  /** Its ground; the desk unless it holds one thing to decide. */
  @Prop ground: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop closeLabel: string = '';
  @BuilderParam content: () => void = this.Nothing;
  onPutAway: () => void = () => {};
  @StorageProp(BOTTOM_INSET_KEY) private bottomInset: number = 0;
  @StorageProp(TOP_INSET_KEY) private topInset: number = 0;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private systemReduceMotion: boolean = false;
  @State private mounted: boolean = false;
  @State private out: boolean = false;
  @State private pull: number = 0;
  @State private stage: SizeOptions = { width: 0, height: 0 };
  @State private natural: number = 320;
  private round: number = 0;
  private step: number = 0;

  @Builder
  Nothing() {
  }

  aboutToAppear(): void {
    if (this.open) this.onWanted();
  }

  aboutToDisappear(): void {
    this.round++;
    backSteps.close(this.step);
    this.step = 0;
  }

  onWanted(): void {
    if (this.open === (this.step !== 0)) return;
    const round = ++this.round;
    backSteps.close(this.step);
    this.step = this.open ? backSteps.open((): void => this.onPutAway(), true, true) : 0;
    if (this.open) {
      this.pull = 0;
      this.pulledUp = false;
      this.mounted = true;
      // The panel starts beyond its edge.
      setTimeout((): void => {
        if (round !== this.round) return;
        this.move(Motion.drawerOpen, 0.12, (): void => { this.out = true; });
      }, 16);
      return;
    }
    if (!this.mounted) return;
    this.move(Motion.drawerClose, 0, (): void => { this.out = false; }, (): void => {
      if (round === this.round) this.mounted = false;
    });
  }

  private move(duration: number, bounce: number, change: () => void, done?: () => void): void {
    if (this.reduced()) {
      change();
      done?.();
      return;
    }
    this.getUIContext().animateTo({
      duration,
      curve: curves.springMotion(duration / 1000, 1 - bounce),
      onFinish: done,
    }, change);
  }

  private reduced(): boolean {
    return this.reduceMotion || this.systemReduceMotion;
  }

  private sideways(): boolean {
    return this.side !== 'bottom';
  }

  private sideWidth(): number {
    return Math.min(DrawerSize.cardWidth, Math.max(0, this.stageWidth() - 44));
  }

  private offsetX(): number {
    if (!this.sideways()) return 0;
    const sign = this.side === 'left' ? -1 : 1;
    const width = this.sideWidth();
    if (!this.out && !this.reduced()) return sign * (width + 24);
    return sign * this.pull <= 0 ? 0 : sign * Math.min(width, sign * this.pull);
  }

  private card(): boolean {
    return !this.sideways() && this.anchor !== undefined;
  }

  private hasMore(): boolean {
    return this.tall > this.half && !this.card();
  }

  private stageHeight(): number {
    return typeof this.stage.height === 'number' ? this.stage.height : 0;
  }

  private stageWidth(): number {
    return typeof this.stage.width === 'number' ? this.stage.width : 0;
  }

  private room(): number {
    return Math.max(160, this.card()
      ? this.stageHeight() - this.cardTop() - 24
      : this.stageHeight() - DrawerSize.topGap);
  }

  private bottomRoom(): number {
    return this.card() || this.sideways() ? 0 : this.bottomInset;
  }

  private resting(): number {
    const wanted = this.half <= 0 ? this.natural
      : (this.pulledUp || this.card()) && this.tall > 0 ? this.tall : this.half;
    return Math.min(wanted + this.bottomRoom(), this.room());
  }

  private panelHeight(): number {
    if (this.sideways()) return this.stageHeight();
    if (this.pull >= 0) return this.resting();
    const more = this.hasMore() && !this.pulledUp ? -this.pull : -this.pull / 8;
    return Math.min(this.resting() + more, this.room() + 24);
  }

  private cardLeft(): number {
    if (!this.card()) return 0;
    const anchor = this.anchor;
    if (anchor === undefined) return 0;
    const width = this.stageWidth();
    let x = anchor.x;
    if (x + DrawerSize.cardWidth > width - DrawerSize.cardMargin) x = anchor.x + anchor.width - DrawerSize.cardWidth;
    return Math.min(Math.max(DrawerSize.cardMargin, x),
      Math.max(DrawerSize.cardMargin, width - DrawerSize.cardWidth - DrawerSize.cardMargin));
  }

  private cardTop(): number {
    if (!this.card()) return 0;
    const anchor = this.anchor;
    if (anchor === undefined) return 0;
    const below = anchor.y + anchor.height + DrawerSize.cardGap;
    // A control low in the window opens its card from the middle instead of off its edge.
    return below > this.stageHeight() * 0.6 ? Math.max(24, this.stageHeight() * 0.24) : below;
  }

  private settle(translation: number, velocity: number): void {
    if (this.sideways()) {
      const distance = this.side === 'left' ? -translation : translation;
      if (distance > this.sideWidth() / 2) this.onPutAway();
      else this.move(Motion.drawerSettle, 0.1, (): void => { this.pull = 0; });
      return;
    }
    const thrown = translation + velocity * 0.2;
    if (thrown > 120 && !(this.hasMore() && this.pulledUp)) {
      this.onPutAway();
      return;
    }
    this.move(Motion.drawerSettle, 0.1, (): void => {
      if (this.hasMore()) {
        if (thrown > 80) this.pulledUp = false;
        else if (thrown < -60) this.pulledUp = true;
      }
      this.pull = 0;
    });
  }

  private corners(): BorderRadiuses {
    if (this.sideways()) {
      const start = this.side === 'left' ? 0 : DrawerSize.cardRadius;
      const end = this.side === 'right' ? 0 : DrawerSize.cardRadius;
      return { topLeft: start, bottomLeft: start, topRight: end, bottomRight: end };
    }
    const r = this.card() ? DrawerSize.cardRadius : DrawerSize.radius;
    const low = this.card() ? r : 0;
    return { topLeft: r, topRight: r, bottomLeft: low, bottomRight: low };
  }

  private shade(): ResourceColor {
    if (!this.out) return Color.Transparent;
    return withAlpha(this.palette.scrim, this.card() ? 0.04 : this.isDark ? 0.44 : 0.2);
  }

  private offsetY(): number {
    if (this.sideways()) return 0;
    if (this.card() || this.reduced()) return Math.max(0, this.pull);
    return this.out ? Math.max(0, this.pull) : this.panelHeight() + 24;
  }

  build() {
    if (this.mounted) {
      Stack({ alignContent: this.sideways() ? (this.side === 'left' ? Alignment.Start : Alignment.End) :
        this.card() ? Alignment.TopStart : Alignment.Bottom }) {
        Column()
          .width('100%')
          .height(this.stageHeight() + (this.sideways() ? 0 : this.topInset))
          .margin({ top: this.sideways() ? 0 : -this.topInset })
          .backgroundColor(this.shade())
          .accessibilityText(this.closeLabel).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onPutAway());

        Stack({ alignContent: Alignment.Top }) {
          Scroll() {
            Column() {
              this.content();
            }
            .width('100%')
            .height(this.half > 0 ? this.panelHeight() - this.bottomRoom() : undefined)
            .onAreaChange((_old: Area, next: Area): void => {
              if (this.half <= 0 && typeof next.height === 'number' && next.height > 0) this.natural = next.height;
            });
          }
          .width('100%')
          .height('100%')
          .align(Alignment.Top)
          .padding({ bottom: this.bottomRoom() })
          .scrollBar(BarState.Off)
          .edgeEffect(this.reduced() ? EdgeEffect.None : EdgeEffect.Spring, { alwaysEnabled: false })
          .enableScrollInteraction(this.sideways() || (this.half <= 0 && this.natural + this.bottomRoom() > this.room()));

          if (!this.sideways() && !this.card()) {
            Column()
              .width(36)
              .height(5)
              .borderRadius(2.5)
              .backgroundColor(withAlpha(this.palette.ink, 0.22))
              .margin({ top: 5 })
              .hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
          }
        }
        .width(this.sideways() ? this.sideWidth() : this.card() ? DrawerSize.cardWidth : '100%')
        .height(this.panelHeight())
        .backgroundColor(this.ground.length > 0 ? this.ground : this.palette.desk)
        .borderRadius(this.corners())
        .clip(true)
        .border({ width: this.isDark || this.card() ? 0.5 : 0, color: withAlpha(this.palette.ink, 0.1) })
        .shadow({
          radius: 20,
          color: withAlpha(this.palette.scrim, this.isDark ? 0 : this.card() ? 0.2 : 0.1),
          offsetY: this.card() ? 8 : -4,
        })
        .margin({ left: this.cardLeft(), top: this.cardTop() })
        .translate({ x: this.offsetX(), y: this.offsetY() })
        .scale(this.card() && !this.reduced() && !this.out ? { x: 0.9, y: 0.9, centerX: '0%', centerY: '0%' } : { x: 1, y: 1 })
        .opacity(this.out || (!this.card() && !this.reduced()) ? 1 : 0)
        .accessibilityLevel('no').onClick((): void => {})
        .gesture(
          PanGesture({ direction: this.sideways() ? PanDirection.Horizontal : PanDirection.Vertical, distance: 8 })
            .onActionUpdate((event: GestureEvent): void => {
              if (!this.card() && !this.reduced()) this.pull = this.sideways() ? event.offsetX : event.offsetY;
            })
            .onActionEnd((event: GestureEvent): void => {
              if (!this.card()) this.settle(this.sideways() ? event.offsetX : event.offsetY, event.velocityY);
            })
            .onActionCancel((): void => this.settle(0, 0)),
        );
      }
      .width('100%')
      .height('100%')
      .hitTestBehavior(this.open ? HitTestMode.Default : HitTestMode.None)
      .enabled(this.open)
      .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
        this.stage = next;
      });
    }
  }
}

/** A drawer's title bar: a round close button, the title in the middle and what goes at the end. */
@Component
export struct DrawerBar {
  @Prop title: string = '';
  @Prop closeLabel: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  /** What stays free at both sides of the title, for the buttons there. */
  @Prop beside: number = 96;
  @BuilderParam trail: () => void = this.Nothing;
  onClose: () => void = () => {};

  @Builder
  Nothing() {
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Text(this.title)
        .maxFontSize(scaledFont(TypeSize.navTitle, this.textSizeIndex))
        .minFontSize(Math.min(13, scaledFont(TypeSize.navTitle, this.textSizeIndex)))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .wordBreak(WordBreak.BREAK_WORD)
        .accessibilityText(this.title)
        .padding({ left: this.beside, right: this.beside });
      Row({ space: 8 }) {
        GlassButton({
          icon: 'close', label: this.closeLabel, palette: this.palette, isDark: this.isDark,
          onTap: (): void => this.onClose(),
        });
        Blank();
        this.trail();
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 18, bottom: 10 });
  }
}
