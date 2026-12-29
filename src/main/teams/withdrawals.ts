import type { TeamResourceScope } from '@shared/teams'
import type { StoredOfflineTeamCache } from './storage'

export const resourceKey = (r: { scope: TeamResourceScope; resourceId: string; version: number }) =>
  `${r.scope}:${r.resourceId}:${r.version}`

/** Pair cached stops with their own tables. A missing or older table can hide a reused number. */
export function noteDigests(
  next: StoredOfflineTeamCache,
  prev?: StoredOfflineTeamCache,
  complete = true,
  withdrawalHeads?: ReadonlyMap<string, number>,
) {
  // Keep the verified head with a cached body when a reread fails.
  if (next.resourceHeads && prev?.resourceHeads) {
    for (const { digestHex } of next.detail.resources) {
      const head = prev.resourceHeads[digestHex]
      if (head !== undefined) next.resourceHeads[digestHex] ??= head
    }
  }
  for (const [from, list] of Object.entries(next.withdrawals)) {
    const saved = prev?.withdrawals[from]
    const cached = list === saved
    const prior = prev?.detail.resources ?? []
    const seen = cached ? prior : [...prior, ...next.detail.resources]
    const tables = cached && prev ? prev.activations : next.activations
    const ids = from === 'team' ? Object.keys(tables) : [from]
    const active = ids.flatMap((id) =>
      cached || tables[id] !== prev?.activations[id] ? (tables[id]?.entries ?? []) : [],
    )
    list.entries = list.entries.map((entry) => {
      const key = resourceKey(entry)
      const previous = saved?.entries.find((e) => resourceKey(e) === key)
      const known = previous?.digestHex
      if (known !== undefined) return { ...entry, digestHex: known }
      const copy = seen.find((r) => resourceKey(r) === key)
      if (!copy) return cached && next !== prev ? { ...entry, digestHex: null } : entry
      if (from === 'team' && !complete) return { ...entry, digestHex: null }
      const matches = active.filter((e) => resourceKey(e) === key)
      // An inactive version has no table entry. Its signed head can still place it before
      // a new stop in its own scope. A replacement signed after the stop cannot qualify.
      const head = prev?.resourceHeads?.[copy.digestHex] ?? next.resourceHeads?.[copy.digestHex]
      const beforeStop = withdrawalHeads?.get(from)
      const confirmed = matches.length
        ? matches.every((e) => e.digestHex === copy.digestHex)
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
