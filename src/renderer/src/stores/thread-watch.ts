import { createConcurrencyQueue, type ConcurrencyQueue } from '@renderer/lib/async-queue'

// Secondary observer watch-pool policy kept apart from the user's `watched` LRU list so visible
// subagent cards never evict user conversations or consume their hot-switch slots.

export const KEEP_WATCHED_DESKTOP = 8
export const MAX_KEEP_WATCHED_DESKTOP = 12
export const KEEP_WATCHED_WEB = 1
export const KEEP_OBSERVED_DESKTOP = 16
export const MAX_KEEP_OBSERVED_DESKTOP = 24
export const KEEP_OBSERVED_WEB = 4
export const MAX_KEEP_OBSERVED_WEB = 6

const refreshQueues = new Map<string | null, { queue: ConcurrencyQueue; users: number }>()

/** Share slots across reconnects and retries on one host only, including queued attempts. */
export async function enqueueRefresh(
  hostId: string | null,
  read: () => Promise<void>,
): Promise<void> {
  let pool = refreshQueues.get(hostId)
  if (!pool) {
    pool = { queue: createConcurrencyQueue(3), users: 0 }
    refreshQueues.set(hostId, pool)
  }
  pool.users++
  try {
    await pool.queue.enqueue(read).promise
  } finally {
    pool.users--
    if (pool.users === 0) refreshQueues.delete(hostId)
  }
}

/** Picks excess observer-pool sessions to evict, preferring off-screen then idle entries first. */
export function pickObservedDrops(
  observed: readonly string[],
  limits: { soft: number; hard: number },
  checks: {
    isPinned: (sessionId: string) => boolean
    hasLiveViewer: (sessionId: string) => boolean
    isActive: (sessionId: string) => boolean
  },
): Set<string> {
  const dropped = new Set<string>()
  let excess = observed.length - limits.soft
  if (excess <= 0) return dropped

  // Prefer evicting cards no longer on screen before active on-screen observers.
  for (const id of observed) {
    if (excess <= 0) break
    if (checks.isPinned(id) || checks.hasLiveViewer(id)) continue
    dropped.add(id)
    excess--
  }
  if (excess > 0) {
    for (const id of observed) {
      if (excess <= 0) break
      if (dropped.has(id) || checks.isPinned(id) || checks.isActive(id)) continue
      dropped.add(id)
      excess--
    }
  }
  const afterSoft = observed.filter((id) => !dropped.has(id))
  let hardExcess = afterSoft.length - limits.hard
  for (const id of afterSoft) {
    if (hardExcess <= 0) break
    if (checks.isPinned(id)) continue
    dropped.add(id)
    hardExcess--
  }
  return dropped
}
