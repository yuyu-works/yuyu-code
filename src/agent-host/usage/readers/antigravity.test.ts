import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inUsageWorker } from '../../testing/usage-worker'
import { UsageDb } from '../db'
import { UsageManager } from '../manager'
import type { ScanContext } from '../model'
import { UsageStore } from '../store'
import { AGY_EXTRA_HOMES_ENV, antigravityReader } from './antigravity'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, realpath: vi.fn(fs.realpath) }
})

const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const PLANNER = 15
const TOOL = 21
const MINUTE = 60_000
const T0 = Date.parse('2026-12-23T08:00:00.000Z')

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function varint(value: number): Buffer {
  const out: number[] = []
  let n = BigInt(value)
  do {
    const low = Number(n & 0x7fn)
    n >>= 7n
    out.push(n > 0n ? low | 0x80 : low)
  } while (n > 0n)
  return Buffer.from(out)
}

const int = (field: number, value: number): Buffer =>
  Buffer.concat([varint(field << 3), varint(value)])
const bytes = (field: number, payload: Buffer): Buffer =>
  Buffer.concat([varint((field << 3) | 2), varint(payload.length), payload])
const text = (field: number, value: string): Buffer => bytes(field, Buffer.from(value))

interface StepOptions {
  /** Input tokens; the output is a tenth. Left out while the step has no usage. */
  input?: number
  at?: number
  origin?: string
  /** Index of the `gen_metadata` row that names the model. */
  gen?: number
}

const usageOf = (input: number): Buffer =>
  Buffer.concat([int(2, input), int(3, input / 10), text(7, `req-${input}`)])

function stepBlob(idx: number, { input, at, origin = SID, gen }: StepOptions): Buffer {
  return Buffer.concat([
    ...(at === undefined ? [] : [bytes(1, int(1, at / 1000))]),
    ...(at === undefined || input === undefined ? [] : [bytes(7, int(1, at / 1000))]),
    ...(input === undefined ? [] : [bytes(9, usageOf(input))]),
    bytes(
      20,
      Buffer.concat([int(2, idx), ...(gen === undefined ? [] : [int(3, gen)]), text(4, origin)]),
    ),
  ])
}

