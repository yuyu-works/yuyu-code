// Whether a session's last turn stopped early, so that one click in the empty composer can carry
// it on.

import type { HostResult, LastTurn, SessionSummary } from './agent-host'
import { isQuotaLimitLastTurn } from './at-limit'
import {
  failedAfterTurnEnd,
  isAgentOutputEntry,
  trailingRetryableNotice,
  retryableTurn,
  type AgentId,
  type SessionProviderView,
  type SessionInterrupted,
  type ThreadEntry,
  type SessionStatus,
  type ThreadState,
} from './thread'

export interface StoppedTurnInput {
  status: SessionStatus
  origin: SessionSummary['origin']
  /** Absent while a turn runs, and from hosts too old to report it. */
  lastTurn?: LastTurn | null
  /** Set when a restart or crash of the host cut the turn. */
  interrupted?: SessionInterrupted | null
  /** A terminal has the session open and writes to it. */
  heldOutside?: boolean
  /** The session's agent is removed or turned off. */
  mustSwitch?: boolean
  /** Another agent, account or provider is picked to go on with the next message. */
  hasPendingSwitch?: boolean
  /** The composer holds something to send, which its button sends instead. */
  holdsMessage?: boolean
}

export interface StoppedTurn {
  /** Tells this ending from the session's others. */
  key: string
  reason: 'interrupted' | 'cancelled' | 'failed' | 'limit'
  /** When Kettu carries the session on by itself, in ms since the epoch; null when it will not. */
  continuesAt: number | null
}

/** The turn Continue carries on; null when it ended normally or no message can go now. */
export function stoppedTurn(input: StoppedTurnInput): StoppedTurn | null {
  if (input.holdsMessage || input.heldOutside || input.origin === 'subagent') return null
  if (input.mustSwitch && !input.hasPendingSwitch) return null
  const { status, lastTurn, interrupted } = input
  const free = status === 'ready' || status === 'closed'
  // The agent of a session in these states takes nothing, but another one can take over.
  const stuck = status === 'failed' || status === 'auth_required'
  if (!free && !(stuck && input.hasPendingSwitch)) return null
  if (interrupted) {
    return { key: `interrupted:${interrupted.at}`, reason: 'interrupted', continuesAt: null }
  }
  if (!lastTurn) return null
  const { reason, endedAt, continuesAt } = lastTurn
  if (reason !== 'cancelled' && reason !== 'failed' && reason !== 'limit') return null
  return {
    key: `${reason}:${endedAt}`,
    reason,
    // A plan was made for the agent that hit the limit, not for the one taking over.
    continuesAt:
      isQuotaLimitLastTurn(lastTurn) && !input.hasPendingSwitch && typeof continuesAt === 'number'
        ? continuesAt
        : null,
  }
}

/**
 * Whether the failed turn left nothing of the agent's to go on from, so that Continue sends its
 * message again, as Retry does.
 */
export function continueResends(state: Pick<ThreadState, 'order' | 'byId'>): boolean {
  const failed = retryableTurn(state)
  if (!failed) return false
  return state.order.slice(state.order.indexOf(failed.prompt.id) + 1).every((id) => {
    const entry = state.byId[id]
    return !entry || !isAgentOutputEntry(entry)
  })
}

/** Optional agent/account handoff parameters consumed before re-running a failed turn on retry. */
export interface RetrySwitchAgentParams {
  agentId: AgentId
  options?: Record<string, string | boolean>
  /** Target third-party model provider; null switches explicitly back to official login. */
  provider?: SessionProviderView | null
  /** Target role reference, null to exit the current role, or undefined to keep it. */
  role?: string | null
  summarize?: boolean
  language?: string
}

export interface RetryTarget {
  noticeId: string
  turnId: string
}

export interface RetryParams {
  sessionId: string
  switchAgent?: RetrySwitchAgentParams
  /** Go on in a new conversation of the agent, where the error offers it. */
  startOver?: boolean
  /** Supplied by a client retrying a specific card, never inferred from its message text. */
  failure?: RetryTarget
}

/** Older saved failures have no turn id. A retry that reuses the card always writes a new one. */
export function retryTurnId(
  notice: ThreadEntry | null | undefined,
  last: LastTurn | null | undefined,
): string | undefined {
  if (notice?.kind !== 'notice' || (last?.reason !== 'failed' && last?.reason !== 'limit')) return
  if (notice.retryTurnId) return notice.retryTurnId
  if (Number.isSafeInteger(last.endedAt)) return `legacy-${last.endedAt}`
}

type RetrySummary = Partial<Pick<SessionSummary, 'supportsTargetedRetry' | 'lastTurn' | 'status'>>

/** A legacy host retries only its current failure. Keep its timestamp on the client. */
export function retryCardTurnId(
  state: ThreadState,
  entryId: string,
  summary: RetrySummary | undefined,
): string | undefined {
  const notice = state.byId[entryId]
  if (!summary?.supportsTargetedRetry) {
    if (notice?.kind !== 'notice' || notice.retryTurnId || state.session.heldOutside) return
    if (summary?.status && summary.status !== 'ready' && summary.status !== 'closed') return
    // Older hosts count a later plan or task delivery as new work.
    const tail = state.order.findLast((id) => {
      const kind = state.byId[id]?.kind
      return id === entryId || kind === 'plan' || kind === 'task_delivery'
    })
    if (tail !== entryId) return
  }
  return retryTurnId(notice, summary?.lastTurn)
}

export function retryContext(
  state: ThreadState | null | undefined,
  summary: RetrySummary | undefined,
  clicked?: RetryTarget,
) {
  const failed = state ? retryableTurn(state) : null
  const ready = state?.session.status === 'ready' || state?.session.status === 'closed'
  const notice = ready ? (failed?.notice ?? trailingRetryableNotice(state)) : null
  const turnId = state && notice && retryCardTurnId(state, notice.id, summary)
  if (clicked && (notice?.id !== clicked.noticeId || turnId !== clicked.turnId)) return null
  if (notice && !turnId) return null
  return {
    failure:
      summary?.supportsTargetedRetry && notice && turnId
        ? { noticeId: notice.id, turnId }
        : undefined,
    content: failed?.prompt.content,
    keepDraft: !!(
      state &&
      failed &&
      (failed.prompt.reportBatch || failedAfterTurnEnd(state, failed))
    ),
  }
}

/** Keep a submitted retry locked until the new turn reaches the replica. */
export class FailedTurnRetry {
  private pending = false

  async run(
    send: () => Promise<HostResult<'sessions.retry'>>,
    busy: (value: boolean) => void,
  ): Promise<void> {
    if (this.pending) return
    this.pending = true
    busy(true)
    let started = false
    try {
      started = (await send()) !== 'skipped'
    } finally {
      if (!started) {
        this.pending = false
        busy(false)
      }
    }
  }
}
