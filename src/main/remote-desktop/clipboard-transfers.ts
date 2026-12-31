import { randomUUID } from 'node:crypto'
import type { RemoteHost } from '../remote-host'
import type { RemoteTransferFailure, RemoteTransferItem } from '@shared/remote/transfers'
import type { FileProgress } from '@shared/remote-desktop-files'
import { TransferFailure } from '../../remote-host/transfer-run'

type Start = Parameters<RemoteHost['startFileTransfer']>[0]
type Report = Pick<RemoteTransferItem, 'id' | 'state' | 'failure'>
type Failure = RemoteTransferFailure | 'cancelled'
type Saved = (path?: string, failure?: Failure | 'handoff') => void
// A late transport event for a retired clipboard job must never enter the ordinary tray.
const CLIP_JOB = 'rd-clip-'
const waiting = new Map<string, ((item: Report, saved?: Saved) => void) | null>()
export const handedOff = (id: string) => waiting.get(id) === null
export function reportClipboardTransfer(item: Report, saved?: Saved): boolean {
  const receive = waiting.get(item.id)
  if (!receive) return false
  receive(item, saved)
  return true
}

function resumable(item: Report) {
  return (
    item.state === 'error' && (item.failure === 'connection_lost' || item.failure === 'unreachable')
  )
}

// A completed transport has only reached staging. Publish the final result once the batch commits.
export function clipboardTransferEvent(
  item: RemoteTransferItem,
  publish: (item: RemoteTransferItem) => void,
): boolean {
  if (!waiting.get(item.id)) return item.id.startsWith(CLIP_JOB)
  const clean = { ...item }
  delete clean.savedPath
  delete clean.error
  if (item.state !== 'running') delete clean.phase
  if (
    !reportClipboardTransfer(item, (path, failure) => {
      if (failure === 'handoff') {
        publish({
          ...clean,
          state: 'running',
          phase: 'verifying',
          cancelable: false,
          updatedAt: Date.now(),
        })
        return
      }
      delete clean.failure
      publish({
        ...clean,
        updatedAt: Date.now(),
        state: failure === 'cancelled' ? 'cancelled' : failure ? 'error' : 'done',
        ...(failure && failure !== 'cancelled' ? { failure, retryable: false } : {}),
        ...(path && clean.direction === 'download' ? { savedPath: path } : {}),
      })
    })
  )
    return false
  if (item.state === 'done') publish({ ...clean, state: 'running', phase: 'verifying' })
  else publish(item.state === 'error' ? { ...clean, retryable: resumable(item) } : clean)
  return true
}

export type TransferHost = Pick<RemoteHost, 'startFileTransfer' | 'cancelFileTransfer'> &
  Partial<Pick<RemoteHost, 'retryFileTransfer'>>

export class ClipboardBatch {
  private readonly staged = new Map<string, Saved | undefined>()
  private active?: string
  private retryId?: string
  private latest?: Saved
  private ended = false
  awaitingReceipt = false
  constructor(
    readonly page: number,
    private readonly host: TransferHost,
    private readonly progress?: FileProgress,
  ) {}
  current = () => !this.ended

  handoff(): void {
    this.awaitingReceipt = true
    for (const [id, saved] of this.staged) {
      waiting.set(id, null)
      saved?.(undefined, 'handoff')
    }
  }

  retry(): boolean {
    const id = this.retryId
    if (!id || this.ended) return false
    this.retryId = undefined
    if (this.host.retryFileTransfer?.(id)) return true
    this.retryId = id
    return false
  }

  transfer(hostId: string, op: Start['op']): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ended) return reject(new Error('Transfer cancelled'))
      const id = CLIP_JOB + randomUUID()
      this.active = id
      const receive = (item: Report, saved?: Saved) => {
        if (item.state === 'cancelled') return this.finish('cancelled', undefined, id)
        if (this.active !== id) return
        if (item.state === 'running') {
          this.latest = saved
          if (this.retryId) {
            this.retryId = undefined
            this.progress?.(null)
          }
          return
        }
        if (
          item.state === 'error' &&
          (item.failure === 'connection_lost' || item.failure === 'unreachable')
        ) {
          this.retryId = id
          this.latest = saved
          this.progress?.(item.failure)
          return
        }
        this.active = undefined
        this.latest = undefined
        this.retryId = undefined
        if (item.state === 'done') {
          this.staged.set(id, saved)
          resolve()
        } else {
          waiting.delete(id)
          reject(new TransferFailure(item.failure ?? 'failed', 'File transfer failed'))
        }
      }
      waiting.set(id, receive)
      this.rejectActive = reject
      try {
        if (this.host.startFileTransfer({ transferId: id, hostId, op })) return
      } catch {
        // The host stopped.
      }
      receive({ id, state: 'error' })
    })
  }
  private rejectActive?: (reason: Error) => void
  finish(failure?: Failure, paths?: string[], cancelled?: string): void {
    if (this.ended) return
    this.ended = true
    if (this.active) {
      waiting.delete(this.active)
      this.rejectActive?.(new Error('Transfer ended'))
      this.latest?.(undefined, 'cancelled')
      if (this.active !== cancelled) this.host.cancelFileTransfer(this.active)
    }
    let i = 0
    for (const [id, saved] of this.staged) {
      waiting.delete(id)
      saved?.(paths?.[i], failure)
      i++
    }
    this.staged.clear()
  }
}
