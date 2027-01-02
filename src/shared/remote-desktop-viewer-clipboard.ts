// The clipboard's text between this device and the computer whose screen it shows and controls.

import { ViewerFiles, type FileNotice } from './remote-desktop-viewer-files'
import type { FileAction, FileStatus } from './remote-desktop-files'
import {
  type IncomingClip,
  ClipPace,
  ClipTransfer,
  IMAGE_PASTE_WAIT_MS,
  MAX_IMAGE_BYTES,
} from './remote-desktop-clip'
import type { ClipEvent, ClipWrite } from './remote-desktop-clip-lane'
import { REMOTE_DESKTOP_VIDEO_HEADER_BYTES, type RemoteDesktopInputEvent } from './remote-desktop'
import {
  ClipboardAssembler,
  clipboardParts,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  typedText,
  clipboardWriter,
  type ClipboardText,
  type RemoteDesktopClipboardPart,
  type RemoteDesktopOwnClipboard,
} from './remote-desktop-clipboard'

/** What the viewer has to say about it: a text too long, or one a browser lets nobody write yet. */
export type ClipboardNotice =
  | FileNotice
  | { kind: 'long' | 'large' | 'stored' | 'imageUnavailable' | 'sharingOff' }
  | { kind: 'blocked'; text: string }
  | { kind: 'imageBlocked'; retry(): Promise<void> }
  | { kind: 'progress'; percent: number; cancel(): void }

/** Whether a text copied there can be written here now, after a wait, or not at all. */
export type RemoteCopyState = 'ready' | 'waiting' | 'gone'

export interface ViewerClipboardDeps {
  /** This device's; a page in a browser has nothing to read from it. */
  own: RemoteDesktopOwnClipboard
  hostId?: string | null
  fileAction?(message: FileAction): void
  active?(): boolean
  aim?(id: number): void
  send(part: RemoteDesktopClipboardPart): void
  type(event: RemoteDesktopInputEvent): void
  say(notice: ClipboardNotice | null): void
}

function sameImage(left: Uint8Array, right: Uint8Array): boolean {
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false
  return true
}

type Picture = Pick<Blob, 'size' | 'arrayBuffer'>

const isEnter = (event: RemoteDesktopInputEvent): boolean =>
  event.kind === 'key' &&
  event.action !== 'up' &&
  (event.code === 'Enter' || event.code === 'NumpadEnter')

/** Keep the local read bounded even if checking the file list or reading the blob stalls. */
class ImageRead {
  readonly stop = Promise.withResolvers<void>()
  readonly timer = setTimeout(() => {
    this.expired = true
    this.stop.resolve()
  }, 1_000)
  expired = false
  marked = false
  discarded = false
  waiting = false
  constructor(
    public before: Promise<void> | null,
    readonly focus: number,
  ) {}
  private cut = false

  allows(event: RemoteDesktopInputEvent): boolean {
    if ((event.kind === 'key' || event.kind === 'mouseButton') && event.action === 'up') return true
    if (this.discarded) return false
    if (this.marked) return true
    if (event.kind === 'mouseButton') {
      // Events after the click belong to a new draft.
      if (event.action !== 'up') this.marked = true
      return true
    }
    if (isEnter(event)) this.cut = true
    return !this.cut
  }
}

export class ViewerClipboard {
  private files?: ViewerFiles
  get filesConnected(): boolean {
    return !!this.files && this.connected
  }
  /** Files go behind a text that was pasted before them. */
  async pasteFiles(drop?: unknown[]): Promise<boolean> {
    return (await this.files?.paste(drop, undefined, undefined, this.pasting)) ?? false
  }
  fileStatus(message: FileStatus): void {
    this.files?.status(message)
  }
  rebindOffer(): void {
    this.files?.rebindOffer()
  }
  private link?: ClipTransfer
  private laneId?: string
  private pace = new ClipPace()
  private nextOfferId = -1
  private focus = 0
  private offeredFocus?: number
  private imageUntil = 0
  private away?: { stamp: number | null }
  windowFocus(focused: boolean): void {
    if (focused) this.away = undefined
    else if (!this.away) {
      this.away = { stamp: null }
      const away = this.away
      const start = performance.now()
      void this.deps.own.sequence?.().then(
        (n) => {
          if (performance.now() - start <= 100) away.stamp = n
        },
        () => {},
      )
    }
  }
  supportsImages = false
  private reading = 0
  private localImage?: ImageRead
  private progressTimer?: ReturnType<typeof setTimeout>
  private percent = 0
  private shown = false

