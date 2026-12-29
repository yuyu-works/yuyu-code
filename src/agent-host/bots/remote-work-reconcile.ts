// Strict remote missing-session detection and reconciliation for active Bot work requests.

import { isRecordDamaged } from '@shared/agent-host'
import {
  BOT_TERMINAL_STATUSES,
  isBotRequestWaitingLimit,
  normalizeIgnoredRemoteSessionIds,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRemoteRequestSessionMatch,
  type BotRequest,
  type BotWorkSessionState,
} from '@shared/bots'
import { isPortError } from '@shared/port-rpc'
import { HostError } from '../errors'
import { SessionToolError } from '../session-tools/errors'
import { DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS } from '../workflow/remote-stops'
import { completedAfterWait } from './request-times'
import { parseRemoteRequestMatch } from './remote-request-match'
import { setWorkErrorTemplate } from './manager-state'
import { isLeftToUser, isQueuedResume, isReleased, updateTurnFailureError } from './resume-order'
import { cutByRestart, hasCard, plannedLimitContinueAt } from './work-state'

/** Grace period after remote work launch before a missing probe may mark the request failed. */
export const REMOTE_MISSING_GRACE_MS = 15_000

/** Minimum interval between automatic background probes for the same remote request. */
export const REMOTE_RECONCILE_COOLDOWN_MS = 10_000

/** Max time `workOf` waits for remote reconciliation probes before returning current state. */
export const REMOTE_RECONCILE_WAIT_MS = 3_000

// An unrecognized or localized transport error does not establish that a session was removed.
const SESSION_NOT_FOUND_RE =
  /^(?:session not found|this session no longer exists|这个会话已经不存在了)[.。]?$/i

export type WorkStateProbe =
  | { kind: 'found'; state: BotWorkSessionState }
  | { kind: 'missing' }
  | { kind: 'offline'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'unavailable' }

/**
 * Classifies a `BotRemoteAnswer` from a remote session lookup. Only an online host explicitly
 * returning `not_found` for the session itself (not offline, timeout, unsupported method, missing
 * host, or permission failure) counts as `missing`.
 */
export function classifyRemoteWorkProbe(res: BotRemoteAnswer, hostName: string): WorkStateProbe {
  if (res.ok) {
    if (res.data && typeof res.data === 'object') {
      return { kind: 'found', state: res.data as BotWorkSessionState }
    }
    return {
      kind: 'failed',
      message: `Invalid session state response from ${hostName}.`,
    }
  }
  if (res.code === 'offline' || res.code === 'timeout') {
    return { kind: 'offline', message: res.message }
  }
  if (res.code === 'outdated') {
    return { kind: 'failed', message: res.message }
  }
  if (
    res.code === 'not_found' &&
    !isRecordDamaged(res.data) &&
    SESSION_NOT_FOUND_RE.test(res.message.trim())
  ) {
    return { kind: 'missing' }
  }
  return { kind: 'failed', message: res.message }
}

/**
 * Returns whether an error thrown by a remote session RPC explicitly proves the session itself
 * does not exist on an online peer (excluding offline, timeout, unsupported, or permission errors).
 */
export function isExplicitRemoteSessionMissingError(error: unknown): boolean {
  if (isRecordDamaged((error as { data?: unknown } | null)?.data)) return false
  let code: string | undefined
  let message = ''
  if (error instanceof SessionToolError || error instanceof HostError) {
    code = error.code
    message = error.message
  } else if (isPortError(error)) {
    code = error.code
    message = error.message
  } else if (error && typeof error === 'object') {
    const raw = error as { code?: unknown; message?: unknown }
    if (typeof raw.code === 'string') code = raw.code
    if (typeof raw.message === 'string') message = raw.message
  }
  return code === 'not_found' && SESSION_NOT_FOUND_RE.test(message.trim())
}

/** Clear failure message for a work request whose underlying session no longer exists. */
export function remoteMissingWorkError(
  request: Pick<BotRequest, 'targetHostId' | 'targetHostName'>,
): string {
  const host = request.targetHostName?.trim()
  return request.targetHostId !== null && host
    ? `Work session no longer exists on ${host}.`
    : 'Work session no longer exists.'
}

