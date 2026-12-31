// The clipboard's text between this device and the computer whose screen it shows and controls.

import { ViewerFiles, type FileNotice } from './remote-desktop-viewer-files'
import type { FileAction, FileStatus } from './remote-desktop-files'
import { ClipPace, ClipTransfer, MAX_IMAGE_BYTES } from './remote-desktop-clip'
import type { ClipEvent, ClipWrite } from './remote-desktop-clip-lane'
import type { RemoteDesktopInputEvent } from './remote-desktop'
import {
  ClipboardAssembler,
  clipboardParts,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  typedText,
  writesNewest,
  type ClipboardText,
  type RemoteDesktopClipboardPart,
  type RemoteDesktopOwnClipboard,
} from './remote-desktop-clipboard'

/** What the viewer has to say about it: a text too long, or one a browser lets nobody write yet. */
export type ClipboardNotice =
  | FileNotice
  | { kind: 'long' | 'large' | 'stored' }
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
  private link?: ClipTransfer
  private laneId?: string
  private readonly pace = new ClipPace()
  private focus = 0
  private reading = 0
  private offered?: number
  private progressTimer?: ReturnType<typeof setTimeout>
  private percent = 0
  private shown = false

  get connected(): boolean {
    return !!this.link
  }
  picture(bytes: number): void {
    this.pace.picture(bytes)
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
        )
      }
      this.link = new ClipTransfer({
        files: this.files,
        pace: this.pace,
        aim: this.deps.aim,
        active: this.deps.active,
        waitForReceipt: true,
        offered: () => {
          this.files?.dismiss()
          this.reading++
        },
        write: async (bytes) => write(event.viewerId, bytes),
        progress: (part) => this.progress(part),
        large: () => this.deps.say({ kind: 'large' }),
        failed: () => this.disconnect(),
        image: async (bytes) => {
          this.progress(null)
          const turn = ++this.writes
          const put = async () => {
            if (turn !== this.writes || !this.deps.own.writeImage) return
            try {
              await this.deps.own.writeImage(bytes)
              if (turn === this.writes) {
                this.both = null
                this.deps.say(null)
              }
            } catch {
              if (turn === this.writes) this.deps.say({ kind: 'imageBlocked', retry: put })
            }
          }
          this.writing = put()
          await this.writing
        },
      })
    } else if (this.laneId === event.viewerId) {
      if (event.open === false) this.disconnect()
      else if (event.data) this.link?.read(event.data)
    }
  }
  private disconnect(): void {
    if (this.link) this.deps.say(null)
    this.files?.reset()
    this.files = undefined
    this.link?.close()
    this.link = undefined
    this.laneId = undefined
    this.offered = undefined
    this.reading++
    this.writes++
  }
  imageStatus(status: 'large' | 'stored' | 'pasted', id?: number): void {
    if (status === 'large') this.deps.say({ kind: 'large' })
    else if (id !== undefined && id === this.offered) {
      this.link?.receipt(id)
      this.offered = undefined
      this.progress(null)
      if (status === 'stored') this.deps.say({ kind: 'stored' })
    }
  }
  private progress(part: number | null): void {
    if (part === null) {
      clearTimeout(this.progressTimer)
      this.progressTimer = undefined
      if (this.shown) this.deps.say(null)
      this.shown = false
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

  get inputTarget(): number {
    return this.focus
  }
  async pasteImage(
    blob: { size: number; arrayBuffer(): Promise<ArrayBuffer> },
    focus = this.focus,
  ): Promise<void> {
    const link = this.link
    if (!link) return
    this.files?.dismiss()
    const turn = ++this.reading
    if ((await this.held()).kind !== 'none' || turn !== this.reading) return
    if (blob.size > MAX_IMAGE_BYTES) return this.deps.say({ kind: 'large' })
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (turn !== this.reading || link !== this.link) return
      this.offered = link.offer(bytes, focus === this.focus)
    } catch {
      // An item the browser withdrew is not available to share.
    }
  }
  private readonly assembler = new ClipboardAssembler()
  private nextId = 0
  /** The text both sides have, which does not go over again. */
  private both: string | null = null
  private writing: Promise<void> = Promise.resolve()
  private readonly writeNewest: (text: string) => Promise<void>
  private writes = 0
  private revision = 0

  get generation(): number {
    return this.revision
  }
  private pasting: Promise<void> | null = null

  constructor(private readonly deps: ViewerClipboardDeps) {
    this.writeNewest = writesNewest(async (text, signal) => deps.own.write(text, signal))
  }

  /** A new connection, whose computer may hold something else by now. */
  reset(): void {
    this.disconnect()
    this.both = null
  }

  /** Stop pending reads and let the next display start its own queue. */
  cancelInput(): void {
    this.files?.reset()
    this.link?.cancel()
    this.reading++
    this.offered = undefined
    this.revision++
    this.pasting = null
  }

  /** What was pasted and is not on its way yet. Input that follows it has to wait for it. */
  get pending(): Promise<void> | null {
    return this.pasting
  }

  /** The user pasted `text`. The computer gets it on its clipboard and pastes it, if it `shares`. */
  async paste(text: string, shares: boolean): Promise<void> {
    this.files?.dismiss()
    this.link?.cancel()
    this.reading++
    const generation = this.generation
    const before = this.pasting
    const pasting = (async () => {
      await before
      if (generation === this.generation) await this.pasteNow(text, shares, generation)
    })()
    this.pasting = pasting
    await pasting
    if (this.pasting === pasting) this.pasting = null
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
