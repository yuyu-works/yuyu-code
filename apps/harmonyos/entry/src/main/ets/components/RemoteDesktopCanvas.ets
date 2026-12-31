import { TrackpadViewport } from '@yuyu/kit';
import type { RemoteDesktopInputEvent, RemoteDesktopMouseButton, TrackpadPoint } from '@yuyu/kit';
import { RemoteDesktopGestures, showsDesktopPointer } from '../state/RemoteDesktopGestures';
import { DESKTOP_POINTER_CANVAS, DESKTOP_POINTER_HOTSPOT, desktopPointerSpec } from '../state/RemoteDesktopPointer';
import type { DesktopCursorShape, DesktopPointerBar, DesktopPointerPoint } from '../state/RemoteDesktopPointer';
import type { DesktopRect, DesktopSize } from '../state/RemoteDesktopLayout';
import { desktopHaptic } from './RemoteDesktopControls';
import { RemoteDesktopVideoController, RemoteDesktopVideoSurface } from './RemoteDesktopVideoSurface';

function modifier(event: KeyEvent, name: string): boolean {
  try {
    return event.getModifierKeyState !== undefined && event.getModifierKeyState([name]);
  } catch {
    return false;
  }
}

@Component
export struct RemoteDesktopCanvas {
  controller: RemoteDesktopVideoController = new RemoteDesktopVideoController();
  // One property, since two would change one after the other and give the picture a wrong shape in between.
  @Prop @Watch('layoutVideo') videoSize: DesktopSize;
  @Prop @Watch('layoutVideo') free: DesktopRect;
  @Prop @Watch('syncMode') trackpad: boolean = true;
  @Prop @Watch('syncMode') canControl: boolean = false;
  @Prop @Watch('syncMode') imeOpen: boolean = false;
  @Prop @Watch('syncMode') buttons: boolean = false;
  @Prop @Watch('syncMode') mac: boolean = false;
  @Prop @Watch('syncMode') countsClicks: boolean = false;
  @Prop @Watch('syncMode') pointerSpeed: number = 1;
  @Prop @Watch('syncMode') screenWidth: number = 0;
  // The picture keeps its size under the system keyboard, which leaves less of it visible.
  @Prop fullHeight: number = 0;
  @Prop @Watch('syncKeyboard') visibleHeight: number = 0;
  @Prop motion: number = 0;
  @Prop @Watch('syncCursor') cursorX: number = -1;
  @Prop @Watch('syncCursor') cursorY: number = -1;
  @Prop rtt: number = 0;
  // canControl also drops while the app is inactive, which must not flash the pointer.
  @Prop controlling: boolean = false;
  @Prop cursorIncluded: boolean = false;
  @Prop cursorVisible: boolean = true;
  @Prop @Watch('paintPointer') cursorShape: DesktopCursorShape = 'arrow';
  @Prop @Watch('resetView') resetId: number = 0;
  onInput: (event: RemoteDesktopInputEvent) => void = (): void => {};
  onRelease: () => void = (): void => {};
  onPasteKey?: (event: KeyEvent) => boolean;
  onToggleChrome: () => void = (): void => {};
  onPinch: (active: boolean) => void = (): void => {};
  onView: (zoom: number, picture: DesktopRect) => void = (): void => {};
  // The on-screen mouse buttons go through the same gestures.
  onGestures: (gestures: RemoteDesktopGestures) => void = (): void => {};

  @State private viewport: TrackpadViewport = new TrackpadViewport();
  @State private picture: DesktopRect = { x: 0, y: 0, width: 1, height: 1 };
  @State private pointerX: number = 0;
  @State private pointerY: number = 0;
  @State private inView: boolean = false;
  @State private lift: number = 0;
  private areaWidth: number = 0;
  private areaHeight: number = 0;
  private wheelScale: number = 1;
  private canvasReady: boolean = false;
  private dragging: boolean = false;
  private pinching: boolean = false;
  private fingers: Set<number> = new Set<number>();
  private context2d: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private gestures: RemoteDesktopGestures = new RemoteDesktopGestures({
    input: (event: RemoteDesktopInputEvent): void => { if (this.canControl) this.onInput(event); },
    release: (): void => this.onRelease(),
    toggleChrome: (): void => this.onToggleChrome(),
    changed: (): void => this.project(),
    held: (): void => desktopHaptic(),
  });

  aboutToAppear(): void {
    this.gestures.mac = this.mac;
    this.gestures.speed = this.pointerSpeed;
    this.gestures.screenWidth = this.screenWidth;
    this.gestures.mode(this.trackpad, this.canControl, this.imeOpen, this.buttons, this.countsClicks);
    this.syncCursor();
    this.onGestures(this.gestures);
  }

  aboutToDisappear(): void {
    this.canvasReady = false;
    this.cancelTouch();
  }

