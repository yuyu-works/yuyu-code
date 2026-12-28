// Keep turn boundaries in the request's own row. A symbol survives host-side copies (including
// compacted records) but is omitted from JSON and structured clones sent to clients.
import type { BotRequest } from '@shared/bots'

const times = Symbol('requestTimes')

interface RequestTimes {
  readonly remoteTurnEndedAt?: number
  readonly wait?: { readonly since: number; readonly priorTurnEndedAt: number | null }
}

interface TimedRequest extends BotRequest {
  [times]?: RequestTimes
}

export function requestTimes(request: TimedRequest): RequestTimes | undefined {
  return request[times]
}

export function completedAfterWait(request: BotRequest, ended: number | null | undefined): boolean {
  const wait = requestTimes(request)?.wait
  return (
    typeof ended === 'number' &&
    ended > (wait?.since ?? request.updatedAt) &&
    ended !== wait?.priorTurnEndedAt
  )
}

export function noteInterruptedWait(
  request: TimedRequest,
  since: number,
  priorTurnEndedAt: number | null,
): void {
  request[times] = { ...request[times], wait: { since, priorTurnEndedAt } }
}

export function noteTurnEnd(request: TimedRequest, ended: number | null | undefined): void {
  if (request.targetHostId !== null && ended != null) request[times] = { remoteTurnEndedAt: ended }
  else delete request[times]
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
  const { remoteTurnEndedAt, wait } = raw as Record<string, unknown>
  const timing: RequestTimes =
    typeof row.targetHostId === 'string' && isTime(remoteTurnEndedAt) ? { remoteTurnEndedAt } : {}
  if (row.status === 'waiting_user' && wait && typeof wait === 'object') {
    const { since, priorTurnEndedAt } = wait as Record<string, unknown>
    if (isTime(since) && (priorTurnEndedAt === null || isTime(priorTurnEndedAt))) {
      return { [times]: { ...timing, wait: { since, priorTurnEndedAt } } }
    }
  }
  return timing.remoteTurnEndedAt === undefined ? {} : { [times]: timing }
}
