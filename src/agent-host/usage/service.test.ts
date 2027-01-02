import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/thread'
import { NO_USAGE } from '@shared/usage'
import * as perf from '../perf'
import { inUsageWorker } from '../testing/usage-worker'
import type { SourceMap, SourceStats } from './db'
import { UsageManager } from './manager'
import type { LogReader, UsageRow } from './model'
import type { UsageReply, UsageRequest } from './protocol'
import { claudeReader } from './readers/claude'
import { opencodeReader } from './readers/opencode'
import { startUsageService, type ScanOutcome } from './service'
import { UsageStore } from './store'

const dirs: string[] = []

function tempDir(prefix = 'kettu-usage-service-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeRow(
  overrides: Partial<UsageRow> & Pick<UsageRow, 'key' | 'source' | 'agentId'>,
): UsageRow {
  return {
    sessionId: 'sess-1',
    project: '/repo/demo',
    model: 'claude-sonnet-4-6',
    at: Date.UTC(2026, 11, 18, 12, 0, 0),
    input: 1000,
    output: 200,
    reasoning: null,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    turn: overrides.source === 'kettu' ? 1 : 0,
    ...overrides,
  }
}

it('distinguishes an unavailable usage store from an empty one', async () => {
  const home = tempDir()
  const options = {
    readers: [],
    fromComputer: true,
    platform: process.platform,
    home,
    env: async () => ({}),
    isScratch: () => false,
    log: () => {},
    changed: () => {},
    status: () => {},
  }
  const read = (manager: UsageManager) =>
    manager.summary([0, 86_400_000], 0, 86_400_000, 'computer')
  const missing = new UsageManager({ ...options, store: null })
  try {
    expect(await read(missing)).toMatchObject({ unavailable: true, days: [] })
  } finally {
    await missing.close()
  }
  const store = new UsageStore({
    file: path.join(home, 'usage.db'),
    createWorker: (file) => inUsageWorker(file, []),
    log: () => {},
    onChanged: () => {},
    onProgress: () => {},
    onStatus: () => {},
  })
  const manager = new UsageManager({ ...options, store })
  try {
    await store.ready
    manager.storeStatus('unavailable')
    expect(await read(manager)).toMatchObject({ unavailable: true, days: [] })
    manager.storeStatus('ok')
    const empty = await read(manager)
    expect(empty.days).toEqual([])
    expect(empty.unavailable).toBeUndefined()
  } finally {
    await manager.close()
  }
})