/** A made-up home folder with one conversation, scanned into a usage database of its own. */
function setup() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'kettu-agy-steps-'))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, '.gemini', 'antigravity-cli')
  mkdirSync(path.join(root, 'conversations'), { recursive: true })
  const file = path.join(root, 'conversations', `${SID}.db`)
  const usageFile = path.join(home, 'usage.db')
  const store = UsageDb.open(usageFile, () => {})
  cleanups.push(() => store.close())

  const edit = (writtenAt: number, change: (db: DatabaseSync) => void): void => {
    const db = new DatabaseSync(file)
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS steps
          (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
        CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      `)
      change(db)
    } finally {
      db.close()
    }
    utimesSync(file, writtenAt / 1000, writtenAt / 1000)
  }
  const context: ScanContext = {
    platform: process.platform,
    home,
    env: {},
    signal: new AbortController().signal,
    cursor: (id) => store.cursor(id),
    commit: (rows, cursor) => void store.write(rows, cursor),
    plan: () => {},
    done: () => {},
    log: () => {},
  }
  return {
    file,
    root,
    store,
    edit,
    put: (db: DatabaseSync, idx: number, type: number, options: StepOptions = {}): void => {
      db.prepare('INSERT OR REPLACE INTO steps VALUES (?, ?, 0, ?)').run(
        idx,
        type,
        stepBlob(idx, options),
      )
    },
    putGen: (db: DatabaseSync, idx: number, model: string, input: number): void => {
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(
        idx,
        bytes(1, Buffer.concat([bytes(4, usageOf(input)), text(19, model)])),
      )
    },
    scan: () => antigravityReader.scan(context),
    rows: (): Record<string, number> => {
      const raw = new DatabaseSync(usageFile, { readOnly: true })
      try {
        const found = raw.prepare('SELECT key, input FROM usage').all()
        return Object.fromEntries(
          found.map((row) => [String(row.key).replace(`antigravity:${SID}:`, ''), row.input]),
        ) as Record<string, number>
      } finally {
        raw.close()
      }
    },
    models: (): Record<string, string> => {
      const raw = new DatabaseSync(usageFile, { readOnly: true })
      try {
        const found = raw.prepare('SELECT key, model FROM usage').all()
        return Object.fromEntries(
          found.map((row) => [String(row.key).replace(`antigravity:${SID}:`, ''), row.model]),
        ) as Record<string, string>
      } finally {
        raw.close()
      }
    },
    total: (): number =>
      store
        .totals(0, T0 + 10_000 * MINUTE, { antigravity: 'log' })
        .reduce((sum, row) => sum + row.input, 0),
    state: () => JSON.parse(store.cursor(file)?.state ?? 'null') as Record<string, unknown>,
    /** Leaves the cursor as the version before #9935 stored it, past every step. */
    downgradeCursor: (): void => {
      const cursor = store.cursor(file)!
      const state = JSON.parse(cursor.state!) as Record<string, unknown>
      delete state.totalSteps
      const raw = new DatabaseSync(file, { readOnly: true })
      const last = raw.prepare('SELECT COUNT(*) AS n, MAX(idx) AS idx FROM steps').get()!
      raw.close()
      store.write([], {
        ...cursor,
        state: JSON.stringify({ ...state, v: 1, lastStepIdx: last.idx, stepCount: last.n }),
      })
    },
  }
}

describe('Antigravity steps whose usage is written later (#9935)', () => {
  it('counts a step filled in after the first full scan, without counting others twice', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.put(db, 0, PLANNER, { input: 100, at: T0 })
      t.put(db, 1, PLANNER, { at: T0 })
      t.put(db, 2, TOOL, { at: T0 })
    })
    await t.scan()
    expect(t.rows()).toEqual({ 0: 100 })
    expect(t.state()).toMatchObject({ v: 2, lastStepIdx: 0, stepCount: 1, totalSteps: 3 })

    t.edit(T0 + MINUTE, (db) => t.put(db, 1, PLANNER, { input: 200, at: T0 + MINUTE }))
    await t.scan()
    expect(t.rows()).toEqual({ 0: 100, 1: 200 })
    expect(t.total()).toBe(300)
    expect(t.state()).toMatchObject({ lastStepIdx: 2, stepCount: 3, totalSteps: 3 })
  })

  it('counts steps an incremental scan met too early, even after later ones finished', async () => {
    const t = setup()
    t.edit(T0, (db) => t.put(db, 0, PLANNER, { input: 100, at: T0 }))
    await t.scan()

    t.edit(T0 + MINUTE, (db) => t.put(db, 1, PLANNER, { at: T0 + MINUTE }))
    await t.scan()
    t.edit(T0 + 2 * MINUTE, (db) => {
      t.put(db, 2, TOOL, { at: T0 + 2 * MINUTE })
      t.put(db, 3, PLANNER, { input: 400, at: T0 + 2 * MINUTE })
    })
    await t.scan()
    await t.scan()
    expect(t.rows()).toEqual({ 0: 100, 3: 400 })
    expect(t.state()).toMatchObject({ lastStepIdx: 0, stepCount: 1 })

    t.edit(T0 + 3 * MINUTE, (db) => t.put(db, 1, PLANNER, { input: 200, at: T0 + 3 * MINUTE }))
    await t.scan()
    expect(t.rows()).toEqual({ 0: 100, 1: 200, 3: 400 })
    expect(t.total()).toBe(700)
    expect(t.state()).toMatchObject({ lastStepIdx: 3, stepCount: 4 })
  })

  it('gives a late step the model before it, not the one a later step switched to', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.putGen(db, 0, 'gemini-3-pro', 100)
      t.put(db, 0, PLANNER, { input: 100, at: T0, gen: 0 })
    })
    await t.scan()
    t.edit(T0 + MINUTE, (db) => {
      t.putGen(db, 1, 'claude-sonnet-4-6', 300)
      t.put(db, 1, PLANNER, { at: T0 + MINUTE })
      t.put(db, 2, PLANNER, { input: 300, at: T0 + MINUTE, gen: 1 })
    })
    await t.scan()
    t.edit(T0 + 2 * MINUTE, (db) => t.put(db, 1, PLANNER, { input: 200, at: T0 + MINUTE }))
    await t.scan()
    expect(t.models()).toEqual({ 0: 'gemini-3-pro', 1: 'gemini-3-pro', 2: 'claude-sonnet-4-6' })
  })

  it('does not wait for tool steps or steps copied from another conversation', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.put(db, 0, PLANNER, { at: T0, origin: 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee' })
      t.put(db, 1, PLANNER, { input: 100, at: T0 })
      t.put(db, 2, TOOL, { at: T0 })
    })
    await t.scan()
    expect(t.rows()).toEqual({ 1: 100 })
    expect(t.state()).toMatchObject({ lastStepIdx: 2, stepCount: 3 })
  })

  it('stops waiting for a step once a later one finished ten minutes before the last write', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.put(db, 0, PLANNER, { at: T0 })
      t.put(db, 1, PLANNER, { input: 100, at: T0 })
    })
    await t.scan()
    expect(t.state()).toMatchObject({ lastStepIdx: -1, stepCount: 0 })

    t.edit(T0 + 9 * MINUTE, (db) => t.put(db, 2, TOOL, { at: T0 + 9 * MINUTE }))
    await t.scan()
    expect(t.state()).toMatchObject({ lastStepIdx: -1, stepCount: 0 })

    t.edit(T0 + 11 * MINUTE, (db) => t.put(db, 3, PLANNER, { at: T0 + 11 * MINUTE }))
    await t.scan()
    // Step 0 has stopped; step 3 is the one in progress.
    expect(t.state()).toMatchObject({ lastStepIdx: 2, stepCount: 3, totalSteps: 4 })
    expect(t.rows()).toEqual({ 1: 100 })
  })

  it('never reads more than 500 rows again for a step without usage', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.put(db, 0, PLANNER, { at: T0 })
      for (let idx = 1; idx < 500; idx++) t.put(db, idx, TOOL)
    })
    await t.scan()
    expect(t.state()).toMatchObject({ lastStepIdx: -1, stepCount: 0, totalSteps: 500 })

    t.edit(T0 + MINUTE, (db) => t.put(db, 500, TOOL))
    await t.scan()
    expect(t.state()).toMatchObject({ lastStepIdx: 500, stepCount: 501, totalSteps: 501 })
  })

  it('keeps the transcript out while the only model step of a database is in progress', async () => {
    const t = setup()
    t.edit(T0, (db) => t.put(db, 0, PLANNER, { at: T0 }))
    const logs = path.join(t.root, 'brain', SID, '.system_generated', 'logs')
    mkdirSync(logs, { recursive: true })
    writeFileSync(
      path.join(logs, 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 7, input_tokens: 100, output_tokens: 10 })}\n`,
    )
    await t.scan()
    await t.scan()
    expect(t.rows()).toEqual({})
  })
})

