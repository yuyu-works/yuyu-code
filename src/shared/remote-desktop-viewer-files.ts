import {
  ASK_FILE_BYTES,
  grantToken,
  type FileAction,
  type FileOffer,
  type FileStatus,
  type PageFileCall,
} from './remote-desktop-files'
import type { ClipTransfer } from './remote-desktop-clip'

export type FileNotice =
  | { kind: 'files' | 'confirmFiles'; count: number; total: number; accept(): void; cancel(): void }
  | { kind: 'fileProgress'; cancel(): void }
  | { kind: 'dropped'; show(): void }
  | { kind: 'fileStored' | 'folder' | 'fileFailed' }

interface Pending {
  id: number
  offer: FileOffer
  source?: string
  token?: string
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
  ) {}
  async paste(drop?: unknown[]): Promise<boolean> {
    this.dismiss()
    const turn = this.turn
    const focus = this.focus()
    const selection = await this.call({ op: 'inspect', hostId: this.hostId }, drop).catch(
      () => 'failed' as const,
    )
    if (turn !== this.turn || !this.active()) return true
    if (!selection) return false
    if (typeof selection === 'string') {
      this.say({ kind: selection === 'folder' ? 'folder' : 'fileFailed' })
      return true
    }
    const { offer, source } = selection
    this.link().cancel()
    const open = () => {
      if (turn !== this.turn || !this.active()) return
      this.turn++
      this.asking = false
      this.link().offerFiles(offer, !drop, (id) => {
        this.batch = { id, offer, source, accepted: true, focus }
        this.progress()
      })
    }
    if (offer.total > ASK_FILE_BYTES) {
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
    return true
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
  status({ id, token, status }: FileStatus): void {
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
          ? { kind: 'fileFailed' }
          : null,
    )
  }
  private async run(batch: Pending, token: string): Promise<void> {
    const { offer, source, id } = batch
    const result = await this.call({
      op: 'transfer',
      hostId: this.hostId,
      offer,
      source,
      token,
    }).catch(() => null)
    if (this.batch !== batch || !this.active()) return
    if (result !== 'done') {
      this.link().cancel()
      this.say({ kind: 'fileFailed' })
      return
    }
    this.action({
      type: 'clipboard.files',
      id,
      action: batch.focus === this.focus() ? 'done' : 'store',
    })
    if (!source) {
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
