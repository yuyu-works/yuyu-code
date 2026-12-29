import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginBackgroundDecl } from '@shared/plugin-background'
import { PluginRequestError } from '@shared/plugin-host'
import { tempFolder } from '../testing/temp'
import { BackgroundPlugins, type BackgroundDeps, type BackgroundPlugin } from './background-plugins'
import { PluginStorage } from './storage'

const MINUTE = 60_000
const ID = 'p00000000000a'

beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 9) }))
afterEach(() => void vi.useRealTimers())

const every15: PluginBackgroundDecl = {
  start: false,
  schedules: [{ name: 'default', every: 15 * MINUTE }],
}

/** A computer with one plugin; `restart` is Kettu started again with what was kept. */
function computer(declared: PluginBackgroundDecl | null, read?: () => void) {
  const plugin = { id: ID, on: true, declared }
  const disk = new Map<string, unknown>()
  // yuyu: let a test pause or fail the write before it reaches the disk.
  const beforeWrite = vi.fn(async () => {})
  const wakes: { name: string; due: number; missed: number }[] = []
  let state: 'active' | 'disabled' | 'idle' = 'idle'
  let loads = 0
  let broken = false
  let slow: Promise<void> | null = null
  const start = (): BackgroundPlugins =>
    new BackgroundPlugins({
      plugins: () => [plugin as BackgroundPlugin],
      read: (id) => Promise.resolve(disk.get(id) ?? null),
      write: async (id, kept) => {
        await beforeWrite()
        disk.set(id, JSON.parse(JSON.stringify(kept)))
      },
      moveAside: async (id) => void disk.delete(id),
      forget: () => {},
      state: () => state,
      // yuyu: model loading separately so a failed delivery cannot be mistaken for a failed read.
      activate: async () => {
        if (broken) return Promise.reject(new Error('It throws'))
        if (slow) return slow
        if (state === 'idle') read?.()
        if (state === 'idle') loads++
        state = 'active'
      },
      deliver: async (_id, wake) => {
        wakes.push(wake)
        if (wake.name === 'throws') throw new Error('Handler failed')
      },
      changed: () => {},
      log: () => {},
    })
  return {
    plugin,
    disk,
    beforeWrite,
    wakes,
    start,
    /** Loading takes until the promise settles. */
    waits: (until: Promise<void> | null) => void (slow = until),
    loads: () => loads,
    breaks: (now: boolean) => void (broken = now),
    stop: (next: 'idle' | 'disabled') => void (state = next),
  }
}

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

