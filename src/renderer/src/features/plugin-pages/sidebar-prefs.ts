// User-chosen order and hidden state for plugin sidebar entries, persisted locally per host.

import { create } from 'zustand'
import { readJson, writeJson } from '@renderer/lib/storage'

const STORAGE_KEY = 'yuyu:plugin-sidebar-prefs:v1'

interface HostPrefs {
  order: string[]
  hidden: string[]
}

interface PluginSidebarPrefsStore {
  byHost: Record<string, HostPrefs>
}

const EMPTY: HostPrefs = { order: [], hidden: [] }

function keyOf(hostId: string | null): string {
  return hostId ?? ''
}

function load(): Record<string, HostPrefs> {
  const raw = readJson<unknown>(STORAGE_KEY, {})
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, HostPrefs> = {}
  for (const [host, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const rec = value as { order?: unknown; hidden?: unknown }
    out[host] = {
      order: Array.isArray(rec.order)
        ? rec.order.filter((v): v is string => typeof v === 'string')
        : [],
      hidden: Array.isArray(rec.hidden)
        ? rec.hidden.filter((v): v is string => typeof v === 'string')
        : [],
    }
  }
  return out
}

export const usePluginSidebarPrefsStore = create<PluginSidebarPrefsStore>()(() => ({
  byHost: load(),
}))

function update(hostId: string | null, mutate: (current: HostPrefs) => HostPrefs): void {
  const host = keyOf(hostId)
  usePluginSidebarPrefsStore.setState((state) => {
    const next = { ...state.byHost, [host]: mutate(state.byHost[host] ?? EMPTY) }
    writeJson(STORAGE_KEY, next)
    return { byHost: next }
  })
}

export function usePluginSidebarPrefs(hostId: string | null): HostPrefs {
  return usePluginSidebarPrefsStore((state) => state.byHost[keyOf(hostId)] ?? EMPTY)
}

export function hidePluginEntry(hostId: string | null, entryKey: string): void {
  update(hostId, (cur) => ({
    ...cur,
    hidden: cur.hidden.includes(entryKey) ? cur.hidden : [...cur.hidden, entryKey],
  }))
}

export function showPluginEntry(hostId: string | null, entryKey: string): void {
  update(hostId, (cur) => ({
    ...cur,
    hidden: cur.hidden.filter((item) => item !== entryKey),
  }))
}

export function reorderPluginEntries(hostId: string | null, orderedKeys: string[]): void {
  update(hostId, (cur) => ({ ...cur, order: orderedKeys }))
}

export function isPluginEntryHidden(hostId: string | null, entryKey: string): boolean {
  const prefs = usePluginSidebarPrefsStore.getState().byHost[keyOf(hostId)] ?? EMPTY
  return prefs.hidden.includes(entryKey)
}

/** Orders `items` by saved user order, keeping newly installed entries at the end. */
export function orderEntries<T extends { key: string }>(
  items: readonly T[],
  saved: readonly string[],
): T[] {
  if (saved.length === 0) return [...items]
  const rank = new Map(saved.map((key, index) => [key, index]))
  return [...items].sort((a, b) => {
    const ra = rank.get(a.key)
    const rb = rank.get(b.key)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return 0
  })
}
