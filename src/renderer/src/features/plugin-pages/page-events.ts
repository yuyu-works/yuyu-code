// The windows' word that a plugin's page should be read again, from the host it is on.

type Listener = (pluginId?: string, page?: string) => void

const listeners = new Map<string, Set<Listener>>()

const keyOf = (hostId: string | null) => hostId ?? ''

/** One page has to be read again, or without `page` all of a plugin's, or without either all. */
export function pluginPageInvalidated(
  hostId: string | null,
  pluginId?: string,
  page?: string,
): void {
  for (const listener of listeners.get(keyOf(hostId)) ?? []) listener(pluginId, page)
}

export function onPluginPageInvalidated(hostId: string | null, listener: Listener): () => void {
  const key = keyOf(hostId)
  const set = listeners.get(key) ?? new Set<Listener>()
  set.add(listener)
  listeners.set(key, set)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(key)
  }
}
