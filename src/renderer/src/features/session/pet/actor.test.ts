import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pet } from '@shared/settings'
import { ACTS, type PetAct } from './acts'
import { createPet, LOOK_MS, NAP_MS } from './actor'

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
    { draw: (pet, act, frame) => drawn.push({ pet, act, frame }), gone: () => (gone += 1) },
    'yu',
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
    /** What it did since the last time this was asked, such as `yu send`. */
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
    expect(did()).toEqual(['yu sit'])
    advance(10 + lasts('blink'))
    expect(did()).toEqual(['yu sit', 'yu blink', 'yu sit'])
    advance(PLAY_AT - BLINK_AT)
    expect(did()).toContain('yu play')
    advance(NAP_MS - PLAY_AT + lasts('play', 'nap', 'sleep'))
    expect(did().slice(-2)).toEqual(['yu nap', 'yu sleep'])
    pass(10 * NAP_MS)
    expect(now()).toEqual({ pet: 'yu', act: 'sleep', frame: 1 })
    actor.pressed()
    expect(did()).toEqual(['yu sleep', 'yu wake'])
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
      expect(now()).toEqual({ pet: 'yu', act: 'sit', frame: 0 })
      did()
      pass(10 * NAP_MS)
      expect(did()).toEqual(['yu sit'])
      actor.setPaused(false)
      advance(BLINK_AT - 10)
      expect(did()).toEqual(['yu sit'])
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
      expect(now()).toEqual({ pet: 'yu', act: 'look', frame: 1 })
      actor.typed(false)
    }
    // Neither a blink nor its little act cut in.
    expect(did()).toEqual(['yu sit', 'yu look'])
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
    expect(did()).toEqual(['yu sleep', 'yu wake', 'yu look'])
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
    expect(did()).toEqual(['yu sit', 'yu look', 'yu send'])
    expect(now().frame).toBe(ACTS.send.frames - 1)
    expect(vi.getTimerCount()).toBe(0)
    // Nor does it come out because the window was in the background.
    actor.setPaused(true)
    actor.setPaused(false)
    expect(now()).toEqual({ pet: 'yu', act: 'send', frame: ACTS.send.frames - 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('climbs out again when the message did not go', () => {
    const { actor, advance, did } = setup()
    actor.notSent()
    expect(did()).toEqual(['yu sit'])
    actor.sent()
    advance(200)
    actor.notSent()
    advance(lasts('back'))
    expect(did()).toEqual(['yu sit', 'yu send', 'yu back', 'yu sit'])
  })
})

describe('Clicking the pet', () => {
  it('makes it hop and be happy', () => {
    const { actor, advance, did } = setup()
    actor.pressed()
    advance(lasts('hop', 'happy'))
    expect(did()).toEqual(['yu sit', 'yu hop', 'yu happy', 'yu sit'])
  })

  it('makes it roll over once for three clicks in a row', () => {
    const { actor, advance, did } = setup()
    for (let n = 0; n < 12; n += 1) {
      actor.pressed()
      advance(100)
    }
    advance(lasts('roll', 'dizzy') - 1000)
    expect(did()).toEqual(['yu sit', 'yu hop', 'yu roll', 'yu dizzy', 'yu sit'])
    for (let n = 0; n < 4; n += 1) {
      actor.pressed()
      advance(460)
    }
    expect(did()).not.toContain('yu roll')
  })
})

describe('Changing the pet', () => {
  it('sees one off and the next one in, two seconds in all', () => {
    const { actor, advance, did } = setup()
    actor.swap('axo')
    advance(lasts('send') - 10)
    expect(did()).toEqual(['yu sit', 'yu send'])
    advance(10 + lasts('back', 'hop', 'happy'))
    expect(did()).toEqual(['yu send', 'axo back', 'axo hop', 'axo happy', 'axo sit'])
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
    expect(did()).toEqual(['yu sit', 'seal sit'])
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
    expect(did()).toEqual(['yu sit', 'yu send'])
    expect(vi.getTimerCount()).toBe(0)
    actor.comeBack()
    advance(lasts('back', 'hop', 'happy'))
    expect(did()).toEqual(['yu send', 'yu back', 'yu hop', 'yu happy', 'yu sit'])
    expect(gone()).toBe(1)
  })

  it('never goes when it is undone on the way', () => {
    const { actor, advance, gone, now } = setup()
    actor.leave()
    advance(300)
    actor.comeBack()
    expect(now()).toEqual({ pet: 'yu', act: 'back', frame: 0 })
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
    expect(did()).toEqual(['yu sit'])
    actor.swap('axo')
    expect(now()).toEqual({ pet: 'axo', act: 'sit', frame: 0 })
    actor.leave()
    expect(gone()).toBe(1)
    actor.comeBack()
    expect(did()).toEqual(['yu sit', 'axo sit'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops what is under way when it is turned on', () => {
    const { actor, advance, now } = setup()
    actor.pressed()
    advance(100)
    actor.setStill(true)
    expect(now()).toEqual({ pet: 'yu', act: 'sit', frame: 0 })
    expect(vi.getTimerCount()).toBe(0)
    actor.setStill(false)
    expect(vi.getTimerCount()).toBe(1)
  })
})
