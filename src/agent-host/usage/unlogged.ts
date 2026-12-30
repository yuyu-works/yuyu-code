// What Kettu recorded of an agent that the agent's logs do not hold. It is shown among them, so the
// page adds up to everything the agent used: the requests Kettu made for itself, and every session
// of Antigravity whose conversation is gone, which importing its logs again no longer finds.

import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { harnessOf } from '@shared/agents'
import type { AgentId } from '@shared/thread'
import { GAP_PREFIX, HIDDEN_PREFIX, isHiddenKey, leavesNoLog } from './gaps'

type Row = Record<string, SQLOutputValue>

export interface Unlogged {
  /** The rows of Kettu's record still to be shown, by the key each gets among the logs. */
  missing: Map<string, Row>
  /** The rows shown whose session a log holds by now, or whose agent has no log left at all. */
  stale: Row[]
}

export function unloggedRecord(db: DatabaseSync): (agentId: AgentId) => Unlogged {
  // A row an agent's log gave, not one worked out beside it.
  const logRow = db.prepare(`
    SELECT 1 FROM usage WHERE source = 'log' AND agent_id BETWEEN ? AND ?
      AND key NOT GLOB '${GAP_PREFIX}*' AND key NOT GLOB '${HIDDEN_PREFIX}*' LIMIT 1`)
  // The index is named because SQLite would go through all the agent's log rows for each session.
  const record = db.prepare(`
    SELECT * FROM usage k WHERE source = 'kettu' AND agent_id BETWEEN ? AND ?
      AND (? OR NOT EXISTS (
        SELECT 1 FROM usage l INDEXED BY usage_log_sessions
        WHERE l.source = 'log' AND l.session_id IN (k.session_id, LOWER(k.session_id))
          AND l.agent_id BETWEEN ? AND ? AND l.key NOT GLOB '${HIDDEN_PREFIX}*'))`)
  const shown = db.prepare(`
    SELECT * FROM usage WHERE key GLOB '${HIDDEN_PREFIX}*' AND agent_id BETWEEN ? AND ?`)

  return (agentId) => {
    // Antigravity's logs name a session as Kettu's record does, which tells one no log is left of
    // from one that would count twice. One reader has the logs of all its accounts.
    const everySession = harnessOf(agentId) === 'antigravity'
    const accounts = everySession ? ['antigravity', 'antigravity~\uffff'] : [agentId, agentId]
    const missing = new Map<string, Row>()
    // While no log was read, Kettu's own record counts for the agent instead.
    if (logRow.get(...accounts)) {
      for (const row of record.all(...accounts, leavesNoLog(agentId) ? 1 : 0, ...accounts)) {
        const key = String(row.key)
        if (everySession || isHiddenKey(key)) missing.set(`${HIDDEN_PREFIX}${key}`, row)
      }
    }
    const stale: Row[] = []
    for (const row of shown.all(...accounts)) {
      if (!missing.delete(String(row.key))) stale.push(row)
    }
    return { missing, stale }
  }
}
