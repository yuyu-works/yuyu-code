import type { ActivationTableEntry, TeamResourceScope, WithdrawalEntry } from '@shared/teams'
import type { StoredOfflineTeamCache, StoredTeamSecrets } from './storage'

export const resourceKey = (r: { scope: TeamResourceScope; resourceId: string; version: number }) =>
  `${r.scope}:${r.resourceId}:${r.version}`

function index<T extends Parameters<typeof resourceKey>[0]>(items: readonly T[]) {
  const result = new Map<string, T>()
  for (const item of items) {
    const key = resourceKey(item)
    if (!result.has(key)) result.set(key, item)
  }
  return result
}

/** Rebuild a complete list, including stops kept separately when a restore was confirmed. */
export function withdrawalsForPublication(
  from: string,
  entries: readonly WithdrawalEntry[],
  next: WithdrawalEntry | null,
  moved: StoredTeamSecrets['withdrawnContent'],
  versions: readonly ActivationTableEntry[],
  tables: StoredOfflineTeamCache['activations'] = {},
): WithdrawalEntry[] {
  const result = new Map<string, WithdrawalEntry>()
  const add = (entry: WithdrawalEntry) => {
    const key = resourceKey(entry)
    // A later block on new use must never relax an existing stop.
    if (result.get(key)?.mode !== 'security-stop') result.set(key, entry)
  }
  entries.forEach(add)
  if (next) add(next)
  if (moved) {
    const byNumber = index(versions)
    const byDigest = new Map(versions.map((v) => [v.digestHex, v]))
    // A verified table identifies a digest even when the body is no longer available here.
    for (const [projectId, table] of Object.entries(tables)) {
      if (from !== 'team' && from !== projectId) continue
      for (const entry of table.entries) byDigest.set(entry.digestHex, entry)
    }
    for (const [name, { target, mode, reason }] of Object.entries(moved)) {
      if (!name.startsWith(from + ':')) continue
      const digest = name.slice(from.length + 1)
      const versioned = target ?? byDigest.get(digest)
      if (!versioned) continue
      // An inactive version may have left the snapshot. Only a verified replacement with
      // the same number rules out publishing the old stop for that number.
      const current = byNumber.get(resourceKey(versioned))
      if (current && current.digestHex !== digest) continue
      const { scope, resourceId, version } = versioned
      add({ scope, resourceId, version, mode, reason })
    }
  }
  return [...result.values()]
}

/** Pair cached stops with their own tables. A missing or older table can hide a reused number. */
export function noteDigests(
  next: Omit<StoredOfflineTeamCache, 'detail'> & {
    detail: Pick<StoredOfflineTeamCache['detail'], 'resources'>
  },
  prev?: StoredOfflineTeamCache,
  complete = true,
  withdrawalHeads?: ReadonlyMap<string, number>,
) {
  // Keep the verified head with a cached body when a reread fails.
  if (next.resourceHeads && prev?.resourceHeads) {
    for (const { digestHex } of next.detail?.resources ?? []) {
      const head = prev.resourceHeads[digestHex]
      if (head !== undefined) next.resourceHeads[digestHex] ??= head
    }
  }
  const prior = index(prev?.detail?.resources ?? [])
  const current = index(next.detail?.resources ?? [])
  for (const [from, list] of Object.entries(next.withdrawals ?? {})) {
    const saved = prev?.withdrawals?.[from]
    const cached = list === saved
    const previousEntries = index(saved?.entries ?? [])
    const tables = (cached && prev ? prev.activations : next.activations) ?? {}
    const ids = from === 'team' ? Object.keys(tables) : [from]
    const active = ids.flatMap((id) =>
      cached || tables[id] !== prev?.activations?.[id] ? (tables[id]?.entries ?? []) : [],
    )
    const digests = new Map<string, string | null>()
    for (const entry of active) {
      const key = resourceKey(entry)
      const digest = entry.digestHex
      digests.set(key, !digests.has(key) || digests.get(key) === digest ? digest : null)
    }
    list.entries = list.entries.map((entry) => {
      const key = resourceKey(entry)
      const previous = previousEntries.get(key)
      const known = previous?.digestHex
      if (known !== undefined) return { ...entry, digestHex: known }
      const copy = prior.get(key) ?? (cached ? undefined : current.get(key))
      if (!copy) return cached && next !== prev ? { ...entry, digestHex: null } : entry
      if (from === 'team' && !complete) return { ...entry, digestHex: null }
      // An inactive version has no table entry. Its signed head can still place it before
      // a new stop in its own scope. A replacement signed after the stop cannot qualify.
      const head = prev?.resourceHeads?.[copy.digestHex] ?? next.resourceHeads?.[copy.digestHex]
      const beforeStop = withdrawalHeads?.get(from)
      const confirmed = digests.has(key)
        ? digests.get(key) === copy.digestHex
        : complete &&
          !previous &&
          !cached &&
          (copy.projectId ?? 'team') === from &&
          head !== undefined &&
          beforeStop !== undefined &&
          head <= beforeStop
      return { ...entry, digestHex: confirmed ? copy.digestHex : null }
    })
  }
}

/** Earlier withdrawals by digest, which covers both version number and content. */
export function withdrawnBefore(
  secrets: StoredTeamSecrets | null,
  from: string,
  versions: readonly ActivationTableEntry[],
): WithdrawalEntry[] {
  return versions.flatMap(({ scope, resourceId, version, digestHex }) => {
    const info = secrets?.withdrawnContent?.[`${from}:${digestHex}`]
    return info ? [{ scope, resourceId, version, ...info }] : []
  })
}
