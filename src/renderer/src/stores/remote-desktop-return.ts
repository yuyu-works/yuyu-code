import type { HostConnection } from '@shared/remote/hosts'
import { useHostsStore } from './hosts'
import { useWebHostStore } from './web-host'

/** Only the pending delay listens for the computer. Opening a picture cancels both wakeups. */
export function waitForRemoteDesktopReturn(
  hostId: string | null,
  delay: number,
  reopen: () => void,
): () => void {
  const check = (before?: HostConnection, now?: HostConnection) => {
    if (now?.state === 'online' && (before?.state === 'offline' || before?.state === 'connecting'))
      reopen()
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
