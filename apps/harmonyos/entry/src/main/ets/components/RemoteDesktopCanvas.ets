import { NodeContent } from '@kit.ArkUI';
import { watchDesktopCoast } from 'libyuyu_rd_native.so';
import { DesktopMouseAxis } from '../state/DesktopMouseAxis';
import type { DesktopAxisSample, DesktopAxisStep } from '../state/DesktopMouseAxis';
import { DesktopMouseCursor } from '../state/DesktopMouseCursor';
import { TrackpadViewport } from '@yuyu/kit';
import type { RemoteDesktopInputEvent, RemoteDesktopModifier, RemoteDesktopMouseButton, TrackpadPoint } from '@yuyu/kit';
import { RemoteDesktopGestures } from '../state/RemoteDesktopGestures';
import type { DesktopRelease } from '../state/RemoteDesktopGestures';
import type { DesktopCursorPicture } from '../state/DesktopCursorPictures';
import { DESKTOP_POINTER_CANVAS, DESKTOP_POINTER_HOTSPOT, desktopCursorImagePlacement, desktopPointerSpec } from '../state/RemoteDesktopPointer';
import type { DesktopCursorImageMetrics, DesktopCursorShape, DesktopPointerBar, DesktopPointerPoint } from '../state/RemoteDesktopPointer';
import type { DesktopRect, DesktopSize } from '../state/RemoteDesktopLayout';
import { desktopHaptic } from './RemoteDesktopControls';
import { RemoteDesktopVideoController, RemoteDesktopVideoSurface } from './RemoteDesktopVideoSurface';

function modifier(event: KeyEvent | BaseEvent, name: string): boolean {
  try {
    return event.getModifierKeyState !== undefined && event.getModifierKeyState([name]);
  } catch {
    return false;
  }
}

function mouseModifiers(event: BaseEvent): RemoteDesktopModifier[] {
  const keys: RemoteDesktopModifier[] = [];
  if (modifier(event, 'Ctrl')) keys.push('ctrl');
  if (modifier(event, 'Alt')) keys.push('alt');
  if (modifier(event, 'Shift')) keys.push('shift');
  return keys;
}

function mouseButton(value: MouseButton, sideButtons: boolean): RemoteDesktopMouseButton | undefined {
  if (value === MouseButton.Left) return 'left';
  if (value === MouseButton.Right) return 'right';
  if (value === MouseButton.Middle) return 'middle';
  if (sideButtons) {
    if (value === MouseButton.Back) return 'back';
    if (value === MouseButton.Forward) return 'forward';
  }
  return undefined;
}

function isSideButton(button: RemoteDesktopMouseButton): boolean {
  return button === 'back' || button === 'forward';
}

function cleanSideButton(event: RemoteDesktopInputEvent): RemoteDesktopInputEvent {
  if (event.kind !== 'mouseButton' || !isSideButton(event.button) || event.clicks === undefined) {
    return event;
  }
  const clean: RemoteDesktopInputEvent = {
    kind: 'mouseButton',
    button: event.button,
    action: event.action,
  };
  if (event.x !== undefined && event.y !== undefined) {
    clean.x = event.x;
    clean.y = event.y;
  }
  if (event.modifiers !== undefined) clean.modifiers = event.modifiers;
  return clean;
}

