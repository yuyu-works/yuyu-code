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
  | { kind: 'fileProgress'; cancel(): void }
  | { kind: 'dropped'; show(): void }
  | { kind: 'fileRetry'; failure: 'connection_lost' | 'unreachable'; retry(): void; cancel(): void }
  | { kind: 'fileFailed'; failure?: RemoteTransferFailure }
  | { kind: 'fileStored' | 'folder' }

interface Pending {
  id: number
  offer: FileOffer
  source?: string
  token?: string
  drop?: boolean
  accepted: boolean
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
  ) {}
  get pasting(): boolean {
    return !!this.batch?.source && !this.batch.drop
  }
  async paste(drop?: unknown[], focus = this.focus()): Promise<boolean> {
    this.dismiss()
    const turn = this.turn
    const selection = await this.call({ op: 'inspect', hostId: this.hostId }, drop).catch(
      () => 'failed' as const,
    )
    if (turn !== this.turn || !this.active()) return true
    if (!selection) return false
    if (typeof selection === 'string' || 'failure' in selection) {
      this.say({ kind: selection === 'folder' ? 'folder' : 'fileFailed' })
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
        this.progress()
        this.link().wantFiles(id)
      },
      cancel: () => this.link().cancel(),
    })
  }
  want(): void {
    // An upload starts only with the host's grant on the control stream.
  }
  private progress(): void {
    this.say({ kind: 'fileProgress', cancel: () => this.link().cancel() })
  }
  status({ id, token, status, failure }: FileStatus): void {
    if (!this.active()) return
    if (status === 'folder') return this.say({ kind: 'folder' })
    const batch = this.batch
    if (!batch || id !== batch.id || !batch.accepted) return
    if (status === 'ready') {
      if (batch.token || !grantToken(token)) return
      batch.token = token
      void this.run(batch, token)
      return
    }
    if (batch.source && batch.token) {
      void this.call({
        op: 'settle',
        token: batch.token,
        failure,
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
        cancel: () => this.link().cancel(),
        retry: () => {
          if (!waiting || this.batch !== batch || !this.active()) return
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
    const result = await this.call(
      {
        op: 'transfer',
        hostId: this.hostId,
        offer,
        source,
        token,
      },
      undefined,
      progress,
    ).catch(() => null)
    waiting = false
    if (this.batch !== batch || !this.active()) return
    if (result !== 'done') {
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
    this.action({
      type: 'clipboard.files',
      id,
      action: batch.focus === this.focus() ? 'done' : 'store',
    })
    if (!source) {
      this.synced()
      this.batch = undefined
      this.say(null)
    }
  }
  cancel(id: number): void {
    if (this.batch?.id !== id) return
    const { token } = this.batch
    this.batch = undefined
    if (token) void this.call({ op: 'cancel', token }).catch(() => {})
    this.say(null)
  }
  dismiss(): void {
    this.turn++
    if (!this.asking) return
    this.asking = false
    this.say(null)
  }
  reset(): void {
    this.dismiss()
    if (this.batch) this.cancel(this.batch.id)
  }
}
