const SILENT_RETRY_MS = 2000
const SILENT_RETRY_MAX_MS = 60_000
const FALLBACK_COMMIT_MS = 450

const silentPages = new Map<string, { gen: number; epoch: number }>()
const silentRetries = new Map<string, { count: number; retryAt: number }>()
const readyCommits = new Map<
  string,
  { flush: () => void; postPaint: (before?: () => void) => void; cancel: () => void }
>()

export const nextRetryAt = (count: number, now: number): number =>
  now + Math.min(SILENT_RETRY_MS * 2 ** (count - 1), SILENT_RETRY_MAX_MS)

const isSilent = (id: string, gen: number, epoch: number): boolean => {
  const t = silentPages.get(id)
  return t !== undefined && t.gen === gen && t.epoch === epoch
}

export function promoteSilentPage(id: string): boolean {
  const wasSilent = silentPages.delete(id)
  const ready = readyCommits.get(id)
  if (ready) {
    ready.flush()
    return false
  }
  return wasSilent
}

/** Schedules a ready silent page merge at the start of the next frame before any scroll transition. */
export function flushReadyOlderPage(id: string, beforeCommit?: () => void): boolean {
  const pending = readyCommits.get(id)
  if (!pending) return false
  pending.postPaint(beforeCommit)
  return true
}

export const isLoadOlderBlocked = (id: string, silent: boolean, now: boolean, retryAt?: number) => {
  const until = silent ? silentRetries.get(id)?.retryAt : now ? undefined : retryAt
  return until !== undefined && performance.now() < until
}

export function clearOlderPrefetch(id: string): void {
  silentPages.delete(id)
  silentRetries.delete(id)
  readyCommits.get(id)?.cancel()
}

export function runOlderPage<T>(
  id: string,
  gen: number,
  epoch: number,
  silent: boolean,
  alive: () => boolean,
  fetch: () => Promise<T>,
  onReceive: (page: T) => void,
  onError: (err: unknown, silent: boolean, now: number) => void,
): Promise<boolean> {
  if (silent) silentPages.set(id, { gen, epoch })
  return fetch()
    .then(async (page) => {
      if (!alive()) return false
      silentRetries.delete(id)
      if (!isSilent(id, gen, epoch)) {
        onReceive(page)
        return true
      }
      readyCommits.get(id)?.cancel()
      await new Promise<void>((resolve) => {
        let done = false
        let raf = 0
        let timer = setTimeout(() => finish(true), FALLBACK_COMMIT_MS)
        const finish = (run: boolean, before?: () => void): void => {
          if (done) return
          done = true
          if (raf !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
          clearTimeout(timer)
          if (readyCommits.get(id) === handle) readyCommits.delete(id)
          if (isSilent(id, gen, epoch)) silentPages.delete(id)
          if (run && alive()) {
            before?.()
            onReceive(page)
          }
          resolve()
        }
        const postPaint = (before?: () => void): void => {
          if (done || raf !== 0) return
          if (typeof requestAnimationFrame === 'function') {
            raf = requestAnimationFrame(() => finish(true, before))
          } else {
            clearTimeout(timer)
            timer = setTimeout(() => finish(true, before), 0)
          }
        }
        const handle = { flush: () => finish(true), postPaint, cancel: () => finish(false) }
        readyCommits.set(id, handle)
      })
      return alive()
    })
    .catch((error: unknown) => {
      if (!alive()) return false
      const now = performance.now()
      const wasSilent = isSilent(id, gen, epoch)
      if (wasSilent) {
        const count = (silentRetries.get(id)?.count ?? 0) + 1
        silentRetries.set(id, { count, retryAt: nextRetryAt(count, now) })
      }
      onError(error, wasSilent, now)
      return false
    })
    .finally(() => {
      if (isSilent(id, gen, epoch)) silentPages.delete(id)
    })
}
