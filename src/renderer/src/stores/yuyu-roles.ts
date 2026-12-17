import { create } from 'zustand'
import type { YuyuRole } from '@shared/agent-host'
import { hostAt } from '@renderer/lib/host'

interface YuyuRolesStore {
  /** Each host's roles, by host id, '' for this computer. */
  byHost: Record<string, YuyuRole[]>
}

const NONE: YuyuRole[] = []

/** The roles that each host's plugins and its user's own folder hold. */
export const useYuyuRolesStore = create<YuyuRolesStore>()(() => ({ byHost: {} }))

const keyOf = (hostId: string | null): string => hostId ?? ''

/** The host's roles, null being this computer; empty until they are read. */
export function useYuyuRoles(hostId: string | null): YuyuRole[] {
  return useYuyuRolesStore((s) => s.byHost[keyOf(hostId)] ?? NONE)
}

const reading = new Map<string, Promise<void>>()

/**
 * Reads a host's roles again. A host that does not know the request, as an older one does, has
 * none to list.
 */
export function loadYuyuRoles(hostId: string | null): Promise<void> {
  const key = keyOf(hostId)
  const running = reading.get(key)
  if (running) return running
  const read = hostAt(hostId, 'roles.list', undefined)
    .then(
      ({ roles }) => roles,
      () => NONE,
    )
    .then((roles) => {
      useYuyuRolesStore.setState((s) => ({ byHost: { ...s.byHost, [key]: roles } }))
    })
    .finally(() => reading.delete(key))
  reading.set(key, read)
  return read
}
