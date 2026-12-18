// What the usage database keeps of currencies: the upgrade that added them, the prices turns are
// billed at, the same prices found for the agents' logs, and the costs read back from the threads.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelPrice } from '@shared/providers'
import type { TokenTotals } from '@shared/thread'
import type { TurnUsage } from '@shared/turn-usage'
import { partsTotal, type TokenParts } from '@shared/usage'
import { inUsageWorker } from '../testing/usage-worker'
import type { BilledTurns } from '../threads/model'
import { SCHEMA_VERSION, UsageDb, type SourceMap } from './db'
import { UsageManager } from './manager'
import { PRICES, type UsageRow } from './model'
import { buildTurnUsage, recordRows, storedCosts, type RecordedTurn } from './record'
import { UsageStore } from './store'

const dirs: string[] = []

function tempFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-usage-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'state'))
  return path.join(dir, 'state', 'usage.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const quiet = () => {}
const AT = Date.UTC(2026, 11, 1, 8, 0, 0)
const MINUTE = 60_000
const KETTU: SourceMap = { 'claude-code': 'kettu' }
const LOGS: SourceMap = { 'claude-code': 'log' }
/** A model with a dollar list price, which a provider may sell at another. */
const LISTED = 'claude-opus-5-5'
const YUAN: ModelPrice = { currency: 'CNY', input: 8, output: 32, cacheRead: 2 }

/** Version 8's schema, as the released apps wrote it. */
const V8 = `
  CREATE TABLE usage (
    key TEXT PRIMARY KEY, source TEXT NOT NULL, agent_id TEXT NOT NULL, session_id TEXT,
    project TEXT, model TEXT NOT NULL, at INTEGER NOT NULL, input INTEGER NOT NULL,
    output INTEGER NOT NULL, reasoning INTEGER, cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL, cache_write_1h INTEGER NOT NULL, turn INTEGER NOT NULL, cost REAL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX usage_by_agent ON usage (source, agent_id);
  CREATE TABLE buckets (
    quarter INTEGER NOT NULL, source TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT NOT NULL,
    project TEXT NOT NULL, reported INTEGER NOT NULL DEFAULT 0, rows INTEGER NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL,
    cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cache_write_1h INTEGER NOT NULL,
    turns INTEGER NOT NULL, cost REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE cursors (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
    offset INTEGER NOT NULL, tail INTEGER, state TEXT, seen_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cursors_by_agent ON cursors (agent_id);
  PRAGMA user_version = 8;
`

interface OldRow {
  key: string
  source: 'kettu' | 'log'
  model: string
  input: number
  cacheRead: number
  cost: number | null
}

const OLD_ROWS: OldRow[] = [
  {
    key: 'ob:s1:e1:deepseek-v4',
    source: 'kettu',
    model: 'deepseek-v4',
    input: 900,
    cacheRead: 90,
    cost: null,
  },
  {
    key: `ob:s1:e2:${LISTED}`,
    source: 'kettu',
    model: LISTED,
    input: 1000,
    cacheRead: 500,
    cost: null,
  },
  {
    key: 'claude:1',
    source: 'log',
    model: LISTED,
    input: 2000,
    cacheRead: 100,
    cost: null,
  },
  { key: 'claude:2', source: 'log', model: 'sold-by-log', input: 70, cacheRead: 0, cost: 0.25 },
]

/** A version 8 file with a row per bucket. */
function oldFile(): string {
  const file = tempFile()
  const db = new DatabaseSync(file)
  db.exec(V8)
  const usage = db.prepare(
    `INSERT INTO usage VALUES (?, ?, 'claude-code', 'acp', '/p', ?, ?, ?, 10, NULL, ?, 0, 0, ?, ?)`,
  )
  const bucket = db.prepare(
    `INSERT INTO buckets VALUES (?, ?, 'claude-code', ?, '/p', ?, 1, ?, 10, 0, ?, 0, 0, ?, ?)`,
  )
  for (const row of OLD_ROWS) {
    const turn = row.source === 'kettu' ? 1 : 0
    usage.run(row.key, row.source, row.model, AT, row.input, row.cacheRead, turn, row.cost)
    bucket.run(
      AT / 900_000,
      row.source,
      row.model,
      row.cost === null ? 0 : 1,
      row.input,
      row.cacheRead,
      turn,
      row.cost ?? 0,
    )
  }
  db.close()
  return file
}

function sumsOf(db: UsageDb, sources: SourceMap): TokenParts {
  return db.totals(AT - 86_400_000, AT + 86_400_000, sources)[0]!
}

const inCurrency = (sum: TokenParts, currency: string) =>
  sum.currencies?.find((part) => part.currency === currency)

function listPrice(input: number, output: number, cacheRead: number): number {
  const price = PRICES.models[LISTED]!
  return input * price.input + output * price.output + cacheRead * price.cacheRead
}

/** Every bucket must hold what its rows add up to, whatever moved between them. */
function expectBucketsToMatch(file: string): void {
  const db = new DatabaseSync(file)
  const bucket = `quarter, source, agent_id, model, project, reported, currency`
  const summed = db
    .prepare(
      `SELECT at / 900000 AS quarter, source, agent_id, model, COALESCE(project, '') AS project,
        CASE WHEN cost IS NULL THEN 0 WHEN saved IS NULL THEN 1 ELSE 2 END AS reported, currency,
        COUNT(*) AS rows, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cache_read,
        SUM(turn) AS turns, ROUND(COALESCE(SUM(cost), 0), 9) AS cost,
        ROUND(COALESCE(SUM(saved), 0), 9) AS saved
      FROM usage GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2, 3, 4, 5, 6, 7`,
    )
    .all()
  const kept = db
    .prepare(
      `SELECT ${bucket}, rows, input, output, cache_read, turns, ROUND(cost, 9) AS cost,
        ROUND(saved, 9) AS saved
      FROM buckets ORDER BY ${bucket}`,
    )
    .all()
  db.close()
  expect(kept).toEqual(summed)
}

const tokensOf = (input: number, output: number, cacheRead = 0): TokenTotals => ({
  total: input + output + cacheRead,
  input,
  output,
  thought: null,
  cacheRead,
  cacheWrite: null,
})

const versionOf = (file: string): number => {
  const db = new DatabaseSync(file)
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
  db.close()
  return version
}

function turn(over: Partial<RecordedTurn> = {}): UsageRow[] {
  return recordRows({
    sessionId: 's1',
    acpSessionId: 'acp',
    agentId: 'claude-code',
    project: '/p',
    turnEntryId: 'e9',
    at: AT + 10 * MINUTE,
    startedAt: AT,
    tokens: null,
    models: [
      {
        model: 'deepseek-v4',
        tokens: tokensOf(1_000_000, 100_000, 200_000),
      },
    ],
    model: null,
    priceOf: (model) => (model === 'deepseek-v4' ? YUAN : null),
    ...over,
  })
}

const logRow = (over: Partial<UsageRow> = {}): UsageRow => ({
  key: 'claude:log-1',
  source: 'log',
  agentId: 'claude-code',
  sessionId: 'acp',
  project: '/p',
  model: 'deepseek-v4',
  at: AT + 5 * MINUTE,
  input: 1_000_000,
  output: 100_000,
  reasoning: null,
  cacheRead: 200_000,
  cacheWrite: 0,
  cacheWrite1h: 0,
  turn: 0,
  ...over,
})

describe('the usage database upgrade to version 9', () => {
  it('starts a new file at the current version with nothing to read back', () => {
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('created')
    expect(db.awaitsTurnCosts()).toBe(false)
    expect(db.totals(0, AT, KETTU)).toEqual([])
    db.close()
    expect(versionOf(file)).toBe(SCHEMA_VERSION)
  })

  it('keeps every row and figure of an old file as it was', () => {
    const file = oldFile()
    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('ok')
    const record = sumsOf(db, KETTU)
    expect(record).toEqual({
      agentId: 'claude-code',
      input: 1900,
      output: 20,
      reasoning: 0,
      cacheRead: 590,
      cacheWrite: 0,
      requests: 2,
      turns: 2,
      cost: expect.closeTo(listPrice(1000, 10, 500), 9) as number,
      unpricedTokens: 1000,
      cacheSaved: expect.closeTo(
        500 * (PRICES.models[LISTED]!.input - PRICES.models[LISTED]!.cacheRead),
        9,
      ) as number,
    })
    expect(sumsOf(db, LOGS).cost).toBeCloseTo(listPrice(2000, 10, 100) + 0.25, 9)
    expect(db.awaitsTurnCosts()).toBe(true)
    db.close()
    expectBucketsToMatch(file)
    expect(versionOf(file)).toBe(SCHEMA_VERSION)
  })

  it('leaves an old file whole when it stops halfway, and finishes on the next open', () => {
    const file = oldFile()
    const blocked = new DatabaseSync(file)
    // Its last table is in the way, after the columns were added and the buckets copied.
    blocked.exec('CREATE VIEW upkeep AS SELECT 1 AS task')
    blocked.close()
    expect(() => UsageDb.open(file, quiet)).toThrow()

    const after = new DatabaseSync(file)
    expect(after.prepare('PRAGMA user_version').get()!.user_version).toBe(8)
    const columns = (table: string) =>
      after
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name)
    expect(columns('usage')).not.toContain('currency')
    expect(columns('buckets')).not.toContain('currency')
    expect(after.prepare('SELECT COUNT(*) AS n FROM usage').get()!.n).toBe(OLD_ROWS.length)
    expect(after.prepare('SELECT COUNT(*) AS n FROM buckets').get()!.n).toBe(OLD_ROWS.length)
    after.exec('DROP VIEW upkeep')
    after.close()

    const db = UsageDb.open(file, quiet)
    expect(sumsOf(db, KETTU).input).toBe(1900)
    db.close()
    expectBucketsToMatch(file)
  })

  it('changes nothing when it runs again over a file that has it', () => {
    const file = oldFile()
    const first = UsageDb.open(file, quiet)
    first.write(turn())
    const before = sumsOf(first, KETTU)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA user_version = 8')
    raw.close()

    const again = UsageDb.open(file, quiet)
    expect(again.status).toBe('ok')
    expect(sumsOf(again, KETTU)).toEqual(before)
    expect(inCurrency(before, 'CNY')!.cost).toBeGreaterThan(0)
    again.close()
    expectBucketsToMatch(file)
  })
})

