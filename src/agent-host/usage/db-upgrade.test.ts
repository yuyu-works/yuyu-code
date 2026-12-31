// Verifies upgrading the usage database to version 12 from all four historical schemas
// (base v8, multi-currency v9, upstream v9, upstream v10) and re-running upgrades idempotently.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelPrice } from '@shared/providers'
import type { TokenTotals } from '@shared/thread'
import type { TokenParts } from '@shared/usage'
import { SCHEMA_VERSION, UsageDb, type SourceMap } from './db'
import { PRICES, QUARTER_MS, type UsageRow } from './model'
import { recordRows, type RecordedTurn } from './record'

const dirs: string[] = []

function tempFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-usage-upgrade-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'state'))
  return path.join(dir, 'state', 'usage.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const quiet = () => {}
const DAY = 86_400_000
const AT = Date.UTC(2026, 11, 15, 8, 0, 0)
const QUARTER = Math.floor(AT / QUARTER_MS)
const MINUTE = 60_000
const LISTED = 'claude-opus-5-5'
const HAIKU = 'claude-haiku-4-5'
const UNLISTED = 'deepseek-v4'
const YUAN: ModelPrice = { currency: 'CNY', input: 8, output: 32, cacheRead: 2 }
const KETTU: SourceMap = { 'claude-code': 'kettu', codex: 'kettu' }
const LOGS: SourceMap = { 'claude-code': 'log', codex: 'log' }

const CLAUDE_KEYS = "source = 'log' AND key >= 'claude' AND key < 'claudf'"

/** Version 8 schema (shared baseline). */
const SCHEMA_BASE_V8 = `
  CREATE TABLE usage (
    key         TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    session_id  TEXT,
    project     TEXT,
    model       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turn        INTEGER NOT NULL,
    cost        REAL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX usage_by_agent ON usage (source, agent_id);
  CREATE TABLE buckets (
    quarter     INTEGER NOT NULL,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    model       TEXT NOT NULL,
    project     TEXT NOT NULL,
    reported    INTEGER NOT NULL DEFAULT 0,
    rows        INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER NOT NULL,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turns       INTEGER NOT NULL,
    cost        REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE cursors (
    id        TEXT PRIMARY KEY,
    agent_id  TEXT NOT NULL,
    size      INTEGER NOT NULL,
    mtime_ns  INTEGER NOT NULL,
    offset    INTEGER NOT NULL,
    tail      INTEGER,
    state     TEXT,
    seen_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cursors_by_agent ON cursors (agent_id);
  PRAGMA user_version = 8;
`

/** Multi-currency version 9 schema. */
const SCHEMA_OURS_V9 = `
  CREATE TABLE usage (
    key         TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    session_id  TEXT,
    project     TEXT,
    model       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turn        INTEGER NOT NULL,
    cost        REAL,
    currency    TEXT NOT NULL DEFAULT 'USD',
    saved       REAL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX usage_by_agent ON usage (source, agent_id);
  CREATE TABLE buckets (
    quarter     INTEGER NOT NULL,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    model       TEXT NOT NULL,
    project     TEXT NOT NULL,
    reported    INTEGER NOT NULL DEFAULT 0,
    currency    TEXT NOT NULL DEFAULT 'USD',
    rows        INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER NOT NULL,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turns       INTEGER NOT NULL,
    cost        REAL NOT NULL DEFAULT 0,
    saved       REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported, currency)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE cursors (
    id        TEXT PRIMARY KEY,
    agent_id  TEXT NOT NULL,
    size      INTEGER NOT NULL,
    mtime_ns  INTEGER NOT NULL,
    offset    INTEGER NOT NULL,
    tail      INTEGER,
    state     TEXT,
    seen_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cursors_by_agent ON cursors (agent_id);
  CREATE TABLE IF NOT EXISTS turn_prices (
    session_id  TEXT NOT NULL,
    model       TEXT NOT NULL,
    from_at     INTEGER NOT NULL,
    to_at       INTEGER NOT NULL,
    currency    TEXT NOT NULL,
    input       REAL NOT NULL,
    output      REAL NOT NULL,
    cache_read  REAL,
    cache_write REAL,
    PRIMARY KEY (session_id, model, from_at)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS usage_log_sessions ON usage (session_id, at) WHERE source = 'log';
  CREATE TABLE IF NOT EXISTS upkeep (
    task        TEXT PRIMARY KEY
  ) STRICT, WITHOUT ROWID;
  PRAGMA user_version = 9;
`

/** Gap-tracking tables and indexes. */
const UPSTREAM_GAP_SCHEMA = `
  CREATE INDEX IF NOT EXISTS usage_claude_session ON usage (session_id) WHERE ${CLAUDE_KEYS};
  CREATE INDEX IF NOT EXISTS usage_kettu_session ON usage (session_id) WHERE source = 'kettu';
  CREATE TABLE IF NOT EXISTS totals (
    session_id TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    agent_id   TEXT NOT NULL,
    project    TEXT,
    at         INTEGER NOT NULL,
    until      INTEGER,
    start      INTEGER,
    base       INTEGER NOT NULL,
    models     TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS kin (
    session_id TEXT NOT NULL,
    other      TEXT NOT NULL,
    PRIMARY KEY (session_id, other)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS unsettled (
    session_id TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL
  ) STRICT, WITHOUT ROWID;
`

/** Upstream version 9 schema: version 8 plus gap-tracking tables, without currency columns. */
const SCHEMA_UPSTREAM_V9 = `
  ${SCHEMA_BASE_V8}
  ${UPSTREAM_GAP_SCHEMA}
  PRAGMA user_version = 9;
`

/** Upstream version 10 schema: gap-tracking tables and model-turn columns, without currency columns. */
const SCHEMA_UPSTREAM_V10 = `
  CREATE TABLE usage (
    key         TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    session_id  TEXT,
    project     TEXT,
    model       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turn        INTEGER NOT NULL,
    cost        REAL,
    model_turn  INTEGER NOT NULL DEFAULT 0
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX usage_by_agent ON usage (source, agent_id);
  CREATE TABLE buckets (
    quarter     INTEGER NOT NULL,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    model       TEXT NOT NULL,
    project     TEXT NOT NULL,
    reported    INTEGER NOT NULL DEFAULT 0,
    rows        INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER NOT NULL,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turns       INTEGER NOT NULL,
    cost        REAL NOT NULL DEFAULT 0,
    model_turns INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE cursors (
    id        TEXT PRIMARY KEY,
    agent_id  TEXT NOT NULL,
    size      INTEGER NOT NULL,
    mtime_ns  INTEGER NOT NULL,
    offset    INTEGER NOT NULL,
    tail      INTEGER,
    state     TEXT,
    seen_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cursors_by_agent ON cursors (agent_id);
  ${UPSTREAM_GAP_SCHEMA}
  PRAGMA user_version = 10;
`

function normalizeSql(sql: unknown): string {
  return String(sql ?? '')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .trim()
}

function tableOptions(sql: string): { strict: boolean; withoutRowid: boolean } {
  const upper = sql.toUpperCase()
  return {
    strict: /\bSTRICT\b/.test(upper),
    withoutRowid: /\bWITHOUT\s+ROWID\b/.test(upper),
  }
}

function indexWhere(sql: string): string | null {
  const match = /\bWHERE\s+(.+)$/i.exec(sql)
  return match ? normalizeSql(match[1]) : null
}

/** Captures every structural detail of a SQLite schema for exact equality checks. */
function schemaSnapshot(file: string) {
  const db = new DatabaseSync(file)
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    const tableRows = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
    const tables = Object.fromEntries(
      tableRows.map((t) => {
        const name = String(t.name)
        const columns = db
          .prepare('SELECT cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)')
          .all(name)
          .map((c) => ({
            cid: Number(c.cid),
            name: String(c.name),
            type: String(c.type),
            notnull: Number(c.notnull),
            dflt: c.dflt_value === null ? null : String(c.dflt_value),
            pk: Number(c.pk),
          }))
        return [name, { columns, options: tableOptions(String(t.sql ?? '')) }]
      }),
    )
    const indexRows = db
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
      )
      .all()
    const indexes = Object.fromEntries(
      indexRows.map((idx) => {
        const name = String(idx.name)
        const cols = db
          .prepare('SELECT seqno, name, desc, key FROM pragma_index_xinfo(?)')
          .all(name)
          .filter((c) => Number(c.key) === 1)
          .map((c) => ({ seqno: Number(c.seqno), name: String(c.name), desc: Number(c.desc) }))
        const sql = String(idx.sql ?? '')
        return [
          name,
          {
            table: String(idx.tbl_name),
            unique: /^CREATE\s+UNIQUE\s+INDEX\b/i.test(sql),
            columns: cols,
            where: indexWhere(sql),
          },
        ]
      }),
    )
    const triggers = db
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all()
      .map((tr) => ({
        name: String(tr.name),
        table: String(tr.tbl_name),
        sql: normalizeSql(tr.sql),
      }))
    return { version, tables, indexes, triggers }
  } finally {
    db.close()
  }
}

