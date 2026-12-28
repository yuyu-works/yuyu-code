// Kettu's prompt that has work on another computer go on. One whose answer is lost may have arrived,
// so the work keeps its session, and the prompt goes again with the same id, which runs once there.

import { randomUUID } from 'node:crypto'
import { isRecordDamaged } from '@shared/agent-host'
import { isAgentId } from '@shared/agents'
import type { BotRemoteAnswer, BotRemoteCall, BotRequest, BotWorkSessionState } from '@shared/bots'
import type { FromSession } from '@shared/thread'
import { HostError } from '../errors'
import { remoteError } from './outside-reasons'
import { noteTurnEnd, requestTimes, runnerWasCut } from './request-times'

/** How long after a lost answer the session is looked at again, when its computer stays online. */
export const RESUME_AGAIN_MS = 30_000
/** The same once that computer said that the prompt had arrived. */
export const RESUME_ARRIVED_MS = 1_000

export interface RemoteResumeHost {
  callRemote(call: BotRemoteCall): Promise<BotRemoteAnswer>
  /** The session's state, or null when it could not be read. */
  readState(request: BotRequest): Promise<BotWorkSessionState | null>
  persist(): Promise<void>
}

export type WorkStateProbe =
  | { kind: 'found'; state: BotWorkSessionState & { missingResume?: string } }
  | { kind: 'damaged' }
  | { kind: 'missing' }
  | { kind: 'offline'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'unavailable' }

/** Query the runner without sending a second prompt to find out whether the first arrived. */
export async function probeRemoteWork(
  request: BotRequest,
  callRemote: RemoteResumeHost['callRemote'],
): Promise<WorkStateProbe | ResumeUnsure> {
  const { targetHostId: hostId, sessionId } = request
  if (!hostId || !sessionId) return { kind: 'missing' }
  const res = await callRemote({
    kind: 'session_state',
    hostId,
    sessionId,
  })
  if (res.ok) {
    if (res.data && typeof res.data === 'object') {
      const state = res.data as BotWorkSessionState
      if (state.resumedAt !== undefined && state.resumedAt < (request.remoteResumedAt ?? 0)) {
        return { kind: 'unavailable' }
      }
      const resume = request.resume
      if (resume && !resume.arrived) {
        const check = await callRemote({
          kind: 'check_send',
          hostId,
          sessionId,
          requestId: resume.requestId,
        })
        if (request.resume !== resume) return { kind: 'unavailable' }
        if (!check.ok) {
          if (check.code === 'offline' || check.code === 'timeout') return { kind: 'unavailable' }
          return new ResumeUnsure(check.message)
        }
        const arrived = (check.data as { arrived?: unknown } | null)?.arrived
        if (arrived === false) {
          // The previous turn can be complete even though this prompt never arrived.
          return { kind: 'found', state: { ...state, missingResume: resume.requestId } }
        }
        if (arrived !== true) return { kind: 'unavailable' }
        resume.arrived = true
      }
      return { kind: 'found', state }
    }
    return {
      kind: 'failed',
      message: `Invalid session state response from ${request.targetHostName}.`,
    }
  }
  if (res.code === 'not_found' && isRecordDamaged(res.data)) return { kind: 'damaged' }
  if (res.code === 'not_found' || /session not found/i.test(res.message)) {
    return { kind: 'missing' }
  }
  if (res.code === 'offline' || res.code === 'timeout') {
    return { kind: 'offline', message: res.message }
  }
  return { kind: 'failed', message: res.message }
}

/** The computer cannot tell whether the prompt arrived, so the user decides how to go on. */
export class ResumeUnsure extends Error {}

/** The computer answered that it does not take the prompt. */
export class ResumeRefused extends HostError {}

/**
 * Sends the prompt, or sends again the one that waits for its answer. False when the answer was
 * lost, or when the prompt turns out to have arrived before: its session's state says the rest.
 */