  private layoutVideo(): void {
    this.gestures.layout(this.areaWidth, this.areaHeight, this.videoSize.width, this.videoSize.height, this.free);
    this.picture = this.gestures.picture;
  }

  // Glides when the keyboard comes and goes. Afterwards the picture follows the pointer at once.
  private glide(change: () => void): void {
    this.getUIContext().animateTo({ duration: this.motion, curve: Curve.EaseOut }, change);
  }

  private syncMode(): void {
    this.gestures.mac = this.mac;
    this.gestures.speed = this.pointerSpeed;
    this.gestures.screenWidth = this.screenWidth;
    this.glide((): void => {
      this.gestures.mode(this.trackpad, this.canControl, this.imeOpen, this.buttons, this.countsClicks);
    });
  }

  private syncKeyboard(): void {
    this.glide((): void => this.project());
  }

  private syncCursor(): void {
    this.gestures.remote(this.cursorX, this.cursorY, this.rtt);
  }

  private resetView(): void {
    this.wheelScale = 1;
    this.gestures.reset();
    this.syncCursor();
  }

  private project(): void {
    const next = this.gestures.viewport;
    if (!this.pinching && this.fingers.size >= 2 && next.zoom !== this.viewport.zoom) {
      this.pinching = true;
      this.onPinch(true);
    }
    if (next.zoom !== this.viewport.zoom || next.panX !== this.viewport.panX || next.panY !== this.viewport.panY) {
      this.viewport = next;
    }
    this.onView(next.zoom, this.gestures.zoomed());
    if (this.imeOpen) this.gestures.raise(this.visibleHeight);
    else this.gestures.lift = 0;
    this.lift = this.gestures.lift;
    const point = this.gestures.cursor();
    this.inView = point !== null && this.areaWidth > 0 && this.areaHeight > 0;
    if (point) {
      this.pointerX = point.x;
      this.pointerY = point.y;
    }
    if (this.dragging !== this.gestures.dragging) {
      this.dragging = this.gestures.dragging;
      this.paintPointer();
    }
  }

