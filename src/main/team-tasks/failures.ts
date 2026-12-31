// How a request can fail, in the contract's words.

import {
  TEAM_TASK_QUOTAS,
  TEAM_TASK_STATUSES,
  type TeamTaskAccess,
  type TeamTaskErrorCode,
  type TeamTaskFailure,
  type TeamTaskStatus,
} from '@shared/teams'
import type { PortError } from '@shared/port-rpc'
import { describeError, type Logger } from '../log'
import { needsUpdate, updateFailure } from '../teams/update-required'
import type { TeamHttpError } from '../teams/http'

/** Where failures go that no window is told of. */
export type TeamTaskLog = Record<'warn' | 'error', (message: string, error?: unknown) => void>

/** The app's own log. What the agent host refuses is no `Error`, so it is put in words here. */
export function taskLog(log: Pick<Logger, 'warn' | 'error'>): TeamTaskLog {
  const words = (message: string, error?: unknown) => {
    if (error === undefined) return message
    const { code, message: text, log } = (error ?? {}) as Partial<PortError>
    const isPort = !(error instanceof Error) && code
    return `${message}: ${isPort ? `${code}: ${log ?? text}` : describeError(error)}`
  }
  return {
    warn: (message, error) => log.warn(words(message, error)),
    error: (message, error) => log.error(words(message, error)),
  }
}

export const fail = (code: TeamTaskErrorCode, message?: string): TeamTaskFailure => ({
  ok: false,
  code,
  ...(message ? { message } : {}),
})

/** Whether the server took a write is unknown: nothing answered, or not the server itself. */
export function isUnanswered(error: TeamHttpError): boolean {
  return !error.fromServer || error.status >= 500
}

/** What keeps a project from being changed here. */
export const accessFailures: Record<Exclude<TeamTaskAccess, 'ready'>, TeamTaskErrorCode> = {
  unsupported: 'unsupported',
  waiting_key: 'waiting_key',
  no_access: 'no_access',
  rekey_pending: 'rekey_pending',
  writes_paused: 'writes_paused',
  locked: 'scope_locked',
}

const codes: Record<string, TeamTaskErrorCode> = {
  invalid_token: 'signed_out',
  reauth_required: 'reauth_required',
  forbidden: 'not_allowed',
  readonly_member: 'not_allowed',
  // The task's status, which the server checks last.
  team_conflict: 'not_allowed',
  device_not_allowed: 'device_not_allowed',
  not_found: 'not_found',
  revision_conflict: 'task_changed',
  version_conflict: 'task_changed',
  already_claimed: 'already_claimed',
  device_busy: 'computer_busy',
  attempt_revoked: 'attempt_ended',
  attempt_ended: 'attempt_ended',
  lease_expired: 'attempt_ended',
  confirm_duplicate_risk_required: 'duplicate_risk',
  rekey_pending: 'rekey_pending',
  restore_replay_mode: 'writes_paused',
  idempotency_conflict: 'invalid_input',
  rate_limited: 'too_many_requests',
  quota_exceeded: 'quota_exceeded',
}

export function failureOf(error: TeamHttpError): TeamTaskFailure {
  if (needsUpdate(error)) return updateFailure
  const { errorCode, fromServer, status, body } = error
  const message = `${status} ${errorCode}${error.message ? ` ${error.message}` : ''}`
  if (!fromServer) {
    // The route itself is missing, which this server would say in its own words of a task.
    if (status === 404) return fail('unsupported', message)
    return fail(errorCode === 'bad_answer' ? 'service' : 'offline', message)
  }
  const failure = fail(codes[errorCode] ?? 'service', message)
  const now = TEAM_TASK_STATUSES.find((s) => s === body?.status) as TeamTaskStatus | undefined
  if (now && Number.isSafeInteger(body?.revision)) {
    failure.current = { status: now, revision: body!.revision as number }
  }
  const { quota, limit, retryAfter } = body ?? {}
  const name = TEAM_TASK_QUOTAS.find((known) => known === quota)
  if (failure.code === 'quota_exceeded' && name && Number.isSafeInteger(limit)) {
    failure.quota = { name, limit: limit as number }
  }
  if (failure.code === 'too_many_requests' && typeof retryAfter === 'number' && retryAfter > 0) {
    failure.retryAfterMs = Math.ceil(retryAfter * 1000)
  }
  return failure
}
