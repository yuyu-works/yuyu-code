import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'
import { IMAGE_PASTE_WAIT_MS } from '@shared/remote-desktop-clip'
import type { ViewerRecord } from './host-viewer'

// Snapshot only earlier writes. A later sync can itself be waiting for this image.
function beforeImage({ paste, late }: ViewerRecord['inputTarget']): Promise<unknown> | undefined {
  return paste && late && paste !== late ? Promise.all([paste, late]) : (paste ?? late)
}

/** A marker occupies the same place in input order as a text paste. The bytes arrive
 * independently, so waiting for them on the clipboard writer would block the write itself. */
export class ImagePaste {
  private readonly result = Promise.withResolvers<void>()
  private readonly deadline = performance.now() + IMAGE_PASTE_WAIT_MS
  private readonly timer = setTimeout(() => this.finish(false), IMAGE_PASTE_WAIT_MS)
  private settled = false
  private discarded = false
  private failed = false
  private declined = false
  private cut = false
  private waiting = false
  private focus?: number
  private previous?: ImagePaste
  private preceding?: Promise<void>
  private readonly placing = Promise.withResolvers<void>()
  placed = false
  /** An outcome that came before the picture had its place among the input. */
  private ended = false
  private before?: Promise<unknown>
  pressed = false

  constructor(
    private readonly input: ViewerRecord['inputTarget'],
    private readonly remove: () => void,
  ) {}

  /** Done once everything before the picture is, which a route switch may still hold. */
  get ready(): Promise<unknown> | undefined {
    return this.placed ? this.before : this.placing.promise.then(() => this.before)
  }

  attach(focus: () => number): void {
    if (this.settled) return
    this.placed = true
    const input = this.input
    this.previous = input.image
    if (this.previous?.declined) this.previous.finish(false)
    this.before = beforeImage(input)
    const first = input.paste
    this.preceding = first
    const aim = () => {
      if (this.preceding === first) this.preceding = undefined
      if (this.previous?.failed) this.failed = true
      this.previous = undefined
      this.focus = focus()
    }
    if (first)
      input.paste = first.then(() => {
        aim()
        return this.result.promise
      })
    else {
      aim()
      input.paste = this.result.promise
    }
    input.image = this
    const paste = input.paste
    void paste.then(() => {
      if (input.image === this) input.image = undefined
      if (input.paste === paste) input.paste = undefined
    })
    this.placing.resolve()
    if (this.ended) this.settle()
  }

  get pending(): boolean {
    return !this.settled && !this.declined && !this.ended
  }

  /** The picture itself still needs the writer. Only reserve it once the picture is done. */
  enqueueText(paste: boolean, enqueue: () => Promise<void>): Promise<void> {
    if (paste && this.declined && !this.waiting) {
      // An Enter after this text still has the missing picture before it.
      const run = () => (this.discarded ? undefined : enqueue())
      const work = this.preceding ? this.preceding.then(run) : enqueue()
      const over = () => {
        if (this.preceding === held) this.preceding = undefined
      }
      // A text that could not be pasted does not hold back what follows it.
      const held: Promise<void> = work.then(over, over)
      this.preceding = held
      return work
    }
    const before = this.input.paste
    if (!before) return enqueue()
    if (paste) this.waiting = true
    return before.then(() => {
      if (this.discarded || (paste && this.failed && this.cut)) return
      return enqueue()
    })
  }

  focused(input: ViewerRecord['inputTarget'], focus: number, settleMs: number): boolean {
    return (
      this.pending &&
      this.input === input &&
      this.focus === focus &&
      // Do not press paste if the timeout would release the caption while the app is still reading.
      performance.now() + settleMs < this.deadline
    )
  }

  finish(pasted: boolean, beforeAck = false): void {
    if (this.settled) return
    if (!pasted) this.failed = true
    // A rejected offer may precede even the first key allowed on the new route.
    if (beforeAck && !this.waiting) {
      this.declined = true
      return
    }
    // Keys queued behind it have yet to see how it went.
    if (this.placed || this.discarded) this.settle()
    else this.ended = true
  }

  private settle(): void {
    this.settled = true
    clearTimeout(this.timer)
    this.remove()
    this.placing.resolve()
    this.result.resolve()
  }

  discard(): void {
    this.discarded = true
    this.finish(false)
  }

  wait(event?: RemoteDesktopInputEvent): Promise<void> | undefined {
    // The paste modifier may already be down. Release it before a wheel can use it.
    if (event?.kind === 'key' && event.action === 'up')
      return this.waiting ? this.input.paste : this.preceding
    if (event?.kind === 'mouseButton') {
      // Once pasted it cannot be given up: what was typed behind it goes out before the click.
      if (event.action !== 'up' && !this.pressed) {
        this.previous?.wait(event)
        this.finish(false)
        if (!this.waiting && !this.preceding) this.failed = false
      }
      return this.waiting ? this.input.paste : this.preceding
    }
    if (event && event.kind !== 'key' && event.kind !== 'text') return
    // Once an Enter follows it, the rest has to stay behind that.
    if (this.declined && !this.waiting) {
      if (event?.kind !== 'key' || (event.code !== 'Enter' && event.code !== 'NumpadEnter'))
        return this.preceding
      this.finish(false)
    }
    this.waiting = true
    return this.input.paste ?? Promise.resolve()
  }

  allows(event?: RemoteDesktopInputEvent): boolean {
    // Losing just the clipboard lane does not release keys on the control lane.
    if ((event?.kind === 'key' || event?.kind === 'mouseButton') && event.action === 'up')
      return true
    if (this.discarded) return false
    if (event?.kind === 'mouseButton' && event.action !== 'up') this.failed = false
    if (!this.failed || !event || (event.kind !== 'key' && event.kind !== 'text')) return true
    if (event.kind === 'key') {
      if (event.code === 'Enter' || event.code === 'NumpadEnter') this.cut = true
    }
    return !this.cut
  }
}