describe('usage log scan error handling (#7697)', () => {
  it('returns found: null instead of found: true when reader.scan throws', async () => {
    const root = tempDir()
    const dbFile = path.join(root, 'usage.db')
    const replies: UsageReply[] = []
    let resolveReady!: () => void
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    let resolveScan!: (outcome: ScanOutcome) => void
    const scanDone = new Promise<ScanOutcome>((resolve) => {
      resolveScan = resolve
    })

    const readers: LogReader[] = [
      {
        agentId: 'opencode',
        locations: () => ['/corrupt/opencode.db'],
        async scan() {
          throw new Error('SQLITE_NOTADB: file is not a database')
        },
      },
      {
        agentId: 'claude-code',
        locations: () => ['/missing/claude'],
        async scan() {
          return false
        },
      },
      {
        agentId: 'codex',
        locations: () => ['/empty/codex'],
        async scan() {
          return true
        },
      },
    ]

    const handle = startUsageService(dbFile, readers, (message) => {
      replies.push(message)
      if (message.type === 'ready') resolveReady()
      if (message.type === 'result' && message.id === 1) {
        resolveScan(message.value as ScanOutcome)
      }
    })

    try {
      await ready
      handle({
        id: 1,
        op: 'scan',
        agents: ['opencode', 'claude-code', 'codex'],
        envs: {},
        home: root,
        platform: process.platform,
      })

      const outcome = await scanDone
      expect(outcome.cancelled).toBe(false)
      expect(outcome.results).toEqual([
        { agentId: 'opencode', found: null, error: 'SQLITE_NOTADB: file is not a database' },
        { agentId: 'claude-code', found: false, error: null },
        { agentId: 'codex', found: true, error: null },
      ])
      expect(
        replies.some(
          (msg) =>
            msg.type === 'log' &&
            msg.level === 'warn' &&
            msg.message.includes("Reading opencode's logs failed"),
        ),
      ).toBe(true)
    } finally {
      handle({ id: 2, op: 'close' })
    }
  })

  it('keeps Kettu usage in computer scope when OpenCode SQLite scan fails with no imported log rows', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const xdgData = path.join(root, 'xdg-data')
    const corruptDb = path.join(xdgData, 'opencode', 'opencode.db')
    mkdirSync(path.dirname(corruptDb), { recursive: true })
    writeFileSync(corruptDb, 'not a valid sqlite database', 'utf8')

    const dayStart = Date.UTC(2026, 11, 18, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 19, 0, 0, 0)
    const dbFile = path.join(root, 'state', 'usage.db')
    const readers = [opencodeReader]
    const store = new UsageStore({
      file: dbFile,
      createWorker: (file) => inUsageWorker(file, readers),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({ XDG_DATA_HOME: xdgData }),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
    })

    try {
      await store.ready
      await store.write([
        makeRow({
          key: 'ob:oc-s1:t1:gpt-5.4',
          source: 'kettu',
          agentId: 'opencode',
          model: 'gpt-5.4',
          input: 2500,
          output: 500,
        }),
      ])

      await manager.sync()

      const status = manager.status().logs.find((item) => item.agentId === 'opencode')
      expect(status?.found).toBeNull()
      expect(status?.rows).toBe(0)
      expect(status?.error).toBeTruthy()

      expect(manager.sources('computer').opencode).toBe('kettu')

      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      expect(summary.sources.opencode).toBe('kettu')
      expect(summary.days).toHaveLength(1)
      expect(summary.days[0]).toMatchObject({
        agentId: 'opencode',
        input: 2500,
        output: 500,
      })

      const total = await manager.total(dayStart, dayEnd)
      expect(total.total).toBe(3000)
      expect(total.byAgent.opencode).toBe(3000)
    } finally {
      await manager.close()
    }
  })

  it('keeps Kettu usage while a found log folder has given no usage rows', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const projects = path.join(home, '.claude', 'projects', '-repo-demo')
    mkdirSync(projects, { recursive: true })
    // A transcript whose usage is all zeros, as some agents write for their own models.
    writeFileSync(
      path.join(projects, 'zero.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-18T12:00:00.000Z',
        sessionId: 'sess-zero',
        message: { id: 'msg_zero', model: 'claude-sonnet-4-6', usage: { input_tokens: 0 } },
      }) + '\n',
      'utf8',
    )
    const dayStart = Date.UTC(2026, 11, 18, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 19, 0, 0, 0)
    const readers = [claudeReader]
    const store = new UsageStore({
      file: path.join(root, 'state', 'usage.db'),
      createWorker: (file) => inUsageWorker(file, readers),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })

    try {
      await store.ready
      await store.write([
        makeRow({ key: 'ob:k1:t1:claude-sonnet-4-6', source: 'kettu', agentId: 'claude-code' }),
      ])
      await manager.sync()

      expect(manager.status().logs.find((l) => l.agentId === 'claude-code')?.found).toBe(true)
      expect(manager.sources('computer')['claude-code']).toBe('kettu')
      expect((await manager.total(dayStart, dayEnd)).byAgent['claude-code']).toBe(1200)

      writeFileSync(
        path.join(projects, 'real.jsonl'),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-18T12:00:00.000Z',
          sessionId: 'sess-real',
          message: {
            id: 'msg_real',
            model: 'claude-sonnet-4-6',
            stop_reason: 'end_turn',
            usage: { input_tokens: 700, output_tokens: 300 },
          },
        }) + '\n',
        'utf8',
      )
      await manager.sync()

      expect(manager.sources('computer')['claude-code']).toBe('log')
      // The logs hold nothing of the turn Kettu recorded, so it counts beside them.
      expect((await manager.total(dayStart, dayEnd)).byAgent['claude-code']).toBe(1000 + 1200)
    } finally {
      await manager.close()
    }
  })

  it('falls back to Kettu after reimport failure and preserves previously imported logs on transient scan error', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const dayStart = Date.UTC(2026, 11, 18, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 19, 0, 0, 0)
    const at = Date.UTC(2026, 11, 18, 12, 0, 0)

    let mode: 'ok' | 'error' = 'ok'
    const flakyReader: LogReader = {
      agentId: 'claude-code',
      locations: () => [path.join(home, '.claude', 'projects')],
      async scan(context) {
        if (mode === 'error') throw new Error('EACCES: permission denied')
        context.commit(
          [
            makeRow({
              key: 'claude:msg-1',
              source: 'log',
              agentId: 'claude-code',
              at,
              input: 5000,
              output: 600,
            }),
          ],
          {
            id: 'claude:file-1',
            agentId: 'claude-code',
            size: 100,
            mtimeNs: 100n,
            offset: 100,
            tail: null,
            state: null,
          },
        )
        return true
      },
    }

    const dbFile = path.join(root, 'state', 'usage.db')
    const store = new UsageStore({
      file: dbFile,
      createWorker: (file) => inUsageWorker(file, [flakyReader]),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers: [flakyReader],
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
    })

    try {
      await store.ready
      await store.write([
        makeRow({
          key: 'ob:cc-s1:t1:claude-sonnet-4-6',
          source: 'kettu',
          agentId: 'claude-code',
          at,
          input: 1200,
          output: 300,
        }),
      ])

      // Initial healthy scan imports log rows and counts from 'log'.
      await manager.sync()
      expect(manager.sources('computer')['claude-code']).toBe('log')
      expect(manager.status().logs[0]).toMatchObject({
        agentId: 'claude-code',
        found: true,
        rows: 1,
        error: null,
      })

      // A transient scan failure while log rows are still stored keeps counting existing logs.
      mode = 'error'
      await manager.sync()
      expect(manager.status().logs[0]).toMatchObject({
        agentId: 'claude-code',
        found: null,
        rows: 1,
        error: 'EACCES: permission denied',
      })
      expect(manager.sources('computer')['claude-code']).toBe('log')
      const duringTransientError = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(duringTransientError.days[0]).toMatchObject({
        agentId: 'claude-code',
        input: 5000,
        output: 600,
      })

      // After reimport clears log rows and the scan still fails, computer scope falls back to Kettu.
      await manager.reimport('claude-code')
      expect(manager.status().logs[0]).toMatchObject({
        agentId: 'claude-code',
        found: null,
        rows: 0,
        error: 'EACCES: permission denied',
      })
      expect(manager.sources('computer')['claude-code']).toBe('kettu')
      const afterFailedReimport = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(afterFailedReimport.days).toHaveLength(1)
      expect(afterFailedReimport.days[0]).toMatchObject({
        agentId: 'claude-code',
        input: 1200,
        output: 300,
      })

      // Once permissions recover, a subsequent scan restores found: true and log usage.
      mode = 'ok'
      await manager.sync()
      expect(manager.status().logs[0]).toMatchObject({
        agentId: 'claude-code',
        found: true,
        rows: 1,
        error: null,
      })
      expect(manager.sources('computer')['claude-code']).toBe('log')
    } finally {
      await manager.close()
    }
  })

  it('preserves normal scan behavior for missing logs, empty logs, and populated logs', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const dayStart = Date.UTC(2026, 11, 18, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 19, 0, 0, 0)
    const at = Date.UTC(2026, 11, 18, 12, 0, 0)

    const missingReader: LogReader = {
      agentId: 'claude-code',
      locations: () => [path.join(home, '.claude', 'projects')],
      async scan() {
        return false
      },
    }
    const emptyLogReader: LogReader = {
      agentId: 'codex',
      locations: () => [path.join(home, '.codex', 'sessions')],
      async scan() {
        return true
      },
    }
    const populatedReader: LogReader = {
      agentId: 'pi',
      locations: () => [path.join(home, '.pi', 'sessions')],
      async scan(context) {
        context.commit(
          [
            makeRow({
              key: 'pi:msg-1',
              source: 'log',
              agentId: 'pi',
              at,
              input: 4000,
              output: 800,
            }),
          ],
          {
            id: 'pi:file-1',
            agentId: 'pi',
            size: 50,
            mtimeNs: 50n,
            offset: 50,
            tail: null,
            state: null,
          },
        )
        return true
      },
    }

    const readers = [missingReader, emptyLogReader, populatedReader]
    const dbFile = path.join(root, 'state', 'usage.db')
    const store = new UsageStore({
      file: dbFile,
      createWorker: (file) => inUsageWorker(file, readers),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
    })

    try {
      await store.ready
      await store.write([
        makeRow({
          key: 'ob:c:1',
          source: 'kettu',
          agentId: 'claude-code',
          at,
          input: 700,
          output: 100,
        }),
        makeRow({ key: 'ob:x:1', source: 'kettu', agentId: 'codex', at, input: 800, output: 100 }),
        makeRow({ key: 'ob:p:1', source: 'kettu', agentId: 'pi', at, input: 900, output: 100 }),
      ])

      await manager.sync()

      const byStatus = Object.fromEntries(
        manager.status().logs.map((entry) => [entry.agentId, entry]),
      ) as Record<AgentId, ReturnType<UsageManager['status']>['logs'][number]>

      expect(byStatus['claude-code']).toMatchObject({ found: false, rows: 0, error: null })
      expect(byStatus.codex).toMatchObject({ found: true, rows: 0, error: null })
      expect(byStatus.pi).toMatchObject({ found: true, rows: 1, error: null })

      // A found folder without usage rows keeps Kettu's own record counting.
      expect(manager.sources('computer')).toMatchObject({
        'claude-code': 'kettu',
        codex: 'kettu',
        pi: 'log',
      })

      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      const byAgent = Object.fromEntries(summary.days.map((d) => [d.agentId, d]))
      expect(byAgent['claude-code']).toMatchObject({ input: 700, output: 100 })
      expect(byAgent.codex).toMatchObject({ input: 800, output: 100 })
      expect(byAgent.pi).toMatchObject({ input: 4000, output: 800 })
    } finally {
      await manager.close()
    }
  })
})