describe("turns billed at a provider's own price", () => {
  it('sums each currency on its own and leaves the dollar figures as they were', () => {
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    const models = [
      {
        model: 'deepseek-v4',
        tokens: tokensOf(1_000_000, 100_000, 200_000),
      },
      { model: LISTED, tokens: tokensOf(1000, 100) },
    ]
    db.write(turn({ models }))
    const billed = sumsOf(db, KETTU)
    expect(billed.turns).toBe(1)
    expect(inCurrency(billed, 'CNY')).toMatchObject({
      input: 1_000_000,
      cost: expect.closeTo(8 + 3.2 + 0.4, 9) as number,
      cacheSaved: expect.closeTo(0.2 * 6, 9) as number,
      unpricedTokens: 0,
    })
    expect(inCurrency(billed, 'USD')).toMatchObject({
      input: 1000,
      cost: expect.closeTo(listPrice(1000, 100, 0), 9) as number,
    })
    const { currencies, ...dollars } = billed
    expect(currencies!.reduce((sum, part) => sum + partsTotal(part), 0)).toBe(partsTotal(billed))
    db.close()

    const plain = UsageDb.open(tempFile(), quiet)
    plain.write(turn({ models, priceOf: undefined }))
    expect(sumsOf(plain, KETTU)).toEqual(dollars)
    plain.close()
    expectBucketsToMatch(file)
  })

  it("splits a model sold in two currencies, and uses a provider's own dollar price", () => {
    const db = UsageDb.open(tempFile(), quiet)
    const tokens = tokensOf(1_000_000, 0)
    const models = [{ model: LISTED, tokens }]
    db.write(turn({ turnEntryId: 'a', models, priceOf: () => YUAN }))
    db.write(
      turn({
        turnEntryId: 'b',
        models,
        priceOf: () => ({ currency: 'usd', input: 1, output: 2 }),
      }),
    )
    const [model] = db.summary([AT, AT + 86_400_000], AT, AT + 86_400_000, KETTU).models
    expect(inCurrency(model!, 'CNY')!.cost).toBeCloseTo(8, 9)
    expect(inCurrency(model!, 'USD')!.cost).toBeCloseTo(1, 9)
    db.close()
  })

  it('gives a thread without stored usage the amount and currency of its row', () => {
    const db = UsageDb.open(tempFile(), quiet)
    db.write(turn())
    const usage = db.sessionTurnUsage('s1')['e9']!
    expect(usage.costUsd).toBeNull()
    expect(usage.otherCosts).toEqual([
      { currency: 'CNY', amount: expect.closeTo(11.6, 9) as number },
    ])
    db.close()
  })
})