@Component
export struct RemoteDesktopCanvas {
  controller: RemoteDesktopVideoController = new RemoteDesktopVideoController();
  // One property, since two would change one after the other and give the picture a wrong shape in between.
  @Prop @Watch('layoutVideo') videoSize: DesktopSize;
  @Prop @Watch('layoutVideo') free: DesktopRect;
  @Prop @Watch('layoutVideo') mouseArea: DesktopRect | undefined = undefined;
  @Prop @Watch('layoutVideo') mouseBar: DesktopRect | undefined = undefined;
  @Prop @Watch('syncMode') trackpad: boolean = true;
  @Prop @Watch('syncMode') canControl: boolean = false;
  @Prop @Watch('syncMouse') mouseReady: boolean = false;
  // A host notice may already have reached the stage during this frame.
  acceptsMouse: (wake: boolean) => boolean = (wake: boolean): boolean => !wake;
  onWakeMove: (x: number, y: number) => void = () => {};
  @Prop @Watch('dropMouse') mouseEpoch: number = 0;
  onMouseDetected: (device: number) => void = () => {};
  @Prop @Watch('syncMode') imeOpen: boolean = false;
  @Prop @Watch('syncMode') buttons: boolean = false;
  @Prop @Watch('syncMode') mac: boolean = false;
  @Prop @Watch('syncMode') countsClicks: boolean = false;
  @Prop @Watch('syncSideButtons') sideButtons: boolean = false;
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
  @Prop hasPicture: boolean = true;
  @Prop @Watch('paintPointer') cursorIncluded: boolean = false;
  @Prop @Watch('paintPointer') cursorVisible: boolean = true;
  @Prop @Watch('paintPointer') cursorShape: DesktopCursorShape = 'arrow';
  @Prop @Watch('syncCursorPicture') cursorPictureRev: number = 0;
  cursorPictureOf: () => DesktopCursorPicture | undefined = (): DesktopCursorPicture | undefined => undefined;
  @Prop @Watch('resetView') resetId: number = 0;
  @Prop @Watch('layoutVideo') viewId: number = 0;
  onVideoLayout: (id: number) => void = () => {};
  onInput: (event: RemoteDesktopInputEvent, releaseOnly: boolean) => void = (): void => {};
  onRelease: (lostFocus: boolean) => void = (_lostFocus: boolean): void => {};
  onKeyboardFocus: () => void = (): void => {};
  onPendingTap: () => void = (): void => {};
  onPasteKey?: (event: KeyEvent) => boolean;
  onToggleChrome: () => void = (): void => {};
  onView: (zoom: number, picture: DesktopRect) => void = (): void => {};
  // The on-screen mouse buttons go through the same gestures.
  onGestures: (gestures: RemoteDesktopGestures) => void = (): void => {};

  @State private viewport: TrackpadViewport = new TrackpadViewport();
  @State private picture: DesktopRect = { x: 0, y: 0, width: 1, height: 1 };
  @State private pointerX: number = 0;
  @State private pointerY: number = 0;
  @State private inView: boolean = false;
  @State private lift: number = 0;
  @State private cursorPicture: DesktopCursorPicture | undefined = undefined;
  private pictureWidth: number = 0;
  private pictureHeight: number = 0;
  private pictureHotX: number = 0;
  private pictureHotY: number = 0;
  private areaWidth: number = 0;
  private areaHeight: number = 0;
  @State private mouseOver: boolean = false;
  @State private hidingCursor: boolean = false;
  private systemCursor?: DesktopMouseCursor;
  private axes?: DesktopMouseAxis;
  private axisDevice: number = -1;
  private coastSlot: NodeContent = new NodeContent();
  private stopCoast?: () => void;
  private mounted: boolean = false;
  private canvasReady: boolean = false;
  private dragging: boolean = false;
  private fingers: Set<number> = new Set<number>();
  private context2d: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private gestures: RemoteDesktopGestures = new RemoteDesktopGestures({
    pendingTap: (): void => this.onPendingTap(),
    clearTouches: (): void => this.fingers.clear(),
    input: (event: RemoteDesktopInputEvent, releaseOnly: boolean = false): void => {
      if (!this.canControl) return;
      if (event.kind === 'mouseButton' && isSideButton(event.button) &&
        !this.sideButtons && !releaseOnly && event.action !== 'up') return;
      this.onInput(cleanSideButton(event), releaseOnly);
    },
    release: (reason: DesktopRelease): void => {
      if (reason === 'keyboard') this.onKeyboardFocus();
      else this.onRelease(reason === 'blur');
    },
    toggleChrome: (): void => this.onToggleChrome(),
    changed: (): void => this.project(),
    held: (): void => desktopHaptic(),
  });

