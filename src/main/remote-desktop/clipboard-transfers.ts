import { randomUUID } from 'node:crypto'
import type { RemoteHost } from '../remote-host'
import type { RemoteTransferFailure, RemoteTransferItem } from '@shared/remote/transfers'
import { CLIP_JOB_PREFIX, type FileProgress } from '@shared/remote-desktop-files'
import { TransferFailure } from '../../remote-host/transfer-run'

type Start = Parameters<RemoteHost['startFileTransfer']>[0]
type Report = Pick<RemoteTransferItem, 'id' | 'state' | 'failure'>
type Failure = RemoteTransferFailure | 'cancelled' | 'unconfirmed'
type Saved = (path?: string, failure?: Failure | 'handoff') => void
const waiting = new Map<string, ((item: Report, saved?: Saved) => void) | null>()
export const ignoreClipboardCancel = (id: string) =>
  id.startsWith(CLIP_JOB_PREFIX) && !waiting.get(id)
export function reportClipboardTransfer(item: Report, saved?: Saved): boolean {
  const receive = waiting.get(item.id)
  receive?.(item, saved)
  return !!receive
}

function resumable(item: Report): item is Report & { failure: 'connection_lost' | 'unreachable' } {
  return (
    item.state === 'error' && (item.failure === 'connection_lost' || item.failure === 'unreachable')
  )
}

const verifying = { state: 'running', phase: 'verifying' } as const
// A completed transport has only reached staging. Publish the final result when delivery ends.
export function clipboardTransferEvent(
  item: RemoteTransferItem,
  publish: (item: RemoteTransferItem) => void,
): boolean {
  const receive = waiting.get(item.id)
  if (!receive) return item.id.startsWith(CLIP_JOB_PREFIX)
  const clean = { ...item }
  delete clean.savedPath
  delete clean.error
  if (item.state !== 'running') delete clean.phase
  receive(item, (path, failure) => {
    const updatedAt = Date.now()
    if (failure === 'handoff')
      return publish({ ...clean, ...verifying, cancelable: false, updatedAt })
    delete clean.failure
    if (failure === 'unconfirmed') return publish({ ...clean, state: failure, updatedAt })
    publish({
      ...clean,
      updatedAt,
      state: failure === 'cancelled' ? 'cancelled' : failure ? 'error' : 'done',
      ...(failure && failure !== 'cancelled' ? { failure, retryable: false } : {}),
      ...(path && clean.direction === 'download' ? { savedPath: path } : {}),
    })
  })
  if (item.state === 'done') publish({ ...clean, ...verifying })
  else publish(item.state === 'error' ? { ...clean, retryable: resumable(item) } : clean)
  return true
}

export type TransferHost = Pick<RemoteHost, 'startFileTransfer' | 'cancelFileTransfer'> &
  Partial<Pick<RemoteHost, 'retryFileTransfer'>>

export class ClipboardBatch {
  delivery?: Promise<string[]>
  private readonly staged = new Map<string, Saved | undefined>()
  private active?: string
  private retryId?: string
  private latest?: Saved
  private ended = false
  awaitingReceipt?: 'drop' | 'paste'
  constructor(
    readonly page: number,
    private readonly host: TransferHost,
    private readonly progress?: FileProgress,
  ) {}
  current = () => !this.ended

  settleNext = (path?: string, failure?: Failure) => {
    const [id, saved] = this.staged.entries().next().value!
    waiting.delete(id)
    this.staged.delete(id)
    saved?.(path, failure)
  }

  handoff(drop?: boolean): void {
    this.awaitingReceipt = drop ? 'drop' : 'paste'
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
      const id = CLIP_JOB_PREFIX + randomUUID()
      this.active = id
      const receive = (item: Report, saved?: Saved) => {
        if (item.state === 'cancelled') return this.finish('cancelled', 0, id)
        if (this.active !== id) return
        if (item.state === 'running') {
          this.latest = saved
          if (this.retryId) {
            this.retryId = undefined
            this.progress?.(null)
          }
          return
        }
        if (resumable(item)) {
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
  finish(failure?: Failure, savedCount = 0, cancelled?: string): void {
    if (this.ended) return
    this.ended = true
    if (this.active) {
      this.rejectActive?.(new Error('Transfer ended'))
      this.latest?.(undefined, 'cancelled')
      if (this.active !== cancelled) this.host.cancelFileTransfer(this.active)
      waiting.delete(this.active)
    }
    const settle = () => {
      let partial = Number.isInteger(savedCount) && savedCount < this.staged.size ? savedCount : 0
      while (this.staged.size) this.settleNext(undefined, partial-- > 0 ? undefined : failure)
    }
    // A rename in flight may already have published a file when cancellation arrived.
    if (failure === 'cancelled' && this.delivery) void this.delivery.then(settle, settle)
    else settle()
  }
}
