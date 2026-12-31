// The clipboard's text between this computer and the device that controls it.

import { PortRequestError } from '@shared/port-rpc'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import workerPath from './clipboard-worker?modulePath'
import { ClipPace, ClipTransfer, imageInfo, MAX_IMAGE_BYTES } from '@shared/remote-desktop-clip'
import type { ViewerRecord } from './host-viewer'
import type { DataLaneOutputSink } from './lane-port'
import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'
import {
  ClipboardAssembler,
  clipboardParts,
  mayCopy,
  REMOTE_DESKTOP_CLIPBOARD_CHARS,
  clipboardWriter,
  type ClipboardText,
  type RemoteDesktopClipboardPart,
  type RemoteDesktopOwnClipboard,
} from '@shared/remote-desktop-clipboard'
import { readOpenText, writeOpenText, type TextClipboard } from '../clipboard-text'
import type { SafeIpcHandle } from '../native-plugins/ipc'

/** When to look after a click or a shortcut: an app may take a moment to copy. */
const LOOKS_AFTER_MS = [100, 300, 700, 1_500]
/**
 * How long an app that is told to paste has the clipboard to itself. On Windows only one at a time
 * can open it, and an app that is turned away pastes nothing.
 */
export const PASTE_MS = 200

// The host and every viewer window may refer to the same native clipboard.
const systemWrites = new WeakMap<TextClipboard, Promise<void>>()
async function writeInOrder(clipboard: TextClipboard, write: () => Promise<void>): Promise<void> {
  const previous = systemWrites.get(clipboard) ?? Promise.resolve()
  const next = previous.then(write, write)
  systemWrites.set(clipboard, next)
  try {
    await next
  } finally {
    if (systemWrites.get(clipboard) === next) systemWrites.delete(clipboard)
  }
}

export function pasteKey(platform: NodeJS.Platform): RemoteDesktopInputEvent {
  return {
    kind: 'key',
    code: 'KeyV',
    action: 'press',
    modifiers: [platform === 'darwin' ? 'meta' : 'ctrl'],
  }
}

/** This computer's clipboard. Lines end in a line feed on the way, and as Windows has them there. */
export function ownClipboard(
  clipboard: TextClipboard & Partial<Pick<Electron.Clipboard, 'read' | 'write'>>,
  platform: NodeJS.Platform = process.platform,
): RemoteDesktopOwnClipboard {
  const images: Partial<RemoteDesktopOwnClipboard> =
    clipboard.read && clipboard.write
      ? {
          async readImage() {
            if (
              !(await clipboard.has('image/png')) ||
              (await readOpenText(platform, clipboard)) !== ''
            )
              return null
            const item = (await clipboard.read!()).find((item) => item.types.includes('image/png'))
            if (!item) return null
            const blob = await item.getType('image/png')
            if ((await readOpenText(platform, clipboard)) !== '') return null
            return blob.size > MAX_IMAGE_BYTES ? 'large' : imageBytes(blob)
          },
          writeImage: (bytes, signal) =>
            writeInOrder(clipboard, async () => {
              if (signal?.aborted) return
              const info = imageInfo(bytes)
              if (!info || info === 'large') throw new Error('Invalid clipboard image')
              const { ClipboardItem, nativeImage } = await import('electron')
              const png =
                info.mime === 'image/png'
                  ? bytes
                  : await (
                      await import('../browser/png-encoder')
                    ).encodeNativeImageToPng(nativeImage.createFromBuffer(Buffer.from(bytes)))
              if (signal?.aborted) return
              await clipboard.write!([
                new ClipboardItem({
                  'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
                }),
              ])
            }),
        }
      : {}
  return {
    ...images,
    async read(): Promise<ClipboardText> {
      const held = await readOpenText(platform, clipboard)
      if (held === null) return { kind: 'private' }
      const text = held.replaceAll('\r\n', '\n')
      if (!text) return { kind: 'none' }
      return text.length > REMOTE_DESKTOP_CLIPBOARD_CHARS
        ? { kind: 'long' }
        : { kind: 'text', text }
    },
    async write(text, signal) {
      const plain = text.replaceAll('\r\n', '\n')
      const own = platform === 'win32' ? plain.replaceAll('\n', '\r\n') : plain
      await writeInOrder(clipboard, () => writeOpenText(platform, clipboard, own, signal))
    },
  }
}