describe('waking a plugin on its schedules', () => {
  it('keeps other plugins on time when one schedule file cannot be read', async () => {
    const other = 'p00000000000b'
    const at = Date.now() + MINUTE
    const wake = { name: 'once', due: at, missed: 0 }
    let broken = true
    const deliver = vi.fn<BackgroundDeps['deliver']>(async () => {})
    const plugins = new BackgroundPlugins({
      plugins: () => [ID, other].map((id) => ({ id, on: true, declared: null })),
      read: async (id) => {
        if (id === ID && broken) throw new Error('Cannot read schedules')
        return { schedules: { once: { every: null, nextAt: at, own: true } } }
      },
      write: async () => {},
      moveAside: async () => {},
      forget: () => {},
      state: () => 'idle',
      activate: async () => {},
      deliver,
      changed: () => {},
      log: () => {},
    })
    await plugins.begin()
    await pass(MINUTE)
    expect(deliver).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenCalledWith(other, wake)
    broken = false
    await plugins.settle()
    await pass(1)
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(deliver).toHaveBeenLastCalledWith(ID, wake)
    plugins.dispose()
  })

  it('retries a failed write before a one-time wake without repeating it on restart', async () => {
    const { start, beforeWrite, disk, wakes } = computer(null)
    const plugins = start()
    await plugins.begin()
    const at = Date.now() + MINUTE
    await plugins.schedule(ID, 'once', { at })
    beforeWrite.mockRejectedValueOnce(new Error('File busy'))
    await pass(MINUTE)
    expect(wakes).toEqual([])
    expect(plugins.info(ID)).toMatchObject({
      lastWokeAt: null,
      schedules: [{ name: 'once', nextAt: at }],
    })
    expect(disk.get(ID)).toMatchObject({ schedules: { once: { nextAt: at } } })
    await pass(30_000)
    const delivered = [{ name: 'once', due: at, missed: 0 }]
    expect(wakes).toEqual(delivered)
    plugins.dispose()
    const after = start()
    await after.begin()
    await pass(MINUTE)
    expect(wakes).toEqual(delivered)
    after.dispose()
  })

  it('keeps a one-time wake when the plugin is turned off during its write', async () => {
    const { start, plugin, beforeWrite, wakes } = computer(null)
    const plugins = start()
    await plugins.begin()
    const at = Date.now() + MINUTE
    await plugins.schedule(ID, 'once', { at })
    const writing = Promise.withResolvers<void>()
    beforeWrite.mockReturnValueOnce(writing.promise)
    await pass(MINUTE)
    expect(beforeWrite).toHaveBeenCalledTimes(2)
    plugin.on = false
    const stopped = plugins.settle()
    writing.resolve()
    await stopped
    await pass(1)
    expect(wakes).toEqual([])
    plugin.on = true
    await plugins.settle()
    await pass(MINUTE)
    expect(wakes).toEqual([{ name: 'once', due: at, missed: 0 }])
    plugins.dispose()
  })

  it.each(['keep', 'cancel', 'replace', 'turn off'] as const)(
    'rechecks a one-time wake after script read backoff (%s)',
    async (action) => {
      const at = Date.now() + MINUTE
      const retryAt = at + 4_000
      const { plugin, start, wakes, disk } = computer({ start: true, schedules: [] }, () => {
        if (Date.now() < retryAt) {
          throw new PluginRequestError({
            code: 'failed',
            message: 'file busy',
            scriptReadRetryAt: retryAt,
          })
        }
      })
      const before = start()
      await before.schedule(ID, 'once', { at })
      before.dispose()
      vi.setSystemTime(at - 1_000)
      const after = start()
      await after.begin()
      await pass(1_000)
      expect(after.info(ID)).toMatchObject({
        lastWokeAt: null,
        schedules: [{ name: 'once', nextAt: at }],
      })
      expect(disk.get(ID)).toMatchObject({ schedules: { once: { nextAt: at } } })
      if (action === 'cancel') expect(await after.cancel(ID, 'once')).toBe(true)
      if (action === 'replace') await after.schedule(ID, 'once', { at: at + MINUTE })
      if (action === 'turn off') {
        plugin.on = false
        await after.settle()
      }
      await pass(3_999)
      expect(wakes).toEqual([])
      await pass(1)
      const delivered = [{ name: 'once', due: at, missed: 0 }]
      expect(wakes).toEqual(action === 'keep' ? delivered : [])
      await pass(2 * MINUTE)
      if (action === 'replace') {
        expect(wakes).toEqual([{ name: 'once', due: at + MINUTE, missed: 0 }])
      } else {
        expect(wakes).toEqual(action === 'keep' ? delivered : [])
      }
      after.dispose()
    },
  )

  it('keeps a replacement made while the previous one-time wake is loading', async () => {
    const { start, waits, wakes } = computer(null)
    const plugins = start()
    const load = Promise.withResolvers<void>()
    waits(load.promise)
    await plugins.begin()
    const at = Date.now() + MINUTE
    await plugins.schedule(ID, 'once', { at })
    await pass(MINUTE)
    await plugins.schedule(ID, 'once', { at: at + MINUTE })
    waits(null)
    load.resolve()
    await pass(MINUTE)
    expect(wakes).toEqual([{ name: 'once', due: at + MINUTE, missed: 0 }])
    plugins.dispose()
  })

  it('does not redeliver a wake when its handler fails', async () => {
    const { start, wakes } = computer(null)
    const plugins = start()
    await plugins.begin()
    const at = Date.now() + MINUTE
    await plugins.schedule(ID, 'throws', { at })
    await pass(2 * MINUTE)
    expect(wakes).toEqual([{ name: 'throws', due: at, missed: 0 }])
    expect((await plugins.list(ID)).schedules).toEqual([])
    plugins.dispose()
  })

  it('wakes it at the interval of the manifest, never before the host is up', async () => {
    const { start, wakes } = computer(every15)
    const plugins = start()
    await pass(60 * MINUTE)
    expect(wakes).toEqual([])
    const begun = Date.now()
    await plugins.begin()
    await pass(14 * MINUTE)
    expect(wakes).toEqual([])
    await pass(17 * MINUTE)
    expect(wakes).toEqual([
      { name: 'default', due: begun + 15 * MINUTE, missed: 0 },
      { name: 'default', due: begun + 30 * MINUTE, missed: 0 },
    ])
    expect(plugins.info(ID)?.lastWokeAt).toBe(begun + 30 * MINUTE)
    plugins.dispose()
  })

  it('makes one wake of those that a sleep missed, and goes on from there', async () => {
    const { start, wakes } = computer(every15)
    const plugins = start()
    await plugins.begin()
    const begun = Date.now()
    await pass(MINUTE)
    vi.setSystemTime(begun + 100 * MINUTE)
    await pass(31_000)
    expect(wakes).toEqual([{ name: 'default', due: begun + 15 * MINUTE, missed: 5 }])
    await pass(14 * MINUTE)
    expect(wakes).toHaveLength(1)
    await pass(2 * MINUTE)
    expect(wakes).toHaveLength(2)
    expect(wakes[1]!.missed).toBe(0)
    plugins.dispose()
  })

  it('keeps what the script scheduled and cancelled across a restart', async () => {
    const { start, wakes } = computer(every15)
    const before = start()
    await before.begin()
    const at = Date.now() + 90 * MINUTE
    await before.schedule(ID, 'once', { at })
    await before.schedule(ID, 'hourly', { every: 60 * MINUTE })
    expect(await before.cancel(ID, 'default')).toBe(true)
    expect(await before.cancel(ID, 'default')).toBe(false)
    before.dispose()

    vi.setSystemTime(Date.now() + 30 * MINUTE)
    const after = start()
    await after.begin()
    expect((await after.list(ID)).schedules.map(({ name }) => name)).toEqual(['hourly', 'once'])
    await pass(70 * MINUTE)
    expect(wakes.map(({ name, due }) => [name, due])).toEqual([
      ['hourly', at - 30 * MINUTE],
      ['once', at],
    ])
    await pass(24 * 60 * MINUTE)
    expect(wakes.filter(({ name }) => name === 'once')).toHaveLength(1)
    after.dispose()
  })

  it('leaves a plugin that is off alone, and follows a manifest that changed', async () => {
    const { plugin, start, wakes } = computer(every15)
    const plugins = start()
    await plugins.begin()
    plugin.on = false
    await plugins.settle()
    await pass(60 * MINUTE)
    expect(wakes).toEqual([])
    plugin.on = true
    plugin.declared = { start: false, schedules: [{ name: 'daily', every: 1440 * MINUTE }] }
    await plugins.settle()
    expect((await plugins.list(ID)).schedules.map(({ name }) => name)).toEqual(['daily'])
    plugins.dispose()
  })

  it.each(['before it was let go of', 'after it was looked at'])(
    'does not wake one turned off, %s, and goes on once it is on again',
    async (when) => {
      const { plugin, disk, start, wakes } = computer(every15)
      const plugins = start()
      await plugins.begin()
      const begun = Date.now()
      const kept = disk.get(ID)
      plugin.on = false
      if (when === 'after it was looked at') {
        await plugins.settle()
        expect((await plugins.list(ID)).schedules).toEqual([
          { name: 'default', every: 15 * MINUTE, nextAt: begun + 15 * MINUTE },
        ])
        // Looking at it does not take it in.
        expect(plugins.info(ID)?.schedules).toEqual([])
      }
      await pass(50 * MINUTE)
      await expect(plugins.schedule(ID, 'late', { every: MINUTE })).rejects.toThrow(/stopped/)
      await expect(plugins.cancel(ID, 'default')).rejects.toThrow(/stopped/)
      expect(wakes).toEqual([])
      expect(disk.get(ID)).toBe(kept)
      plugin.on = true
      await plugins.settle()
      await pass(0)
      expect(wakes).toEqual([{ name: 'default', due: begun + 15 * MINUTE, missed: 2 }])
      await pass(15 * MINUTE)
      expect(wakes).toHaveLength(2)
      // Advance into the final look window right before the next due wake, then dispose:
      // disposing must cancel the pending wake timer so nothing wakes at the due time.
      await pass(15 * MINUTE - 1_000)
      plugins.dispose()
      await pass(60 * MINUTE)
      expect(wakes).toHaveLength(2)
    },
  )
})

