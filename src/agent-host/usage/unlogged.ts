// What Kettu recorded of an agent that the agent's logs do not hold. It is shown among them, so the
// page adds up to everything the agent used: the requests Kettu made for itself, and every session
// of a harness in EVERY_SESSION no log is left of, which importing the logs again no longer finds.

import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { harnessOf } from '@shared/agents'
import type { AgentId, HarnessId } from '@shared/thread'
import { GAP_PREFIX, HIDDEN_PREFIX, isHiddenKey, leavesNoLog } from './gaps'
import type { UsageRow } from './model'

type Row = Record<string, SQLOutputValue>

/**
 * Harnesses whose logs name a session as Kettu's record does and never leave a deleted session's
 * usage counted under a fork or subagent, which tells one no log is left of from one that would
 * count twice. Their accounts can share a folder or pass it on, so they are settled together, and
 * a session is looked for in the logs of them all.
 */
const EVERY_SESSION: ReadonlySet<HarnessId> = new Set([
  'antigravity',
  'codex',
  'deveco',
  'kilo',
  'opencode',
  'pi',
])

/** The agent to settle for `agentId`: one stands for all accounts that are settled together. */
export function settledWith(agentId: AgentId): AgentId {
  const harness = harnessOf(agentId)
  return EVERY_SESSION.has(harness) ? harness : agentId
}

export function unloggedRecord(db: DatabaseSync) {
  // A row an agent's log gave, not one worked out beside it.
  const logRow = db.prepare(`
    SELECT 1 FROM usage WHERE source = 'log' AND agent_id BETWEEN ? AND ?
      AND key NOT GLOB '${GAP_PREFIX}*' AND key NOT GLOB '${HIDDEN_PREFIX}*' LIMIT 1`)
  // A Pi log read before copies were left out may have its messages under a fork's session.
  const mayHoldCopies = db.prepare(`
    SELECT 1 FROM cursors WHERE agent_id BETWEEN 'pi' AND 'pi~\uffff'
      AND (state IS NULL OR NOT json_valid(state) OR COALESCE(json_extract(state, '$.v'), 0) < 2)
    LIMIT 1`)
  // The index is named because SQLite would go through all the agent's log rows for each session.
  const record = db.prepare(`
    WITH unlogged AS MATERIALIZED (
      SELECT id FROM (
        SELECT DISTINCT session_id AS id FROM usage
        WHERE source = 'kettu' AND agent_id BETWEEN ? AND ?)
      WHERE NOT EXISTS (
        SELECT 1 FROM usage INDEXED BY usage_log_sessions
        WHERE source = 'log' AND session_id IN (id, LOWER(id))
          AND agent_id BETWEEN ? AND ? AND key NOT GLOB '${HIDDEN_PREFIX}*'))
    SELECT key, session_id IS NULL OR session_id IN unlogged AS unlogged FROM usage
    WHERE source = 'kettu' AND agent_id BETWEEN ? AND ?`)
  const shown = db.prepare(`
    SELECT * FROM usage WHERE key GLOB '${HIDDEN_PREFIX}*' AND agent_id BETWEEN ? AND ?`)
  const shownCounts = db.prepare(`
    SELECT agent_id, COUNT(*) AS rows FROM usage WHERE key GLOB '${HIDDEN_PREFIX}*'
    GROUP BY +agent_id`)
  const shownOfSession = db.prepare(`
    SELECT * FROM usage INDEXED BY usage_log_sessions
    WHERE source = 'log' AND session_id = ? AND key GLOB '${HIDDEN_PREFIX}*'`)

  return {
    /** The keys of the rows of the record to show among the logs, and the rows shown so far. */
    of(agentId: AgentId): { wanted: string[]; shown: Row[] } {
      const harness = harnessOf(agentId)
      const together = EVERY_SESSION.has(harness)
      const everySession = together && !(harness === 'pi' && mayHoldCopies.get())
      const agent = settledWith(agentId)
      const agents = [agent, together ? `${agent}~\uffff` : agent]
      const wanted: string[] = []
      // While no log was read, Kettu's own record counts for the agent instead.
      if (logRow.get(...agents)) {
        for (const row of record.all(...agents, ...agents, ...agents)) {
          const key = String(row.key)
          const unlogged = row.unlogged === 1
          if (isHiddenKey(key) ? unlogged || leavesNoLog(agentId) : unlogged && everySession) {
            wanted.push(key)
          }
        }
      }
      return { wanted, shown: shown.all(...agents) }
    },

    /** How many rows are shown so of each agent. None of them came from a log. */
    counts(): Map<string, number> {
      return new Map(shownCounts.all().map((row) => [String(row.agent_id), Number(row.rows)]))
    },

    /** The rows shown of the sessions `read` from a log, which count from it from now on. */
    replacedBy(read: readonly UsageRow[]): Row[] {
      const sessions = new Map<string, Set<HarnessId>>()
      for (const { source, agentId, sessionId } of read) {
        const harness = harnessOf(agentId)
        if (source !== 'log' || !sessionId || !EVERY_SESSION.has(harness)) continue
        const id = sessionId.toLowerCase()
        let harnesses = sessions.get(id)
        if (!harnesses) {
          harnesses = new Set()
          sessions.set(id, harnesses)
        }
        harnesses.add(harness)
      }
      return [...sessions].flatMap(([id, harnesses]) =>
        shownOfSession.all(id).filter((row) => {
          const agentId = String(row.agent_id) as AgentId
          if (!harnesses.has(harnessOf(agentId))) return false
          const hidden = isHiddenKey(String(row.key).slice(HIDDEN_PREFIX.length))
          return !hidden || !leavesNoLog(agentId)
        }),
      )
    },
  }
}