/** Dumps every table's rows in deterministic order to verify upgrade idempotency. */
function dumpAllTables(file: string): Record<string, unknown[]> {
  const db = new DatabaseSync(file)
  try {
    const names = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((r) => String(r.name))
    const dump: Record<string, unknown[]> = {}
    for (const name of names) {
      const cols = db
        .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(name)
        .map((c) => String(c.name))
      const stmt = db.prepare(
        `SELECT * FROM "${name}" ORDER BY ${cols.map((c) => `"${c}"`).join(', ')}`,
      )
      if (name === 'cursors') stmt.setReadBigInts(true)
      dump[name] = stmt.all()
    }
    return dump
  } finally {
    db.close()
  }
}

/** Verifies buckets match usage across every column, including currency, saved, and model_turns. */
function expectBucketsMatchUsage(file: string): void {
  const db = new DatabaseSync(file)
  try {
    const bucketKey = 'quarter, source, agent_id, model, project, reported, currency'
    const summed = db
      .prepare(
        `SELECT
          CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
               ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END AS quarter,
          source, agent_id, model, COALESCE(project, '') AS project,
          CASE WHEN cost IS NULL THEN 0 WHEN saved IS NULL THEN 1 ELSE 2 END AS reported,
          currency,
          COUNT(*) AS rows,
          SUM(input) AS input,
          SUM(output) AS output,
          COALESCE(SUM(reasoning), 0) AS reasoning,
          SUM(cache_read) AS cache_read,
          SUM(cache_write) AS cache_write,
          SUM(cache_write_1h) AS cache_write_1h,
          SUM(turn) AS turns,
          SUM(model_turn) AS model_turns,
          ROUND(COALESCE(SUM(cost), 0), 9) AS cost,
          ROUND(COALESCE(SUM(saved), 0), 9) AS saved
        FROM usage
        GROUP BY 1, 2, 3, 4, 5, 6, 7
        ORDER BY 1, 2, 3, 4, 5, 6, 7`,
      )
      .all()
    const kept = db
      .prepare(
        `SELECT ${bucketKey}, rows, input, output, reasoning, cache_read, cache_write,
          cache_write_1h, turns, model_turns, ROUND(cost, 9) AS cost, ROUND(saved, 9) AS saved
        FROM buckets
        ORDER BY ${bucketKey}`,
      )
      .all()
    expect(kept).toEqual(summed)
  } finally {
    db.close()
  }
}

