// How far a computer's clock is from this phone's. Its times are written with its own clock, so a time
// that runs on here has to be moved to the phone's first.

/** A smaller gap is the request's own delay or ordinary drift, and is not corrected. */
const CLOCK_SKEW_MS = 2000;

/** What to add to a computer's time to get this phone's; `hostNow` is the computer's clock at `now`. */
export function clockOffsetOf(hostNow: number, now: number): number {
  const offset = now - hostNow;
  return Math.abs(offset) < CLOCK_SKEW_MS ? 0 : offset;
}