describe('a plugin that runs with Kettu', () => {
  it('is loaded once the host is up and again after its process went', async () => {
    const { start, stop, loads } = computer({ start: true, schedules: [] })
    const plugins = start()
    await pass(MINUTE)
    expect(loads()).toBe(0)
    await plugins.begin()
    await pass(0)
    expect(loads()).toBe(1)
    stop('idle')
    plugins.stopped(ID)
    plugins.stopped(ID)
    await pass(5_000)
    expect(loads()).toBe(2)
    // One stopped for crashing too often stays down until the user turns it on again.
    stop('disabled')
    plugins.stopped(ID)
    await pass(60 * MINUTE)
    expect(loads()).toBe(2)
    plugins.dispose()
  })

  it('writes nothing for one turned off while it was being loaded', async () => {
    const { plugin, disk, start, waits } = computer({ ...every15, start: true })
    const plugins = start()
    let loaded = (): void => {}
    waits(new Promise((resolve) => (loaded = resolve)))
    await plugins.begin()
    await pass(0)
    const kept = disk.get(ID)
    plugin.on = false
    await plugins.settle()
    loaded()
    await pass(MINUTE)
    expect(disk.get(ID)).toBe(kept)
    expect(plugins.info(ID)?.schedules).toEqual([])
    plugins.dispose()
  })

  it('waits longer each time it does not load', async () => {
    const { start, breaks, loads } = computer({ start: true, schedules: [] })
    const plugins = start()
    breaks(true)
    await plugins.begin()
    await pass(30_000)
    breaks(false)
    await pass(5 * MINUTE)
    expect(loads()).toBe(1)
    plugins.dispose()
  })
})

