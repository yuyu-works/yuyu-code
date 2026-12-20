import { describe, expect, it } from 'vitest'
import { createFeltQueue, type Steps } from './felt-queue'

/** Felts that take three idle periods each, drawn only when the test runs an idle period. */
function setup() {
  const idle: ((deadline?: IdleDeadline) => void)[] = []
  const page = { quiet: false }
  let wake: (() => void) | null = null
  const slices = new Map<string, number>()
  const letGo: string[] = []
  const drawn: string[] = []
  const queue = createFeltQueue<string, string>({
    *draw(key): Steps<string> {
      try {
        for (let i = 0; i < 3; i++) {
          slices.set(key, (slices.get(key) ?? 0) + 1)
          yield
        }
      } finally {
        letGo.push(key)
      }
      return Promise.resolve(`felt of ${key}`)
    },
    idle: (run) => void idle.push(run),
    quiet: () => page.quiet,
    onWake: (run) => {
      wake = run
      return () => {
        wake = null
      }
    },
    done: (key) => void drawn.push(key),
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  /** Runs one idle period with no time to spare, so it takes one step. */
  const step = async () => {
    await settle()
    idle.shift()?.({ didTimeout: false, timeRemaining: () => 0 })
    await settle()
  }
  /** Runs idle periods until none is asked for. */
  const flush = async () => {
    for (let i = 0; i < 100; i++) {
      await settle()
      if (!idle.length) return
      await step()
    }
  }
  return { queue, page, idle, slices, letGo, drawn, step, flush, wake: () => wake?.() }
}

describe('Drawing plush felts', () => {
  it('stops drawing the shapes no figure shows any more', async () => {
    const t = setup()
    // A picker opens on three shapes and closes right away.
    const close = ['owl', 'fox', 'cat'].map((key) => t.queue.want(key))
    await t.step()
    for (const release of close) release()
    await t.flush()
    expect(Object.fromEntries(t.slices)).toEqual({ owl: 1 })
    expect(t.letGo).toEqual(['owl'])
    expect(t.drawn).toEqual([])
    expect(t.idle).toHaveLength(0)
    // A shape still shown elsewhere is drawn all the same.
    const stays = t.queue.want('owl')
    const picker = t.queue.want('owl')
    picker()
    await t.flush()
    expect(t.drawn).toEqual(['owl'])
    stays()
  })

  it('waits while the window is in the background and carries on where it stopped', async () => {
    const t = setup()
    t.page.quiet = true
    t.queue.want('owl')
    await t.flush()
    expect(t.slices.size).toBe(0)
    t.page.quiet = false
    t.wake()
    await t.step()
    t.page.quiet = true
    t.queue.want('fox')
    await t.flush()
    expect(Object.fromEntries(t.slices)).toEqual({ owl: 1 })
    expect(t.idle).toHaveLength(0)
    t.page.quiet = false
    t.wake()
    await t.flush()
    expect(Object.fromEntries(t.slices)).toEqual({ owl: 3, fox: 3 })
    expect(t.drawn).toEqual(['owl', 'fox'])
  })
})
