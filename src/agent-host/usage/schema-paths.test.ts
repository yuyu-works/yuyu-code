// Upgrade paths from both lineages, including the two different version 11 layouts.

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ModelPrice } from '@shared/providers'
import type { ModelTokens } from '../connection'
import { SCHEMA_VERSION, UsageDb } from './db'
import { recordRows } from './record'

const DAY = 86_400_000
const day = Date.parse('2026-12-22T00:00:00Z')
const at = day + 12 * 3_600_000
const KETTU = { 'claude-code': 'kettu' } as const

const OPUS: ModelTokens = {
  model: 'claude-opus-5',
  tokens: { total: 1030, input: 3, output: 7, thought: null, cacheRead: 1000, cacheWrite: 20 },
}
const YUAN: ModelPrice = { currency: 'CNY', input: 8, output: 32, cacheRead: 2 }
const HAIKU: ModelTokens = {
  model: 'claude-haiku-5',
  tokens: { total: 55, input: 50, output: 5, thought: null, cacheRead: null, cacheWrite: null },
}

/** What Kettu's upgrade 9, this app's 10, adds. */
const GAPS = `
  DROP INDEX usage_claude_session;
  DROP INDEX usage_kettu_session;
  DROP TABLE totals;
  DROP TABLE kin;
  DROP TABLE unsettled;`

/** What Kettu's upgrade 11, this app's 12, adds. */
const UNKNOWN = `
  ALTER TABLE usage DROP COLUMN usage_unknown;
  ALTER TABLE buckets DROP COLUMN unknown_requests;`

/** What Kettu's upgrade 10, this app's 11, adds. */
const MODEL_TURNS = `
  ALTER TABLE usage DROP COLUMN model_turn;
  ALTER TABLE buckets DROP COLUMN model_turns;`

/** What this app's upgrade 9 adds, which Kettu's files never had. */
const withoutCurrency = (unknown: boolean) => `
  DROP TABLE turn_prices;
  DROP TABLE upkeep;
  DROP INDEX usage_log_sessions;
  ALTER TABLE usage DROP COLUMN currency;
  ALTER TABLE usage DROP COLUMN saved;
  CREATE TABLE kettu_buckets (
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
    ${unknown ? 'unknown_requests INTEGER NOT NULL DEFAULT 0,' : ''}
    PRIMARY KEY (quarter, source, agent_id, model, project, reported)
  ) STRICT, WITHOUT ROWID;
  INSERT INTO kettu_buckets SELECT quarter, source, agent_id, model, project, reported, rows,
    input, output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost, model_turns
    ${unknown ? ', unknown_requests' : ''}
  FROM buckets;
  DROP TABLE buckets;
  ALTER TABLE kettu_buckets RENAME TO buckets;`

let dir: string
let file: string
let db: UsageDb | null = null

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-schema-paths-'))
  file = path.join(dir, 'usage.db')
})

afterEach(() => {
  db?.close()
  db = null
  rmSync(dir, { recursive: true, force: true })
})

const open = (at = file): UsageDb => {
  db?.close()
  db = UsageDb.open(at, () => {})
  return db
}

const close = (): void => {
  db?.close()
  db = null
}

const setVersion = (version: number, change = ''): void => {
  const raw = new DatabaseSync(file)
  raw.exec(`${change} PRAGMA user_version = ${version};`)
  raw.close()
}

/** The day's totals and models, and the turns of each model. */
function figures() {
  const clock = { from: day, to: day + DAY, zones: [{ from: day, offset: 0 }] }
  const summary = (model?: string) =>
    db!.summary([day, day + DAY], day, day + DAY, KETTU, clock, model ? { model } : undefined)
  const turns = (model?: string) => summary(model).days.reduce((sum, row) => sum + row.turns, 0)
  return {
    turns: turns(),
    opus: turns(OPUS.model),
    haiku: turns(HAIKU.model),
    totals: db!.totals(day, day + DAY, KETTU),
    models: summary().models,
  }
}

/**
 * Writes one turn that used two models, the second billed in yuan when `priced`, then takes the
 * file back to an older shape.
 */
