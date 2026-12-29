import type { TeamResourceScope } from '@shared/teams'
import type { StoredOfflineTeamCache } from './storage'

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
