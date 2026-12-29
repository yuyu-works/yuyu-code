// Strict remote missing-session detection and reconciliation for active Bot work requests.

import { isRecordDamaged } from '@shared/agent-host'
import {
  BOT_TERMINAL_STATUSES,
  appendIgnoredRemoteSessionId,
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
import { tYuyu } from '../i18n'
import { SessionToolError } from '../session-tools/errors'
import { DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS } from '../workflow/remote-stops'
import { STOP_LIFETIME, stopOf, type BotStop, type botStopsFile } from './remote-stop-store'
import { completedAfterWait } from './request-times'
import { parseRemoteRequestMatch } from './remote-request-match'
import { setWorkErrorTemplate } from './manager-state'
import { WAITING_LOOK_MAX_MS, WAITING_LOOK_MS } from './manager-timings'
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

/** Records a replaced remote session ID on the request so retries and restarts never re-adopt it. */
export function rememberIgnoredRemoteSession(
  request: BotRequest,
  sessionId: string | null = request.sessionId,
): void {
  if (request.targetHostId === null || !sessionId) return
  const next = appendIgnoredRemoteSessionId(request.ignoredRemoteSessionIds, sessionId)
  if (next) request.ignoredRemoteSessionIds = next
  else delete request.ignoredRemoteSessionIds
}

/** Whether `sessionId` was previously replaced on `request` and must never be re-adopted. */
export function isIgnoredRemoteSession(request: BotRequest, sessionId: string): boolean {
  const ids = normalizeIgnoredRemoteSessionIds(request.ignoredRemoteSessionIds)
  return ids?.includes(sessionId.trim()) === true
}

export function shouldProbeRemoteAfterDispatchError(
  answer: Extract<BotRemoteAnswer, { ok: false }>,
): boolean {
  // A rejected base or path can contain "timeout" without any uncertainty about creation.
  return (
    answer.code === 'offline' ||
    answer.code === 'timeout' ||
    (answer.code === 'failed' &&
      answer.remoteCode === undefined &&
      /timed?\s*out|timeout/i.test(answer.message))
  )
}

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
  workTurnGuard(request: BotRequest): () => boolean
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
  stopFile: ReturnType<typeof botStopsFile>
  syncRemoteEvents(): void
  remoteStopResolved(request: BotRequest, stopped: boolean): Promise<void>
}

export type ReconcileRemoteOutcome =
  | { kind: 'skipped' }
  | { kind: 'grace' }
  | { kind: 'failed_missing' }
  | { kind: 'found' }
  | { kind: 'offline' }
  | { kind: 'failed' }

interface CutRetry {
  delay: number
  readAt: number
  timer: ReturnType<typeof setTimeout>
  current(): boolean
  run(): Promise<void>
}

/** Reconciles remote Bot work sessions against online hosts without false positives. */
export class RemoteWorkReconciler {
  private readonly stops = new Set<BotStop>()
  private sweep?: ReturnType<typeof setInterval>
  private readonly stopping = new Set<BotStop>()
  private readonly stopAgain = new Set<BotStop>()
  private readonly stopTimers = new Map<BotStop, ReturnType<typeof setTimeout>>()
  private readonly lastProbedAt = new Map<string, number>()
  private readonly cutRetries = new Map<string, CutRetry>()

  constructor(private readonly host: RemoteWorkReconcilerHost) {}

  cutRetry(request: BotRequest): (() => Promise<void>) | undefined {
    const retry = this.cutRetries.get(request.id)
    return retry?.current() ? retry.run : undefined
  }

