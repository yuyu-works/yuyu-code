// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pet } from '@shared/settings'
import { ACTS, type PetAct } from './acts'
import { createPet, LOOK_MS, NAP_MS } from './actor'
import type { BoatFrame } from './boat'

const lasts = (...acts: PetAct[]) =>
  acts.reduce((sum, act) => sum + ACTS[act].frames * ACTS[act].ms * (ACTS[act].times ?? 1), 0)
/** With `Math.random` in the middle, as below. */
const BLINK_AT = 6000
const PLAY_AT = 30_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function setup(still = false) {
  let drawn: { pet: Pet; act: PetAct; frame: number }[] = []
  let gone = 0
  const actor = createPet(
    {
      sail: () => {},
      draw: (pet, act, frame) => drawn.push({ pet, act, frame }),
      gone: () => (gone += 1),
    },
    'horse',
  )
  actor.setStill(still)
  actor.setPaused(false)
  return {
    actor,
    gone: () => gone,
    now: () => drawn.at(-1)!,
    /** Moves the clock on, a moment at a time: there is never a second timer. */
    advance(ms: number) {
      for (let left = ms; left > 0; left -= 10) {
        vi.advanceTimersByTime(Math.min(10, left))
        expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
      }
    },
    /** Lets a long time go by at once, which is safe only without a timer: none may start either. */
    pass(ms: number) {
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(ms)
      expect(vi.getTimerCount()).toBe(0)
    },
    /** What it did since the last time this was asked, such as `horse send`. */
    did() {
      const acts = drawn.map(({ pet, act }) => `${pet} ${act}`)
      drawn = drawn.slice(-1)
      return acts.filter((act, n) => n === 0 || act !== acts[n - 1])
    },
  }
}

