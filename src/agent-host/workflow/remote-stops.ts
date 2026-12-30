// Tracks and retries remote workflow step stop requests that failed while a paired computer was
// offline or transiently unreachable, verifying local task state, remote session ownership, and
// remote-clock turn identity before re-sending stop.

import { harnessOf } from '@shared/agents'
import {
  ACTIVE_DISPATCH_STATUSES,
  type HostBridgeAnswer,
  type HostBridgeCall,
  type RemoteSessionInspect,
  type RemoteSessionSummary,
  type RemoteToolStopResult,
} from '@shared/host-dispatch'
import {
  isRankedHarness,
  permissionModeRank,
  rankedModesOf,
  workflowPermissionForRank,
  workflowPermissionRank,
} from '@shared/permission-modes'
import type { PendingRemoteStop, PendingRemoteStopReason } from '@shared/workflow'
import type { RoundRecord, TaskRecord } from './model'
import type { StopOwner, WorkflowStopsFile } from './remote-stop-store'
import { LIVE } from './views'

const RECHECK_MS = 60 * 60 * 1000
const RETENTION_MS = 30 * 24 * RECHECK_MS

/** Timed retry backoff for connected-but-failing stops: 30s, 2m, 10m; afterwards wait for reconnect or boot. */
export const DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000]

export interface RemoteStopDeps {
  file?: WorkflowStopsFile
  tasks: Map<string, TaskRecord>
  isClosed(): boolean
  hasRemote(): boolean
  selfHostId(): string
  now(): number
  locked<T>(fn: () => T | Promise<T>): Promise<T>
  save(task: TaskRecord): void
  syncRemoteEvents(): void
  callRemote(call: HostBridgeCall, timeoutMs: number): Promise<HostBridgeAnswer>
  timeoutMs(): number
  retryDelaysMs?: readonly number[]
  log(level: 'info' | 'warn' | 'error', message: string): void
}

function sameTarget(entry: PendingRemoteStop, hostId: string, sessionId: string): boolean {
  return entry.hostId === hostId && entry.sessionId === sessionId
}

function sameStop(current: PendingRemoteStop, expected: PendingRemoteStop): boolean {
  return (
    sameTarget(current, expected.hostId, expected.sessionId) &&
    current.roundId === expected.roundId &&
    current.since === expected.since &&
    current.turnStartedAt === expected.turnStartedAt &&
    current.userTurnAt === expected.userTurnAt
  )
}

function stopKey(taskId: string, hostId: string, sessionId: string): string {
  return `${taskId}:${hostId}:${sessionId}`
}

/** Classifies a failed remote call as offline vs connected-but-failing (timeout or transient error). */
function failureReason(answer: Extract<HostBridgeAnswer, { ok: false }>): PendingRemoteStopReason {
  if (answer.code === 'offline' && answer.remoteCode !== 'timeout') return 'offline'
  return 'failed'
}

/**
 * Captures the remote computer's own turn timestamps (`turnStartedAt` and `userTurnAt`) observed
 * while `round` runs, so deferred stop checks compare only remote-clock values. Returns true when
 * `round.remoteTurn` changed.
 */
export function noteRemoteTurn(
  round: RoundRecord,
  summary: Pick<RemoteSessionSummary, 'turnStartedAt' | 'userTurnAt'> | null | undefined,
  options?: { resetTurn?: boolean },
): boolean {
  if (!summary) return false
  const prev = round.remoteTurn
  let startedAt = options?.resetTurn ? null : prev?.startedAt
  let userTurnAt = prev?.userTurnAt
  if (!options?.resetTurn && summary.turnStartedAt !== undefined) {
    if (summary.turnStartedAt !== null || startedAt === undefined) {
      startedAt = summary.turnStartedAt
    }
  }
  if (summary.userTurnAt !== undefined) {
    userTurnAt = summary.userTurnAt
  }
  if (startedAt === undefined && userTurnAt === undefined) return false
  if (prev && prev.startedAt === startedAt && prev.userTurnAt === userTurnAt) return false
  round.remoteTurn = {
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(userTurnAt !== undefined ? { userTurnAt } : {}),
  }
  return true
}

