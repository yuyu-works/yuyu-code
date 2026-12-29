// Cross-version compatibility helpers for remote session Auto-continue, Goal, and Steer RPCs
// when a newer desktop client talks to an older remote host.

import { formatPortErrorMessage, portErrorCode } from './port-rpc'
import type { SessionGoalAction } from './session-goal'
import { SINCE_KETTU_0_1_112 } from './yuyu/kettu-version'

export type RemoteAutoContinueMethod =
  | 'sessions.planContinue'
  | 'sessions.cancelContinue'
  | 'sessions.goalAction'
  | 'sessions.interruptSteer'
  | 'sessions.resumeInterrupted'

// Both cancellation and resuming interrupted sessions shipped in the first Yuyu Code release.
const FIRST_YUYU_VERSION = '0.1.0'

/** Yuyu Code releases for upgrade messages only. Determine support from the RPC response. */
export const REMOTE_AUTO_CONTINUE_MIN_VERSION: Readonly<Record<RemoteAutoContinueMethod, string>> =
  {
    'sessions.planContinue': SINCE_KETTU_0_1_112,
    'sessions.cancelContinue': FIRST_YUYU_VERSION,
    'sessions.goalAction': SINCE_KETTU_0_1_112,
    'sessions.interruptSteer': SINCE_KETTU_0_1_112,
    'sessions.resumeInterrupted': FIRST_YUYU_VERSION,
  }

const RAW_UNKNOWN_METHOD_RE = /^unknown method\b/i

/** Whether a wire error message is the raw unlocalized "Unknown method ..." string from a host. */
export function isRawUnknownMethodMessage(message: string): boolean {
  const trimmed = message.trim()
  return trimmed === '' || trimmed === 'unknown_method' || RAW_UNKNOWN_METHOD_RE.test(trimmed)
}

/** Whether an RPC failure indicates the remote host version does not implement the requested method. */
export function isUnsupportedRemoteMethodError(error: unknown): boolean {
  const code = portErrorCode(error)
  if (code === 'unknown_method' || code === 'unsupported') return true
  return RAW_UNKNOWN_METHOD_RE.test(formatPortErrorMessage(error).trim())
}

// A host can reject a particular action without lacking the RPC. Cancelling the turn in
// that case would interrupt work the user only meant to pause.
function isMissingGoalAction(error: unknown): boolean {
  const code = portErrorCode(error)
  if (code !== null && code !== 'unknown_method' && code !== 'unsupported') return false
  const message = formatPortErrorMessage(error).trim()
  if (!RAW_UNKNOWN_METHOD_RE.test(message)) return code === 'unknown_method'
  return /^unknown method(?:[: ]+(['"`]?)sessions\.goalAction\1)?\.?$/i.test(message)
}

export interface CompatGoalActionInput {
  action: SessionGoalAction
  callGoalAction(): Promise<unknown>
  callCancelFallback(): Promise<unknown>
}

/**
 * Runs a Goal control action with backwards-compatible fallback for remote hosts that lack
 * `sessions.goalAction`: `pause` and `cancel` degrade cleanly to
 * `sessions.cancel`, while `resume` rethrows so the caller can show a clear upgrade prompt.
 */
export async function runCompatGoalAction(
  input: CompatGoalActionInput,
): Promise<{ fallback: 'cancel' | null }> {
  try {
    await input.callGoalAction()
    return { fallback: null }
  } catch (error) {
    if (isMissingGoalAction(error) && (input.action === 'pause' || input.action === 'cancel')) {
      await input.callCancelFallback()
      return { fallback: 'cancel' }
    }
    throw error
  }
}

export interface RemoteHostCompatInfo {
  hostName?: string | null
  hostVersion?: string | null
}

export type RemoteCompatLocaleKey =
  | 'session:remoteCompat.hostTooOld'
  | 'session:remoteCompat.hostTooOldNamed'
  | 'session:remoteCompat.hostTooOldNamedVersion'

/** Formats a localized upgrade prompt for an unsupported remote session continuation RPC. */
export function formatRemoteHostTooOld(
  method: RemoteAutoContinueMethod,
  info: RemoteHostCompatInfo,
  translate: (key: RemoteCompatLocaleKey, values?: Record<string, string>) => string,
): string {
  const requiredVersion = REMOTE_AUTO_CONTINUE_MIN_VERSION[method]
  const hostName = info.hostName?.trim() || null
  const currentVersion = info.hostVersion?.trim().replace(/^v/i, '') || null
  if (hostName && currentVersion) {
    return translate('session:remoteCompat.hostTooOldNamedVersion', {
      host: hostName,
      currentVersion,
      version: requiredVersion,
    })
  }
  if (hostName) {
    return translate('session:remoteCompat.hostTooOldNamed', {
      host: hostName,
      version: requiredVersion,
    })
  }
  return translate('session:remoteCompat.hostTooOld', {
    version: requiredVersion,
  })
}