describe("a turn's requests in the agent's log", () => {
  it("are billed at the turn's price, read before its end or after", () => {
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    db.write([logRow()])
    expect(sumsOf(db, LOGS)).toMatchObject({ cost: null, unpricedTokens: 1_300_000 })
    db.write(turn())
    db.write([logRow({ key: 'claude:log-2', at: AT + 10 * MINUTE })])
    const sum = sumsOf(db, LOGS)
    expect(inCurrency(sum, 'CNY')).toMatchObject({
      requests: 2,
      cost: expect.closeTo(2 * 11.6, 9) as number,
      cacheSaved: expect.closeTo(2.4, 9) as number,
    })
    expect(inCurrency(sum, 'USD')).toBeUndefined()
    // What other clients read stays the same: no list price in dollars.
    expect(sum).toMatchObject({ cost: null, unpricedTokens: 2_600_000 })
    db.close()
    expectBucketsToMatch(file)
  })

  it('keep the list price when the session, the model or the time is another', () => {
    const db = UsageDb.open(tempFile(), quiet)
    db.write(turn())
    db.write([
      logRow({ key: 'other-session', sessionId: 'acp-2' }),
      logRow({ key: 'no-session', sessionId: null }),
      logRow({ key: 'other-model', model: LISTED }),
      logRow({ key: 'before', at: AT - 1 }),
      logRow({ key: 'after', at: AT + 10 * MINUTE + 1 }),
    ])
    expect(sumsOf(db, LOGS).currencies).toBeUndefined()
    db.close()
  })

  it('are billed again when the logs are read afresh, until the record is cleared', () => {
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    db.write(turn())
    db.write([logRow()])
    db.removeLogs('claude-code')
    db.write([logRow()])
    expect(inCurrency(sumsOf(db, LOGS), 'CNY')!.cost).toBeCloseTo(11.6, 9)
    db.clearRecord()
    db.removeLogs('claude-code')
    db.write([logRow()])
    expect(sumsOf(db, LOGS).currencies).toBeUndefined()
    db.close()
    expectBucketsToMatch(file)
  })

  it('grow with their message at the same price', () => {
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    db.write(turn())
    db.write([logRow({ output: 1 })])
    db.write([logRow()])
    db.write([logRow()])
    expect(inCurrency(sumsOf(db, LOGS), 'CNY')).toMatchObject({
      requests: 1,
      cost: expect.closeTo(11.6, 9) as number,
    })
    db.close()
    expectBucketsToMatch(file)
  })
})