/** Clears the previous turn's `startedAt` before sending a new prompt to the same remote session. */
export function resetRemoteTurnForSend(round: RoundRecord | undefined): void {
  if (!round?.remoteTurn) return
  round.remoteTurn = {
    startedAt: null,
    ...(round.remoteTurn.userTurnAt !== undefined
      ? { userTurnAt: round.remoteTurn.userTurnAt }
      : {}),
  }
}

/** Whether any live, unpaused round across all running tasks currently owns `(hostId, sessionId)`. */
function hasActiveLocalOwner(
  tasks: ReadonlyMap<string, TaskRecord>,
  hostId: string,
  sessionId: string,
): boolean {
  for (const task of tasks.values()) {
    if (task.status !== 'running') continue
    for (const round of task.rounds) {
      if (round.hostId !== hostId || round.sessionId !== sessionId) continue
      if (LIVE.has(round.state) && !round.pausedByCircuitBreaker && round.state !== 'stuck') {
        return true
      }
    }
  }
  return false
}

/** Verifies local task/round state still warrants stopping `entry` before calling the remote host. */
export function isPendingRemoteStopStillValid(
  tasks: ReadonlyMap<string, TaskRecord>,
  taskId: string,
  entry: PendingRemoteStop,
): boolean {
  const task = tasks.get(taskId)
  if (!task) return false
  if (!task.pendingRemoteStops?.some((s) => sameStop(s, entry))) {
    return false
  }
  const round = task.rounds.find((r) => r.id === entry.roundId)
  if (!round || round.hostId !== entry.hostId) return false
  if (
    round.sessionId !== entry.sessionId &&
    !(round.sessionId === null && round.state === 'stopped')
  ) {
    return false
  }
  if (
    task.status === 'running' &&
    LIVE.has(round.state) &&
    !round.pausedByCircuitBreaker &&
    round.state !== 'stuck'
  ) {
    return false
  }
  return !hasActiveLocalOwner(tasks, entry.hostId, entry.sessionId)
}

/** Verifies an inspected remote session still belongs to `task` on this coordinator host. */
export function verifyRemoteStopOwnership(
  task: StopOwner,
  entry: Pick<PendingRemoteStop, 'sessionId'>,
  selfHostId: string,
  inspect: RemoteSessionInspect,
): boolean {
  if (inspect.summary?.id !== entry.sessionId) return false
  if (inspect.summary.bot !== null && inspect.summary.bot !== undefined) return false
  if (inspect.summary.routine !== null && inspect.summary.routine !== undefined) return false
  if (inspect.remoteStartedBy === undefined) return true
  if (inspect.remoteStartedBy === null) return false
  const expectedSessionId = task.from?.sessionId ?? task.id
  return (
    inspect.remoteStartedBy.hostId === selfHostId &&
    inspect.remoteStartedBy.sessionId === expectedSessionId
  )
}

/** A displayed choice can restrict the replacement, never authorize skipping the stop. */
export function rememberReplacementLimit(round: RoundRecord, inspect: RemoteSessionInspect): void {
  const agentId = round.by?.agentId
  if (!agentId || inspect.summary.agentId !== agentId) return
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness)) return
  round.replacementMode ??= null
  const mode = inspect.mode?.id
  if (!mode) return
  const rank = permissionModeRank(harness, mode)
  const limit = workflowPermissionRank(round.replacementLimit ?? 'full-access')
  if (rank === null || rank > limit) return
  // The stop readback can omit the choice or report a wider mode of the same tier.
  const modes = rankedModesOf(harness)
  if (
    rank === limit &&
    round.replacementMode &&
    modes.indexOf(round.replacementMode) <= modes.indexOf(mode)
  )
    return
  round.replacementLimit = workflowPermissionForRank(rank)
  round.replacementMode = mode
}

