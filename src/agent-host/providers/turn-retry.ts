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
const NO_ROUTE = /ROUTE_UNAVAILABLE|no available (?:channel|route)|无可用(?:渠道|线路)/i
/** The client errors that pass: a timeout, a conflict, a request too early, a rate limit. */
const PASSING: ReadonlySet<number> = new Set([408, 409, 425, 429])

/** Whether the provider will refuse the same request again, so that trying again only costs time. */
export function isFinalRefusal({ message, status }: RetriedError): boolean {
  if (status !== undefined && status >= 400 && status < 500 && !PASSING.has(status)) return true
  const kind = providerFailureOf(message)
  return (kind !== null && FINAL.has(kind)) || NO_ROUTE.test(message)
}

/** How long to wait before try `attempt`, when the provider does not say: twice as long each time. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  return Math.min(2_000 * 2 ** (attempt - 1), 30_000) * (0.8 + 0.4 * random())
}

/** Why a request goes out again, in the few words the turn's status has room for. */
export function retryReason({ message, status }: RetriedError): string {
  const named = status === undefined ? message : `HTTP ${status} · ${message}`
  const kind = /error sending request/i.test(message)
    ? 'offline'
    : /stream (?:disconnected|closed|ended)|decoding response body|terminated|premature/i.test(
          message,
        )
      ? 'cut'
      : providerFailureOf(named)
  const words =
    kind === 'offline' || kind === 'cut' || kind === 'rateLimited' || kind === 'server'
      ? tYuyu(`turnRetry.${kind}`)
      : message
  return status === undefined || words.includes(String(status))
    ? words
    : `${words} · HTTP ${status}`
}

/** The error of a turn that gives up since its provider asks for a longer wait than one is given. */
export function waitTooLong(error: RetriedError, waitMs: number): string {
  return `${retryReason(error)} · ${tYuyu('turnRetry.wait', { minutes: Math.ceil(waitMs / 60_000) })}`
}
