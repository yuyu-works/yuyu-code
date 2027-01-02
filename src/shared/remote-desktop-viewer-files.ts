import {
  ASK_FILE_BYTES,
  grantToken,
  type FileAction,
  type FileOffer,
  type FileStatus,
  type PageFileCall,
  type FileSelection,
  type FileProgress,
} from './remote-desktop-files'
import type { RemoteTransferFailure } from './remote/transfers'
import type { ClipTransfer } from './remote-desktop-clip'

export type FileNotice =
  | { kind: 'files' | 'confirmFiles'; count: number; total: number; accept(): void; cancel(): void }
  | { kind: 'fileProgress'; cancel?(): void }
  | { kind: 'dropped'; show(): void }
  | { kind: 'fileRetry'; failure: 'connection_lost' | 'unreachable'; retry(): void; cancel(): void }
  | { kind: 'fileFailed'; failure?: RemoteTransferFailure }
  | { kind: 'fileStored' | 'folder' | 'pasteAgain' | 'downloaded' | 'unsupportedFiles' }

interface Pending {
  id: number
  offer: FileOffer
  source?: string
  token?: string
  drop?: boolean
  accepted: boolean
  handedOff?: boolean
  stamp?: Promise<number | null>
  focus: number
}

export class ViewerFiles {
  private batch?: Pending
  private turn = 0
  private asking = false
  constructor(
    private readonly hostId: string,
    private readonly call: PageFileCall,
    private readonly link: () => ClipTransfer,
    private readonly say: (notice: FileNotice | null) => void,
    private readonly action: (message: FileAction) => void,
    private readonly focus: () => number,
    private readonly active: () => boolean,
    private readonly aim: (id: number) => void,
    private readonly synced: () => void,
    private readonly sequence?: () => Promise<number | null>,
  ) {}
  get finishingDrop(): boolean {
    return !!(this.batch?.drop && this.batch.handedOff && this.batch.token)
  }
  inspect(files?: unknown[], paste = false) {
    return this.call(
      { op: 'inspect', hostId: this.hostId, ...(paste ? { paste } : {}) },
      files,
    ).catch(() => 'failed' as const)
  }
  async paste(
    drop?: unknown[],
    focus = this.focus(),
    inspected = this.inspect(drop),
    before?: Promise<void> | null,
  ): Promise<boolean> {
    this.dismiss()
    const turn = this.turn
    const selection = await inspected
    await before?.catch(() => {})
    if (turn !== this.turn || !this.active()) return true
    if (!selection) return false
    if (typeof selection === 'string' || 'failure' in selection) {
      this.say({
        kind: selection === 'folder' || selection === 'pasteAgain' ? selection : 'fileFailed',
      })
      return true
    }
    this.sendSelection(selection, !!drop, focus, false)
    return true
  }
  private sendSelection(selection: FileSelection, drop: boolean, focus: number, changed: boolean) {
    const { offer, source } = selection
    const turn = this.turn
    this.link().cancel()
    const open = () => {
      if (turn !== this.turn || !this.active()) return
      this.turn++
      this.asking = false
      this.link().offerFiles(offer, !drop, (id) => {
        this.batch = { id, offer, source, accepted: true, focus, drop }
        if (!drop && this.focus() === focus) this.aim(id)
        this.progress()
      })
    }
    if (changed || offer.total > ASK_FILE_BYTES) {
      this.asking = true
      this.say({
        kind: 'confirmFiles',
        count: offer.count,
        total: offer.total,
        accept: open,
        cancel: () => {
          if (this.turn === turn) this.dismiss()
        },
      })
    } else open()
  }
  /** Keep the same wire offer but retire the previous canvas's callbacks. */
  rebindOffer(): void {
    const batch = this.batch
    if (batch && !batch.accepted) this.offered(batch.offer, batch.id)
  }
  offered(offer: FileOffer, id: number): void {
    this.turn++
    const batch = (this.batch = { id, offer, accepted: false, focus: this.focus() } as Pending)
    this.say({
      kind: 'files',
      count: offer.count,
      total: offer.total,
      accept: () => {
        if (batch !== this.batch || !this.active() || batch.accepted) return
        batch.accepted = true
        batch.stamp = this.sequence?.().catch(() => null)
        this.progress()
        this.link().wantFiles(id)
      },
      cancel: () => this.stop(batch),
    })
  }
  want(): void {
    // An upload starts only with the host's grant on the control stream.
  }
  private stop(batch: Pending): void {
    if (this.batch === batch && !batch.handedOff) this.link().cancel()
  }
  private progress(): void {
    const batch = this.batch
    if (batch) this.say({ kind: 'fileProgress', cancel: () => this.stop(batch) })
  }
  status({ id, token, status, failure, savedCount }: FileStatus): void {
    if (!this.active()) return
    if (!id && (status === 'folder' || status === 'failed')) {
      if (this.batch && !this.batch.accepted) this.batch = undefined
      return this.say({ kind: status === 'folder' ? 'folder' : 'unsupportedFiles' })
    }
    const batch = this.batch
    if (!batch || id !== batch.id || !batch.accepted) return
    if (status === 'ready') {
      if (batch.token || !grantToken(token)) return
      batch.token = token
      void this.run(batch, token)
      return
    }
    this.link().filesDone(id)
    if (batch.source && batch.token) {
      void this.call({
        op: 'settle',
        token: batch.token,
        failure,
        savedCount: batch.drop && status === 'failed' ? savedCount : undefined,
        success: status === 'done' || status === 'stored' || status === 'dropped',
      }).catch(() => {})
      batch.token = undefined
    }
    if (status === 'done' || status === 'stored') this.synced()
    if (status === 'dropped') {
      this.say({
        kind: 'dropped',
        show: () => {
          if (this.active() && this.batch === batch)
            this.action({ type: 'clipboard.files', id, action: 'show' })
        },
      })
      return
    }
    this.batch = undefined
    this.say(
      status === 'stored'
        ? { kind: 'fileStored' }
        : status === 'failed'
          ? { kind: 'fileFailed', failure }
          : null,
    )
  }
  private async run(batch: Pending, token: string): Promise<void> {
    const { offer, source, id } = batch
    let waiting = false
    const progress: FileProgress = (failure) => {
      if (this.batch !== batch || !this.active()) return
      waiting = !!failure
      if (!failure) return this.progress()
      this.say({
        kind: 'fileRetry',
        failure,
        cancel: () => this.stop(batch),
        retry: () => {
          if (!waiting || this.batch !== batch || !this.active() || batch.handedOff) return
          waiting = false
          this.progress()
          void this.call({ op: 'retry', token })
            .catch(() => null)
            .then((response) => {
              if (response !== 'done' && this.batch === batch && batch.token === token)
                progress(failure)
            })
        },
      })
    }
    const expected = batch.stamp ? await batch.stamp : undefined
    if (this.batch !== batch || !this.active()) return
    const result = await this.call(
      {
        op: 'transfer',
        expected,
        hostId: this.hostId,
        offer,
        source,
        drop: batch.drop,
        token,
      },
      undefined,
      progress,
    ).catch(() => null)
    waiting = false
    if (this.batch !== batch || !this.active()) {
      // Cancellation may have crossed the last upload acknowledgement.
      if (source && result === 'done')
        await this.call({ op: 'settle', token, success: false }).catch(() => {})
      return
    }
    if (result !== 'done' && result !== 'downloaded') {
      if (
        !source &&
        result &&
        typeof result === 'object' &&
        'failure' in result &&
        result.failure === 'changed'
      ) {
        this.say({ kind: 'fileFailed', failure: 'changed' })
        this.action({ type: 'clipboard.files', id, action: 'refresh' })
        return
      }
      this.link().cancel()
      if (result === 'cancelled') return
      if (result && typeof result === 'object' && 'failure' in result) {
        if (result.updated)
          return this.sendSelection(result.updated, !!batch.drop, batch.focus, true)
        return this.say({ kind: 'fileFailed', failure: result.failure })
      }
      this.say({ kind: 'fileFailed' })
      return
    }
    if (source) {
      batch.handedOff = true
      this.say({ kind: 'fileProgress' })
    } else this.link().filesDone(id)
    this.action({
      type: 'clipboard.files',
      id,
      action: batch.focus === this.focus() ? 'done' : 'store',
    })
    if (!source) {
      if (result === 'done') this.synced()
      this.batch = undefined
      this.say(result === 'downloaded' ? { kind: 'downloaded' } : null)
    }
  }
  cancel(id: number): void {
    if (this.batch?.id !== id) return
    const { token, handedOff } = this.batch
    this.batch = undefined
    if (token)
      void this.call(
        handedOff ? { op: 'settle', token, success: null } : { op: 'cancel', token },
      ).catch(() => {})
    this.say(null)
  }
  dismiss(): void {
    this.turn++
    if (this.batch) this.batch.focus = -1
    if (!this.asking) return
    this.asking = false
    this.say(null)
  }
  reset(): void {
    this.dismiss()
    if (this.batch) this.cancel(this.batch.id)
  }
}
