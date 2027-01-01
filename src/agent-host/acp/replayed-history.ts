// Drops transcript history that certain ACP harnesses illegally replay as `session/update`
// notifications before answering `session/resume` or `session/fork` (GitHub #2742).

import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import { harnessOf, type AgentId, type HarnessId } from '@shared/agents'

export type ReplayStep = 'resume' | 'fork'

export interface PendingUpdateBucket {
  at: number
  updates: SessionUpdate[]
}

/**
 * Harnesses whose ACP server replays prior messages before answering `session/resume` or
 * `session/fork`:
 * - `deveco`: both `resumeSession` and `forkSession` call `replayMessages` (`limit: 20`).
 * - `kilo`: `forkSession` calls `replayMessages` (`limit: 20`); `resumeSession` does not.
 * OpenCode 2.x (`packages/cli/src/acp/service.ts`, checked v2.0.32–v2.7.0) replays only in
 * `loadSession`, never in `resumeSession` or `forkSession`.
 */
const REPLAYS_ON: Partial<Record<HarnessId, ReadonlySet<ReplayStep>>> = {
  deveco: new Set<ReplayStep>(['resume', 'fork']),
  kilo: new Set<ReplayStep>(['fork']),
}

/**
 * Update variants representing conversation transcript content rather than session metadata.
 * Covers standard ACP transcript updates plus DevEco's `replayMessage` emissions (`debug-state`
 * markers and turn error mirrors both travel as `agent_message_chunk`).
 *
 * Non-history session updates (`available_commands_update`, `current_mode_update`,
 * `config_option_update`, `usage_update`, `session_info_update`) are never listed here and
 * always pass through.
 */
const REPLAYED_HISTORY_UPDATES: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'plan_update',
  'plan_removed',
  'notice',
  'compaction_update',
  'compaction_summary_chunk',
  'session_message',
  'session_message_chunk',
])

/** Whether `agentId` (including added accounts of the same harness) replays history on `step`. */
export function replaysHistoryOn(agentId: AgentId | undefined, step: ReplayStep): boolean {
  if (!agentId) return false
  return REPLAYS_ON[harnessOf(agentId)]?.has(step) === true
}

/** Whether `update` carries conversation history that must not leak into a resumed/forked turn. */
export function isReplayedHistoryUpdate(update: SessionUpdate): boolean {
  return REPLAYED_HISTORY_UPDATES.has(update.sessionUpdate)
}

/** Removes buffered history updates for `sessionId`, keeping non-history state updates intact. */
export function pruneReplayedPending(
  pending: Map<string, PendingUpdateBucket>,
  sessionId: string,
): void {
  const entry = pending.get(sessionId)
  if (!entry) return
  const kept = entry.updates.filter((update) => !isReplayedHistoryUpdate(update))
  if (kept.length === 0) pending.delete(sessionId)
  else entry.updates = kept
}

/**
 * Guards one ACP connection against history replayed before `session/resume` or `session/fork`
 * responds. No-op passthrough for every harness not listed in `REPLAYS_ON`.
 */
export class ReplayedHistoryFilter {
  private readonly dropsResume: boolean
  private readonly dropsFork: boolean
  private readonly resuming = new Map<string, number>()

  constructor(agentId: AgentId | undefined) {
    this.dropsResume = replaysHistoryOn(agentId, 'resume')
    this.dropsFork = replaysHistoryOn(agentId, 'fork')
  }

  /** Whether `update` on `sessionId` should be dropped as replayed resume history. */
  drops(sessionId: string, update: SessionUpdate): boolean {
    return this.resuming.has(sessionId) && isReplayedHistoryUpdate(update)
  }

  /** Drops replayed history for `sessionId` while `run` (`session/resume`) is in flight. */
  duringResume<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    if (!this.dropsResume) return run()
    this.resuming.set(sessionId, (this.resuming.get(sessionId) ?? 0) + 1)
    const release = (): void => {
      const remaining = (this.resuming.get(sessionId) ?? 1) - 1
      if (remaining <= 0) this.resuming.delete(sessionId)
      else this.resuming.set(sessionId, remaining)
    }
    try {
      return run().finally(release)
    } catch (error) {
      release()
      throw error
    }
  }

  /**
   * Prunes replayed history buffered under the newly forked session id as soon as `run`
   * (`session/fork`) resolves, keeping non-history state updates intact.
   */
  afterFork<T extends { sessionId: string }>(
    pending: Map<string, PendingUpdateBucket>,
    run: () => Promise<T>,
  ): Promise<T> {
    if (!this.dropsFork) return run()
    return run().then((response) => {
      pruneReplayedPending(pending, response.sessionId)
      return response
    })
  }
}
