import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { realpath as fsRealpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import type { AgentId } from '@shared/thread'
import { inUsageWorker } from '../testing/usage-worker'
import { UsageDb } from './db'
import type { RealpathFn } from './locations'
import { UsageManager } from './manager'
import {
  estimateRowCost,
  QUARTER_MS,
  type FileCursor,
  type ScanContext,
  type UsageRow,
} from './model'
import { AGY_EXTRA_HOMES_ENV, antigravityReader } from './readers/antigravity'
import { claudeReader } from './readers/claude'
import { grokReader } from './readers/grok'
import { opencodeReader } from './readers/opencode'
import { piReader } from './readers/pi'
import { zcodeReader } from './readers/zcode'
import { UsageStore } from './store'

const dirs: string[] = []

function tempDir(prefix = 'kettu-usage-ext-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function createScanContext(
  home: string,
  env: Record<string, string | undefined> = {},
  extraPaths: readonly string[] = [],
) {
  const rows: UsageRow[] = []
  const cursors = new Map<string, FileCursor>()
  const controller = new AbortController()
  const ctx: ScanContext = {
    platform: process.platform,
    home,
    env,
    signal: controller.signal,
    extraPaths,
    cursor: (id) => cursors.get(id) ?? null,
    commit: (batch, cursor) => {
      rows.push(...batch)
      cursors.set(cursor.id, cursor)
    },
    plan: () => {},
    done: () => {},
    log: () => {},
  }
  return { ctx, rows, cursors }
}

function createZcodeDb(
  dbFile: string,
  entries: {
    id: string
    sessionId: string
    modelId: string
    status: string
    input: number
    output: number
    cacheRead?: number
    cacheWrite?: number
    providerTotal?: number | null
    computedTotal?: number | null
    startedAt: number
    completedAt: number | null
    directory?: string
  }[],
): void {
  mkdirSync(path.dirname(dbFile), { recursive: true })
  const db = new DatabaseSync(dbFile)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session (
        id TEXT PRIMARY KEY,
        directory TEXT,
        time_updated INTEGER
      );
      CREATE TABLE IF NOT EXISTS model_usage (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        model_id TEXT,
        status TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_input_tokens INTEGER,
        cache_creation_input_tokens INTEGER,
        provider_total_tokens INTEGER,
        computed_total_tokens INTEGER,
        started_at INTEGER,
        completed_at INTEGER
      );
    `)
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO session (id, directory, time_updated) VALUES (?, ?, ?)',
    )
    const insertRow = db.prepare(
      `INSERT OR REPLACE INTO model_usage (
        id, session_id, model_id, status,
        input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
        provider_total_tokens, computed_total_tokens, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const item of entries) {
      insertSession.run(
        item.sessionId,
        item.directory ?? '/repo/zcode-demo',
        item.completedAt ?? item.startedAt,
      )
      insertRow.run(
        item.id,
        item.sessionId,
        item.modelId,
        item.status,
        item.input,
        item.output,
        item.cacheRead ?? 0,
        item.cacheWrite ?? 0,
        item.providerTotal ?? null,
        item.computedTotal ?? null,
        item.startedAt,
        item.completedAt,
      )
    }
  } finally {
    db.close()
  }
}

describe('ZCode SQLite reader (#6414)', () => {
  it('normalizes cache-inclusive vs cache-exclusive input tokens and holds watermark before running rows', async () => {
    const root = tempDir('kettu-zcode-')
    const dbFile = path.join(root, '.zcode', 'cli', 'db', 'db.sqlite')
    const baseAt = Date.UTC(2026, 11, 18, 12, 0, 0)

    createZcodeDb(dbFile, [
      {
        id: '01-glm',
        sessionId: 'sess-1',
        modelId: 'glm-4.7',
        status: 'completed',
        input: 1000,
        cacheRead: 800,
        output: 200,
        providerTotal: 1200, // input_tokens includes cacheRead (1000 + 200 = 1200)
        startedAt: baseAt,
        completedAt: baseAt + 1000,
      },
      {
        id: '02-claude',
        sessionId: 'sess-1',
        modelId: 'claude-sonnet-4-6',
        status: 'completed',
        input: 100,
        cacheRead: 900,
        cacheWrite: 150,
        output: 300,
        providerTotal: 1450, // input_tokens excludes cache (100 + 900 + 150 + 300 = 1450)
        startedAt: baseAt + 2000,
        completedAt: baseAt + 3000,
      },
      {
        id: '03-running',
        sessionId: 'sess-1',
        modelId: 'gpt-5.4',
        status: 'running',
        input: 500,
        cacheRead: 200,
        output: 50,
        providerTotal: 550,
        startedAt: baseAt + 4000,
        completedAt: null,
      },
    ])

    const { ctx, rows } = createScanContext(root)
    await zcodeReader.scan(ctx)

    // Running row is skipped; GLM splits cached tokens out of input, Claude keeps input uncached.
    expect(rows).toHaveLength(2)
    const glmRow = rows.find((r) => r.model === 'glm-4.7')
    const claudeRow = rows.find((r) => r.model === 'claude-sonnet-4-6')
    expect(glmRow).toMatchObject({
      agentId: 'zcode',
      input: 200,
      cacheRead: 800,
      output: 200,
      project: '/repo/zcode-demo',
    })
    expect(claudeRow).toMatchObject({
      agentId: 'zcode',
      input: 100,
      cacheRead: 900,
      cacheWrite: 150,
      output: 300,
    })

    // Mark the running row completed and re-scan — watermark must have stopped before it.
    const db = new DatabaseSync(dbFile)
    try {
      db.prepare(
        "UPDATE model_usage SET status = 'completed', output_tokens = 250, provider_total_tokens = 750, completed_at = ? WHERE id = ?",
      ).run(baseAt + 6000, '03-running')
    } finally {
      db.close()
    }

    rows.length = 0
    await zcodeReader.scan(ctx)
    const gptRow = rows.find((r) => r.model === 'gpt-5.4')
    expect(gptRow).toMatchObject({
      model: 'gpt-5.4',
      input: 300,
      cacheRead: 200,
      output: 250,
    })

    // Third scan with no changes emits nothing because the session watermark is now committed.
    rows.length = 0
    await zcodeReader.scan(ctx)
    expect(rows).toHaveLength(0)
  })

  it('supports forAgent multi-instance attribution and custom extraPaths', async () => {
    const root = tempDir('kettu-zcode-multi-')
    const customDir = path.join(root, 'work-zcode')
    const dbFile = path.join(customDir, '.zcode', 'cli', 'db', 'db.sqlite')
    const at = Date.UTC(2026, 11, 18, 14, 0, 0)
    createZcodeDb(dbFile, [
      {
        id: '01-work',
        sessionId: 'sess-work',
        modelId: 'gpt-5.4',
        status: 'completed',
        input: 400,
        cacheRead: 100,
        output: 80,
        providerTotal: 480,
        startedAt: at,
        completedAt: at + 500,
      },
    ])

    const workReader = zcodeReader.forAgent!('zcode~work' as AgentId)
    const { ctx, rows } = createScanContext(root, { ZCODE_DATA_BASE_DIR: customDir })
    await workReader.scan(ctx)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.agentId).toBe('zcode~work')

    // Also discoverable via extraPaths directly pointing to the sqlite file.
    const extraScan = createScanContext(path.join(root, 'empty-home'), {}, [dbFile])
    await zcodeReader.scan(extraScan.ctx)
    expect(extraScan.rows).toHaveLength(1)
    expect(extraScan.rows[0]?.agentId).toBe('zcode')
  })

  it('checks single-file custom sqlite paths on reimport before clearing zcode logs', async () => {
    const root = tempDir('kettu-zcode-reimport-')
    const home = path.join(root, 'home')
    const defaultDb = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite')
    const extraDb = path.join(root, 'external', 'backup.sqlite')
    const offlineDb = path.join(root, 'external', 'backup.sqlite.offline')
    const at = Date.UTC(2026, 11, 18, 14, 0, 0)
    const dayStart = Date.UTC(2026, 11, 18, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 19, 0, 0, 0)

    createZcodeDb(defaultDb, [
      {
        id: '01-default',
        sessionId: 'sess-default',
        modelId: 'gpt-5.4',
        status: 'completed',
        input: 1000,
        output: 100,
        providerTotal: 1100,
        startedAt: at,
        completedAt: at + 500,
      },
    ])
    createZcodeDb(extraDb, [
      {
        id: '01-extra',
        sessionId: 'sess-extra',
        modelId: 'gpt-5.4',
        status: 'completed',
        input: 2000,
        output: 200,
        providerTotal: 2200,
        startedAt: at,
        completedAt: at + 500,
      },
    ])

    const readers = [zcodeReader]
    const store = new UsageStore({
      file: path.join(root, 'usage.db'),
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
      customLogPaths: { zcode: [extraDb] },
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })
    const zcodeInput = async () => {
      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      return summary.days.find((day) => day.agentId === 'zcode')?.input ?? 0
    }

    try {
      await store.ready
      await manager.sync()
      expect(await zcodeInput()).toBe(3000)

      // Custom sqlite file goes offline while default db gains a new record.
      renameSync(extraDb, offlineDb)
      createZcodeDb(defaultDb, [
        {
          id: '02-default',
          sessionId: 'sess-default-2',
          modelId: 'gpt-5.4',
          status: 'completed',
          input: 500,
          output: 50,
          providerTotal: 550,
          startedAt: at + 1000,
          completedAt: at + 1500,
        },
      ])
      await manager.reimport('zcode')
      expect(await zcodeInput()).toBe(3500)

      // Reconnect custom sqlite file and drop the first default row to confirm clear + reimport.
      renameSync(offlineDb, extraDb)
      rmSync(defaultDb)
      createZcodeDb(defaultDb, [
        {
          id: '02-default',
          sessionId: 'sess-default-2',
          modelId: 'gpt-5.4',
          status: 'completed',
          input: 500,
          output: 50,
          providerTotal: 550,
          startedAt: at + 1000,
          completedAt: at + 1500,
        },
      ])
      await manager.reimport('zcode')
      expect(await zcodeInput()).toBe(2500)
    } finally {
      await manager.close()
    }
  })
})