function freshSchemaSnapshot() {
  const fresh = tempFile()
  const db = UsageDb.open(fresh, quiet)
  expect(db.status).toBe('created')
  db.close()
  return schemaSnapshot(fresh)
}

function listPrice(model: string, input: number, output: number, cacheRead: number): number {
  const price = PRICES.models[model]!
  return input * price.input + output * price.output + cacheRead * price.cacheRead
}

const inCurrency = (sum: TokenParts, currency: string) =>
  sum.currencies?.find((part) => part.currency === currency)

const tokensOf = (input: number, output: number, cacheRead = 0): TokenTotals => ({
  total: input + output + cacheRead,
  input,
  output,
  thought: null,
  cacheRead,
  cacheWrite: null,
})

function billedTurn(over: Partial<RecordedTurn> = {}): UsageRow[] {
  return recordRows({
    sessionId: 's-live',
    acpSessionId: 'acp-live',
    agentId: 'claude-code',
    project: '/work',
    turnEntryId: 'e-live',
    at: AT + 10 * MINUTE,
    startedAt: AT,
    tokens: null,
    models: [{ model: UNLISTED, tokens: tokensOf(1_000_000, 100_000, 200_000) }],
    model: null,
    priceOf: (model) => (model === UNLISTED ? YUAN : null),
    ...over,
  })
}

