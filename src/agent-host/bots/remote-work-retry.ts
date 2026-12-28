import type { HostContract } from '@shared/agent-host'
import { isAgentId } from '@shared/agents'
import type { BotGrantLevel, BotRemoteEvent, BotRequest, BotWorkSessionState } from '@shared/bots'
import type { BotReworkRearmHandle } from './manager-deps'
import type { BotRequestReworkBoundary, WorkSessionUpdate } from './manager-state'
import { hasRetryResult, updateTurnFailureError } from './resume-order'

type Update = Extract<BotRemoteEvent, { kind: 'session_update' }>

type RetryTurn = NonNullable<BotRequest['remoteRetry']>

interface RetryHost {
  request(id: string): BotRequest | undefined
  allowed(request: BotRequest, level?: BotGrantLevel): boolean
  stopped(request: BotRequest): boolean
  lastEnd(request: BotRequest): number | null
  read(request: BotRequest): Promise<BotWorkSessionState | null>
  rearm(request: BotRequest, retry: RemoteWorkRetry): Promise<BotReworkRearmHandle | null>
  apply(request: BotRequest, state: BotWorkSessionState): Promise<void>
}

/** A prepare reply may never reach the executing computer. Keep the failure until its turn starts. */
export class RemoteWorkRetries {
  private readonly pending = new Map<string, RemoteWorkRetry>()
  private readonly attempts = new WeakMap<BotRequest, Set<string>>()

  constructor(private readonly host: RetryHost) {}

  clear(): void {
    this.pending.clear()
  }

  delete(id: string): boolean {
    return this.pending.delete(id)
  }

  reset(request: BotRequest): void {
    this.pending.delete(request.id)
    delete request.remoteRetry
    this.attempts.delete(request)
  }

  async answer(
    request: BotRequest,
    params: HostContract['bots.workRetry']['params'],
  ): Promise<boolean> {
    if (this.host.stopped(request)) return false
    if (params.action === 'check') {
      return (
        (request.status === 'failed' || request.status === 'running') && this.host.allowed(request)
      )
    }
    const { action, attempt } = params
    if (!attempt || request.status !== 'failed') return false
    const retry = this.pending.get(request.id)
    if (action === 'confirm' || action === 'start') {
      if (retry?.attempt !== attempt || !this.current(request, retry)) return false
      if (!this.host.allowed(request, params.level)) return false
      if (action === 'confirm') {
        if (retry.confirmedLevel) return false
        retry.confirmedLevel = params.level
      } else {
        // A stop or a grant change can overtake the confirmation on its way back.
        if (retry.confirmedLevel !== params.level || retry.claimed) return false
        retry.claimed = true
      }
      return true
    }
    const seen = this.attempts.get(request) ?? new Set<string>()
    this.attempts.set(request, seen)
    if (action === 'rollback') {
      // A timeout can put the rollback ahead of prepare on a new connection.
      seen.add(attempt)
      if (retry?.attempt !== attempt) return false
      this.pending.delete(request.id)
      return true
    }
    // The runner serializes retries. If only its outgoing link failed there is no reconnect
    // event here, so verify the previous attempt when the user selects an agent again.
    if (seen.has(attempt) || !this.host.allowed(request)) return false
    if (retry) {
      if (!(await this.reconcile(request, retry))) return false
      if (!this.current(request, retry) || seen.has(attempt) || !this.host.allowed(request))
        return false
    }
    seen.add(attempt)
    this.pending.set(request.id, new RemoteWorkRetry(request, attempt, this.host.lastEnd(request)))
    return true
  }

  current(request: BotRequest, retry: RemoteWorkRetry): boolean {
    return (
      this.host.request(request.id) === request &&
      this.pending.get(request.id) === retry &&
      request.sessionId === retry.sessionId &&
      request.status === 'failed' &&
      !request.supersededBy &&
      request.archivedAt === null &&
      !this.host.stopped(request)
    )
  }

  /** Claim the turn before persisting it. Its very next update may be its final summary. */
  rearmed(
    request: BotRequest,
    options: { remoteRetry?: RemoteWorkRetry; resumedBy?: BotRequest['agentId'] },
    boundary?: BotRequestReworkBoundary,
  ): void {
    this.pending.delete(request.id)
    const { remoteRetry: retry, resumedBy } = options
    const previous = request.remoteRetry
    if (retry) {
      retry.turn.priorEnd = boundary?.priorTurnEndedAt ?? retry.turn.priorEnd
      request.remoteRetry = retry.turn
    } else if (
      previous &&
      boundary &&
      resumedBy === previous.from &&
      resumedBy !== request.agentId
    ) {
      // A return seen only through a resume still replaces the last worker.
      // Keep its end for late summaries without restoring permission to start.
      request.remoteRetry = {
        sessionId: previous.sessionId,
        from: request.agentId,
        priorEnd: boundary.priorTurnEndedAt,
      }
    } else delete request.remoteRetry
  }

