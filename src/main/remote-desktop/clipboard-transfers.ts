import { randomUUID } from 'node:crypto'
import type { RemoteHost } from '../remote-host'
import type { RemoteTransferItem } from '@shared/remote/transfers'

type Start = Parameters<RemoteHost['startFileTransfer']>[0]
type Report = Pick<RemoteTransferItem, 'id' | 'state'>
const waiting = new Map<string, (item: Report) => void>()
export function reportClipboardTransfer(item: Report): void {
  if (item.state !== 'running') waiting.get(item.id)?.(item)
}

export type TransferHost = Pick<RemoteHost, 'startFileTransfer' | 'cancelFileTransfer'>
export function transfer(
  host: TransferHost,
  hostId: string,
  op: Start['op'],
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transferId = randomUUID()
    const finish = (item: Report) => {
      signal.removeEventListener('abort', stop)
      waiting.delete(transferId)
      if (item.state === 'done') resolve()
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
