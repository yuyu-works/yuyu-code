import type { TeamActionResult, TeamErrorCode, TeamRestoreReport } from '@shared/teams'
import type { TeamHttpError } from './http'

/** The server wants this computer enrolled or its user signed in again, whatever was asked for. */
const REFUSED_COMPUTER = ['device_not_allowed', 'reauth_required'] as const

export function computerRefusal(err: TeamHttpError): (typeof REFUSED_COMPUTER)[number] | null {
  return (err.fromServer && REFUSED_COMPUTER.find((code) => code === err.errorCode)) || null
}

/** Whether the server says that what was asked for is not there, or not for this account. */
export function isServerRefusal(err: TeamHttpError): boolean {
  return err.fromServer && (err.status === 403 || err.status === 404) && !computerRefusal(err)
}

/** Why the server does not take a record. Null when that is not about the record at all. */
export function whyLeft(err: TeamHttpError): TeamRestoreReport['left'][number]['reason'] | null {
  if (!err.fromServer || computerRefusal(err)) return null
  if (err.errorCode === 'chain_conflict') return 'conflict'
  if (err.status === 404 || err.errorCode === 'not_initialized') return 'absent'
  return err.status === 400 || err.status === 403 ? 'refused' : null
}

export const isShutOut = (err: TeamHttpError) => computerRefusal(err) === 'device_not_allowed'
export const isSignInOver = (err: TeamHttpError) =>
  err.fromServer && (err.status === 401 || err.errorCode === 'reauth_required')

export type TeamFailure = Extract<TeamActionResult, { ok: false }>

export function mapHttpError(err: TeamHttpError): TeamFailure {
  if (!err.fromServer) return { ok: false, code: 'network', message: err.message }
  if (err.status === 409 && err.errorCode === 'version_conflict')
    return { ok: false, code: 'service', message: 'version_conflict' }
  if (err.status === 429 && err.errorCode === 'rate_limited' && err.retryAfterMs) {
    return { ok: false, code: 'rate_limited', retryAfterMs: err.retryAfterMs }
  }
  if (err.errorCode === 'rekey_pending')
    return { ok: false, code: 'rekey_pending', message: err.message }
  if (err.errorCode === 'restore_replay_mode') {
    return { ok: false, code: 'restore_replay_mode', message: err.message }
  }
  if (err.errorCode === 'chain_conflict')
    return { ok: false, code: 'chain_conflict', message: err.message }
  if (err.errorCode === 'not_in_restore_mode') return { ok: false, code: 'restore_over' }
  if (err.errorCode === 'team_owner' || err.errorCode === 'last_member') {
    return { ok: false, code: err.errorCode }
  }
  if (err.errorCode === 'last_lead') {
    return { ok: false, code: 'last_lead', projectIds: err.projectIds, message: err.message }
  }
  const refusal = computerRefusal(err)
  if (refusal) return { ok: false, code: refusal, message: err.message }
  if (err.status === 401 || err.status === 403 || err.errorCode === 'commit_forbidden') {
    return { ok: false, code: 'unauthorized', message: err.message }
  }
  if (err.status === 404) return { ok: false, code: 'not_found', message: err.message }
  if (err.errorCode === 'quota_exceeded') return { ok: false, code: 'storage_full' }
  return { ok: false, code: 'service', message: err.message ?? err.errorCode }
}

/** For asking and approving, where the server counts devices and open requests. */
export function mapDeviceError(err: TeamHttpError): TeamFailure {
  if (err.errorCode === 'quota_exceeded') return { ok: false, code: 'device_limit' }
  // The enrollment queue being full carries no retry time.
  if (err.errorCode === 'rate_limited' && !err.retryAfterMs)
    return { ok: false, code: 'too_many_requests' }
  return mapHttpError(err)
}

/** The server says only that something is full. What was asked for tells what that is. */
export function mapQuotaError(err: TeamHttpError, full: TeamErrorCode): TeamFailure {
  if (err.errorCode !== 'quota_exceeded') return mapHttpError(err)
  const limit = err.body?.limit
  if (
    full === 'team_limit' &&
    typeof limit === 'number' &&
    Number.isSafeInteger(limit) &&
    limit > 0
  ) {
    return { ok: false, code: full, limit }
  }
  return { ok: false, code: full }
}

/** The enrollment limit has its own device-specific message. */
export function keyFailure(err: TeamHttpError): TeamFailure {
  if (isSignInOver(err)) return { ok: false, code: 'reauth_required' }
  return err.status === 429 && err.errorCode === 'rate_limited' && !err.retryAfterMs
    ? { ok: false, code: 'rate_limited', message: err.message }
    : mapHttpError(err)
}
