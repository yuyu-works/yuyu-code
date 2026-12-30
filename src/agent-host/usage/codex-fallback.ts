// When one account takes over a Codex folder, the app's record stays with the old
// account. Its fallback must exclude only the turns covered by the new owner's logs,
// keeping later turns that only exist in the app's record. The ordinary buckets have
// no session id, so read those fallback rows directly.

import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { DOLLARS } from '@shared/usage'
import type { SourceMap } from './db'
import { QUARTER_MS } from './model'

// Kettu stamps a turn's row at turn end (matching turnLogRows's upper bound), whereas
// Codex logs each token_count when the request finishes just before turn/completed.
// Since rollouts are append-only, any log row at or after `k.at - 10s` shows the log
// covers that turn while absorbing IPC/flush lag at turn end without swallowing later turns.
const LOG_COVER_SLACK_MS = 10_000

const MIXED_CODEX = `
  WITH buckets AS (
    SELECT quarter, source, agent_id, model, project, reported, currency, rows, input, output,
      reasoning, cache_read, cache_write, cache_write_1h, turns, cost, saved, model_turns, unknown_requests
    FROM main.buckets
    WHERE source <> 'kettu' OR agent_id NOT IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT k.at / ${QUARTER_MS}, k.source, k.agent_id, k.model, COALESCE(k.project, ''),
      -- Match UsageDb.bucket: an unknown row contributes only to unknown_requests.
      CASE WHEN k.usage_unknown OR k.cost IS NULL THEN 0 WHEN k.saved IS NULL THEN 1 ELSE 2 END,
      CASE WHEN k.usage_unknown THEN '${DOLLARS}' ELSE k.currency END,
      1 - k.usage_unknown,
      iif(k.usage_unknown, 0, k.input), iif(k.usage_unknown, 0, k.output),
      iif(k.usage_unknown, 0, COALESCE(k.reasoning, 0)), iif(k.usage_unknown, 0, k.cache_read),
      iif(k.usage_unknown, 0, k.cache_write), iif(k.usage_unknown, 0, k.cache_write_1h),
      iif(k.usage_unknown, 0, k.turn), iif(k.usage_unknown, 0, COALESCE(k.cost, 0)),
      iif(k.usage_unknown, 0, COALESCE(k.saved, 0)), iif(k.usage_unknown, 0, k.model_turn),
      k.usage_unknown
    FROM usage k
    WHERE k.source = 'kettu' AND k.agent_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (
        SELECT 1 FROM usage l INDEXED BY usage_log_sessions
        WHERE l.source = 'log' AND l.session_id = k.session_id
          AND l.at >= k.at - ${LOG_COVER_SLACK_MS}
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