export async function sendRemoteResume(
  host: RemoteResumeHost,
  request: BotRequest,
  text: string,
  from: FromSession,
  automatic = false,
): Promise<boolean> {
  const again = request.resume !== undefined && request.resume.arrived !== true
  const state = !again || automatic ? await host.readState(request) : null
  if (automatic && (!state || !runnerWasCut(request, state))) return false
  if (!again) {
    if (state?.lastTurnEndedAt != null) {
      noteTurnEnd(request, state.lastTurnEndedAt, state.lastTurnId)
    }
    request.resume = {
      requestId: randomUUID(),
      ...(state ? { baseLastTurnAt: state.lastTurnEndedAt ?? null } : {}),
    }
  }
  const resume = request.resume!
  // Kept before it goes, so that it is known as sent when this computer restarts meanwhile.
  await host.persist()
  const answer = await host.callRemote({
    kind: 'send_session',
    hostId: request.targetHostId!,
    sessionId: request.sessionId!,
    text,
    from,
    requestId: resume.requestId,
    ...(again ? { again: true as const } : {}),
  })
  // Its session was seen to go on while the answer was awaited.
  if (request.resume !== resume) return true
  if (answer.ok) {
    if (again && (answer.data as { arrived?: unknown } | null)?.arrived === true) {
      resume.arrived = true
      return false
    }
    delete request.resume
    return true
  }
  if (answer.code === 'offline' || answer.code === 'timeout') {
    if (!again && answer.unsent) delete request.resume
    return false
  }
  delete request.resume
  if (answer.code === 'unsure') throw new ResumeUnsure(answer.message)
  const { code, message, data } = remoteError(answer)
  throw new ResumeRefused(code, message, data)
}

/**
 * Whether the session's state shows that the prompt waiting for its answer arrived, which it then
 * no longer does. A turn that ended since is not one that was cut off.
 */
export function resumeArrived(
  request: BotRequest,
  state: {
    status: string
    lastTurnEndedAt?: number | null
    lastTurnId?: string
    missingResume?: string
  },
): boolean {
  const { resume } = request
  if (!resume || state.missingResume === resume.requestId) return false
  const ended = state.lastTurnEndedAt
  const priorId = requestTimes(request)?.lastTurnId
  const endedSince =
    typeof ended === 'number' &&
    (priorId && state.lastTurnId
      ? priorId !== state.lastTurnId
      : resume.baseLastTurnAt !== undefined && ended !== resume.baseLastTurnAt)
  const works =
    state.status === 'running' ||
    state.status === 'starting' ||
    state.status === 'awaiting_permission'
  if (!works && !endedSince) return false
  delete request.resume
  return true
}

/** A stored prompt read from untrusted input. */
export function parseResume(raw: unknown): Pick<BotRequest, 'resume'> {
  if (typeof raw !== 'object' || raw === null) return {}
  const { requestId, baseLastTurnAt, arrived } = raw as Record<string, unknown>
  if (typeof requestId !== 'string' || requestId.trim() === '') return {}
  return {
    resume: {
      requestId,
      ...(baseLastTurnAt === null ||
      (typeof baseLastTurnAt === 'number' && Number.isFinite(baseLastTurnAt))
        ? { baseLastTurnAt }
        : {}),
      ...(arrived === true ? { arrived: true as const } : {}),
    },
  }
}

/** Only a turn observed on this session survives restart. Never restore permission to start. */
export function parseRemoteRetry(row: Record<string, unknown>): Pick<BotRequest, 'remoteRetry'> {
  if (typeof row.targetHostId !== 'string' || typeof row.sessionId !== 'string') return {}
  if (!row.remoteRetry || typeof row.remoteRetry !== 'object') return {}
  const { sessionId, from, priorEnd, completedAt } = row.remoteRetry as Record<string, unknown>
  const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (sessionId !== row.sessionId || !isAgentId(from) || !(priorEnd === null || time(priorEnd)))
    return {}
  return {
    remoteRetry: { sessionId, from, priorEnd, ...(time(completedAt) ? { completedAt } : {}) },
  }
}
