import type { TrackpadPoint } from '../../../../../yuyu_kit/src/main/ets/index';

// Distances are in vp and times in milliseconds. Nothing here has a clock of its own.

// Two fingers that slide never keep quite the same distance, and two that pinch never stay in one place.
// Once they went further than this, whichever they did more of is what they do.
const CLEAR_DISTANCE = 10;
// The speed of the fingers is their average over at least this long, or a touch that comes late would look fast.
const SPEED_TIME = 60;
// Moves wait for the next frame and a lift does not, so fingers that lift this soon after a move did not rest.
const FRAME = 16;
// Slow frames can exceed SPEED_TIME; allow lifting up to one slow frame after the last move.
const MAX_FRAME = 200;
// The system's lists slow down by this much, at the friction of 0.75 they have unless told otherwise.
const FRICTION = 4.2 * 0.75 / 1000;
// They also go no faster than this once let go.
const FASTEST = 9;
// Slower than this, a page has all but stopped.
const SLOWEST = 0.015;
// For a computer that does not say how wide its screen is.
const USUAL_SCREEN = 1920;
// A computer takes no longer step than this at once.
const LONGEST_STEP = 10000;

const NONE: TrackpadPoint = { x: 0, y: 0 };

interface Pair {
  // Halfway between the fingers.
  x: number;
  y: number;
  // How far apart they are.
  span: number;
}

interface Spot {
  x: number;
  y: number;
  time: number;
}

export interface DesktopTwoFingerStep {
  // Where the middle of the fingers was, and how far it went from there.
  from: TrackpadPoint;
  dx: number;
  dy: number;
  // How many times as far apart the fingers are.
  factor: number;
}

function pairOf(a: TrackpadPoint, b: TrackpadPoint): Pair {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}

// How many units a finger scrolls by for each vp it goes, so that the page stays under it. `shown` is how
// wide the picture of the screen is on the phone, with its zoom. A unit is a point of the screen on a Mac.
// Elsewhere 40 of them are a notch of a mouse wheel, which is about 100 pixels.
export function desktopScrollScale(screenWidth: number, shown: number, mac: boolean): number {
  const width = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth : USUAL_SCREEN;
  return width / (shown > 1 ? shown : 1) * (mac ? 1 : 0.4);
}

// Tells two fingers that slide from two that pinch.
export class RemoteDesktopTwoFingers {
  // What the fingers do, once that is clear. It stays that way until the last one lifts and `reset`.
  kind?: 'slide' | 'pinch';
  private landed: Pair = pairOf(NONE, NONE);
  private last: Pair = this.landed;
  // Where the middle of the fingers was, from `SPEED_TIME` ago on.
  private way: Spot[] = [];

  reset(): void {
    this.kind = undefined;
    this.way = [];
  }

  // One of the fingers came or went, so that the middle is somewhere else now.
  land(a: TrackpadPoint, b: TrackpadPoint, time: number): void {
    this.landed = this.last = pairOf(a, b);
    this.way = [{ x: this.last.x, y: this.last.y, time }];
  }

  // Returns nothing until it is clear what the fingers do. The first step counts from where that became
  // clear, so that nothing jumps.
  move(a: TrackpadPoint, b: TrackpadPoint, time: number): DesktopTwoFingerStep | undefined {
    let from = this.last;
    const to = this.last = pairOf(a, b);
    this.way.push({ x: to.x, y: to.y, time });
    this.trim(time);
    if (this.kind === undefined) {
      const slid = this.slid(to);
      const spread = this.spread(to);
      const far = Math.max(slid, spread);
      if (far <= CLEAR_DISTANCE || slid === spread) return undefined;
      this.kind = slid > spread ? 'slide' : 'pinch';
      const before = Math.max(this.slid(from), this.spread(from));
      const part = before < CLEAR_DISTANCE ? (CLEAR_DISTANCE - before) / (far - before) : 0;
      from = {
        x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part,
        span: from.span + (to.span - from.span) * part,
      };
    }
    return { from: { x: from.x, y: from.y }, dx: to.x - from.x, dy: to.y - from.y, factor: to.span / from.span };
  }

  // One of the two lifts. Returns how fast they went, in vp a millisecond. Touches only tell of a finger
  // that moves, so without one the fingers rest.
  lift(time: number): TrackpadPoint {
    const way = this.way;
    this.way = [];
    if (way.length < 2) return NONE;
    const last = way[way.length - 1];
    const frame = Math.min(MAX_FRAME, Math.max(FRAME, last.time - way[way.length - 2].time));
    if (time - last.time >= frame + SPEED_TIME - FRAME) return NONE;
    while (way.length > 2 && time - way[1].time >= SPEED_TIME) way.shift();
    const first = way[0];
    const took = Math.max(last.time, time - frame) - first.time;
    return took > 0 ? { x: (last.x - first.x) / took, y: (last.y - first.y) / took } : NONE;
  }

  private slid(pair: Pair): number { return Math.hypot(pair.x - this.landed.x, pair.y - this.landed.y); }

  private spread(pair: Pair): number { return Math.abs(pair.span - this.landed.span); }

  private trim(time: number): void {
    while (this.way.length > 1 && time - this.way[1].time >= SPEED_TIME) this.way.shift();
  }
}

// What a page scrolls by, first with the fingers and then on its own.
export class RemoteDesktopScroll {
  // Less than a unit each way, which the computer has not heard of.
  private rest = NONE;
  // In vp a millisecond, as of `time`.
  private speed = NONE;
  private time = 0;

  get gliding(): boolean { return this.speed !== NONE; }

  stop(): void {
    this.rest = this.speed = NONE;
  }

  // Returns whole units, since a computer rounds each step and a slow finger would scroll nothing. The rest
  // waits for the next step. It has a direction like the step, so going back takes it back.
  by(x: number, y: number): TrackpadPoint {
    const sum: TrackpadPoint = { x: this.rest.x + x, y: this.rest.y + y };
    const whole: TrackpadPoint = { x: Math.trunc(sum.x) || 0, y: Math.trunc(sum.y) || 0 };
    this.rest = { x: sum.x - whole.x, y: sum.y - whole.y };
    return {
      x: Math.max(-LONGEST_STEP, Math.min(LONGEST_STEP, whole.x)),
      y: Math.max(-LONGEST_STEP, Math.min(LONGEST_STEP, whole.y)),
    };
  }

  // The fingers let go of the page at this speed.
  release(speed: TrackpadPoint, time: number): void {
    this.time = time;
    this.pace(speed, Math.min(1, FASTEST / Math.hypot(speed.x, speed.y)));
  }

  // Returns how far the page went on its own since the last time, in vp.
  glide(time: number): TrackpadPoint {
    const { speed } = this;
    const left = Math.exp(-FRICTION * Math.max(0, time - this.time));
    this.time = time;
    this.pace(speed, left);
    return { x: speed.x * (1 - left) / FRICTION, y: speed.y * (1 - left) / FRICTION };
  }

  private pace(speed: TrackpadPoint, part: number): void {
    const next: TrackpadPoint = { x: speed.x * part, y: speed.y * part };
    this.speed = Math.hypot(next.x, next.y) > SLOWEST ? next : NONE;
  }
}
