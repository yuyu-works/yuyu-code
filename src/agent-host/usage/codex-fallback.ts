// When one account takes over a Codex folder, the app's record stays with the old
// account. Its fallback must exclude just the sessions counted from the new owner's
// logs. The ordinary buckets have no session id, so read those fallback rows directly.

import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { SourceMap } from './db'
import { QUARTER_MS } from './model'

const MIXED_CODEX = `
  WITH buckets AS (
    SELECT quarter, source, agent_id, model, project, reported, currency, rows, input, output,
      reasoning, cache_read, cache_write, cache_write_1h, turns, cost, saved, model_turns
    FROM main.buckets
    WHERE source <> 'kettu' OR agent_id NOT IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT k.at / ${QUARTER_MS}, k.source, k.agent_id, k.model, COALESCE(k.project, ''),
      CASE WHEN k.cost IS NULL THEN 0 WHEN k.saved IS NULL THEN 1 ELSE 2 END,
      k.currency, 1, k.input, k.output, COALESCE(k.reasoning, 0), k.cache_read, k.cache_write,
      k.cache_write_1h, k.turn, COALESCE(k.cost, 0), COALESCE(k.saved, 0), k.model_turn
    FROM usage k
    WHERE k.source = 'kettu' AND k.agent_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (
        SELECT 1 FROM usage l INDEXED BY usage_log_sessions
        WHERE l.source = 'log' AND l.session_id = k.session_id
          AND l.agent_id IN (SELECT value FROM json_each(?))
      )
  )`

export function bucketQuery(db: DatabaseSync, query: string) {
  const ordinary = db.prepare(query)
  let mixed: StatementSync | undefined
  return (sources: SourceMap, ...params: SQLInputValue[]) => {
    const logs: string[] = []
    const fallback: string[] = []
    for (const [id, source] of Object.entries(sources)) {
      if (id !== 'codex' && !id.startsWith('codex~')) continue
      if (source === 'log') logs.push(id)
      if (source === 'kettu') fallback.push(id)
    }
    if (!logs.length || !fallback.length) return ordinary.all(...params)
    mixed ??= db.prepare(MIXED_CODEX + query)
    const ids = JSON.stringify(fallback)
    return mixed.all(ids, ids, JSON.stringify(logs), ...params)
  }
}
