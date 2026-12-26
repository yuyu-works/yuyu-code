// Waits out the service's limit on requests and asks again, for reads that are safe to repeat.

import { setTimeout as delay } from 'node:timers/promises'
import { MarketCallError } from './market-call-error'

export const LIMITED_RETRIES = 2
/** The wait when the service names none. */
export const UNNAMED_WAIT_MS = 1_000
/** A longer wait is not sat out: the call fails and the user may try again. */
export const LONGEST_WAIT_MS = 30_000

export type Wait = (ms: number) => Promise<unknown>

export async function askAgainWhenLimited<T>(
  call: () => Promise<T>,
  wait: Wait = delay,
): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await call()
    } catch (error) {
      if (!(error instanceof MarketCallError) || error.failure.status !== 429) throw error
      const ms = error.failure.retryAfterMs ?? UNNAMED_WAIT_MS
      if (retries >= LIMITED_RETRIES || ms > LONGEST_WAIT_MS) throw error
      await wait(ms)
    }
  }
}
