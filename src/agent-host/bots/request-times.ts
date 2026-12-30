// Keep turn boundaries in the request's own row. A symbol survives host-side copies (including
// compacted records) but is omitted from JSON and structured clones sent to clients.
import type { BotRequest } from '@shared/bots'
import type { WorkSessionUpdate } from './manager-state'

const times = Symbol('requestTimes')

interface RequestTimes {
  readonly resumedAfterWait?: number
  readonly lastTurnId?: string
  readonly remoteTurnEndedAt?: number
  readonly wait?: { readonly since: number; readonly priorTurnEndedAt: number | null }
}

interface TimedRequest extends BotRequest {
  [times]?: RequestTimes
}

export function requestTimes(request: TimedRequest): RequestTimes | undefined {
  return request[times]
}

export function isNewRunnerResume(request: BotRequest, resumedAt: number | undefined): boolean {
  return (
    request.targetHostId !== null &&
    resumedAt !== undefined &&
    resumedAt > (request.remoteResumedAt ?? 0)
  )
}

// Older ledgers have no turn boundary. The runner can announce a new resume while
// still showing the previous result, so keep the marker across reads and restarts.
export function noteRunnerResume(
  request: TimedRequest,
  resumedAt: number | undefined,
  waiting: boolean,
): void {
  if (!isNewRunnerResume(request, resumedAt)) return
  const timing = request[times]
  if (waiting && (!timing || (!timing.wait && timing.resumedAfterWait !== undefined))) {
    request[times] = { resumedAfterWait: resumedAt }
  }
  request.remoteResumedAt = resumedAt
}

export function completedAfterWait(request: BotRequest, update: WorkSessionUpdate): boolean {
  const { lastTurnEndedAt: ended, lastTurnId } = update
  if (typeof ended !== 'number') return false
  const timing = requestTimes(request)
  if (timing?.lastTurnId && lastTurnId) return lastTurnId !== timing.lastTurnId
  const prior = timing?.wait?.priorTurnEndedAt
  if (request.targetHostId !== null) {
    if (prior !== undefined) return ended !== prior
    const resumed = timing?.resumedAfterWait
    return resumed !== undefined && resumed === update.resumedAt && ended >= resumed
  }
  return ended > (timing?.wait?.since ?? request.updatedAt) && ended !== prior
}

// A closed session with no completed turn is distinct from a missing or stale summary.
export function runnerWasCut(request: BotRequest, update: WorkSessionUpdate): boolean {
  if (request.resume?.arrived || update.workPending) return false
  if (request.resume && update.missingResume === request.resume.requestId) return true
  if (update.interrupted) return true
  return (
    update.status === 'closed' &&
    update.lastTurnEndedAt === null &&
    !request.resume &&
    requestTimes(request)?.remoteTurnEndedAt === undefined
  )
}

/** The runner may still show its last result while the follow-up waits to start. */
export function awaitingRemoteTurn(request: BotRequest, update: WorkSessionUpdate): boolean {
  if (request.targetHostId === null || update.archivedAt != null) return false
  const queued = request.status === 'queued' && request.cutAt !== undefined
  if (request.status !== 'running' && !queued) return false
  if (update.status !== 'ready' && update.status !== 'closed' && update.status !== 'failed')
    return false
  if (runnerWasCut(request, update) || request.remoteRetry) return false
  if (update.interrupted) return request.resume?.arrived === true
  if (update.workPending || update.permissionCount) return false
  const timing = requestTimes(request)
  if (timing?.lastTurnId && update.lastTurnId) return timing.lastTurnId === update.lastTurnId
  const prior = request.resume?.baseLastTurnAt ?? timing?.remoteTurnEndedAt
  if (request.resume && request.resume.baseLastTurnAt === undefined && prior == null) return true
  if (update.lastTurnEndedAt != null) return update.lastTurnEndedAt === prior
  return request.cutAt !== undefined || request.resume !== undefined
}

export function noteInterruptedWait(
  request: TimedRequest,
  since: number,
  priorTurnEndedAt: number | null,
  priorTurnId?: string,
): void {
  request[times] = {
    ...request[times],
    ...(priorTurnId ? { lastTurnId: priorTurnId } : {}),
    wait: { since, priorTurnEndedAt },
  }
}

export function noteTurnEnd(
  request: TimedRequest,
  ended: number | null | undefined,
  lastTurnId?: string,
): void {
  const remote = request.targetHostId !== null && ended != null
  if (!remote && !lastTurnId) delete request[times]
  else
    request[times] = {
      ...(remote ? { remoteTurnEndedAt: ended } : {}),
      ...(lastTurnId ? { lastTurnId } : {}),
    }
}

export function requestForStorage(
  request: TimedRequest,
): BotRequest & { requestTimes?: RequestTimes } {
  const timing = request[times]
  return timing ? { ...request, requestTimes: timing } : request
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function parseRequestTimes(row: Record<string, unknown>): { [times]?: RequestTimes } {
  const raw = row.requestTimes
  if (!raw || typeof raw !== 'object') return {}
  const { lastTurnId, remoteTurnEndedAt, wait, resumedAfterWait } = raw as Record<string, unknown>
  const timing: RequestTimes = {
    ...(typeof row.targetHostId === 'string' && isTime(remoteTurnEndedAt)
      ? { remoteTurnEndedAt }
      : {}),
    ...(typeof lastTurnId === 'string' && lastTurnId ? { lastTurnId } : {}),
  }
  if (row.status === 'waiting_user' && wait && typeof wait === 'object') {
    const { since, priorTurnEndedAt } = wait as Record<string, unknown>
    if (isTime(since) && (priorTurnEndedAt === null || isTime(priorTurnEndedAt))) {
      return { [times]: { ...timing, wait: { since, priorTurnEndedAt } } }
    }
  }
  if (
    row.status === 'waiting_user' &&
    typeof row.targetHostId === 'string' &&
    isTime(resumedAfterWait) &&
    resumedAfterWait === row.remoteResumedAt
  ) {
    return { [times]: { resumedAfterWait } }
  }
  return !timing.lastTurnId && timing.remoteTurnEndedAt === undefined ? {} : { [times]: timing }
}