export interface RemoteWorkReconcilerHost {
  readonly requests: ReadonlyMap<string, BotRequest>
  readonly reconcilingRequestIds: Set<string>
  disposed(): boolean
  now(): number
  hasRemote(): boolean
  localWorkState(sessionId: string): BotWorkSessionState | null | undefined
  callRemote(call: BotRemoteCall): Promise<BotRemoteAnswer>
  isProtectedFromMissing(request: BotRequest): boolean
  isProtectedFromLocalReconcile(request: BotRequest): boolean
  isLocalRunning(sessionId: string): boolean
  isLocalWaiting(sessionId: string): boolean
  hasHandlingWorkPermission(request: BotRequest): boolean
  completedAfterReworkOrWake(
    request: BotRequest,
    activeInState: boolean,
    state: BotWorkSessionState,
  ): 'none' | 'apply' | 'wait'
  hasOpenChildWork(request: BotRequest): boolean
  isStoppingSession(hostId: string | null, sessionId: string): boolean
  failMissingWork(request: BotRequest, errorMessage?: string): Promise<void>
  applySessionState(request: BotRequest, state: BotWorkSessionState): Promise<void>
  noteWorkerSeen(hostId: string, sessionId: string, state: BotWorkSessionState): void
  removeEndedRequestsForSession(
    hostId: string | null,
    sessionId: string,
    excludeIds?: ReadonlySet<string>,
  ): Promise<string[]>
  archiveSettledRequest(request: BotRequest): Promise<void>
  rememberIgnoredRemoteSession(request: BotRequest): void
  remoteStopResolved(request: BotRequest, stopped: boolean): Promise<void>
}

export type ReconcileRemoteOutcome =
  | { kind: 'skipped' }
  | { kind: 'grace' }
  | { kind: 'failed_missing' }
  | { kind: 'found' }
  | { kind: 'offline' }
  | { kind: 'failed' }

/** Reconciles remote Bot work sessions against online hosts without false positives. */
export class RemoteWorkReconciler {
  private readonly stopping = new Set<BotRequest>()
  private readonly stopAgain = new Set<BotRequest>()
  private readonly stopTimers = new Map<BotRequest, ReturnType<typeof setTimeout>>()
  private readonly lastProbedAt = new Map<string, number>()

  constructor(private readonly host: RemoteWorkReconcilerHost) {}

  clear(): void {
    this.lastProbedAt.clear()
    for (const timer of this.stopTimers.values()) clearTimeout(timer)
    this.stopTimers.clear()
    this.stopAgain.clear()
  }

  /** Probes a local or remote work session, separating explicit missing from offline/errors. */
  async readWorkStateProbe(request: BotRequest): Promise<WorkStateProbe> {
    if (!request.sessionId) return { kind: 'missing' }
    if (request.targetHostId === null) {
      const state = this.host.localWorkState(request.sessionId)
      if (state === undefined) return { kind: 'unavailable' }
      return state ? { kind: 'found', state } : { kind: 'missing' }
    }
    const res = await this.host.callRemote({
      kind: 'session_state',
      hostId: request.targetHostId,
      sessionId: request.sessionId,
    })
    return classifyRemoteWorkProbe(res, request.targetHostName)
  }

  /** Whether a freshly launched remote work request is still inside its registration grace window. */
  isWithinMissingGrace(request: BotRequest): boolean {
    if (request.targetHostId === null) return false
    const anchor =
      typeof request.startedAt === 'number' && Number.isFinite(request.startedAt)
        ? request.startedAt
        : request.createdAt
    if (typeof anchor !== 'number' || !Number.isFinite(anchor) || anchor <= 0) return false
    const age = this.host.now() - anchor
    return age >= 0 && age < REMOTE_MISSING_GRACE_MS
  }

