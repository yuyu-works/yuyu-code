// A long press on an avatar. Held long enough it pets the figure, which then throws hearts on a beat
// until the press ends. One press counts at a time, so a second finger cannot start a second beat
// that nothing stops, and a page gone quiet ends the pet, since the press may never end there.

export const HOLD_MS = 480
export const BEAT_MS = 1100

export interface PressTimers {
  setTimeout(run: () => void, ms: number): number
  clearTimeout(id: number): void
  setInterval(run: () => void, ms: number): number
  clearInterval(id: number): void
}

export interface Press {
  readonly petting: boolean
  /** A pointer or key goes down; `hearts` says whether a pet throws them. */
  down(hearts: boolean): void
  /**
   * The pointer or key comes up. Says whether it was held long enough to pet, even when the pet was
   * cut short, so the click after it does nothing.
   */
  up(): boolean
  /** Ends the press and its pet: the pointer left, the window lost focus, or motion stopped. */
  cancel(): void
}

export function createPress(
  on: { pet(): void; beat(): void; end(): void },
  { timers = window, quiet = () => false }: { timers?: PressTimers; quiet?: () => boolean } = {},
): Press {
  let pressing = false
  let held = false
  let petting = false
  let hold = 0
  let beat = 0
  const end = () => {
    timers.clearTimeout(hold)
    pressing = false
    if (!petting) return
    petting = false
    timers.clearInterval(beat)
    on.end()
  }
  return {
    get petting() {
      return petting
    },
    down(hearts) {
      if (pressing) return
      pressing = true
      held = false
      hold = timers.setTimeout(() => {
        held = true
        if (quiet()) {
          end()
          return
        }
        petting = true
        on.pet()
        if (!hearts) return
        on.beat()
        beat = timers.setInterval(() => (quiet() ? end() : on.beat()), BEAT_MS)
      }, HOLD_MS)
    },
    up() {
      end()
      const long = held
      held = false
      return long
    },
    cancel: end,
  }
}
