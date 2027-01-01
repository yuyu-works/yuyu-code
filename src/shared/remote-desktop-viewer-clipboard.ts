// The clipboard's text between this device and the computer whose screen it shows and controls.

import { ViewerFiles, type FileNotice } from './remote-desktop-viewer-files'
import type { FileAction, FileStatus } from './remote-desktop-files'
import { type IncomingClip, ClipPace, ClipTransfer, MAX_IMAGE_BYTES } from './remote-desktop-clip'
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

export class ViewerClipboard {
  private files?: ViewerFiles
  get filesConnected(): boolean {
    return !!this.files && this.connected
  }
  async pasteFiles(drop?: unknown[]): Promise<boolean> {
    return (await this.files?.paste(drop)) ?? false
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
  private offered?: number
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
    if (
      event.kind === 'text' ||
      ((event.kind === 'key' || event.kind === 'mouseButton') && event.action !== 'up')
    )
      this.focus++
  }
  lane(event: ClipEvent, write: ClipWrite): void {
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
          (id) => this.deps.aim?.(id),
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
          if (this.offeredFocus === this.focus) this.deps.aim?.(id)
        },
        active: this.deps.active,
        waitForReceipt: true,
        offered: () => {
          this.files?.dismiss()
          this.reading++
        },
        write: (bytes) => write(event.viewerId, bytes),
        progress: (part) => this.progress(part),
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
    this.offered = undefined
    this.reading++
    this.writes++
    this.pace = new ClipPace()
    link?.close()
    files?.reset()
    if (link) this.deps.say(null)
  }
  imageStatus(status: 'large' | 'stored' | 'pasted', id?: number): void {
    if (status === 'large') this.deps.say({ kind: 'large' })
    else if (id !== undefined && id === this.offered) {
      this.both = null
      this.link?.receipt(id)
      if (status === 'stored') this.deps.say({ kind: 'stored' })
    }
  }
  private progress(part: number | null): void {
    if (part === null) {
      clearTimeout(this.progressTimer)
      this.progressTimer = undefined
      const shown = this.shown
      this.shown = false
      this.offered = undefined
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

  async pasteImage(
    blob: { size: number; arrayBuffer(): Promise<ArrayBuffer> },
    focus = this.focus,
  ): Promise<void> {
    const link = this.link
    if (!link) {
      if (this.supportsImages) this.deps.say({ kind: 'imageUnavailable' })
      return
    }
    // A receipt can arrive while the browser is still reading a repeated paste.
    const previous = this.offeredFocus === this.focus ? link.sending : undefined
    this.files?.dismiss()
    const turn = ++this.reading
    const desktop = !!this.deps.own.files
    try {
      // A desktop paste already supplied the image. Only check for private marks.
      const held = desktop ? await this.deps.own.read('image') : await this.held()
      if (turn !== this.reading || held.kind === 'private') return
      if (!desktop && held.kind !== 'none') return
      if (blob.size > MAX_IMAGE_BYTES) return this.deps.say({ kind: 'large' })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (turn !== this.reading || link !== this.link) return
      if (previous?.length === bytes.length && sameImage(previous, bytes)) return
      this.offeredFocus = focus
      this.offered = link.offer(bytes, focus === this.focus)
    } catch {
      if (desktop && turn === this.reading) this.deps.say({ kind: 'imageUnavailable' })
    }
  }
  private readonly assembler = new ClipboardAssembler()
  private nextId = 0
  /** The text both sides have, which does not go over again. */
  private both: string | null = null
  private writing: Promise<void> = Promise.resolve()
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
    this.both = null
  }

  /** Whoever controls the computer next may copy something else there. */
  forgetCopies(): void {
    this.both = null
  }

  /** Stop pending reads and let the next display start its own queue. */
  cancelInput(all = false): void {
    this.reading++
    this.offered = undefined
    this.revision++
    this.pasting = null
    this.files?.dismiss()
    if (all || this.link?.sending) this.link?.cancel()
  }

  /** What was pasted and is not on its way yet. Input that follows it has to wait for it. */
  get pending(): Promise<void> | null {
    return this.pasting
  }

  /** The user pasted `text`. The computer gets it on its clipboard and pastes it, if it `shares`. */
  async paste(text: string, shares: boolean, eventFiles?: File[], image?: Blob): Promise<void> {
    const generation = this.generation
    const focus = this.focus
    if (text) {
      this.files?.dismiss()
      if (!this.files?.finishingDrop) this.link?.cancel()
      this.reading++
    }
    const before = this.pasting
    const files = eventFiles && this.files
    // Only a paste with no event items can use the system file list on its own.
    const inspected = eventFiles?.length ? files?.inspect(eventFiles, true) : files?.inspect()
    let sending: Promise<void> | undefined
    const pasting = (async () => {
      await before
      if (generation !== this.generation || (files && files !== this.files)) return
      if (files && (await files.paste(undefined, focus, inspected))) return
      if (generation !== this.generation) return
      if (text) await this.pasteNow(text, shares, generation)
      else if (image && shares) sending = this.pasteImage(image, focus)
    })()
    this.pasting = pasting
    try {
      await pasting
    } finally {
      if (this.pasting === pasting) this.pasting = null
    }
    // Only the file lookup holds the input queue, never the image transfer.
    await sending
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
    await this.writing
    if (generation !== this.generation) return
    const held = await this.held()
    if (generation !== this.generation) return
    if (held.kind === 'text' && held.text !== this.both) this.sendText(held.text, false)
  }

  /** Something was copied there. */
  async receive(part: RemoteDesktopClipboardPart): Promise<void> {
    const text = this.assembler.push(part)
    if (text === null) return
    this.files?.dismiss()
    this.link?.cancel()
    this.reading++
    this.both = text
    this.writing = this.write(text)
    await this.writing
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
    this.both = text
    for (const part of clipboardParts(this.nextId++, text, paste)) this.deps.send(part)
  }
}