/** An archived report must close this round, using only the executing computer's clock. */
export function isFinalRemoteTurn(
  round: RoundRecord,
  inspect: RemoteSessionInspect,
  baseLastTurnAt?: number | null,
  archive?: RemoteSessionSummary,
): boolean {
  const last = inspect.summary.lastTurn
  if (
    !last ||
    !Number.isFinite(last.endedAt) ||
    last.endedAt <= (baseLastTurnAt ?? -1) ||
    last.endedAt < (round.remoteTurn?.startedAt ?? 0) ||
    last.endedAt < (round.remoteTurn?.userTurnAt ?? 0) ||
    inspect.runningWork?.length
  ) {
    return false
  }
  for (const summary of [inspect.summary, archive]) {
    if (!summary) continue
    if (
      ACTIVE_DISPATCH_STATUSES.has(summary.status) ||
      summary.permissionCount > 0 ||
      summary.workPending ||
      summary.stillRunning ||
      summary.turnStartedAt != null ||
      (summary.userTurnAt ?? 0) > (round.remoteTurn?.userTurnAt ?? 0) ||
      summary.lastTurn?.reason === 'cancelled' ||
      (summary.lastTurn && summary.lastTurn.endedAt !== last.endedAt)
    ) {
      return false
    }
  }
  return true
}

export type RemoteStopInspectDecision =
  { action: 'stop' } | { action: 'drop'; reason: 'ownership' | 'idle' | 'new_turn' }

/**
 * Decides whether a deferred `stop_session` should still be sent after inspecting the remote
 * session. Compares only remote-clock values (`turnStartedAt` and `userTurnAt`), never local
 * `since` against remote timestamps, and keeps legacy behavior when older hosts omit turn fields.
 */
export function verifyRemoteStopInspect(
  task: StopOwner,
  entry: PendingRemoteStop,
  selfHostId: string,
  inspect: RemoteSessionInspect,
): RemoteStopInspectDecision {
  if (!verifyRemoteStopOwnership(task, entry, selfHostId, inspect)) {
    return { action: 'drop', reason: 'ownership' }
  }
  const summary = inspect.summary
  const turnActive = ACTIVE_DISPATCH_STATUSES.has(summary.status)
  const workActive =
    Boolean(inspect.runningWork && inspect.runningWork.length > 0) ||
    Boolean(summary.stillRunning) ||
    summary.workPending === true
  if (!turnActive && !workActive) {
    return { action: 'drop', reason: 'idle' }
  }
  if (
    typeof entry.turnStartedAt === 'number' &&
    typeof summary.turnStartedAt === 'number' &&
    summary.turnStartedAt !== entry.turnStartedAt
  ) {
    return { action: 'drop', reason: 'new_turn' }
  }
  if (typeof summary.userTurnAt === 'number') {
    const knownUserTurnAt = entry.userTurnAt ?? 0
    if (summary.userTurnAt > knownUserTurnAt) {
      return { action: 'drop', reason: 'new_turn' }
    }
  }
  return { action: 'stop' }
}

export class RemoteStopManager {
  private readonly inFlight = new Set<string>()
  private readonly retryAfterFlight = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()

  private readonly detached = new Map<string, StopOwner>()
  private readFailed = false
  private recheckTimer?: ReturnType<typeof setTimeout>

  constructor(private readonly deps: RemoteStopDeps) {}

  private *owners(): Iterable<StopOwner> {
    yield* this.deps.tasks.values()
    yield* this.detached.values()
  }

  private owner(id: string): StopOwner | undefined {
    return this.deps.tasks.get(id) ?? this.detached.get(id)
  }

  private valid(taskId: string, entry: PendingRemoteStop): boolean {
    if (this.deps.now() - entry.since > RETENTION_MS) return false
    if (this.deps.tasks.has(taskId)) {
      return isPendingRemoteStopStillValid(this.deps.tasks, taskId, entry)
    }
    const owner = this.detached.get(taskId)
    return (
      !!owner?.pendingRemoteStops?.some((s) => sameStop(s, entry)) &&
      !hasActiveLocalOwner(this.deps.tasks, entry.hostId, entry.sessionId)
    )
  }