it('keeps worker replies independent of local timing and drops late results after a restart', async () => {
  const timing = vi.spyOn(perf, 'recordHostDbTiming').mockImplementation(() => {
    throw new Error('diagnostics unavailable')
  })
  let stop!: (error: Error | null) => void
  const store = new UsageStore({
    file: path.join(tempDir(), 'usage.db'),
    createWorker: () => {
      let send!: (reply: UsageReply) => void
      return {
        onMessage(listener) {
          send = listener
          queueMicrotask(() => send({ type: 'ready', status: 'ok' }))
        },
        onExit(listener) {
          stop = listener
        },
        postMessage({ id, op }) {
          queueMicrotask(() => {
            if (op === 'write') send({ type: 'error', id, message: 'write failed' })
            else send({ type: 'result', id, value: ['/private/project'] })
          })
        },
        terminate: async () => {},
      }
    },
    log: () => {},
    onChanged: () => {},
    onProgress: () => {},
    onStatus: () => {},
  })
  try {
    await store.ready
    const interrupted = store.projects()
    stop(new Error('worker exited'))
    await expect(interrupted).rejects.toThrow()
    await expect(store.write([])).rejects.toThrow('write failed')
    await expect(store.projects()).resolves.toEqual(['/private/project'])
    expect(timing.mock.calls).toEqual([
      ['usage', 'write', expect.any(Number), 0, false],
      ['usage', 'projects', expect.any(Number), 0, true],
    ])
  } finally {
    timing.mockRestore()
    await store.close()
  }
})