  /** A lost reconnect reply may be the last event for this work. Retry only that cut,
   * through the same recovery checks as a reconnect, including any pending resume. */
  retryCutLater(request: BotRequest, settle: () => Promise<void>): void {
    const { id, cutAt, targetHostId } = request
    if (targetHostId === null || cutAt === undefined || !this.host.hasRemote()) return
    const sameTurn = this.host.workTurnGuard(request)
    const current = () =>
      sameTurn() &&
      request.targetHostId === targetHostId &&
      request.cutAt === cutAt &&
      request.status === 'running' &&
      request.archivedAt === null &&
      !request.supersededBy
    if (!current()) return
    const previous = this.cutRetries.get(id)
    if (previous) clearTimeout(previous.timer)
    const delay = previous?.current()
      ? Math.min(previous.delay * 2, WAITING_LOOK_MAX_MS)
      : WAITING_LOOK_MS
    let pending: Promise<void> | undefined
    const run = async (): Promise<void> => {
      if (pending) return pending
      if (this.cutRetries.get(id)?.run !== run) return
      clearTimeout(timer)
      try {
        if (!current()) return
        pending = settle()
        await pending
      } finally {
        if (this.cutRetries.get(id)?.run === run) this.cutRetries.delete(id)
      }
    }
    const timer = setTimeout(() => void run().catch(() => {}), delay)
    timer.unref?.()
    this.cutRetries.set(id, {
      delay,
      readAt: this.host.now() + REMOTE_RECONCILE_COOLDOWN_MS,
      timer,
      current,
      run,
    })
  }

  clear(): void {
    for (const retry of this.cutRetries.values()) clearTimeout(retry.timer)
    this.cutRetries.clear()
    clearInterval(this.sweep)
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
    // A paused session already registered. Read new turns now, but still guard a missing reply.
    if (request.status !== 'paused' && this.isWithinMissingGrace(request)) return { kind: 'grace' }
    const now = this.host.now()
    if (!options.force) {
      const prev = this.lastProbedAt.get(request.id)
      if (prev !== undefined && now - prev < REMOTE_RECONCILE_COOLDOWN_MS) {
        return { kind: 'skipped' }
      }
    }

    const current = this.host.workTurnGuard(request)
    const expectedSessionId = request.sessionId
    const expectedHostId = request.targetHostId
    this.lastProbedAt.set(request.id, now)
    this.host.reconcilingRequestIds.add(request.id)
    try {
      const probe = await this.readWorkStateProbe(request)
      if (
        !current() ||
        request.targetHostId !== expectedHostId ||
        request.archivedAt !== null ||
        request.supersededBy ||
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
        const { resumedAt } = probe.state
        if (resumedAt !== undefined && resumedAt < (request.remoteResumedAt ?? 0)) {
          return { kind: 'skipped' }
        }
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
      requests?: readonly BotRequest[]
      botId?: string
      hostId?: string
      requestId?: string
      force?: boolean
      waitMs?: number
    } = {},
  ): Promise<void> | null {
    if (this.host.disposed() || !this.host.hasRemote()) return null
    const candidates = (options.requests ?? [...this.host.requests.values()]).filter(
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

    const run = Promise.allSettled(
      candidates.map(async (request) => {
        const retry = this.cutRetries.get(request.id)
        if (request.cutAt !== undefined && retry) {
          if (options.force && !options.hostId && this.host.now() >= retry.readAt) await retry.run()
          return
        }
        await this.reconcileRemoteRequest(request, { force: options.force })
      }),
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
    await this.retireStops(hostId, sessionId)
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
    request: Pick<BotRequest, 'id' | 'botId' | 'targetHostId' | 'ignoredRemoteSessionIds'> & {
      targetHostName?: string
    },
  ): Promise<
    | { kind: 'found'; match: BotRemoteRequestSessionMatch }
    | { kind: 'not_found' }
    | { kind: 'offline'; message: string; unpaired?: true }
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
        return { kind: 'offline', message: res.message, unpaired: res.unpaired }
      }
      return { kind: 'failed', message: res.message }
    }
    if (res.data === null || res.data === undefined) return { kind: 'not_found' }
    if (typeof res.data !== 'object') {
      return {
        kind: 'failed',
        message: `Invalid request session lookup response from ${request.targetHostName ?? request.targetHostId}.`,
      }
    }
    const rawSessionId = (res.data as { sessionId?: unknown }).sessionId
    if (typeof rawSessionId !== 'string' || rawSessionId.trim().length === 0) {
      return {
        kind: 'failed',
        message: `Invalid request session lookup response from ${request.targetHostName ?? request.targetHostId}.`,
      }
    }
    if (excluded?.has(rawSessionId) || excluded?.has(rawSessionId.trim())) {
      return { kind: 'not_found' }
    }
    if (
      this.hasStops &&
      !('guard' in request) &&
      (await this.lateSession(request.targetHostId, request.botId, request.id, rawSessionId.trim()))
    ) {
      return { kind: 'not_found' }
    }
    const match = parseRemoteRequestMatch(res.data, excluded)
    return match
      ? { kind: 'found', match }
      : {
          kind: 'failed',
          message: `Invalid request session lookup response from ${request.targetHostName ?? request.targetHostId}.`,
        }
  }

