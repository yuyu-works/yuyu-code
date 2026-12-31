import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadDb } from './db'
import {
  DIFF_COMPACTION_STATE_KEY,
  DiffCompactor,
  type DiffCompactorOptions,
} from './diff-compactor'
import { ENTRY_COMPACTION_KEY } from './entry-compaction'
import type { ThreadHead } from './model'
import type { ThreadWorkerData } from './protocol'
import { startThreadService } from './service'
import { ThreadStore } from './store'

const head: ThreadHead = { agentId: 'fake-agent', acpSessionId: 'test' }
const gib = 1024 ** 3
const cleanup: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const close of cleanup.splice(0).reverse()) close()
})

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'thread-maintenance-'))
  const file = path.join(dir, 'threads.db')
  const db = ThreadDb.open(file, () => {})
  cleanup.push(
    () => rmSync(dir, { recursive: true, force: true }),
    () => db.close(),
  )
  const entries = Array.from({ length: 24 }, (_, pos) => ({
    pos,
    entry: {
      kind: 'agent' as const,
      id: String(pos),
      streaming: false,
      markdown: 'abc'.repeat(600),
      attachments: [],
    },
  }))
  db.write('s', { head, entries })
  db.maintenanceSet(DIFF_COMPACTION_STATE_KEY, '{"status":"done"}')
  const state = () => JSON.parse(db.maintenanceGet(ENTRY_COMPACTION_KEY)?.value ?? 'null')
  const idle = vi.fn()
  function service(options: DiffCompactorOptions = {}, data: Partial<ThreadWorkerData> = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const handle = startThreadService(
      { file, contentDir: null, deferSearchIndex: true, ...data },
      () => {},
      undefined,
      undefined,
      {
        startDelayMs: 1,
        sliceRestMs: 10,
        retryMs: 20,
        batchSize: 1,
        diskSpace: () => ({ available: 6 * gib, size: gib }),
        onIdle: idle,
        ...options,
      },
    )
    cleanup.push(() => handle({ id: 0, op: 'close' }))
    return handle
  }
  return { file, db, entries, state, idle, service }
}

describe('thread maintenance controls', () => {
  it('keeps the startup opt-out in force across resume and reads mixed rows', async () => {
    const { db, entries, state, service } = fixture()
    db.compactEntryBatch(1)
    const before = state()
    const start = vi.spyOn(DiffCompactor.prototype, 'start')
    vi.stubEnv('YUYU_DISABLE_THREAD_COMPACTION', '1')
    const handle = service()
    handle({ op: 'setCompactionPaused', id: 1, paused: false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(start).not.toHaveBeenCalled()
    expect(state()).toEqual(before)
    expect(db.page('s', null)?.entries).toEqual(entries.map(({ entry }) => entry))
  })

  it('stops at a committed cursor and ignores repeated resumes after completion', async () => {
    const { state, service, idle } = fixture()
    const scan = vi.spyOn(ThreadDb.prototype, 'compactEntryBatch')
    const handle = service({}, { compactionPaused: true })
    const pause = (paused: boolean) => handle({ op: 'setCompactionPaused', id: 1, paused })
    await vi.advanceTimersByTimeAsync(100)
    expect(state()).toBeNull()
    pause(false)
    await vi.advanceTimersToNextTimerAsync()
    expect(state()).toMatchObject({ scanned: 1, compressed: 1 })
    pause(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(scan).toHaveBeenCalledTimes(1)
    pause(false)
    pause(true)
    pause(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(state()).toMatchObject({ status: 'done', scanned: 24, compressed: 24 })
    const calls = scan.mock.calls.length
    pause(true)
    pause(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(scan).toHaveBeenCalledTimes(calls)
    expect(idle).toHaveBeenCalledTimes(1)
  })

  it('gates every batch on the larger of half the file and the free space floor', async () => {
    const { service, state, idle } = fixture()
    let space = { available: 5 * gib - 1, size: gib }
    const fold = vi.spyOn(ThreadDb.prototype, 'foldWal')
    service({ diskSpace: () => space })
    await vi.advanceTimersByTimeAsync(100)
    expect(fold).not.toHaveBeenCalled()
    expect(state()).toBeNull()
    space.available++
    await vi.advanceTimersToNextTimerAsync()
    expect(state()).toMatchObject({ scanned: 1 })
    space = { available: 6 * gib - 1, size: 12 * gib }
    await vi.advanceTimersByTimeAsync(100)
    expect(state()).toMatchObject({ scanned: 1 })
    space.available++
    await vi.advanceTimersByTimeAsync(1000)
    expect(idle).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({ scanned: 24 })
  })

  it('yields between streaming flushes and while a reader is busy', async () => {
    const { service, entries, state, idle } = fixture()
    const foreground = new Int32Array(new SharedArrayBuffer(4))
    const handle = service({}, { foreground })
    handle({
      op: 'write',
      id: 1,
      sessionId: 'live',
      change: { head, entries: [{ pos: 0, entry: { ...entries[0]!.entry, streaming: true } }] },
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(state()).toBeNull()
    Atomics.add(foreground, 0, 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(state()).toBeNull()
    Atomics.sub(foreground, 0, 1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(idle).toHaveBeenCalledTimes(1)
    expect(state()).toMatchObject({ scanned: 25, compressed: 24 })
  })

  it('reduces the next batch on a slow drive and groups page reclamation', async () => {
    const { service, state } = fixture()
    const batch = ThreadDb.prototype.compactEntryBatch
    const scan = vi.spyOn(ThreadDb.prototype, 'compactEntryBatch')
    scan.mockImplementationOnce(function (this: ThreadDb, limit) {
      const result = batch.call(this, limit)
      vi.advanceTimersByTime(151)
      return result
    })
    const vacuum = vi.spyOn(ThreadDb.prototype, 'reclaimPages')
    service({ batchSize: 8 })
    await vi.advanceTimersToNextTimerAsync()
    await vi.advanceTimersToNextTimerAsync()
    expect(scan.mock.calls.slice(0, 2)).toEqual([[8], [4]])
    expect(vacuum).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(vacuum).toHaveBeenCalled()
    expect(state()).toMatchObject({ status: 'done', compressed: 24 })
  })

  it('keeps manual and battery pauses independent across writer replacement', async () => {
    const { file } = fixture()
    const starts: ThreadWorkerData[] = []
    const changes: boolean[] = []
    let crash = () => {}
    const store = new ThreadStore({
      file,
      log: () => {},
      createWorker(data) {
        const worker = inThreadWorker(data)
        if (data.reader) return worker
        starts.push(data)
        crash = () => void worker.terminate()
        return {
          ...worker,
          postMessage(request) {
            if (request.op === 'setCompactionPaused') changes.push(request.paused)
            worker.postMessage(request)
          },
        }
      },
    })
    try {
      await store.ready
      store.setCompactionPaused(true, 'battery')
      store.setCompactionPaused(true, 'battery')
      store.setCompactionPaused(true)
      store.setCompactionPaused(false, 'battery')
      expect(changes).toEqual([true])
      crash()
      expect(starts[1]?.compactionPaused).toBe(true)
      store.setCompactionPaused(false)
      expect(changes).toEqual([true, false])
      const foreground = starts[1]!.foreground!
      const page = store.page('s')
      const search = store.search(['abc'])
      expect(Atomics.load(foreground, 0)).toBe(2)
      await Promise.all([page, search])
      expect(Atomics.load(foreground, 0)).toBe(0)
    } finally {
      await store.close()
    }
  })
})
