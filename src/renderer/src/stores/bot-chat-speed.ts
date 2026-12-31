import { hostKnownSince, SINCE_KETTU_0_2_0 } from '@shared/yuyu/kettu-version'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from './hosts'
import { useWebHostStore } from './web-host'

/** Model metadata can advertise speeds before the Bot host accepts a chat start tier. */
export function supportsBotChatSpeed(hostId: string | null): boolean {
  if (hostId === null && !isWeb) return true
  const version =
    hostId === null
      ? useWebHostStore.getState().host?.version
      : useHostsStore.getState().status?.hosts?.find((host) => host.id === hostId)?.version
  return hostKnownSince(version, SINCE_KETTU_0_2_0)
}

export function useBotChatSpeed(hostId: string | null): boolean {
  const web = useWebHostStore((s) => (hostId === null && isWeb ? s.host?.version : null))
  const paired = useHostsStore((s) => s.status?.hosts?.find((host) => host.id === hostId)?.version)
  if (hostId === null && !isWeb) return true
  return hostKnownSince(hostId === null ? web : paired, SINCE_KETTU_0_2_0)
}