describe('usage requests during a burst of log writes', () => {
  const row = makeRow({ key: 'codex', source: 'log', agentId: 'codex', input: 1 })
  const from = row.at
  const to = from + 900_000
  const summary = (id: number): UsageRequest => ({
    id,
    op: 'summary',
    dayStarts: [from, to],
    from,
    to,
    sources: { codex: 'log' },
  })

  async function run(requests: UsageRequest[]) {
    const home = tempDir()
    const done = Promise.withResolvers<ScanOutcome>()
    const responses = new Map<number, { files: number; value: unknown }>()
    let files = 0
    const reader: LogReader = {
      agentId: 'codex',
      locations: () => [],
      async scan(context) {
        // Like a reader importing one session at a time from a local SQLite database.
        try {
          while (files < 40) {
            context.signal.throwIfAborted()
            const id = String(++files)
            context.commit([{ ...row, key: id }], {
              id,
              agentId: 'codex',
              size: 1,
              mtimeNs: 1n,
              offset: 1,
              tail: 0,
              state: null,
            })
          }
        } catch (error) {
          // Some readers finish normally after an abort.
          if (!context.signal.aborted) throw error
        }
        return true
      },
    }
    const handle = startUsageService(path.join(home, 'usage.db'), [reader], {
      receive: () => requests.shift(),
      reply: (reply) => {
        if (reply.type === 'error') done.reject(new Error(reply.message))
        if (reply.type !== 'result' || reply.id === 0) return
        responses.set(reply.id, { files, value: reply.value })
        if (reply.id === 1) done.resolve(reply.value as ScanOutcome)
      },
    })
    try {
      handle({ id: 1, op: 'scan', agents: ['codex'], envs: {}, home, platform: process.platform })
      const outcome = await done.promise
      return { responses, outcome, files }
    } finally {
      handle({ id: 0, op: 'close' })
    }
  }

  it('answers in order between complete files and keeps importing with more queries waiting', async () => {
    const { responses, outcome, files } = await run([
      { id: 2, op: 'write', rows: [row] },
      summary(3),
      summary(4),
    ])
    expect(outcome.cancelled).toBe(false)
    expect(files).toBe(40)
    expect([...responses.keys()]).toEqual([2, 3, 4, 1])
    const first = responses.get(3)!
    const second = responses.get(4)!
    expect(first.files).toBeGreaterThan(0)
    expect(second.files).toBeGreaterThan(first.files)
    expect(second.files).toBeLessThan(files)
    for (const result of [first, second]) {
      expect(result.value).toMatchObject({ days: [{ input: result.files + 1 }] })
    }
  })

  it.each(['cancel', 'close'] as const)('stops importing on %s', async (op) => {
    const { responses, outcome, files } = await run([{ id: 2, op }, summary(3)])
    expect(responses.has(2)).toBe(true)
    expect(responses.has(3)).toBe(false)
    expect(outcome.cancelled).toBe(true)
    expect(files).toBeGreaterThan(0)
    expect(files).toBeLessThan(40)
  })
})