  aboutToAppear(): void {
    this.mounted = true;
    this.gestures.mac = this.mac;
    this.gestures.speed = this.pointerSpeed;
    this.gestures.screenWidth = this.screenWidth;
    this.gestures.mode(this.trackpad, this.canControl, this.imeOpen, this.buttons, this.countsClicks);
    this.gestures.keyboardArea(this.visibleHeight);
    this.syncCursor();
    this.syncCursorPicture();
    this.onGestures(this.gestures);
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.stopCoast?.();
    this.stopCoast = undefined;
    this.dropMouse();
    this.canvasReady = false;
    this.cursorPicture = undefined;
    this.gestures.cancel();
  }

  private layoutVideo(): void {
    this.gestures.layout(this.areaWidth, this.areaHeight, this.videoSize.width, this.videoSize.height,
      this.free, this.mouseArea, this.mouseBar);
    this.picture = this.gestures.picture;
    if (this.hasVideo()) this.onVideoLayout(this.viewId);
    this.syncSystemCursor(true);
  }

  // Glides when the keyboard comes and goes. Afterwards the picture follows the pointer at once.
  private glide(change: () => void): void {
    this.getUIContext().animateTo({ duration: this.motion, curve: Curve.EaseOut }, change);
  }

  private syncMode(): void {
    if (!this.canControl) this.dropMouse();
    this.gestures.mac = this.mac;
    this.gestures.speed = this.pointerSpeed;
    this.gestures.screenWidth = this.screenWidth;
    this.glide((): void => {
      this.gestures.mode(this.trackpad, this.canControl, this.imeOpen, this.buttons, this.countsClicks);
      this.gestures.keyboardArea(this.visibleHeight);
    });
  }

  private syncKeyboard(): void {
    this.glide((): void => {
      this.gestures.keyboardArea(this.visibleHeight);
      this.project();
    });
  }

  private syncCursor(): void {
    this.gestures.remote(this.cursorX, this.cursorY, this.rtt);
  }

  private syncCursorPicture(): void {
    const next = this.cursorPictureOf();
    if (next === this.cursorPicture) return;
    if (next !== undefined) {
      const metrics: DesktopCursorImageMetrics = {
        width: next.width, height: next.height, hotX: next.hotX, hotY: next.hotY,
      };
      const box = desktopCursorImagePlacement(0, 0, metrics);
      this.pictureWidth = box.width;
      this.pictureHeight = box.height;
      this.pictureHotX = -box.x;
      this.pictureHotY = -box.y;
    } else {
      this.pictureWidth = 0;
      this.pictureHeight = 0;
      this.pictureHotX = 0;
      this.pictureHotY = 0;
    }
    this.cursorPicture = next;
    this.paintPointer();
  }

  private resetView(): void {
    this.dropMouse();
    this.gestures.reset();
    this.syncCursor();
  }

