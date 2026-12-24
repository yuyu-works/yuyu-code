import type { TrackpadPoint } from '../../../../../yuyu_kit/src/main/ets/index';

export type DesktopTrackpadAction =
  // `again`: it follows the click before it, as the second one of a double click does.
  | { kind: 'click'; again: boolean }
  | { kind: 'doubleClick' }
  // The left button goes down where the pointer is, and stays down until `release`.
  | { kind: 'press' }
  | { kind: 'release' }
  // `ms` is how long the step takes at the speed the finger has had of late. The time since the touch
  // before says little about that, since touches do not come evenly.
  | { kind: 'move'; dx: number; dy: number; ms: number };

// How soon after a tap the next one counts as following it.
export const DESKTOP_TAP_WINDOW = 320;

// These are the iPhone's, in RemoteDesktopTrackpadTouch.swift. Times are in milliseconds, distances in vp.
// A finger that is down for longer is no tap.
const TAP_TIME = 420;
// A finger that has come this far slides.
const SLIDE_DISTANCE = 10;
// How close to the tap before it the next one has to be.
const TAP_DISTANCE = 50;
// How long the second tap stays in place to press the button, and how far from where it came down that
// place may be, since a finger settles.
const HOLD_TIME = 150;
const HOLD_DISTANCE = 6;
// A finger that comes no further is still, but for the way it settles and trembles. One that comes
// further within `HOLD_TIME` slides slowly.
const STILL_DISTANCE = 1.5;
// The finger's speed is its average over this long.
const SPEED_TIME = 60;
// Touches are only told of a finger that moves, so one that is silent for longer rested.
const REST_TIME = 100;
// With an on-screen button down there is no tap to tell a slide from.
const STEER_DISTANCE = 2;

type Phase = 'up' | 'resting' | 'steering' | 'sliding' | 'dragging';

interface Spot {
  x: number;
  y: number;
  time: number;
}

