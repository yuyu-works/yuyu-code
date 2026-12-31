import type { HostConnection } from '@shared/remote/hosts'
import type { RemoteDesktopComeback } from '@shared/remote-desktop-comeback'
import { useHostsStore } from './hosts'
import { remoteDesktopLoss } from './remote-desktop-session-model'
import { useWebHostStore } from './web-host'

/** No list yet, including a failed read, cannot establish loss of a pairing. */
export function remoteDesktopStop(hostId: string | null) {
  if (hostId === null) {
    const connection = useWebHostStore.getState().host?.connection
    return connection?.state === 'stopped' ? connection.reason : null
  }
  const status = useHostsStore.getState().status
  if (!status?.hosts || status.hostsReadFailed) return null
  const host = status.hosts.find((h) => h.id === hostId)
  if (host) return remoteDesktopLoss(host.connection)
  return status.newlyFolded?.includes(hostId) ? 'other_account' : 'unknown_host'
}

/** Only the pending delay listens for the computer. Opening a picture cancels both wakeups. */
export function waitForRemoteDesktopReturn(
  hostId: string | null,
  comeback: RemoteDesktopComeback,
  now: number,
  reopen: () => void,
): () => void {
  // An early try can fail while the data lane is still coming up. Keep the original slot.
  const delay = comeback.retryAt > now ? comeback.retryAt - now : comeback.nextWait()
  comeback.retryAt = 0
  const deadline = now + delay
  const check = (before?: HostConnection, next?: HostConnection) => {
    if (
      next?.state === 'online' &&
      (before?.state === 'offline' || before?.state === 'connecting')
    ) {
      comeback.retryAt = deadline
      reopen()
    }
  }
  const off =
    hostId === null
      ? useWebHostStore.subscribe(({ host }, previous) => {
          if (host?.id === previous.host?.id) check(previous.host?.connection, host?.connection)
        })
      : useHostsStore.subscribe(({ status }, previous) => {
          if (status === previous.status) return
          check(
            previous.status?.hosts?.find((h) => h.id === hostId)?.connection,
            status?.hosts?.find((h) => h.id === hostId)?.connection,
          )
        })
  const timer = setTimeout(reopen, delay)
  return () => {
    off()
    clearTimeout(timer)
  }
}