  private project(): void {
    const next = this.gestures.viewport;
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
    this.syncSystemCursor(false);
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
    if (this.showingCursorPicture()) return;
    const spec = desktopPointerSpec(this.cursorShape);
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

  private touch(event: TouchEvent): void {
    if (event.source === SourceType.Mouse || event.sourceTool === SourceTool.MOUSE ||
      event.sourceTool === SourceTool.TOUCHPAD) return;
    if (event.type === TouchType.Down) this.axes?.reset();
    if (event.type === TouchType.Cancel) {
      this.fingers.clear();
      if (!this.gestures.mouseOver) this.gestures.cancel();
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
    event.stopPropagation();
  }

  private syncSystemCursor(force: boolean): void {
    const over = this.mounted && this.mouseReady && this.canControl && this.gestures.mouseOver && this.inView;
    if (!force && this.mouseOver === over) return;
    this.mouseOver = over;
    if (over) {
      const cursor = this.systemCursor ?? new DesktopMouseCursor();
      this.systemCursor = cursor;
      this.hidingCursor = cursor.update(this.getUIContext(), true, force);
    } else {
      this.systemCursor?.restore();
      this.hidingCursor = false;
    }
  }

  private showingCursorPicture(): boolean {
    return this.cursorPicture !== undefined && this.cursorVisible && !this.cursorIncluded;
  }

  private drawCursor(): boolean {
    return RemoteDesktopGestures.showsPointer(
      this.trackpad,
      this.controlling,
      this.cursorIncluded,
      this.buttons,
      this.cursorVisible,
      this.hasPicture,
      this.inView,
      this.mouseOver,
      this.hidingCursor,
    );
  }

  private drawCursorPicture(): boolean {
    return this.showingCursorPicture() && this.drawCursor();
  }

  private dropMouse(): void {
    this.axes?.reset();
    this.gestures.mouseGone();
    this.syncSystemCursor(false);
  }

  private syncMouse(): void {
    if (!this.mouseReady) this.dropMouse();
  }

  private syncSideButtons(): void {
    if (!this.sideButtons) this.dropMouse();
  }

  private mouse(event: MouseEvent): void {
    if (!this.mounted || event.sourceTool === SourceTool.Pen) return;
    const device = event.deviceId ?? -1;
    if (event.action === MouseAction.CANCEL || event.action === MouseAction.LEAVE_WINDOW) {
      if (device < 0 || device === this.axisDevice) this.axes?.reset();
      this.gestures.mouseCancelled(device);
      return;
    }
    const point: TrackpadPoint = { x: event.x, y: event.y };
    if (!this.mouseReady || !this.acceptsMouse(false)) {
      if (event.action === MouseAction.Move && this.acceptsMouse(true) && this.areaWidth > 0 && this.areaHeight > 0) {
        const target = this.gestures.wakeTarget(point);
        if (target) this.onWakeMove(target.x, target.y);
      }
      return;
    }
    if (!this.canControl || !this.hasVideo()) return;
    const flags = mouseModifiers(event);
    if (event.action === MouseAction.Move || event.action === MouseAction.ENTER_WINDOW ||
      event.action === MouseAction.Hover) {
      if (device !== this.axisDevice) this.axes?.reset();
      let pressed: RemoteDesktopMouseButton[] | undefined = undefined;
      if (event.action === MouseAction.Move && event.pressedButtons !== undefined) {
        pressed = [];
        for (const value of event.pressedButtons) {
          const held = mouseButton(value, this.sideButtons);
          if (held) pressed.push(held);
        }
      }
      this.gestures.mouse(point, undefined, undefined, device, flags, pressed);
    } else if (event.action === MouseAction.Press || event.action === MouseAction.Release) {
      const button = mouseButton(event.button, this.sideButtons);
      if (!button) return;
      this.axes?.reset();
      this.gestures.mouse(point, button, event.action === MouseAction.Press, device, flags);
    }
    if (this.gestures.mouseOwns(device)) this.onMouseDetected(device);
  }

  private hasVideo(): boolean {
    return this.areaWidth > 0 && this.areaHeight > 0 && this.videoSize.width > 0 && this.videoSize.height > 0;
  }

  private sendAxis(step: DesktopAxisStep | undefined, flags: RemoteDesktopModifier[]): void {
    if (!step || !this.mounted || !this.mouseReady || !this.acceptsMouse(false) || !this.hasVideo()) return;
    if (step.factor !== undefined) {
      this.gestures.mousePinch(step.point, step.factor, this.axisDevice);
    } else if (this.canControl) {
      this.gestures.wheel(step.point, step.deltaX, step.deltaY, this.axisDevice, flags);
    }
  }

  private axis(event: AxisEvent): void {
    if (!this.mounted || !this.mouseReady || !this.hasVideo() || event.sourceTool === SourceTool.Pen) return;
    const axes = this.axes ?? new DesktopMouseAxis();
    this.axes = axes;
    const sample: DesktopAxisSample = {
      phase: event.action === AxisAction.CANCEL ? 'cancel' : event.action === AxisAction.END ? 'end' :
        event.action === AxisAction.BEGIN ? 'begin' : 'update',
      source: event.sourceTool === SourceTool.TOUCHPAD ? 'touchpad' : 'mouse',
      device: event.deviceId ?? -1, x: event.x, y: event.y, scrollStep: event.scrollStep,
      density: this.getUIContext().vp2px(1),
      horizontal: event.getHorizontalAxisValue(), vertical: event.getVerticalAxisValue(),
      pinchScale: event.getPinchAxisScaleValue(),
    };
    if (sample.phase === 'begin' || sample.phase === 'update') this.axisDevice = sample.device;
    this.sendAxis(axes.step(sample, this.screenWidth, this.gestures.zoomed().width, this.mac), mouseModifiers(event));
    this.gestures.mouseAxis(sample.device, axes.holdsAnchor);
    if (this.gestures.mouseOwns(sample.device)) this.onMouseDetected(sample.device);
  }

  private watchCoast(): void {
    if (this.stopCoast || !this.mounted) return;
    try {
      this.stopCoast = watchDesktopCoast(this.coastSlot, (phase: number, dx: number, dy: number): void => {
        if (!this.mounted || !this.mouseReady || !this.canControl) return;
        const axes = this.axes;
        if (!axes) return;
        this.sendAxis(axes.coast(phase === 1 ? 'begin' : phase === 2 ? 'update' : 'end', dx, dy), []);
        this.gestures.mouseAxis(this.axisDevice, axes.holdsAnchor);
      });
    } catch { /* Normal axis events still work without system momentum. */ }
  }

  private handleHardwareKey(event: KeyEvent): boolean {
    const active = this.canControl && !this.imeOpen && !this.gestures.keyboardOpen;
    // Key-up or cancellation can still arrive here after focus has moved.
    if ((active || event.type !== KeyType.Down) && this.onPasteKey?.(event)) return true;
    if (!active) return false;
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
          .visibility(this.drawCursor() ? Visibility.Visible : Visibility.Hidden)
          .hitTestBehavior(HitTestMode.None)
          .onReady((): void => {
            this.canvasReady = true;
            this.paintPointer();
          })
        if (this.cursorPicture !== undefined) {
          Image(this.cursorPicture.bitmap)
            .width(this.pictureWidth).height(this.pictureHeight)
            .objectFit(ImageFit.Fill)
            .interpolation(ImageInterpolation.Medium)
            .syncLoad(true)
            .position({ x: this.pointerX - this.pictureHotX, y: this.pointerY - this.pictureHotY })
            .visibility(this.drawCursorPicture() ? Visibility.Visible : Visibility.Hidden)
            .hitTestBehavior(HitTestMode.None)
        }
      }.width('100%').height('100%').translate({ y: -this.lift }).hitTestBehavior(HitTestMode.None)
      ContentSlot(this.coastSlot)
    }
    .width('100%').height(this.fullHeight > 0 ? this.fullHeight : '100%').clip(true)
    .hitTestBehavior(HitTestMode.Default)
    .onAppear((): void => this.watchCoast())
    .onHover((hover: boolean): void => {
      if (!hover) this.gestures.mouseLeave();
      else this.syncSystemCursor(true);
    })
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
    .onBlur((): void => {
      // The page can already own the keyboard before ArkUI updates imeOpen.
      if (this.imeOpen || this.gestures.keyboardOpen) return;
      this.gestures.releaseHardwareKeys();
      this.axes?.reset();
      this.gestures.cancel(true);
    })
  }
}