  async load(): Promise<void> {
    const file = this.deps.file
    if (file) {
      const loaded = await file.load().catch((error: unknown) => {
        this.deps.log('error', `Could not read workflow stops: ${String(error)}`)
        return null
      })
      this.readFailed = loaded === null
      if (!loaded) {
        this.scheduleRecheck()
        return
      }
      // A crash after writing this file but before removing the task leaves both copies.
      for (const row of loaded.stops) {
        if (this.deps.tasks.has(row.id)) continue
        const current = this.detached.get(row.id)
        if (!current) {
          this.detached.set(row.id, row)
          continue
        }
        // A late creation reply may already have supplied a newer stop for the same session.
        for (const stop of row.pendingRemoteStops ?? []) {
          const { hostId, sessionId } = stop
          if (current.pendingRemoteStops?.some((s) => sameTarget(s, hostId, sessionId))) continue
          this.upsert(current, stop)
        }
      }
      if (loaded.stops.length !== this.detached.size) await this.persist()
    }
    this.scheduleRecheck()
  }

  /** Transfer only verified stops before removing the task, under the same engine lock. */
  async detach(task: TaskRecord): Promise<boolean> {
    const pendingRemoteStops = task.pendingRemoteStops?.filter((s) => this.valid(task.id, s))
    if (!pendingRemoteStops?.length) return true
    if (this.readFailed) await this.load()
    if (this.readFailed || this.deps.isClosed()) return false
    this.detached.set(task.id, { id: task.id, from: task.from, pendingRemoteStops })
    if (await this.persist()) return true
    this.detached.delete(task.id)
    return false
  }

  /** Only a create reply for a cancelled round may add a session to a deleted task. */
  async recordDeletedStep(
    task: TaskRecord,
    round: RoundRecord,
    hostId: string,
    sessionId: string,
  ): Promise<void> {
    if (this.readFailed) await this.load()
    if (this.deps.isClosed() || this.deps.tasks.has(task.id)) return
    if (hasActiveLocalOwner(this.deps.tasks, hostId, sessionId)) return
    const owner = this.detached.get(task.id) ?? { id: task.id, from: task.from }
    this.detached.set(task.id, owner)
    const entry = this.entryOf(round, hostId, sessionId)
    if (!this.upsert(owner, entry)) return
    this.deps.syncRemoteEvents()
    await this.persist()
    // Unlike an immediate cancellation, a delayed reply always needs a fresh inspection.
    void this.sendPrepared(task.id, entry)
  }

  private async persist(): Promise<boolean> {
    const file = this.deps.file
    if (!file || file.readOnly || this.readFailed) return false
    try {
      file.save({ version: 1, stops: [...this.detached.values()] })
      return await file.flushWritten()
    } catch (error) {
      this.deps.log('error', `Could not save workflow stops: ${String(error)}`)
      return false
    }
  }

  private save(owner: StopOwner): void {
    const task = this.deps.tasks.get(owner.id)
    if (task === owner) {
      this.deps.save(task)
    } else if (this.detached.get(owner.id) === owner) {
      if (!owner.pendingRemoteStops?.length) this.detached.delete(owner.id)
      void this.persist()
    }
  }