/** Lets the app's own pages use the same, which have to pass a text that fits. */
export function registerPageClipboardIpc(handle: SafeIpcHandle, clipboard: TextClipboard): void {
  const own = ownClipboard(clipboard)
  const write = clipboardWriter(own)
  handle('remote-desktop:read-clipboard', 0, () => own.read())
  handle('remote-desktop:write-clipboard', 1, async (_, text) => {
    if (text instanceof Uint8Array && own.writeImage) return write(text)
    if (typeof text !== 'string' || text.length > REMOTE_DESKTOP_CLIPBOARD_CHARS) {
      throw new Error('Not a text for the clipboard')
    }
    await write(text)
  })
}

/** The device that controls this computer. */
export interface HostClip {
  link: ClipTransfer
  aim(id: number): void
  blur(): void
  start(): void
  close(): void
  picture(bytes: number): void
}
export interface ClipboardPeer {
  clip?(): HostClip | undefined
  readonly viewerId: string
  send(
    message:
      | RemoteDesktopClipboardPart
      | { type: 'clipboard.long' }
      | { type: 'clipboard.image'; status: 'large' | 'stored' | 'pasted'; id?: number },
  ): void
}

/** A text that came from it whole. */
export interface CameText {
  text: string
  paste: boolean
  /** Aborted once a newer one came. One to be pasted has none: that is not to be left out. */
  signal?: AbortSignal
}

/** Shares the clipboard with one device at a time, and only looks at it after that one's input. */
export class ClipboardShare {
  private peer: ClipboardPeer | null = null
  private assembler = new ClipboardAssembler()
  /** What the clipboard held when last looked at, which is not sent again. */
  private known: ClipboardText = { kind: 'none' }
  private looks: NodeJS.Timeout[] = []
  private nextId = 0
  private writes = 0
  /** Ends the writing of the text that came last, unless it is to be pasted. */
  private newest: AbortController | null = null
  private reads = 0
  /** The latest look that has an answer. */
  private answered = 0
  private writing: Promise<void> | null = null
  private pasteUntil = 0
  private focus = 0
  private imageKey = ''
  private imageTurn = 0
  private tail = Promise.resolve()
  /** Serialize both formats through the paste itself, not just the native write. */
  enqueue(task: () => Promise<void>): Promise<void> {
    const work = this.tail.then(task)
    this.tail = work.catch(() => {})
    return work
  }
  get images(): boolean {
    return !!(this.clipboard.readImage && this.clipboard.writeImage)
  }