  get hasStops(): boolean {
    return this.stops.size > 0
  }

  /** Reattach the UI marker where it still describes this attempt. Older files only have the marker. */
  async loadStops(): Promise<void> {
    const saved = await this.host.stopFile.load().catch(() => {
      // An unreadable side file should never prevent loading the existing request ledger.
      this.host.stopFile.readOnly = true
      return { stops: [] }
    })
    if (this.host.disposed()) return
    for (const stop of saved.stops) {
      const request = this.host.requests.get(stop.id)
      if (request?.botId === stop.botId && request.targetHostId === stop.targetHostId) {
        if (
          request.sessionId === stop.sessionId &&
          stop.sessionId &&
          request.status !== 'cancelled'
        ) {
          continue
        }
        if (request.sessionId === stop.sessionId && request.status === 'cancelled') {
          if ((request.remoteResumedAt ?? 0) !== stop.guard.resumedAt) continue
          request.pendingRemoteStop = stop.guard
        } else if (!stop.sessionId && request.sessionId) {
          this.excludeReplacement(stop, request.sessionId)
        } else if (!stop.sessionId && request.remoteDispatchPending) {
          stop.awaitingReplacement = true
        }
      }
      this.stops.add(stop)
    }
    for (const request of this.host.requests.values()) {
      if (!request.pendingRemoteStop || this.stopFor(request)) continue
      const stop = stopOf(request, request.endedAt ?? request.updatedAt)
      if (stop) this.stops.add(stop)
    }
    if (saved.stops.length || this.hasStops) await this.saveStops()
  }

  private saveStops(): Promise<boolean> {
    if (this.hasStops && !this.sweep && !this.host.disposed()) {
      // An offline computer can be unpaired without another connection event.
      this.sweep = setInterval(() => void this.flushStops(), 3_600_000)
      this.sweep.unref?.()
    } else if (!this.hasStops) {
      clearInterval(this.sweep)
      this.sweep = undefined
    }
    const file = this.host.stopFile
    if (file.readOnly) return Promise.resolve(false)
    file.save({ version: 1, stops: [...this.stops] })
    return file.flushWritten()
  }

  /** Losing both copies on a failed local write would leave remote work running after restart. */
  async ensureSaved(): Promise<void> {
    if (this.hasStops && !(await this.saveStops())) {
      throw new HostError('conflict', tYuyu('remoteStopSaveFailed'))
    }
  }

  private stopFor(request: BotRequest): BotStop | undefined {
    return [...this.stops].find((stop) => stop.guard === request.pendingRemoteStop)
  }

  private attached(stop: BotStop): BotRequest | undefined {
    const request = this.host.requests.get(stop.id)
    return request?.pendingRemoteStop === stop.guard && request.status === 'cancelled'
      ? request
      : undefined
  }

  prepareStop(request: BotRequest, turnEndedAt: number | null): void {
    if (request.pendingRemoteStop && this.stopFor(request)) return
    request.pendingRemoteStop = { resumedAt: request.remoteResumedAt ?? 0, turnEndedAt }
    const stop = stopOf(request, this.host.now())
    if (stop) this.stops.add(stop)
  }