  /** Offline machines may be unpaired without ever sending a reconnect event. */
  private scheduleRecheck(): void {
    if (this.recheckTimer || this.deps.isClosed() || !this.hasPending()) return
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = undefined
      void this.flush(undefined, true).finally(() => this.scheduleRecheck())
    }, RECHECK_MS)
    this.recheckTimer.unref?.()
  }

  private retryDelays(): readonly number[] {
    return this.deps.retryDelaysMs ?? DEFAULT_REMOTE_STOP_RETRY_DELAYS_MS
  }

  /** Cancels all pending retry timers when the engine shuts down. */
  close(): void {
    clearTimeout(this.recheckTimer)
    for (const timer of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
    this.retryAttempts.clear()
  }

  private cancelRetryTimer(key: string): void {
    const timer = this.retryTimers.get(key)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(key)
    }
  }

  private scheduleRetry(taskId: string, entry: PendingRemoteStop): void {
    const key = stopKey(taskId, entry.hostId, entry.sessionId)
    this.cancelRetryTimer(key)
    if (this.deps.isClosed() || (entry.reason ?? 'offline') !== 'failed') return
    const delays = this.retryDelays()
    const attempt = this.retryAttempts.get(key) ?? 0
    if (attempt >= delays.length) return
    const delayMs = delays[attempt]!
    this.retryAttempts.set(key, attempt + 1)
    const timer = setTimeout(() => {
      this.retryTimers.delete(key)
      if (this.deps.isClosed()) return
      const current = this.owner(taskId)?.pendingRemoteStops?.find((s) =>
        sameTarget(s, entry.hostId, entry.sessionId),
      )
      if (!current) return
      void this.sendPrepared(taskId, { ...current })
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(key, timer)
  }

  hasPending(): boolean {
    for (const task of this.owners()) {
      if (task.pendingRemoteStops && task.pendingRemoteStops.length > 0) return true
    }
    return false
  }

  /** Removes a pending stop entry from `task` (must hold engine lock). */
  clear(task: StopOwner, hostId: string, sessionId: string): boolean {
    const key = stopKey(task.id, hostId, sessionId)
    this.cancelRetryTimer(key)
    this.retryAttempts.delete(key)
    const list = task.pendingRemoteStops
    if (!list || list.length === 0) return false
    const next = list.filter((entry) => !sameTarget(entry, hostId, sessionId))
    if (next.length === list.length) return false
    if (next.length === 0) delete task.pendingRemoteStops
    else task.pendingRemoteStops = next
    return true
  }

  /** Clears pending stops for a remote session across every task (e.g. on `session_removed`). */
  clearAcrossTasks(hostId: string, sessionId: string): boolean {
    let changed = false
    for (const task of this.owners()) {
      if (this.clear(task, hostId, sessionId)) {
        this.save(task)
        changed = true
      }
    }
    if (changed) this.deps.syncRemoteEvents()
    return changed
  }

  /** A user turn can arrive while the stop or an older inspection is still in flight. */
  noteUserTurn(task: TaskRecord | undefined, hostId: string, summary: RemoteSessionSummary): void {
    const { userTurnAt } = summary
    if (typeof userTurnAt !== 'number') return
    const clearOldTurn = (owner: StopOwner) => {
      const entry = owner.pendingRemoteStops?.find((s) => sameTarget(s, hostId, summary.id))
      if (!entry || userTurnAt <= (entry.userTurnAt ?? 0)) return
      this.clear(owner, hostId, summary.id)
      this.save(owner)
      this.deps.syncRemoteEvents()
    }
    if (task) clearOldTurn(task)
    for (const owner of this.detached.values()) clearOldTurn(owner)
  }

  private upsert(task: StopOwner, entry: PendingRemoteStop): boolean {
    const list = task.pendingRemoteStops ?? []
    const idx = list.findIndex((existing) => sameTarget(existing, entry.hostId, entry.sessionId))
    if (idx < 0) {
      task.pendingRemoteStops = [...list, entry]
      this.scheduleRecheck()
      return true
    }
    const existing = list[idx]!
    if (
      existing.roundId === entry.roundId &&
      existing.reason === entry.reason &&
      existing.turnStartedAt === entry.turnStartedAt &&
      existing.userTurnAt === entry.userTurnAt
    ) {
      return false
    }
    const next = [...list]
    next[idx] = entry
    task.pendingRemoteStops = next
    return true
  }

  private async updateReason(
    taskId: string,
    entry: PendingRemoteStop,
    reason: PendingRemoteStopReason,
  ): Promise<PendingRemoteStop | null> {
    return this.deps.locked(() => {
      if (this.deps.isClosed()) return null
      const task = this.owner(taskId)
      const list = task?.pendingRemoteStops
      if (!task || !list) return null
      const idx = list.findIndex((s) => sameStop(s, entry))
      if (idx < 0) return null
      const existing = list[idx]!
      if (existing.reason === reason) return { ...existing }
      const updated: PendingRemoteStop = { ...existing, reason }
      const next = [...list]
      next[idx] = updated
      task.pendingRemoteStops = next
      this.save(task)
      return { ...updated }
    })
  }

  /** Called under the engine lock, before writing the cancelled task. */
  prepare(
    task: TaskRecord,
    round: RoundRecord,
    hostId: string,
    sessionId: string,
  ): PendingRemoteStop | null {
    if (!this.deps.hasRemote() || this.deps.isClosed()) return null
    const existing = task.pendingRemoteStops?.find((s) => sameTarget(s, hostId, sessionId))
    if (existing?.roundId === round.id) return null
    const entry = this.entryOf(round, hostId, sessionId)
    this.upsert(task, entry)
    return entry
  }

  private entryOf(round: RoundRecord, hostId: string, sessionId: string): PendingRemoteStop {
    const turnStartedAt = round.remoteTurn?.startedAt
    const userTurnAt = round.remoteTurn?.userTurnAt
    return {
      hostId,
      hostName: round.hostName ?? null,
      sessionId,
      roundId: round.id,
      stepId: round.stepId,
      since: this.deps.now(),
      reason: 'failed',
      ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
      ...(userTurnAt !== undefined ? { userTurnAt } : {}),
    }
  }

  /** Only hand work to a new session once the owned turn and its delegates are idle. */
  async stopForReplacement(
    task: TaskRecord,
    round: RoundRecord,
  ): Promise<boolean | 'confirmation'> {
    const { hostId, sessionId } = round
    if (!hostId || !sessionId || this.deps.isClosed()) return false
    const entry = this.entryOf(round, hostId, sessionId)
    const inspect = async () => {
      const answer = await this.deps.callRemote(
        { kind: 'inspect_session', hostId, sessionId },
        this.deps.timeoutMs(),
      )
      if (!answer.ok || !answer.data) return null
      const data = answer.data as RemoteSessionInspect
      if (data.remoteStartedBy === undefined) return 'confirmation' as const
      if (
        !data.remoteStartedBy ||
        this.deps.isClosed() ||
        task.status !== 'running' ||
        round.sessionId !== sessionId ||
        task.circuitBreaker?.tripped ||
        round.pausedByCircuitBreaker ||
        !LIVE.has(round.state)
      )
        return null
      const decision = verifyRemoteStopInspect(task, entry, this.deps.selfHostId(), data)
      if (decision.action === 'drop' && decision.reason !== 'idle') return null
      rememberReplacementLimit(round, data)
      if (decision.action === 'stop') return 'stop'
      return data.held ||
        data.summary.permissionCount ||
        data.summary.turnStartedAt != null ||
        data.summary.lastTurn?.continuesAt != null
        ? 'stop'
        : 'idle'
    }
    const decision = await inspect()
    // An older host's idle summary can hide queued input. Stop also clears that queue.
    if (decision === 'confirmation') return decision
    if (decision === null) return false
    if (!(await this.stopNow(task, round, hostId, sessionId))) return false
    const after = await inspect()
    return after === 'confirmation' ? after : after === 'idle'
  }

  /** Sends an immediate stop for a remote step session; records it for retry on failure. */
  async stopNow(
    task: TaskRecord,
    round: RoundRecord,
    hostId: string,
    sessionId: string,
  ): Promise<boolean> {
    if (!this.deps.hasRemote() || this.deps.isClosed()) return false
    const taskId = task.id
    const entry = this.entryOf(round, hostId, sessionId)
    const hostLabel = entry.hostName ?? hostId
    let answer: HostBridgeAnswer
    try {
      answer = await this.deps.callRemote(
        { kind: 'stop_session', hostId, sessionId, cascade: true },
        this.deps.timeoutMs(),
      )
    } catch (error) {
      answer = {
        ok: false,
        code: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }
    if (answer.ok || answer.code === 'not_found' || answer.unpaired) {
      await this.deps.locked(() => {
        const current = this.owner(taskId)
        if (!current) return
        if (this.clear(current, hostId, sessionId)) {
          this.save(current)
          this.deps.syncRemoteEvents()
        }
      })
      return (
        answer.ok && !!answer.data && !(answer.data as RemoteToolStopResult).remoteFailed?.length
      )
    }
    const reason = failureReason(answer)
    this.deps.log(
      'warn',
      `Could not stop remote step session ${sessionId} on ${hostLabel}: ${answer.message}`,
    )
    const recorded = await this.deps.locked(() => {
      if (this.deps.isClosed()) return null
      const current = this.owner(taskId)
      if (!current) return null
      if (hasActiveLocalOwner(this.deps.tasks, hostId, sessionId)) return null
      entry.reason = reason
      if (this.upsert(current, entry)) {
        this.save(current)
        this.deps.syncRemoteEvents()
      }
      return entry
    })
    if (recorded && reason === 'failed') {
      const key = stopKey(taskId, hostId, sessionId)
      this.retryAttempts.delete(key)
      this.scheduleRetry(taskId, recorded)
    }
    return false
  }

  /** Retries pending remote stops for `hostId` (or all hosts when omitted) after verifying ownership. */
  async flush(hostId?: string, periodic = false): Promise<void> {
    if (!this.deps.hasRemote() || this.deps.isClosed()) return
    const work: { taskId: string; entry: PendingRemoteStop }[] = []
    for (const task of this.owners()) {
      for (const entry of task.pendingRemoteStops ?? []) {
        if (hostId !== undefined && entry.hostId !== hostId) continue
        const key = stopKey(task.id, entry.hostId, entry.sessionId)
        if (periodic && this.deps.now() - entry.since <= RETENTION_MS) {
          if (entry.reason === 'failed' || this.inFlight.has(key)) continue
        }
        this.cancelRetryTimer(key)
        this.retryAttempts.delete(key)
        work.push({ taskId: task.id, entry: { ...entry } })
      }
    }
    for (const item of work) {
      await this.sendPrepared(item.taskId, item.entry, undefined, periodic)
    }
  }

  /** Only the first send, started under the cancellation lock, can skip remote inspection. */
  async sendPrepared(
    taskId: string,
    entry: PendingRemoteStop,
    initialSave?: Promise<void>,
    silent = false,
  ): Promise<void> {
    const key = stopKey(taskId, entry.hostId, entry.sessionId)
    if (this.deps.isClosed()) return
    if (this.inFlight.has(key)) {
      this.retryAfterFlight.add(key)
      return
    }
    this.inFlight.add(key)
    try {
      if (initialSave) {
        if (!this.checkCurrentLocked(taskId, entry)) return
      } else if (!(await this.checkCurrent(taskId, entry))) return

      const inspect = initialSave
        ? null
        : await this.deps.callRemote(
            {
              kind: 'inspect_session',
              hostId: entry.hostId,
              sessionId: entry.sessionId,
              ...(silent ? { silent: true } : {}),
            },
            this.deps.timeoutMs(),
          )
      if (inspect && !inspect.ok) {
        if (inspect.code === 'not_found' || inspect.unpaired) {
          await this.dropPending(taskId, entry)
          return
        }
        const reason = failureReason(inspect)
        if (reason === 'offline') {
          await this.updateReason(taskId, entry, 'offline')
          this.cancelRetryTimer(key)
          return
        }
        if (inspect.remoteCode !== 'unknown_method') {
          this.deps.log(
            'warn',
            `Could not inspect remote step session ${entry.sessionId} on ${entry.hostName ?? entry.hostId} before stopping: ${inspect.message}`,
          )
          const updated = await this.updateReason(taskId, entry, 'failed')
          if (updated) this.scheduleRetry(taskId, updated)
          return
        }
      } else if (inspect?.data) {
        const decision = await this.deps.locked((): RemoteStopInspectDecision => {
          const task = this.owner(taskId)
          if (!task || !this.valid(taskId, entry)) {
            return { action: 'drop', reason: 'ownership' }
          }
          return verifyRemoteStopInspect(
            task,
            entry,
            this.deps.selfHostId(),
            inspect.data as RemoteSessionInspect,
          )
        })
        if (decision.action === 'drop') {
          if (decision.reason === 'ownership') {
            this.deps.log(
              'warn',
              `Skipped deferred stop for remote session ${entry.sessionId} on ${entry.hostName ?? entry.hostId}: session no longer belongs to task ${taskId}`,
            )
          } else if (decision.reason === 'new_turn') {
            this.deps.log(
              'info',
              `Skipped deferred stop for remote session ${entry.sessionId} on ${entry.hostName ?? entry.hostId}: a newer turn is running there`,
            )
          }
          await this.dropPending(taskId, entry)
          return
        }
      }

      if (inspect && !(await this.checkCurrent(taskId, entry))) return

      const answer = await this.deps.callRemote(
        { kind: 'stop_session', hostId: entry.hostId, sessionId: entry.sessionId, cascade: true },
        this.deps.timeoutMs(),
      )
      // Dispatch promptly, but never let the acknowledgement overtake the cancellation on disk.
      if (initialSave) await initialSave
      if (answer.ok || answer.code === 'not_found' || answer.unpaired) {
        await this.dropPending(taskId, entry)
      } else {
        const reason = failureReason(answer)
        this.deps.log(
          'warn',
          `Deferred stop for remote step session ${entry.sessionId} on ${entry.hostName ?? entry.hostId} failed: ${answer.message}`,
        )
        const updated = await this.updateReason(taskId, entry, reason)
        if (updated && reason === 'failed') this.scheduleRetry(taskId, updated)
        else this.cancelRetryTimer(key)
      }
    } catch (error) {
      if (initialSave) await initialSave
      this.deps.log(
        'warn',
        `Deferred stop for remote step session ${entry.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      const updated = await this.updateReason(taskId, entry, 'failed')
      if (updated) this.scheduleRetry(taskId, updated)
    } finally {
      this.inFlight.delete(key)
      if (this.retryAfterFlight.delete(key)) {
        const current = this.owner(taskId)?.pendingRemoteStops?.find((s) =>
          sameTarget(s, entry.hostId, entry.sessionId),
        )
        if (current) void this.sendPrepared(taskId, current)
      }
    }
  }

  private checkCurrent(taskId: string, entry: PendingRemoteStop): Promise<boolean> {
    return this.deps.locked(() => this.checkCurrentLocked(taskId, entry))
  }

  private checkCurrentLocked(taskId: string, entry: PendingRemoteStop): boolean {
    if (this.deps.isClosed()) return false
    if (this.valid(taskId, entry)) return true
    const task = this.owner(taskId)
    if (task && this.clearIfCurrent(task, entry)) {
      this.save(task)
      this.deps.syncRemoteEvents()
    }
    return false
  }

  private clearIfCurrent(task: StopOwner, entry: PendingRemoteStop): boolean {
    if (!task.pendingRemoteStops?.some((s) => sameStop(s, entry))) return false
    return this.clear(task, entry.hostId, entry.sessionId)
  }

  private async dropPending(taskId: string, entry: PendingRemoteStop): Promise<void> {
    await this.deps.locked(() => {
      const task = this.owner(taskId)
      if (task && this.clearIfCurrent(task, entry)) {
        this.save(task)
        this.deps.syncRemoteEvents()
      }
    })
  }
}