describe('The pet left alone', () => {
  it('blinks, does its own little act, nods off after a minute and then runs no timer', () => {
    const { actor, advance, pass, did, now } = setup()
    expect(vi.getTimerCount()).toBe(1)
    advance(BLINK_AT - 10)
    expect(did()).toEqual(['horse sit'])
    advance(10 + lasts('blink'))
    expect(did()).toEqual(['horse sit', 'horse blink', 'horse sit'])
    advance(PLAY_AT - BLINK_AT)
    expect(did()).toContain('horse play')
    advance(NAP_MS - PLAY_AT + lasts('play', 'nap', 'sleep'))
    expect(did().slice(-2)).toEqual(['horse nap', 'horse sleep'])
    pass(10 * NAP_MS)
    expect(now()).toEqual({ pet: 'horse', act: 'sleep', frame: 1 })
    actor.pressed()
    expect(did()).toEqual(['horse sleep', 'horse wake'])
    advance(lasts('wake'))
    expect(now().act).toBe('sit')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('has no timer while nobody sees it, and starts over when it is back', () => {
    const { actor, advance, pass, did, now } = setup()
    for (const start of [() => {}, () => actor.typed(false), () => actor.pressed()]) {
      start()
      advance(90)
      actor.setPaused(true)
      expect(vi.getTimerCount()).toBe(0)
      expect(now()).toEqual({ pet: 'horse', act: 'sit', frame: 0 })
      did()
      pass(10 * NAP_MS)
      expect(did()).toEqual(['horse sit'])
      actor.setPaused(false)
      advance(BLINK_AT - 10)
      expect(did()).toEqual(['horse sit'])
      advance(20)
      expect(now().act).toBe('blink')
      advance(lasts('blink'))
    }
  })
})

describe('Typing', () => {
  it('turns the pet to the composer until 2.2 seconds after the last key', () => {
    const { actor, advance, did, now } = setup()
    advance(BLINK_AT - 100)
    actor.typed(false)
    for (let n = 0; n < 5; n += 1) {
      advance(LOOK_MS - 10)
      expect(now()).toEqual({ pet: 'horse', act: 'look', frame: 1 })
      actor.typed(false)
    }
    // Neither a blink nor its little act cut in.
    expect(did()).toEqual(['horse sit', 'horse look'])
    advance(LOOK_MS - 10)
    expect(now().act).toBe('look')
    advance(20)
    expect(now().act).toBe('sit')
  })

  it('turns back at once when the draft is emptied', () => {
    const { actor, advance, now } = setup()
    actor.typed(false)
    advance(500)
    actor.typed(true)
    expect(now().act).toBe('sit')
  })

  it('wakes it up first when it is asleep', () => {
    const { actor, advance, did } = setup()
    advance(NAP_MS + lasts('play', 'nap', 'sleep'))
    did()
    actor.typed(false)
    actor.typed(false)
    advance(lasts('wake', 'look'))
    expect(did()).toEqual(['horse sleep', 'horse wake', 'horse look'])
  })
})

describe('Sending', () => {
  it('dives in after the message and stays there, without a timer', () => {
    const { actor, advance, did, now } = setup()
    actor.typed(false)
    advance(500)
    actor.sent()
    advance(100)
    // The draft is emptied while it is on its way, and it cannot be clicked.
    actor.typed(true)
    actor.pressed()
    advance(lasts('send'))
    expect(did()).toEqual(['horse sit', 'horse look', 'horse send'])
    expect(now().frame).toBe(ACTS.send.frames - 1)
    expect(vi.getTimerCount()).toBe(0)
    // Nor does it come out because the window was in the background.
    actor.setPaused(true)
    actor.setPaused(false)
    expect(now()).toEqual({ pet: 'horse', act: 'send', frame: ACTS.send.frames - 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('climbs out again when the message did not go', () => {
    const { actor, advance, did } = setup()
    actor.notSent()
    expect(did()).toEqual(['horse sit'])
    actor.sent()
    advance(200)
    actor.notSent()
    advance(lasts('back'))
    expect(did()).toEqual(['horse sit', 'horse send', 'horse back', 'horse sit'])
  })
})

describe('Clicking the pet', () => {
  it('makes it hop and be happy', () => {
    const { actor, advance, did } = setup()
    actor.pressed()
    advance(lasts('hop', 'happy'))
    expect(did()).toEqual(['horse sit', 'horse hop', 'horse happy', 'horse sit'])
  })

  it('makes it roll over once for three clicks in a row', () => {
    const { actor, advance, did } = setup()
    for (let n = 0; n < 12; n += 1) {
      actor.pressed()
      advance(100)
    }
    advance(lasts('roll', 'dizzy') - 1000)
    expect(did()).toEqual(['horse sit', 'horse hop', 'horse roll', 'horse dizzy', 'horse sit'])
    for (let n = 0; n < 4; n += 1) {
      actor.pressed()
      advance(460)
    }
    expect(did()).not.toContain('horse roll')
  })
})

describe('Changing the pet', () => {
  it('sees one off and the next one in, two seconds in all', () => {
    const { actor, advance, did } = setup()
    actor.swap('axo')
    advance(lasts('send') - 10)
    expect(did()).toEqual(['horse sit', 'horse send'])
    advance(10 + lasts('back', 'hop', 'happy'))
    expect(did()).toEqual(['horse send', 'axo back', 'axo hop', 'axo happy', 'axo sit'])
    expect(lasts('send', 'back', 'hop', 'happy')).toBeLessThanOrEqual(2000)
  })

  it.each([0, 300, 800, 1500])('ends with the one asked for last, %i ms apart', (pause) => {
    const { actor, advance, now } = setup()
    for (const pet of ['axo', 'seal', 'bird'] as const) {
      actor.swap(pet)
      // The setting follows a moment later, and changes nothing.
      actor.dress(pet)
      advance(pause)
    }
    expect(now().act).not.toBe('sit')
    advance(2000)
    expect(now()).toEqual({ pet: 'bird', act: 'sit', frame: 0 })
  })

  it('has the new one there at once when a key cuts it short', () => {
    const { actor, advance, now } = setup()
    actor.swap('axo')
    advance(200)
    actor.typed(false)
    expect(now()).toEqual({ pet: 'axo', act: 'look', frame: 0 })
  })

  it('has the new one there at once when the window is hidden half way', () => {
    const { actor, advance, now } = setup()
    actor.swap('axo')
    advance(200)
    actor.setPaused(true)
    expect(now()).toEqual({ pet: 'axo', act: 'sit', frame: 0 })
  })

  it('only changes the picture for a change made elsewhere', () => {
    const { actor, advance, did, now } = setup()
    actor.dress('seal')
    expect(did()).toEqual(['horse sit', 'seal sit'])
    actor.swap('bird')
    advance(200)
    actor.dress('duck')
    expect(now()).toEqual({ pet: 'duck', act: 'sit', frame: 0 })
  })
})

describe('Hiding the pet', () => {
  it('dives in and is gone, and climbs out again when that is undone', () => {
    const { actor, advance, did, gone } = setup()
    actor.leave()
    actor.typed(false)
    actor.pressed()
    advance(lasts('send') - 10)
    expect(gone()).toBe(0)
    advance(10)
    expect(gone()).toBe(1)
    expect(did()).toEqual(['horse sit', 'horse send'])
    expect(vi.getTimerCount()).toBe(0)
    actor.comeBack()
    advance(lasts('back', 'hop', 'happy'))
    expect(did()).toEqual(['horse send', 'horse back', 'horse hop', 'horse happy', 'horse sit'])
    expect(gone()).toBe(1)
  })

  it('never goes when it is undone on the way', () => {
    const { actor, advance, gone, now } = setup()
    actor.leave()
    advance(300)
    actor.comeBack()
    expect(now()).toEqual({ pet: 'horse', act: 'back', frame: 0 })
    advance(2000)
    expect(gone()).toBe(0)
    expect(now().act).toBe('sit')
  })

  it('is gone at once when the window is hidden on the way', () => {
    const { actor, advance, gone } = setup()
    actor.leave()
    advance(300)
    actor.setPaused(true)
    expect(gone()).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Reduced motion', () => {
  it('only ever sits, without a timer', () => {
    const { actor, advance, did, gone, now } = setup(true)
    advance(2 * NAP_MS)
    actor.typed(false)
    actor.pressed()
    actor.pressed()
    actor.pressed()
    actor.sent()
    advance(1000)
    actor.notSent()
    expect(did()).toEqual(['horse sit'])
    actor.swap('axo')
    expect(now()).toEqual({ pet: 'axo', act: 'sit', frame: 0 })
    actor.leave()
    expect(gone()).toBe(1)
    actor.comeBack()
    expect(did()).toEqual(['horse sit', 'axo sit'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops what is under way when it is turned on', () => {
    const { actor, advance, now } = setup()
    actor.pressed()
    advance(100)
    actor.setStill(true)
    expect(now()).toEqual({ pet: 'horse', act: 'sit', frame: 0 })
    expect(vi.getTimerCount()).toBe(0)
    actor.setStill(false)
    expect(vi.getTimerCount()).toBe(1)
  })
})

function launch(first: Pet = 'yu', still = false) {
  const frames: BoatFrame[] = []
  const visits: Pet[] = []
  const visit = (id: Pet) => {
    if (visits.at(-1) !== id) visits.push(id)
  }
  const gone = vi.fn()
  const actor = createPet(
    {
      draw: visit,
      sail: (frame) => {
        visit('yu')
        frames.push({ ...frame })
      },
      gone,
    },
    first,
  )
  actor.setStill(still)
  actor.setPaused(false)
  return { actor, frames, last: () => frames.at(-1)!, visits, gone }
}

function expectAfloat(frames: BoatFrame[]) {
  expect(frames.length).toBeGreaterThan(1)
  for (const { y, roll, turn } of frames) {
    const bottom = y + 3 * Math.cos(roll)
    const tilt = 14.6 * turn * Math.sin(roll)
    expect(bottom - tilt).toBeGreaterThanOrEqual(0)
    expect(bottom + tilt).toBeGreaterThanOrEqual(0)
    expect(Math.abs(roll)).toBeLessThanOrEqual((14 * Math.PI) / 180)
  }
}

describe('The paper boat', () => {
  const tick = (ms: number) => vi.advanceTimersByTime(ms)

  it('settles, waits on one timer, catches a breeze, then drops sail and sleeps until stirred', () => {
    const { actor, frames, last } = launch()
    tick(6100)
    expect(frames.length).toBeGreaterThan(10)
    expect(frames.length).toBeLessThanOrEqual(185)
    expect(last()).toMatchObject({ x: 0, roll: 0, lower: 0 })
    const count = frames.length
    expect(vi.getTimerCount()).toBe(1)
    tick(19000)
    expect(frames).toHaveLength(count)
    tick(15000)
    expect(frames.slice(count).some((f) => f.wind > 0.4)).toBe(true)
    tick(23000)
    expect(last()).toMatchObject({ lower: 1, chop: 0, roll: 0 })
    expect(vi.getTimerCount()).toBe(0)
    actor.setPaused(true)
    actor.setPaused(false)
    tick(NAP_MS)
    expect(vi.getTimerCount()).toBe(0)
    actor.typed(false)
    tick(1100)
    expect(last().lower).toBeLessThan(0.1)
    expect(last().x).toBeLessThan(-22)
  })

  it('pushes on each keystroke and returns 2.2 seconds after the last one', () => {
    const { actor, last } = launch()
    actor.typed(false)
    tick(1800)
    expect(last()?.x).toBeCloseTo(-26, 0)
    const wind = last().wind
    actor.typed(false)
    tick(300)
    expect(last().wind).toBeGreaterThan(wind)
    expect(last().x).toBeLessThan(-26)
    tick(LOOK_MS - 330)
    expect(last().x).toBeLessThan(-24)
    tick(6400)
    expect(last().x).toBe(0)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('leaves a wake, stays away after a send and returns from the right on failure', () => {
    const { actor, last, gone } = launch()
    actor.sent()
    tick(800)
    actor.typed(true)
    actor.pressed()
    expect(last()?.x).toBeLessThan(-50)
    expect(last().wind).toBeGreaterThan(1)
    expect(last().ripples.length).toBeGreaterThan(0)
    tick(700)
    expect(last().opacity).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(gone).not.toHaveBeenCalled()
    actor.notSent()
    tick(300)
    expect(last().x).toBeGreaterThan(20)
    tick(2000)
    expect(Math.abs(last().x)).toBeLessThan(4)
  })

  it('fills the sail and rocks twice without lifting either end of the hull out of the water', () => {
    const { actor, frames, last } = launch()
    tick(6100)
    frames.length = 0
    actor.pressed()
    tick(1800)
    const angles = frames.map((f) => (f.roll * 180) / Math.PI)
    expect(Math.max(...angles)).toBeLessThanOrEqual(14.1)
    expect(Math.max(...angles)).toBeGreaterThan(12)
    expect(Math.min(...angles)).toBeGreaterThanOrEqual(-14.1)
    expect(angles.filter((a, i) => a > 2 && (angles[i - 1] ?? 0) <= 2)).toHaveLength(2)
    expect(Math.max(...frames.map((f) => f.wind))).toBeGreaterThan(1)
    expectAfloat(frames)
    tick(50)
    expect(last()).toMatchObject({ roll: 0, wind: 0.24, ripples: [] })
  })

  it.each([false, true])('stays afloat through repeated edits, starting mid-rock: %s', (tap) => {
    const { actor, frames, last } = launch()
    tick(6100)
    frames.length = 0
    if (tap) {
      actor.pressed()
      tick(640)
      expect(last().roll).toBeLessThan(-0.1)
    }
    // Each repeated backspace still leaves a nonempty draft.
    for (let i = 0; i < 90; i++) {
      actor.typed(false)
      tick(32)
    }
    expect(last().x).toBeLessThan(-25)
    actor.typed(true)
    tick(6100)
    expectAfloat(frames)
    expect(last().roll).toBe(0)
  })

  it('bounds the push from a burst of edits before the next frame', () => {
    const { actor, last } = launch()
    for (let i = 0; i < 100; i++) actor.typed(false)
    tick(16)
    expect(last().roll).toBeLessThan(0)
    expect(last().roll).toBeGreaterThan(-0.03)
  })

  it.each([80, 225, 420])('stays afloat for two turns with taps %i ms apart', (gap) => {
    // Give each animation callback a 120 Hz step, including the two peaks at 225 ms.
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const { actor, frames, last } = launch()
    const advance = (ms: number) => {
      const end = now + ms
      for (let start = now, n = 1; now < end; n++) {
        now = Math.min(end, start + (n * 1000) / 120)
        vi.advanceTimersToNextFrame()
      }
    }
    advance(5500)
    actor.typed(false)
    advance(500)
    frames.length = 0
    actor.pressed()
    advance(gap)
    actor.pressed()
    advance(gap)
    actor.pressed()
    advance(2300)
    expectAfloat(frames)
    expect(frames.filter((f, i) => f.turn < 0 && frames[i - 1]?.turn >= 0)).toHaveLength(2)
    expect(last().turn).toBe(1)
  })

  it('keeps repeat taps gentle and turns twice after three clicks within 900 ms', () => {
    const { actor, frames, last } = launch()
    actor.pressed()
    tick(180)
    expect(last().roll).toBeGreaterThan(0.15)
    expect(last().ripples).toHaveLength(2)
    actor.pressed()
    tick(300)
    expect(Math.max(...frames.map((f) => Math.abs(f.roll)))).toBeLessThan(0.25)
    actor.pressed()
    tick(2400)
    expect(frames.filter((f, i) => f.turn < 0 && frames[i - 1]?.turn >= 0)).toHaveLength(2)
    expect(last().turn).toBe(1)
  })

  it.each([300, 1600])('undoes hiding after %i ms, even mid-departure', (delay) => {
    const { actor, last, gone } = launch()
    actor.leave()
    tick(delay)
    actor.comeBack()
    tick(200)
    expect(last()?.x).toBeGreaterThan(0)
    tick(6000)
    expect(gone).toHaveBeenCalledTimes(delay < 1000 ? 0 : 1)
    expect(last().opacity).toBe(1)
  })

  it('stops immediately when hidden and never repaints for reduced motion', () => {
    const { actor, frames } = launch('yu', true)
    actor.typed(false)
    actor.sent()
    actor.pressed()
    actor.notSent()
    tick(NAP_MS)
    expect(frames).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    actor.setStill(false)
    actor.pressed()
    tick(100)
    actor.setPaused(true)
    const count = frames.length
    expect(vi.getTimerCount()).toBe(0)
    tick(NAP_MS)
    expect(frames).toHaveLength(count)
    actor.setPaused(false)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('keeps filling the sail if typing resumes during a failed send return', () => {
    const { actor, last } = launch()
    actor.sent()
    tick(1400)
    actor.notSent()
    actor.typed(false)
    tick(1300)
    expect(last().opacity).toBe(1)
    expect(last().wind).toBeGreaterThan(0.5)
  })

  it.each([100, 1600])('remembers the choice while away with a letter for %i ms', (delay) => {
    const { actor, visits } = launch()
    actor.swap('seal')
    actor.dress('seal')
    tick(200)
    actor.leave()
    tick(delay)
    actor.comeBack()
    tick(2500)
    expect(visits).toEqual(['yu', 'seal'])
  })

  it('cancels the breeze alarm when reduced motion starts between acts', () => {
    const { actor, frames } = launch()
    tick(6200)
    expect(vi.getTimerCount()).toBe(1)
    actor.setStill(true)
    const count = frames.length
    expect(vi.getTimerCount()).toBe(0)
    tick(NAP_MS)
    expect(frames).toHaveLength(count)
    actor.setStill(false)
    tick(6300)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('remembers pause and motion changes while hidden, even without changing companions', () => {
    const { actor, advance, did, pass } = setup()
    actor.leave()
    advance(700)
    did()
    actor.sent()
    actor.notSent()
    actor.setPaused(true)
    actor.setStill(true)
    actor.setPaused(false)
    expect(did()).toEqual(['horse send'])
    actor.comeBack()
    expect(did()).toEqual(['horse send', 'horse sit'])
    pass(BLINK_AT)
    actor.leave()
    actor.setStill(false)
    actor.setPaused(true)
    actor.comeBack()
    pass(BLINK_AT)
    actor.setPaused(false)
    advance(BLINK_AT)
    expect(did()).toContain('horse blink')
  })

  it('waits for the display switch after a new choice arrives while hidden', () => {
    const { actor, visits, frames } = launch('pearl')
    actor.leave()
    tick(700)
    actor.setPaused(true)
    actor.dress('yu')
    actor.setPaused(false)
    expect(vi.getTimerCount()).toBe(0)
    actor.setStill(true)
    tick(BLINK_AT)
    expect(visits).toEqual(['pearl'])
    actor.comeBack()
    tick(BLINK_AT)
    expect(visits).toEqual(['pearl', 'yu'])
    expect(frames).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    actor.setStill(false)
    tick(200)
    expect(frames.length).toBeGreaterThan(1)
  })

  it('keeps a key from interrupting a crossing and finishes one on blur', () => {
    const { actor, visits, gone } = launch('pearl')
    actor.swap('yu')
    tick(250)
    actor.typed(false)
    actor.pressed()
    expect(visits).toEqual(['pearl'])
    actor.setPaused(true)
    expect(visits).toEqual(['pearl', 'yu'])
    expect(vi.getTimerCount()).toBe(0)
    actor.setPaused(false)
    actor.leave()
    tick(100)
    actor.setPaused(true)
    expect(gone).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('completes a departure before the last choice boards, from the menu or settings', () => {
    const { actor, visits } = launch()
    actor.swap('axo')
    actor.dress('axo')
    tick(200)
    actor.swap('bird')
    actor.dress('bird')
    tick(250)
    expect(visits).toEqual(['yu'])
    tick(1500)
    expect(visits).toEqual(['yu', 'bird'])
    actor.dress('yu')
    tick(300)
    expect(visits.at(-1)).toBe('bird')
    tick(600)
    expect(visits).toEqual(['yu', 'bird', 'yu'])
    actor.swap('seal')
    tick(200)
    actor.swap('yu')
    tick(2200)
    expect(visits.at(-1)).toBe('yu')
  })

  it('keeps a cross-type swap in the sending state until a failed send returns it', () => {
    const pixelDraws: { pet: Pet; act: PetAct; frame: number }[] = []
    const boatFrames: BoatFrame[] = []
    let isBoat = true
    const actor = createPet(
      {
        draw: (pet, act, frame) => pixelDraws.push({ pet, act, frame }),
        sail: (frame) => boatFrames.push({ ...frame }),
        changed: (boat) => (isBoat = boat),
        gone: vi.fn(),
      },
      'yu',
    )
    actor.setPaused(false)
    actor.swap('seal')
    actor.dress('seal')
    tick(100)
    actor.sent()
    tick(2500)
    expect(isBoat).toBe(false)
    expect(pixelDraws.at(-1)).toEqual({ pet: 'seal', act: 'send', frame: ACTS.send.frames - 1 })
    expect(vi.getTimerCount()).toBe(0)
    actor.setPaused(true)
    actor.setPaused(false)
    expect(pixelDraws.at(-1)).toEqual({ pet: 'seal', act: 'send', frame: ACTS.send.frames - 1 })
    expect(vi.getTimerCount()).toBe(0)
    pixelDraws.length = 0
    actor.notSent()
    tick(1500)
    const acts = pixelDraws
      .map(({ pet, act }) => `${pet} ${act}`)
      .filter((act, i, all) => i === 0 || act !== all[i - 1])
    expect(acts).toEqual(['seal back', 'seal sit'])

    // Reverse direction: pixel -> paper boat, send immediately, then fail.
    actor.swap('yu')
    actor.dress('yu')
    tick(100)
    actor.sent()
    tick(2500)
    expect(isBoat).toBe(true)
    expect(boatFrames.at(-1)?.opacity).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    actor.setPaused(true)
    actor.setPaused(false)
    expect(boatFrames.at(-1)?.opacity).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    actor.notSent()
    tick(300)
    expect(boatFrames.at(-1)!.x).toBeGreaterThan(20)
    tick(2200)
    expect(boatFrames.at(-1)!.opacity).toBe(1)
    expect(Math.abs(boatFrames.at(-1)!.x)).toBeLessThan(4)
  })

  it('uses the failed-send return when notSent arrives before the swap finishes leaving', () => {
    const pixelDraws: { pet: Pet; act: PetAct; frame: number }[] = []
    const actor = createPet(
      {
        draw: (pet, act, frame) => pixelDraws.push({ pet, act, frame }),
        sail: () => {},
        gone: vi.fn(),
      },
      'yu',
    )
    actor.setPaused(false)
    actor.swap('seal')
    actor.dress('seal')
    tick(100)
    actor.sent()
    tick(200)
    actor.notSent()
    tick(2500)
    const acts = pixelDraws
      .map(({ pet, act }) => `${pet} ${act}`)
      .filter((act, i, all) => i === 0 || act !== all[i - 1])
    expect(acts).toEqual(['seal send', 'seal back', 'seal sit'])
  })

  it('holds a pixel-to-pixel swap in the sending state and returns without hopping on failure', () => {
    const { actor, advance, did, now } = setup()
    actor.swap('axo')
    actor.dress('axo')
    advance(150)
    actor.sent()
    advance(1000)
    expect(now()).toEqual({ pet: 'axo', act: 'send', frame: ACTS.send.frames - 1 })
    expect(vi.getTimerCount()).toBe(0)
    did()
    actor.notSent()
    advance(lasts('back') + 200)
    expect(did()).toEqual(['axo send', 'axo back', 'axo sit'])
  })

  it('ends on the saved companion with no leaked clocks across 200 random sequences', () => {
    const pets: readonly Pet[] = ['yu', 'axo', 'seal', 'bird', 'duck', 'jelly', 'horse', 'pearl']
    const activeRafs = new Set<number>()
    const realRaf = globalThis.requestAnimationFrame.bind(globalThis)
    const realCancel = globalThis.cancelAnimationFrame.bind(globalThis)
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = realRaf((t) => {
        activeRafs.delete(id)
        cb(t)
      })
      activeRafs.add(id)
      return id
    })
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      activeRafs.delete(id)
      realCancel(id)
    })

    let seed = 0x20270102
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!

    for (let run = 0; run < 200; run += 1) {
      activeRafs.clear()
      let savedPet: Pet = pick(pets)
      let shown = true
      let sending = false
      let letterOpen = false
      let letterTimer: ReturnType<typeof setTimeout> | undefined
      let letterGone = false
      let hiddenHere = false
      let leaving = false
      let shownPet: Pet = savedPet
      const drawn: {
        boat: BoatFrame | null
        pixel: { pet: Pet; act: PetAct; frame: number } | null
      } = { boat: null, pixel: null }
      const actor = createPet(
        {
          draw: (pet, act, frame) => {
            shownPet = pet
            drawn.boat = null
            drawn.pixel = { pet, act, frame }
          },
          sail: (frame) => {
            shownPet = 'yu'
            drawn.pixel = null
            drawn.boat = { ...frame }
          },
          gone: () => {
            leaving = false
          },
        },
        savedPet,
      )
      actor.setPaused(false)

      const ops = ['swap', 'hide', 'undo', 'send', 'sendFail', 'openLetter', 'closeLetter'] as const
      for (let step = 0; step < 16; step += 1) {
        const op = pick(ops)
        if (op === 'swap') {
          savedPet = pick(pets)
          actor.swap(savedPet)
          actor.dress(savedPet)
        } else if (op === 'hide') {
          if (shown) {
            shown = false
            hiddenHere = true
            leaving = true
            clearTimeout(letterTimer)
            letterTimer = undefined
            actor.leave()
          }
        } else if (op === 'undo') {
          if (!shown) {
            shown = true
            if (letterOpen) {
              hiddenHere = false
              leaving = false
              letterGone = true
              clearTimeout(letterTimer)
              letterTimer = setTimeout(() => actor.leave(), 400)
            } else if (hiddenHere) {
              hiddenHere = false
              leaving = false
              actor.comeBack()
            }
          }
        } else if (op === 'send') {
          if (!sending) {
            sending = true
            actor.sent()
          }
        } else if (op === 'sendFail') {
          if (sending) {
            sending = false
            actor.notSent()
          }
        } else if (op === 'openLetter') {
          if (!letterOpen) {
            letterOpen = true
            if (shown) {
              letterGone = true
              actor.pressed()
              clearTimeout(letterTimer)
              letterTimer = setTimeout(() => actor.leave(), 400)
            }
          }
        } else if (op === 'closeLetter') {
          if (letterOpen) {
            letterOpen = false
            clearTimeout(letterTimer)
            letterTimer = undefined
            if (letterGone) {
              letterGone = false
              if (shown) actor.comeBack()
            }
          }
        }
        tick(Math.floor(rand() * 1500))
      }

      // Close letter if open, finish pending send with failure so we can verify steady end state.
      if (letterOpen) {
        clearTimeout(letterTimer)
        letterTimer = undefined
        if (letterGone && shown) actor.comeBack()
      }
      if (sending) actor.notSent()

      tick(3500)

      if (shown) {
        expect(shownPet, `run ${run} visible pet`).toBe(savedPet)
        if (savedPet === 'yu') {
          expect(drawn.boat?.opacity, `run ${run} boat opacity`).toBe(1)
        } else {
          expect(drawn.pixel?.pet, `run ${run} pixel pet`).toBe(savedPet)
          expect(drawn.pixel?.act, `run ${run} pixel active`).not.toBe('send')
        }
        // After going idle, it sleeps with no timers or animation frames left.
        tick(NAP_MS + 10_000)
        expect(shownPet, `run ${run} sleeping pet`).toBe(savedPet)
        expect(vi.getTimerCount(), `run ${run} sleeping timers`).toBe(0)
        expect(activeRafs.size, `run ${run} sleeping rafs`).toBe(0)
      } else {
        expect(leaving, `run ${run} finished leaving`).toBe(false)
        expect(vi.getTimerCount(), `run ${run} hidden timers`).toBe(0)
        expect(activeRafs.size, `run ${run} hidden rafs`).toBe(0)
        // Restoring shows the saved companion too.
        actor.comeBack()
        tick(3500)
        expect(shownPet, `run ${run} restored pet`).toBe(savedPet)
        if (savedPet === 'yu') {
          expect(drawn.boat?.opacity, `run ${run} restored boat opacity`).toBe(1)
        } else {
          expect(drawn.pixel?.pet, `run ${run} restored pixel pet`).toBe(savedPet)
          expect(drawn.pixel?.act, `run ${run} restored pixel active`).not.toBe('send')
        }
      }

      actor.setPaused(true)
      expect(vi.getTimerCount(), `run ${run} paused timers`).toBe(0)
      expect(activeRafs.size, `run ${run} paused rafs`).toBe(0)
    }
  })
})
