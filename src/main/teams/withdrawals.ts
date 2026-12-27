import type { TeamResourceScope } from '@shared/teams'
import type { StoredOfflineTeamCache } from './storage'

export const resourceKey = (r: { scope: TeamResourceScope; resourceId: string; version: number }) =>
  `${r.scope}:${r.resourceId}:${r.version}`

/** Pair cached stops with their own tables. A missing or older table can hide a reused number. */
export function noteDigests(
  next: StoredOfflineTeamCache,
  prev?: StoredOfflineTeamCache,
  complete = true,
) {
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
      const known = saved?.entries.find((e) => resourceKey(e) === key)?.digestHex
      if (known !== undefined) return { ...entry, digestHex: known }
      const copy = seen.find((r) => resourceKey(r) === key)
      if (!copy) return cached && next !== prev ? { ...entry, digestHex: null } : entry
      if (from === 'team' && !complete) return { ...entry, digestHex: null }
      const matches = active.filter((e) => resourceKey(e) === key)
      const confirmed = matches.length > 0 && matches.every((e) => e.digestHex === copy.digestHex)
      return { ...entry, digestHex: confirmed ? copy.digestHex : null }
    })
  }
}
