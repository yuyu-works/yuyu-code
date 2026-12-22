// Tells a stroke from a tickle while the pointer goes back and forth over an avatar. The beat says
// which: by speed alone, a brisk stroke is taken for a tickle.

export type Rub = 'stroke' | 'tickle'

/** The pointer has turned once it is this many px back from its farthest, so a tremor is no rub. */
const TURN_PX = 6
/** After this long still or away the pointer starts over, so one that only passes by is no rub. */
const PAUSE_MS = 500
/** Turns from before this belong to another rub. */
const STROKE_MS = 1400
/** A tickle takes five turns within this. */
const TICKLE_MS = 900
/** A pass quicker than this is a jiggle. */
const PASS_MS = 170
/** How long the figure enjoys one before the next counts. */
const REST_MS: Record<Rub, number> = { stroke: 1600, tickle: 1500 }

export function createRub() {
  let farthest: number | null = null
  let way: -1 | 0 | 1 = 0
  let turns: number[] = []
  let seen = 0
  let rest = 0
  const startOver = () => {
    farthest = null
    way = 0
    turns = []
  }
  return {
    /** The pointer is at `x` at `now` ms. Returns the rub it has just made, and which way it goes. */
    move(x: number, now: number): { rub: Rub; way: -1 | 1 } | null {
      if (now - seen > PAUSE_MS) startOver()
      seen = now
      if (now < rest) return null
      const step = farthest === null ? 0 : x - farthest
      if (farthest === null || step * way > 0) {
        farthest = x
        return null
      }
      if (Math.abs(step) < TURN_PX) return null
      const turned = way !== 0
      const next = step > 0 ? 1 : -1
      way = next
      farthest = x
      if (!turned) return null
      turns = [...turns.filter((at) => now - at < STROKE_MS), now]
      const third = turns.at(-3)
      if (third === undefined) return null
      const slow = (now - third) / 2 >= PASS_MS
      if (!slow && turns.filter((at) => now - at < TICKLE_MS).length < 5) return null
      const rub = slow ? 'stroke' : 'tickle'
      startOver()
      rest = now + REST_MS[rub]
      return { rub, way: next }
    },
  }
}