  private async finishStop(stop: BotStop, stopped: boolean, publish = true): Promise<void> {
    if (!this.stops.delete(stop)) return
    clearTimeout(this.stopTimers.get(stop))
    this.stopTimers.delete(stop)
    const request = this.attached(stop)
    if (request) {
      delete request.pendingRemoteStop
      delete request.remoteDispatchPending
      if (publish) await this.host.remoteStopResolved(request, stopped)
    } else this.host.syncRemoteEvents()
    await this.saveStops()
  }

  /** Invalidate an in-flight inspection even when the original work has already been removed. */
  async retireStops(hostId: string, sessionId: string, resumedAt?: number): Promise<void> {
    for (const stop of this.stops) {
      if (
        stop.targetHostId === hostId &&
        stop.sessionId === sessionId &&
        (resumedAt === undefined || resumedAt > stop.guard.resumedAt)
      ) {
        await this.finishStop(stop, false)
      }
    }
  }

  private excludeReplacement(stop: BotStop, sessionId: string): void {
    stop.ignoredRemoteSessionIds = appendIgnoredRemoteSessionId(
      stop.ignoredRemoteSessionIds,
      sessionId,
    )
    delete stop.awaitingReplacement
  }

  /** Pause lookups across a new dispatch until its session can be excluded on older peers too. */
  replacement(request: BotRequest): void {
    let changed = false
    for (const stop of this.stops) {
      if (stop.id !== request.id || stop.sessionId || this.attached(stop)) continue
      if (request.sessionId) this.excludeReplacement(stop, request.sessionId)
      else stop.awaitingReplacement = true
      changed = true
    }
    if (changed) void this.saveStops()
  }

  private async bind(stop: BotStop, sessionId: string): Promise<void> {
    stop.sessionId = sessionId
    const request = this.host.requests.get(stop.id)
    if (request && this.attached(stop)) {
      request.sessionId = sessionId
      delete request.remoteDispatchPending
    } else if (request) {
      rememberIgnoredRemoteSession(request, sessionId)
    }
    await Promise.all([this.saveStops(), request && this.host.remoteStopResolved(request, false)])
  }

  /** A dispatch can report its session after cancellation, even after deletion or retry. */
  async lateSession(
    hostId: string,
    botId: string,
    id: string,
    sessionId: string,
  ): Promise<boolean> {
    for (const stop of this.stops) {
      if (stop.id !== id || stop.botId !== botId || stop.targetHostId !== hostId) continue
      if (stop.sessionId === sessionId) return true
      if (
        stop.sessionId ||
        stop.awaitingReplacement ||
        stop.ignoredRemoteSessionIds?.includes(sessionId)
      )
        continue
      await this.bind(stop, sessionId)
      await this.sendStop(stop, 0)
      return true
    }
    return false
  }

  async stopCreated(request: BotRequest, sessionId?: string): Promise<void> {
    if (this.host.disposed() || !request.targetHostId) return
    if (typeof sessionId === 'string' && sessionId.trim()) {
      await this.lateSession(request.targetHostId, request.botId, request.id, sessionId.trim())
    } else {
      const stop = this.stopFor(request)
      if (stop && !stop.sessionId) await this.sendStop(stop, 0)
    }
  }

  async flushStops(hostId?: string): Promise<void> {
    if (this.host.disposed() || !this.host.hasRemote()) return
    for (const stop of this.stops) {
      if (!hostId || stop.targetHostId === hostId) await this.sendStop(stop, 0)
    }
  }

  async stopOrMarkMissingRemote(request: BotRequest): Promise<void> {
    const stop = this.stopFor(request)
    if (stop) await this.sendStop(stop)
  }