  attach(
    viewer: ViewerRecord,
    version: unknown,
    sink: DataLaneOutputSink,
    onData: (listen: (data: Uint8Array) => void) => void,
    enabled: () => boolean,
    paste: (current: () => boolean) => Promise<void>,
  ): HostClip {
    if (
      !this.images ||
      version !== 1 ||
      !viewer.clipboard ||
      !viewer.dataLaneControl ||
      viewer.dataLaneVideo?.controlId !== viewer.dataLaneControl.id ||
      viewer.clip
    )
      throw new PortRequestError({ code: 'forbidden', message: 'Invalid clipboard stream' })
    const pace = viewer.caller.via === 'relay' ? new ClipPace() : undefined
    let target: { id: number; focus: number; input: ViewerRecord['inputTarget'] } | undefined
    let started = false
    const active = () =>
      started &&
      viewer.clip === clip &&
      this.peer?.viewerId === viewer.viewerId &&
      !viewer.closing &&
      viewer.mode === 'control' &&
      !viewer.paused &&
      enabled()
    const link = new ClipTransfer({
      active,
      pace,
      write: async (bytes) => sink.write(bytes),
      failed: () => clip.close(),
      large: () => this.peer?.send({ type: 'clipboard.image', status: 'large' }),
      image: (bytes, offer) =>
        this.enqueue(async () => {
          await this.free()
          if (!offer.current()) return
          const check = ++this.imageTurn
          const writes = ++this.writes
          const writing = this.clipboard.writeImage!(bytes, offer.signal)
          this.writing = writing
          try {
            await writing
          } finally {
            if (this.writing === writing) this.writing = null
          }
          if (!offer.current()) return
          this.known = { kind: 'none' }
          this.imageKey = fingerprint(bytes)
          // Snapshot the OS representation immediately, before another copy can become the baseline.
          if (check === this.imageTurn)
            void this.clipboard.readImage!()
              .then((own) => {
                if (check === this.imageTurn && writes === this.writes && own instanceof Uint8Array)
                  this.imageKey = fingerprint(own)
              })
              .catch(() => {})
          const current = () =>
            offer.current() &&
            target?.id === offer.id &&
            target.focus === this.focus &&
            target.input === viewer.inputTarget
          const pressing = offer.paste && current()
          if (pressing) {
            await paste(current)
            this.leaveForPaste()
          }
          if (offer.current())
            this.peer?.send({
              type: 'clipboard.image',
              id: offer.id,
              status: offer.paste && current() ? 'pasted' : 'stored',
            })
          if (pressing) await this.free()
        }),
    })
    const clip: HostClip = {
      link,
      blur: () => {
        target = undefined
      },
      aim: (id) => {
        target = { id, focus: this.focus, input: viewer.inputTarget }
      },
      picture: (bytes) => pace?.picture(bytes),
      start: () => {
        started = true
        if (active() && this.peer) void this.look(this.peer, false)
      },
      close: () => {
        if (viewer.clip !== clip) return
        viewer.clip = undefined
        link.close()
        sink.close()
      },
    }
    viewer.clip = clip
    onData((bytes) => link.read(bytes))
    return clip
  }

  constructor(
    private readonly clipboard: RemoteDesktopOwnClipboard,
    private readonly warn: (message: string) => void,
  ) {}

  followViewer(
    viewer: ViewerRecord | undefined,
    send: (viewer: ViewerRecord, message: Parameters<ClipboardPeer['send']>[0]) => void,
  ): void {
    this.follow(
      viewer?.clipboard && viewer.dataLaneControl && !viewer.paused
        ? {
            viewerId: viewer.viewerId,
            clip: () => viewer.clip,
            send: (message) => send(viewer, message),
          }
        : null,
    )
  }

  /** Goes on with another device, or with none. What was copied before that stays here. */
  follow(peer: ClipboardPeer | null): void {
    if (peer?.viewerId === this.peer?.viewerId) return
    this.peer?.clip?.()?.link.cancel()
    this.imageTurn++
    this.peer = peer
    this.assembler = new ClipboardAssembler()
    this.stopLooking()
    if (peer) void this.look(peer, false)
  }

  /** Never finish a paste with pieces from another screen or control stream. */
  cancelInput(): void {
    this.peer?.clip?.()?.blur()
    this.peer?.clip?.()?.link.cancel()
    this.imageTurn++
    this.assembler = new ClipboardAssembler()
    this.newest?.abort()
  }

  /** The device clicked or typed: something may be copied now. */
  noteInput(event: RemoteDesktopInputEvent): void {
    const peer = this.peer
    if (
      (event.kind === 'key' && event.action !== 'up') ||
      event.kind === 'text' ||
      (event.kind === 'mouseButton' && event.action !== 'up')
    )
      this.focus++
    if (mayPaste(event)) this.leaveForPaste()
    if (!peer || !mayCopy(event)) return
    this.imageTurn++
    this.stopLooking()
    this.looks = LOOKS_AFTER_MS.map((ms) =>
      setTimeout(() => void this.look(peer, true), ms).unref(),
    )
  }

  /**
   * Takes a part as it comes, and gives the text once it is complete. What came before it and still
   * waits, or is being written, makes way.
   */
  receive(part: RemoteDesktopClipboardPart): CameText | null {
    const text = this.assembler.push(part)
    if (text === null) return null
    this.peer?.clip?.()?.link.cancel()
    this.newest?.abort()
    this.newest = part.paste ? null : new AbortController()
    return { text, paste: part.paste === true, signal: this.newest?.signal }
  }