  get connected(): boolean {
    return !!this.link
  }
  picture(bytes: number): void {
    this.pace.picture(bytes + REMOTE_DESKTOP_VIDEO_HEADER_BYTES)
  }
  noteInput(event: RemoteDesktopInputEvent): void {
    if (this.localImage && (event.kind === 'key' || event.kind === 'text')) return
    if (event.kind === 'mouseButton' && event.action !== 'up') {
      this.imageUntil = 0
      if (this.localImage) {
        this.localImage.stop.resolve()
        if (!this.localImage.waiting && !this.localImage.before) {
          this.localImage = undefined
          this.pasting = null
        }
      }
    }
    if (
      event.kind === 'text' ||
      ((event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up')
    )
      this.focus++
  }
  afterPaste(
    event: RemoteDesktopInputEvent,
    deliver: () => void | Promise<unknown>,
  ): void | Promise<unknown> {
    const send = () => {
      if (isEnter(event)) for (const texts of this.behind.values()) texts.cut = true
      // What follows a click goes to another place, whatever becomes of the pictures.
      else if (event.kind === 'mouseButton' && event.action !== 'up') this.missed()
      return deliver()
    }
    const pending = this.pasting
    if (!pending) return send()
    const image = this.localImage
    if (!image) return pending.then(send, send)
    if (event.kind === 'key' && event.action === 'up') {
      if (!image.waiting) return image.before ? image.before.then(send, send) : send()
    } else if (event.kind === 'key' || event.kind === 'text') image.waiting = true
    else if (event.kind !== 'mouseButton' || (!image.waiting && !image.before)) return send()
    const follow = () => {
      if (image.allows(event)) return send()
    }
    return pending.then(follow, follow)
  }
  lane(event: ClipEvent, write: ClipWrite): void {
    if (event.unsent !== undefined) return this.takeBack(event.unsent)
    if (event.open === true) {
      this.disconnect()
      this.laneId = event.viewerId
      if (event.files && this.deps.hostId && this.deps.own.files && this.deps.fileAction) {
        this.files = new ViewerFiles(
          this.deps.hostId,
          this.deps.own.files,
          () => this.link!,
          this.deps.say,
          this.deps.fileAction,
          () => this.focus,
          () => this.deps.active?.() ?? true,
          (id) => {
            if (this.localImage) this.localImage.marked = true
            this.deps.aim?.(id)
          },
          () => {
            this.both = null
          },
          this.deps.own.sequence,
        )
      }
      this.link = new ClipTransfer({
        files: this.files,
        pace: this.pace,
        nextId: () => (this.nextOfferId = (this.nextOfferId + 2) >>> 0),
        aim: (id) => {
          if (this.offeredFocus !== this.focus) return
          this.behind.set(id, { cut: false, ids: [] })
          this.deps.aim?.(id)
        },
        active: this.deps.active,
        waitForReceipt: true,
        offered: () => {
          this.files?.dismiss()
          this.reading++
        },
        write: (bytes) => write(event.viewerId, bytes),
        progress: (part) => {
          this.progress(part)
          // It ended, and no receipt says that it was pasted.
          if (part === null && !this.link?.sending && !this.receiving) this.missed()
        },
        large: () => this.deps.say({ kind: 'large' }),
        failed: () => this.disconnect(),
        sequence: this.deps.own.sequence
          ? () => (this.away ? Promise.resolve(this.away.stamp) : this.deps.own.sequence!())
          : undefined,
        image: (bytes, offer) => this.acceptImage(bytes, offer),
      })
    } else if (this.laneId === event.viewerId) {
      if (event.open === false) this.disconnect()
      else if (event.data) this.link?.read(event.data)
    }
  }
  private async acceptImage(bytes: Uint8Array, offer: IncomingClip): Promise<void> {
    this.progress(null)
    if (!offer.current() || !this.deps.own.writeImage) return
    const turn = ++this.writes
    const current = () => turn === this.writes && offer.current()
    const write = async (expected: number | null) => {
      await this.writeNewest({ bytes, expected, signal: offer.signal })
      if (current()) {
        this.both = null
        this.deps.say(null)
      }
    }
    if (offer.stamp !== null) {
      const pending = write(offer.stamp)
      this.writing = pending.catch(() => {})
      try {
        await pending
        return
      } catch {
        if (!current()) return
      }
    }
    // A newer copy or an unknown change number requires an explicit click.
    await new Promise<void>((resolve) => {
      let busy = false
      const retire = () => {
        if (turn === this.writes) this.deps.say(null)
        resolve()
      }
      offer.signal.addEventListener('abort', retire, { once: true })
      const retry = async () => {
        if (busy || !current()) return
        busy = true
        try {
          const pending = write(null)
          this.writing = pending.catch(() => {})
          await pending
          offer.signal.removeEventListener('abort', retire)
          resolve()
        } catch {
          busy = false
        }
      }
      this.deps.say({ kind: 'imageBlocked', retry })
    })
  }
  private disconnect(): void {
    const link = this.link
    const files = this.files
    this.files = undefined
    this.link = undefined
    this.laneId = undefined
    if (this.localImage) {
      // A replacement clipboard lane alone leaves the control generation intact.
      this.localImage.discarded = true
      this.localImage.stop.resolve()
      this.localImage = undefined
      this.pasting = null
    }
    this.reading++
    this.writes++
    this.pace = new ClipPace()
    link?.close()
    files?.reset()
    if (link) this.deps.say(null)
  }
  imageStatus(status: 'large' | 'stored' | 'pasted', id?: number): void {
    if (status === 'large') this.deps.say({ kind: 'large' })
    else if (id !== undefined && this.receipt(id, status === 'pasted')) {
      this.both = null
      if (status === 'stored') this.deps.say({ kind: 'stored' })
    }
  }
  private receipt(id: number, pasted: boolean): boolean {
    if (pasted) this.behind.delete(id)
    this.receiving = true
    try {
      return this.link?.receipt(id) ?? false
    } finally {
      this.receiving = false
      if (!pasted && this.behind.has(id)) this.missed()
    }
  }
  private progress(part: number | null): void {
    if (part === null) {
      clearTimeout(this.progressTimer)
      this.progressTimer = undefined
      const shown = this.shown
      this.shown = false
      if (shown) this.deps.say(null)
      return
    }
    const show = () => {
      this.shown = true
      this.deps.say({ kind: 'progress', percent: this.percent, cancel: () => this.link?.cancel() })
    }
    const percent = Math.floor(part * 100)
    if (this.progressTimer === undefined) this.progressTimer = setTimeout(show, 500)
    const changed = this.percent !== percent
    this.percent = percent
    if (this.shown && changed) show()
  }

  async pasteImage(blob: Picture): Promise<void> {
    if (!this.link) {
      if (this.supportsImages) this.deps.say({ kind: 'imageUnavailable' })
      return
    }
    return this.paste('', true, undefined, blob)
  }

  private async readImage(
    blob: Picture,
    focus: number,
    link: ClipTransfer,
    local: ImageRead,
  ): Promise<void> {
    // A receipt can arrive while the browser is still reading a repeated paste.
    const previous = link.sending
    const sameTarget = this.offeredFocus === this.focus
    this.files?.dismiss()
    const turn = ++this.reading
    const desktop = !!this.deps.own.files
    try {
      // A desktop paste already supplied the image. Only check for private marks.
      const held = desktop ? await this.deps.own.read('image') : await this.held()
      if (turn !== this.reading || local.expired || held.kind === 'private') return
      if (!desktop && held.kind !== 'none') return
      if (blob.size > MAX_IMAGE_BYTES) return this.deps.say({ kind: 'large' })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (turn !== this.reading || local.expired || link !== this.link) return
      const repeat = previous?.length === bytes.length && sameImage(previous, bytes)
      if (repeat && sameTarget) {
        local.marked = true
        return
      }
      this.offeredFocus = focus
      const paste = focus === this.focus
      this.imageUntil = paste ? performance.now() + IMAGE_PASTE_WAIT_MS : 0
      local.marked = link.offer(bytes, paste, !!previous && !repeat) !== undefined && paste
    } catch {
      if (desktop && turn === this.reading) this.deps.say({ kind: 'imageUnavailable' })
    }
  }
  private readonly assembler = new ClipboardAssembler()
  private nextId = 0
  /** The text both sides have, which does not go over again. */
  private both: string | null = null
  /** The latest texts sent, each with what `both` was before it. */
  private sent: { id: number; before: string | null }[] = []
  /**
   * The texts pasted after each picture that is not there yet. The computer leaves out what comes
   * after an Enter when the picture before it is missing.
   */
  private readonly behind = new Map<number, { cut: boolean; ids: number[] }>()
  private receiving = false
  private writing: Promise<void> = Promise.resolve()
  /** The latest text copied there while this page could not be operated. */
  private copy?: { text: string; stamp: Promise<number | null>; settling?: boolean }
  private readonly writeNewest: ReturnType<typeof clipboardWriter>
  private writes = 0
  private revision = 0

  get generation(): number {
    return this.revision
  }
  private pasting: Promise<void> | null = null

  constructor(private readonly deps: ViewerClipboardDeps) {
    this.writeNewest = clipboardWriter(deps.own)
  }

  /** A new connection, whose computer may hold something else by now. */
  reset(): void {
    this.supportsImages = false
    this.disconnect()
    this.forgetSharedText()
  }

  /** A remote copy we skipped can make the last shared text stale. */
  forgetSharedText(): void {
    this.copy = undefined
    this.both = null
    this.sent = []
    this.behind.clear()
  }

  /** A text did not get there: the computer still has what was shared before it. */
  private takeBack(id: number): void {
    const at = this.sent.findIndex((text) => text.id === id)
    if (at < 0) return
    const { before } = this.sent[at]!
    this.sent.splice(at, 1)
    const next = this.sent[at]
    if (next) next.before = before
    else this.both = before
  }

  /** The pictures on their way are not pasted, nor is what had to wait behind them. */
  private missed(): void {
    const lost = [...this.behind.values()].flatMap((texts) => texts.ids)
    this.behind.clear()
    for (const id of lost) this.takeBack(id)
  }

  /** Stop pending reads and let the next display start its own queue. */
  cancelInput(all = false): void {
    this.reading++
    this.localImage?.stop.resolve()
    this.localImage = undefined
    this.revision++
    this.pasting = null
    this.files?.dismiss()
    if (all) this.copy = undefined
    if (all || this.link?.sending) this.link?.cancel()
  }

  /** What was pasted and is not on its way yet. Input that follows it has to wait for it. */
  get pending(): Promise<void> | null {
    return this.pasting
  }

  /** The user pasted `text`. The computer gets it on its clipboard and pastes it, if it `shares`. */
  async paste(text: string, shares: boolean, eventFiles?: File[], image?: Picture): Promise<void> {
    const generation = this.generation
    const focus = this.focus
    const following = text && this.localImage?.focus === focus ? this.localImage : undefined
    const link = this.link
    if (following) following.waiting = true
    else if (text) {
      this.files?.dismiss()
      const sending = link?.sending && performance.now() < this.imageUntil
      if (!sending && !this.files?.finishingDrop) link?.cancel()
      this.reading++
    }
    const before = this.pasting
    const local = !text && image && shares && link ? new ImageRead(before, focus) : undefined
    this.localImage = local ?? following
    const files = eventFiles && this.files
    // Only a paste with no event items can use the system file list on its own.
    const inspected = eventFiles?.length ? files?.inspect(eventFiles, true) : files?.inspect()
    const work = (async () => {
      if (before || !local) await before?.catch(() => {})
      if (local) local.before = null
      if (local?.expired) return
      if (following && !following.allows({ kind: 'text', text })) return
      if (generation !== this.generation || (files && files !== this.files)) return
      if (files && (await files.paste(undefined, focus, inspected))) return
      if (generation !== this.generation || local?.expired) return
      if (text) await this.pasteNow(text, shares, generation)
      else if (image && local && link === this.link && link)
        await this.readImage(image, focus, link, local)
    })()
    // A click can end this read but cannot pass input queued on the previous paste.
    const stop = before ? local?.stop.promise.then(() => before) : local?.stop.promise
    const pasting = stop ? Promise.race([work, stop]) : work
    this.pasting = pasting
    try {
      await pasting
    } finally {
      clearTimeout(local?.timer)
      if (local?.expired) files?.dismiss()
      if (this.pasting === pasting) {
        this.pasting = null
        this.localImage = undefined
      }
    }
    // A click releases the keys immediately. The picture may still be stored.
    if (local && !local.expired && generation === this.generation) await work
  }

  private async pasteNow(text: string, shares: boolean, generation: number): Promise<void> {
    if (text.length > REMOTE_DESKTOP_CLIPBOARD_CHARS) {
      this.deps.say({ kind: 'long' })
      return
    }
    const share = shares && (await this.held()).kind !== 'private'
    if (generation !== this.generation) return
    if (share) {
      this.sendText(text, true)
    } else {
      for (const event of typedText(text)) this.deps.type(event)
    }
  }

  /** The user turns to the computer: what they copied here is there to be pasted from a menu. */
  async offer(): Promise<void> {
    const generation = this.generation
    if (this.localImage) await this.pasting?.catch(() => {})
    await this.writing
    if (generation !== this.generation) return
    const held = await this.held()
    if (generation !== this.generation) return
    if (held.kind === 'text' && held.text !== this.both) this.sendText(held.text, false)
  }

  get holdsCopy(): boolean {
    return !!this.copy && !this.copy.settling
  }

  /** Writes the text that waited for a picture, or drops it. */
  settleCopy(state: RemoteCopyState): void {
    const { copy } = this
    if (!copy || state === 'waiting') return
    if (state === 'gone') return void (this.copy = undefined)
    copy.settling = true
    this.writing = (async () => {
      const stamp = await copy.stamp
      const now = stamp === null ? null : await this.stampNow()
      if (this.copy !== copy) return
      this.copy = undefined
      // What was copied here while it waited is newer.
      if (stamp === now) await this.take(copy.text)
    })()
  }

  private async stampNow(): Promise<number | null> {
    return this.deps.own.sequence?.().catch(() => null) ?? null
  }

  /** Something was copied there. It waits while this page shows no picture of it yet. */
  async receive(part: RemoteDesktopClipboardPart, waits = false): Promise<void> {
    const text = this.assembler.push(part)
    if (text === null) return
    this.files?.dismiss()
    this.link?.cancel()
    this.reading++
    this.copy = undefined
    if (waits) {
      this.both = null
      this.sent = []
      this.copy = { text, stamp: this.writing.then(() => this.stampNow()) }
      return
    }
    this.writing = this.take(text)
    await this.writing
  }

  private take(text: string): Promise<void> {
    this.both = text
    this.sent = []
    return this.write(text)
  }

  async write(text: string): Promise<void> {
    const turn = ++this.writes
    let notice: ClipboardNotice | null = null
    try {
      await this.writeNewest(text)
    } catch {
      notice = { kind: 'blocked', text }
    }
    // A newer text has a notice of its own.
    if (turn === this.writes) this.deps.say(notice)
  }

  private async held(): Promise<ClipboardText> {
    try {
      return await this.deps.own.read()
    } catch {
      // It cannot be told, so it is taken for one that is to be kept.
      return { kind: 'private' }
    }
  }

  private sendText(text: string, paste: boolean): void {
    const id = this.nextId++
    this.sent = [...this.sent.slice(-15), { id, before: this.both }]
    this.both = text
    const last = [...this.behind.values()].at(-1)
    if (paste && last?.cut) last.ids.push(id)
    for (const part of clipboardParts(id, text, paste)) this.deps.send(part)
  }
}
