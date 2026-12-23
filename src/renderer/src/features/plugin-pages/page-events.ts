// What a host tells the windows about its plugins' pages: that one should be read again, and what
// came of the images a page asked its user for.

import type { HostEvent } from '@shared/agent-host'

export type PluginPagePick = Extract<HostEvent, { type: 'plugins.pagePick' }>

/** The listeners of one kind of word, by the host it is from. */
function channel<Args extends unknown[]>() {
  const listeners = new Map<string, Set<(...args: Args) => void>>()
  return {
    tell(hostId: string | null, ...args: Args): void {
      for (const listener of listeners.get(hostId ?? '') ?? []) listener(...args)
    },
    listen(hostId: string | null, listener: (...args: Args) => void): () => void {
      const key = hostId ?? ''
      const set = listeners.get(key) ?? new Set()
      set.add(listener)
      listeners.set(key, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(key)
      }
    },
  }
}

const invalidated = channel<[pluginId?: string, page?: string]>()
const picked = channel<[pick: PluginPagePick]>()

/** One page has to be read again, or without `page` all of a plugin's, or without either all. */
export const pluginPageInvalidated = invalidated.tell
export const onPluginPageInvalidated = invalidated.listen

/** Images the user chose for a page are on their way, or that is over. */
export const pluginPagePicked = picked.tell
export const onPluginPagePick = picked.listen