  /** Reconciles one unfinished remote request against its online host. */
  async reconcileRemoteRequest(
    request: BotRequest,
    options: { force?: boolean; allowApplyFound?: boolean } = {},
  ): Promise<ReconcileRemoteOutcome> {
    if (this.host.disposed() || !this.host.hasRemote()) return { kind: 'skipped' }
    if (
      this.host.requests.get(request.id) !== request ||
      request.targetHostId === null ||
      request.sessionId === null ||
      request.archivedAt !== null ||
      request.supersededBy ||
      BOT_TERMINAL_STATUSES.has(request.status) ||
      this.host.reconcilingRequestIds.has(request.id) ||
      this.host.isProtectedFromMissing(request) ||
      this.host.isStoppingSession(request.targetHostId, request.sessionId) ||
      this.host.hasOpenChildWork(request)
    ) {
      return { kind: 'skipped' }
    }
    if (this.isWithinMissingGrace(request)) return { kind: 'grace' }
    const now = this.host.now()
    if (!options.force) {
      const prev = this.lastProbedAt.get(request.id)
      if (prev !== undefined && now - prev < REMOTE_RECONCILE_COOLDOWN_MS) {
        return { kind: 'skipped' }
      }
    }

    const expectedSessionId = request.sessionId
    const expectedHostId = request.targetHostId
    this.lastProbedAt.set(request.id, now)
    this.host.reconcilingRequestIds.add(request.id)
    try {
      const probe = await this.readWorkStateProbe(request)
      if (
        this.host.disposed() ||
        this.host.requests.get(request.id) !== request ||
        request.targetHostId !== expectedHostId ||
        request.sessionId !== expectedSessionId ||
        request.archivedAt !== null ||
        BOT_TERMINAL_STATUSES.has(request.status) ||
        this.host.isProtectedFromMissing(request) ||
        this.host.isStoppingSession(expectedHostId, expectedSessionId) ||
        this.host.hasOpenChildWork(request)
      ) {
        return { kind: 'skipped' }
      }
      if (probe.kind === 'missing') {
        if (this.isWithinMissingGrace(request)) return { kind: 'grace' }
        await this.host.failMissingWork(request, remoteMissingWorkError(request))
        return { kind: 'failed_missing' }
      }
      if (probe.kind === 'found') {
        this.host.noteWorkerSeen(expectedHostId, expectedSessionId, probe.state)
        if (options.allowApplyFound !== false) {
          await this.host.applySessionState(request, probe.state)
        }
        return { kind: 'found' }
      }
      return { kind: probe.kind === 'offline' ? 'offline' : 'failed' }
    } finally {
      this.host.reconcilingRequestIds.delete(request.id)
    }
  }

