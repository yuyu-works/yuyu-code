import type { TrackpadPoint } from '../../../../../yuyu_kit/src/main/ets/index';
import { RemoteDesktopScroll, desktopScrollScale } from './RemoteDesktopTwoFingers';

export interface DesktopAxisSample {
  phase: 'begin' | 'update' | 'end' | 'cancel';
  source: 'mouse' | 'touchpad';
  device: number;
  // The cursor in local vp. The two axis increments are in wheel degrees or touchpad px.
  x: number;
  y: number;
  horizontal: number;
  vertical: number;
  pinchScale: number;
  scrollStep?: number;
  density?: number;
}

export interface DesktopAxisStep {
  point: TrackpadPoint;
  deltaX: number;
  deltaY: number;
  factor?: number;
}

// ArkUI's AxisEvent::ConvertToOffset maps 15 degrees to a 21 vp line.
// The reported angle already includes the configured number of lines per notch.
const WHEEL_DEGREES = 15;
const LINE_HEIGHT = 21;
const WINDOWS_NOTCH = 40;

function notchUnits(degrees: number, step: number): number {
  const turns = degrees / (WHEEL_DEGREES * step);
  return Number.isInteger(turns) ? Math.max(-10000, Math.min(10000, turns * WINDOWS_NOTCH)) : 0;
}

// The system supplies both the motion and its direction, including natural scrolling.
// Only its coasting callbacks can move the page once the fingers lift.
export class DesktopMouseAxis {
  private readonly scroll = new RemoteDesktopScroll();
  private source?: 'mouse' | 'touchpad';
  private device = -1;
  private anchor?: TrackpadPoint;
  private pinch = 0;
  private unitsPerPixel = 0;
  private momentum: 'none' | 'waiting' | 'running' = 'none';

  get holdsAnchor(): boolean {
    return this.anchor !== undefined && this.momentum !== 'waiting' && (this.source === 'touchpad' || this.pinch > 0);
  }

  reset(): void {
    this.scroll.stop();
    this.anchor = undefined;
    this.pinch = 0;
    this.unitsPerPixel = 0;
    this.momentum = 'none';
  }

  step(event: DesktopAxisSample, screenWidth: number, shown: number, mac: boolean): DesktopAxisStep | undefined {
    const same = this.device === event.device && this.source === event.source;
    if (event.phase === 'end' || event.phase === 'cancel') {
      if (!same) return undefined;
      if (event.phase === 'end' && this.unitsPerPixel > 0 && this.pinch === 0) {
        if (this.momentum === 'none') this.momentum = 'waiting';
      } else {
        this.reset();
      }
      return undefined;
    }

    if (!same || event.phase === 'begin' || this.momentum !== 'none') this.reset();
    if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return undefined;
    const point: TrackpadPoint = { x: event.x, y: event.y };
    if (!this.anchor) {
      this.anchor = point;
      this.device = event.device;
      this.source = event.source;
    }

    // ArkUI gives the cursor, not either fingertip. Keep it fixed for the whole gesture.
    if (event.pinchScale > 0 && Number.isFinite(event.pinchScale)) {
      const factor = event.pinchScale / (this.pinch || 1);
      this.pinch = event.pinchScale;
      if (factor === 1 || !Number.isFinite(factor)) return undefined;
      return { point: this.anchor, deltaX: 0, deltaY: 0, factor };
    }
    if (this.pinch > 0 || (!event.horizontal && !event.vertical)) return undefined;
    const scale = desktopScrollScale(screenWidth, shown, mac);
    if (event.source === 'touchpad') {
      const density = event.density ?? 1;
      this.unitsPerPixel = scale / (density > 0 && Number.isFinite(density) ? density : 1);
      return this.by(this.anchor, event.horizontal * this.unitsPerPixel, event.vertical * this.unitsPerPixel);
    }

    const rows = event.scrollStep ?? 1;
    const step = rows > 0 ? rows : 1;
    const dx = mac ? 0 : notchUnits(event.horizontal, step);
    const dy = mac ? 0 : notchUnits(event.vertical, step);
    const line = LINE_HEIGHT * scale;
    return this.by(point, event.horizontal / WHEEL_DEGREES * line, event.vertical / WHEEL_DEGREES * line, dx, dy);
  }

  coast(phase: 'begin' | 'update' | 'end', horizontal: number, vertical: number): DesktopAxisStep | undefined {
    if (this.momentum === 'none' || !this.anchor) return undefined;
    if (phase === 'end') {
      this.reset();
      return undefined;
    }
    if (phase === 'begin') {
      if (this.momentum !== 'waiting') return undefined;
      this.momentum = 'running';
    }
    if (this.momentum !== 'running') return undefined;
    return this.by(this.anchor, horizontal * this.unitsPerPixel, vertical * this.unitsPerPixel);
  }

  private by(
    point: TrackpadPoint, x: number, y: number, exactX: number = 0, exactY: number = 0,
  ): DesktopAxisStep | undefined {
    // Fractions belong to smooth input only, even with a discrete step on the other axis.
    const whole = this.scroll.by(exactX || !Number.isFinite(x) ? 0 : x, exactY || !Number.isFinite(y) ? 0 : y);
    const deltaX = exactX || whole.x;
    const deltaY = exactY || whole.y;
    if (!deltaX && !deltaY) return undefined;
    return { point, deltaX, deltaY };
  }
}
