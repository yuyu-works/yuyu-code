// When one account takes over a Codex folder, the app's record stays with the old
// account. Its fallback must exclude only the turns covered by the new owner's logs,
// keeping later turns that only exist in the app's record. The ordinary buckets have
// no session id, so read those fallback rows directly. An Antigravity account that was
// removed falls back the same way.

import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { DOLLARS } from '@shared/usage'
import type { SourceMap } from './db'
import { HIDDEN_PREFIX, hiddenKeySql } from './gaps'
import { QUARTER_MS } from './model'

// Kettu stamps a turn's row at turn end (matching turnLogRows's upper bound), whereas
// Codex logs each token_count when the request finishes just before turn/completed.
// Since rollouts are append-only, any log row at or after `k.at - 10s` shows the log
// covers that turn while absorbing IPC/flush lag at turn end without swallowing later turns.
const LOG_COVER_SLACK_MS = 10_000
// One reader has the logs of all Antigravity accounts, so there any log row covers the session.
const COVERED_FROM = `CASE WHEN k.agent_id GLOB 'codex*' THEN k.at - ${LOG_COVER_SLACK_MS} ELSE 0 END`

export const UNCOVERED = `
      -- No Codex log holds Kettu's own requests, even one recorded under a session that it holds.
      (k.agent_id GLOB 'codex*' AND ${hiddenKeySql('k.key')} OR NOT EXISTS (
        SELECT 1 FROM usage l INDEXED BY usage_log_sessions
        WHERE l.source = 'log' AND l.session_id IN (k.session_id, LOWER(k.session_id))
          AND l.at >= ${COVERED_FROM}
          AND l.agent_id IN (SELECT value FROM json_each(?))
          -- What stands in for another account's turns covers none of these.
          AND l.key NOT GLOB '${HIDDEN_PREFIX}*'
      ))`

const MIXED = `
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
      AND ${UNCOVERED}
  )`

export function mixedAccounts(sources: SourceMap) {
  const logs: string[] = []
  const fallback: string[] = []
  for (const harness of ['codex', 'antigravity']) {
    const accounts = Object.entries(sources).filter(
      ([id]) => id === harness || id.startsWith(`${harness}~`),
    )
    const own = accounts.filter(([, source]) => source === 'kettu')
    const logged = accounts.filter(([, source]) => source === 'log')
    if (!own.length || !logged.length) continue
    for (const [id] of own) fallback.push(id)
    for (const [id] of logged) logs.push(id)
  }
  return { logs, fallback }
}

export function bucketQuery(db: DatabaseSync, query: string) {
  return readBuckets(db, query, (stmt, prefix, params) => stmt.all(...prefix, ...params))
}

export function readBuckets<T>(
  db: DatabaseSync,
  query: string,
  read: (stmt: StatementSync, prefix: SQLInputValue[], params: SQLInputValue[]) => T,
) {
  const ordinary = db.prepare(query)
  let mixed: StatementSync | undefined
  return (sources: SourceMap, ...params: SQLInputValue[]) => {
    const { logs, fallback } = mixedAccounts(sources)
    if (!fallback.length) return read(ordinary, [], params)
    mixed ??= db.prepare(MIXED + query)
    const ids = JSON.stringify(fallback)
    return read(mixed, [ids, ids, JSON.stringify(logs)], params)
  }
}
