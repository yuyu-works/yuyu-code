// How far the thumb moves from the middle, in vp.
export const WHEEL_REACH = 40;

const DEAD_ZONE = 5;
const THUMB = 16;
const SLOWEST = 120;
const FASTEST = 2400;
const TICK = 30;

// Desktop pixels a second. Like a mouse wheel, up is negative.
export function wheelSpeed(offset: number): number {
  const push = Math.min(1, (Math.abs(offset) - DEAD_ZONE) / (WHEEL_REACH - DEAD_ZONE));
  return push <= 0 ? 0 : Math.sign(offset) * (SLOWEST + (FASTEST - SLOWEST) * push * push);
}

// Scrolls for as long as a finger holds the thumb away from the middle.
export class RemoteDesktopWheel {
  private readonly scroll: (deltaY: number) => void;
  private grip = 0;
  private offset = 0;
  private rest = 0;
  private timer = -1;

  constructor(scroll: (deltaY: number) => void) {
    this.scroll = scroll;
  }

  // Positions count from the middle of the strip. Returns where the thumb goes.
  start(y: number): number {
    this.stop();
    // A finger on the thumb takes hold of it. One further away pulls the thumb to it.
    this.grip = Math.abs(y) <= THUMB ? y : 0;
    this.timer = setInterval((): void => this.tick(), TICK);
    return this.move(y);
  }

  move(y: number): number {
    if (this.timer === -1) return 0;
    this.offset = Math.max(-WHEEL_REACH, Math.min(WHEEL_REACH, y - this.grip));
    return this.offset;
  }

  stop(): void {
    if (this.timer !== -1) clearInterval(this.timer);
    this.timer = -1;
    this.offset = this.rest = 0;
  }

  // Hosts scroll by whole pixels, so carry the rest over.
  private tick(): void {
    this.rest += wheelSpeed(this.offset) * TICK / 1000;
    const step = Math.trunc(this.rest);
    this.rest -= step;
    if (step !== 0) this.scroll(step);
  }
}