describe('multi-instance forAgent readers (opencode, pi, grok)', () => {
  it('attributes pi~work and grok~work and opencode~work rows to their added agent IDs', async () => {
    const root = tempDir('kettu-multi-readers-')
    const ts = '2026-12-18T10:00:00.000Z'

    // Pi session JSONL
    const piDir = path.join(root, 'pi-work')
    const piSessDir = path.join(piDir, 'sessions', 'proj-1')
    mkdirSync(piSessDir, { recursive: true })
    writeFileSync(
      path.join(piSessDir, 'sess.jsonl'),
      [
        JSON.stringify({ type: 'session', id: 'pi-s1', cwd: '/repo/pi' }),
        JSON.stringify({
          type: 'message',
          id: 'pi-m1',
          timestamp: ts,
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            usage: { input: 500, output: 120, cacheRead: 100, cacheWrite: 0 },
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    const piWork = piReader.forAgent!('pi~work' as AgentId)
    const piScan = createScanContext(root, { PI_CODING_AGENT_DIR: piDir })
    await piWork.scan(piScan.ctx)
    expect(piScan.rows).toHaveLength(1)
    expect(piScan.rows[0]).toMatchObject({ agentId: 'pi~work', input: 500, output: 120 })

    // Grok session usage.json + meta.json
    const grokHome = path.join(root, 'grok-work')
    const grokSessDir = path.join(grokHome, 'sessions', 'g1')
    mkdirSync(grokSessDir, { recursive: true })
    writeFileSync(
      path.join(grokSessDir, 'meta.json'),
      JSON.stringify({ id: 'g1', workspacePaths: ['/repo/grok'], updatedAt: ts }),
      'utf8',
    )
    writeFileSync(
      path.join(grokSessDir, 'usage.json'),
      JSON.stringify({
        turns: [
          {
            turn: 1,
            timestamp: ts,
            model: 'grok-4',
            inputTokens: 600,
            outputTokens: 150,
            cachedReadTokens: 100,
          },
        ],
      }),
      'utf8',
    )
    const grokWork = grokReader.forAgent!('grok~work' as AgentId)
    const grokScan = createScanContext(root, { GROK_HOME: grokHome })
    await grokWork.scan(grokScan.ctx)
    expect(grokScan.rows).toHaveLength(1)
    expect(grokScan.rows[0]).toMatchObject({
      agentId: 'grok~work',
      input: 500,
      cacheRead: 100,
      output: 150,
    })

    // OpenCode SQLite DB
    const ocData = path.join(root, 'oc-data')
    const ocDbFile = path.join(ocData, 'opencode', 'opencode.db')
    mkdirSync(path.dirname(ocDbFile), { recursive: true })
    const ocDb = new DatabaseSync(ocDbFile)
    try {
      ocDb.exec(`
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_updated INTEGER NOT NULL);
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL,
          time_updated INTEGER NOT NULL,
          data TEXT NOT NULL
        );
      `)
      ocDb
        .prepare('INSERT INTO session (id, directory, time_updated) VALUES (?, ?, ?)')
        .run('oc-s1', '/repo/oc', Date.parse(ts))
      ocDb
        .prepare(
          'INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          'oc-m1',
          'oc-s1',
          Date.parse(ts),
          Date.parse(ts),
          JSON.stringify({
            role: 'assistant',
            modelID: 'gpt-5.4',
            time: { created: Date.parse(ts), completed: Date.parse(ts) },
            tokens: { input: 700, output: 180, reasoning: 40, cache: { read: 50, write: 0 } },
          }),
        )
    } finally {
      ocDb.close()
    }
    const ocWork = opencodeReader.forAgent!('opencode~work' as AgentId)
    const ocScan = createScanContext(root, { XDG_DATA_HOME: ocData })
    await ocWork.scan(ocScan.ctx)
    expect(ocScan.rows).toHaveLength(1)
    expect(ocScan.rows[0]).toMatchObject({
      agentId: 'opencode~work',
      input: 700,
      output: 180,
      reasoning: 40,
      cacheRead: 50,
    })
  })
})

describe('Antigravity fallback & custom/third-party paths', () => {
  function antigravityAccounts() {
    const home = tempDir()
    const work = { agentId: 'antigravity~work', home: path.join(home, 'work') } as const
    const old = { agentId: 'antigravity~old', home: path.join(home, 'old') } as const
    let added = [work, old]
    const at = '2026-12-18T11:00:00.000Z'
    const write = (dir: string, index: number, input: number, created = at) => {
      const sid = `11111111-2222-3333-4444-55555555555${index}`
      const brain = path.join(dir, '.gemini', 'antigravity-cli', 'brain')
      const logs = path.join(brain, sid, '.system_generated', 'logs')
      mkdirSync(logs, { recursive: true })
      const file = path.join(logs, 'transcript.jsonl')
      const step = {
        created_at: created,
        model: 'gemini-3-pro',
        input_tokens: input,
        output_tokens: 0,
      }
      writeFileSync(file, JSON.stringify(step) + '\n')
      // An incremental scan would skip the same-size replacement.
      utimesSync(file, new Date(at), new Date(at))
    }
    const readers = [antigravityReader]
    const store = new UsageStore({
      file: path.join(home, 'usage.db'),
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
      addedAgents: added.map((a) => a.agentId),
      platform: process.platform,
      home,
      env: async () => ({ [AGY_EXTRA_HOMES_ENV]: JSON.stringify(added) }),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })
    const inputs = async () => {
      const totals = await store.totals(0, Date.parse(at) + 86_400_000, manager.sources('computer'))
      return Object.fromEntries(totals.map((row) => [row.agentId, row.input]))
    }
    const removeOld = async () => {
      added = [work]
      await manager.syncAddedAgents([work.agentId], ['antigravity'])
    }
    return { home, work, old, at: Date.parse(at), write, store, manager, inputs, removeOld }
  }

  it('reimports current Antigravity accounts and keeps a removed account intact', async () => {
    const { home, work, old, write, store, manager, inputs, removeOld } = antigravityAccounts()
    write(home, 1, 100)
    write(work.home, 2, 200)
    write(old.home, 3, 300)
    try {
      await store.ready
      await manager.sync()
      await removeOld()
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 200, [old.agentId]: 300 })
      write(home, 1, 110)
      write(work.home, 2, 220)
      write(old.home, 3, 330)
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 110, [work.agentId]: 220, [old.agentId]: 300 })
    } finally {
      await manager.close()
    }
  })

  it.each([0, 100])(
    'counts removed Antigravity logs alongside %i tokens recorded for the default account',
    async (input) => {
      const { home, old, at, write, store, manager, inputs, removeOld } = antigravityAccounts()
      write(old.home, 3, 300)
      try {
        await store.ready
        if (input) {
          mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'brain'), { recursive: true })
          await store.write([
            {
              key: 'ob:main:turn-1:gemini-3-pro',
              source: 'kettu',
              agentId: 'antigravity',
              sessionId: 'main',
              project: null,
              model: 'gemini-3-pro',
              at,
              input,
              output: 0,
              reasoning: null,
              cacheRead: 0,
              cacheWrite: 0,
              cacheWrite1h: 0,
              turn: 1,
            },
          ])
        }
        await manager.sync()
        await removeOld()
        await manager.reimport('antigravity')
        expect(await inputs()).toEqual({
          ...(input ? { antigravity: input } : {}),
          [old.agentId]: 300,
        })
        const end = at + QUARTER_MS
        expect((await manager.total(at, end)).total).toBe(300 + input)
        const summary = await manager.summary([at, end], at, end, 'computer')
        expect(summary.agents).toContain(old.agentId)
      } finally {
        await manager.close()
      }
    },
  )

  it('reports added Antigravity logs in the shared reader status', async () => {
    const { work, old, at, write, store, manager, removeOld } = antigravityAccounts()
    write(work.home, 2, 200)
    const first = at - QUARTER_MS
    const last = at + QUARTER_MS
    write(old.home, 3, 300, new Date(first).toISOString())
    try {
      await store.ready
      await manager.sync()
      expect(manager.status().logs).toMatchObject([{ rows: 2, first, last }])
      await removeOld()
      await manager.reimport('antigravity')
      expect(manager.status().logs).toMatchObject([{ rows: 1, first: at, last }])
    } finally {
      await manager.close()
    }
  })

  const checkPermissions = process.platform !== 'win32' && process.getuid?.() !== 0
  it.each(['missing', 'file', ...(checkPermissions ? ['unreadable'] : [])])(
    'keeps both Antigravity logs when the external directory is %s',
    async (condition) => {
      const { home, work, write, store, manager, inputs } = antigravityAccounts()
      const disk = path.join(home, 'disk')
      const brain = path.join(disk, '.gemini', 'antigravity-cli', 'brain')
      const offline = path.join(home, 'offline')
      write(home, 1, 100)
      write(disk, 2, 300)
      write(work.home, 3, 200)
      const check = async (workInput: number) => {
        expect(await inputs()).toEqual({ antigravity: 400, [work.agentId]: workInput })
        const stats = await store.stats()
        expect(stats.find((row) => row.agentId === 'antigravity')).toMatchObject({ rows: 2 })
      }
      try {
        await store.ready
        await manager.setLogOptions([], { antigravity: [brain] })
        await manager.sync()
        await check(200)
        if (condition === 'unreadable') {
          chmodSync(brain, 0o000)
        } else {
          renameSync(brain, offline)
          if (condition === 'file') writeFileSync(brain, 'offline')
        }
        write(work.home, 3, 220)
        await manager.reimport('antigravity')
        await check(220)
        if (condition === 'unreadable') {
          chmodSync(brain, 0o700)
        } else {
          if (condition === 'file') rmSync(brain)
          renameSync(offline, brain)
        }
        await manager.sync()
        await check(220)
      } finally {
        if (condition === 'unreadable') chmodSync(brain, 0o700)
        await manager.close()
      }
    },
  )

  it('keeps offline Antigravity accounts while refreshing readable directories', async () => {
    const { home, work, old, write, store, manager, inputs } = antigravityAccounts()
    write(home, 1, 100)
    write(work.home, 2, 200)
    write(old.home, 3, 300)
    try {
      await store.ready
      await manager.sync()
      renameSync(work.home, path.join(home, 'offline'))
      write(home, 1, 110)
      write(old.home, 3, 330)
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 110, [work.agentId]: 200, [old.agentId]: 330 })

      renameSync(path.join(home, '.gemini'), path.join(home, 'default-offline'))
      renameSync(path.join(home, 'offline'), work.home)
      write(work.home, 2, 220)
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 110, [work.agentId]: 220, [old.agentId]: 330 })

      renameSync(work.home, path.join(home, 'offline'))
      renameSync(old.home, path.join(home, 'another-offline'))
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 110, [work.agentId]: 220, [old.agentId]: 330 })
    } finally {
      await manager.close()
    }
  })

  // What Kettu recorded of a session `write` gives the conversation of, by the same index.
  const recorded = (agentId: AgentId, index: number, input: number, more = {}): UsageRow => ({
    key: `ob:app-${index}:turn:gemini-3-pro`,
    source: 'kettu',
    agentId,
    sessionId: `11111111-2222-3333-4444-55555555555${index}`,
    project: null,
    model: 'gemini-3-pro',
    at: Date.parse('2026-12-18T11:05:00.000Z'),
    input,
    output: 0,
    reasoning: null,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    turn: 1,
    ...more,
  })
  const forget = (dir: string, index: number) =>
    rmSync(
      path.join(
        dir,
        '.gemini/antigravity-cli/brain',
        `11111111-2222-3333-4444-55555555555${index}`,
      ),
      { recursive: true },
    )

  it("counts Kettu's record of an Antigravity session while its conversation is gone", async () => {
    const { home, work, write, store, manager, inputs } = antigravityAccounts()
    write(home, 1, 100)
    write(work.home, 2, 200)
    write(work.home, 3, 300)
    try {
      await store.ready
      await store.write([recorded(work.agentId, 2, 190), recorded(work.agentId, 3, 290)])
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 500 })

      forget(work.home, 3)
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 200 + 290 })
      await store.write([recorded(work.agentId, 3, 40, { key: 'ob:app-3:next:gemini-3-pro' })])
      await manager.sync()
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 200 + 290 + 40 })

      write(work.home, 3, 300)
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 500 })
    } finally {
      await manager.close()
    }
  })

  it('counts Antigravity accounts and subagents no conversation is left of', async () => {
    const { home, work, old, write, store, manager, inputs, removeOld } = antigravityAccounts()
    write(home, 1, 100)
    write(old.home, 3, 300)
    const child = { key: `ob-sub:${work.agentId}:11111111-2222-3333-4444-555555555555:0`, turn: 0 }
    try {
      await store.ready
      await store.write([
        recorded(work.agentId, 2, 190),
        recorded(work.agentId, 5, 7, { ...child, model: '' }),
        recorded(old.agentId, 3, 290),
        recorded(old.agentId, 4, 390),
      ])
      await manager.sync()
      const all = { antigravity: 100, [work.agentId]: 197, [old.agentId]: 300 + 390 }
      expect(await inputs()).toEqual(all)
      await removeOld()
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual(all)
      // A subagent's step is read again: its model may only be known then, and it may have grown.
      const day = Date.parse('2026-12-18T00:00:00.000Z')
      for (const input of [7, 12]) {
        const model = 'gemini-3-flash'
        await store.write([recorded(work.agentId, 5, input, { ...child, model })])
        await manager.sync()
        expect(await inputs()).toEqual({ ...all, [work.agentId]: 190 + input })
        const { models } = await manager.summary([], day, day + 86_400_000, 'computer')
        expect(models.find((row) => row.model === model)).toMatchObject({ input })
      }

      await manager.clearRecord()
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 100, [old.agentId]: 300 })
    } finally {
      await manager.close()
    }
  })

  it('counts an Antigravity session once when another account has its conversation', async () => {
    const { work, old, store, manager, inputs, removeOld } = antigravityAccounts()
    const id = 'aaaaaaaa-2222-3333-4444-555555555555'
    const logs = path.join(work.home, '.gemini/antigravity-cli/brain', id, '.system_generated/logs')
    mkdirSync(logs, { recursive: true })
    const step = {
      created_at: '2026-12-18T11:00:00.000Z',
      model: 'gemini-3-pro',
      input_tokens: 200,
    }
    writeFileSync(path.join(logs, 'transcript.jsonl'), JSON.stringify(step) + '\n')
    try {
      await store.ready
      const inLog = { sessionId: id.toUpperCase() }
      await store.write([
        recorded(old.agentId, 2, 190, inLog),
        // Antigravity logs what Kettu asks for itself as well.
        recorded(old.agentId, 2, 5, { ...inLog, key: 'ob:kettu:task-1:gemini-3-pro', turn: 0 }),
      ])
      await manager.sync()
      expect(await inputs()).toEqual({ [work.agentId]: 200 })
      await removeOld()
      await manager.sync()
      expect(await inputs()).toEqual({ [work.agentId]: 200 })
      expect(manager.sources('computer')).toMatchObject({ [old.agentId]: 'kettu' })
    } finally {
      await manager.close()
    }
  })

  it("goes back to Kettu's record when no Antigravity conversation is left", async () => {
    const { home, work, write, store, manager, inputs } = antigravityAccounts()
    mkdirSync(path.join(home, '.gemini/antigravity-cli/brain'), { recursive: true })
    write(work.home, 2, 200)
    try {
      await store.ready
      await store.write([recorded('antigravity', 1, 90), recorded(work.agentId, 2, 190)])
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 90, [work.agentId]: 200 })
      expect(manager.sources('computer')).toMatchObject({ [work.agentId]: 'log' })

      // The default account's folder is offline, so importing again leaves its rows alone.
      renameSync(path.join(home, '.gemini'), path.join(home, 'offline'))
      forget(work.home, 2)
      await manager.reimport('antigravity')
      expect(await inputs()).toEqual({ antigravity: 90, [work.agentId]: 190 })
      expect(manager.sources('computer')).toMatchObject({ [work.agentId]: 'kettu' })
    } finally {
      await manager.close()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'preserves Antigravity history when an account directory denies access',
    async () => {
      const { home, work, write, store, manager, inputs } = antigravityAccounts()
      write(home, 1, 100)
      write(work.home, 2, 200)
      const brain = path.join(work.home, '.gemini', 'antigravity-cli', 'brain')
      try {
        await store.ready
        await manager.sync()
        chmodSync(brain, 0o000)
        write(home, 1, 110)
        await manager.reimport('antigravity')
        expect(await inputs()).toEqual({ antigravity: 110, [work.agentId]: 200 })
      } finally {
        chmodSync(brain, 0o700)
        await manager.close()
      }
    },
  )

  it('keeps external Antigravity history visible when normal sync runs with all directories offline', async () => {
    const { home, work, old, at, write, store, manager, inputs } = antigravityAccounts()
    write(home, 1, 100)
    write(work.home, 2, 200)
    write(old.home, 3, 300)
    const defaultGemini = path.join(home, '.gemini')
    const defaultOffline = path.join(home, 'default-offline')
    const workOffline = path.join(home, 'work-offline')
    const oldOffline = path.join(home, 'old-offline')
    try {
      await store.ready
      // Add a Kettu-recorded row so falling back from 'log' to 'kettu' would visibly change totals.
      await store.write([
        {
          key: 'ob:main:turn-1:gemini-3-pro',
          source: 'kettu',
          agentId: 'antigravity',
          sessionId: '11111111-2222-3333-4444-555555555551',
          project: null,
          model: 'gemini-3-pro',
          at,
          input: 50,
          output: 0,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])
      await manager.sync()
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 200, [old.agentId]: 300 })
      expect(manager.status().logs[0]).toMatchObject({ found: true, rows: 3, error: null })

      renameSync(defaultGemini, defaultOffline)
      renameSync(work.home, workOffline)
      renameSync(old.home, oldOffline)

      await manager.reimport('antigravity')
      await manager.sync()

      expect(manager.status().logs[0]).toMatchObject({ found: null, rows: 3, error: null })
      expect(manager.sources('computer')).toMatchObject({
        antigravity: 'log',
        [work.agentId]: 'log',
        [old.agentId]: 'log',
      })
      expect(await inputs()).toEqual({ antigravity: 100, [work.agentId]: 200, [old.agentId]: 300 })
      expect((await manager.total(at, at + QUARTER_MS)).total).toBe(600)

      renameSync(defaultOffline, defaultGemini)
      renameSync(workOffline, work.home)
      renameSync(oldOffline, old.home)
      await manager.sync()
      expect(manager.status().logs[0]).toMatchObject({ found: true, rows: 3, error: null })
    } finally {
      await manager.close()
    }
  })

  function openAntigravityHost(options: {
    dbFile: string
    home: string
    platform: Platform
    realpath?: RealpathFn
  }) {
    const readers = [antigravityReader]
    const store = new UsageStore({
      file: options.dbFile,
      createWorker: (file) => inUsageWorker(file, readers, options.realpath),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: options.platform,
      home: options.home,
      ...(options.realpath ? { realpath: options.realpath } : {}),
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })
    const inputs = async (atMs: number) => {
      const totals = await store.totals(0, atMs + 86_400_000, manager.sources('computer'))
      return Object.fromEntries(totals.map((row) => [row.agentId, row.input]))
    }
    return { store, manager, inputs }
  }

  function writeFixedTranscript(dir: string, index: number, input: number, atIso: string): string {
    const sid = `11111111-2222-3333-4444-55555555555${index}`
    const logs = path.join(
      dir,
      '.gemini',
      'antigravity-cli',
      'brain',
      sid,
      '.system_generated',
      'logs',
    )
    mkdirSync(logs, { recursive: true })
    const file = path.join(logs, 'transcript.jsonl')
    writeFileSync(
      file,
      JSON.stringify({
        created_at: atIso,
        model: 'gemini-3-pro',
        input_tokens: input,
        output_tokens: 0,
      }) + '\n',
    )
    utimesSync(file, new Date(atIso), new Date(atIso))
    return file
  }

  it.skipIf(process.platform === 'win32')(
    'reimports Antigravity accounts when stored cursors use a symlink alias',
    async () => {
      const root = tempDir()
      const realHome = path.join(root, 'real-home')
      const aliasHome = path.join(root, 'alias-home')
      const dbFile = path.join(root, 'usage.db')
      const atIso = '2026-12-18T11:00:00.000Z'
      const atMs = Date.parse(atIso)
      mkdirSync(realHome, { recursive: true })
      symlinkSync(realHome, aliasHome, 'dir')
      writeFixedTranscript(realHome, 1, 100, atIso)

      const first = openAntigravityHost({ dbFile, home: aliasHome, platform: process.platform })
      try {
        await first.store.ready
        await first.manager.sync()
        expect(await first.inputs(atMs)).toEqual({ antigravity: 100 })
      } finally {
        await first.manager.close()
      }

      // Import a second session under the canonical path; then update it in-place with the same
      // size and mtime so only a full account clear during reimport will pick up the change.
      writeFixedTranscript(realHome, 2, 200, atIso)
      const second = openAntigravityHost({ dbFile, home: realHome, platform: process.platform })
      try {
        await second.store.ready
        await second.manager.sync()
        expect(await second.inputs(atMs)).toEqual({ antigravity: 300 })

        writeFixedTranscript(realHome, 1, 110, atIso)
        writeFixedTranscript(realHome, 2, 220, atIso)
        await second.manager.reimport('antigravity')
        expect(await second.inputs(atMs)).toEqual({ antigravity: 330 })
      } finally {
        await second.manager.close()
      }

      const raw = new DatabaseSync(dbFile, { readOnly: true })
      try {
        const ids = (raw.prepare('SELECT id FROM cursors').all() as { id: string }[]).map(
          (row) => row.id,
        )
        expect(ids.some((id) => id.startsWith(aliasHome))).toBe(false)
      } finally {
        raw.close()
      }
    },
  )

  it.skipIf(process.platform === 'win32')(
    'reimports Antigravity accounts on macOS when realpath resolves case variants to the same file',
    async () => {
      const home = realpathSync(tempDir())
      const dbFile = path.join(home, 'usage.db')
      const atIso = '2026-12-18T11:00:00.000Z'
      const atMs = Date.parse(atIso)
      const file1 = writeFixedTranscript(home, 1, 100, atIso)
      writeFixedTranscript(home, 2, 200, atIso)

      const lowerBrain = path.join(home, '.gemini', 'antigravity-cli', 'brain')
      const casedBrain = path.join(home, '.Gemini', 'Antigravity-CLI', 'Brain')
      // Simulate a case-insensitive volume where both spellings resolve to the same on-disk path.
      const caseInsensitiveRealpath: RealpathFn = async (value) => {
        if (value === casedBrain || value.startsWith(`${casedBrain}/`)) {
          return fsRealpath(`${lowerBrain}${value.slice(casedBrain.length)}`)
        }
        return fsRealpath(value)
      }

      const first = openAntigravityHost({
        dbFile,
        home,
        platform: 'darwin',
        realpath: caseInsensitiveRealpath,
      })
      try {
        await first.store.ready
        await first.manager.sync()
        expect(await first.inputs(atMs)).toEqual({ antigravity: 300 })
      } finally {
        await first.manager.close()
      }

      const cased = `${casedBrain}${file1.slice(lowerBrain.length)}`
      expect(cased).not.toBe(file1)
      const raw = new DatabaseSync(dbFile)
      try {
        const updated = raw.prepare('UPDATE cursors SET id = ? WHERE id = ?').run(cased, file1)
        expect(updated.changes).toBe(1)
      } finally {
        raw.close()
      }

      // Lowering session 2 with the same size and mtime requires the account to be cleared.
      writeFixedTranscript(home, 1, 110, atIso)
      writeFixedTranscript(home, 2, 150, atIso)

      const second = openAntigravityHost({
        dbFile,
        home,
        platform: 'darwin',
        realpath: caseInsensitiveRealpath,
      })
      try {
        await second.store.ready
        await second.manager.reimport('antigravity')
        expect(await second.inputs(atMs)).toEqual({ antigravity: 260 })
      } finally {
        await second.manager.close()
      }

      const rawAfter = new DatabaseSync(dbFile, { readOnly: true })
      try {
        const ids = (rawAfter.prepare('SELECT id FROM cursors').all() as { id: string }[]).map(
          (row) => row.id,
        )
        expect(ids).not.toContain(cased)
      } finally {
        rawAfter.close()
      }

      // A cursor outside the readable directory (even with a matching prefix) must still block clearing.
      const outside = file1.replace(
        '.gemini/antigravity-cli/brain',
        '.gemini/antigravity-cli/brain-other',
      )
      const rawCheck = new DatabaseSync(dbFile)
      try {
        const inserted = rawCheck
          .prepare(
            'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) SELECT ?, agent_id, size, mtime_ns, offset, tail, state, seen_at FROM cursors WHERE id = ?',
          )
          .run(outside, file1)
        expect(inserted.changes).toBe(1)
      } finally {
        rawCheck.close()
      }

      writeFixedTranscript(home, 1, 105, atIso)
      writeFixedTranscript(home, 2, 140, atIso)

      const third = openAntigravityHost({
        dbFile,
        home,
        platform: 'darwin',
        realpath: caseInsensitiveRealpath,
      })
      try {
        await third.store.ready
        await third.manager.reimport('antigravity')
        expect(await third.inputs(atMs)).toEqual({ antigravity: 260 })
      } finally {
        await third.manager.close()
      }

      const rawOutside = new DatabaseSync(dbFile, { readOnly: true })
      try {
        const ids = (rawOutside.prepare('SELECT id FROM cursors').all() as { id: string }[]).map(
          (row) => row.id,
        )
        expect(ids).toContain(outside)
      } finally {
        rawOutside.close()
      }
    },
  )

  it.skipIf(process.platform === 'win32')(
    'keeps Antigravity history on macOS when a distinct case-only sibling directory is offline',
    async () => {
      const root = realpathSync(tempDir())
      const upper = path.join(root, 'Work')
      const lower = path.join(root, 'work')
      const offline = path.join(root, 'Work-offline')
      const dbFile = path.join(root, 'usage.db')
      const atIso = '2026-12-18T11:00:00.000Z'
      const atMs = Date.parse(atIso)

      // Import from the uppercase root first, then move it offline so the test works regardless of
      // whether the host filesystem is case-sensitive.
      const upperFile = writeFixedTranscript(upper, 2, 300, atIso)
      const first = openAntigravityHost({ dbFile, home: upper, platform: 'darwin' })
      try {
        await first.store.ready
        await first.manager.sync()
        expect(await first.inputs(atMs)).toEqual({ antigravity: 300 })
      } finally {
        await first.manager.close()
      }

      renameSync(upper, offline)
      writeFixedTranscript(lower, 1, 200, atIso)

      // Simulate a case-sensitive macOS volume where offline `Work` does not resolve to `work`.
      const caseSensitiveRealpath: RealpathFn = async (value) => {
        if (value === upper || value.startsWith(`${upper}/`)) {
          const error = new Error(`ENOENT: ${value}`) as NodeJS.ErrnoException
          error.code = 'ENOENT'
          throw error
        }
        return fsRealpath(value)
      }

      const second = openAntigravityHost({
        dbFile,
        home: lower,
        platform: 'darwin',
        realpath: caseSensitiveRealpath,
      })
      try {
        await second.store.ready
        await second.manager.sync()
        expect(await second.inputs(atMs)).toEqual({ antigravity: 500 })

        // Lower session 1 with the same size and mtime; clearing would lose `Work` and drop to 150.
        writeFixedTranscript(lower, 1, 150, atIso)
        await second.manager.reimport('antigravity')
        expect(await second.inputs(atMs)).toEqual({ antigravity: 500 })
      } finally {
        await second.manager.close()
      }

      const raw = new DatabaseSync(dbFile, { readOnly: true })
      try {
        const ids = (raw.prepare('SELECT id FROM cursors').all() as { id: string }[]).map(
          (row) => row.id,
        )
        expect(ids).toContain(upperFile)
      } finally {
        raw.close()
      }
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps Antigravity history when one transcript file denies read access and clears once deleted',
    async () => {
      const home = realpathSync(tempDir())
      const dbFile = path.join(home, 'usage.db')
      const atIso = '2026-12-18T11:00:00.000Z'
      const atMs = Date.parse(atIso)
      writeFixedTranscript(home, 1, 100, atIso)
      const blockedFile = writeFixedTranscript(home, 2, 200, atIso)

      const host = openAntigravityHost({ dbFile, home, platform: process.platform })
      try {
        await host.store.ready
        await host.manager.sync()
        expect(await host.inputs(atMs)).toEqual({ antigravity: 300 })

        chmodSync(blockedFile, 0o000)
        // Same-size, same-mtime growth on session 1 proves a cursor-ignoring rescan ran.
        writeFixedTranscript(home, 1, 150, atIso)
        await host.manager.reimport('antigravity')
        expect(await host.inputs(atMs)).toEqual({ antigravity: 350 })

        chmodSync(blockedFile, 0o600)
        rmSync(blockedFile)
        writeFixedTranscript(home, 1, 120, atIso)
        await host.manager.reimport('antigravity')
        expect(await host.inputs(atMs)).toEqual({ antigravity: 120 })
      } finally {
        try {
          chmodSync(blockedFile, 0o600)
        } catch {
          // Already removed in the deletion phase.
        }
        await host.manager.close()
      }
    },
  )

  it('falls back to transcript.jsonl when session .db exists with zero usage rows and scans T3 Code paths', async () => {
    const root = tempDir('kettu-agy-fallback-')
    const sid = '11111111-2222-3333-4444-555555555555'
    const productRoot = path.join(
      root,
      '.t3',
      'userdata',
      'providers',
      'antigravity',
      'default',
      'antigravity-acp',
    )
    const convDir = path.join(productRoot, 'conversations')
    const logDir = path.join(productRoot, 'brain', sid, '.system_generated', 'logs')
    mkdirSync(convDir, { recursive: true })
    mkdirSync(logDir, { recursive: true })

    // Create an empty valid SQLite file (e.g. schema created before usage rows flushed).
    const emptyDb = new DatabaseSync(path.join(convDir, `${sid}.db`))
    try {
      emptyDb.exec(
        'CREATE TABLE trajectory_steps (step_index INTEGER PRIMARY KEY, step_proto BLOB);',
      )
    } finally {
      emptyDb.close()
    }

    // Write transcript.jsonl containing actual usage.
    writeFileSync(
      path.join(logDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        created_at: '2026-12-18T11:00:00.000Z',
        model: 'gemini-3-pro',
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_tokens: 400,
      }) + '\n',
      'utf8',
    )

    const { ctx, rows } = createScanContext(root)
    await antigravityReader.scan(ctx)

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      agentId: 'antigravity',
      sessionId: sid,
      model: 'gemini-3-pro',
      input: 1200,
      output: 300,
      cacheRead: 400,
    })
  })

  it('persists line index and model context across incremental transcript.jsonl scans without overwriting earlier rows (#7755)', async () => {
    const root = tempDir('kettu-agy-transcript-inc-')
    const sid = '22222222-3333-4444-5555-666666666666'
    const logDir = path.join(
      root,
      '.gemini',
      'antigravity-cli',
      'brain',
      sid,
      '.system_generated',
      'logs',
    )
    mkdirSync(logDir, { recursive: true })
    const transcriptFile = path.join(logDir, 'transcript.jsonl')
    const dbFile = path.join(root, 'state', 'usage.db')

    const db = UsageDb.open(dbFile, () => {})
    const controller = new AbortController()
    let commits = 0
    const ctx: ScanContext = {
      platform: process.platform,
      home: root,
      env: {},
      signal: controller.signal,
      cursor: (id) => db.cursor(id),
      commit: (batch, cursor) => {
        commits++
        db.write(batch, cursor)
      },
      plan: () => {},
      done: () => {},
      log: () => {},
    }

    const readStoredRows = () => {
      const raw = new DatabaseSync(dbFile, { readOnly: true })
      try {
        return raw
          .prepare('SELECT key, model, input, output FROM usage ORDER BY key ASC')
          .all() as { key: string; model: string; input: number; output: number }[]
      } finally {
        raw.close()
      }
    }

    try {
      // Scan 1: two usage lines without step_index establish lineIndex=2 and model='gemini-3-pro'.
      writeFileSync(
        transcriptFile,
        [
          JSON.stringify({
            created_at: '2026-12-19T10:00:00.000Z',
            model: 'gemini-3-pro',
            input_tokens: 1000,
            output_tokens: 200,
          }),
          JSON.stringify({
            created_at: '2026-12-19T10:01:00.000Z',
            model: 'gemini-3-pro',
            input_tokens: 1500,
            output_tokens: 300,
          }),
        ].join('\n') + '\n',
        'utf8',
      )
      await antigravityReader.scan(ctx)

      expect(readStoredRows()).toEqual([
        { key: `antigravity:${sid}:0`, model: 'gemini-3-pro', input: 1000, output: 200 },
        { key: `antigravity:${sid}:1`, model: 'gemini-3-pro', input: 1500, output: 300 },
      ])
      expect(JSON.parse(db.cursor(transcriptFile)?.state ?? 'null')).toEqual({
        v: 1,
        nextLineIndex: 2,
        lastResolvedModel: 'gemini-3-pro',
        hasUnresolved: false,
      })

      // Scan 2: appending a non-usage line must advance offset without losing lineIndex or model.
      appendFileSync(
        transcriptFile,
        JSON.stringify({ type: 'USER_INPUT', text: 'next turn' }) + '\n',
        'utf8',
      )
      await antigravityReader.scan(ctx)
      expect(readStoredRows()).toHaveLength(2)
      expect(JSON.parse(db.cursor(transcriptFile)?.state ?? 'null')).toEqual({
        v: 1,
        nextLineIndex: 2,
        lastResolvedModel: 'gemini-3-pro',
        hasUnresolved: false,
      })

      // Scan 3: append two larger turns without step_index and with missing / placeholder models.
      // Line index must continue at 2 and 3 (never colliding with 0 and 1) and inherit gemini-3-pro.
      appendFileSync(
        transcriptFile,
        [
          JSON.stringify({
            created_at: '2026-12-19T10:02:00.000Z',
            input_tokens: 2000,
            output_tokens: 500,
          }),
          JSON.stringify({
            created_at: '2026-12-19T10:03:00.000Z',
            model: 'MODEL_PLACEHOLDER_M99',
            input_tokens: 2500,
            output_tokens: 600,
          }),
        ].join('\n') + '\n',
        'utf8',
      )
      await antigravityReader.scan(ctx)

      const storedAfterScan3 = readStoredRows()
      expect(storedAfterScan3).toEqual([
        { key: `antigravity:${sid}:0`, model: 'gemini-3-pro', input: 1000, output: 200 },
        { key: `antigravity:${sid}:1`, model: 'gemini-3-pro', input: 1500, output: 300 },
        { key: `antigravity:${sid}:2`, model: 'gemini-3-pro', input: 2000, output: 500 },
        { key: `antigravity:${sid}:3`, model: 'gemini-3-pro', input: 2500, output: 600 },
      ])
      for (const row of storedAfterScan3) {
        const priced = estimateRowCost({
          model: row.model,
          input: row.input,
          output: row.output,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
        })
        expect(priced.costUsd).toBeGreaterThan(0)
      }

      // Scan 4 & 5: mid-session model switch updates persisted model context for subsequent lines.
      appendFileSync(
        transcriptFile,
        JSON.stringify({
          created_at: '2026-12-19T10:04:00.000Z',
          model: 'claude-sonnet-4-6',
          input_tokens: 900,
          output_tokens: 180,
        }) + '\n',
        'utf8',
      )
      await antigravityReader.scan(ctx)

      appendFileSync(
        transcriptFile,
        JSON.stringify({
          created_at: '2026-12-19T10:05:00.000Z',
          model: '',
          input_tokens: 1100,
          output_tokens: 210,
        }) + '\n',
        'utf8',
      )
      await antigravityReader.scan(ctx)

      expect(readStoredRows().slice(-2)).toEqual([
        { key: `antigravity:${sid}:4`, model: 'claude-sonnet-4-6', input: 900, output: 180 },
        { key: `antigravity:${sid}:5`, model: 'claude-sonnet-4-6', input: 1100, output: 210 },
      ])

      // Scan 6: unchanged file is skipped without extra commits.
      const commitsBefore = commits
      await antigravityReader.scan(ctx)
      expect(commits).toBe(commitsBefore)
    } finally {
      db.close()
    }
  })

  it('resets transcript.jsonl line index and model context on truncation or rewrite and backfills initially unresolved models (#7755)', async () => {
    const root = tempDir('kettu-agy-transcript-reset-')
    const sid = '33333333-4444-5555-6666-777777777777'
    const logDir = path.join(
      root,
      '.gemini',
      'antigravity-cli',
      'brain',
      sid,
      '.system_generated',
      'logs',
    )
    mkdirSync(logDir, { recursive: true })
    const transcriptFile = path.join(logDir, 'transcript.jsonl')
    const { ctx, rows, cursors } = createScanContext(root)

    // Initial file with 3 turns attributed to gemini-3-pro.
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ model: 'gemini-3-pro', input_tokens: 100, output_tokens: 20 }),
        JSON.stringify({ model: 'gemini-3-pro', input_tokens: 200, output_tokens: 30 }),
        JSON.stringify({ model: 'gemini-3-pro', input_tokens: 300, output_tokens: 40 }),
      ].join('\n') + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${sid}:0`, 'gemini-3-pro'],
      [`antigravity:${sid}:1`, 'gemini-3-pro'],
      [`antigravity:${sid}:2`, 'gemini-3-pro'],
    ])

    // Truncate to a shorter file whose first line omits model: must reset lineIndex=0 and NOT leak gemini-3-pro.
    rows.length = 0
    writeFileSync(
      transcriptFile,
      JSON.stringify({ input_tokens: 400, output_tokens: 90 }) + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model, r.input, r.output])).toEqual([
      [`antigravity:${sid}:0`, '', 400, 90],
    ])
    expect(JSON.parse(cursors.get(transcriptFile)?.state ?? 'null')).toEqual({
      v: 1,
      nextLineIndex: 1,
      lastResolvedModel: null,
      hasUnresolved: true,
    })

    // Appending a resolved model line backfills the earlier unresolved row from offset 0.
    rows.length = 0
    appendFileSync(
      transcriptFile,
      JSON.stringify({ model: 'claude-sonnet-4-6', input_tokens: 500, output_tokens: 120 }) + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model, r.input, r.output])).toEqual([
      [`antigravity:${sid}:0`, 'claude-sonnet-4-6', 400, 90],
      [`antigravity:${sid}:1`, 'claude-sonnet-4-6', 500, 120],
    ])
    expect(JSON.parse(cursors.get(transcriptFile)?.state ?? 'null')).toEqual({
      v: 1,
      nextLineIndex: 2,
      lastResolvedModel: 'claude-sonnet-4-6',
      hasUnresolved: false,
    })

    // Rotate/rewrite to a LARGER file with different prefix bytes (tailHash mismatch, not shorter size):
    // must reset lineIndex=0 and clear stale claude-sonnet-4-6 context.
    rows.length = 0
    writeFileSync(
      transcriptFile,
      JSON.stringify({
        note: 'rotated-transcript-larger-than-previous-cursor-offset-' + 'x'.repeat(200),
        input_tokens: 700,
        output_tokens: 140,
      }) + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model, r.input, r.output])).toEqual([
      [`antigravity:${sid}:0`, '', 700, 140],
    ])
    expect(JSON.parse(cursors.get(transcriptFile)?.state ?? 'null')).toEqual({
      v: 1,
      nextLineIndex: 1,
      lastResolvedModel: null,
      hasUnresolved: true,
    })

    // Rotate/rewrite again to an even larger file with a new model, then append an incremental placeholder line.
    rows.length = 0
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          note: 'fresh-rotated-session-' + 'y'.repeat(260),
          model: 'gemini-3-flash',
          input_tokens: 800,
          output_tokens: 160,
        }),
        JSON.stringify({
          input_tokens: 850,
          output_tokens: 170,
        }),
      ].join('\n') + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${sid}:0`, 'gemini-3-flash'],
      [`antigravity:${sid}:1`, 'gemini-3-flash'],
    ])

    rows.length = 0
    appendFileSync(
      transcriptFile,
      JSON.stringify({ model: 'MODEL_PLACEHOLDER_M99', input_tokens: 900, output_tokens: 190 }) +
        '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([[`antigravity:${sid}:2`, 'gemini-3-flash']])
  })

  it('recovers safely from legacy transcript.jsonl cursors without state and avoids mixed step_index collisions (#7755)', async () => {
    const root = tempDir('kettu-agy-transcript-legacy-')
    const sid = '44444444-5555-6666-7777-888888888888'
    const logDir = path.join(
      root,
      '.gemini',
      'antigravity-cli',
      'brain',
      sid,
      '.system_generated',
      'logs',
    )
    mkdirSync(logDir, { recursive: true })
    const transcriptFile = path.join(logDir, 'transcript.jsonl')
    const { ctx, rows, cursors } = createScanContext(root)

    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ model: 'gemini-3-pro', input_tokens: 100, output_tokens: 20 }),
        JSON.stringify({ model: 'gemini-3-pro', input_tokens: 200, output_tokens: 30 }),
      ].join('\n') + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    const saved = cursors.get(transcriptFile)!
    expect(saved.offset).toBeGreaterThan(0)

    // Simulate a legacy cursor persisted with state: null before this fix.
    cursors.set(transcriptFile, { ...saved, state: null })
    rows.length = 0
    await antigravityReader.scan(ctx)
    // Unchanged file with legacy state: null rescans once to populate cursor.state.
    expect(rows).toHaveLength(2)
    expect(JSON.parse(cursors.get(transcriptFile)?.state ?? 'null')).toEqual({
      v: 1,
      nextLineIndex: 2,
      lastResolvedModel: 'gemini-3-pro',
      hasUnresolved: false,
    })

    // Simulate legacy state: null followed by an incremental append with no step_index or model.
    cursors.set(transcriptFile, { ...cursors.get(transcriptFile)!, state: null })
    rows.length = 0
    appendFileSync(
      transcriptFile,
      JSON.stringify({ input_tokens: 300, output_tokens: 45 }) + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${sid}:0`, 'gemini-3-pro'],
      [`antigravity:${sid}:1`, 'gemini-3-pro'],
      [`antigravity:${sid}:2`, 'gemini-3-pro'],
    ])

    // Mixed explicit step_index followed by an incremental line without step_index must not collide.
    const sidMixed = '55555555-6666-7777-8888-999999999999'
    const mixedLogDir = path.join(
      root,
      '.gemini',
      'antigravity-cli',
      'brain',
      sidMixed,
      '.system_generated',
      'logs',
    )
    mkdirSync(mixedLogDir, { recursive: true })
    const mixedFile = path.join(mixedLogDir, 'transcript.jsonl')
    writeFileSync(
      mixedFile,
      JSON.stringify({
        step_index: 1,
        model: 'gemini-3-pro',
        input_tokens: 150,
        output_tokens: 25,
      }) + '\n',
      'utf8',
    )
    rows.length = 0
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${sidMixed}:1`, 'gemini-3-pro'],
    ])

    rows.length = 0
    appendFileSync(
      mixedFile,
      JSON.stringify({ input_tokens: 250, output_tokens: 35 }) + '\n',
      'utf8',
    )
    await antigravityReader.scan(ctx)
    expect(rows.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${sidMixed}:2`, 'gemini-3-pro'],
    ])
  })
})

describe('UsageManager per-agent log toggle (#3392) and custom log paths (#3314)', () => {
  it('disables scanning for agents in disabledLogAgents and scans customLogPaths', async () => {
    const root = tempDir('kettu-usage-opts-')
    const home = path.join(root, 'home')
    const customClaudeDir = path.join(root, 'custom-claude-projects')
    const ts = '2026-12-18T15:00:00.000Z'

    const projDir = path.join(customClaudeDir, 'extra-proj')
    mkdirSync(projDir, { recursive: true })
    writeFileSync(
      path.join(projDir, 'sess-custom.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        sessionId: 'sess-custom',
        cwd: '/repo/custom',
        message: {
          id: 'msg_custom_1',
          model: 'claude-sonnet-4-6',
          stop_reason: 'end_turn',
          usage: { input_tokens: 900, output: 100 },
        },
      }) + '\n',
      'utf8',
    )

    const readers = [claudeReader]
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
      disabledLogAgents: ['claude-code'],
      customLogPaths: { 'claude-code': [customClaudeDir] },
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
      await manager.sync()

      // Disabled agent falls back to 'kettu' source and is marked disabled in status.
      expect(manager.sources('computer')['claude-code']).toBe('kettu')
      expect(manager.status().logs.find((l) => l.agentId === 'claude-code')?.disabled).toBe(true)

      // Re-enable claude-code scanning via setLogOptions and verify customLogPaths are scanned.
      await manager.setLogOptions([], { 'claude-code': [customClaudeDir] })

      expect(manager.sources('computer')['claude-code']).toBe('log')
      const logStatus = manager.status().logs.find((l) => l.agentId === 'claude-code')
      expect(logStatus?.disabled).toBeFalsy()
      expect(logStatus?.rows).toBe(1)
    } finally {
      await manager.close()
      await store.close()
    }
  })
})
