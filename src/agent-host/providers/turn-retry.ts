// When a turn over a model provider tries a request again. Every agent retries by itself, each by
// its own rules; these hold them to one count, and stop one that tries what cannot succeed.

import { tYuyu } from '../i18n'
import { providerFailureOf, type ProviderFailure } from './turn-failure'

/** How often a request goes out again after its first try. */
export const MAX_TURN_RETRIES = 5
/** The longest wait between two tries that a turn sits through. */
export const MAX_RETRY_WAIT_MS = 60_000

/** An error an agent is about to try again after. */
export interface RetriedError {
  message: string
  status?: number
}

const FINAL: ReadonlySet<ProviderFailure> = new Set([
  'balance',
  'quota',
  'key',
  'denied',
  'missing',
])
/** A relay without any route for the model. One whose accounts are busy has another in a moment. */
const NO_ROUTE =
  /ROUTE_UNAVAILABLE|no available (?:channel|route)|(?:无|没有)可用.{0,24}(?:渠道|线路)/i
/** The client errors that pass: a timeout, a conflict, a request too early, a rate limit. */
const PASSING: ReadonlySet<number> = new Set([408, 409, 425, 429])

/** The error's status and words: dsh puts the status first, and Claude Code names only a kind. */
function told({ message, status }: RetriedError): { status?: number; words: string } {
  const first = /^([45]\d\d): /.exec(message)?.[1]
  return { status: status ?? (first ? Number(first) : undefined), words: message }
}

/** The error in one line that names its status, from which a notice tells what is wrong. */
export function retriedErrorLine(error: RetriedError): string {
  const { status, words } = told(error)
  return status === undefined || words.includes(String(status))
    ? words
    : `HTTP ${status} · ${words}`
}

/** Whether the provider will refuse the same request again, so that trying again only costs time. */
export function isFinalRefusal(error: RetriedError): boolean {
  const { status, words } = told(error)
  if (status !== undefined && status >= 400 && status < 500 && !PASSING.has(status)) return true
  const kind = providerFailureOf(words)
  return (kind !== null && FINAL.has(kind)) || NO_ROUTE.test(words)
}

/** How long to wait before try `attempt`, when the provider does not say: twice as long each time. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  return Math.min(2_000 * 2 ** (attempt - 1), 30_000) * (0.8 + 0.4 * random())
}

/** Why a request goes out again, in the few words the turn's status has room for. */
export function retryMessage(error: RetriedError) {
  const { status, words } = told(error)
  const kind =
    /error sending request/i.test(words) || (status === undefined && words === 'unknown')
      ? 'offline'
      : /stream (?:disconnected|closed|ended)|decoding response body|terminated|premature/i.test(
            words,
          )
        ? 'cut'
        : providerFailureOf(retriedErrorLine(error))
  const key =
    kind === 'offline' || kind === 'cut' || kind === 'rateLimited' || kind === 'server'
      ? (`turnRetry.${kind}` as const)
      : undefined
  const reason = key ? tYuyu(key) : words
  return {
    text:
      status === undefined || reason.includes(String(status))
        ? reason
        : `${reason} · HTTP ${status}`,
    ...(key ? { errorTemplate: { key }, httpStatus: status } : {}),
  }
}

export function retryReason(error: RetriedError): string {
  return retryMessage(error).text
}

/** The error of a turn that gives up since its provider asks for a longer wait than one is given. */
export function waitTooLong(error: RetriedError, waitMs: number): string {
  return `${retryReason(error)} · ${tYuyu('turnRetry.wait', { minutes: Math.ceil(waitMs / 60_000) })}`
}
