// DevEco and Kilo report only their last request over ACP. In their OpenCode 1.x
// stores, each assistant message records one request, including the tools it ran.
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { timeRequest } from '@shared/output-speed'
import type { Platform } from '@shared/platform'
import { getEnv, type Env } from '../find-command'
import { DEVECO } from '../usage/readers/deveco'
import { KILO } from '../usage/readers/kilo'
import { databasePath, isBusy, layoutOf } from '../usage/readers/opencode'
import type { LoggedRequest, RequestLog } from './acp-metrics'

// Limit the messages before looking up their parts. A fork inserts its copies anew,
// so the indexed insertion time alone cannot tell which requests belong to this turn.
const REQUESTS = `
  WITH steps AS MATERIALIZED (
    SELECT id,
      json_extract(data, '$.time.created') AS created,
      json_extract(data, '$.time.completed') AS completed,
      json_extract(data, '$.tokens.input') AS input,
      json_extract(data, '$.tokens.output') AS output,
      json_extract(data, '$.tokens.reasoning') AS reasoning,
      json_extract(data, '$.tokens.cache.read') AS cache_read,
      json_extract(data, '$.tokens.cache.write') AS cache_write
    FROM message
    WHERE session_id = $session AND time_created >= $since
      AND id NOT IN (SELECT value FROM json_each($seen))
      AND json_valid(data) AND json_extract(data, '$.role') = 'assistant'
      AND json_type(data, '$.time.created') = 'integer'
      AND created BETWEEN $since AND $until
      AND json_type(data, '$.time.completed') = 'integer'
      AND completed >= created AND (output > 0 OR reasoning > 0)
      AND coalesce(json_type(data, '$.error'), 'null') = 'null'
      AND json_type(data, '$.summary') IS NOT 'true'
    ORDER BY created, id LIMIT 200
  )
  SELECT s.*,
    min(CASE WHEN json_extract(p.data, '$.type') IN ('text', 'reasoning')
      THEN json_extract(p.data, '$.time.start') END) AS first,
    max(CASE json_extract(p.data, '$.type')
      WHEN 'text' THEN json_extract(p.data, '$.time.end')
      WHEN 'reasoning' THEN json_extract(p.data, '$.time.end')
      WHEN 'tool' THEN json_extract(p.data, '$.state.time.start') END) AS last,
    max(json_extract(p.data, '$.type') = 'reasoning') AS thought,
    max(json_extract(p.data, '$.type') = 'tool') AS tool
  FROM steps s LEFT JOIN part p
    -- Look up parts by message, not by the whole session for each step.
    ON p.message_id = s.id AND +p.session_id = $session AND json_valid(p.data)
  GROUP BY s.id ORDER BY s.created, s.id`

const nonNegative = (value: SQLOutputValue | undefined): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

function requestOf(row: Record<string, SQLOutputValue>): LoggedRequest | null {
  const at = nonNegative(row.created)
  // The message completes after tool execution. The last tool starts when the
  // model has finished writing its arguments, even if other tools are running.
  const end = nonNegative(row.last) ?? nonNegative(row.completed)
  const reasoning = nonNegative(row.reasoning) ?? 0
  const output = (nonNegative(row.output) ?? 0) + reasoning
  if (at === null || end === null || !output) return null
  const sample = timeRequest(output, at, nonNegative(row.first), end, row.thought ? 0 : reasoning)
  if (!sample) return null
  return {
    sample,
    ...(row.tool ? { tool: true } : {}),
    request: {
      at,
      input: nonNegative(row.input),
      cacheRead: nonNegative(row.cache_read),
      cacheWrite: nonNegative(row.cache_write),
      output,
      ms: sample.ms,
    },
  }
}

export class OpenCodeRequestLog implements RequestLog {
  readonly writesAfterTools = true
  private readonly turns = new Map<string, { since: number; seen: Set<string> }>()

  constructor(private readonly file: string) {}

  static of(
    harness: 'deveco' | 'kilo',
    env: Env,
    home: string | undefined,
    platform: Platform,
  ): OpenCodeRequestLog | null {
    const own = home ?? getEnv(env, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform)
    if (!own) return null
    const file = databasePath(harness === 'deveco' ? DEVECO : KILO, env, own, platform)
    return file ? new OpenCodeRequestLog(file) : null
  }

  async read(
    sessionId: string,
    _cwd: string,
    since: number,
    until = Number.MAX_SAFE_INTEGER,
  ): Promise<LoggedRequest[] | null> {
    // The host shares its thread with other sessions. Never wait for a writer or
    // keep the file open between reads (in particular across updates on Windows).
    try {
      const db = new DatabaseSync(this.file, { readOnly: true, timeout: 0 })
      try {
        if (layoutOf(db)?.typed !== false) return null
        const session = db.prepare('SELECT time_created FROM session WHERE id = ?').get(sessionId)
        if (!session) return null
        let turn = this.turns.get(sessionId)
        if (turn?.since !== since) {
          turn = { since, seen: new Set() }
          this.turns.set(sessionId, turn)
        }
        const rows = db.prepare(REQUESTS).all({
          $session: sessionId,
          $since: Math.max(since, nonNegative(session.time_created) ?? 0),
          $until: until,
          $seen: JSON.stringify([...turn.seen]),
        })
        const requests: LoggedRequest[] = []
        for (const row of rows) {
          if (typeof row.id !== 'string') continue
          const request = requestOf(row)
          if (!request) continue
          requests.push(request)
          turn.seen.add(row.id)
        }
        return requests
      } finally {
        db.close()
      }
    } catch (error) {
      return isBusy(error) ? [] : null
    }
  }

  forget(sessionId: string): void {
    this.turns.delete(sessionId)
  }
}