function distance(a: TrackpadPoint, b: TrackpadPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// What a finger on the picture comes down to while it works as a trackpad. A slide only ever moves the
// pointer, however long the finger rested first, however slow it is and however soon it follows a tap.
// The left button is held for a drag only when the second tap of two stays in place.
//
// It hears of one finger at a time and has no clock of its own: when `deadline` passes without a touch,
// call `wait`.
export class RemoteDesktopTrackpadTouch {
  // The computer takes which click in a row one is, so each goes out as the finger lifts. For any other,
  // a tap waits until it is clear whether it is one of two or begins a drag.
  counts = false;
  private phase: Phase = 'up';
  private taps = true;
  // The last tap, as long as the next one can follow it.
  private tap?: Spot;
  private landing: Spot = { x: 0, y: 0, time: 0 };
  // Where the finger last came to rest.
  private still: Spot = this.landing;
  // The finger's way over the last `SPEED_TIME`, or since it last rested.
  private way: Spot[] = [this.landing];
  // How far along that way the pointer is.
  private followed: TrackpadPoint = this.landing;

  // Whether the finger moves the pointer, so that it can no longer turn out to be a tap or one of two.
  get following(): boolean { return this.phase === 'sliding' || this.phase === 'dragging'; }

  // When to call `wait`, if there is anything to wait for.
  get deadline(): number | undefined {
    if (!this.tap) return undefined;
    if (this.phase !== 'resting') return this.tap.time + DESKTOP_TAP_WINDOW;
    return (this.leftPlace() ? this.landing.time : this.still.time) + HOLD_TIME;
  }

  // Without `taps` the finger does something else by coming down, so that it only ever slides.
  down(point: TrackpadPoint, time: number, taps = true): DesktopTrackpadAction[] {
    const actions = this.wait(time);
    if (this.tap && distance(this.tap, point) > TAP_DISTANCE) actions.push(...this.settle());
    this.phase = 'resting';
    this.taps = taps;
    this.landing = this.still = { x: point.x, y: point.y, time };
    this.way = [this.landing];
    return actions;
  }

  move(point: TrackpadPoint, time: number): DesktopTrackpadAction[] {
    if (this.phase === 'up') return [];
    const actions = this.wait(time);
    this.add(point, time);
    if (this.following) return actions.concat(this.follow());
    if (this.slides(point, time)) return actions.concat(this.slide());
    if (distance(this.still, point) > STILL_DISTANCE) this.still = this.last();
    return actions;
  }

  up(point: TrackpadPoint, time: number): DesktopTrackpadAction[] {
    const phase = this.phase;
    if (phase === 'up') return [];
    this.add(point, time);
    let actions: DesktopTrackpadAction[] = [];
    if (this.following) {
      actions = this.follow();
      if (phase === 'dragging') actions.push({ kind: 'release' });
    } else if (distance(this.landing, point) >= (phase === 'steering' ? STEER_DISTANCE : SLIDE_DISTANCE)) {
      actions = this.slide();
    } else if (time - this.landing.time > TAP_TIME) {
      // A finger that only rested asks for nothing, but the tap before it still does.
      actions = this.settle();
    } else if (phase === 'resting' && this.taps) {
      actions = this.click();
    }
    this.phase = 'up';
    return actions;
  }

  // Another finger joins this one, or something else takes it away.
  cancel(): DesktopTrackpadAction[] {
    const actions: DesktopTrackpadAction[] = this.phase === 'dragging' ? [{ kind: 'release' }] : this.settle();
    this.phase = 'up';
    return actions;
  }

  // An on-screen button goes down. From now on the finger only moves the pointer for it, also when it
  // held the left button itself.
  steer(): DesktopTrackpadAction[] {
    if (this.phase === 'resting') this.phase = 'steering';
    else if (this.phase === 'dragging') this.phase = 'sliding';
    return this.settle();
  }

  // Tells that `time` came without another touch.
  wait(time: number): DesktopTrackpadAction[] {
    const deadline = this.deadline;
    if (deadline === undefined || time < deadline) return [];
    if (this.phase !== 'resting') return this.settle();
    if (this.leftPlace()) return this.slide();
    this.tap = undefined;
    this.phase = 'dragging';
    this.followed = this.last();
    return [{ kind: 'press' }];
  }

  private last(): Spot { return this.way[this.way.length - 1]; }

  private leftPlace(): boolean { return distance(this.landing, this.last()) > HOLD_DISTANCE; }

  private slides(point: TrackpadPoint, time: number): boolean {
    const length = distance(this.landing, point);
    const age = time - this.landing.time;
    if (this.phase === 'steering') return length >= STEER_DISTANCE;
    if (length >= SLIDE_DISTANCE) return true;
    if (this.tap && length > HOLD_DISTANCE) return age > HOLD_TIME;
    return age > TAP_TIME && length > STILL_DISTANCE;
  }

  private click(): DesktopTrackpadAction[] {
    const again = this.tap !== undefined;
    this.tap = again && !this.counts ? undefined : this.last();
    if (this.counts) return [{ kind: 'click', again }];
    return again ? [{ kind: 'doubleClick' }] : [];
  }

  // Nothing follows the last tap any more, so the click it waited with goes out.
  private settle(): DesktopTrackpadAction[] {
    const waited = this.tap !== undefined && !this.counts;
    this.tap = undefined;
    return waited ? [{ kind: 'click', again: false }] : [];
  }

  // The pointer follows from where the finger came down, not from where it was found to slide.
  private slide(): DesktopTrackpadAction[] {
    const actions = this.settle();
    this.phase = 'sliding';
    this.followed = this.landing;
    return actions.concat(this.follow());
  }

  private follow(): DesktopTrackpadAction[] {
    const from = this.followed;
    const to = this.last();
    const length = distance(from, to);
    if (length === 0) return [];
    this.followed = to;
    return [{ kind: 'move', dx: to.x - from.x, dy: to.y - from.y, ms: Math.min(1000, length / this.speed()) }];
  }

  private add(point: TrackpadPoint, time: number): void {
    const way = this.way;
    way.push({ x: point.x, y: point.y, time });
    while (way.length > 2 && (time - way[1].time >= SPEED_TIME || way[1].time - way[0].time > REST_TIME)) way.shift();
  }

  // In vp a millisecond.
  private speed(): number {
    const way = this.way;
    const time = this.last().time - way[0].time;
    let length = 0;
    for (let i = 1; i < way.length; i++) length += distance(way[i - 1], way[i]);
    return time > 0 ? length / time : 0;
  }
}