function older(change: string, version: number, priced: boolean) {
  open().write(
    recordRows({
      sessionId: 's',
      acpSessionId: 'acp',
      agentId: 'claude-code',
      project: '/work',
      turnEntryId: 'e:1',
      at,
      startedAt: at - 60_000,
      tokens: null,
      models: [OPUS, HAIKU],
      model: null,
      ...(priced ? { priceOf: (model: string) => (model === HAIKU.model ? YUAN : null) } : {}),
    }),
  )
  const before = figures()
  expect(before).toMatchObject({ turns: 1, opus: 1, haiku: 1 })
  expect(before.totals[0]!.currencies?.map((part) => part.currency)).toEqual(
    // Yuan and dollars are summed apart, never into one figure.
    priced ? ['CNY', 'USD'] : undefined,
  )
  close()
  setVersion(version, change)
  return before
}

/** Each table's and index's name, and each column as it is declared, by table. */
function structure(of: string) {
  const raw = new DatabaseSync(of)
  try {
    const objects = raw
      .prepare(
        "SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
    const columns = Object.fromEntries(
      objects
        .filter((object) => object.type === 'table')
        .map((table) => [
          table.name,
          raw
            .prepare(
              'SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY name',
            )
            .all(table.name),
        ]),
    )
    const order = (table: string) =>
      raw
        .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(table)
        .map((column) => column.name)
    return {
      version: Number(raw.prepare('PRAGMA user_version').get()!.user_version),
      objects,
      columns,
      order: { usage: order('usage'), buckets: order('buckets') },
    }
  } finally {
    raw.close()
  }
}

describe('the upgrades from the files of other versions', () => {
  it("keeps Kettu's v11 unknown requests when copying the tables to add currency", () => {
    const rows = recordRows({
      sessionId: 's',
      acpSessionId: 'acp',
      agentId: 'claude-code',
      project: '/work',
      turnEntryId: 'e:unknown',
      at,
      startedAt: at - 60_000,
      tokens: null,
      models: [OPUS],
      model: null,
    })
    open().write(rows.map((row) => ({ ...row, usageUnknown: true })))
    const before = figures()
    expect(before.totals[0]).toMatchObject({ unknownRequests: 1, requests: 0 })
    close()
    setVersion(11, withoutCurrency(true))
    open()
    expect(figures()).toEqual(before)
    close()
    const raw = new DatabaseSync(file)
    try {
      expect(raw.prepare('SELECT usage_unknown FROM usage').get()?.usage_unknown).toBe(1)
    } finally {
      raw.close()
    }
  })

  for (const [name, change, version, priced, upkeep] of [
    ["this app's version 8", UNKNOWN + withoutCurrency(false) + MODEL_TURNS + GAPS, 8, false, true],
    ["this app's version 9", UNKNOWN + GAPS + MODEL_TURNS, 9, true, false],
    ["Kettu's version 9", UNKNOWN + withoutCurrency(false) + MODEL_TURNS, 9, false, true],
    ["Kettu's version 10", UNKNOWN + withoutCurrency(false), 10, false, true],
    ["this app's version 11", UNKNOWN, 11, true, false],
    ["Kettu's version 11", withoutCurrency(true), 11, false, true],
  ] as const) {
    it(`bring ${name} to the current one with every figure as it was`, () => {
      const before = older(change, version, priced)
      open()
      expect(db!.status).toBe('ok')
      expect(figures()).toEqual(before)
      // The costs the threads stored are read back after an upgrade that adds currencies.
      expect(db!.awaitsTurnCosts()).toBe(upkeep)
      close()

      const fresh = path.join(dir, 'fresh.db')
      open(fresh)
      close()
      const upgraded = structure(file)
      const created = structure(fresh)
      expect(upgraded.version).toBe(SCHEMA_VERSION)
      expect(upgraded.objects).toEqual(created.objects)
      expect(upgraded.columns).toEqual(created.columns)
      expect(upgraded.order).toEqual(created.order)

      // Run again over a file that has them, the upgrades change nothing and count nothing twice.
      setVersion(version)
      open()
      expect(db!.status).toBe('ok')
      expect(figures()).toEqual(before)
    })
  }
})
