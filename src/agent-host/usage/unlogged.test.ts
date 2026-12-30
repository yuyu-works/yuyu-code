import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UsageDb } from './db'
import type { UsageRow } from './model'

const T0 = Date.parse('2026-12-20T08:00:00Z')

let dir: string
let db: UsageDb

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-unlogged-'))
  db = UsageDb.open(path.join(dir, 'usage.db'), () => {})
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const row = (key: string, sessionId: string, input: number): UsageRow => ({
  key,
  source: key.startsWith('ob:') ? 'kettu' : 'log',
  agentId: 'codex',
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
const counted = () => db.totals(T0, T0 + 3_600_000, { codex: 'log' })[0]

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
})