  /** Reconciles matching unfinished remote requests, optionally bounded by a wait budget. */
  reconcileRemoteActiveWork(
    options: {
      botId?: string
      hostId?: string
      requestId?: string
      force?: boolean
      waitMs?: number
    } = {},
  ): Promise<void> | null {
    if (this.host.disposed() || !this.host.hasRemote()) return null
    const candidates = [...this.host.requests.values()].filter(
      (r) =>
        r.targetHostId !== null &&
        r.sessionId !== null &&
        r.archivedAt === null &&
        !r.supersededBy &&
        !BOT_TERMINAL_STATUSES.has(r.status) &&
        (!options.botId || r.botId === options.botId) &&
        (!options.hostId || r.targetHostId === options.hostId) &&
        (!options.requestId || r.id === options.requestId),
    )
    if (candidates.length === 0) return null

    const run = Promise.all(
      candidates.map((request) =>
        this.reconcileRemoteRequest(request, { force: options.force }).catch(() => {}),
      ),
    ).then(() => undefined)

    if (options.waitMs !== undefined && options.waitMs > 0) {
      return (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.waitMs)
          timer.unref?.()
        })
        await Promise.race([run, timeout])
        clearTimeout(timer)
      })()
    }
    return run
  }

  /** Fails active remote work requests when the target host reports `session_removed`. */
  async onRemoteSessionRemoved(hostId: string, sessionId: string): Promise<void> {
    if (this.host.disposed()) return
    const affected = [...this.host.requests.values()].filter(
      (r) =>
        r.targetHostId === hostId &&
        r.sessionId === sessionId &&
        r.archivedAt === null &&
        !r.supersededBy &&
        !BOT_TERMINAL_STATUSES.has(r.status) &&
        !this.host.isProtectedFromMissing(r) &&
        !this.host.hasOpenChildWork(r),
    )
    const failedNow = new Set(affected.map((r) => r.id))
    for (const request of affected) {
      if (this.host.disposed()) return
      await this.host.failMissingWork(request, remoteMissingWorkError(request))
    }
    if (this.host.disposed()) return
    await this.host.removeEndedRequestsForSession(hostId, sessionId, failedNow)
  }

  /** Reconciles one local unfinished request against its live SessionManager snapshot. */
  async reconcileLocalRequest(
    request: BotRequest,
    options: { treatMissingAsFailed: boolean },
  ): Promise<void> {
    if (this.host.disposed()) return
    if (
      this.host.requests.get(request.id) !== request ||
      request.targetHostId !== null ||
      request.archivedAt !== null ||
      request.supersededBy ||
      BOT_TERMINAL_STATUSES.has(request.status) ||
      !request.sessionId ||
      request.cutAt !== undefined ||
      this.host.isProtectedFromLocalReconcile(request) ||
      this.host.reconcilingRequestIds.has(request.id) ||
      this.host.isStoppingSession(null, request.sessionId) ||
      this.host.hasOpenChildWork(request)
    ) {
      return
    }
    this.host.reconcilingRequestIds.add(request.id)
    try {
      const state = this.host.localWorkState(request.sessionId)
      if (state === undefined) return
      if (!state) {
        if (options.treatMissingAsFailed) await this.host.failMissingWork(request)
        return
      }
      if (state.archivedAt != null) {
        await this.host.applySessionState(request, state)
        return
      }
      const plannedContinueAt = plannedLimitContinueAt(state)
      const stateFailed = plannedContinueAt === null && updateTurnFailureError(state) !== null
      const activeInState =
        state.status === 'running' ||
        state.status === 'starting' ||
        state.status === 'awaiting_permission' ||
        state.permissionCount > 0 ||
        (!stateFailed && state.workPending === true)

      const boundary = this.host.completedAfterReworkOrWake(request, activeInState, state)
      if (boundary === 'apply') {
        await this.host.applySessionState(request, state)
        return
      }
      if (boundary === 'wait') return

      if (request.status === 'waiting_user' || isReleased(request)) {
        const settledIdle =
          (state.status === 'ready' || state.status === 'closed') &&
          state.permissionCount === 0 &&
          state.workPending !== true &&
          state.interrupted == null &&
          (state.lastTurnReason === 'cancelled' ||
            (state.lastTurnEndedAt !== null &&
              (!isLeftToUser(request) || completedAfterWait(request, state))))
        if (
          state.status === 'running' ||
          state.status === 'starting' ||
          (stateFailed && !cutByRestart(state)) ||
          (cutByRestart(state) &&
            state.permissionCount === 0 &&
            request.status === 'waiting_user' &&
            hasCard(request)) ||
          settledIdle
        ) {
          await this.host.applySessionState(request, state)
        }
        return
      }

      if (
        request.status === 'running' ||
        request.status === 'received' ||
        (request.status === 'queued' && !isQueuedResume(request))
      ) {
        const waiting =
          this.host.isLocalWaiting(request.sessionId) ||
          state.status === 'awaiting_permission' ||
          state.permissionCount > 0
        if (waiting) {
          if (!this.host.hasHandlingWorkPermission(request)) {
            await this.host.applySessionState(request, state)
          }
          return
        }
        if (this.host.isLocalRunning(request.sessionId)) {
          if (isBotRequestWaitingLimit(request)) {
            await this.host.applySessionState(request, state)
          }
          return
        }
        const limitContinueChanged = plannedContinueAt !== (request.continuesAt ?? null)
        const settledIdle =
          (state.status === 'ready' || state.status === 'closed') &&
          state.permissionCount === 0 &&
          state.workPending !== true &&
          state.interrupted == null &&
          (state.lastTurnReason === 'cancelled' ||
            state.lastTurnEndedAt !== null ||
            state.status === 'closed')
        if (stateFailed || settledIdle || limitContinueChanged) {
          await this.host.applySessionState(request, state)
        }
      }
    } finally {
      this.host.reconcilingRequestIds.delete(request.id)
    }
  }

  async findExistingRemoteSession(
    request: BotRequest,
  ): Promise<
    | { kind: 'found'; match: BotRemoteRequestSessionMatch }
    | { kind: 'not_found' }
    | { kind: 'offline'; message: string }
    | { kind: 'failed'; message: string }
  > {
    if (request.targetHostId === null || !this.host.hasRemote()) return { kind: 'not_found' }
    const ids = normalizeIgnoredRemoteSessionIds(request.ignoredRemoteSessionIds)
    const excluded = ids ? new Set(ids) : undefined
    const res = await this.host.callRemote({
      kind: 'find_request_session',
      hostId: request.targetHostId,
      botId: request.botId,
      requestId: request.id,
      ...(excluded && excluded.size > 0 ? { excludeSessionIds: [...excluded] } : {}),
    })
    if (!res.ok) {
      if (res.code === 'not_found') return { kind: 'not_found' }
      if (res.code === 'offline' || res.code === 'timeout') {
        return { kind: 'offline', message: res.message }
      }
      return { kind: 'failed', message: res.message }
    }
    if (res.data === null || res.data === undefined) return { kind: 'not_found' }
    if (typeof res.data !== 'object') {
      return {
        kind: 'failed',
        message: `Invalid request session lookup response from ${request.targetHostName}.`,
      }
    }
    const rawSessionId = (res.data as { sessionId?: unknown }).sessionId
    if (typeof rawSessionId !== 'string' || rawSessionId.trim().length === 0) {
      return {
        kind: 'failed',
        message: `Invalid request session lookup response from ${request.targetHostName}.`,
      }
    }
    if (excluded?.has(rawSessionId) || excluded?.has(rawSessionId.trim())) {
      return { kind: 'not_found' }
    }
    const match = parseRemoteRequestMatch(res.data, excluded)
    return match
      ? { kind: 'found', match }
      : {
          kind: 'failed',
          message: `Invalid request session lookup response from ${request.targetHostName}.`,
        }
  }

  prepareStop(request: BotRequest, turnEndedAt: number | null): void {
    request.pendingRemoteStop ??= { resumedAt: request.remoteResumedAt ?? 0, turnEndedAt }
  }

  /** A superseded request cannot restart, but a new turn must invalidate a pending stop. */
  async noteTakeover(request: BotRequest, resumedAt?: number): Promise<void> {
    const entry = request.pendingRemoteStop
    if (!entry || !resumedAt || resumedAt <= entry.resumedAt) return
    delete request.pendingRemoteStop
    clearTimeout(this.stopTimers.get(request))
    this.stopTimers.delete(request)
    await this.host.remoteStopResolved(request, false)
  }

  /** A dispatch can report its session after cancellation, even after the bridge timed out. */
  async stopCreated(request: BotRequest, sessionId?: string): Promise<void> {
    if (!request.pendingRemoteStop || request.sessionId || this.host.disposed()) return
    if (typeof sessionId === 'string' && sessionId.trim()) {
      if (request.ignoredRemoteSessionIds?.includes(sessionId.trim())) return
      request.sessionId = sessionId.trim()
      delete request.remoteDispatchPending
      await this.host.remoteStopResolved(request, false)
    }
    await this.stopOrMarkMissingRemote(request, 0)
  }

  /** A reconnect can arrive before the first stop has even reported that the peer went away. */
  async flushStops(hostId?: string): Promise<void> {
    if (this.host.disposed() || !this.host.hasRemote()) return
    for (const request of this.host.requests.values()) {
      if (!request.pendingRemoteStop || (hostId && request.targetHostId !== hostId)) continue
      await this.stopOrMarkMissingRemote(request, 0)
    }
  }

  /** Recheck delayed stops here. The bridge checks the first stop after any wake-up. */
  async stopOrMarkMissingRemote(request: BotRequest, retry?: number): Promise<void> {
    const { pendingRemoteStop: entry, targetHostId: hostId } = request
    let { sessionId } = request
    if (!entry || !hostId || this.host.disposed()) return
    if (this.stopping.has(request)) {
      this.stopAgain.add(request)
      return
    }
    this.stopping.add(request)
    clearTimeout(this.stopTimers.get(request))
    this.stopTimers.delete(request)
    const current = () =>
      !this.host.disposed() &&
      this.host.requests.get(request.id) === request &&
      request.pendingRemoteStop === entry &&
      request.status === 'cancelled' &&
      request.targetHostId === hostId &&
      request.sessionId === sessionId &&
      (request.remoteResumedAt ?? 0) === entry.resumedAt
    const settle = async (stopped: boolean) => {
      delete request.pendingRemoteStop
      delete request.remoteDispatchPending
      if (retry !== undefined) await this.host.remoteStopResolved(request, stopped)
    }
    const later = () => {
      const attempt = retry ?? 0
      const delay = DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || !current()) return
      const timer = setTimeout(() => {
        this.stopTimers.delete(request)
        if (current()) void this.stopOrMarkMissingRemote(request, attempt + 1)
      }, delay)
      timer.unref?.()
      this.stopTimers.set(request, timer)
    }
    try {
      if (!current()) return
      if (!sessionId) {
        const found = await this.findExistingRemoteSession(request)
        if (!current()) return
        if (found.kind !== 'found') {
          // The remote worktree can still be under construction after a dispatch timeout.
          if (found.kind === 'not_found' && retry === DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS.length) {
            return await settle(false)
          }
          if (found.kind !== 'offline') later()
          return
        }
        sessionId = request.sessionId = found.match.sessionId
        delete request.remoteDispatchPending
        await this.host.remoteStopResolved(request, false)
        if (!current()) return
      }
      if (retry !== undefined) {
        const answer = await this.host.callRemote({
          kind: 'session_state',
          hostId,
          sessionId,
          owner: { botId: request.botId, requestId: request.id },
        })
        if (!current()) return
        // A successful null answer means the session is no longer owned by this request.
        if (answer.ok && answer.data === null) return await settle(false)
        const probe = classifyRemoteWorkProbe(answer, request.targetHostName)
        if (probe.kind === 'missing' && !this.isWithinMissingGrace(request)) {
          return await settle(false)
        }
        if (probe.kind !== 'found') {
          if (answer.ok || answer.code !== 'offline') later()
          return
        }
        const state = probe.state
        if (typeof state.status !== 'string') return later()
        if (
          state.archivedAt != null ||
          (state.resumedAt ?? 0) !== entry.resumedAt ||
          (entry.turnEndedAt !== null &&
            state.lastTurnEndedAt != null &&
            state.lastTurnEndedAt !== entry.turnEndedAt) ||
          (!state.workPending &&
            !state.permissionCount &&
            !plannedLimitContinueAt(state) &&
            state.status !== 'running' &&
            state.status !== 'starting' &&
            state.status !== 'awaiting_permission')
        ) {
          return await settle(false)
        }
      }
      if (!current()) return
      const stop = await this.host.callRemote({
        kind: 'stop_session',
        hostId,
        sessionId,
        guard:
          retry === undefined
            ? { botId: request.botId, requestId: request.id, ...entry }
            : 'checked',
      })
      if (!current()) return
      if (stop.ok && stop.data === 'changed') {
        this.host.rememberIgnoredRemoteSession(request)
        request.sessionId = null
        return await settle(false)
      }
      if (stop.ok) return await settle(true)
      if (
        classifyRemoteWorkProbe(stop, request.targetHostName).kind === 'missing' &&
        !this.isWithinMissingGrace(request)
      ) {
        const probe = await this.readWorkStateProbe(request)
        if (probe.kind === 'missing' && current()) {
          if (retry === undefined) {
            request.status = 'failed'
            setWorkErrorTemplate(request, remoteMissingWorkError(request), 'bot_session_gone')
            this.host.rememberIgnoredRemoteSession(request)
            request.sessionId = null
          }
          return await settle(false)
        }
      }
      if (stop.code !== 'offline') later()
    } finally {
      this.stopping.delete(request)
      if (this.stopAgain.delete(request) && request.pendingRemoteStop) {
        await this.stopOrMarkMissingRemote(request, 0)
      }
    }
  }

  /**
   * Verifies and settles unfinished remote Bot work linked to `(hostId, sessionId)` when a stop
   * or archive action receives an explicit remote session-not-found error.
   */
  async reconcileMissingRemoteWork(
    hostId: string,
    sessionId: string,
    options: { callerBotId?: string | null; archive?: boolean } = {},
  ): Promise<{ reconciled: number; requestIds: string[]; archived: boolean }> {
    if (this.host.disposed() || !this.host.hasRemote()) {
      return { reconciled: 0, requestIds: [], archived: false }
    }
    const matching = [...this.host.requests.values()].filter(
      (r) =>
        r.targetHostId === hostId &&
        r.sessionId === sessionId &&
        r.archivedAt === null &&
        !r.supersededBy &&
        !BOT_TERMINAL_STATUSES.has(r.status) &&
        (!options.callerBotId || r.botId === options.callerBotId),
    )
    const reconciledIds: string[] = []
    let archivedAny = false
    for (const request of matching) {
      const outcome = await this.reconcileRemoteRequest(request, {
        force: true,
        allowApplyFound: false,
      })
      if (outcome.kind !== 'failed_missing') continue
      reconciledIds.push(request.id)
      if (options.archive === true && request.archivedAt === null) {
        await this.host.archiveSettledRequest(request)
        archivedAny = true
      }
    }
    return {
      reconciled: reconciledIds.length,
      requestIds: reconciledIds,
      archived: archivedAny,
    }
  }
}
