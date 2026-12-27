import type { HostContract } from '@shared/agent-host'
import { isAgentId } from '@shared/agents'
import type { BotGrantLevel, BotRemoteEvent, BotRequest, BotWorkSessionState } from '@shared/bots'
import type { BotReworkRearmHandle } from './manager-deps'
import type { WorkSessionUpdate } from './manager-state'
import { updateTurnFailureError } from './resume-order'

type Update = Extract<BotRemoteEvent, { kind: 'session_update' }>

interface RetryHost {
  request(id: string): BotRequest | undefined
  allowed(request: BotRequest, level?: BotGrantLevel): boolean
  stopped(request: BotRequest): boolean
  lastEnd(request: BotRequest): number | undefined
  read(request: BotRequest): Promise<BotWorkSessionState | null>
  rearm(request: BotRequest, retry: RemoteWorkRetry): Promise<BotReworkRearmHandle | null>
  apply(request: BotRequest, state: BotWorkSessionState): Promise<void>
}

/** A begin reply may never reach the executing computer. Keep the failure until its turn starts. */
export class RemoteWorkRetries {
  private readonly pending = new Map<string, RemoteWorkRetry>()
  private readonly started = new WeakMap<BotRequest, RemoteWorkRetry>()
  private readonly attempts = new WeakMap<BotRequest, Set<string>>()

  constructor(private readonly host: RetryHost) {}

  clear(): void {
    this.pending.clear()
  }

  delete(id: string): void {
    this.pending.delete(id)
  }

  reset(request: BotRequest): void {
    this.pending.delete(request.id)
    this.started.delete(request)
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
    if (action === 'confirm') {
      if (retry?.attempt !== attempt || !this.current(request, retry) || retry.confirmed)
        return false
      if (!this.host.allowed(request, params.level)) return false
      retry.confirmed = true
      return true
    }
    const seen = this.attempts.get(request) ?? new Set<string>()
    this.attempts.set(request, seen)
    if (action === 'rollback') {
      // A timeout can put the rollback ahead of the begin on a new connection.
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
  rearmed(request: BotRequest, retry?: RemoteWorkRetry): void {
    this.pending.delete(request.id)
    if (retry) this.started.set(request, retry)
    else this.started.delete(request)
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
    if (retry.turnSeen(state)) {
      if (!(await this.confirm(request, retry))) return false
    } else if (state.archivedAt == null) {
      return updateTurnFailureError(state) !== null
    }
    await this.host.apply(request, state)
    return false
  }

  private async confirm(request: BotRequest, retry: RemoteWorkRetry): Promise<boolean> {
    if (!retry.confirmed && !this.host.allowed(request)) return false
    const rearmed = await this.host.rearm(request, retry)
    return (
      !!rearmed &&
      request.status === 'running' &&
      !request.supersededBy &&
      request.archivedAt === null &&
      this.started.get(request) === retry
    )
  }

  /** Ignore a late failure before it can put the old agent back on the request. */
  ignore(request: BotRequest, event: Update): boolean {
    if (!this.attempts.has(request)) return false
    if (request.supersededBy || request.archivedAt !== null || request.status === 'cancelled') {
      return true
    }
    return this.started.get(request)?.priorFailure(request, event) ?? false
  }

  confirmUpdate(request: BotRequest, event: Update): Promise<boolean> | undefined {
    const retry = this.pending.get(request.id)
    if (!retry) return
    if (retry.turnSeen(event)) return this.confirm(request, retry)
    if (event.archivedAt == null) return Promise.resolve(false)
  }

  /** A probe may have settled this very turn before its resume marker reached the home. */
  shouldNoteResume(request: BotRequest, event: Update): boolean {
    if (!this.attempts.has(request)) return true
    if (event.archivedAt != null) return false
    return !(
      this.started.has(request) &&
      event.lastTurnEndedAt != null &&
      event.lastTurnEndedAt === this.host.lastEnd(request)
    )
  }

  startedTurn(request: BotRequest): RemoteWorkRetry | undefined {
    return this.started.get(request)
  }
}

export class RemoteWorkRetry {
  confirmed = false
  private readonly agentId: BotRequest['agentId']
  readonly sessionId: string

  constructor(
    request: BotRequest,
    readonly attempt: string,
    private readonly endedAt: number | undefined,
  ) {
    this.sessionId = request.sessionId!
    this.agentId = request.agentId
  }

  /** An account change also identifies a new result when the runner's clock went back. */
  turnSeen(update: WorkSessionUpdate): boolean {
    if (update.archivedAt != null && !this.hasResult(update)) return false
    if (
      update.status === 'running' ||
      update.status === 'starting' ||
      update.status === 'awaiting_permission' ||
      update.permissionCount > 0 ||
      (update.workPending && updateTurnFailureError(update) === null)
    ) {
      return true
    }
    if (!this.hasResult(update)) return false
    if (isAgentId(update.agentId) && update.agentId !== this.agentId) {
      // Before starting, a handoff briefly shows the new agent with the old failure.
      return (
        update.status !== 'closed' ||
        updateTurnFailureError(update) === null ||
        (update.lastTurnEndedAt != null && update.lastTurnEndedAt !== this.endedAt)
      )
    }
    return (
      this.endedAt !== undefined &&
      update.lastTurnEndedAt != null &&
      update.lastTurnEndedAt > this.endedAt
    )
  }

  priorFailure(request: BotRequest, update: WorkSessionUpdate): boolean {
    if (updateTurnFailureError(update) === null) return false
    if (isAgentId(update.agentId) && request.agentId !== this.agentId) {
      return update.agentId === this.agentId
    }
    if (this.endedAt !== undefined && update.lastTurnEndedAt != null) {
      return update.lastTurnEndedAt <= this.endedAt
    }
    return false
  }

  /** A finished retry is not a cut turn, even if the two computers' clocks disagree. */
  hasResult(update: WorkSessionUpdate): boolean {
    return (
      (update.status === 'ready' ||
        update.status === 'closed' ||
        update.status === 'failed' ||
        update.status === 'auth_required') &&
      update.permissionCount === 0 &&
      (update.workPending !== true || updateTurnFailureError(update) !== null) &&
      (update.lastTurnEndedAt != null || updateTurnFailureError(update) !== null)
    )
  }
}