describe('queued usage scans', () => {
  function harness() {
    const home = tempDir()
    const reads: AgentId[] = []
    const readers: LogReader[] = (['claude-code', 'codex'] as const).map((agentId) => ({
      agentId,
      locations: () => [],
      async scan() {
        reads.push(agentId)
        return true
      },
    }))
    const pending = new Map<number, PromiseWithResolvers<ScanOutcome>>()
    const changed = Promise.withResolvers<void>()
    const handle = startUsageService(path.join(home, 'usage.db'), readers, (reply) => {
      if (reply.type === 'changed') changed.resolve()
      if (reply.type === 'result') pending.get(reply.id)?.resolve(reply.value as ScanOutcome)
      if (reply.type === 'error') pending.get(reply.id)?.reject(new Error(reply.message))
    })
    const scan = (id: number, agents: AgentId[]) => {
      const done = Promise.withResolvers<ScanOutcome>()
      pending.set(id, done)
      handle({ id, op: 'scan', agents, envs: {}, home, platform: process.platform })
      return done.promise
    }
    return { handle, scan, reads, changed: changed.promise }
  }

  it('cancels a scan waiting for settlement without opening a reader', async () => {
    const { handle, scan, reads } = harness()
    try {
      // More than one batch keeps settlement on the queue until the next event loop turn.
      const rows = Array.from({ length: 41 }, (_, i) =>
        makeRow({
          key: `claude:${i}`,
          sessionId: `session-${i}`,
          source: 'log',
          agentId: 'claude-code',
        }),
      )
      handle({ id: 1, op: 'write', rows })
      handle({ id: 2, op: 'clearRecord' })
      await Promise.resolve()
      const queued = scan(3, ['claude-code'])
      handle({ id: 4, op: 'cancel' })
      expect(await queued).toEqual({ cancelled: true, results: [] })
      expect(reads).toEqual([])
      expect((await scan(5, ['claude-code'])).cancelled).toBe(false)
      expect(reads).toEqual(['claude-code'])
    } finally {
      handle({ id: 6, op: 'close' })
    }
  })

  it('skips only cancelled agents in a scan queued behind log removal', async () => {
    const { handle, scan, reads, changed } = harness()
    try {
      handle({ id: 1, op: 'removeLogs', agentId: 'codex' })
      await changed
      const queued = scan(2, ['claude-code', 'codex'])
      handle({ id: 3, op: 'cancel', agents: ['claude-code'] })
      expect(await queued).toEqual({
        cancelled: false,
        results: [{ agentId: 'codex', found: true, error: null }],
      })
      expect(reads).toEqual(['codex'])
      expect((await scan(4, ['claude-code'])).cancelled).toBe(false)
      expect(reads).toEqual(['codex', 'claude-code'])
    } finally {
      handle({ id: 5, op: 'close' })
    }
  })
})