describe('usage database upgrade paths to version 12', () => {
  it('1. upgrades from base v8 to v12 with identical schema and preserved rows/costs', () => {
    const expected = freshSchemaSnapshot()
    expect(expected.version).toBe(SCHEMA_VERSION)
    expect(SCHEMA_VERSION).toBe(12)

    const file = tempFile()
    const raw = new DatabaseSync(file)
    raw.exec(SCHEMA_BASE_V8)
    const insUsage = raw.prepare(
      `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
       VALUES (?, ?, ?, ?, '/p', ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?)`,
    )
    const insBucket = raw.prepare(
      `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
        output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
       VALUES (?, ?, ?, ?, '/p', ?, 1, ?, ?, 0, ?, 0, 0, ?, ?)`,
    )
    // Multi-model Kettu turn (opus turn=1, haiku turn=0) + single-model unlisted Kettu turn.
    insUsage.run(
      `ob:s1:e1:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      LISTED,
      AT,
      1000,
      20,
      500,
      1,
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', LISTED, 0, 1000, 20, 500, 1, 0)
    insUsage.run(
      `ob:s1:e1:${HAIKU}`,
      'kettu',
      'claude-code',
      'acp-1',
      HAIKU,
      AT,
      400,
      10,
      0,
      0,
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', HAIKU, 0, 400, 10, 0, 0, 0)
    insUsage.run(
      `ob:s1:e2:${UNLISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      UNLISTED,
      AT + 1000,
      900,
      30,
      90,
      1,
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', UNLISTED, 0, 900, 30, 90, 1, 0)
    // Log rows: list-priced + log-reported USD cost + codex log row.
    insUsage.run('claude:m1', 'log', 'claude-code', 'acp-1', LISTED, AT, 2000, 50, 100, 0, null)
    insBucket.run(QUARTER, 'log', 'claude-code', LISTED, 0, 2000, 50, 100, 0, 0)
    insUsage.run('claude:m2', 'log', 'claude-code', 'acp-1', 'sold-by-log', AT, 70, 10, 0, 0, 0.25)
    insBucket.run(QUARTER, 'log', 'claude-code', 'sold-by-log', 1, 70, 10, 0, 0, 0.25)
    insUsage.run('codex:m1', 'log', 'codex', 'cx-1', 'gpt-5.4', AT, 300, 40, 0, 0, null)
    insBucket.run(QUARTER, 'log', 'codex', 'gpt-5.4', 0, 300, 40, 0, 0, 0)
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 100, 1000, 100, NULL, NULL, 1000)',
      )
      .run('/logs/claude.jsonl', 'claude-code')
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 200, 2000, 200, NULL, NULL, 2000)',
      )
      .run('/logs/codex.jsonl', 'codex')
    raw.close()

    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('ok')
    expect(db.awaitsTurnCosts()).toBe(true)
    expect(db.cursor('/logs/claude.jsonl')).toBeNull()
    expect(db.cursor('/logs/codex.jsonl')).not.toBeNull()

    const summary = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    expect(summary.days[0]).toMatchObject({ agentId: 'claude-code', turns: 2, requests: 3 })
    const byModel = Object.fromEntries(summary.models.map((m) => [m.model, m]))
    expect(byModel[LISTED]!.turns).toBe(1)
    expect(byModel[HAIKU]!.turns).toBe(1)
    expect(byModel[UNLISTED]!.turns).toBe(1)
    expect(byModel[LISTED]!.cost).toBeCloseTo(listPrice(LISTED, 1000, 20, 500), 9)
    expect(byModel[LISTED]!.currencies).toBeUndefined()

    const logTotals = Object.fromEntries(
      db.totals(AT - DAY, AT + DAY, LOGS).map((t) => [t.agentId, t]),
    )
    expect(logTotals['claude-code']!.cost).toBeCloseTo(listPrice(LISTED, 2000, 50, 100) + 0.25, 9)
    expect(logTotals.codex!.input).toBe(300)
    db.close()

    expect(schemaSnapshot(file)).toEqual(expected)
    expectBucketsMatchUsage(file)

    const check = new DatabaseSync(file)
    expect(check.prepare('SELECT COUNT(*) AS n FROM usage').get()!.n).toBe(6)
    expect(
      check
        .prepare('SELECT DISTINCT currency FROM usage')
        .all()
        .map((r) => r.currency),
    ).toEqual(['USD'])
    expect(
      check.prepare("SELECT session_id FROM unsettled WHERE agent_id = 'claude-code'").all(),
    ).toEqual([{ session_id: 'acp-1' }])
    check.close()
  })

  it('2. upgrades from our multi-currency v9 to v12, preserving currencies and separating model_turns by currency', () => {
    const expected = freshSchemaSnapshot()
    const file = tempFile()
    const raw = new DatabaseSync(file)
    raw.exec(SCHEMA_OURS_V9)
    const insUsage = raw.prepare(
      `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost, currency, saved)
       VALUES (?, ?, ?, ?, '/p', ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?, ?, ?)`,
    )
    const insBucket = raw.prepare(
      `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, currency, rows,
        input, output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost, saved)
       VALUES (?, ?, ?, ?, '/p', ?, ?, ?, ?, ?, 0, ?, 0, 0, ?, ?, ?)`,
    )
    // Turn e1: multi-model across currencies (LISTED USD list-priced turn=1, UNLISTED CNY provider-billed turn=0).
    insUsage.run(
      `ob:s1:e1:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      LISTED,
      AT,
      1000,
      20,
      500,
      1,
      null,
      'USD',
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', LISTED, 0, 'USD', 1, 1000, 20, 500, 1, 0, 0)
    insUsage.run(
      `ob:s1:e1:${UNLISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      UNLISTED,
      AT,
      1_000_000,
      100_000,
      200_000,
      0,
      11.6,
      'CNY',
      1.2,
    )
    insBucket.run(
      QUARTER,
      'kettu',
      'claude-code',
      UNLISTED,
      2,
      'CNY',
      1,
      1_000_000,
      100_000,
      200_000,
      0,
      11.6,
      1.2,
    )
    // Turn e2: LISTED billed in CNY (reported=2, currency='CNY', turn=1).
    insUsage.run(
      `ob:s1:e2:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      LISTED,
      AT + 1000,
      1_000_000,
      0,
      500_000,
      1,
      8.0,
      'CNY',
      1.0,
    )
    // Turn e3: LISTED billed in USD at provider price (reported=2, currency='USD', turn=1).
    insUsage.run(
      `ob:s1:e3:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      LISTED,
      AT + 2000,
      500_000,
      0,
      0,
      1,
      1.5,
      'USD',
      0.2,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', LISTED, 2, 'USD', 1, 500_000, 0, 0, 1, 1.5, 0.2)
    // Turn e4: multi-model where secondary row (turn=0) is LISTED billed in CNY (reported=2, currency='CNY')!
    // Must increment model_turns ONLY on LISTED's (reported=2, currency='CNY') bucket, NOT its USD buckets.
    insUsage.run(
      `ob:s1:e4:${HAIKU}`,
      'kettu',
      'claude-code',
      'acp-1',
      HAIKU,
      AT + 3000,
      500,
      50,
      0,
      1,
      null,
      'USD',
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', HAIKU, 0, 'USD', 1, 500, 50, 0, 1, 0, 0)
    insUsage.run(
      `ob:s1:e4:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-1',
      LISTED,
      AT + 3000,
      500_000,
      0,
      250_000,
      0,
      4.0,
      'CNY',
      0.5,
    )
    // Combined CNY bucket for LISTED (e2 + e4): 2 rows, turns=1, cost=12.0, saved=1.5.
    insBucket.run(
      QUARTER,
      'kettu',
      'claude-code',
      LISTED,
      2,
      'CNY',
      2,
      1_500_000,
      0,
      750_000,
      1,
      12.0,
      1.5,
    )
    // Stored turn_prices entry & cursors; upkeep intentionally empty (already completed on v9).
    raw
      .prepare(
        `INSERT INTO turn_prices (session_id, model, from_at, to_at, currency, input, output, cache_read, cache_write)
         VALUES ('acp-1', ?, ?, ?, 'CNY', 8, 32, 2, NULL)`,
      )
      .run(UNLISTED, AT - 1000, AT)
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 50, 500, 50, NULL, NULL, 500)',
      )
      .run('/logs/claude-v9.jsonl', 'claude-code')
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 60, 600, 60, NULL, NULL, 600)',
      )
      .run('/logs/codex-v9.jsonl', 'codex')
    raw.close()

    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('ok')
    // Completed upkeep on v9 must not be re-queued.
    expect(db.awaitsTurnCosts()).toBe(false)
    expect(db.cursor('/logs/claude-v9.jsonl')).toBeNull()
    expect(db.cursor('/logs/codex-v9.jsonl')).not.toBeNull()

    const summary = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    expect(summary.days[0]!.turns).toBe(4)
    const byModel = Object.fromEntries(summary.models.map((m) => [m.model, m]))
    // UNLISTED had turn=0 in e1, now has model_turns=1 in CNY!
    expect(byModel[UNLISTED]!.turns).toBe(1)
    expect(inCurrency(byModel[UNLISTED]!, 'CNY')).toMatchObject({
      turns: 1,
      cost: expect.closeTo(11.6, 9) as number,
      cacheSaved: expect.closeTo(1.2, 9) as number,
    })
    expect(inCurrency(byModel[UNLISTED]!, 'USD')).toBeUndefined()
    // LISTED was used in 4 turns: 2 in CNY (e2 + e4) and 2 in USD (e1 + e3).
    expect(byModel[LISTED]!.turns).toBe(4)
    expect(inCurrency(byModel[LISTED]!, 'CNY')).toMatchObject({
      turns: 2,
      cost: expect.closeTo(12.0, 9) as number,
      cacheSaved: expect.closeTo(1.5, 9) as number,
    })
    expect(inCurrency(byModel[LISTED]!, 'USD')).toMatchObject({
      turns: 2,
      cost: expect.closeTo(listPrice(LISTED, 1000, 20, 500) + 1.5, 9) as number,
    })
    // buckets() must never mix CNY cost into USD estUsd.
    const page = db.buckets({ from: QUARTER, to: QUARTER + 1, limit: 100 })
    const unlistedBucket = page.rows.find((r) => r.model === UNLISTED)!
    expect(unlistedBucket.cost).toBeNull()
    const listedBucket = page.rows.find((r) => r.model === LISTED)!
    expect(listedBucket.cost).toBeCloseTo(
      listPrice(LISTED, 1000, 20, 500) + listPrice(LISTED, 1_500_000, 0, 750_000) + 1.5,
      9,
    )
    db.close()

    expect(schemaSnapshot(file)).toEqual(expected)
    expectBucketsMatchUsage(file)

    const check = new DatabaseSync(file)
    expect(check.prepare('SELECT COUNT(*) AS n FROM usage').get()!.n).toBe(6)
    expect(check.prepare('SELECT COUNT(*) AS n FROM turn_prices').get()!.n).toBe(1)
    check.close()
  })

  it('3. upgrades from upstream v9 to v12, adding currency and model_turns while preserving gap state and revisiting Claude logs', () => {
    const expected = freshSchemaSnapshot()
    const file = tempFile()
    const raw = new DatabaseSync(file)
    raw.exec(SCHEMA_UPSTREAM_V9)
    const insUsage = raw.prepare(
      `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
       VALUES (?, ?, ?, ?, '/p', ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?)`,
    )
    const insBucket = raw.prepare(
      `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
        output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
       VALUES (?, ?, ?, ?, '/p', ?, 1, ?, ?, 0, ?, 0, 0, ?, ?)`,
    )
    insUsage.run(
      `ob:s1:e1:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-u9',
      LISTED,
      AT,
      1000,
      20,
      500,
      1,
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', LISTED, 0, 1000, 20, 500, 1, 0)
    insUsage.run(
      `ob:s1:e1:${HAIKU}`,
      'kettu',
      'claude-code',
      'acp-u9',
      HAIKU,
      AT,
      300,
      15,
      0,
      0,
      null,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', HAIKU, 0, 300, 15, 0, 0, 0)
    insUsage.run(
      'claude:m1',
      'log',
      'claude-code',
      'acp-u9',
      'sold-by-log',
      AT,
      100,
      20,
      0,
      0,
      0.42,
    )
    insBucket.run(QUARTER, 'log', 'claude-code', 'sold-by-log', 1, 100, 20, 0, 0, 0.42)
    insUsage.run(
      `claude-gap:total:acp-u9:1:${LISTED}`,
      'log',
      'claude-code',
      'acp-u9',
      LISTED,
      AT,
      50,
      5,
      0,
      0,
      null,
    )
    insBucket.run(QUARTER, 'log', 'claude-code', LISTED, 0, 50, 5, 0, 0, 0)
    // Keep existing upstream v9 totals, kin and pending settlements across the cursor reset.
    raw
      .prepare(
        `INSERT INTO totals (session_id, seq, agent_id, project, at, until, start, base, models)
         VALUES ('acp-u9', 1, 'claude-code', '/p', ?, NULL, ?, 0, ?)`,
      )
      .run(
        AT,
        AT - 1000,
        JSON.stringify([
          { model: LISTED, input: 150, output: 25, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 },
        ]),
      )
    raw.prepare("INSERT INTO kin (session_id, other) VALUES ('acp-fork', 'acp-u9')").run()
    raw
      .prepare("INSERT INTO unsettled (session_id, agent_id) VALUES ('acp-pending', 'claude-code')")
      .run()
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 512, 9000, 512, 123, NULL, 9000)',
      )
      .run('/logs/claude-u9.jsonl', 'claude-code')
    raw.close()

    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('ok')
    expect(db.awaitsTurnCosts()).toBe(true)
    // Even a normal nonzero request may have been estimated in the original transcript.
    expect(db.cursor('/logs/claude-u9.jsonl')).toBeNull()

    const summary = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    expect(summary.days[0]!.turns).toBe(1)
    const byModel = Object.fromEntries(summary.models.map((m) => [m.model, m]))
    expect(byModel[LISTED]!.turns).toBe(1)
    expect(byModel[HAIKU]!.turns).toBe(1)

    const logTotal = db.totals(AT - DAY, AT + DAY, LOGS)[0]!
    expect(logTotal.cost).toBeCloseTo(listPrice(LISTED, 50, 5, 0) + 0.42, 9)
    db.close()

    expect(schemaSnapshot(file)).toEqual(expected)
    expectBucketsMatchUsage(file)

    const check = new DatabaseSync(file)
    expect(check.prepare('SELECT COUNT(*) AS n FROM usage').get()!.n).toBe(4)
    expect(check.prepare('SELECT COUNT(*) AS n FROM totals').get()!.n).toBe(1)
    expect(check.prepare('SELECT COUNT(*) AS n FROM kin').get()!.n).toBe(1)
    expect(check.prepare('SELECT session_id FROM unsettled').all()).toEqual([
      { session_id: 'acp-pending' },
    ])
    check.close()
  })

  it('4. upgrades from upstream v10 to v12 with exact column order and no double-counting of model_turns', () => {
    const expected = freshSchemaSnapshot()
    const file = tempFile()
    const raw = new DatabaseSync(file)
    raw.exec(SCHEMA_UPSTREAM_V10)
    const insUsage = raw.prepare(
      `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost, model_turn)
       VALUES (?, ?, ?, ?, '/p', ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?, ?)`,
    )
    const insBucket = raw.prepare(
      `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
        output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost, model_turns)
       VALUES (?, ?, ?, ?, '/p', ?, 1, ?, ?, 0, ?, 0, 0, ?, ?, ?)`,
    )
    // Already backfilled by upstream v10: secondary model has turn=0, model_turn=1, bucket turns=0, model_turns=1.
    insUsage.run(
      `ob:s1:e1:${LISTED}`,
      'kettu',
      'claude-code',
      'acp-u10',
      LISTED,
      AT,
      1000,
      20,
      500,
      1,
      null,
      1,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', LISTED, 0, 1000, 20, 500, 1, 0, 1)
    insUsage.run(
      `ob:s1:e1:${HAIKU}`,
      'kettu',
      'claude-code',
      'acp-u10',
      HAIKU,
      AT,
      300,
      15,
      0,
      0,
      null,
      1,
    )
    insBucket.run(QUARTER, 'kettu', 'claude-code', HAIKU, 0, 300, 15, 0, 0, 0, 1)
    insUsage.run(
      'claude:m1',
      'log',
      'claude-code',
      'acp-u10',
      'sold-by-log',
      AT,
      120,
      30,
      0,
      0,
      0.75,
      0,
    )
    insBucket.run(QUARTER, 'log', 'claude-code', 'sold-by-log', 1, 120, 30, 0, 0, 0.75, 0)
    raw
      .prepare(
        `INSERT INTO totals (session_id, seq, agent_id, project, at, until, start, base, models)
         VALUES ('acp-u10', 1, 'claude-code', '/p', ?, NULL, ?, 0, '[]')`,
      )
      .run(AT, AT - 1000)
    raw.prepare("INSERT INTO kin (session_id, other) VALUES ('acp-fork2', 'acp-u10')").run()
    raw
      .prepare(
        'INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at) VALUES (?, ?, 777, 8888, 777, 456, NULL, 8888)',
      )
      .run('/logs/claude-u10.jsonl', 'claude-code')
    raw.exec(`
      INSERT INTO cursors SELECT '/logs/extra.jsonl', 'claude-code~extra', size, mtime_ns,
        offset, tail, state, seen_at FROM cursors WHERE id = '/logs/claude-u10.jsonl';
      INSERT INTO cursors SELECT '/logs/other.jsonl', 'codex', size, mtime_ns,
        offset, tail, state, seen_at FROM cursors WHERE id = '/logs/claude-u10.jsonl';
    `)
    raw.close()

    const db = UsageDb.open(file, quiet)
    expect(db.status).toBe('ok')
    expect(db.awaitsTurnCosts()).toBe(true)
    expect(db.cursor('/logs/claude-u10.jsonl')).toBeNull()
    expect(db.cursor('/logs/extra.jsonl')).toBeNull()
    expect(db.cursor('/logs/other.jsonl')).toMatchObject({ offset: 777, tail: 456 })

    const summary = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    expect(summary.days[0]!.turns).toBe(1)
    const byModel = Object.fromEntries(summary.models.map((m) => [m.model, m]))
    // Must stay 1, never double-counted to 2!
    expect(byModel[LISTED]!.turns).toBe(1)
    expect(byModel[HAIKU]!.turns).toBe(1)
    expect(db.totals(AT - DAY, AT + DAY, LOGS)[0]!.cost).toBeCloseTo(0.75, 9)
    db.close()

    // Exact schema including column order on usage and buckets, and recreated gap indexes.
    expect(schemaSnapshot(file)).toEqual(expected)
    expectBucketsMatchUsage(file)

    const check = new DatabaseSync(file)
    expect(check.prepare('SELECT COUNT(*) AS n FROM usage').get()!.n).toBe(3)
    expect(check.prepare('SELECT COUNT(*) AS n FROM totals').get()!.n).toBe(1)
    expect(check.prepare('SELECT COUNT(*) AS n FROM kin').get()!.n).toBe(1)
    check.close()
  })

  it('5. changes nothing when upgrades are re-run from version 10, 9, or 8', () => {
    const expected = freshSchemaSnapshot()
    const file = tempFile()
    const db = UsageDb.open(file, quiet)
    // Populate multi-currency multi-model turns, turn_prices, log rows, totals, cursors, and gaps.
    db.write(
      billedTurn({
        turnEntryId: 'e1',
        models: [
          { model: UNLISTED, tokens: tokensOf(1_000_000, 100_000, 200_000) },
          { model: LISTED, tokens: tokensOf(2000, 100, 500) },
        ],
      }),
    )
    db.write(
      [
        {
          key: 'claude:msg-1',
          source: 'log',
          agentId: 'claude-code',
          sessionId: 'acp-live',
          project: '/work',
          model: UNLISTED,
          at: AT + 5 * MINUTE,
          input: 500_000,
          output: 50_000,
          reasoning: null,
          cacheRead: 100_000,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 0,
        },
      ],
      {
        id: '/logs/live.jsonl',
        agentId: 'claude-code',
        size: 1024,
        mtimeNs: 123456n,
        offset: 1024,
        tail: 99,
        state: null,
      },
      {
        sessionId: 'acp-live',
        agentId: 'claude-code',
        project: '/work',
        whole: true,
        next: null,
        totals: [
          {
            seq: 1,
            at: AT + 5 * MINUTE,
            until: null,
            start: AT,
            base: false,
            models: [
              {
                model: UNLISTED,
                input: 1_000_000,
                output: 100_000,
                cacheRead: 200_000,
                cacheWrite: 0,
                cacheWrite1h: 0,
              },
            ],
          },
        ],
      },
    )
    db.settle(10)
    // Confirm the settled gap row picked up the CNY provider turn price too.
    const logTotalBefore = db.totals(AT - DAY, AT + DAY, LOGS)[0]!
    expect(inCurrency(logTotalBefore, 'CNY')!.cost).toBeCloseTo(11.6, 9)

    const summaryBefore = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    const bucketsBefore = db.buckets({ from: 0, to: Number.MAX_SAFE_INTEGER, limit: 100 })
    db.close()

    const tablesBefore = dumpAllTables(file)
    expect(schemaSnapshot(file)).toEqual(expected)
    expectBucketsMatchUsage(file)

    for (const downgradeTo of [10, 9, 8]) {
      const raw = new DatabaseSync(file)
      raw.exec(`PRAGMA user_version = ${downgradeTo}`)
      raw.close()

      const reopened = UsageDb.open(file, quiet)
      expect(reopened.status, `re-run from v${downgradeTo}`).toBe('ok')
      expect(reopened.awaitsTurnCosts(), `upkeep after v${downgradeTo}`).toBe(false)
      expect(
        reopened.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU),
        `summary after v${downgradeTo}`,
      ).toEqual(summaryBefore)
      expect(
        reopened.totals(AT - DAY, AT + DAY, LOGS)[0],
        `log totals after v${downgradeTo}`,
      ).toEqual(logTotalBefore)
      expect(
        reopened.buckets({ from: 0, to: Number.MAX_SAFE_INTEGER, limit: 100 }),
        `buckets after v${downgradeTo}`,
      ).toEqual(bucketsBefore)
      reopened.close()

      expect(schemaSnapshot(file), `schema after v${downgradeTo}`).toEqual(expected)
      expect(dumpAllTables(file), `all tables after v${downgradeTo}`).toEqual(tablesBefore)
      expectBucketsMatchUsage(file)
    }
  })

  it('6. moves model_turns cleanly into restored currency buckets during restoreTurnCosts after v8 upgrade', () => {
    const file = tempFile()
    const raw = new DatabaseSync(file)
    raw.exec(SCHEMA_BASE_V8)
    raw
      .prepare(
        `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
          reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
         VALUES (?, 'kettu', 'claude-code', 'acp-1', '/p', ?, ?, ?, 10, NULL, 0, 0, 0, ?, NULL)`,
      )
      .run(`ob:s1:e1:${LISTED}`, LISTED, AT, 1000, 1)
    raw
      .prepare(
        `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
          output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
         VALUES (?, 'kettu', 'claude-code', ?, '/p', 0, 1, 1000, 10, 0, 0, 0, 0, 1, 0)`,
      )
      .run(QUARTER, LISTED)
    raw
      .prepare(
        `INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
          reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
         VALUES (?, 'kettu', 'claude-code', 'acp-1', '/p', ?, ?, ?, 10, NULL, 0, 0, 0, ?, NULL)`,
      )
      .run(`ob:s1:e1:${UNLISTED}`, UNLISTED, AT, 900, 0)
    raw
      .prepare(
        `INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
          output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
         VALUES (?, 'kettu', 'claude-code', ?, '/p', 0, 1, 900, 10, 0, 0, 0, 0, 0, 0)`,
      )
      .run(QUARTER, UNLISTED)
    raw.close()

    const db = UsageDb.open(file, quiet)
    expect(db.awaitsTurnCosts()).toBe(true)
    const restored = db.restoreTurnCosts(
      [
        {
          key: `ob:s1:e1:${UNLISTED}`,
          input: 900,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          currency: 'CNY',
          cost: 0.00752,
        },
      ],
      true,
    )
    expect(restored).toBe(1)
    expect(db.awaitsTurnCosts()).toBe(false)

    const summary = db.summary([AT - DAY, AT + DAY], AT - DAY, AT + DAY, KETTU)
    const unlisted = summary.models.find((m) => m.model === UNLISTED)!
    expect(unlisted.turns).toBe(1)
    expect(inCurrency(unlisted, 'CNY')).toMatchObject({
      turns: 1,
      cost: expect.closeTo(0.00752, 9) as number,
    })
    db.close()
    expectBucketsMatchUsage(file)
  })
})