  /** Recheck delayed stops here. The bridge checks the first stop after any wake-up. */
  private async sendStop(record: BotStop, retry?: number): Promise<void> {
    const { guard: entry, targetHostId: hostId } = record
    let { sessionId } = record
    if (!this.stops.has(record) || this.host.disposed()) return
    const settle = (stopped: boolean) => this.finishStop(record, stopped, retry !== undefined)
    if (this.host.now() - record.since > STOP_LIFETIME) return settle(false)
    if (record.awaitingReplacement) return
    if (this.stopping.has(record)) {
      this.stopAgain.add(record)
      return
    }
    this.stopping.add(record)
    clearTimeout(this.stopTimers.get(record))
    this.stopTimers.delete(record)
    const current = () => {
      if (
        this.host.disposed() ||
        !this.stops.has(record) ||
        record.awaitingReplacement ||
        record.sessionId !== sessionId
      )
        return false
      const request = this.attached(record)
      return !request || (request.remoteResumedAt ?? 0) === entry.resumedAt
    }
    const later = () => {
      const attempt = retry ?? 0
      const delay = DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || !current()) return
      const timer = setTimeout(() => {
        this.stopTimers.delete(record)
        if (current()) void this.sendStop(record, attempt + 1)
      }, delay)
      timer.unref?.()
      this.stopTimers.set(record, timer)
    }
    try {
      if (retry === undefined) await this.saveStops()
      if (!current()) return
      if (!sessionId) {
        const found = await this.findExistingRemoteSession(record)
        if (!current()) return
        if (found.kind !== 'found') {
          if (found.kind === 'offline' && found.unpaired) return await settle(false)
          // The remote worktree can still be under construction after a dispatch timeout.
          if (found.kind === 'not_found' && retry === DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS.length) {
            return await settle(false)
          }
          if (found.kind !== 'offline') later()
          return
        }
        if (record.ignoredRemoteSessionIds?.includes(found.match.sessionId)) return later()
        sessionId = found.match.sessionId
        await this.bind(record, sessionId)
        if (!current()) return
      }
      const withinGrace = () => {
        const attached = this.attached(record)
        return attached
          ? this.isWithinMissingGrace(attached)
          : this.host.now() - record.since < REMOTE_MISSING_GRACE_MS
      }
      const owner = { botId: record.botId, requestId: record.id }
      if (retry !== undefined) {
        const answer = await this.host.callRemote({
          kind: 'session_state',
          hostId,
          sessionId,
          owner,
        })
        if (!current()) return
        if (!answer.ok && answer.unpaired) return await settle(false)
        if (answer.ok && answer.data === null) return await settle(false)
        const probe = classifyRemoteWorkProbe(answer, hostId)
        if (probe.kind === 'missing' && !withinGrace()) return await settle(false)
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
        guard: retry === undefined ? { ...owner, ...entry } : 'checked',
      })
      if (!current()) return
      if (stop.ok && stop.data === 'changed') {
        const request = this.attached(record)
        if (request) {
          rememberIgnoredRemoteSession(request)
          request.sessionId = null
        }
        return await settle(false)
      }
      if (stop.ok) return await settle(true)
      if (stop.unpaired) return await settle(false)
      if (classifyRemoteWorkProbe(stop, hostId).kind === 'missing' && !withinGrace()) {
        const answer = await this.host.callRemote({ kind: 'session_state', hostId, sessionId })
        if (classifyRemoteWorkProbe(answer, hostId).kind === 'missing' && current()) {
          const request = this.attached(record)
          if (retry === undefined && request) {
            rememberIgnoredRemoteSession(request)
            request.sessionId = null
            delete request.pendingRemoteStop
            request.status = 'failed'
            setWorkErrorTemplate(request, remoteMissingWorkError(request), 'bot_session_gone')
          }
          return await settle(false)
        }
      }
      if (stop.code !== 'offline') later()
    } finally {
      this.stopping.delete(record)
      if (this.stopAgain.delete(record)) await this.sendStop(record, 0)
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
