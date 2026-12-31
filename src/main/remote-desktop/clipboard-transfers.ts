import { randomUUID } from 'node:crypto'
import type { RemoteHost } from '../remote-host'
import type { RemoteTransferItem } from '@shared/remote/transfers'

type Start = Parameters<RemoteHost['startFileTransfer']>[0]
type Report = Pick<RemoteTransferItem, 'id' | 'state' | 'failure'>
type Saved = (path: string) => void
const waiting = new Map<string, (item: Report, saved?: Saved) => void>()
export function reportClipboardTransfer(item: Report, saved?: Saved): boolean {
  const finish = waiting.get(item.id)
  if (!finish) return false
  // The tray can retry the same job. Keep its grant until completion or explicit cancellation.
  if (item.state === 'done' || item.state === 'cancelled') finish(item, saved)
  return true
}

export type TransferHost = Pick<RemoteHost, 'startFileTransfer' | 'cancelFileTransfer'>
export function transfer(
  host: TransferHost,
  hostId: string,
  op: Start['op'],
  signal: AbortSignal,
): Promise<Saved | undefined> {
  return new Promise((resolve, reject) => {
    const transferId = randomUUID()
    const finish = (item: Report, saved?: Saved) => {
      signal.removeEventListener('abort', stop)
      waiting.delete(transferId)
      if (item.state === 'done') resolve(saved)
      else reject(new Error('File transfer ended'))
    }
    const stop = () => {
      host.cancelFileTransfer(transferId)
      finish({ id: transferId, state: 'cancelled' })
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', stop, { once: true })
    waiting.set(transferId, finish)
    try {
      if (host.startFileTransfer({ transferId, hostId, op })) return
    } catch {
      // The host stopped.
    }
    finish({ id: transferId, state: 'error' })
  })
}
