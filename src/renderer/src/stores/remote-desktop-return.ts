import type { StoreApi } from 'zustand'
import type { HostConnection, HostsStatus, HostStop } from '@shared/remote/hosts'
import type { RemoteDesktopComeback } from '@shared/remote-desktop-comeback'
import type { ScreenWindowApi } from '@shared/screen-window'
import { remoteDesktopLoss } from './remote-desktop-session-model'
import { useWebHostStore } from './web-host'

type PairedHosts = Pick<StoreApi<{ status: HostsStatus | null }>, 'getState' | 'subscribe'>
let pairedHosts: PairedHosts | undefined
type OnHostOnline = ScreenWindowApi['screen']['onHostOnline']
let screenHost: { id: string; onOnline: OnHostOnline } | undefined

// The session store also loads in clients without the desktop host list or window.
export function registerRemoteDesktopHosts(hosts: PairedHosts): void {
  pairedHosts = hosts
}

export function registerScreenWindowHost(id: string, onOnline: OnHostOnline): () => void {
  const host = { id, onOnline }
  screenHost = host
  return () => {
    if (screenHost === host) screenHost = undefined
  }
}

/** No list yet, including a failed read, cannot establish loss of a pairing. */
export function remoteDesktopStop(
  hostId: string | null,
): HostStop | 'unknown_host' | 'wrong_account' | 'signed_out' | null {
  if (hostId === null) {
    const connection = useWebHostStore.getState().host?.connection
    return connection?.state === 'stopped' ? connection.reason : null
  }
  const status = pairedHosts?.getState().status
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
  const returned = () => {
    comeback.retryAt = deadline
    reopen()
  }
  const check = (before?: HostConnection, next?: HostConnection) => {
    if (
      next?.state === 'online' &&
      (before?.state === 'offline' || before?.state === 'connecting')
    ) {
      returned()
    }
  }
  const off =
    hostId === null
      ? useWebHostStore.subscribe(({ host }, previous) => {
          if (host?.id === previous.host?.id) check(previous.host?.connection, host?.connection)
        })
      : screenHost?.id === hostId
        ? screenHost.onOnline(returned)
        : pairedHosts?.subscribe(({ status }, previous) => {
            if (status === previous.status) return
            check(
              previous.status?.hosts?.find((h) => h.id === hostId)?.connection,
              status?.hosts?.find((h) => h.id === hostId)?.connection,
            )
          })
  const timer = setTimeout(reopen, delay)
  return () => {
    off?.()
    clearTimeout(timer)
  }
}
