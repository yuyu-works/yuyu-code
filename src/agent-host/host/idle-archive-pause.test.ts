import type { FSWatcher } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { IdleArchivePause, type UnreadSource } from './idle-archive-pause'

function makeWatcher() {
  let closed = false
  const watcher: Pick<FSWatcher, 'close' | 'on'> = {
    on: () => watcher as FSWatcher,
    close: () => {
      closed = true
    },
  }
  return {
    get closed() {
      return closed
    },
    watcher,
  }
}

describe('IdleArchivePause', () => {
  it('ignores refresh before start and catches up once started', async () => {
    let files = ['/state/threads.db.corrupt-1']
    let refreshes = 0
    const source: UnreadSource = {
      holdFiles: () => files,
      refresh: async () => {
        refreshes++
      },
    }
    const changed: string[][] = []
    let resumed = 0
    const pause = new IdleArchivePause({
      stateDir: '/state',
      active: () => false,
      onChanged: (next) => changed.push(next),
      onResumed: () => resumed++,
      log: vi.fn(),
    })
    pause.add(source)

    // Before start(), refresh does nothing so it cannot race with load()/settle().
    expect(await pause.refresh()).toEqual([])
    expect(refreshes).toBe(0)
    expect(changed).toEqual([])

    // start() captures the current pause state without broadcasting an initial change.
    expect(await pause.start()).toEqual(['/state/threads.db.corrupt-1'])
    expect(refreshes).toBe(1)
    expect(pause.paused).toBe(true)
    expect(changed).toEqual([])

    // Once files clear, refresh resumes and broadcasts once.
    files = []
    expect(await pause.refresh()).toEqual([])
    expect(pause.paused).toBe(false)
    expect(resumed).toBe(1)
    expect(changed).toEqual([[]])
  })

  it('starts and shows what the others hold when a source fails', async () => {
    const log = vi.fn()
    const pause = new IdleArchivePause({
      stateDir: '/state',
      active: () => false,
      onChanged: vi.fn(),
      onResumed: vi.fn(),
      log,
    })
    pause.add(
      { holdFiles: () => ['/state/a'], refresh: () => Promise.reject(new Error('refresh failed')) },
      {
        holdFiles: () => {
          throw new Error('holdFiles failed')
        },
        refresh: async () => {},
      },
      { holdFiles: () => ['/state/b'], refresh: async () => {} },
    )

    expect(await pause.start()).toEqual(['/state/a', '/state/b'])
    expect(await pause.refresh()).toEqual(['/state/a', '/state/b'])
    expect(log.mock.calls.slice(0, 2)).toEqual([
      ['warn', expect.stringContaining('refresh failed')],
      ['warn', expect.stringContaining('holdFiles failed')],
    ])
  })

  it('opens and closes the state watcher with syncActive and stop', async () => {
    let active = false
    const files = ['/state/a.corrupt-1']
    const watchers: ReturnType<typeof makeWatcher>[] = []
    const pause = new IdleArchivePause({
      stateDir: '/state',
      active: () => active,
      watchState: () => {
        const created = makeWatcher()
        watchers.push(created)
        return created.watcher
      },
      onChanged: vi.fn(),
      onResumed: vi.fn(),
      log: vi.fn(),
    })
    pause.add({ holdFiles: () => files, refresh: async () => {} })

    await pause.start()
    expect(watchers).toHaveLength(0)

    active = true
    pause.syncActive()
    await pause.refresh()
    expect(watchers).toHaveLength(1)
    expect(watchers[0]!.closed).toBe(false)

    // No-op when active did not change.
    pause.syncActive()
    expect(watchers).toHaveLength(1)

    active = false
    pause.syncActive()
    expect(watchers[0]!.closed).toBe(true)

    active = true
    pause.syncActive()
    await pause.refresh()
    expect(watchers).toHaveLength(2)
    expect(watchers[1]!.closed).toBe(false)

    pause.stop()
    expect(watchers[1]!.closed).toBe(true)
    expect(await pause.refresh()).toEqual([])
  })
})
