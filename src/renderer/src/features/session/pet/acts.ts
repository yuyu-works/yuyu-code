// What a pet can do. The pixel companions share the layout of their sheets, `assets/pets/<pet>.png` and one more
// per outfit: a row for each act, a column for each frame, 30 by 32 cells a frame. The body takes 24
// by 24 of them; the rest is room for hats, bubbles and jumps.

/** How long the pet looks at the composer after the last key. */
export const LOOK_MS = 2200
/** How long it goes without a key or a click before it nods off. */
export const NAP_MS = 60_000
/** Three clicks this close together make it roll over. */
export const CLICKS_MS = 900

export interface Act {
  row: number
  frames: number
  /** How long each frame stays. */
  ms: number
  times?: number
  /** What always follows it. */
  then?: PetAct
}

export type PetAct =
  | 'sit'
  | 'blink'
  | 'play'
  | 'look'
  | 'send'
  | 'back'
  | 'nap'
  | 'sleep'
  | 'wake'
  | 'hop'
  | 'happy'
  | 'roll'
  | 'dizzy'

export const ACTS: Readonly<Record<PetAct, Act>> = {
  sit: { row: 0, frames: 1, ms: 0 },
  blink: { row: 1, frames: 3, ms: 70 },
  play: { row: 2, frames: 8, ms: 120 }, // its own little act, different for each pet
  look: { row: 3, frames: 2, ms: 80 }, // at what is being typed
  send: { row: 4, frames: 8, ms: 80 }, // dives into the composer; its last frame is empty
  back: { row: 5, frames: 4, ms: 80 }, // climbs out again
  nap: { row: 6, frames: 3, ms: 120, then: 'sleep' },
  sleep: { row: 7, frames: 2, ms: 800, times: 3 },
  wake: { row: 8, frames: 2, ms: 80 },
  hop: { row: 9, frames: 5, ms: 80, then: 'happy' },
  happy: { row: 10, frames: 2, ms: 300 },
  roll: { row: 11, frames: 8, ms: 80, then: 'dizzy' },
  dizzy: { row: 12, frames: 2, ms: 150, times: 3 },
}

/** Runs an act a frame at a time, and `done` once its last frame has had its time. Returns a stop. */
export function runAct(act: PetAct, show: (frame: number) => void, done: () => void): () => void {
  const { frames, ms, times = 1 } = ACTS[act]
  let timer: ReturnType<typeof setTimeout> | undefined
  const step = (n: number) => {
    if (n === frames * times) return done()
    show(n % frames)
    timer = setTimeout(step, ms, n + 1)
  }
  step(0)
  return () => clearTimeout(timer)
}

/** Where on its sheet a frame is, as a `background-position` in cells of `--cell`. */
export const framePosition = (act: PetAct, frame: number): string =>
  `calc(${-30 * frame} * var(--cell)) calc(${-32 * ACTS[act].row} * var(--cell))`
