// Each device keeps this history locally, separate from short-lived path scores and reports.
const HOUR = 3_600_000
const DAY = 24 * HOUR
const OUTAGE_MS = 30_000
export const RELAY_STABLE_MS = 600_000

interface RelayRecord {
  failures: number[]
  joins: number[]
  rests: number
  until: number
  untilBeforeRetry?: number
  lastFailure: number | null
}

export type RelayHistory = Record<string, RelayRecord>
export type RelayEvent =
  | { kind: 'unreachable' | 'joined'; url: string; retry?: boolean }
  | { kind: 'dropped' | 'reachable' | 'answered' | 'closed'; url: string }
  | { kind: 'stable'; url: string; since: number }
  | { kind: 'network' }

function duration(rests: number): number {
  return rests === 1 ? HOUR : rests === 2 ? 4 * HOUR : DAY
}

export function recentRelays(history: RelayHistory, now: number): RelayHistory {
  const kept: RelayHistory = {}
  for (const [url, node] of Object.entries(history)) {
    const failures = node.failures.filter((at) => at > now - DAY)
    const joins = node.joins.filter((at) => at > now - DAY)
    const lastFailure =
      node.lastFailure !== null && node.lastFailure >= now - OUTAGE_MS ? node.lastFailure : null
    if (failures.length || joins.length || node.rests || lastFailure !== null) {
      const current = { ...node, failures, joins, lastFailure }
      if (current.untilBeforeRetry !== undefined && current.untilBeforeRetry <= now) {
        delete current.untilBeforeRetry
      }
      kept[url] = current
    }
  }
  return kept
}

/** Times are milliseconds. A join and a later unexpected drop are separate outcomes. */
export function relayEvent(
  history: RelayHistory,
  main: string,
  event: RelayEvent,
  now: number,
): RelayHistory {
  const next = recentRelays(history, now)
  if (event.kind === 'network') {
    // An outage on the new network can undo only the extension from this retry.
    for (const node of Object.values(next)) {
      node.lastFailure = null
      if (node.until > now) node.untilBeforeRetry = node.until
    }
    return next
  }
  const { url } = event
  if (event.kind === 'stable') {
    if (now - event.since >= RELAY_STABLE_MS) delete next[url]
    return next
  }
  if (event.kind === 'answered' || event.kind === 'closed') return next
  const node = (next[url] ??= { failures: [], joins: [], rests: 0, until: 0, lastFailure: null })
  if (event.kind === 'reachable') {
    node.until = 0
    delete node.untilBeforeRetry
    return next
  }
  if (event.kind === 'joined') {
    if (event.retry || node.until <= now) {
      node.until = 0
      delete node.untilBeforeRetry
    }
    node.joins.push(now)
    return next
  }

  // Keep even a discounted failure as evidence for the next node in the same outage.
  node.lastFailure = now
  if (Object.keys(next).some((other) => other !== url && next[other]!.lastFailure !== null)) {
    for (const entry of Object.values(next)) {
      entry.failures = entry.failures.filter((at) => at < now - OUTAGE_MS)
      if (entry.until === entry.untilBeforeRetry) continue
      if (entry.until > now && entry.until - duration(entry.rests) >= now - OUTAGE_MS) {
        entry.until = entry.untilBeforeRetry ?? 0
        entry.rests--
      }
    }
    return next
  }

  if (url === main) return next
  const count = node.failures.push(now)
  const frequent = count >= 3 && count * 10 >= (count + node.joins.length) * 3
  // A manual or last-resort dial during a rest cannot extend it. A failed retry can,
  // even when the failures that led to the first rest have aged out.
  const failedRetry = event.kind === 'unreachable' && event.retry
  if ((failedRetry || node.until <= now) && (node.rests > 0 || frequent)) {
    node.until = now + duration(++node.rests)
  }
  return next
}

/** Keep the original order and fall back to the full set if only the main relay would remain. */
export function availableRelays<T>(
  candidates: readonly T[],
  urlOf: (candidate: T) => string,
  history: RelayHistory,
  main: string,
  manual: string | null,
  now: number,
  pending?: { has(url: string): boolean },
): T[] {
  const resting = (url: string): boolean =>
    (history[url]?.until ?? 0) > now || pending?.has(url) === true
  if (candidates.every((entry) => urlOf(entry) === main || resting(urlOf(entry))))
    return [...candidates]
  return candidates.filter((entry) => {
    const url = urlOf(entry)
    return url === main || url === manual || !resting(url)
  })
}

export interface SavedRelayHistory {
  version: 1
  nodes: RelayHistory
}

/** Invalid or newer data must never prevent a connection. */
export function parseRelayHistory(value: unknown, now: number): RelayHistory {
  const data = value as Partial<SavedRelayHistory> | null
  if (
    data?.version !== 1 ||
    !data.nodes ||
    typeof data.nodes !== 'object' ||
    Array.isArray(data.nodes)
  )
    return {}
  const timestamp = (at: number): boolean => Number.isSafeInteger(at) && at >= 0 && at <= now
  const deadline = (at: number, rests: number): boolean =>
    Number.isSafeInteger(at) && (at === 0 || (at > 0 && rests > 0 && at <= now + duration(rests)))
  for (const [url, node] of Object.entries(data.nodes)) {
    if (
      !url.startsWith('https://') ||
      !node ||
      !Array.isArray(node.failures) ||
      !node.failures.every(timestamp) ||
      !Array.isArray(node.joins) ||
      !node.joins.every(timestamp) ||
      (node.lastFailure !== null && !timestamp(node.lastFailure)) ||
      !Number.isSafeInteger(node.rests) ||
      node.rests < 0 ||
      !deadline(node.until, node.rests) ||
      (node.untilBeforeRetry !== undefined &&
        node.untilBeforeRetry !== node.until &&
        (!deadline(node.untilBeforeRetry, node.rests - 1) || node.untilBeforeRetry > node.until))
    )
      return {}
  }
  return recentRelays(data.nodes, now)
}
