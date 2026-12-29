import { setImmediate as nextTurn } from 'node:timers/promises'

export function hostPaused(due: number): boolean {
  return performance.now() - due >= 1_000
}

/** Poll for pipe input first. After a host pause, allow a full extra turn to drain it. */
export async function readPendingInput(due: number): Promise<void> {
  await nextTurn()
  if (hostPaused(due)) await nextTurn()
}

/** Keep listening to the same request after a host pause. Bound startup to three windows. */
export function responseTimeout(
  ms: number,
  expire: () => void,
  { deadline = performance.now() + 3 * ms, unref = false, firstDue = performance.now() + ms } = {},
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelled = false
  const check = async (due: number) => {
    await readPendingInput(due)
    if (cancelled) return
    if (hostPaused(due) && performance.now() < deadline) arm(performance.now() + ms)
    else expire()
  }
  function arm(target: number) {
    const due = Math.min(target, deadline)
    const remaining = due - performance.now()
    // The UI's own timeout may already have fired.
    if (remaining <= 0) return void check(due)
    timer = setTimeout(() => void check(due), Math.ceil(remaining))
    if (unref) timer.unref?.()
  }
  arm(firstDue)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}

/** A probe has its own grace period. Without one, silence must last a full host window. */
export function waitForAccountReply(
  reading: Promise<unknown>,
  lost: Promise<never>,
  ms: number,
  canProbe: boolean,
): Promise<boolean> {
  const timeout = Promise.withResolvers<false>()
  const expired = () => timeout.resolve(false)
  let cancelTimeout: () => void
  if (canProbe) {
    const timer = setTimeout(expired, ms)
    cancelTimeout = () => clearTimeout(timer)
  } else cancelTimeout = responseTimeout(ms, expired, { deadline: Infinity })
  return Promise.race([lost, reading.then(() => true), timeout.promise]).finally(cancelTimeout)
}