  /** Puts a text that came on the clipboard, one at a time, and says whether it is there now. */
  async keep({ text, signal }: CameText): Promise<boolean> {
    if (signal?.aborted) return false
    let kept = true
    this.writes += 1
    const writing = this.clipboard.write(text, signal).then(
      () => {
        this.known = { kind: 'text', text }
        this.imageKey = ''
        this.leaveForPaste()
      },
      (error: unknown) => {
        kept = false
        if (signal?.aborted) return
        this.warn(`Could not write the clipboard: ${(error as Error).message}`)
      },
    )
    this.writing = writing
    await writing
    if (this.writing === writing) this.writing = null
    return kept
  }

  private leaveForPaste(): void {
    this.pasteUntil = Date.now() + PASTE_MS
  }

  /** Waits until nothing is being written and no app is to paste. */
  private async free(): Promise<void> {
    for (;;) {
      if (this.writing) await this.writing
      const left = this.pasteUntil - Date.now()
      if (left <= 0) return
      await new Promise((resolve) => setTimeout(resolve, left))
    }
  }

  private stopLooking(): void {
    for (const look of this.looks) clearTimeout(look)
    this.looks = []
  }

  private async look(peer: ClipboardPeer, send: boolean): Promise<void> {
    let now: ClipboardText
    let writes: number
    let turn: number
    const baseline = this.imageTurn
    try {
      await this.free()
      if (!send && baseline !== this.imageTurn) return
      writes = this.writes
      turn = ++this.reads
      now = await this.clipboard.read()
    } catch (error) {
      this.warn(`Could not read the clipboard: ${(error as Error).message}`)
      return
    }
    // What was read may be from before a text that came meanwhile.
    if (this.peer !== peer || this.writes !== writes || (!send && baseline !== this.imageTurn))
      return
    // Nor is it sent after what a later look found.
    if (turn < this.answered) return
    this.answered = turn
    const before = this.known
    const clip = peer.clip?.()
    const check = ++this.imageTurn
    if (now.kind === 'none' && clip && this.clipboard.readImage) {
      const bytes = await this.clipboard.readImage().catch(() => undefined)
      if (bytes === undefined) return
      if (
        check !== this.imageTurn ||
        this.peer !== peer ||
        peer.clip?.() !== clip ||
        this.writes !== writes
      )
        return
      this.known = now
      const key = bytes instanceof Uint8Array ? fingerprint(bytes) : (bytes ?? '')
      if (this.imageKey === key) return
      this.imageKey = key
      if (send && bytes) {
        if (bytes === 'large') peer.send({ type: 'clipboard.image', status: 'large' })
        else clip.link.offer(bytes)
      }
      return
    }
    this.known = now
    this.imageKey = ''
    if (send && now.kind === 'text' && textOf(before) !== now.text) clip?.link.cancel()
    if (!send || (now.kind === before.kind && textOf(now) === textOf(before))) return
    if (now.kind === 'long') peer.send({ type: 'clipboard.long' })
    if (now.kind !== 'text') return
    for (const part of clipboardParts(this.nextId++, now.text)) peer.send(part)
  }
}

const mayPaste = (event: RemoteDesktopInputEvent): boolean =>
  event.kind === 'key' &&
  event.action !== 'up' &&
  (event.code === 'KeyV' || event.code === 'Insert')

const textOf = (held: ClipboardText): string | null => (held.kind === 'text' ? held.text : null)

const keys = new WeakMap<Uint8Array, string>()
const fingerprint = (bytes: Uint8Array): string =>
  keys.get(bytes) ?? createHash('sha256').update(bytes).digest('hex')

async function imageBytes(blob: Blob): Promise<Uint8Array> {
  if (blob.size < 1024 * 1024) return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath || new URL('./clipboard-worker.ts', import.meta.url), {
      workerData: blob,
    })
    worker.once('message', ({ bytes, key }: { bytes: Uint8Array; key: string }) => {
      keys.set(bytes, key)
      resolve(bytes)
    })
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('Could not read clipboard image')))
  })
}