describe('the costs read back from the threads after the upgrade', () => {
  /** A stored turn of `row`, as the app that wrote version 8 kept it in its `turn_end`. */
  const storedTurn = (row: OldRow, price: ModelPrice): TurnUsage => {
    const { model, input, cacheRead } = row
    const tokens = tokensOf(input, 10, cacheRead)
    const rows = recordRows({
      ...{ sessionId: 's1', acpSessionId: 'acp', agentId: 'claude-code', project: '/p' },
      ...{ turnEntryId: '_', at: AT, tokens: null, models: [{ model, tokens }], model: null },
    })
    return buildTurnUsage(rows, { priceOf: () => price })!
  }

  const open = (
    file: string,
    billedTurns: (after: string | null) => Promise<BilledTurns> | null,
  ) => {
    const store = new UsageStore({
      file,
      createWorker: (dbFile) => inUsageWorker(dbFile),
      log: quiet,
      onChanged: quiet,
      onProgress: quiet,
      onStatus: quiet,
    })
    const manager = new UsageManager({
      store,
      readers: [],
      fromComputer: false,
      platform: 'darwin',
      home: '/home/u',
      env: async () => ({}),
      isScratch: () => false,
      billedTurns,
      log: quiet,
      changed: quiet,
      status: quiet,
      timings: { firstScanMs: 0 },
    })
    return { store, manager }
  }

  it('finishes what an earlier run left, and counts nothing twice', async () => {
    const file = oldFile()
    const turns = [
      {
        sessionId: 's1',
        entryId: 'e1',
        usage: storedTurn(OLD_ROWS[0]!, YUAN),
      },
      {
        sessionId: 's1',
        entryId: 'e2',
        usage: storedTurn(OLD_ROWS[1]!, { currency: 'USD', input: 1, output: 1 }),
      },
    ]
    // The first run loses the threads after a page.
    const first = open(file, (after) =>
      after === null ? Promise.resolve({ turns: [turns[0]!], next: 's1' }) : null,
    )
    first.manager.start()
    await vi.waitFor(async () => {
      const total = await first.manager.total(AT - 86_400_000, AT + 86_400_000)
      expect(total.currencies?.some((part) => part.currency === 'CNY')).toBe(true)
    })
    expect(await first.store.awaitsTurnCosts()).toBe(true)
    await first.manager.close()

    const second = open(file, () => Promise.resolve({ turns, next: null }))
    second.manager.start()
    await vi.waitFor(async () => expect(await second.store.awaitsTurnCosts()).toBe(false))
    const total = await second.manager.total(AT - 86_400_000, AT + 86_400_000)
    const cost = (currency: string) =>
      total.currencies!.find((part) => part.currency === currency)!.cost
    expect(cost('CNY')).toBeCloseTo((900 * 8 + 10 * 32 + 90 * 2) / 1e6, 12)
    expect(cost('USD')).toBeCloseTo((1000 + 10 + 500) / 1e6, 12)
    expect(total.requests).toBe(2)
    await second.manager.close()
    expectBucketsToMatch(file)
  })

  it('leaves a row alone whose tokens differ, or whose turn was priced from the list', () => {
    const file = oldFile()
    const db = UsageDb.open(file, quiet)
    const before = sumsOf(db, KETTU)
    const grown = storedTurn({ ...OLD_ROWS[0]!, input: 901 }, YUAN)
    const listed = { ...storedTurn(OLD_ROWS[1]!, { ...YUAN, currency: 'USD' }), pricesAsOf: 'then' }
    const costs = [...storedCosts('s1', 'e1', grown), ...storedCosts('s1', 'e2', listed)]
    expect(db.restoreTurnCosts(costs, true)).toBe(0)
    expect(sumsOf(db, KETTU)).toEqual(before)
    expect(db.awaitsTurnCosts()).toBe(false)
    db.close()
  })
})
