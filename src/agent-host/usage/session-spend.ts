import type { DatabaseSync } from 'node:sqlite'
import type { SessionSpend, SpendRange } from '@shared/bot-spend'
import { DOLLARS } from '@shared/usage'
import { mixedAccounts, UNCOVERED } from './codex-fallback'
import type { SourceMap } from './db'
import { QUARTER_MS } from './model'

export interface SpendQuery extends SpendRange {
  sessionIds: string[]
  agentSessions: string[]
  sources: SourceMap
}

// A turn's key names the app session. Logs instead name the agent's session, which may
// have changed mid-chat. Use the key and log indexes, including for a long-lived Bot.
export function prepareSpend(db: DatabaseSync, priceJoin: string, cost: string, unpriced: string) {
  const stmt = db.prepare(`
    WITH own AS MATERIALIZED (
      SELECT u.* FROM json_each(?) t CROSS JOIN usage u
      WHERE u.key >= 'ob:' || t.value || ':' AND u.key < 'ob:' || t.value || ';'
        AND +u.source = 'kettu' AND u.at >= ? AND u.at < ?
    ), agent_ids AS (
      SELECT value FROM json_each(?)
      UNION SELECT session_id FROM own WHERE session_id IS NOT NULL AND session_id <> ''
    ), ids AS (
      SELECT value FROM agent_ids UNION SELECT LOWER(value) FROM agent_ids
    ), recorded AS (
      SELECT * FROM own
      UNION ALL
      SELECT u.* FROM json_each(?) a CROSS JOIN ids CROSS JOIN usage u
      WHERE u.key >= 'ob-sub:' || a.value || ':' || ids.value || ':'
        AND u.key < 'ob-sub:' || a.value || ':' || ids.value || ';'
        AND +u.source = 'kettu' AND u.at >= ? AND u.at < ?
    ), counted AS (
      SELECT k.* FROM recorded k
      WHERE k.agent_id IN (SELECT value FROM json_each(?))
        AND (k.agent_id NOT IN (SELECT value FROM json_each(?)) OR ${UNCOVERED})
      UNION ALL
      SELECT l.* FROM ids CROSS JOIN usage l INDEXED BY usage_log_sessions
      WHERE l.source = 'log' AND l.session_id = ids.value AND l.at >= ? AND l.at < ?
        AND l.agent_id IN (SELECT value FROM json_each(?))
    ), selected AS (
      SELECT model, input, output, COALESCE(reasoning, 0) AS reasoning, cache_read,
        cache_write, cache_write_1h, cost, currency, 1 AS rows, cost IS NOT NULL AS reported
      FROM counted WHERE usage_unknown = 0
    )
    SELECT b.currency, SUM(CASE WHEN b.currency = '${DOLLARS}' THEN ${cost} ELSE b.cost END) AS cost,
      SUM(b.input + b.output + b.reasoning + b.cache_read + b.cache_write) AS tokens,
      SUM(CASE WHEN b.currency = '${DOLLARS}' THEN ${unpriced} ELSE 0 END) AS unpriced
    FROM selected b ${priceJoin}
    GROUP BY b.currency`)
  return (query: SpendQuery): SessionSpend => {
    const { sources, sessionIds, agentSessions } = query
    const { logs, fallback } = mixedAccounts(sources)
    const accounts = (source: string) =>
      Object.entries(sources).flatMap(([id, value]) => (value === source ? [id] : []))
    const own = accounts('kettu')
    const subagents = own.filter((id) => id === 'antigravity' || id.startsWith('antigravity~'))
    const from = Math.floor(query.from / QUARTER_MS) * QUARTER_MS
    const to = Math.floor(query.to / QUARTER_MS) * QUARTER_MS
    const rows = stmt.all(
      JSON.stringify(sessionIds),
      from,
      to,
      JSON.stringify(agentSessions),
      JSON.stringify(subagents),
      from,
      to,
      JSON.stringify(own),
      JSON.stringify(fallback),
      JSON.stringify(logs),
      from,
      to,
      JSON.stringify(accounts('log')),
    )
    const result: SessionSpend = { tokens: 0, unpricedTokens: 0, costs: {} }
    for (const row of rows) {
      result.tokens += Number(row.tokens)
      result.unpricedTokens += Number(row.unpriced)
      if (row.cost !== null) result.costs[String(row.currency)] = Number(row.cost)
    }
    return result
  }
}
