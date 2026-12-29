// A stop belongs to a particular attempt, not to the request that may be retried or deleted.
import path from 'node:path'
import { normalizeIgnoredRemoteSessionIds, type BotRequest } from '@shared/bots'
import { JsonFile, type LogFn } from '../storage'

export interface BotStop {
  id: string
  botId: string
  targetHostId: string
  sessionId: string | null
  since: number
  guard: NonNullable<BotRequest['pendingRemoteStop']>
  /** A dispatch may have timed out before returning a session id. */
  ignoredRemoteSessionIds?: string[]
  /** Do not resolve by request id until we know which session the next dispatch created. */
  awaitingReplacement?: true
}

export const STOP_LIFETIME = 30 * 86_400_000

interface StopFile {
  version: number
  stops: BotStop[]
}

function validStop(value: unknown): value is BotStop {
  if (!value || typeof value !== 'object') return false
  const stop = value as Partial<BotStop>
  const id = (v: unknown) => typeof v === 'string' && v.trim().length > 0
  const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  return (
    id(stop.id) &&
    id(stop.botId) &&
    id(stop.targetHostId) &&
    (stop.sessionId === null || id(stop.sessionId)) &&
    time(stop.since) &&
    (stop.awaitingReplacement === undefined || stop.awaitingReplacement === true) &&
    time(stop.guard?.resumedAt) &&
    (stop.guard?.turnEndedAt === null || time(stop.guard?.turnEndedAt)) &&
    (stop.ignoredRemoteSessionIds === undefined ||
      (Array.isArray(stop.ignoredRemoteSessionIds) && stop.ignoredRemoteSessionIds.every(id)))
  )
}

export function botStopsFile(userDataPath: string, log: LogFn): JsonFile<StopFile> {
  return new JsonFile<StopFile>({
    file: path.join(userDataPath, 'state', 'bot-remote-stops.json'),
    version: 1,
    migrations: {},
    empty: () => ({ version: 1, stops: [] }),
    log,
    parse(raw, damaged) {
      if (!Array.isArray(raw.stops)) return 'Missing remote stops'
      const stops: BotStop[] = []
      for (const row of raw.stops) {
        if (validStop(row)) stops.push(row)
        else damaged(row)
      }
      return { version: 1, stops }
    },
  })
}

export function stopOf(request: BotRequest, since: number): BotStop | undefined {
  if (!request.targetHostId || !request.pendingRemoteStop) return
  return {
    id: request.id,
    botId: request.botId,
    targetHostId: request.targetHostId,
    sessionId: request.sessionId,
    guard: request.pendingRemoteStop,
    since,
    ...(!request.sessionId
      ? {
          ignoredRemoteSessionIds: normalizeIgnoredRemoteSessionIds(
            request.ignoredRemoteSessionIds,
          ),
        }
      : {}),
  }
}
