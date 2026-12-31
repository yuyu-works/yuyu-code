import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { UsageDb } from './db'
import { QUARTER_MS, type UsageRow } from './model'

it('preserves SQLite grouped prices and row order on cold and cached reads', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'usage-price-'))
  const db = UsageDb.open(path.join(dir, 'usage.db'), () => {})
  const from = Date.UTC(2026, 0, 1)
  const to = from + 60 * 86_400_000
  try {
    const rows = [0.1, 0.2, 0.3].map((cost, i): UsageRow => ({
      key: String(i),
      source: 'kettu',
      agentId: 'omp',
      sessionId: null,
      model: 'z',
      project: '/z',
      at: from + i * QUARTER_MS,
      input: 1,
      output: 0,
      reasoning: null,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      turn: 1,
      cost,
      saved: cost,
    }))
    db.write([
      ...rows,
      { ...rows[0]!, key: 'other', at: from + 86_400_000, model: 'a', project: '/a' },
    ])
    for (let i = 0; i < 2; i++) {
      const summary = db.summary(
        [from, from + 86_400_000, to],
        from,
        to,
        { omp: 'kettu' },
        {
          from,
          to: from + 86_400_000,
          zones: [{ from, offset: 0 }],
        },
      )
      const amount = { cost: 0.6, cacheSaved: 0.6 }
      expect(summary.clock).toMatchObject([{ ...amount, hour: 0 }])
      expect(summary.models).toMatchObject([{ model: 'a' }, { model: 'z', ...amount }])
      expect(summary.projects).toMatchObject([{ project: '/a' }, { project: '/z', ...amount }])
      // Days add the quarter sums, preserving the order used by older hosts.
      expect(summary.days[0]?.cost).toBe(0.1 + 0.2 + 0.3)
    }
    db.write(rows.map((row) => ({ ...row, key: 'foreign-' + row.key, currency: 'EUR' })))
    for (let i = 0; i < 2; i++) {
      const summary = db.summary([from, to], from, to, { omp: 'kettu' })
      expect(summary.models[1]?.currencies).toMatchObject([
        { currency: 'EUR', cost: 0.6, cacheSaved: 0.6, input: 3 },
        { currency: 'USD', cost: 0.6, cacheSaved: 0.6, input: 3 },
      ])
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