describe('recovering background schedules', () => {
  function start(order: string[], read: (id: string) => Promise<unknown>, store?: PluginStorage) {
    const writes: string[] = []
    const wakes: string[] = []
    const moveAside = vi.fn(async (id: string) => store?.moveAside(id))
    const plugins = new BackgroundPlugins({
      plugins: () => order.map((id) => ({ id, on: true, declared: every15 })),
      read,
      write: async (id, value) => {
        writes.push(id)
        await store?.set(id, 'background', value)
      },
      moveAside,
      forget: (id) => store?.forget(id),
      state: () => 'idle',
      activate: async () => {},
      deliver: async (id) => void wakes.push(id),
      changed: () => {},
      log: () => {},
    })
    return { plugins, writes, wakes, moveAside }
  }

  it.each([
    ['{broken', ['bad', 'good']],
    ['[]', ['good', 'bad']],
    ['{"background":{"schedules":"damaged"}}', ['bad', 'good']],
    ['{"background":{"cancelled":{}}}', ['good', 'bad']],
  ] as const)('keeps the damaged file and resumes both schedules for %s', async (text, order) => {
    const root = await tempFolder('yuyu-background-')
    const folder = (id: string) => path.join(root, id)
    for (const id of order) await mkdir(folder(id))
    const file = path.join(folder('bad'), 'background.json')
    await writeFile(file, text)
    const reboot = () => {
      const store = new PluginStorage(folder, () => {}, 'background.json')
      return start([...order], (id) => store.get(id, 'background'), store)
    }
    const { plugins, wakes } = reboot()
    await plugins.begin()
    const backups = async () =>
      (await readdir(folder('bad'))).filter((name) => name.startsWith('background.json.corrupt-'))
    const saved = await backups()
    expect(saved).toHaveLength(1)
    expect(await readFile(path.join(folder('bad'), saved[0]!), 'utf8')).toBe(text)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      background: { schedules: { default: { every: 15 * MINUTE, own: false } } },
    })
    await pass(15 * MINUTE)
    await plugins.list('good')
    expect(wakes).toEqual(order)
    plugins.dispose()
    const next = reboot()
    await next.plugins.begin()
    expect(next.writes).toEqual([])
    expect(await backups()).toEqual(saved)
    next.plugins.dispose()
  })

  it.each(['EBUSY', 'EACCES'])('retries only the unreadable plugin after %s', async (code) => {
    const original = '{"background":{"cancelled":["default"]}}'
    const readText = vi.fn<(file: string) => Promise<string>>().mockResolvedValue('{}')
    readText.mockRejectedValueOnce(Object.assign(new Error('busy'), { code }))
    const store = new PluginStorage(
      (id) => id,
      () => {},
      'background.json',
      readText,
    )
    const read = vi.fn((id: string) => store.get(id, 'background'))
    const { plugins, wakes, writes, moveAside } = start(['busy', 'good'], read)
    await plugins.begin()
    expect(writes).toEqual(['good'])
    readText.mockResolvedValue(original)
    await pass(16 * MINUTE)
    expect(read.mock.calls.flat()).toEqual(['busy', 'good', 'busy'])
    expect(moveAside).not.toHaveBeenCalled()
    expect(writes).not.toContain('busy')
    expect(wakes).toEqual(['good'])
    plugins.dispose()
  })

  it('retries a busy file without reloading the other plugin or missing its first wake', async () => {
    const read = vi.fn<(id: string) => Promise<unknown>>().mockResolvedValue(null)
    read.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const { plugins, wakes } = start(['busy', 'good'], read)
    await plugins.begin()
    await pass(16 * MINUTE)
    expect(read.mock.calls.flat()).toEqual(['busy', 'good', 'busy'])
    expect(wakes).toEqual(['good', 'busy'])
    plugins.dispose()
  })

  it('delivers an existing wake on time when a busy file recovers at its deadline', async () => {
    const due = Date.now() + 2_000
    const read = vi.fn(async (id: string) =>
      id === 'good' ? { schedules: { once: { every: null, nextAt: due, own: true } } } : null,
    )
    read.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const { plugins, wakes } = start(['busy', 'good'], read)
    await plugins.begin()
    await pass(2_000)
    expect(read.mock.calls.flat()).toEqual(['busy', 'good', 'busy'])
    expect(wakes).toEqual(['good'])
    await pass(1)
    expect(wakes).toEqual(['good'])
    plugins.dispose()
  })

  it('leaves the plugin alone if it was removed while its file was busy', async () => {
    const read = vi.fn().mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const order = ['busy']
    const { plugins, writes, wakes } = start(order, read)
    await plugins.begin()
    order.pop()
    await pass(30 * MINUTE)
    expect(read).toHaveBeenCalledTimes(1)
    expect(writes).toEqual([])
    expect(wakes).toEqual([])
    plugins.dispose()
  })
})
