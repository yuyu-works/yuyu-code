import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentId } from '@shared/thread'
import { inUsageWorker } from '../testing/usage-worker'
import { UsageDb } from './db'
import { UsageManager } from './manager'
import type { LogReader, UsageRow } from './model'
import { devecoReader } from './readers/deveco'
import { kiloReader } from './readers/kilo'
import { opencodeReader } from './readers/opencode'
import { piReader } from './readers/pi'
import { recordRows } from './record'
import { UsageStore } from './store'

const T0 = Date.parse('2026-12-20T08:00:00.000Z')
const DAY = Date.UTC(2026, 11, 20)
const NEXT_DAY = DAY + 86_400_000

let dir: string
let db: UsageDb
const extraDirs: string[] = []

function makeTempDir(prefix = 'kettu-unlogged-e2e-'): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), prefix))
  extraDirs.push(folder)
  return folder
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-unlogged-'))
  db = UsageDb.open(path.join(dir, 'usage.db'), () => {})
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
  for (const folder of extraDirs.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const row = (
  key: string,
  sessionId: string,
  input: number,
  agentId: AgentId = 'codex',
): UsageRow => ({
  key,
  source: key.startsWith('ob:') ? 'kettu' : 'log',
  agentId,
  sessionId,
  project: '/p',
  model: 'gpt-5.4',
  at: T0,
  input,
  output: 0,
  reasoning: null,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  turn: 0,
})
const counted = (agentId: AgentId = 'codex') =>
  db
    .totals(T0, T0 + 3_600_000, { [agentId]: 'log' as const })
    .find((item) => item.agentId === agentId)

describe("Kettu's record among the logs", () => {
  const turn = row('ob:app:turn-1:gpt-5.4', 'GONE', 190)

  it('gives way to a log of the session as soon as some of it is read', () => {
    db.write([row('codex:a:1', 'a', 100), turn, row('ob:app:side-1:gpt-5.4', 'gone', 3)])
    db.settleUnlogged('codex')
    expect(counted()).toMatchObject({ input: 100 + 190 + 3 })
    // No log gave these, so they neither count as one nor say whose the session is.
    expect(db.stats()).toMatchObject([{ source: 'kettu' }, { source: 'log', rows: 1 }])
    expect(db.codexOwner('gone')).toBeUndefined()
    // Codex logs no side question, so that one stays.
    db.write([row('codex:b:1', 'gone', 200)])
    expect(counted()).toMatchObject({ input: 100 + 200 + 3 })
    expect(db.settleUnlogged('codex')).toBe(0)
  })

  it('takes over a cost the record gets later, and then stays as it is', () => {
    db.write([{ ...row('codex:a:1', 'a', 100), cost: 1 }, turn])
    db.settleUnlogged('codex')
    const { key, input, output, cacheRead, cacheWrite } = turn
    const cost = { currency: 'USD', cost: 5 }
    db.restoreTurnCosts([{ key, input, output, cacheRead, cacheWrite, ...cost }], true)
    db.settleUnlogged('codex')
    expect(counted()).toMatchObject({ input: 100 + 190, cost: 1 + 5 })
    expect(db.settleUnlogged('codex')).toBe(0)
  })

  it('replaces mixed-case stand-in rows as soon as the log arrives and isolates harnesses', () => {
    db.write([
      row('opencode:ses_Keep:msg_1', 'ses_Keep', 100, 'opencode'),
      row('ob:app-1:turn-1:gpt-5.4', 'ses_MixedCase1', 190, 'opencode'),
      row('kilo:ses_KiloKeep:msg_1', 'ses_KiloKeep', 50, 'kilo'),
      row('ob:app-2:turn-1:gpt-5.4', 'ses_SharedId', 75, 'kilo'),
      row('ob:app-3:turn-1:gpt-5.4', 'ses_SharedId', 80, 'opencode'),
    ])
    db.settleUnlogged('opencode')
    db.settleUnlogged('kilo')
    expect(counted('opencode')).toMatchObject({ input: 100 + 190 + 80 })
    expect(counted('kilo')).toMatchObject({ input: 50 + 75 })

    // A mixed-case OpenCode log replaces its own lowercased stand-in inside the same write.
    db.write([row('opencode:ses_MixedCase1:msg_2', 'ses_MixedCase1', 210, 'opencode')])
    expect(counted('opencode')).toMatchObject({ input: 100 + 210 + 80 })

    // A Kilo log sharing the same session id replaces only Kilo's stand-in, not OpenCode's.
    db.write([row('kilo:ses_SharedId:msg_2', 'ses_SharedId', 90, 'kilo')])
    expect(counted('kilo')).toMatchObject({ input: 50 + 90 })
    expect(counted('opencode')).toMatchObject({ input: 100 + 210 + 80 })
  })

  it('holds back per-session Pi stand-ins while a v1 cursor may hold copied fork rows', () => {
    // Under the old v1 Pi reader, a fork scanned first could claim the original session's rows.
    db.write(
      [
        row('pi:e1:100', 'pi-fork', 120, 'pi'),
        row('pi:e2:200', 'pi-fork', 330, 'pi'),
        row('ob:app-orig:turn-1:gpt-5.4', 'pi-orig', 120, 'pi'),
        row('ob:app-fork:turn-1:gpt-5.4', 'pi-fork', 330, 'pi'),
        row('ob:kettu:side-1:gpt-5.4', 'pi-side', 5, 'pi'),
      ],
      {
        id: '/tmp/pi-fork.jsonl',
        agentId: 'pi',
        size: 100,
        mtimeNs: 100n,
        offset: 100,
        tail: null,
        state: JSON.stringify({
          v: 1,
          sessionId: 'pi-fork',
          project: '/p',
          model: 'gpt-5.4',
        }),
      },
    )
    db.settleUnlogged('pi')
    // Must not add pi-orig on top of pi-fork's copied row; hidden requests still settle.
    expect(counted('pi')).toMatchObject({ input: 120 + 330 + 5 })

    // After reimport clears logs and writes back only pi-fork's own row at v2, pi-orig settles.
    db.removeLogs('pi')
    db.write([row('pi:e2:200', 'pi-fork', 330, 'pi')], {
      id: '/tmp/pi-fork.jsonl',
      agentId: 'pi',
      size: 100,
      mtimeNs: 100n,
      offset: 100,
      tail: null,
      state: JSON.stringify({
        v: 2,
        sessionId: 'pi-fork',
        project: '/p',
        model: 'gpt-5.4',
        createdAt: T0,
        forked: true,
      }),
    })
    db.settleUnlogged('pi')
    expect(counted('pi')).toMatchObject({ input: 330 + 120 + 5 })
  })
})

interface OpenCodeDbSpec {
  agentId: 'opencode' | 'kilo' | 'deveco'
  folder: string
  file: string
  reader: LogReader
}

const OPENCODE_STORES: readonly OpenCodeDbSpec[] = [
  { agentId: 'opencode', folder: 'opencode', file: 'opencode.db', reader: opencodeReader },
  { agentId: 'kilo', folder: 'kilo', file: 'kilo.db', reader: kiloReader },
  { agentId: 'deveco', folder: 'deveco', file: 'deveco.db', reader: devecoReader },
]

function openCodeDbFile(xdgData: string, spec: Pick<OpenCodeDbSpec, 'folder' | 'file'>): string {
  return path.join(xdgData, spec.folder, spec.file)
}

function initOpenCodeDb(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const sqlite = new DatabaseSync(file)
  try {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS session (
        id TEXT PRIMARY KEY,
        directory TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `)
  } finally {
    sqlite.close()
  }
}

function writeOpenCodeSession(
  file: string,
  sessionId: string,
  created: number,
  messages: readonly {
    id: string
    created: number
    completed?: number | null
    input: number
    output: number
    reasoning?: number
    model?: string
  }[],
  mtime = created + 10_000,
): void {
  initOpenCodeDb(file)
  const sqlite = new DatabaseSync(file)
  try {
    const latest = messages.reduce(
      (max, msg) => Math.max(max, msg.completed ?? msg.created),
      created,
    )
    sqlite
      .prepare(
        `INSERT INTO session (id, directory, time_created, time_updated) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET time_updated = excluded.time_updated`,
      )
      .run(sessionId, '/repo/app', created, latest)
    const insert = sqlite.prepare(
      `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET time_updated = excluded.time_updated, data = excluded.data`,
    )
    for (const msg of messages) {
      const data = JSON.stringify({
        role: 'assistant',
        modelID: msg.model ?? 'gpt-5.4',
        time: {
          created: msg.created,
          ...(msg.completed !== undefined && msg.completed !== null
            ? { completed: msg.completed }
            : {}),
        },
        tokens: {
          input: msg.input,
          output: msg.output,
          reasoning: msg.reasoning ?? 0,
          cache: { read: 0, write: 0 },
        },
      })
      insert.run(
        msg.id,
        sessionId,
        Math.max(created, msg.created),
        msg.completed ?? msg.created,
        data,
      )
    }
  } finally {
    sqlite.close()
  }
  const at = new Date(mtime)
  utimesSync(file, at, at)
}

function deleteOpenCodeSession(file: string, sessionId: string, mtime: number): void {
  const sqlite = new DatabaseSync(file)
  try {
    sqlite.prepare('DELETE FROM message WHERE session_id = ?').run(sessionId)
    sqlite.prepare('DELETE FROM session WHERE id = ?').run(sessionId)
  } finally {
    sqlite.close()
  }
  const at = new Date(mtime)
  utimesSync(file, at, at)
}

function writePiSessionFile(
  sessionsRoot: string,
  fileName: string,
  header: {
    id: string
    timestamp: string
    cwd?: string
    parentSession?: string
    branchedFrom?: string
  },
  entries: readonly {
    id: string
    timestamp: string
    input: number
    output: number
    model?: string
    kind?: 'message' | 'usage'
  }[],
): string {
  const folder = path.join(sessionsRoot, '--repo-app--')
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, fileName)
  const lines = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: header.id,
      timestamp: header.timestamp,
      cwd: header.cwd ?? '/repo/app',
      ...(header.parentSession ? { parentSession: header.parentSession } : {}),
      ...(header.branchedFrom ? { branchedFrom: header.branchedFrom } : {}),
    }),
    ...entries.map((entry) =>
      entry.kind === 'usage'
        ? JSON.stringify({
            type: 'usage',
            id: entry.id,
            timestamp: entry.timestamp,
            model: entry.model ?? 'gpt-5.4',
            usage: { input: entry.input, output: entry.output, cacheRead: 0, cacheWrite: 0 },
          })
        : JSON.stringify({
            type: 'message',
            id: entry.id,
            parentId: null,
            timestamp: entry.timestamp,
            message: {
              role: 'assistant',
              model: entry.model ?? 'gpt-5.4',
              timestamp: Date.parse(entry.timestamp) - 500,
              usage: { input: entry.input, output: entry.output, cacheRead: 0, cacheWrite: 0 },
            },
          }),
    ),
  ]
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function createUsageHarness(options: {
  root: string
  home: string
  readers: readonly LogReader[]
  env?: Record<string, string | undefined>
  customLogPaths?: Partial<Record<AgentId, string[]>>
}) {
  const store = new UsageStore({
    file: path.join(options.root, 'state', 'usage.db'),
    createWorker: (file) => inUsageWorker(file, options.readers),
    log: () => {},
    onChanged: () => {},
    onProgress: () => {},
    onStatus: () => {},
  })
  const manager = new UsageManager({
    store,
    readers: options.readers,
    fromComputer: true,
    customLogPaths: options.customLogPaths,
    platform: process.platform,
    home: options.home,
    env: async () => options.env ?? {},
    isScratch: () => false,
    log: () => {},
    changed: () => {},
    status: () => {},
    timings: { enableWatcher: false },
  })
  const totalsOf = async (agentId: AgentId) => {
    const computer = await manager.summary([DAY, NEXT_DAY], DAY, NEXT_DAY, 'computer')
    const kettu = await manager.summary([DAY, NEXT_DAY], DAY, NEXT_DAY, 'kettu')
    const pick = (days: typeof computer.days) => {
      const match = days.find((d) => d.agentId === agentId)
      return match
        ? match.input + match.output + match.reasoning + match.cacheRead + match.cacheWrite
        : 0
    }
    return { computer: pick(computer.days), kettu: pick(kettu.days) }
  }
  return { store, manager, totalsOf }
}

function kettuTurn(
  agentId: AgentId,
  localId: string,
  acpSessionId: string,
  turnEntryId: string,
  input: number,
  output: number,
  at: number,
): UsageRow[] {
  return recordRows({
    sessionId: localId,
    acpSessionId,
    agentId,
    project: '/repo/app',
    turnEntryId,
    at,
    model: 'gpt-5.4',
    models: [],
    tokens: {
      total: input + output,
      input,
      output,
      thought: null,
      cacheRead: null,
      cacheWrite: null,
    },
  })
}

describe('deleted sessions stay counted after reimport with realistic logs', () => {
  it.each(OPENCODE_STORES)(
    '$agentId keeps a deleted session counted after reimport and stays idempotent',
    async (spec) => {
      const root = makeTempDir(`kettu-unlogged-${spec.agentId}-`)
      const home = path.join(root, 'home')
      const xdgData = path.join(root, 'xdg-data')
      const dbFile = openCodeDbFile(xdgData, spec)

      writeOpenCodeSession(
        dbFile,
        'ses_KeepA1',
        T0,
        [{ id: 'msg_a1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
        T0 + 5_000,
      )
      writeOpenCodeSession(
        dbFile,
        'ses_DropB2',
        T0 + 3_000,
        [{ id: 'msg_b1', created: T0 + 4_000, completed: T0 + 5_000, input: 200, output: 40 }],
        T0 + 6_000,
      )

      const { store, manager, totalsOf } = createUsageHarness({
        root,
        home,
        readers: [spec.reader],
        env: { XDG_DATA_HOME: xdgData },
      })
      try {
        await store.ready
        await store.write([
          ...kettuTurn(spec.agentId, 'local-a', 'ses_KeepA1', 'turn-1', 100, 20, T0 + 2_500),
          ...kettuTurn(spec.agentId, 'local-b', 'ses_DropB2', 'turn-1', 200, 40, T0 + 5_500),
        ])
        await manager.sync()
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 360, kettu: 360 })

        deleteOpenCodeSession(dbFile, 'ses_DropB2', T0 + 20_000)
        await manager.reimport(spec.agentId)
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 360, kettu: 360 })

        // Repeated sync is idempotent and leaves the surviving session unchanged.
        await manager.sync()
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 360, kettu: 360 })

        // Restoring the deleted session in the log replaces stand-in rows without double-counting.
        writeOpenCodeSession(
          dbFile,
          'ses_DropB2',
          T0 + 3_000,
          [{ id: 'msg_b1', created: T0 + 4_000, completed: T0 + 5_000, input: 250, output: 50 }],
          T0 + 30_000,
        )
        await manager.sync()
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 420, kettu: 360 })
      } finally {
        await manager.close()
      }
    },
  )

  it.each(OPENCODE_STORES)(
    'does not double-count a forked $agentId session after deleting the original',
    async (spec) => {
      const root = makeTempDir(`kettu-unlogged-${spec.agentId}-fork-`)
      const home = path.join(root, 'home')
      const xdgData = path.join(root, 'xdg-data')
      const dbFile = openCodeDbFile(xdgData, spec)

      writeOpenCodeSession(
        dbFile,
        'ses_OrigA',
        T0,
        [{ id: 'msg_1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
        T0 + 3_000,
      )
      writeOpenCodeSession(
        dbFile,
        'ses_ForkB',
        T0 + 10_000,
        [
          // Copied from ses_OrigA with its original created timestamp.
          { id: 'msg_1_copy', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 },
          { id: 'msg_2', created: T0 + 11_000, completed: T0 + 12_000, input: 300, output: 30 },
        ],
        T0 + 15_000,
      )

      const { store, manager, totalsOf } = createUsageHarness({
        root,
        home,
        readers: [spec.reader],
        env: { XDG_DATA_HOME: xdgData },
      })
      try {
        await store.ready
        await store.write([
          ...kettuTurn(spec.agentId, 'local-orig', 'ses_OrigA', 'turn-1', 100, 20, T0 + 2_500),
          ...kettuTurn(spec.agentId, 'local-fork', 'ses_ForkB', 'turn-1', 300, 30, T0 + 12_500),
        ])
        await manager.sync()
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 450, kettu: 450 })

        deleteOpenCodeSession(dbFile, 'ses_OrigA', T0 + 20_000)
        await manager.reimport(spec.agentId)
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 450, kettu: 450 })
        await manager.sync()
        expect(await totalsOf(spec.agentId)).toEqual({ computer: 450, kettu: 450 })
      } finally {
        await manager.close()
      }
    },
  )

  it('does not double-count OpenCode subagents when parent or child is deleted', async () => {
    const root = makeTempDir('kettu-unlogged-oc-sub-')
    const home = path.join(root, 'home')
    const xdgData = path.join(root, 'xdg-data')
    const dbFile = openCodeDbFile(xdgData, OPENCODE_STORES[0]!)

    writeOpenCodeSession(
      dbFile,
      'ses_Parent',
      T0,
      [{ id: 'msg_p1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
      T0 + 3_000,
    )
    writeOpenCodeSession(
      dbFile,
      'ses_Subagent',
      T0 + 2_500,
      [{ id: 'msg_s1', created: T0 + 3_000, completed: T0 + 4_000, input: 50, output: 10 }],
      T0 + 5_000,
    )

    const { store, manager, totalsOf } = createUsageHarness({
      root,
      home,
      readers: [opencodeReader],
      env: { XDG_DATA_HOME: xdgData },
    })
    try {
      await store.ready
      // Kettu records only the parent's own turn under ses_Parent (never subagent tokens).
      await store.write([
        ...kettuTurn('opencode', 'local-parent', 'ses_Parent', 'turn-1', 100, 20, T0 + 4_500),
      ])
      await manager.sync()
      expect(await totalsOf('opencode')).toEqual({ computer: 180, kettu: 120 })

      // Case 1: parent deleted, subagent log remains -> parent restored from Kettu + child log kept.
      deleteOpenCodeSession(dbFile, 'ses_Parent', T0 + 10_000)
      await manager.reimport('opencode')
      expect(await totalsOf('opencode')).toEqual({ computer: 180, kettu: 120 })

      // Case 2: parent restored, subagent deleted -> only parent log counts (no extra stand-in).
      writeOpenCodeSession(
        dbFile,
        'ses_Parent',
        T0,
        [{ id: 'msg_p1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
        T0 + 15_000,
      )
      deleteOpenCodeSession(dbFile, 'ses_Subagent', T0 + 20_000)
      await manager.reimport('opencode')
      expect(await totalsOf('opencode')).toEqual({ computer: 120, kettu: 120 })
    } finally {
      await manager.close()
    }
  })

  it('replaces stand-in once an in-progress OpenCode message finishes writing', async () => {
    const root = makeTempDir('kettu-unlogged-oc-inflight-')
    const home = path.join(root, 'home')
    const xdgData = path.join(root, 'xdg-data')
    const dbFile = openCodeDbFile(xdgData, OPENCODE_STORES[0]!)

    writeOpenCodeSession(
      dbFile,
      'ses_DoneA',
      T0,
      [{ id: 'msg_a1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
      T0 + 3_000,
    )
    // Message has no completed timestamp yet, so opencodeReader skips it until finished.
    writeOpenCodeSession(
      dbFile,
      'ses_PendingB',
      T0 + 4_000,
      [{ id: 'msg_b1', created: T0 + 5_000, completed: null, input: 80, output: 10 }],
      T0 + 6_000,
    )

    const { store, manager, totalsOf } = createUsageHarness({
      root,
      home,
      readers: [opencodeReader],
      env: { XDG_DATA_HOME: xdgData },
    })
    try {
      await store.ready
      await store.write([
        ...kettuTurn('opencode', 'local-a', 'ses_DoneA', 'turn-1', 100, 20, T0 + 2_500),
        ...kettuTurn('opencode', 'local-b', 'ses_PendingB', 'turn-1', 80, 10, T0 + 5_500),
      ])
      await manager.sync()
      expect(await totalsOf('opencode')).toEqual({ computer: 210, kettu: 210 })

      // Once OpenCode writes completed, the log replaces the stand-in without double-counting.
      writeOpenCodeSession(
        dbFile,
        'ses_PendingB',
        T0 + 4_000,
        [{ id: 'msg_b1', created: T0 + 5_000, completed: T0 + 7_000, input: 85, output: 15 }],
        T0 + 12_000,
      )
      await manager.sync()
      expect(await totalsOf('opencode')).toEqual({ computer: 220, kettu: 210 })
    } finally {
      await manager.close()
    }
  })

  it('stands in during a partial OpenCode read failure and replaces on recovery', async () => {
    const root = makeTempDir('kettu-unlogged-oc-failed-')
    const home = path.join(root, 'home')
    const xdgData = path.join(root, 'xdg-data')
    const primaryDb = openCodeDbFile(xdgData, OPENCODE_STORES[0]!)
    const extraDb = path.join(root, 'extra', 'extra.db')

    writeOpenCodeSession(
      primaryDb,
      'ses_Primary1',
      T0,
      [{ id: 'msg_1', created: T0 + 1_000, completed: T0 + 2_000, input: 100, output: 20 }],
      T0 + 3_000,
    )
    mkdirSync(path.dirname(extraDb), { recursive: true })
    writeFileSync(extraDb, 'not a sqlite db', 'utf8')

    const { store, manager, totalsOf } = createUsageHarness({
      root,
      home,
      readers: [opencodeReader],
      env: { XDG_DATA_HOME: xdgData },
      customLogPaths: { opencode: [extraDb] },
    })
    try {
      await store.ready
      await store.write([
        ...kettuTurn('opencode', 'local-1', 'ses_Primary1', 'turn-1', 100, 20, T0 + 2_500),
        ...kettuTurn('opencode', 'local-2', 'ses_Extra2', 'turn-1', 500, 50, T0 + 4_500),
      ])
      await manager.sync()

      // Primary DB gave a log row before extraDb failed: Kettu stands in for the unread session so
      // totals keep matching the record instead of dropping it.
      const status = manager.status().logs.find((item) => item.agentId === 'opencode')
      expect(status?.error).toBeTruthy()
      expect(await totalsOf('opencode')).toEqual({ computer: 670, kettu: 670 })

      // Once extraDb is readable again, its log replaces the stand-in without double-counting.
      rmSync(extraDb)
      writeOpenCodeSession(
        extraDb,
        'ses_Extra2',
        T0 + 3_000,
        [{ id: 'msg_2', created: T0 + 4_000, completed: T0 + 5_000, input: 520, output: 60 }],
        T0 + 20_000,
      )
      await manager.sync()
      expect(await totalsOf('opencode')).toEqual({ computer: 700, kettu: 670 })
      await manager.sync()
      expect(await totalsOf('opencode')).toEqual({ computer: 700, kettu: 670 })
    } finally {
      await manager.close()
    }
  })

  it('pi keeps a deleted session counted after reimport and stays idempotent', async () => {
    const root = makeTempDir('kettu-unlogged-pi-')
    const home = path.join(root, 'home')
    const sessionsDir = path.join(home, '.pi', 'agent', 'sessions')

    writePiSessionFile(
      sessionsDir,
      '2026-12-20T08-00-00-000Z_pi-keep-1.jsonl',
      { id: 'pi-keep-1', timestamp: '2026-12-20T08:00:00.000Z' },
      [{ id: 'e1', timestamp: '2026-12-20T08:00:05.000Z', input: 100, output: 20 }],
    )
    const dropped = writePiSessionFile(
      sessionsDir,
      '2026-12-20T08-01-00-000Z_pi-drop-2.jsonl',
      { id: 'pi-drop-2', timestamp: '2026-12-20T08:01:00.000Z' },
      [{ id: 'e2', timestamp: '2026-12-20T08:01:05.000Z', input: 200, output: 40 }],
    )

    const { store, manager, totalsOf } = createUsageHarness({
      root,
      home,
      readers: [piReader],
    })
    try {
      await store.ready
      await store.write([
        ...kettuTurn('pi', 'local-1', 'pi-keep-1', 'turn-1', 100, 20, T0 + 5_500),
        ...kettuTurn('pi', 'local-2', 'pi-drop-2', 'turn-1', 200, 40, T0 + 65_500),
      ])
      await manager.sync()
      expect(await totalsOf('pi')).toEqual({ computer: 360, kettu: 360 })

      rmSync(dropped)
      await manager.reimport('pi')
      expect(await totalsOf('pi')).toEqual({ computer: 360, kettu: 360 })
      await manager.sync()
      expect(await totalsOf('pi')).toEqual({ computer: 360, kettu: 360 })

      // Restoring the deleted Pi file replaces stand-in rows with the log rows.
      writePiSessionFile(
        sessionsDir,
        '2026-12-20T08-01-00-000Z_pi-drop-2.jsonl',
        { id: 'pi-drop-2', timestamp: '2026-12-20T08:01:00.000Z' },
        [{ id: 'e2', timestamp: '2026-12-20T08:01:05.000Z', input: 230, output: 40 }],
      )
      await manager.sync()
      expect(await totalsOf('pi')).toEqual({ computer: 390, kettu: 360 })
    } finally {
      await manager.close()
    }
  })

  it('does not double-count forked Pi sessions after deleting the original', async () => {
    const root = makeTempDir('kettu-unlogged-pi-fork-')
    const home = path.join(root, 'home')
    const sessionsDir = path.join(home, '.pi', 'agent', 'sessions')

    const origFile = writePiSessionFile(
      sessionsDir,
      '2026-12-20T08-00-00-000Z_pi-orig.jsonl',
      { id: 'pi-orig', timestamp: '2026-12-20T08:00:00.000Z' },
      [
        { id: 'e1', timestamp: '2026-12-20T08:00:05.000Z', input: 100, output: 20 },
        { id: 'u1', timestamp: '2026-12-20T08:00:08.000Z', input: 30, output: 5, kind: 'usage' },
      ],
    )
    // Name sorts before origFile to verify scan order cannot steal origFile's sessionId either.
    writePiSessionFile(
      sessionsDir,
      '0000-fork_pi-fork.jsonl',
      {
        id: 'pi-fork',
        timestamp: '2026-12-20T08:02:00.000Z',
        parentSession: origFile,
      },
      [
        // Copied verbatim from pi-orig with original ids and timestamps before the fork header.
        { id: 'e1', timestamp: '2026-12-20T08:00:05.000Z', input: 100, output: 20 },
        { id: 'u1', timestamp: '2026-12-20T08:00:08.000Z', input: 30, output: 5, kind: 'usage' },
        // Fork's own new entry written after the fork header timestamp.
        { id: 'e2', timestamp: '2026-12-20T08:02:10.000Z', input: 300, output: 30 },
      ],
    )
    // Older Pi v0.30 fork using legacy `branchedFrom` header.
    writePiSessionFile(
      sessionsDir,
      '0001-legacy_pi-legacy-fork.jsonl',
      {
        id: 'pi-legacy-fork',
        timestamp: '2026-12-20T08:03:00.000Z',
        branchedFrom: origFile,
      },
      [
        { id: 'e1', timestamp: '2026-12-20T08:00:05.000Z', input: 100, output: 20 },
        { id: 'e3', timestamp: '2026-12-20T08:03:10.000Z', input: 40, output: 10 },
      ],
    )
    // Subagent file also sets parentSession, but writes its own messages at/after header time.
    writePiSessionFile(
      sessionsDir,
      '2026-12-20T08-04-00-000Z_pi-sub.jsonl',
      {
        id: 'pi-sub',
        timestamp: '2026-12-20T08:04:00.000Z',
        parentSession: origFile,
      },
      [{ id: 'sub1', timestamp: '2026-12-20T08:04:00.000Z', input: 50, output: 10 }],
    )

    const { store, manager, totalsOf } = createUsageHarness({
      root,
      home,
      readers: [piReader],
    })
    try {
      await store.ready
      await store.write([
        ...kettuTurn('pi', 'local-orig', 'pi-orig', 'turn-1', 130, 25, T0 + 9_000),
        ...kettuTurn('pi', 'local-fork', 'pi-fork', 'turn-1', 300, 30, T0 + 131_000),
        ...kettuTurn('pi', 'local-legacy', 'pi-legacy-fork', 'turn-1', 40, 10, T0 + 191_000),
      ])
      await manager.sync()
      // orig (155) + fork (330) + legacy-fork (50) + subagent (60) = 595
      expect(await totalsOf('pi')).toEqual({ computer: 595, kettu: 535 })

      // Delete original session and reimport: copied entries in forks stay skipped, orig restores
      // once from Kettu, and subagent stays counted without double-counting.
      rmSync(origFile)
      await manager.reimport('pi')
      expect(await totalsOf('pi')).toEqual({ computer: 595, kettu: 535 })
      await manager.sync()
      expect(await totalsOf('pi')).toEqual({ computer: 595, kettu: 535 })

      // Verify the Pi reader itself emits only each fork's own entries and never the deleted parent's.
      const scannedRows: UsageRow[] = []
      await piReader.scan({
        platform: process.platform,
        home,
        env: {},
        signal: new AbortController().signal,
        cursor: () => null,
        commit: (batch) => scannedRows.push(...batch),
        plan: () => {},
        done: () => {},
        log: () => {},
      })
      expect(scannedRows.map((item) => item.sessionId).sort()).toEqual([
        'pi-fork',
        'pi-legacy-fork',
        'pi-sub',
      ])
      expect(scannedRows.map((item) => item.input).sort((a, b) => a - b)).toEqual([40, 50, 300])
    } finally {
      await manager.close()
    }
  })
})