describe('Antigravity cursors from before #9935', () => {
  it('reads an unchanged file once more, adding only what was missed', async () => {
    const t = setup()
    t.edit(T0, (db) => {
      t.put(db, 0, PLANNER, { input: 100, at: T0 })
      t.put(db, 1, PLANNER, { at: T0 })
      t.put(db, 2, PLANNER, { input: 300, at: T0 })
    })
    await t.scan()
    // The usage arrived, and the old version stored the file as read without it.
    t.edit(T0 + MINUTE, (db) => t.put(db, 1, PLANNER, { input: 200, at: T0 }))
    const { size, mtimeNs } = statSync(t.file, { bigint: true })
    t.store.write([], { ...t.store.cursor(t.file)!, size: Number(size), mtimeNs })
    t.downgradeCursor()
    expect(t.total()).toBe(400)

    await t.scan()
    expect(t.rows()).toEqual({ 0: 100, 1: 200, 2: 300 })
    expect(t.total()).toBe(600)
    expect(t.state()).toMatchObject({ v: 2, lastStepIdx: 2, stepCount: 3 })

    await t.scan()
    expect(t.total()).toBe(600)
  })

  it('keeps the numbers of a database that is gone', async () => {
    const t = setup()
    t.edit(T0, (db) => t.put(db, 0, PLANNER, { input: 100, at: T0 }))
    await t.scan()
    t.downgradeCursor()
    rmSync(t.file)

    await t.scan()
    expect(t.rows()).toEqual({ 0: 100 })
    expect(t.total()).toBe(100)
  })

  it('does not count the transcript beside a database that cannot be read again', async () => {
    const t = setup()
    t.edit(T0, (db) => t.put(db, 0, PLANNER, { input: 100, at: T0 }))
    await t.scan()
    t.downgradeCursor()
    const logs = path.join(t.root, 'brain', SID, '.system_generated', 'logs')
    mkdirSync(logs, { recursive: true })
    writeFileSync(
      path.join(logs, 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 7, input_tokens: 100, output_tokens: 10 })}\n`,
    )
    t.edit(T0 + MINUTE, (db) => db.exec('DROP TABLE steps'))

    await t.scan()
    expect(t.rows()).toEqual({ 0: 100 })
  })

  it('does not count a grown transcript while the database has a non-empty rollback journal', async () => {
    const t = setup()
    t.edit(T0, (db) => t.put(db, 0, PLANNER, { input: 100, at: T0 }))
    await t.scan()
    expect(t.rows()).toEqual({ 0: 100 })

    const logs = path.join(t.root, 'brain', SID, '.system_generated', 'logs')
    mkdirSync(logs, { recursive: true })
    const transcript = path.join(logs, 'transcript.jsonl')
    writeFileSync(
      transcript,
      `${JSON.stringify({ step_index: 7, input_tokens: 100, output_tokens: 10 })}\n`,
    )
    writeFileSync(`${t.file}-journal`, Buffer.alloc(64, 1))
    appendFileSync(
      transcript,
      `${JSON.stringify({ step_index: 8, input_tokens: 50, output_tokens: 5 })}\n`,
    )

    await t.scan()
    expect(t.rows()).toEqual({ 0: 100 })
    expect(t.total()).toBe(100)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not double-count transcript on reimport when the database temporarily denies access',
    async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'kettu-agy-reimport-'))
      cleanups.push(() => rmSync(home, { recursive: true, force: true }))
      const root = path.join(home, '.gemini', 'antigravity-cli')
      mkdirSync(path.join(root, 'conversations'), { recursive: true })
      const dbFile = path.join(root, 'conversations', `${SID}.db`)
      const db = new DatabaseSync(dbFile)
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS steps
            (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
          CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        `)
        db.prepare('INSERT OR REPLACE INTO steps VALUES (?, ?, 0, ?)').run(
          0,
          PLANNER,
          stepBlob(0, { input: 100, at: T0 }),
        )
      } finally {
        db.close()
      }
      utimesSync(dbFile, T0 / 1000, T0 / 1000)

      const logs = path.join(root, 'brain', SID, '.system_generated', 'logs')
      mkdirSync(logs, { recursive: true })
      writeFileSync(
        path.join(logs, 'transcript.jsonl'),
        `${JSON.stringify({
          created_at: new Date(T0).toISOString(),
          step_index: 7,
          input_tokens: 100,
          output_tokens: 10,
        })}\n`,
      )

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
        platform: process.platform,
        home,
        env: async () => ({}),
        isScratch: () => false,
        log: () => {},
        changed: () => {},
        status: () => {},
        timings: { enableWatcher: false },
      })
      const agyInput = async () =>
        (await store.totals(0, T0 + 10_000 * MINUTE, manager.sources('computer'))).reduce(
          (sum, row) => sum + row.input,
          0,
        )

      try {
        await store.ready
        await manager.sync()
        expect(await agyInput()).toBe(100)

        chmodSync(dbFile, 0o000)
        await manager.reimport('antigravity')
        expect(await agyInput()).toBe(100)

        chmodSync(dbFile, 0o600)
        await manager.reimport('antigravity')
        expect(await agyInput()).toBe(100)
      } finally {
        chmodSync(dbFile, 0o600)
        await manager.close()
      }
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'blocks db session transcript while keeping transcript-only sessions when conversations dir denies access',
    async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'kettu-agy-conv-denied-'))
      cleanups.push(() => rmSync(home, { recursive: true, force: true }))
      const root = path.join(home, '.gemini', 'antigravity-cli')
      const convDir = path.join(root, 'conversations')
      mkdirSync(convDir, { recursive: true })
      const dbFile = path.join(convDir, `${SID}.db`)
      const db = new DatabaseSync(dbFile)
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS steps
            (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
          CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        `)
        db.prepare('INSERT OR REPLACE INTO steps VALUES (?, ?, 0, ?)').run(
          0,
          PLANNER,
          stepBlob(0, { input: 100, at: T0 }),
        )
      } finally {
        db.close()
      }
      utimesSync(dbFile, T0 / 1000, T0 / 1000)

      const writeTranscript = (sid: string, stepIndex: number, input: number, append = false) => {
        const logs = path.join(root, 'brain', sid, '.system_generated', 'logs')
        mkdirSync(logs, { recursive: true })
        const line = `${JSON.stringify({
          created_at: new Date(T0).toISOString(),
          step_index: stepIndex,
          input_tokens: input,
          output_tokens: Math.floor(input / 10),
        })}\n`
        const file = path.join(logs, 'transcript.jsonl')
        if (append) appendFileSync(file, line)
        else writeFileSync(file, line)
      }

      const sidOnly1 = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'
      const sidOnly2 = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'
      writeTranscript(SID, 7, 100)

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
        platform: process.platform,
        home,
        env: async () => ({}),
        isScratch: () => false,
        log: () => {},
        changed: () => {},
        status: () => {},
        timings: { enableWatcher: false },
      })
      const agyInput = async () =>
        (await store.totals(0, T0 + 10_000 * MINUTE, manager.sources('computer'))).reduce(
          (sum, row) => sum + row.input,
          0,
        )

      try {
        await store.ready
        await manager.sync()
        expect(await agyInput()).toBe(100)

        // Deny listing conversations/ while brain/ remains readable; add transcript-only sessions
        // and grow the database-backed session's transcript.
        chmodSync(convDir, 0o000)
        writeTranscript(SID, 8, 70, true)
        writeTranscript(sidOnly1, 0, 50)

        // Normal sync must keep SID at 100 while importing transcript-only sidOnly1 (50).
        await manager.sync()
        expect(await agyInput()).toBe(150)

        // Reimport must also keep SID at 100 while importing new transcript-only sidOnly2 (30).
        writeTranscript(sidOnly2, 0, 30)
        await manager.reimport('antigravity')
        expect(await agyInput()).toBe(180)

        chmodSync(convDir, 0o700)
        await manager.reimport('antigravity')
        expect(await agyInput()).toBe(180)
      } finally {
        chmodSync(convDir, 0o700)
        await manager.close()
      }
    },
  )
})

describe('Antigravity shared directory and file deduplication (#12304)', () => {
  const SID2 = '11111111-2222-4333-8444-555555555555'
  const DIR_LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'

  function createConversationDb(file: string, sessionId: string, input: number): void {
    const db = new DatabaseSync(file)
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS steps
          (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
        CREATE TABLE IF NOT EXISTS gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      `)
      db.prepare('INSERT OR REPLACE INTO gen_metadata VALUES (?, ?)').run(
        0,
        bytes(1, Buffer.concat([bytes(4, usageOf(input)), text(19, 'gemini-3-pro')])),
      )
      db.prepare('INSERT OR REPLACE INTO steps VALUES (?, ?, 0, ?)').run(
        0,
        PLANNER,
        stepBlob(0, { input, at: T0, origin: sessionId, gen: 0 }),
      )
    } finally {
      db.close()
    }
    utimesSync(file, T0 / 1000, T0 / 1000)
  }

  function createHarness(platform = process.platform) {
    const base = mkdtempSync(path.join(os.tmpdir(), 'kettu-agy-dedupe-'))
    cleanups.push(() => rmSync(base, { recursive: true, force: true }))
    const home = path.join(base, 'primary')
    const primaryRoot = path.join(home, '.gemini', 'antigravity-cli')
    mkdirSync(path.join(primaryRoot, 'conversations'), { recursive: true })
    const usageFile = path.join(base, 'usage.db')
    const store = UsageDb.open(usageFile, () => {})
    cleanups.push(() => store.close())

    const runScan = async (
      env: Record<string, string | undefined>,
      extraPaths?: string[],
      scanPlatform = platform,
      ignoreCursor = false,
    ) => {
      const committedIds: string[] = []
      let plannedFiles = 0
      const ctx: ScanContext = {
        platform: scanPlatform,
        home,
        env,
        ...(extraPaths ? { extraPaths } : {}),
        signal: new AbortController().signal,
        cursor: (id) => (ignoreCursor ? null : store.cursor(id)),
        stored: (id) => store.cursor(id),
        storedCursors: () => store.cursorsOf('antigravity'),
        commit: (rows, cursor) => {
          committedIds.push(cursor.id)
          store.write(rows, cursor)
        },
        plan: (files) => {
          plannedFiles += files
        },
        done: () => {},
        log: () => {},
      }
      await antigravityReader.scan(ctx)
      const raw = new DatabaseSync(usageFile, { readOnly: true })
      try {
        const cursors = raw.prepare('SELECT id, agent_id FROM cursors ORDER BY id ASC').all() as {
          id: string
          agent_id: string
        }[]
        const usage = raw.prepare('SELECT agent_id, input FROM usage ORDER BY agent_id').all()
        return { committedIds, plannedFiles, cursors, usage }
      } finally {
        raw.close()
      }
    }

    return { base, home, primaryRoot, store, runScan }
  }

  it('deduplicates symlinked conversations and brain subfolders across distinct account roots', async () => {
    const h = createHarness()
    const primaryConv = path.join(h.primaryRoot, 'conversations')
    const primaryBrain = path.join(h.primaryRoot, 'brain')
    const primaryDb = path.join(primaryConv, `${SID}.db`)
    createConversationDb(primaryDb, SID, 400)

    const transcriptDir = path.join(primaryBrain, SID2, '.system_generated', 'logs')
    mkdirSync(transcriptDir, { recursive: true })
    const primaryTranscript = path.join(transcriptDir, 'transcript.jsonl')
    writeFileSync(
      primaryTranscript,
      `${JSON.stringify({
        step_index: 0,
        created_at: '2026-12-23T08:00:00.000Z',
        model: 'gemini-3-pro',
        input_tokens: 250,
        output_tokens: 25,
      })}\n`,
      'utf8',
    )

    // Secondary account has its own real antigravity-cli folder, but symlinks conversations/ and brain/.
    const extraHome = path.join(h.base, 'extra-account')
    const extraRoot = path.join(extraHome, '.gemini', 'antigravity-cli')
    mkdirSync(extraRoot, { recursive: true })
    symlinkSync(primaryConv, path.join(extraRoot, 'conversations'), DIR_LINK_TYPE)
    symlinkSync(primaryBrain, path.join(extraRoot, 'brain'), DIR_LINK_TYPE)

    // Third account symlinks its entire .gemini folder to primary's .gemini folder.
    const linkedGeminiHome = path.join(h.base, 'linked-gemini-account')
    mkdirSync(linkedGeminiHome, { recursive: true })
    symlinkSync(path.join(h.home, '.gemini'), path.join(linkedGeminiHome, '.gemini'), DIR_LINK_TYPE)

    const env = {
      [AGY_EXTRA_HOMES_ENV]: JSON.stringify([
        { agentId: 'antigravity~work', home: extraHome },
        { agentId: 'antigravity~shared', home: linkedGeminiHome },
      ]),
    }

    const watched = antigravityReader.locations(env, h.home, process.platform)
    expect(watched).toEqual([primaryConv])

    const first = await h.runScan(env)
    expect(first.plannedFiles).toBe(2)
    expect(first.committedIds).toEqual([primaryDb, primaryTranscript])
    expect(first.cursors).toEqual([
      { id: primaryTranscript, agent_id: 'antigravity' },
      { id: primaryDb, agent_id: 'antigravity' },
    ])

    // Re-scanning unchanged shared folders performs zero reads or commits.
    const second = await h.runScan(env)
    expect(second.plannedFiles).toBe(0)
    expect(second.committedIds).toEqual([])
    expect(second.cursors).toHaveLength(2)

    // Updating the shared .db still plans and commits it only once.
    createConversationDb(primaryDb, SID, 600)
    utimesSync(primaryDb, (T0 + MINUTE) / 1000, (T0 + MINUTE) / 1000)
    const third = await h.runScan(env)
    expect(third.plannedFiles).toBe(1)
    expect(third.committedIds).toEqual([primaryDb])
    expect(third.cursors).toHaveLength(2)
  })

  it('deduplicates individually symlinked .db and transcript.jsonl files across separate folders', async () => {
    if (process.platform === 'win32') return

    const h = createHarness()
    const primaryConv = path.join(h.primaryRoot, 'conversations')
    const primaryDb = path.join(primaryConv, `${SID}.db`)
    createConversationDb(primaryDb, SID, 300)

    const primaryLogDir = path.join(h.primaryRoot, 'brain', SID2, '.system_generated', 'logs')
    mkdirSync(primaryLogDir, { recursive: true })
    const primaryTranscript = path.join(primaryLogDir, 'transcript.jsonl')
    writeFileSync(
      primaryTranscript,
      `${JSON.stringify({ step_index: 0, model: 'gemini-3-pro', input_tokens: 180, output_tokens: 18 })}\n`,
      'utf8',
    )

    // Secondary account has distinct conversations/ and brain/ directories containing symlinked files.
    const extraHome = path.join(h.base, 'extra-files')
    const extraConv = path.join(extraHome, '.gemini', 'antigravity-cli', 'conversations')
    const extraLogDir = path.join(
      extraHome,
      '.gemini',
      'antigravity-cli',
      'brain',
      SID2,
      '.system_generated',
      'logs',
    )
    mkdirSync(extraConv, { recursive: true })
    mkdirSync(extraLogDir, { recursive: true })
    symlinkSync(primaryDb, path.join(extraConv, `${SID}.db`))
    symlinkSync(primaryTranscript, path.join(extraLogDir, 'transcript.jsonl'))

    const env = {
      [AGY_EXTRA_HOMES_ENV]: JSON.stringify([{ agentId: 'antigravity~work', home: extraHome }]),
    }

    // Distinct conversations directories are both watched, while each underlying file is scanned once.
    const watched = antigravityReader.locations(env, h.home, process.platform)
    expect(watched).toEqual([primaryConv, extraConv])

    const result = await h.runScan(env)
    expect(result.plannedFiles).toBe(2)
    expect(result.committedIds).toEqual([primaryDb, primaryTranscript])
    expect(result.cursors).toHaveLength(2)
  })

  function sameSessionAccounts(shared: 'files' | 'directory' | 'none', linkedId = SID) {
    const h = createHarness()
    const extraHome = path.join(h.base, 'second')
    const extraRoot = path.join(extraHome, '.gemini', 'antigravity-cli')
    const env = {
      [AGY_EXTRA_HOMES_ENV]: JSON.stringify([{ agentId: 'antigravity~work', home: extraHome }]),
    }
    const primaryConv = path.join(h.primaryRoot, 'conversations')
    const extraConv = path.join(extraRoot, 'conversations')
    const db = path.join(primaryConv, `${SID}.db`)
    createConversationDb(db, SID, 100)
    const transcript = (root: string) =>
      path.join(root, 'brain', SID, '.system_generated', 'logs', 'transcript.jsonl')
    const log = transcript(extraRoot)
    mkdirSync(path.dirname(log), { recursive: true })
    // Same usage as step 0 in the database, but the transcript numbers it differently.
    const line = JSON.stringify({ step_index: 7, input_tokens: 100, output_tokens: 10 }) + '\n'
    if (shared === 'files') {
      mkdirSync(extraConv, { recursive: true })
      symlinkSync(db, path.join(extraConv, `${linkedId}.db`))
      const primaryLog = transcript(h.primaryRoot)
      mkdirSync(path.dirname(primaryLog), { recursive: true })
      writeFileSync(primaryLog, line)
      symlinkSync(primaryLog, log)
    } else {
      if (shared === 'directory') symlinkSync(primaryConv, extraConv, DIR_LINK_TYPE)
      writeFileSync(log, line)
    }
    return { ...h, env, db, log, primaryConv, extraConv, extraRoot }
  }

  it.skipIf(process.platform === 'win32')(
    'counts a shared database once even when the linked transcript uses different step IDs',
    async () => {
      const h = sameSessionAccounts('files')
      const first = await h.runScan(h.env)
      expect(first.committedIds).toEqual([h.db])
      expect(first.usage).toEqual([{ agent_id: 'antigravity', input: 100 }])
      expect((await h.runScan(h.env)).plannedFiles).toBe(0)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'skips the same transcript even when the database link has a different session ID',
    async () => {
      const h = sameSessionAccounts('files', SID2)
      const first = await h.runScan(h.env)
      expect(first.committedIds).toEqual([h.db])
      expect(first.usage).toEqual([{ agent_id: 'antigravity', input: 100 }])
      const next = await h.runScan(h.env)
      expect(next.committedIds).toEqual([])
      expect(next.usage).toEqual(first.usage)
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'skips the linked transcript when only the second conversations directory becomes unreadable',
    async () => {
      const h = sameSessionAccounts('files')
      const first = await h.runScan(h.env)
      expect(first.committedIds).toEqual([h.db])
      expect(first.usage).toEqual([{ agent_id: 'antigravity', input: 100 }])
      chmodSync(h.extraConv, 0o000)
      try {
        const next = await h.runScan(h.env)
        expect(next.committedIds).toEqual([])
        expect(next.usage).toEqual(first.usage)
      } finally {
        chmodSync(h.extraConv, 0o700)
      }
    },
  )

  it.each(['first', 'second'])(
    'skips a shared brain transcript when only the %s account has the database',
    async (owner) => {
      const h = sameSessionAccounts('none')
      symlinkSync(path.join(h.extraRoot, 'brain'), path.join(h.primaryRoot, 'brain'), DIR_LINK_TYPE)
      mkdirSync(h.extraConv, { recursive: true })
      const db = owner === 'first' ? h.db : path.join(h.extraConv, `${SID}.db`)
      if (owner === 'second') renameSync(h.db, db)
      const first = await h.runScan(h.env)
      expect(first.committedIds).toEqual([db])
      const agent = owner === 'first' ? 'antigravity' : 'antigravity~work'
      expect(first.usage).toEqual([{ agent_id: agent, input: 100 }])
      const next = await h.runScan(h.env)
      expect(next.committedIds).toEqual([])
      expect(next.usage).toEqual(first.usage)
    },
  )

  it('reads a transcript when the drive does not support realpath', async () => {
    const t = setup()
    const logs = path.join(t.root, 'brain', SID, '.system_generated', 'logs')
    mkdirSync(logs, { recursive: true })
    const file = path.join(logs, 'transcript.jsonl')
    const line = JSON.stringify({ step_index: 7, input_tokens: 100, output_tokens: 10 })
    writeFileSync(file, line + '\n')

    const error = Object.assign(new Error('realpath not supported'), { code: 'ENOTSUP' })
    vi.mocked(realpath).mockRejectedValue(error)
    try {
      await t.scan()
      expect(realpath).toHaveBeenCalledWith(file)
      expect(t.rows()).toEqual({ 7: 100 })
    } finally {
      vi.mocked(realpath).mockReset()
    }
  })

  it('counts two independent transcript files with the same session ID', async () => {
    const h = sameSessionAccounts('none')
    rmSync(h.db)
    const dir = path.join(h.primaryRoot, 'brain', SID, '.system_generated', 'logs')
    mkdirSync(dir, { recursive: true })
    const log = path.join(dir, 'transcript.jsonl')
    writeFileSync(log, JSON.stringify({ step_index: 0, input_tokens: 50, output_tokens: 5 }) + '\n')
    const first = await h.runScan(h.env)
    expect(first.committedIds).toEqual([log, h.log])
    expect(first.usage).toEqual([
      { agent_id: 'antigravity', input: 50 },
      { agent_id: 'antigravity~work', input: 100 },
    ])
    const next = await h.runScan(h.env)
    expect(next.committedIds).toEqual([])
    expect(next.usage).toEqual(first.usage)
  })

  it('covers independent transcripts of accounts sharing only conversations', async () => {
    const h = sameSessionAccounts('directory')
    expect((await h.runScan(h.env)).committedIds).toEqual([h.db])
    expect((await h.runScan(h.env)).plannedFiles).toBe(0)
  })

  it.skipIf(process.platform === 'win32')(
    'uses the saved cursor for every file alias while the shared database is not ready',
    async () => {
      const h = sameSessionAccounts('files')
      await h.runScan({})
      writeFileSync(`${h.db}-journal`, Buffer.alloc(64, 1))
      const next = await h.runScan(h.env, undefined, process.platform, true)
      expect(next.committedIds).toEqual([])
      expect(next.usage).toEqual([{ agent_id: 'antigravity', input: 100 }])
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'covers every account when a shared conversations directory cannot be listed',
    async () => {
      const h = sameSessionAccounts('directory')
      await h.runScan({})
      chmodSync(h.primaryConv, 0o000)
      try {
        expect((await h.runScan(h.env)).committedIds).toEqual([])
      } finally {
        chmodSync(h.primaryConv, 0o700)
      }
    },
  )

  it('still counts a transcript with the same session ID in an independent account', async () => {
    const h = sameSessionAccounts('none')
    const result = await h.runScan(h.env)
    expect(result.committedIds).toEqual([h.db, h.log])
    expect(result.usage).toEqual([
      { agent_id: 'antigravity', input: 100 },
      { agent_id: 'antigravity~work', input: 100 },
    ])
  })

  it('deduplicates case-variant paths on win32 and darwin while preserving case-sensitive paths on linux', async () => {
    const h = createHarness()
    const primaryConv = path.join(h.primaryRoot, 'conversations')
    const primaryDb = path.join(primaryConv, `${SID}.db`)
    createConversationDb(primaryDb, SID, 500)

    // Create an extra directory whose path differs only in letter case from an alias root.
    const upperHome = path.join(h.base, 'SharedCase')
    const lowerHome = path.join(h.base, 'sharedcase')
    const upperConv = path.join(upperHome, '.gemini', 'antigravity-cli', 'conversations')
    const lowerConv = path.join(lowerHome, '.gemini', 'antigravity-cli', 'conversations')
    mkdirSync(upperConv, { recursive: true })
    createConversationDb(path.join(upperConv, `${SID2}.db`), SID2, 700)

    // On case-sensitive filesystems (Linux), create both directories to test case-folding rules;
    // on case-insensitive filesystems (macOS/Windows), lowerHome already aliases upperHome.
    const caseSensitiveFs = (() => {
      try {
        statSync(lowerConv)
        return false
      } catch {
        return true
      }
    })()
    if (caseSensitiveFs) {
      mkdirSync(lowerConv, { recursive: true })
      createConversationDb(path.join(lowerConv, `${SID2}.db`), SID2, 700)
    }

    const env = {
      [AGY_EXTRA_HOMES_ENV]: JSON.stringify([
        { agentId: 'antigravity~one', home: upperHome },
        { agentId: 'antigravity~two', home: lowerHome },
      ]),
    }

    // On case-insensitive platforms (darwin / win32), case-variant paths collapse to a single watched
    // directory and a single scan.
    const caseInsensitivePlatform = process.platform === 'win32' ? 'win32' : 'darwin'
    const foldedLocations = antigravityReader.locations(env, h.home, caseInsensitivePlatform)
    expect(foldedLocations).toEqual([primaryConv, upperConv])

    const foldedScan = await h.runScan(env, undefined, caseInsensitivePlatform)
    expect(foldedScan.plannedFiles).toBe(2)
    expect(foldedScan.committedIds).toEqual([primaryDb, path.join(upperConv, `${SID2}.db`)])

    // On linux with a case-sensitive filesystem, genuinely distinct directories remain separate.
    if (caseSensitiveFs && process.platform !== 'win32') {
      const linuxLocations = antigravityReader.locations(env, h.home, 'linux')
      expect(linuxLocations).toEqual([primaryConv, upperConv, lowerConv])
    }

    // On win32, case-variant and mixed-separator fallback paths deduplicate cleanly.
    const winLocations = antigravityReader.locations(
      { ANTIGRAVITY_GEMINI_DIR: 'C:/Users/Alice/.gemini' },
      'c:\\users\\alice',
      'win32',
      ['C:\\Users\\ALICE\\.gemini\\antigravity-cli\\conversations'],
    )
    expect(winLocations).toEqual([
      'C:\\Users\\Alice\\.gemini\\antigravity-cli\\conversations',
      'C:\\Users\\Alice\\.gemini\\antigravity\\conversations',
    ])
  })
})
