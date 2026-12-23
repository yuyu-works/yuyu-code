import {
  REMOTE_DESKTOP_MAX_CLICKS, RemoteDesktopKeyTracker, TrackpadViewport, harmonyKeyCodeToW3C,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  RemoteDesktopInputEvent, RemoteDesktopMouseAction, RemoteDesktopMouseButton, TrackpadPoint,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { DesktopKeyboardMap } from './RemoteDesktopKeyboard';
import { desktopLift, desktopPicture } from './RemoteDesktopLayout';
import type { DesktopRect } from './RemoteDesktopLayout';
import { DESKTOP_TAP_WINDOW, RemoteDesktopTrackpadTouch } from './RemoteDesktopTrackpadTouch';
import type { DesktopTrackpadAction } from './RemoteDesktopTrackpadTouch';

export interface DesktopGestureSink {
  // Adds the modifiers that the keys on the screen hold to the event itself.
  input: (event: RemoteDesktopInputEvent) => void;
  release: () => void;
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
const SLOP = 6;

type ButtonEvent = Extract<RemoteDesktopInputEvent, { kind: 'mouseButton' }> & TrackpadPoint;

// With direct touch the finger is the pointer, except for the on-screen mouse buttons, which act at the pointer.
// A viewer follows the computer's own, unless the picture has it.
export function showsDesktopPointer(
  trackpad: boolean, control: boolean, cursorIncluded: boolean, buttons: boolean,
): boolean {
  return trackpad || (control ? buttons : !cursorIncluded);
}

function distance(a: TrackpadPoint, b: TrackpadPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// All touch and pointer positions are in local vp. Only relative motion uses desktop pixels.
export class RemoteDesktopGestures {
  viewport = new TrackpadViewport();
  // Where the picture is without zoom.
  picture: DesktopRect = { x: 0, y: 0, width: 1, height: 1 };
  // The computer is a Mac, which has other shortcut keys.
  mac = false;
  // How far the picture is moved up to make room for the keyboard.
  lift = 0;
  // Multiplies how far a finger takes the pointer in pointer mode.
  speed = 1;
  private readonly sink: DesktopGestureSink;
  private readonly keys = new RemoteDesktopKeyTracker();
  private readonly keyboard = new DesktopKeyboardMap();
  // One finger in pointer mode.
  private readonly trackpad = new RemoteDesktopTrackpadTouch();
  private trackpadTimer = -1;
  // Down on the computer, each with the click it went down as, and down on the screen of the phone.
  private readonly buttons = new Map<RemoteDesktopMouseButton, number>();
  private readonly pressed = new Set<RemoteDesktopMouseButton>();
  private width = 1;
  private height = 1;
  private desktopWidth = 1;
  private desktopHeight = 1;
  private laidOut = '';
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
  private fingers = 0;
  private origin: TrackpadPoint = { x: 0, y: 0 };
  private previous = this.origin;
  private started = 0;
  private moved = false;
  private second = false;
  private held = false;
  // The finger holds the left button itself, or only moves the pointer for an on-screen button.
  private grabbing = false;
  private steering = false;
  private pinchActive = false;
  private span = 0;
  private initialSpan = 0;
  // Runs while another click can follow the last one. That one waits for it, unless it was counted.
  private clickTimer = -1;
  // Where the waiting click goes. An on-screen button clicks at the pointer.
  private clickAt: TrackpadPoint | undefined = undefined;
  private clickByButton = false;
  // How many clicks there were in a row, and the first of them.
  private clicks = 0;
  private first?: ButtonEvent;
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
  ): void {
    if (width <= 0 || height <= 0) return;
    const sizes = [width, height, desktopWidth, desktopHeight, free.x, free.y, free.width, free.height].join();
    if (sizes === this.laidOut) return;
    this.laidOut = sizes;
    if (this.fingers || this.dragging || this.clickTimer !== -1 || this.trackpadTimer !== -1) this.cancel();
    this.width = width;
    this.height = height;
    this.desktopWidth = desktopWidth > 0 ? desktopWidth : 16;
    this.desktopHeight = desktopHeight > 0 ? desktopHeight : 9;
    const picture = desktopPicture(width, height, this.desktopWidth / this.desktopHeight, free);
    this.picture = picture;
    const viewport = this.viewport.withFrame({
      left: (free.x - picture.x) / picture.width, top: (free.y - picture.y) / picture.height,
      right: (free.x + free.width - picture.x) / picture.width,
      bottom: (free.y + free.height - picture.y) / picture.height,
    });
    // Turning the phone must not leave the pointer out of sight.
    this.update(this.pad && this.control ? viewport.withEdgeFollowPan() : viewport);
  }

  mode(trackpad: boolean, control: boolean, ime: boolean, buttons = false, counts = false): void {
    if (this.pad === trackpad && this.control === control && this.ime === ime && this.shown === buttons &&
      this.counts === counts) return;
    // Opening the keyboard right after a tap must not lose the click.
    if (this.control && control) {
      this.flushClick();
      this.perform(this.trackpad.cancel());
    }
    this.cancel();
    this.pad = trackpad;
    this.control = control;
    this.ime = ime;
    this.shown = buttons;
    this.counts = this.trackpad.counts = counts;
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
    if (this.dragging || this.fingers > 0) return;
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
    this.update(this.viewport.withRemoteCursor(this.told.x, this.told.y, this.pad && this.control));
  }

  // Keeps the pointer in the part of the screen that the keyboard leaves. A finger that points at the
  // picture itself must not have it move away.
  raise(visible: number): void {
    const point = this.cursor();
    if (!point || (!this.pad && this.fingers > 0)) return;
    this.lift = desktopLift(point.y, this.zoomed(), visible);
  }

  // The picture as it is shown, which can reach past the screen.
  zoomed(): DesktopRect {
    const start = this.project(0, 0);
    const zoom = this.viewport.zoom;
    return { x: start.x, y: start.y, width: this.picture.width * zoom, height: this.picture.height * zoom };
  }

  // Counts from the picture's own place, before it moves up for the keyboard.
  cursor(): TrackpadPoint | null {
    if (!this.pad && !this.positioned && !(this.control && this.shown)) return null;
    const point = this.project(this.viewport.cursorX, this.viewport.cursorY);
    return point.x < 0 || point.x > this.width || point.y < 0 || point.y > this.height + this.lift ? null : point;
  }

  private project(x: number, y: number): TrackpadPoint {
    const point = this.viewport.desktopToViewportNormalized(x, y);
    return { x: this.picture.x + this.picture.width * point.x, y: this.picture.y + this.picture.height * point.y };
  }

  private update(viewport: TrackpadViewport): void {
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
    const p = this.target(point);
    this.positioned = true;
    this.update(this.viewport.withRemoteCursor(p.x, p.y, false));
    this.sink.input({ kind: 'mouseMove', x: p.x, y: p.y });
  }

  // `clicks` tells a computer that counts which click in a row this is. One that follows the first takes
  // over its modifiers, since a key that was tapped once gave them to that one only.
  private button(
    button: RemoteDesktopMouseButton, action: RemoteDesktopMouseAction, clicks = 0, follows = false,
  ): void {
    // A release belongs to its press.
    const count = action === 'up' ? this.buttons.get(button) : clicks;
    if (count === undefined || (action === 'down' && this.buttons.has(button))) return;
    if (action === 'down') this.buttons.set(button, count);
    else if (action === 'up') this.buttons.delete(button);
    // Without a target the host can act on a different display under its system cursor.
    const event: ButtonEvent = {
      kind: 'mouseButton', button, action, x: this.viewport.cursorX, y: this.viewport.cursorY,
    };
    if (count > 0) event.clicks = count;
    if (follows && this.first?.modifiers) event.modifiers = this.first.modifiers;
    this.sink.input(event);
    if (clicks > 0 && !follows) this.first = event;
    this.sink.changed();
  }

  mouse(point: TrackpadPoint, button?: RemoteDesktopMouseButton, down?: boolean): void {
    if (!this.control || (!this.inside(point) && !this.dragging)) return;
    this.absolute(point);
    if (button) this.button(button, down ? 'down' : 'up');
  }

  wheel(point: TrackpadPoint, deltaX: number, deltaY: number): void {
    if (!this.control || !this.inside(point) || (!deltaX && !deltaY)) return;
    const p = this.target(point);
    this.sink.input({ kind: 'wheel', deltaX, deltaY, x: p.x, y: p.y });
  }

  // The on-screen wheel.
  scroll(deltaY: number): void {
    if (!this.control) return;
    this.sink.input({ kind: 'wheel', deltaX: 0, deltaY, x: this.viewport.cursorX, y: this.viewport.cursorY });
  }

  // The on-screen mouse buttons. A computer that does not count clicks takes every press as the first of
  // its own, so a quick pair on the left button goes out as one double click, and a press held longer as
  // a press.
  press(button: RemoteDesktopMouseButton, down: boolean): void {
    if (!down) {
      if (!this.pressed.delete(button)) return;
      if (button === 'left' && this.buttonTimer !== -1) this.clickButton();
      else this.button(button, 'up');
      return;
    }
    if (!this.control) return;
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

  key(code: number, down: boolean, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean): boolean {
    const mapped = harmonyKeyCodeToW3C(code);
    if (!this.control || this.ime || !mapped) return false;
    const plan = this.keys.plan(down ? 'down' : 'up', {
      code: mapped, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta,
    }, { mode: 'control', captureShortcuts: true });
    for (const event of plan.events) this.sink.input(this.keyboard.apply(event, this.mac));
    return plan.intercept;
  }

  pinch(point: TrackpadPoint, factor: number, dx = 0, dy = 0): void {
    this.update(this.viewport.applyPinchZoom(factor,
      (point.x - this.picture.x) / this.picture.width, (point.y - this.picture.y + this.lift) / this.picture.height,
      dx / this.picture.width, dy / this.picture.height));
  }

  // The session owns the wire key ledger and handles legacy per-key releases.
  cancel(): void {
    this.clearHold();
    this.clearClick();
    this.clearButton();
    if (this.toldTimer !== -1) clearTimeout(this.toldTimer);
    this.toldTimer = -1;
    // What it still waited for is dropped.
    this.trackpad.cancel();
    this.keepTime();
    this.fingers = 0;
    this.grabbing = this.steering = false;
    this.pressed.clear();
    this.keys.clear();
    this.keyboard.clear();
    for (const button of Array.from(this.buttons.keys())) this.button(button, 'up');
    if (this.control) this.sink.release();
  }

  reset(): void {
    this.cancel();
    this.pushedAt = 0;
    this.positioned = false;
    this.update(new TrackpadViewport({ frame: this.viewport.frame }));
  }

  private clearHold(): void {
    if (this.holdTimer !== -1) clearTimeout(this.holdTimer);
    this.holdTimer = -1;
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
    if (at) this.absolute(at);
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
    this.push(result.state);
    if (result.remoteDx || result.remoteDy) {
      this.sink.input({ kind: 'mouseMoveRel', dx: result.remoteDx, dy: result.remoteDy });
    }
  }

  private begin(point: TrackpadPoint): void {
    this.second = this.clickTimer !== -1 && !this.clickByButton && distance(this.origin, point) < 36;
    if (this.second) this.clearClick();
    else this.flushClick();
    this.fingers = 1;
    this.previous = this.origin = point;
    this.started = Date.now();
    this.moved = this.held = false;
    this.steering = this.pressed.size > 0;
    if (this.tracks) {
      this.perform(this.trackpad.down(point, this.started));
      if (this.steering) this.perform(this.trackpad.steer());
      return;
    }
    if (this.steering || !this.control || !this.inside(point) || this.second) return;
    this.holdTimer = setTimeout((): void => {
      this.holdTimer = -1;
      this.held = true;
      this.click('click', this.origin, true);
      this.sink.held();
    }, HOLD);
  }

  private move(point: TrackpadPoint): void {
    if (this.tracks) {
      this.previous = point;
      this.perform(this.trackpad.move(point, Date.now()));
      return;
    }
    if (this.held && !this.steering) return;
    if (!this.moved) {
      if (distance(point, this.origin) < (this.second || this.steering ? 2 : SLOP)) return;
      this.moved = true;
      this.clearHold();
      if (this.control && !this.steering && this.inside(this.origin)) {
        this.absolute(this.origin);
        this.grab(this.second);
      }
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

  private multi(points: TrackpadPoint[]): void {
    const a = points[0];
    const b = points[1];
    const center: TrackpadPoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const span = Math.max(1, distance(a, b));
    if (points.length > this.fingers) {
      this.clearHold();
      // A tap that waited for a second one still clicks, and a finger that moved the pointer makes no tap.
      if (this.second && !this.moved && !this.counts) this.click('click', this.clickAt);
      this.second = false;
      if (this.trackpad.following) this.moved = true;
      this.perform(this.trackpad.cancel());
      this.letGo();
      this.fingers = points.length;
      this.started = Date.now();
      this.previous = this.origin = center;
      this.initialSpan = this.span = span;
      this.pinchActive = false;
      return;
    }
    if (this.fingers > 2) {
      if (distance(center, this.origin) > SLOP) this.moved = true;
      return;
    }
    const dx = center.x - this.previous.x;
    const dy = center.y - this.previous.y;
    const pinching = this.pinchActive || Math.abs(span - this.initialSpan) > Math.max(3, 0.04 * this.initialSpan);
    if (!pinching && !this.moved && Math.hypot(dx, dy) < SLOP) return;
    this.moved = true;
    if (pinching) {
      this.pinch(this.previous, span / (this.pinchActive ? this.span : this.initialSpan), dx, dy);
      this.pinchActive = true;
    } else if (!this.control || (!this.pad && this.viewport.zoom > 1)) {
      this.update(this.viewport.applyDirectPan(dx / this.picture.width, dy / this.picture.height));
    } else if (dx || dy) {
      const target = this.pad ? { x: this.viewport.cursorX, y: this.viewport.cursorY } : this.target(center);
      // The page follows the fingers, so fingers that move up scroll down.
      this.sink.input({ kind: 'wheel', x: target.x, y: target.y,
        deltaX: (this.previous.x - center.x) * 1.35, deltaY: (this.previous.y - center.y) * 1.35 });
    }
    this.previous = center;
    this.span = span;
  }

  private end(lifted?: TrackpadPoint): void {
    if (this.fingers === 1) {
      if (this.tracks) this.perform(this.trackpad.up(lifted ?? this.previous, Date.now()));
      else if (lifted && distance(lifted, this.previous) > 0) this.move(lifted);
    }
    this.clearHold();
    const count = this.fingers;
    const quick = Date.now() - this.started < DESKTOP_TAP_WINDOW;
    this.fingers = 0;
    if (this.grabbing) {
      this.letGo();
    } else if (!this.moved && !this.held && !this.steering) {
      if (count === 3 && quick) {
        this.sink.toggleChrome();
      } else if (count === 2 && this.control && this.pad && quick) {
        this.click('click', undefined, true);
      } else if (count === 1 && !this.control) {
        this.sink.toggleChrome();
      } else if (count === 1 && !this.pad && this.inside(this.origin)) {
        if (this.counts) {
          if (!this.second) this.absolute(this.origin);
          this.count('click', this.second);
        }
        if (this.second && !this.counts) this.click('doubleClick', this.origin);
        else this.clickLater(this.origin, false, DESKTOP_TAP_WINDOW);
      }
    }
    this.steering = false;
  }

  // Ignore remaining fingers after a multi-touch gesture until the final lift.
  touch(points: TrackpadPoint[], down: boolean, lifted?: TrackpadPoint): void {
    if (this.fingers === 0) {
      if (!down || !points.length) return;
      this.begin(points[0]);
    }
    if (!points.length) {
      this.end(lifted);
      return;
    }
    if (points.length < this.fingers) return;
    if (points.length > 1) this.multi(points);
    else this.move(points[0]);
  }
}