describe('UsageManager scan queue (#8706)', () => {
  /** A manager over a store whose scans finish only when told to. */
  function harness() {
    const stats: SourceStats[] = []
    const changes: Promise<number>[] = []
    const scans: { agents: AgentId[]; finish(found?: boolean): Promise<void> }[] = []
    let cancelRunning = (): void => {}
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
    const store = {
      ready: Promise.resolve('ok'),
      stats: async () => stats.slice(),
      totals: async (_from: number, _to: number, sources: SourceMap) =>
        sources.codex === 'log' ? [{ ...NO_USAGE, agentId: 'codex', input: 71 }] : [],
      cancel: async () => cancelRunning(),
      scan: ({ agents }: { agents: AgentId[] }) =>
        new Promise<ScanOutcome>((resolve) => {
          const end = (cancelled: boolean, found = true): void =>
            resolve({
              cancelled,
              results: cancelled ? [] : agents.map((agentId) => ({ agentId, found, error: null })),
            })
          cancelRunning = () => end(true)
          scans.push({
            agents,
            finish: (found) => {
              end(false, found)
              return settle()
            },
          })
        }),
    } as unknown as UsageStore
    const home = tempDir()
    const manager = new UsageManager({
      store,
      readers: (['claude-code', 'codex', 'opencode'] as const).map((agentId) => ({
        agentId,
        locations: () => [path.join(home, agentId)],
        scan: async () => true,
      })),
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {
        changes.push(manager.total(0, 2).then((answer) => answer.total))
      },
      status: () => {},
    })
    const started = (count: number) => expect.poll(() => scans.length).toBe(count)
    return { manager, scans, settle, started, stats, changes }
  }
  const ALL = ['claude-code', 'codex', 'opencode']

  it('notifies again when the first Codex import switches sources after a batch', async () => {
    const { manager, scans, started, stats, changes, settle } = harness()
    try {
      const empty = manager.syncAgents(['codex'])
      await started(1)
      await scans[0]!.finish(false)
      await empty
      expect(changes).toEqual([])

      const importing = manager.syncAgents(['codex'])
      await started(2)
      stats.push({ agentId: 'codex', source: 'log', rows: 1, first: 1, last: 1 })
      manager.rowsChanged()
      await settle()
      expect(manager.sources('computer').codex).toBe('kettu')
      expect(await Promise.all(changes)).toEqual([0])
      await scans[1]!.finish()
      await importing
      expect(manager.sources('computer').codex).toBe('log')
      expect(await Promise.all(changes)).toEqual([0, 71])

      const unchanged = manager.syncAgents(['codex'])
      await started(3)
      await scans[2]!.finish()
      await unchanged
      expect(await Promise.all(changes)).toEqual([0, 71])
    } finally {
      manager.stop()
    }
  })

  it('follows a running partial scan with one full scan, however many ask', async () => {
    const { manager, scans, started } = harness()
    const partial = manager.syncAgents(['codex'])
    await started(1)
    let synced = false
    const full = Promise.all([manager.sync(), manager.sync()]).then(() => {
      synced = true
    })
    const covered = manager.syncAgents(['opencode'])
    await scans[0]!.finish()
    await started(2)
    expect(synced).toBe(false)
    expect(scans.map((scan) => scan.agents)).toEqual([['codex'], ALL])
    await scans[1]!.finish()
    await Promise.all([partial, full, covered])
    expect(scans).toHaveLength(2)
    manager.stop()
  })

  it('widens a waiting partial scan to a full one', async () => {
    const { manager, scans, started } = harness()
    const running = manager.syncAgents(['codex'])
    await started(1)
    const waiting = manager.syncAgents(['claude-code'])
    const full = manager.sync()
    await scans[0]!.finish()
    await started(2)
    expect(scans[1]!.agents).toEqual(ALL)
    await scans[1]!.finish()
    await Promise.all([running, waiting, full])
    expect(scans).toHaveLength(2)
    manager.stop()
  })

  it('joins full scans to a running full scan, with a partial one waiting or not', async () => {
    const { manager, scans, started } = harness()
    const first = manager.sync()
    await started(1)
    const second = manager.sync()
    const partial = manager.syncAgents(['codex'])
    const third = manager.sync()
    await scans[0]!.finish()
    await started(2)
    expect(scans.map((scan) => scan.agents)).toEqual([ALL, ['codex']])
    await scans[1]!.finish()
    await Promise.all([first, second, partial, third])
    expect(scans).toHaveLength(2)
    manager.stop()
  })

  it('runs a full scan after a cancelled one, and none while turned off', async () => {
    const { manager, scans, settle, started } = harness()
    const first = manager.sync()
    await started(1)
    const waiting = manager.syncAgents(['codex'])
    manager.setFromComputer(false)
    manager.setFromComputer(true)
    await started(2)
    expect(scans[1]!.agents).toEqual(ALL)
    const queued = manager.syncAgents(['codex'])
    manager.setFromComputer(false)
    await Promise.all([first, waiting, queued])
    await settle()
    expect(scans).toHaveLength(2)
    manager.stop()
  })
})
