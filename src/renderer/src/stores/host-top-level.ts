// Which hosts can show sub-sessions at the top level: this desktop does, any other must say so.

import { SESSION_TOP_LEVEL_FEATURE } from '@shared/remote/protocol'
import type { HostConnection } from '@shared/remote/hosts'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from './hosts'
import { useWebHostStore } from './web-host'

const says = (connection: HostConnection | undefined): boolean =>
  connection?.state === 'online' &&
  connection.features?.includes(SESSION_TOP_LEVEL_FEATURE) === true

const connectionOf = (
  { status }: ReturnType<typeof useHostsStore.getState>,
  hostId: string | null,
): HostConnection | undefined => status?.hosts?.find((host) => host.id === hostId)?.connection

export function hostSupportsTopLevel(hostId: string | null): boolean {
  if (hostId !== null) return says(connectionOf(useHostsStore.getState(), hostId))
  return !isWeb || says(useWebHostStore.getState().host?.connection)
}

/** `hostSupportsTopLevel`, following the connection. */
export function useHostSupportsTopLevel(hostId: string | null): boolean {
  const web = useWebHostStore((s) => says(s.host?.connection))
  const other = useHostsStore((s) => says(connectionOf(s, hostId)))
  return hostId === null ? !isWeb || web : other
}
