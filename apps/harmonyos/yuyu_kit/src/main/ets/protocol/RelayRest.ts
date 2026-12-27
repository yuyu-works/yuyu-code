// Device-local relay history. Keep the rules and Unix millisecond values in sync with shared/remote/relay-rest.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OUTAGE_MS = 30_000;
export const RELAY_STABLE_MS = 600_000;

interface RelayRecord {
  failures: number[];
  joins: number[];
  rests: number;
  until: number;
  lastFailure: number | null;
}

export type RelayHistory = Record<string, RelayRecord>;
export interface SavedRelayHistory {
  version: number;
  nodes: RelayHistory;
}

export type RelayEvent =
  | { kind: 'unreachable' | 'dropped' | 'joined' | 'reachable' | 'answered' | 'closed'; url: string }
  | { kind: 'stable'; url: string; since: number }
  | { kind: 'network' };

function duration(rests: number): number {
  return rests === 1 ? HOUR : rests === 2 ? 4 * HOUR : DAY;
}

export function recentRelays(history: RelayHistory, now: number): RelayHistory {
  const kept: RelayHistory = {};
  for (const url of Object.keys(history)) {
    const node = history[url];
    const failures = node.failures.filter(at => at > now - DAY);
    const joins = node.joins.filter(at => at > now - DAY);
    const lastFailure = node.lastFailure !== null && node.lastFailure >= now - OUTAGE_MS ? node.lastFailure : null;
    if (failures.length || joins.length || node.rests || lastFailure !== null) {
      kept[url] = { failures, joins, rests: node.rests, until: node.until, lastFailure };
    }
  }
  return kept;
}

/** A join and a later unexpected drop count separately. Only a stable session clears the history. */
export function relayEvent(history: RelayHistory, main: string, event: RelayEvent, now: number): RelayHistory {
  const next = recentRelays(history, now);
  if (event.kind === 'network') {
    for (const node of Object.values(next)) {
      node.lastFailure = null;
      node.until = 0;
    }
    return next;
  }
  const url = event.url;
  if (event.kind === 'stable') {
    if (now - event.since >= RELAY_STABLE_MS) delete next[url];
    return next;
  }
  if (event.kind === 'answered' || event.kind === 'closed') return next;
  const node: RelayRecord = next[url] ?? { failures: [], joins: [], rests: 0, until: 0, lastFailure: null };
  next[url] = node;
  if (event.kind === 'reachable') {
    node.until = 0;
    return next;
  }
  if (event.kind === 'joined') {
    if (node.until <= now) node.until = 0;
    node.joins.push(now);
    return next;
  }

  // A second origin implicates the network. Keep the observations to discount the rest of the outage too.
  node.lastFailure = now;
  if (Object.keys(next).some(other => other !== url && next[other].lastFailure !== null)) {
    const cutoff = now - OUTAGE_MS;
    for (const entry of Object.values(next)) {
      entry.failures = entry.failures.filter(at => at < cutoff);
      if (entry.until > now && entry.until - duration(entry.rests) >= cutoff) {
        entry.until = 0;
        entry.rests--;
      }
    }
    return next;
  }
  if (url === main) return next;
  const count = node.failures.push(now);
  const frequent = count >= 3 && count * 10 >= (count + node.joins.length) * 3;
  // Manual and last-resort dials during a rest do not extend it.
  if (node.until <= now && (node.rests > 0 || frequent)) {
    node.rests++;
    node.until = now + duration(node.rests);
  }
  return next;
}

/** Evaluate all eligible alternatives together, before excluding the current relay. */
export function availableRelays<T>(candidates: readonly T[], urlOf: (candidate: T) => string,
  history: RelayHistory, main: string, manual: string | null, now: number, pending?: Set<string>): T[] {
  const resting = (url: string): boolean => (history[url]?.until ?? 0) > now || pending?.has(url) === true;
  if (candidates.every(entry => urlOf(entry) === main || resting(urlOf(entry)))) return candidates.slice();
  return candidates.filter(entry => {
    const url = urlOf(entry);
    return url === main || url === manual || !resting(url);
  });
}

export function parseRelayHistory(value: unknown, now: number): RelayHistory {
  const data = value as SavedRelayHistory | null;
  if (data?.version !== 1 || !data.nodes || typeof data.nodes !== 'object' || Array.isArray(data.nodes)) return {};
  const timestamp = (at: number): boolean => Number.isSafeInteger(at) && at >= 0 && at <= now;
  for (const url of Object.keys(data.nodes)) {
    const node = data.nodes[url];
    if (!url.startsWith('https://') || !node ||
      !Array.isArray(node.failures) || !node.failures.every(timestamp) ||
      !Array.isArray(node.joins) || !node.joins.every(timestamp) ||
      (node.lastFailure !== null && !timestamp(node.lastFailure)) ||
      !Number.isSafeInteger(node.rests) || node.rests < 0 ||
      !Number.isSafeInteger(node.until) || node.until < 0 ||
      (node.until > 0 && (!node.rests || node.until > now + duration(node.rests)))) return {};
  }
  return recentRelays(data.nodes, now);
}
