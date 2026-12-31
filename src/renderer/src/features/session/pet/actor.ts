// What the pet does, and when. It never has more than one timer: the next frame of an act, the end
// of its look at the composer, or whichever of blinking, its own little act and nodding off is due
// first. Asleep, holding still or out of sight, it has none.
import type { Pet } from '@shared/settings'
import { ACTS, runAct, CLICKS_MS, LOOK_MS, NAP_MS, type PetAct } from './acts'
import { createBoat, type BoatFrame } from './boat'

export { LOOK_MS, NAP_MS } from './acts'
const BLINK_MS = [4000, 8000] as const
const PLAY_MS = [20_000, 40_000] as const

const between = ([from, to]: readonly [number, number]) => from + Math.random() * (to - from)

export interface PetView {
  draw(pet: Pet, act: PetAct, frame: number): void
  sail(frame: BoatFrame): void
  changed?(boat: boolean): void
  /** The pet asked to leave is out of sight. */
  gone(): void
}

export interface PetActor {
  /** Follows a change in Settings, including the echo of a menu choice. */
  dress(pet: Pet): void
  /** Dives into the composer, and `pet` climbs out and says hello. */
  swap(pet: Pet): void
  /** Dives into the composer for good. */
  leave(): void
  /** Climbs out again after `leave`, even when it was still on its way. */
  comeBack(): void
  /** The user edited the draft, and left it `empty` or not. */
  typed(empty: boolean): void
  /** The message is on its way: the pet dives in after it, and waits there. */
  sent(): void
  /** The message did not go: the pet climbs out again. */
  notSent(): void
  pressed(): void
  /** Motion is reduced: it sits, whatever happens. */
  setStill(still: boolean): void
  /** Nobody sees it: the window is hidden or in the background, or the pet has no place. */
  setPaused(paused: boolean): void
}

// Keep the outgoing figure, its hit area and its clock until it has gone. Repeated choices
// during the crossing only replace the destination. Pixel-to-pixel swaps use the same sheet acts.
export function createPet(view: PetView, first: Pet): PetActor {
  let paused = true
  let still = false
  let boat = first === 'yu'
  // Opening the letter or hiding the companion may interrupt a swap.
  let away: 'leaving' | 'gone' | null = null
  let next: Pet | null = null
  const make = (id: Pet) =>
    id === 'yu' ? createBoat(view.sail, left) : createPixel({ draw: view.draw, gone: left }, id)
  let active = make(first)

  function followMotion() {
    active.setStill(still)
    active.setPaused(paused)
  }

  function left() {
    if (away) {
      away = 'gone'
      return view.gone()
    }
    if (!next) return
    const id = next
    next = null
    // Both actors draw into the same figure. Retire the old clock without painting a last frame.
    active.stop()
    boat = id === 'yu'
    active = make(id)
    view.changed?.(boat)
    followMotion()
    if (!still && !paused) active.comeBack()
  }

  function change(to: Pet, swap: boolean) {
    if (away || next) {
      next = to
      return
    }
    if (boat !== (to === 'yu')) {
      next = to
      active.leave()
    } else if ('dress' in active) {
      if (swap) active.swap(to)
      else active.dress(to)
    }
  }

  return {
    dress: (to) => change(to, false),
    swap: (to) => change(to, true),
    leave() {
      if (away) return
      away = 'leaving'
      if (!next) active.leave()
    },
    comeBack() {
      const gone = away === 'gone'
      away = null
      if (next) {
        if (gone) left()
        return
      }
      if (gone) followMotion()
      active.comeBack()
    },
    typed(empty) {
      if (!away) active.typed(empty)
    },
    pressed() {
      if (!away) active.pressed()
    },
    sent() {
      if (!away) active.sent()
    },
    notSent() {
      if (!away) active.notSent()
    },
    setStill(on) {
      still = on
      if (away !== 'gone') active.setStill(on)
    },
    setPaused(on) {
      paused = on
      if (away !== 'gone') active.setPaused(on)
    },
  }
}

