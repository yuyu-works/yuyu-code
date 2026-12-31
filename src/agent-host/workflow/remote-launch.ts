// The start of a step on a paired computer whose answer has not come. It may have arrived there,
// so the coordinator queries the saved request id before deciding whether to send any input.

import { randomUUID } from 'node:crypto'
import {
  ACTIVE_DISPATCH_STATUSES,
  type HostBridgeAnswer,
  type RemoteSessionSummary,
} from '@shared/host-dispatch'
import type { RoundRecord } from './model'

export interface RemoteLaunch {
  requestId: string
  /** Resolve and retire the original work before starting the requested rerun. */
  retrigger?: true
  /** The last attempt was definitely not delivered. */
  unsent?: 'retry' | 'replace'
  hostId: string
  /** The session the step goes on in, or null for one made for it. */
  sessionId: string | null
  /** When that session's last turn before the step ended. */
  baseLastTurnAt: number | null
  /** The person's note the prompt carries. */
  note: string | null
  /** Notes written after this prompt was built, until its receipt is known. */
  pendingNotes?: string[]
}

export function beginLaunch(
  round: RoundRecord,
  sessionId: string | null,
  baseLastTurnAt: number | null,
): RemoteLaunch {
  const launch = {
    requestId: randomUUID(),
    hostId: round.hostId!,
    sessionId,
    baseLastTurnAt,
    note: round.retryNote,
  }
  round.launch = launch
  return launch
}

/** A fresh prompt includes task.notes. Only an accepted launch needs the later notes separately. */
export function noteDuringLaunch(launch: RemoteLaunch | undefined, text: string): void {
  if (!launch || launch.unsent) return
  const notes = (launch.pendingNotes ??= [])
  notes.push(text)
}

export function isRemoteLaunch(value: unknown): value is RemoteLaunch {
  if (typeof value !== 'object' || value === null) return false
  const { requestId, hostId, sessionId, baseLastTurnAt, note, unsent, pendingNotes, retrigger } =
    value as Record<string, unknown>
  return (
    (pendingNotes === undefined ||
      (Array.isArray(pendingNotes) && pendingNotes.every((text) => typeof text === 'string'))) &&
    (retrigger === undefined || retrigger === true) &&
    (unsent === undefined || unsent === 'retry' || unsent === 'replace') &&
    typeof requestId === 'string' &&
    requestId.trim() !== '' &&
    typeof hostId === 'string' &&
    (sessionId === null || typeof sessionId === 'string') &&
    (baseLastTurnAt === null || Number.isFinite(baseLastTurnAt)) &&
    (note === null || typeof note === 'string')
  )
}

// A closed connection or a timeout can follow a successful send. Only the local
// preflight knows for sure that a call did not leave this host.
export function launchUnanswered(answer: Extract<HostBridgeAnswer, { ok: false }>): boolean {
  return (
    answer.remoteCode === 'timeout' ||
    answer.remoteCode === 'host_restarted' ||
    answer.remoteCode === 'unavailable' ||
    (answer.code === 'offline' && answer.remoteCode !== 'host_offline')
  )
}

/** Whether a repeated start already runs or is over, which no event tells any more. */
export function startMissed(
  summary: RemoteSessionSummary | null,
  created: boolean,
  baseLastTurnAt: number | null,
): boolean {
  if (!summary) return false
  return (
    created ||
    ACTIVE_DISPATCH_STATUSES.has(summary.status) ||
    (summary.lastTurn?.endedAt ?? null) !== baseLastTurnAt
  )
}
