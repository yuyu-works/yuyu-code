import { describe, expect, it } from 'vitest'
import { BEAT_MS, createPress, HOLD_MS, type PressTimers } from './press'

/** Timers that run only when the test moves the clock on. */
function clock() {
  let now = 0
  let nextId = 1
  const tasks = new Map<number, { at: number; every: number; run: () => void }>()
  const timers: PressTimers = {
    setTimeout: (run, ms) => {
      tasks.set(nextId, { at: now + ms, every: 0, run })
      return nextId++
    },
    clearTimeout: (id) => void tasks.delete(id),
    setInterval: (run, ms) => {
      tasks.set(nextId, { at: now + ms, every: ms, run })
      return nextId++
    },
    clearInterval: (id) => void tasks.delete(id),
  }
  const advance = (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = [...tasks.entries()]
        .filter(([, task]) => task.at <= until)
        .sort(([, a], [, b]) => a.at - b.at)[0]
      if (!due) break
      const [id, task] = due
      now = task.at
      if (task.every) task.at += task.every
      else tasks.delete(id)
      task.run()
    }
    now = until
  }
  return { timers, advance, pending: () => tasks.size }
}

function setup(quiet = () => false) {
  const time = clock()
  const seen = { pets: 0, beats: 0, ends: 0 }
  const press = createPress(
    {
      pet: () => seen.pets++,
      beat: () => seen.beats++,
      end: () => seen.ends++,
    },
    { timers: time.timers, quiet },
  )
  return { ...time, seen, press }
}

describe('A long press on a Bot avatar', () => {
  it('leaves no beat running after two fingers press one after the other', () => {
    const { press, advance, pending, seen } = setup()
    press.down(true)
    advance(HOLD_MS + 20)
    expect(seen).toEqual({ pets: 1, beats: 1, ends: 0 })
    // A second finger goes down while the first still pets.
    press.down(true)
    advance(HOLD_MS + 20)
    expect(press.up()).toBe(true)
    expect(press.up()).toBe(false)
    const beats = seen.beats
    advance(BEAT_MS * 5)
    expect(seen.beats).toBe(beats)
    expect(seen.pets).toBe(1)
    expect(pending()).toBe(0)
  })

  it('stops throwing hearts once the page goes quiet', () => {
    let quiet = false
    const { press, advance, pending, seen } = setup(() => quiet)
    press.down(true)
    advance(HOLD_MS + BEAT_MS + 20)
    expect(seen.beats).toBe(2)
    // The window loses focus mid-press, so no pointerup may ever come.
    quiet = true
    advance(BEAT_MS * 5)
    expect(seen).toEqual({ pets: 1, beats: 2, ends: 1 })
    expect(press.petting).toBe(false)
    expect(pending()).toBe(0)
    // Let go after all, it was still a long press and no click.
    expect(press.up()).toBe(true)
  })

  it('is no pet when let go early, and none starts while the page is quiet', () => {
    let quiet = false
    const { press, advance, seen } = setup(() => quiet)
    press.down(true)
    advance(HOLD_MS - 100)
    expect(press.up()).toBe(false)
    quiet = true
    press.down(true)
    advance(HOLD_MS * 2)
    expect(seen).toEqual({ pets: 0, beats: 0, ends: 0 })
    // The quiet hold still ended the press, so a later one counts.
    quiet = false
    press.down(false)
    advance(HOLD_MS + 20)
    expect(seen.pets).toBe(1)
    expect(seen.beats).toBe(0)
  })
})
