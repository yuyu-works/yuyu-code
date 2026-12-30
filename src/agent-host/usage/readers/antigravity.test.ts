import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { inUsageWorker } from '../../testing/usage-worker'
import { UsageDb } from '../db'
import { UsageManager } from '../manager'
import type { ScanContext } from '../model'
import { UsageStore } from '../store'
import { antigravityReader } from './antigravity'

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
