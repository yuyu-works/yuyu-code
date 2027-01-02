import {
  REMOTE_DESKTOP_MAX_CLICKS, RemoteDesktopKeyTracker, TrackpadViewport, harmonyKeyCodeToW3C,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  RemoteDesktopInputEvent, RemoteDesktopModifier, RemoteDesktopMouseAction, RemoteDesktopMouseButton, TrackpadPoint,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { DesktopKeyboardMap } from './RemoteDesktopKeyboard';
import { desktopMouseModifiers, desktopMousePan, desktopMouseWheel } from './RemoteDesktopMouse';
import { DESKTOP_KEY_ROW, desktopLift, desktopPicture } from './RemoteDesktopLayout';
import type { DesktopRect } from './RemoteDesktopLayout';
import { DESKTOP_TAP_WINDOW, RemoteDesktopTrackpadTouch } from './RemoteDesktopTrackpadTouch';
import type { DesktopTrackpadAction } from './RemoteDesktopTrackpadTouch';
import { RemoteDesktopScroll, RemoteDesktopTwoFingers, desktopScrollScale } from './RemoteDesktopTwoFingers';

export type DesktopRelease = 'keyboard' | 'cancel' | 'blur';
export interface DesktopView extends TrackpadPoint { zoom: number; }

export interface DesktopGestureSink {
  // Adds the modifiers that the keys on the screen hold to the event itself.
  input: (event: RemoteDesktopInputEvent, releaseOnly?: boolean) => void;
  pendingTap?: () => void;
  clearTouches?: () => void;
  release: (reason: DesktopRelease) => void;
  toggleChrome: () => void;
  changed: () => void;
  // A long press took hold.
  held: () => void;
}

const HOLD = 420;
const BUTTON_HOLD = 180;
const BUTTON_WINDOW = 250;
// Computers take two presses this close for a double click.
const BUTTON_ROW = 500;
const MOUSE_ROW_DISTANCE = 4;
const SLOP = 6;
// A second finger this soon after the first makes it one of two. Until then the first one moves nothing.
const JOIN_TIME = 100;
// About a frame.
const GLIDE_STEP = 16;

type ButtonEvent = Extract<RemoteDesktopInputEvent, { kind: 'mouseButton' }> & TrackpadPoint;

interface MouseClickRow {
  button: RemoteDesktopMouseButton;
  at: TrackpadPoint;
  pressedAt: TrackpadPoint;
  time: number;
  count: number;
}

// Matches Android drawsPointer: never stack a second visible pointer, keep trackpad and hidden-system-mouse
// pointers visible even when the host reports visible=false (e.g. headless Windows).
export function showsDesktopPointer(
  trackpad: boolean,
  control: boolean,
  cursorIncluded: boolean,
  buttons: boolean,
  cursorVisible: boolean = true,
  hasPicture: boolean = true,
  inView: boolean = true,
  mouseOver: boolean = false,
  hidingCursor: boolean = false,
): boolean {
  if (!hasPicture || !inView) return false;
  if (cursorIncluded && cursorVisible) return false;
  if (control && mouseOver) return hidingCursor;
  if (control && trackpad) return true;
  if (cursorIncluded) return false;
  if (control) return buttons;
  return cursorVisible;
}

function distance(a: TrackpadPoint, b: TrackpadPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function alike(a: number, b: number): boolean { return Math.abs(a - b) < b / 100; }

// All touch and pointer positions are in local vp.
export class RemoteDesktopGestures {
  static showsPointer(
    trackpad: boolean,
    control: boolean,
    cursorIncluded: boolean,
    buttons: boolean,
    cursorVisible: boolean = true,
    hasPicture: boolean = true,
    inView: boolean = true,
    mouseOver: boolean = false,
    hidingCursor: boolean = false,
  ): boolean {
    return showsDesktopPointer(
      trackpad, control, cursorIncluded, buttons, cursorVisible, hasPicture, inView, mouseOver, hidingCursor,
    );
  }
  viewport = new TrackpadViewport();
  // Where the picture is without zoom.
  picture: DesktopRect = { x: 0, y: 0, width: 1, height: 1 };
  // The computer is a Mac, which has other shortcut keys.
  mac = false;
  // How far the picture is moved up to make room for the keyboard.
  lift = 0;
  // Multiplies how far a finger takes the pointer in pointer mode.
  speed = 1;
  // How wide the computer's screen is in its own points, or 0 if it did not say.
  screenWidth = 0;
  private readonly sink: DesktopGestureSink;
  private readonly keys = new RemoteDesktopKeyTracker();
  private readonly keyboard = new DesktopKeyboardMap();
  // One finger in pointer mode.
  private readonly trackpad = new RemoteDesktopTrackpadTouch();
  private trackpadTimer = -1;
  // Two fingers, and the page they scroll.
  private readonly pair = new RemoteDesktopTwoFingers();
  private readonly page = new RemoteDesktopScroll();
  private glideTimer = -1;
  // Down on the computer, each with the click it went down as, and down on the screen of the phone.
  private readonly buttons = new Map<RemoteDesktopMouseButton, number>();
  private readonly pressed = new Set<RemoteDesktopMouseButton>();
  private width = 1;
  private keepView = false;
  private height = 1;
  private desktopWidth = 1;
  private desktopHeight = 1;
  private place = '';
  private pad = true;
  private control = false;
  private ime = false;
  private shown = false;
  // The computer takes which click in a row one is, so that none waits for the next.
  private counts = false;
  private positioned = false;
  // When a finger last pushed the pointer, and where the computer last said it is.
  private pushedAt = 0;
  private told: TrackpadPoint = { x: -1, y: -1 };
  private toldTimer = -1;
  // The most fingers there were since the first came down, and how many there were last.
  private fingers = 0;
  private present = 0;
  private origin: TrackpadPoint = { x: 0, y: 0 };
  private previous = this.origin;
  // Where on the desktop two fingers came down.
  private aim = this.origin;
  private started = 0;
  private moved = false;
  private second = false;
  private held = false;
  // The touch ended a glide, so it is no tap.
  private caught = false;
  // Runs while a finger that slides waits for a second one, and what it did to the pointer by then.
  private joinTimer = -1;
  private early: DesktopTrackpadAction[] = [];
  // The finger holds the left button itself, or only moves the pointer for an on-screen button.
  private grabbing = false;
  private steering = false;
  // Runs while another click can follow the last one. That one waits for it, unless it was counted.
  private clickTimer = -1;
  // Normalized desktop position at lift. An on-screen button clicks at the pointer.
  private clickAt: TrackpadPoint | undefined = undefined;
  private clickByButton = false;
  // How many clicks there were in a row, and the first of them.
  private clicks = 0;
  private first?: ButtonEvent;
  private firstSticky?: RemoteDesktopModifier[];
  private mouseClick?: MouseClickRow;
  private mousePoint?: TrackpadPoint;
  // Window-space mouse coordinates parked only when a layout/keyboard/zoom reflow pushes the picture away.
  private parkedMouse?: TrackpadPoint;
  private lastMouse?: TrackpadPoint;
  private mouseDevice = -1;
  private ignoreEcho = false;
  private readonly hardware = new Set<RemoteDesktopMouseButton>();
  private free: DesktopRect = { x: 0, y: 0, width: 1, height: 1 };
  private mouseArea: DesktopRect = this.free;
  private mouseBar?: DesktopRect;
  private keyboardBottom = Infinity;
  // After mouse input the projected cursor already includes the keyboard lift.
  // Preserve that lift through handoffs until the geometry changes.
  private keepMouseLift = false;
  private keyboardFrameActive = false;
  private edgeTimer = -1;
  private axisAnchored = false;
  private holdTimer = -1;
  private buttonTimer = -1;
  private buttonAgain = false;

  constructor(sink: DesktopGestureSink) {
    this.sink = sink;
  }

  get dragging(): boolean { return this.buttons.size > 0; }

  // Without the free part of the screen, nothing covers any of it.
  layout(
    width: number, height: number, desktopWidth: number, desktopHeight: number,
    free: DesktopRect = { x: 0, y: 0, width, height },
    mouseArea: DesktopRect = free, mouseBar?: DesktopRect,
  ): void {
    if (width <= 0 || height <= 0) return;
    const old = this.mouseArea;
    const activeMouse = this.mousePoint ?? this.parkedMouse;
    const oldEdge = this.mouseEdge(activeMouse);
    const oldBar = this.mouseBar?.y;
    this.mouseArea = mouseArea;
    this.mouseBar = mouseBar;
    const place = [width, height, free.x, free.y, free.width, free.height].join();
    const videoWidth = desktopWidth > 0 ? desktopWidth : 16;
    const videoHeight = desktopHeight > 0 ? desktopHeight : 9;
    if (place === this.place && videoWidth === this.desktopWidth && videoHeight === this.desktopHeight) {
      if (old.x !== mouseArea.x || old.y !== mouseArea.y || old.width !== mouseArea.width ||
          oldBar !== mouseBar?.y || oldEdge !== this.mouseEdge(activeMouse)) {
        // The desktop may already be panned to the old toolbar edge.
        if (!this.reprojectMouseForLayout(true)) {
          this.keyboardFrameActive = false;
          const next = this.framed();
          // A toolbar that comes back must not cover the pointer.
          const smaller = mouseArea.width < old.width || (mouseBar !== undefined && oldBar === undefined);
          this.update(smaller && this.pad && this.control && !this.keepView ? next.withEdgeFollowPan() : next);
        }
      }
      return;
    }
    const picture = desktopPicture(width, height, videoWidth / videoHeight, free);
    // The computer makes the video smaller or larger as the connection allows, which leaves the picture in
    // its place but for rounding. What the fingers do goes on.
    const stays = place === this.place && alike(picture.width, this.picture.width) &&
      alike(picture.height, this.picture.height);
    // Hot-plug can change the space left by the on-screen buttons while a
    // finger owns a drag. Only a new window or video geometry cancels it.
    const resized = width !== this.width || height !== this.height ||
      !alike(videoWidth / videoHeight, this.desktopWidth / this.desktopHeight);
    if (resized && (this.fingers || this.dragging || this.page.gliding || this.clickTimer !== -1 ||
      this.trackpadTimer !== -1)) this.cancel();
    this.free = free;
    this.place = place;
    this.width = width;
    this.height = height;
    this.desktopWidth = videoWidth;
    this.desktopHeight = videoHeight;
    this.picture = picture;
    if (resized) this.keepMouseLift = false;
    // Turning the phone must not leave the pointer out of sight.
    if (!this.reprojectMouseForLayout(true, true)) {
      this.keyboardFrameActive = false;
      const viewport = this.framed();
      this.update(!stays && this.pad && this.control && !this.keepView ? viewport.withEdgeFollowPan() : viewport);
    }
  }

  private framed(whole = this.mouseOver || (!this.ime && !this.mouseBar)): TrackpadViewport {
    // With the toolbar away, fingers get the edges that a mouse has.
    const free = whole ? this.mouseArea : this.free;
    const bottom = whole ? this.mouseEdge() : free.y + free.height;
    const picture = this.picture;
    return this.viewport.withFrame({
      left: (free.x - picture.x) / picture.width, top: (free.y - picture.y) / picture.height,
      right: (free.x + free.width - picture.x) / picture.width,
      bottom: (bottom - picture.y) / picture.height,
    });
  }

  get keyboardOpen(): boolean { return this.ime; }

  // Transfer focus at the toolbar tap, before a paste read can finish or ArkUI reports blur.
  openKeyboard(): void {
    if (!this.control || this.ime) return;
    this.cancelTouch(true);
    for (const button of Array.from(this.buttons.keys())) {
      if (!this.hardware.has(button)) this.button(button, 'cancel');
    }
    this.releaseHardwareKeys();
    this.ime = true;
    this.sink.release('keyboard');
  }

  mode(trackpad: boolean, control: boolean, ime: boolean, buttons = false, counts = false): void {
    if (this.pad === trackpad && this.control === control && this.ime === ime && this.shown === buttons &&
      this.counts === counts) return;
    if (control && ime) this.openKeyboard();
    if (this.control && control && (this.mouseOver || this.parkedMouse !== undefined ||
      (ime === this.ime && !this.pressed.size)) && trackpad === this.pad && counts === this.counts) {
      this.ime = ime;
      this.shown = buttons;
      if (!this.ime && this.keyboardFrameActive) {
        this.keyboardFrameActive = false;
        this.viewport = this.framed();
      }
      this.sink.changed();
      return;
    }
    // The host must see a completed tap while its physical modifiers are still down.
    if (this.control && control) {
      this.flushClick();
      this.finishPreviousTap();
    }
    this.cancel();
    if (this.pad !== trackpad || this.control !== control) {
      this.ignoreEcho = false;
      this.lastMouse = undefined;
    }
    this.pad = trackpad;
    this.control = control;
    this.ime = ime;
    this.shown = buttons;
    this.counts = this.trackpad.counts = counts;
    if (this.keyboardFrameActive && (!this.ime || !this.control)) {
      this.keyboardFrameActive = false;
      this.viewport = this.framed();
    }
    this.sink.changed();
  }

  // `rtt`: how many milliseconds a message takes to the computer and back, if that is known.
  remote(x: number, y: number, rtt = 0): void {
    this.told = { x, y };
    if (this.toldTimer === -1) this.catchUp(rtt);
  }

  // Right after a finger pushed the pointer, the computer still says where it was before, and a click
  // that does not wait would go there. The times are the iPhone's.
  private catchUp(rtt: number): void {
    if (this.mouseOver || this.dragging || this.fingers > 0) return;
    // The current pointer is the target of the legacy tap waiting for a second one.
    if (!this.counts && this.trackpad.deadline !== undefined) return;
    const late = Math.min(1200, Math.max(180, rtt * 1.5 + 80));
    const wait = this.pushedAt + late - Date.now();
    if (wait > 0 && wait <= late) {
      this.toldTimer = setTimeout((): void => {
        this.toldTimer = -1;
        this.catchUp(rtt);
      }, wait);
      return;
    }
    this.positioned = this.told.x >= 0 && this.told.y >= 0;
    if (!this.positioned) {
      this.sink.changed();
      return;
    }
    this.update(this.viewport.withRemoteCursor(this.told.x, this.told.y, this.pad && this.control && !this.keepView));
  }

  // Keeps the pointer in the part of the screen that the keyboard leaves. A finger that points at the
  // picture itself must not have it move away.
  raise(visible: number): void {
    if (this.mouseOver || this.keepMouseLift) return;
    const point = this.cursor();
    if (!point || (!this.pad && this.fingers > 0)) return;
    this.lift = desktopLift(point.y, this.zoomed(), visible);
  }

  // A smaller picture may no longer cover the keyboard. Keep the lift fixed during edge pan.
  private limitMouseLift(): void {
    if (!this.ime || this.lift === 0) return;
    const picture = this.zoomed();
    this.lift = Math.max(0, Math.min(this.lift, picture.y + picture.height - this.keyboardBottom));
  }

  // The picture as it is shown, which can reach past the screen.
  zoomed(): DesktopRect {
    const start = this.project(0, 0);
    const zoom = this.viewport.zoom;
    return { x: start.x, y: start.y, width: this.picture.width * zoom, height: this.picture.height * zoom };
  }

  // The center of the window can differ from the center of the fitted picture.
  view(box: DesktopRect = this.zoomed()): DesktopView {
    return { zoom: this.viewport.zoom, x: (this.width / 2 - box.x) / box.width, y: (this.height / 2 - box.y) / box.height };
  }

  restore(view?: DesktopView): void {
    const zoom = view?.zoom ?? 1;
    const box = this.picture;
    this.keepView = zoom > 1;
    const next = new TrackpadViewport({
      zoom, frame: this.viewport.frame, cursorX: this.viewport.cursorX, cursorY: this.viewport.cursorY,
      panX: (view?.x ?? 0.5) + (box.x + (box.width - this.width) / 2) / (box.width * zoom),
      panY: (view?.y ?? 0.5) + (box.y + (box.height - this.height) / 2) / (box.height * zoom),
    });
    if (next.zoom !== this.viewport.zoom || Math.abs(next.panX - this.viewport.panX) > 1e-9 ||
        Math.abs(next.panY - this.viewport.panY) > 1e-9) this.displayLost();
    this.update(next);
  }

  // Counts from the picture's own place, before it moves up for the keyboard.
  cursor(): TrackpadPoint | null {
    if (this.mousePoint) return { x: this.mousePoint.x, y: this.mousePoint.y + this.lift };
    if (!this.pad && !this.positioned && !(this.control && this.shown)) return null;
    const point = this.project(this.viewport.cursorX, this.viewport.cursorY);
    return point.x < 0 || point.x > this.width || point.y < 0 || point.y > this.height + this.lift ? null : point;
  }

  private project(x: number, y: number): TrackpadPoint {
    const point = this.viewport.desktopToViewportNormalized(x, y);
    return { x: this.picture.x + this.picture.width * point.x, y: this.picture.y + this.picture.height * point.y };
  }

  private update(viewport: TrackpadViewport): void {
    if (viewport.zoom !== this.viewport.zoom) this.keepMouseLift = false;
    this.viewport = viewport;
    this.sink.changed();
  }

  private push(viewport: TrackpadViewport): void {
    this.pushedAt = Date.now();
    this.update(viewport);
  }

  private inside(point: TrackpadPoint): boolean {
    const picture = this.zoomed();
    const top = picture.y - this.lift;
    return point.x >= picture.x && point.x <= picture.x + picture.width &&
      point.y >= top && point.y <= top + picture.height;
  }

  private target(point: TrackpadPoint): TrackpadPoint {
    return this.viewport.screenToDesktopNormalized(point.x, point.y, this.picture.x, this.picture.y - this.lift,
      this.picture.width, this.picture.height);
  }

  private absolute(point: TrackpadPoint): void {
    this.moveCursor(this.target(point));
  }

  private moveCursor(p: TrackpadPoint): void {
    this.positioned = true;
    this.update(this.viewport.withRemoteCursor(p.x, p.y, false));
    this.sink.input({ kind: 'mouseMove', x: p.x, y: p.y });
  }

  // `clicks` tells a computer that counts which click in a row this is. One that follows the first takes
  // over its modifiers, since a key that was tapped once gave them to that one only.
  private button(
    button: RemoteDesktopMouseButton, request: RemoteDesktopMouseAction | 'cancel', clicks = 0, follows = false,
    modifiers?: RemoteDesktopModifier[],
  ): void {
    // A release belongs to its press. Cancellation releases only a press already sent.
    const action = request === 'cancel' ? 'up' : request;
    const count = action === 'up' ? this.buttons.get(button) : clicks;
    if (count === undefined || (action === 'down' && this.buttons.has(button))) return;
    if (action === 'down') this.buttons.set(button, count);
    else if (action === 'up') this.buttons.delete(button);
    // Without a target the host can act on a different display under its system cursor.
    const event: ButtonEvent = {
      kind: 'mouseButton', button, action, x: this.viewport.cursorX, y: this.viewport.cursorY,
    };
    if (count > 0) event.clicks = count;
    const held = modifiers ?? [];
    const sticky = follows ? this.firstSticky?.filter(key => !held.includes(key)) : undefined;
    if (sticky?.length) event.modifiers = held.concat(sticky);
    else if (held.length) event.modifiers = held;
    this.sink.input(event, request === 'cancel');
    if (clicks > 0 && !follows) {
      this.first = event;
      // Only the on-screen keys added by the sink carry over to the next click.
      this.firstSticky = event.modifiers?.filter(key => !held.includes(key));
    }
    this.sink.changed();
  }

  get mouseOver(): boolean { return this.mousePoint !== undefined; }

  mouseOwns(device: number): boolean {
    return this.mouseDevice === device && (this.mouseOver || this.hardware.size > 0);
  }

  // Pan limits always use the toolbar top. Only hit testing and speed depend on x.
  private mouseEdge(point?: TrackpadPoint): number {
    const bar = this.mouseBar;
    if (bar && (!point || (point.x >= bar.x && point.x < bar.x + bar.width))) return bar.y;
    return this.mouseArea.y + this.mouseArea.height;
  }

  private inMouseBounds(point: TrackpadPoint): boolean {
    const box = this.mouseArea;
    return point.x >= box.x && point.x < box.x + box.width && point.y >= box.y &&
      point.y < Math.min(this.mouseEdge(point), this.keyboardBottom);
  }

  private hit(point: TrackpadPoint): boolean {
    return this.inMouseBounds(point) && this.inside(point);
  }

  // Resolve a wake move without taking ownership or starting a pan.
  wakeTarget(point: TrackpadPoint): TrackpadPoint | undefined {
    return this.hit(point) ? this.target(point) : undefined;
  }

  private stopEdge(): void {
    if (this.edgeTimer !== -1) clearTimeout(this.edgeTimer);
    this.edgeTimer = -1;
  }

  // A two-finger gesture owns its starting point until the system lets go.
  mouseAxis(device: number, anchored: boolean): void {
    if (!this.mousePoint || this.mouseDevice !== device) return;
    this.axisAnchored = anchored;
    if (!anchored) this.followEdge();
  }

  private followEdge(): void {
    if (this.edgeTimer !== -1 || this.axisAnchored || !this.mousePoint || this.viewport.zoom <= 1) return;
    // A stream of moves can be faster than the frame rate. Keep the deadline
    // and use the latest window coordinates, keyboard and zoom at that frame.
    this.edgeTimer = setTimeout((): void => {
      this.edgeTimer = -1;
      const point = this.mousePoint;
      if (!point || !this.control || this.axisAnchored) return;
      if (!this.hit(point)) { this.parkMouse(); return; }
      const next = desktopMousePan(this.viewport, point, this.picture, this.mouseArea, this.lift,
        Math.min(this.mouseEdge(), this.keyboardBottom), Math.min(this.mouseEdge(point), this.keyboardBottom));
      if (next.panX === this.viewport.panX && next.panY === this.viewport.panY) return;
      this.viewport = next;
      if (this.ime && Number.isFinite(this.keyboardBottom)) this.keyboardFrameActive = true;
      this.reprojectMouse();
    }, GLIDE_STEP);
  }

  private parkMouse(): void {
    this.axisAnchored = false;
    this.stopEdge();
    if (!this.mousePoint) return;
    this.parkedMouse = this.mousePoint;
    this.keepMouseLift = this.ime;
    this.mousePoint = undefined;
    this.sink.changed();
  }

  private reprojectMouse(): void {
    const point = this.mousePoint;
    if (!point) return;
    if (!this.hit(point)) { this.parkMouse(); return; }
    this.absolute(point);
    this.followEdge();
  }

  private reprojectMouseForLayout(reframe: boolean, limitLift = false): boolean {
    const point = this.mousePoint ?? this.parkedMouse;
    if (!point || !this.control) return false;
    const wasOver = this.mousePoint !== undefined;
    const previousViewport = this.viewport;
    const previousLift = this.lift;
    const previousKeyboardFrame = this.keyboardFrameActive;
    if (reframe) {
      this.keyboardFrameActive = false;
      this.viewport = this.framed(true);
    }
    if (limitLift) {
      this.limitMouseLift();
      if (this.keyboardFrameActive && this.lift !== previousLift) {
        this.viewport = this.keyboardFramed();
      }
    }
    if (!this.hit(point)) {
      if (wasOver) {
        this.parkMouse();
        return true;
      }
      this.viewport = previousViewport;
      this.lift = previousLift;
      this.keyboardFrameActive = previousKeyboardFrame;
      return false;
    }
    this.mousePoint = point;
    this.parkedMouse = undefined;
    this.absolute(point);
    this.followEdge();
    return true;
  }

  private keyboardViewport(
    zoom: number, panX: number, panY: number, whole: boolean, useKeyboard: boolean, lift: number,
  ): TrackpadViewport {
    const free = whole ? this.mouseArea : this.free;
    const baseBottom = whole ? this.mouseEdge() : free.y + free.height;
    const picture = this.picture;
    const left = (free.x - picture.x) / picture.width;
    const right = (free.x + free.width - picture.x) / picture.width;
    const normalTop = (free.y - picture.y) / picture.height;
    const normalBottom = (baseBottom - picture.y) / picture.height;
    let top = normalTop;
    let bottom = normalBottom;
    if (useKeyboard && zoom > 1.0001 && picture.height > 0 && this.ime && Number.isFinite(this.keyboardBottom)) {
      const kbEdge = Math.min(baseBottom, this.keyboardBottom);
      const kbTop = (free.y + lift - picture.y) / picture.height;
      const kbBottom = (kbEdge + lift - picture.y) / picture.height;
      const normalFirst = (0.5 - normalTop) / zoom;
      const normalLast = 1 - (normalBottom - 0.5) / zoom;
      const normalMin = normalFirst <= normalLast
        ? normalFirst : Math.max(normalLast, Math.min(normalFirst, 0.5));
      const normalMax = normalFirst <= normalLast ? normalLast : normalMin;
      const kbFirst = (0.5 - kbTop) / zoom;
      const kbLast = 1 - (kbBottom - 0.5) / zoom;
      const kbMin = kbFirst <= kbLast
        ? kbFirst : Math.max(kbLast, Math.min(kbFirst, 0.5));
      const kbMax = kbFirst <= kbLast ? kbLast : kbMin;
      const allowedMin = Math.min(normalMin, kbMin);
      const allowedMax = Math.max(normalMax, kbMax);
      top = 0.5 - allowedMin * zoom;
      bottom = 0.5 + (1 - allowedMax) * zoom;
    }
    return new TrackpadViewport({
      cursorX: this.viewport.cursorX, cursorY: this.viewport.cursorY,
      zoom, panX, panY,
      frame: { left, top, right, bottom },
    });
  }

  private keyboardFramed(): TrackpadViewport {
    const hasMouse = this.mouseOver || this.parkedMouse !== undefined;
    if (!hasMouse || !this.ime || !Number.isFinite(this.keyboardBottom) || this.viewport.zoom <= 1.0001) {
      this.keyboardFrameActive = false;
      return this.framed();
    }
    this.keyboardFrameActive = true;
    return this.keyboardViewport(this.viewport.zoom, this.viewport.panX, this.viewport.panY, true, true, this.lift);
  }

  keyboardArea(visible: number): void {
    const previous = this.keyboardBottom;
    const previousLift = this.lift;
    const hadKeyboardFrame = this.keyboardFrameActive;
    this.keyboardBottom = this.ime && visible > 0 ? Math.max(0, visible - DESKTOP_KEY_ROW) : Infinity;
    if (this.keyboardBottom !== previous) this.keepMouseLift = false;
    // Re-evaluate avoidance once on a keyboard change. Repeatedly applying it
    // on each pan tick would lift the picture away from the mouse.
    const openingSpace = this.keyboardBottom > previous;
    if (!this.ime) {
      this.lift = 0;
      this.keyboardFrameActive = false;
      const reframe = openingSpace || hadKeyboardFrame;
      if (reframe) this.viewport = this.framed();
      if (!this.reprojectMouseForLayout(reframe) && (reframe || this.lift !== previousLift)) {
        this.sink.changed();
      }
      return;
    }
    if (visible > 0 && this.keyboardBottom !== previous) {
      const parked = this.parkedMouse &&
        (this.viewport.zoom > 1.0001 ? this.inMouseBounds(this.parkedMouse) : this.hit(this.parkedMouse))
        ? this.parkedMouse : undefined;
      const point = this.mousePoint ?? parked;
      if (point) {
        const box = this.zoomed();
        const nextLift = desktopLift(point.y, box, visible);
        this.lift = Math.max(0, Math.min(nextLift, box.y + box.height - this.keyboardBottom));
        if (!this.mousePoint && !this.inside(point)) {
          this.lift = previousLift;
          this.limitMouseLift();
        }
      } else if (this.viewport.zoom > 1.0001) {
        this.limitMouseLift();
      }
    }
    const hasMouse = this.mouseOver || this.parkedMouse !== undefined;
    const keepZoomed = openingSpace && Number.isFinite(this.keyboardBottom) &&
      hasMouse && this.viewport.zoom > 1.0001;
    const resetFrame = openingSpace && !keepZoomed;
    if (keepZoomed) {
      this.viewport = this.keyboardFramed();
    } else if (resetFrame || (!hasMouse && hadKeyboardFrame)) {
      this.keyboardFrameActive = false;
      this.viewport = this.framed();
    }
    if (!this.reprojectMouseForLayout(resetFrame) &&
        (openingSpace || (!hasMouse && hadKeyboardFrame) || this.lift !== previousLift)) {
      this.sink.changed();
    }
  }

  mouseLeave(): void {
    this.axisAnchored = false;
    this.stopEdge();
    this.parkedMouse = undefined;
    if (!this.mousePoint) return;
    this.keepMouseLift = this.ime;
    this.mousePoint = undefined;
    this.sink.changed();
  }

  mouseGone(): void {
    this.mouseLeave();
    for (const button of this.hardware) this.button(button, 'cancel');
    this.hardware.clear();
    this.mouseClick = undefined;
    this.lastMouse = undefined;
    this.ignoreEcho = false;
  }

  displayLost(): void {
    this.sink.clearTouches?.();
    this.mouseGone();
    this.cancelTouch();
    this.second = this.buttonAgain = false;
    this.clicks = 0;
    this.first = undefined;
    this.firstSticky = undefined;
    for (const button of Array.from(this.buttons.keys())) this.button(button, 'cancel');
  }

  mouseCancelled(device: number): void {
    // A late window exit must not cancel the finger that took over.
    if ((device === this.mouseDevice || device < 0) && (this.lastMouse || this.parkedMouse) && !this.ignoreEcho) {
      this.takeTouch();
    }
  }

  // An axis pinch changes only the local view, including while viewing without control.
  mousePinch(point: TrackpadPoint, factor: number, device: number): void {
    if (!this.hit(point)) return;
    if (this.control) this.takeMouse(point, device);
    this.applyPinch(point, factor);
    if (this.control) {
      const previousLift = this.lift;
      this.limitMouseLift();
      if (this.keyboardFrameActive && this.lift !== previousLift) {
        this.viewport = this.keyboardFramed();
      }
      if (!this.hit(point)) {
        this.parkMouse();
        return;
      }
      const p = this.target(point);
      this.positioned = true;
      this.push(this.viewport.withRemoteCursor(p.x, p.y, false));
    }
  }

  private takeTouch(): void {
    const previous = this.lastMouse;
    this.mouseGone();
    // A synthesized ENTER at the old coordinates can precede the old UP.
    this.lastMouse = previous;
    this.ignoreEcho = previous !== undefined;
  }

  private takeMouse(point: TrackpadPoint, device: number): TrackpadPoint {
    this.keepView = false;
    // Flushing a tap can synchronously update keyboard avoidance. Resolve the
    // mouse against the visible picture and keep that picture still through release.
    const target = this.target(point);
    if (this.mouseDevice !== device) this.mouseGone();
    const takeover = !this.mouseOver && !this.hardware.size;
    this.parkedMouse = undefined;
    this.mousePoint = this.hit(point) ? point : undefined;
    if (takeover) {
      this.cancelTouch(true);
      for (const held of Array.from(this.buttons.keys())) this.button(held, 'up');
    }
    this.mouseDevice = device;
    this.ignoreEcho = false;
    this.lastMouse = point;
    this.axisAnchored = false;
    if (!this.mousePoint) this.stopEdge();
    this.stopGlide();
    return target;
  }

  mouse(point: TrackpadPoint, button?: RemoteDesktopMouseButton, down?: boolean, device = -1,
    flags: RemoteDesktopModifier[] = [], pressed?: RemoteDesktopMouseButton[]): void {
    if (!this.control || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    if (button && !down && (device !== this.mouseDevice || !this.hardware.has(button))) return;
    if (!button && this.ignoreEcho && this.mouseDevice === device && this.lastMouse &&
        distance(this.lastMouse, point) < 0.5) return;
    // A drag can return to its starting point. Measure it from this press,
    // keeping the first click as the anchor between presses.
    if (!this.counts && this.mouseClick && device === this.mouseDevice) {
      const origin = this.hardware.has('left') ? this.mouseClick.pressedAt : this.mouseClick.at;
      if (distance(origin, point) > MOUSE_ROW_DISTANCE) this.mouseClick = undefined;
    }
    // A second button can change during a drag without another press
    // callback. Never begin a drag from a hover over a new target.
    const snapshot = device === this.mouseDevice && this.hardware.size ? pressed : undefined;
    if (snapshot) {
      for (const held of Array.from(this.hardware)) {
        if (snapshot.includes(held)) continue;
        this.hardware.delete(held);
        if (!this.counts) this.mouseClick = undefined;
        this.button(held, 'up');
      }
    }
    if (!this.hit(point) && (!this.hardware.size || device !== this.mouseDevice || down)) {
      if (this.mouseDevice === device) this.mouseLeave();
      return;
    }
    this.moveCursor(this.takeMouse(point, device));
    this.followEdge();
    if (!button) {
      if (snapshot && this.mouseOver) {
        for (const held of snapshot) this.mouseDown(point, held, flags);
      }
      return;
    }
    if (!down) {
      this.hardware.delete(button);
      this.button(button, 'up');
      if (!this.counts && button === 'left' && this.mouseClick) {
        if (Date.now() - this.mouseClick.time > HOLD) this.mouseClick = undefined;
        else if (this.mouseClick.count % 2 === 0) {
          this.button(button, 'doubleClick', 0, false, desktopMouseModifiers(this.keys.pressedCodes(), flags, this.mac));
        }
      }
      return;
    }
    this.mouseDown(point, button, flags);
  }

  private mouseDown(point: TrackpadPoint, button: RemoteDesktopMouseButton, flags: RemoteDesktopModifier[]): void {
    if (this.hardware.has(button)) return;
    this.hardware.add(button);
    const modifiers = desktopMouseModifiers(this.keys.pressedCodes(), flags, this.mac);
    if (!this.counts && (button !== 'left' || this.hardware.size > 1)) {
      this.mouseClick = undefined;
      this.button(button, 'down', 0, false, modifiers);
      return;
    }
    const now = Date.now();
    const prev = this.mouseClick;
    const follows = prev !== undefined && prev.button === button &&
      now >= prev.time && now - prev.time <= BUTTON_ROW &&
      distance(prev.at, point) <= MOUSE_ROW_DISTANCE;
    const count = follows ? prev.count + 1 : 1;
    const pressedAt: TrackpadPoint = { x: point.x, y: point.y };
    this.mouseClick = {
      button,
      at: follows ? prev.at : pressedAt,
      pressedAt,
      time: now,
      count,
    };
    // Only the wire count is capped. Legacy hosts still need every even release.
    this.button(button, 'down', this.counts ? Math.min(REMOTE_DESKTOP_MAX_CLICKS, count) : 0,
      this.counts && follows, modifiers);
  }

  wheel(point: TrackpadPoint, deltaX: number, deltaY: number, device = -1,
    flags: RemoteDesktopModifier[] = []): void {
    if (!this.control || !this.hit(point) || (!deltaX && !deltaY)) return;
    const p = this.takeMouse(point, device);
    this.mouseClick = undefined;
    this.positioned = true;
    this.push(this.viewport.withRemoteCursor(p.x, p.y, false));
    const codes = this.keys.pressedCodes();
    desktopMouseWheel({ kind: 'wheel', deltaX, deltaY, x: p.x, y: p.y },
      desktopMouseModifiers(codes, flags, this.mac), desktopMouseModifiers(codes, [], this.mac), this.sink.input);
    this.followEdge();
  }

  // The on-screen wheel. Taking hold of it scrolls by nothing yet, but ends a glide.
  scroll(deltaY: number): void {
    this.stopGlide();
    this.mouseClick = undefined;
    if (!this.control || !deltaY) return;
    this.sink.input({ kind: 'wheel', deltaX: 0, deltaY, x: this.viewport.cursorX, y: this.viewport.cursorY });
  }

  // The on-screen mouse buttons. A computer that does not count clicks takes every press as the first of
  // its own, so a quick pair on the left button goes out as one double click, and a press held longer as
  // a press.
  press(button: RemoteDesktopMouseButton, down: boolean): void {
    if (down) this.keepView = false;
    if (!down) {
      if (!this.pressed.delete(button)) return;
      if (button === 'left' && this.buttonTimer !== -1) this.clickButton();
      else this.button(button, 'up');
      return;
    }
    if (this.mouseOver || this.parkedMouse || this.hardware.size) this.takeTouch();
    this.stopGlide();
    this.mouseClick = undefined;
    if (!this.control) return;
    // The button goes down where a finger just took the pointer.
    this.goAhead();
    const again = button === 'left' && this.clickTimer !== -1 && this.clickByButton;
    if (again) this.clearClick();
    else this.flushClick();
    this.pressed.add(button);
    if (this.fingers > 0) {
      this.clearHold();
      // The button takes over a drag that the finger began.
      if (button === 'left') this.grabbing = false;
      this.steering = !this.grabbing;
    }
    if (!this.grabbing) this.perform(this.trackpad.steer());
    if (button !== 'left' || this.buttons.has('left')) {
      this.button(button, 'down');
      return;
    }
    if (this.counts) {
      this.count('down', again);
      this.clickLater(undefined, true, BUTTON_ROW);
      return;
    }
    this.buttonAgain = again;
    this.buttonTimer = setTimeout((): void => this.holdButton(), BUTTON_HOLD);
  }

  private clickButton(): void {
    this.clearButton();
    if (this.buttonAgain) this.click('doubleClick');
    else this.clickLater(undefined, true, BUTTON_WINDOW);
  }

  private holdButton(): void {
    this.clearButton();
    if (this.buttonAgain) this.click('click');
    this.button('left', 'down');
  }

  // Before the pointer moves: a drag starts where the button went down, and a click goes where it was made.
  private settleButton(): void {
    if (this.buttonTimer !== -1) this.holdButton();
    this.flushClick();
  }

  releaseHardwareKeys(): void {
    for (const up of this.keys.releaseAll()) this.sink.input(this.keyboard.apply(up, this.mac), true);
    this.keyboard.clear();
  }

  // Establish the destination before a key or a paste reaches the host.
  finishClicks(): void {
    this.stopGlide();
    this.mouseClick = undefined;
    this.flushClick();
    if (this.buttonTimer !== -1 && this.buttonAgain) {
      this.buttonAgain = false;
      this.click('click');
    }
    if (this.tracks) {
      // The previous click may be queued with motion from a finger still down.
      const click = this.early.findIndex(action => action.kind === 'click');
      if (click >= 0) this.perform(this.early.splice(click, 1));
      this.perform(this.trackpad.settle());
    } else if (this.second && this.fingers === 1) this.finishPreviousTap();
  }

  key(code: number, down: boolean, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean): boolean {
    const mapped = harmonyKeyCodeToW3C(code);
    if (!this.control || this.ime || !mapped) return false;
    // With Ctrl or Command held, what is left of a glide would zoom the page. A key that is only held
    // can accompany a double tap.
    if (down && !this.keys.has(mapped)) this.finishClicks();
    else if (down) this.stopGlide();
    const plan = this.keys.plan(down ? 'down' : 'up', {
      code: mapped, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta,
    }, { mode: 'control', captureShortcuts: true });
    for (const event of plan.events) this.sink.input(this.keyboard.apply(event, this.mac));
    return plan.intercept;
  }

  private applyPinch(point: TrackpadPoint, factor: number, dx = 0, dy = 0): void {
    this.keepView = false;
    this.mouseClick = undefined;
    const focusX = (point.x - this.picture.x) / this.picture.width;
    const focusY = (point.y - this.picture.y + this.lift) / this.picture.height;
    const panDx = dx / this.picture.width;
    const panDy = dy / this.picture.height;
    if (this.keyboardFrameActive && Number.isFinite(factor) && factor > 0) {
      const zoom = Math.max(1, Math.min(4, this.viewport.zoom * factor));
      const hasMouse = this.mouseOver || this.parkedMouse !== undefined;
      const keep = this.ime && Number.isFinite(this.keyboardBottom) && hasMouse && zoom > 1.0001;
      this.keyboardFrameActive = keep;
      const whole = keep || this.mouseOver || (!this.ime && !this.mouseBar);
      const spanChange = 1 / this.viewport.zoom - 1 / zoom;
      const panX = this.viewport.panX + (focusX - 0.5) * spanChange - panDx / zoom;
      const panY = this.viewport.panY + (focusY - 0.5) * spanChange - panDy / zoom;
      this.update(this.keyboardViewport(zoom, panX, panY, whole, keep, keep ? this.lift : 0));
      return;
    }
    this.update(this.viewport.applyPinchZoom(factor, focusX, focusY, panDx, panDy));
  }

  pinch(point: TrackpadPoint, factor: number, dx = 0, dy = 0): void {
    this.applyPinch(point, factor, dx, dy);
    if (this.mouseOver || this.parkedMouse) this.reprojectMouseForLayout(false, true);
  }

  private cancelTouch(finishTaps = false): void {
    this.clearHold();
    // A completed legacy tap is waiting only for a possible second click.
    // Send it before the mouse moves the cursor or the keyboard releases modifiers.
    if (finishTaps) {
      this.flushClick();
      this.finishPreviousTap();
    } else {
      this.clearClick();
      this.trackpad.cancel();
      this.keepTime();
    }
    this.clearButton();
    if (this.toldTimer !== -1) clearTimeout(this.toldTimer);
    this.toldTimer = -1;
    this.clearJoin();
    this.early = [];
    this.stopGlide();
    this.pair.reset();
    this.fingers = 0;
    this.grabbing = this.steering = false;
    this.pressed.clear();
  }

  // The session owns the wire key ledger and handles legacy per-key releases.
  cancel(lostFocus = false): void {
    this.takeTouch();
    this.cancelTouch();
    this.keys.clear();
    this.keyboard.clear();
    for (const button of Array.from(this.buttons.keys())) this.button(button, 'cancel');
    if (this.control) this.sink.release(lostFocus ? 'blur' : 'cancel');
  }

  reset(): void {
    this.keepView = false;
    this.cancel();
    this.lastMouse = undefined;
    this.ignoreEcho = false;
    this.pushedAt = 0;
    this.positioned = false;
    this.keyboardFrameActive = false;
    this.update(new TrackpadViewport({ frame: this.framed().frame }));
  }

  private clearHold(): void {
    if (this.holdTimer !== -1) clearTimeout(this.holdTimer);
    this.holdTimer = -1;
  }

  private clearJoin(): void {
    if (this.joinTimer !== -1) clearTimeout(this.joinTimer);
    this.joinTimer = -1;
  }

  private clearClick(): void {
    if (this.clickTimer !== -1) clearTimeout(this.clickTimer);
    this.clickTimer = -1;
  }

  private clearButton(): void {
    if (this.buttonTimer !== -1) clearTimeout(this.buttonTimer);
    this.buttonTimer = -1;
  }

  // Direct touch clicks where the finger is. Everything else clicks at the pointer.
  private click(action: 'click' | 'doubleClick', at?: TrackpadPoint, right = false): void {
    if (at) this.moveCursor(at);
    this.button(right ? 'right' : 'left', action);
  }

  // Clicks or presses the left button at once, and says which click in a row it is. One that follows goes
  // where the first one went, since the computer's word on the pointer can have moved it by a pixel.
  private count(action: 'click' | 'down', follows: boolean): void {
    this.clicks = follows ? Math.min(REMOTE_DESKTOP_MAX_CLICKS, this.clicks + 1) : 1;
    if (follows && this.first) this.update(this.viewport.withRemoteCursor(this.first.x, this.first.y, this.pad));
    this.button('left', action, this.clicks, follows);
  }

  private clickLater(at: TrackpadPoint | undefined, byButton: boolean, wait: number): void {
    if (!this.counts) this.sink.pendingTap?.();
    this.clickAt = at;
    this.clickByButton = byButton;
    this.clickTimer = setTimeout((): void => this.flushClick(), wait);
  }

  private flushClick(): void {
    if (this.clickTimer === -1) return;
    this.clearClick();
    if (!this.counts) this.click('click', this.clickAt);
  }

  // A drag after a tap is a first click, or the computer would take it for the second of a double one.
  private grab(afterTap: boolean): void {
    this.grabbing = true;
    this.button('left', 'down', this.counts ? 1 : 0, this.counts && afterTap);
  }

  private letGo(): void {
    if (this.grabbing) this.button('left', 'up');
    this.grabbing = false;
  }

  // One finger works as a trackpad.
  private get tracks(): boolean { return this.pad && this.control; }

  // Does what a finger on the trackpad comes down to.
  private perform(actions: DesktopTrackpadAction[]): void {
    for (const action of actions) {
      if (action.kind === 'move') {
        this.slide(action.dx, action.dy, action.ms);
      } else if (action.kind === 'press') {
        this.grab(true);
        this.sink.held();
      } else if (action.kind === 'release') {
        this.letGo();
      } else if (action.kind === 'click' && this.counts) {
        this.count('click', action.again);
      } else {
        this.click(action.kind);
      }
    }
    this.keepTime();
  }

  private keepTime(): void {
    if (this.trackpadTimer !== -1) clearTimeout(this.trackpadTimer);
    this.trackpadTimer = -1;
    const deadline = this.trackpad.deadline;
    if (deadline === undefined) return;
    this.trackpadTimer = setTimeout((): void => {
      this.trackpadTimer = -1;
      this.perform(this.trackpad.wait(deadline));
    }, Math.max(0, deadline - Date.now()));
  }

  private slide(dx: number, dy: number, ms: number): void {
    this.settleButton();
    const result = this.viewport.applyTrackpadDelta(dx, dy, this.width, this.height,
      this.desktopWidth, this.desktopHeight, this.speed, ms);
    if (result.state === this.viewport) return;
    this.positioned = true;
    this.push(result.state);
    this.sink.input({ kind: 'mouseMove', x: result.state.cursorX, y: result.state.cursorY });
  }

  private begin(point: TrackpadPoint, caught: boolean): void {
    this.keepView = false;
    // Dropping the mouse synchronously projects the cursor. Protect the picture before that callback.
    this.fingers = 1;
    if (this.lastMouse || this.parkedMouse || this.hardware.size) this.takeTouch();
    this.mouseClick = undefined;
    this.second = this.clickTimer !== -1 && !this.clickByButton && distance(this.origin, point) < 36;
    if (this.second) this.clearClick();
    else this.flushClick();
    this.previous = this.origin = point;
    this.started = Date.now();
    this.moved = this.held = false;
    this.caught = caught;
    this.steering = this.pressed.size > 0;
    if (this.tracks) {
      this.perform(this.trackpad.down(point, this.started, !caught));
      if (this.steering) this.perform(this.trackpad.steer());
      return;
    }
    if (this.steering || caught || !this.control || !this.inside(point) || this.second) return;
    this.holdTimer = setTimeout((): void => {
      this.holdTimer = -1;
      this.held = true;
      this.click('click', this.target(this.origin), true);
      this.sink.held();
    }, HOLD);
  }

  private move(point: TrackpadPoint): void {
    if (this.tracks) {
      this.previous = point;
      const actions = this.trackpad.move(point, Date.now());
      if (actions.length > 0 && !this.steering && this.joinable()) {
        this.early.push(...actions);
        this.keepTime();
      } else {
        this.perform(actions);
      }
      return;
    }
    if (this.held && !this.steering) return;
    if (!this.moved) {
      if (distance(point, this.origin) < (this.second || this.steering ? 2 : SLOP)) return;
      this.moved = true;
      this.clearHold();
      if (this.control && !this.steering && this.inside(this.origin) && !this.joinable()) this.drag();
    }
    if (this.joinTimer !== -1) {
      this.previous = point;
      return;
    }
    this.settleButton();
    const dx = point.x - this.previous.x;
    const dy = point.y - this.previous.y;
    this.previous = point;
    if (!this.control) {
      this.update(this.viewport.applyDirectPan(dx / this.picture.width, dy / this.picture.height));
    } else if (this.steering) {
      // By the finger's own distance: a jump to the finger would drop what is dragged somewhere else.
      const zoom = this.viewport.zoom;
      this.positioned = true;
      this.push(this.viewport.withRemoteCursor(this.viewport.cursorX + dx / this.picture.width / zoom,
        this.viewport.cursorY + dy / this.picture.height / zoom));
      this.sink.input({ kind: 'mouseMove', x: this.viewport.cursorX, y: this.viewport.cursorY });
    } else if (this.grabbing) {
      this.absolute(point);
    }
  }

  // Whether another finger can still come down and make this one the first of two.
  private joinable(): boolean {
    if (this.joinTimer !== -1) return true;
    const left = this.started + JOIN_TIME - Date.now();
    if (left <= 0) return false;
    this.joinTimer = setTimeout((): void => this.goAhead(), left);
    return true;
  }

  // The finger is on its own, so it does what it waited with.
  private goAhead(): void {
    if (this.joinTimer === -1) return;
    this.clearJoin();
    if (!this.tracks) {
      this.drag();
      return;
    }
    const actions = this.early;
    this.early = [];
    this.perform(actions);
  }

  // The finger does not get to move the pointer. A tap before it still clicks.
  private dropEarly(): void {
    this.clearJoin();
    const clicks = this.early.filter((action: DesktopTrackpadAction): boolean => action.kind !== 'move');
    this.early = [];
    this.perform(clicks);
  }

  // Takes hold where the finger came down, and brings that to where the finger is.
  private drag(): void {
    this.absolute(this.origin);
    this.grab(this.second);
    if (distance(this.previous, this.origin) > 0) this.absolute(this.previous);
  }

  private finishPreviousTap(): void {
    if (this.fingers === 1 && this.second && (!this.moved || this.joinTimer !== -1) && !this.counts) {
      this.click('click', this.clickAt);
    }
    this.second = false;
    if (this.trackpad.following) this.moved = true;
    this.dropEarly();
    this.perform(this.trackpad.cancel());
  }

  // Another finger joins the ones before it.
  private join(points: TrackpadPoint[]): void {
    this.clearHold();
    this.finishPreviousTap();
    this.letGo();
    this.fingers = points.length;
    this.started = Date.now();
    if (this.pair.kind) return;
    this.origin = { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
    this.aim = this.target(this.origin);
  }

  private multi(points: TrackpadPoint[], down: boolean): void {
    const a = points[0];
    const b = points[1];
    const now = Date.now();
    if (points.length > this.fingers) this.join(points);
    if (down || points.length !== this.present) {
      this.pair.land(a, b, now);
      return;
    }
    if (this.fingers > 2 && !this.pair.kind) {
      if (Math.hypot((a.x + b.x) / 2 - this.origin.x, (a.y + b.y) / 2 - this.origin.y) > SLOP) this.moved = true;
      return;
    }
    const step = this.pair.move(a, b, now);
    if (!step) return;
    this.moved = true;
    if (this.pair.kind === 'pinch') {
      this.pinch(step.from, step.factor, step.dx, step.dy);
    } else if (!this.control) {
      this.update(this.viewport.applyDirectPan(step.dx / this.picture.width, step.dy / this.picture.height));
    } else {
      this.scrollPage(step.dx, step.dy);
    }
  }

  // The page follows the fingers, so fingers that move up scroll down.
  private scrollPage(dx: number, dy: number): void {
    const scale = desktopScrollScale(this.screenWidth, this.picture.width * this.viewport.zoom, this.mac);
    const step = this.page.by(-dx * scale, -dy * scale);
    if (!step.x && !step.y) return;
    const at = this.pad ? { x: this.viewport.cursorX, y: this.viewport.cursorY } : this.aim;
    this.sink.input({ kind: 'wheel', x: at.x, y: at.y, deltaX: step.x, deltaY: step.y });
  }

  // The page goes on when fingers that slide lift, from the first of them on.
  private letPageGo(): void {
    if (this.pair.kind !== 'slide' || !this.control) return;
    const now = Date.now();
    const speed = this.pair.lift(now);
    if (!speed.x && !speed.y) return;
    this.page.release(speed, now);
    this.glide();
  }

  private glide(): void {
    if (!this.page.gliding) return;
    this.glideTimer = setTimeout((): void => {
      const step = this.page.glide(Date.now());
      this.scrollPage(step.x, step.y);
      this.glide();
    }, GLIDE_STEP);
  }

  // Any other touch or input ends a glide. Returns whether there was one.
  stopGlide(): boolean {
    const gliding = this.page.gliding;
    this.page.stop();
    if (this.glideTimer !== -1) clearTimeout(this.glideTimer);
    this.glideTimer = -1;
    return gliding;
  }

  private end(lifted?: TrackpadPoint): void {
    if (this.fingers === 1) {
      if (!this.tracks && lifted && distance(lifted, this.previous) > 0) this.move(lifted);
      this.goAhead();
      if (this.tracks) {
        this.perform(this.trackpad.up(lifted ?? this.previous, Date.now()));
        if (!this.counts && this.trackpad.deadline !== undefined) this.sink.pendingTap?.();
      }
    } else {
      this.letPageGo();
    }
    this.clearHold();
    const count = this.fingers;
    const quick = Date.now() - this.started < DESKTOP_TAP_WINDOW;
    this.fingers = 0;
    this.pair.reset();
    if (this.grabbing) {
      this.letGo();
    } else if (!this.moved && !this.held && !this.steering && !this.caught) {
      if (count === 3 && quick) {
        this.sink.toggleChrome();
      } else if (count === 2 && this.control && quick && (this.pad || this.inside(this.origin))) {
        this.click('click', this.pad ? undefined : this.target(this.origin), true);
      } else if (count === 1 && !this.control) {
        this.sink.toggleChrome();
      } else if (count === 1 && !this.pad && this.inside(this.origin)) {
        const at = this.target(this.origin);
        if (this.counts) {
          if (!this.second) this.moveCursor(at);
          this.count('click', this.second);
        }
        if (this.second && !this.counts) this.click('doubleClick', at);
        else this.clickLater(at, false, DESKTOP_TAP_WINDOW);
      }
    }
    this.steering = false;
  }

  // Ignore remaining fingers after a multi-touch gesture until the final lift.
  touch(points: TrackpadPoint[], down: boolean, lifted?: TrackpadPoint): void {
    const caught = down && this.stopGlide();
    if (this.fingers === 0) {
      if (!down || !points.length) return;
      this.begin(points[0], caught);
    }
    if (!points.length) this.end(lifted);
    else if (points.length === 1 && this.fingers === 1) this.move(points[0]);
    else if (points.length > 1 && (points.length >= this.fingers || this.pair.kind)) this.multi(points, down);
    else this.letPageGo();
    this.present = points.length;
  }
}
