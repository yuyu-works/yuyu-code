import type { StoreApi } from 'zustand'
import type { HostConnection, HostsStatus, HostStop } from '@shared/remote/hosts'
import type { RemoteDesktopViewerError } from '@shared/remote-desktop'
import type { RemoteDesktopComeback } from '@shared/remote-desktop-comeback'
import type { ScreenWindowApi } from '@shared/screen-window'
import { remoteDesktopLoss, type ManagedSession } from './remote-desktop-session-model'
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

function onReturn(hostId: string | null, online: () => void, changed?: () => void) {
  const check = (before?: HostConnection, next?: HostConnection) => {
    if (next?.state === 'online' && (before?.state === 'offline' || before?.state === 'connecting'))
      online()
  }
  // A subscription created inside an online notification can receive that same notification.
  if (hostId === null) {
    const initial = useWebHostStore.getState()
    return useWebHostStore.subscribe((next, previous) => {
      if (next === initial) return
      if (next.host?.id !== previous.host?.id) return changed?.()
      check(previous.host?.connection, next.host?.connection)
    })
  }
  if (screenHost?.id === hostId) return screenHost.onOnline(online)
  if (!pairedHosts) return () => {}
  const initial = pairedHosts.getState()
  return pairedHosts.subscribe((next, previous) => {
    if (next === initial || next.status === previous.status) return
    check(
      previous.status?.hosts?.find((h) => h.id === hostId)?.connection,
      next.status?.hosts?.find((h) => h.id === hostId)?.connection,
    )
  })
}

/** Remember a return without racing the open that is already in progress. */
export function watchOpening(entry: ManagedSession): void {
  let returned = false
  const off = onReturn(
    entry.hostId,
    () => {
      returned = true
    },
    () => entry.endOpening?.(),
  )
  entry.endOpening = (error?: RemoteDesktopViewerError) => {
    off()
    entry.endOpening = undefined
    if (
      !returned ||
      !error ||
      error.retryAfterMs ||
      (error.relayReason && error.relayReason !== 'failed')
    )
      return false
    if (error.code === 'restricted' && !error.errorReason)
      return error.p2pReason === 'ice_failed' || error.p2pReason === 'closed'
    return ['host_offline', 'connect_timeout', 'ice_failed', 'unavailable', 'timeout'].includes(
      error.errorReason ?? error.code,
    )
  }
}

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
  const off = onReturn(hostId, () => {
    comeback.retryAt = deadline
    reopen()
  })
  const timer = setTimeout(reopen, delay)
  return () => {
    off()
    clearTimeout(timer)
  }
}
