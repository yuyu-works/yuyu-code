// The letter's year comes from this app's own record alone, and only from what its user ran.

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageDb } from '../usage/db'
import type { UsageRow } from '../usage/model'
import { lookBack, yearStart } from './year'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const at = (month: number, day: number, hour: number, minute = 0): number =>
  new Date(2030, month - 1, day, hour, minute).getTime()

/** One turn a day in a session of its own, at noon. */
const days = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ sessionId: `s${i}`, at: at(3, i + 1, 12) }))

const everyone = (): boolean => true

describe('lookBack', () => {
  it('counts sessions and turns, and takes a night as the end of the day before', () => {
    const turns = [
      ...days(10),
      { sessionId: 's1', at: at(4, 2, 23, 40) },
      { sessionId: 's2', at: at(4, 9, 2, 47) },
      { sessionId: 's3', at: at(4, 9, 5, 10) },
    ]
    expect(lookBack(turns, everyone)).toEqual({ sessions: 10, turns: 13, latest: 2 * 60 + 47 })
  })

  it('leaves out what ran by itself', () => {
    const routine = { sessionId: 'routine', at: at(4, 9, 4, 50) }
    const found = lookBack([...days(10), routine], (id) => id !== 'routine')
    expect(found).toEqual({ sessions: 10, turns: 10, latest: 12 * 60 })
  })

  it('says nothing of a year with less than ten sessions or seven days', () => {
    expect(lookBack([], everyone)).toBeNull()
    expect(lookBack(days(9), everyone)).toBeNull()
    const busy = Array.from({ length: 40 }, (_, i) => ({
      sessionId: `s${i}`,
      at: at(3, 1 + (i % 6), 12),
    }))
    expect(lookBack(busy, everyone)).toBeNull()
    expect(lookBack([...busy, { sessionId: 's0', at: at(3, 7, 12) }], everyone)).not.toBeNull()
  })
})

describe('the turns in the record', () => {
  it('are the ones this app recorded in that year, by its own session ids', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-letter-year-'))
    dirs.push(dir)
    const db = UsageDb.open(path.join(dir, 'usage.db'), () => {})
    const row = (key: string, time: number, more: Partial<UsageRow> = {}): UsageRow => ({
      key,
      source: 'kettu',
      agentId: 'codex',
      sessionId: 'the-agent-calls-it-otherwise',
      project: '/p',
      model: 'm',
      at: time,
      input: 1,
      output: 1,
      reasoning: null,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      turn: 1,
      ...more,
    })
    const first = yearStart(2030)
    const last = yearStart(2031) - 1
    db.write([
      row('ob:mine:t1:m', first),
      row('ob:mine:t2:m', last),
      row('ob:mine:t2:other-model', last, { turn: 0 }),
      row('ob:mine:t0:m', first - 1),
      row('ob:mine:t3:m', last + 1),
      row('codex:log-line', first, { source: 'log', turn: 0 }),
    ])
    expect(db.ownTurns(first, last + 1)).toEqual([
      { sessionId: 'mine', at: first },
      { sessionId: 'mine', at: last },
    ])
    db.close()
  })
})