  async reconnect(hostId: string): Promise<void> {
    for (const [id, retry] of [...this.pending]) {
      const request = this.host.request(id)
      if (request?.targetHostId !== hostId) continue
      // A probe can beat the handoff. Keep watching across later disconnects until a
      // turn, a matching rollback or a fresh selection resolves this attempt.
      await this.reconcile(request, retry)
    }
  }

  /** True only when the executing computer still shows the original failure. */
  private async reconcile(request: BotRequest, retry: RemoteWorkRetry): Promise<boolean> {
    if (!this.current(request, retry)) return false
    const state = await this.host.read(request)
    if (!state || !this.current(request, retry)) return false
    if (this.priorFailure(request, state)) return false
    if (retry.turnSeen(state)) {
      if (!(await this.confirm(request, retry))) return false
    } else if (state.archivedAt == null) {
      return updateTurnFailureError(state) !== null
    }
    await this.host.apply(request, state)
    return false
  }

  private async confirm(request: BotRequest, retry: RemoteWorkRetry): Promise<boolean> {
    if (!retry.claimed && !this.host.allowed(request)) return false
    const rearmed = await this.host.rearm(request, retry)
    return (
      !!rearmed &&
      request.status === 'running' &&
      !request.supersededBy &&
      request.archivedAt === null &&
      request.remoteRetry === retry.turn
    )
  }

  /** Ignore a late failure before it can put the old agent back on the request. */
  ignore(request: BotRequest, event: Update): boolean {
    // Replacement survives a restart even when the pending attempt does not.
    if (request.supersededBy) return true
    if (!request.remoteRetry && !this.attempts.has(request)) return false
    if (request.archivedAt !== null || request.status === 'cancelled') return true
    return this.priorFailure(request, event)
  }

  confirmUpdate(request: BotRequest, event: Update): Promise<boolean> | undefined {
    const retry = this.pending.get(request.id)
    if (!retry) return
    if (retry.turnSeen(event)) return this.confirm(request, retry)
    if (event.archivedAt == null) return Promise.resolve(false)
  }

  /** A probe may still be reading this turn's reply when its resume marker reaches the home. */
  shouldNoteResume(request: BotRequest, event: Update, reading?: WorkSessionUpdate): boolean {
    if (!request.remoteRetry && !this.attempts.has(request)) return true
    if (event.archivedAt != null) return false
    return !(
      request.remoteRetry &&
      event.lastTurnEndedAt != null &&
      (event.lastTurnEndedAt === reading?.lastTurnEndedAt ||
        event.lastTurnEndedAt === this.host.lastEnd(request))
    )
  }

  priorFailure(request: BotRequest, update: WorkSessionUpdate): boolean {
    const retry = request.remoteRetry
    if (!retry || updateTurnFailureError(update) === null) return false
    const { agentId, lastTurnEndedAt: end } = update
    if (isAgentId(agentId) && request.agentId !== retry.from) {
      if (agentId !== retry.from) return false
      // After a restart only the runner's increasing resume marker can
      // distinguish a return to this worker from a late failure.
      const resumed =
        request.status === 'failed' &&
        (update.resumedAt ?? 0) > (request.remoteResumedAt ?? 0) &&
        hasRetryResult(update)
      return (
        (!this.pending.has(request.id) && !resumed) ||
        end == null ||
        end === retry.priorEnd ||
        end === retry.completedAt
      )
    }
    if (end == null || retry.priorEnd === null) return false
    // During the running write the request still shows the old worker. A
    // different worker can finish earlier, but may still carry the old end.
    if (isAgentId(agentId) && agentId !== retry.from) return end === retry.priorEnd
    return end <= retry.priorEnd
  }
}

export class RemoteWorkRetry {
  confirmedLevel?: BotGrantLevel
  claimed = false
  readonly turn: RetryTurn

  constructor(
    request: BotRequest,
    readonly attempt: string,
    priorEnd: number | null,
  ) {
    this.turn = { sessionId: request.sessionId!, from: request.agentId, priorEnd }
  }

  get sessionId(): string {
    return this.turn.sessionId
  }

  /** An account change also identifies a new result when the runner's clock went back. */
  turnSeen(update: WorkSessionUpdate): boolean {
    if (update.archivedAt != null && !hasRetryResult(update)) return false
    if (
      update.status === 'running' ||
      update.status === 'starting' ||
      update.status === 'awaiting_permission' ||
      update.permissionCount > 0 ||
      (update.workPending && updateTurnFailureError(update) === null)
    ) {
      return true
    }
    if (!hasRetryResult(update)) return false
    if (isAgentId(update.agentId) && update.agentId !== this.turn.from) {
      // Before starting, a handoff briefly shows the new agent with the old failure.
      return (
        update.status !== 'closed' ||
        updateTurnFailureError(update) === null ||
        (this.turn.priorEnd !== null &&
          update.lastTurnEndedAt != null &&
          update.lastTurnEndedAt !== this.turn.priorEnd)
      )
    }
    return (
      this.turn.priorEnd !== null &&
      update.lastTurnEndedAt != null &&
      update.lastTurnEndedAt > this.turn.priorEnd
    )
  }
}