  private traceRoundedBar(ctx: CanvasRenderingContext2D, bar: DesktopPointerBar): void {
    const x = bar.x;
    const y = bar.y;
    const w = bar.width;
    const h = bar.height;
    const r = Math.min(bar.radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  private drawBar(ctx: CanvasRenderingContext2D, bar: DesktopPointerBar, stroke: boolean): void {
    ctx.save();
    if (bar.rotateX !== undefined && bar.rotateY !== undefined && bar.angle !== undefined) {
      ctx.translate(bar.rotateX, bar.rotateY);
      ctx.rotate(bar.angle);
    }
    this.traceRoundedBar(ctx, bar);
    if (stroke) ctx.stroke();
    else ctx.fill();
    ctx.restore();
  }

  private traceLines(ctx: CanvasRenderingContext2D, lines: DesktopPointerPoint[][]): void {
    ctx.beginPath();
    for (let i = 0; i < lines.length; i++) {
      const run = lines[i];
      if (run.length === 0) continue;
      ctx.moveTo(run[0].x, run[0].y);
      for (let j = 1; j < run.length; j++) ctx.lineTo(run[j].x, run[j].y);
      const last = run[run.length - 1];
      if (run.length > 2 && run[0].x === last.x && run[0].y === last.y) ctx.closePath();
    }
  }

  // Move a small transparent layer by its hotspot instead of repainting the video area.
  private paintPointer(): void {
    if (!this.canvasReady) return;
    const ctx = this.context2d;
    const spec = desktopPointerSpec(this.cursorShape);
    ctx.clearRect(0, 0, DESKTOP_POINTER_CANVAS, DESKTOP_POINTER_CANVAS);
    if (this.dragging) {
      ctx.beginPath();
      ctx.arc(DESKTOP_POINTER_HOTSPOT, DESKTOP_POINTER_HOTSPOT, 12, 0, 2 * Math.PI);
      ctx.fillStyle = '#5539C9F6';
      ctx.fill();
      ctx.strokeStyle = '#6CE3FF';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(DESKTOP_POINTER_HOTSPOT - spec.hotspot.x, DESKTOP_POINTER_HOTSPOT - spec.hotspot.y);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#FFFFFF';
    ctx.fillStyle = '#11151C';
    if (spec.solid) {
      ctx.lineWidth = 3.2;
      if (spec.lines.length > 0) {
        this.traceLines(ctx, spec.lines);
        ctx.stroke();
        ctx.fill();
      }
      for (let i = 0; i < spec.bars.length; i++) this.drawBar(ctx, spec.bars[i], true);
      for (let i = 0; i < spec.bars.length; i++) this.drawBar(ctx, spec.bars[i], false);
    } else {
      this.traceLines(ctx, spec.lines);
      ctx.lineWidth = 4.4;
      ctx.stroke();
      ctx.strokeStyle = '#11151C';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    ctx.restore();
  }

  private finishPinch(): void {
    if (!this.pinching) return;
    this.pinching = false;
    this.onPinch(false);
  }

  private cancelTouch(): void {
    this.fingers.clear();
    this.gestures.cancel();
    this.finishPinch();
  }

  private touch(event: TouchEvent): void {
    if (event.source === SourceType.Mouse) return;
    if (event.type === TouchType.Cancel) {
      this.cancelTouch();
      return;
    }
    if (event.type !== TouchType.Down && event.type !== TouchType.Move && event.type !== TouchType.Up) return;
    // The event lists every finger on the screen, also one that holds an on-screen mouse button.
    for (const touch of event.changedTouches) {
      if (event.type === TouchType.Down) this.fingers.add(touch.id);
      else if (event.type === TouchType.Up) this.fingers.delete(touch.id);
    }
    const active: TrackpadPoint[] = [];
    for (const touch of event.touches) {
      if (this.fingers.has(touch.id)) active.push({ x: touch.x, y: touch.y });
    }
    const up = event.changedTouches[0];
    let lifted: TrackpadPoint | undefined = undefined;
    if (event.type === TouchType.Up && up) lifted = { x: up.x, y: up.y };
    this.gestures.touch(active, event.type === TouchType.Down, lifted);
    if (this.fingers.size === 0) this.finishPinch();
    event.stopPropagation();
  }

  private mouse(event: MouseEvent): void {
    if (event.action === MouseAction.CANCEL || event.action === MouseAction.LEAVE_WINDOW) {
      this.gestures.cancel();
      return;
    }
    const point: TrackpadPoint = { x: event.x, y: event.y };
    if (event.action === MouseAction.Move) {
      this.gestures.mouse(point);
    } else if (event.action === MouseAction.Press || event.action === MouseAction.Release) {
      let button: RemoteDesktopMouseButton;
      if (event.button === MouseButton.Left) button = 'left';
      else if (event.button === MouseButton.Right) button = 'right';
      else if (event.button === MouseButton.Middle) button = 'middle';
      else return;
      this.gestures.mouse(point, button, event.action === MouseAction.Press);
    }
  }

  private axis(event: AxisEvent): void {
    if (event.action === AxisAction.END || event.action === AxisAction.CANCEL) {
      this.wheelScale = 1;
      return;
    }
    if (event.action === AxisAction.BEGIN) this.wheelScale = 1;
    const point: TrackpadPoint = { x: event.x, y: event.y };
    const scale = event.getPinchAxisScaleValue();
    if (scale > 0) {
      this.gestures.pinch(point, scale / this.wheelScale);
      this.wheelScale = scale;
    } else {
      this.gestures.wheel(point, event.getHorizontalAxisValue(), event.getVerticalAxisValue());
    }
  }

  private handleHardwareKey(event: KeyEvent): boolean {
    if (!this.canControl || this.imeOpen) return false;
    if (this.onPasteKey?.(event)) return true;
    if (event.type !== KeyType.Down && event.type !== KeyType.Up) {
      this.gestures.cancel();
      return false;
    }
    return this.gestures.key(event.keyCode, event.type === KeyType.Down, modifier(event, 'Ctrl'),
      modifier(event, 'Alt'), modifier(event, 'Shift'), event.metaKey === 1);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Stack({ alignContent: Alignment.TopStart }) {
        RemoteDesktopVideoSurface({ controller: this.controller, picture: this.picture, viewport: this.viewport })
        Canvas(this.context2d)
          .width(DESKTOP_POINTER_CANVAS).height(DESKTOP_POINTER_CANVAS)
          .position({ x: this.pointerX - DESKTOP_POINTER_HOTSPOT, y: this.pointerY - DESKTOP_POINTER_HOTSPOT })
          .visibility(this.inView && this.cursorVisible &&
            showsDesktopPointer(this.trackpad, this.controlling, this.cursorIncluded, this.buttons)
            ? Visibility.Visible : Visibility.Hidden)
          .hitTestBehavior(HitTestMode.None)
          .onReady((): void => {
            this.canvasReady = true;
            this.paintPointer();
          })
      }.width('100%').height('100%').translate({ y: -this.lift })
    }
    .width('100%').height(this.fullHeight > 0 ? this.fullHeight : '100%').clip(true)
    .hitTestBehavior(HitTestMode.Block)
    .focusable(true).defaultFocus(true).focusOnTouch(!this.imeOpen)
    .onAreaChange((_old: Area, next: Area): void => {
      this.areaWidth = Number(next.width);
      this.areaHeight = Number(next.height);
      this.layoutVideo();
    })
    .onTouch((event: TouchEvent): void => this.touch(event))
    .onMouse((event: MouseEvent): void => this.mouse(event))
    .onAxisEvent((event: AxisEvent): void => this.axis(event))
    .onKeyEvent((event: KeyEvent): boolean => this.handleHardwareKey(event))
    .onBlur((): void => this.cancelTouch())
  }
}