function createPixel(
  view: Pick<PetView, 'draw' | 'gone'>,
  first: Pet,
): PetActor & { stop(): void } {
  let pet = first
  /** Who climbs out once the pet has dived in. */
  let next: Pet | null = null
  let act: PetAct = 'sit'
  let frame = 0
  let queue: PetAct[] = []
  /** Why it dives in, unless another one is to climb out. */
  let diving: 'sent' | 'leaving' | null = null
  let still = false
  let paused = true
  let clicks: number[] = []
  let blinkAt = 0
  let playAt = 0
  let stirredAt = 0
  let stop = () => {}

  const show = (n: number) => {
    frame = n
    view.draw(pet, act, frame)
  }
  const wait = (ms: number, run: () => void) => {
    stop()
    const timer = setTimeout(run, ms)
    stop = () => clearTimeout(timer)
  }
  const run = (name: PetAct, ...then: PetAct[]) => {
    stop()
    act = name
    queue = then
    stop = runAct(name, show, () => ended(name))
  }

  /** Sits, and waits for the next thing to do. */
  const sit = () => {
    stop()
    act = 'sit'
    queue = []
    show(0)
    if (still || paused) return
    const now = performance.now()
    if (blinkAt <= now) blinkAt = now + between(BLINK_MS)
    if (playAt <= now) playAt = now + between(PLAY_MS)
    const napAt = stirredAt + NAP_MS
    const due = Math.min(blinkAt, playAt, napAt)
    wait(Math.max(0, due - now), () =>
      run(due === napAt ? 'nap' : due === playAt ? 'play' : 'blink'),
    )
  }

  function ended(name: PetAct) {
    if (name === 'send') {
      // It stays in until the page goes, or the message comes back.
      if (diving === 'sent') return
      if (diving === 'leaving') return left()
      land()
    }
    const following = ACTS[name].then ?? queue.shift()
    if (following) return run(following, ...queue)
    // Nothing wakes it but a key or a click.
    if (name === 'sleep') return
    if (name === 'look') return wait(LOOK_MS - (performance.now() - stirredAt), sit)
    sit()
  }

  /** Whoever is to climb out is there from now on. */
  const land = () => {
    if (next) pet = next
    next = null
  }
  const dress = (to: Pet) => {
    if (to === (next ?? pet)) return
    const swapping = next !== null
    next = null
    pet = to
    if (swapping) sit()
    else show(frame)
  }
  const left = () => {
    stop()
    diving = null
    act = 'sit'
    view.gone()
  }
  /** Starts an act over whatever is under way. */
  const takeOver = (name: PetAct, ...then: PetAct[]) => {
    land()
    run(name, ...then)
  }
  const asleep = () => act === 'nap' || act === 'sleep'
  const stir = () => {
    stirredAt = performance.now()
  }

  show(0)
  return {
    stop: () => stop(),
    dress,
    swap(to) {
      stir()
      if (still || paused || diving) return dress(to)
      next = to
      run('send', 'back', 'hop')
    },
    leave() {
      land()
      if (still || paused) return left()
      diving = 'leaving'
      run('send')
    },
    comeBack() {
      diving = null
      stir()
      if (still || paused) return sit()
      takeOver('back', 'hop')
    },
    typed(empty) {
      stir()
      // Sending empties the draft too, which must not cut the dive short.
      if (still || paused || diving) return
      if (act === 'wake') queue = empty ? [] : ['look']
      else if (act === 'look') {
        if (empty) sit()
        else if (frame === ACTS.look.frames - 1) wait(LOOK_MS, sit)
      } else if (!empty) {
        if (asleep()) takeOver('wake', 'look')
        else takeOver('look')
      }
    },
    sent() {
      if (still || diving) return
      land()
      diving = 'sent'
      if (!paused) return run('send')
      stop()
      act = 'send'
      show(ACTS.send.frames - 1)
    },
    notSent() {
      if (diving !== 'sent') return
      diving = null
      stir()
      if (still || paused) return sit()
      run('back')
    },
    pressed() {
      stir()
      if (still || paused || act === 'send' || act === 'roll' || act === 'dizzy') return
      if (asleep()) return takeOver('wake')
      const now = performance.now()
      clicks = [...clicks.filter((at) => now - at < CLICKS_MS), now]
      if (clicks.length < 3) return takeOver('hop')
      clicks = []
      takeOver('roll')
    },
    setStill(on) {
      if (still === on) return
      still = on
      if (diving === 'leaving') return left()
      diving = null
      land()
      sit()
    },
    setPaused(on) {
      if (paused === on) return
      paused = on
      if (on && diving === 'leaving') return left()
      land()
      blinkAt = 0
      playAt = 0
      stir()
      if (diving !== 'sent') return sit()
      stop()
      show(ACTS.send.frames - 1)
    },
  }
}
