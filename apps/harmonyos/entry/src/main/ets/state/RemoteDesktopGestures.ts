import {
  RemoteDesktopKeyTracker, TrackpadViewport, harmonyKeyCodeToW3C,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  RemoteDesktopInputEvent, RemoteDesktopMouseAction, RemoteDesktopMouseButton, TrackpadPoint,
} from '../../../../../yuyu_kit/src/main/ets/index';

export interface DesktopGestureSink {
  input: (event: RemoteDesktopInputEvent) => void;
  release: () => void;
  toggleChrome: () => void;
  changed: () => void;
}

const TAP_WINDOW = 320;
const SLOP = 6;

// With direct touch the finger is the pointer. A viewer follows the computer's own, unless the picture has it.
export function showsDesktopPointer(trackpad: boolean, control: boolean, cursorIncluded: boolean): boolean {
  return trackpad || (!control && !cursorIncluded);
}

function distance(a: TrackpadPoint, b: TrackpadPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// All touch and pointer positions are in local vp. Only relative motion uses desktop pixels.
export class RemoteDesktopGestures {
  viewport = new TrackpadViewport();
  private readonly sink: DesktopGestureSink;
  private readonly keys = new RemoteDesktopKeyTracker();
  private readonly buttons = new Set<RemoteDesktopMouseButton>();
  private width = 1;
  private height = 1;
  private desktopWidth = 1;
  private desktopHeight = 1;
  private left = 0;
  private top = 0;
  private pad = true;
  private control = false;
  private ime = false;
  private positioned = false;
  private fingers = 0;
  private origin: TrackpadPoint = { x: 0, y: 0 };
  private previous = this.origin;
  private started = 0;
  private moved = false;
  private second = false;
  private held = false;
  private pinchActive = false;
  private span = 0;
  private initialSpan = 0;
  private clickTimer = -1;
  private holdTimer = -1;

  constructor(sink: DesktopGestureSink) {
    this.sink = sink;
  }

  get dragging(): boolean { return this.buttons.size > 0; }
  private get videoWidth(): number { return this.width - 2 * this.left; }
  private get videoHeight(): number { return this.height - 2 * this.top; }

  layout(width: number, height: number, desktopWidth: number, desktopHeight: number): void {
    if (width <= 0 || height <= 0) return;
    if (this.fingers || this.dragging || this.clickTimer !== -1) this.cancel();
    this.width = width;
    this.height = height;
    this.desktopWidth = desktopWidth > 0 ? desktopWidth : 16;
    this.desktopHeight = desktopHeight > 0 ? desktopHeight : 9;
    const aspect = this.desktopWidth / this.desktopHeight;
    this.left = Math.max(0, (width - height * aspect) / 2);
    this.top = Math.max(0, (height - width / aspect) / 2);
    this.sink.changed();
  }

  mode(trackpad: boolean, control: boolean, ime: boolean): void {
    if (this.pad === trackpad && this.control === control && this.ime === ime) return;
    this.cancel();
    this.pad = trackpad;
    this.control = control;
    this.ime = ime;
    this.sink.changed();
  }

  remote(x: number, y: number): void {
    if (this.dragging || this.fingers > 0) return;
    this.positioned = x >= 0 && y >= 0;
    if (!this.positioned) {
      this.sink.changed();
      return;
    }
    this.update(this.viewport.withRemoteCursor(x, y, this.pad && this.control));
  }

  cursor(): TrackpadPoint | null {
    if (!this.pad && !this.positioned) return null;
    const point = this.viewport.desktopToViewportNormalized(this.viewport.cursorX, this.viewport.cursorY);
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    return { x: this.left + this.videoWidth * point.x, y: this.top + this.videoHeight * point.y };
  }

  private update(viewport: TrackpadViewport): void {
    this.viewport = viewport;
    this.sink.changed();
  }

  private inside(point: TrackpadPoint): boolean {
    return point.x >= this.left && point.x <= this.width - this.left &&
      point.y >= this.top && point.y <= this.height - this.top;
  }

  private target(point: TrackpadPoint): TrackpadPoint {
    return this.viewport.screenToDesktopNormalized(point.x, point.y, this.left, this.top,
      this.videoWidth, this.videoHeight);
  }

  private absolute(point: TrackpadPoint): void {
    const p = this.target(point);
    this.positioned = true;
    this.update(this.viewport.withRemoteCursor(p.x, p.y, false));
    this.sink.input({ kind: 'mouseMove', x: p.x, y: p.y });
  }

  private button(button: RemoteDesktopMouseButton, action: RemoteDesktopMouseAction): void {
    if (action === 'down') this.buttons.add(button);
    if (action === 'up' && !this.buttons.delete(button)) return;
    // Without a target the host can act on a different display under its system cursor.
    this.sink.input({ kind: 'mouseButton', button, action, x: this.viewport.cursorX, y: this.viewport.cursorY });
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

  key(code: number, down: boolean, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean): boolean {
    const mapped = harmonyKeyCodeToW3C(code);
    if (!this.control || this.ime || !mapped) return false;
    const plan = this.keys.plan(down ? 'down' : 'up', {
      code: mapped, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta,
    }, { mode: 'control', captureShortcuts: true });
    for (const event of plan.events) this.sink.input(event);
    return plan.intercept;
  }

  pinch(point: TrackpadPoint, factor: number, dx = 0, dy = 0): void {
    this.update(this.viewport.applyPinchZoom(factor,
      (point.x - this.left) / this.videoWidth, (point.y - this.top) / this.videoHeight,
      dx / this.videoWidth, dy / this.videoHeight));
  }

  // The session owns the wire key ledger and handles legacy per-key releases.
  cancel(): void {
    this.clearHold();
    this.clearClick();
    this.fingers = 0;
    this.keys.clear();
    for (const button of Array.from(this.buttons)) this.button(button, 'up');
    if (this.control) this.sink.release();
  }

  reset(): void {
    this.cancel();
    this.positioned = false;
    this.update(new TrackpadViewport());
  }

  private clearHold(): void {
    if (this.holdTimer !== -1) clearTimeout(this.holdTimer);
    this.holdTimer = -1;
  }

  private clearClick(): void {
    if (this.clickTimer !== -1) clearTimeout(this.clickTimer);
    this.clickTimer = -1;
  }

  private click(action: 'click' | 'doubleClick', right = false): void {
    if (!this.pad) this.absolute(this.origin);
    this.button(right ? 'right' : 'left', action);
  }

  private begin(point: TrackpadPoint): void {
    this.second = this.clickTimer !== -1 && distance(this.origin, point) < 36;
    if (this.clickTimer !== -1) {
      this.clearClick();
      if (!this.second) this.click('click');
    }
    this.fingers = 1;
    this.previous = this.origin = point;
    this.started = Date.now();
    this.moved = this.held = false;
    if (!this.control || (!this.pad && !this.inside(point))) return;
    if ((!this.pad && !this.second) || (this.pad && this.second)) {
      this.holdTimer = setTimeout((): void => {
        this.holdTimer = -1;
        this.held = true;
        if (this.pad) this.button('left', 'down');
        else this.click('click', true);
      }, this.pad ? 220 : 420);
    }
  }

  private move(point: TrackpadPoint): void {
    if (this.held && !this.pad) return;
    if (!this.moved) {
      if (distance(point, this.origin) < (this.second ? 2 : SLOP)) return;
      this.moved = true;
      this.clearHold();
      if (this.control && !this.held) {
        if (!this.pad && this.inside(this.origin)) {
          this.absolute(this.origin);
          this.button('left', 'down');
        } else if (this.pad && this.second) {
          this.button('left', 'down');
        }
      }
    }
    const dx = point.x - this.previous.x;
    const dy = point.y - this.previous.y;
    this.previous = point;
    if (!this.control) {
      this.update(this.viewport.applyDirectPan(dx / this.videoWidth, dy / this.videoHeight));
    } else if (this.pad) {
      const result = this.viewport.applyTrackpadDelta(dx, dy, this.width, this.height,
        this.desktopWidth, this.desktopHeight);
      this.update(result.state);
      if (result.remoteDx || result.remoteDy) {
        this.sink.input({ kind: 'mouseMoveRel', dx: result.remoteDx, dy: result.remoteDy });
      }
    } else if (this.dragging) {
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
      this.clearClick();
      if (this.dragging) this.button('left', 'up');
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
      this.update(this.viewport.applyDirectPan(dx / this.videoWidth, dy / this.videoHeight));
    } else if (dx || dy) {
      const target = this.pad ? { x: this.viewport.cursorX, y: this.viewport.cursorY } : this.target(center);
      this.sink.input({ kind: 'wheel', deltaX: dx * 1.35, deltaY: dy * 1.35, x: target.x, y: target.y });
    }
    this.previous = center;
    this.span = span;
  }

  private end(): void {
    this.clearHold();
    const count = this.fingers;
    this.fingers = 0;
    if (this.dragging) {
      this.button('left', 'up');
    } else if (!this.moved && !this.held) {
      if (count === 3 && Date.now() - this.started < TAP_WINDOW) {
        this.sink.toggleChrome();
      } else if (count === 2 && this.control && this.pad && Date.now() - this.started < TAP_WINDOW) {
        this.click('click', true);
      } else if (count === 1) {
        if (!this.control || (!this.pad && !this.inside(this.origin))) {
          this.sink.toggleChrome();
        } else if (this.second) {
          this.click('doubleClick');
        } else {
          this.clickTimer = setTimeout((): void => {
            this.clickTimer = -1;
            this.click('click');
          }, TAP_WINDOW);
        }
      }
    }
  }

  // Ignore remaining fingers after a multi-touch gesture until the final lift.
  touch(points: TrackpadPoint[], down: boolean, lifted?: TrackpadPoint): void {
    if (this.fingers === 0) {
      if (!down || !points.length) return;
      this.begin(points[0]);
    }
    if (!points.length) {
      if (this.fingers === 1 && lifted && distance(lifted, this.previous) > 0) this.move(lifted);
      this.end();
      return;
    }
    if (points.length < this.fingers) return;
    if (points.length > 1) this.multi(points);
    else this.move(points[0]);
  }
}
