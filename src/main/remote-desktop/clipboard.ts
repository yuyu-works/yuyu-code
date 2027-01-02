// The clipboard's text between this computer and the device that controls it.

import {
  localClipboardFiles,
  UnsupportedFiles,
  HostClipboardFiles,
  type FileShelf,
} from './clipboard-files'
import type { FileStatus } from '@shared/remote-desktop-files'
import { convertToPng, localImage, readSystemPng } from './clipboard-png'
import { clipboardSequence } from './clipboard-sequence'
import { PortRequestError } from '@shared/port-rpc'
import {
  ClipPace,
  ClipTransfer,
  MAX_IMAGE_BYTES,
  type IncomingClip,
} from '@shared/remote-desktop-clip'
import type { ViewerRecord } from './host-viewer'
import { ImagePaste } from './image-paste'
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
/** Pictures that may wait for their contents at once. */
const MAX_PICTURES = 8

// The host and every viewer window may refer to the same native clipboard.
const systemWrites = new WeakMap<TextClipboard, Promise<void>>()
export async function writeInOrder(
  clipboard: TextClipboard,
  write: () => Promise<void>,
): Promise<void> {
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
  readPng = readSystemPng,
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
            const bytes = await readPng()
            if ((await readOpenText(platform, clipboard)) !== '') return null
            return bytes instanceof Uint8Array && bytes.length > MAX_IMAGE_BYTES ? 'large' : bytes
          },
          writeImage: (bytes, signal, expected, committed) =>
            writeInOrder(clipboard, async () => {
              if (signal?.aborted) return
              const info = localImage(bytes, platform)
              if (!info || info === 'large') throw new Error('Invalid clipboard image')
              const { ClipboardItem } = await import('electron')
              const png = info.mime === 'image/png' ? bytes : await convertToPng(bytes, signal)
              if (signal?.aborted) return
              if (expected != null && (await clipboardSequence()) !== expected)
                throw new Error('Clipboard changed')
              if (signal?.aborted) return
              await clipboard.write!([
                new ClipboardItem({
                  'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
                }),
              ])
              committed?.()
            }),
        }
      : {}
  return {
    ...images,
    sequence: clipboardSequence,
    async read(purpose): Promise<ClipboardText> {
      const held = await readOpenText(platform, clipboard)
      if (held === null) return { kind: 'private' }
      if (purpose === 'image') return { kind: 'none' }
      const text = held.replaceAll('\r\n', '\n')
      if (!text) return { kind: 'none' }
      try {
        if ((await localClipboardFiles(clipboard)).length) return { kind: 'none' }
      } catch (error) {
        if (error instanceof UnsupportedFiles) return { kind: 'none' }
        throw error
      }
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
  handle('remote-desktop:read-clipboard', 1, (_, purpose) =>
    own.read(purpose === 'image' ? purpose : undefined),
  )
  handle('remote-desktop:clipboard-sequence', 0, clipboardSequence)
  const pending = new Map<unknown, { token: string; stop: AbortController }>()
  handle('remote-desktop:write-clipboard', 1, async (caller, value) => {
    if (typeof value === 'string' && value.length <= REMOTE_DESKTOP_CLIPBOARD_CHARS)
      return write(value)
    if (!value || typeof value !== 'object') throw new Error('Invalid clipboard content')
    const window = caller.window
    const previous = pending.get(window)
    if ('cancel' in value) {
      if (previous && previous.token === value.cancel) previous.stop.abort()
      return
    }
    if (
      !('bytes' in value && 'token' in value && 'expected' in value) ||
      typeof value.token !== 'string' ||
      !value.token ||
      value.token.length > 64 ||
      !(value.bytes instanceof Uint8Array) ||
      (value.bytes.length > MAX_IMAGE_BYTES &&
        localImage(value.bytes, process.platform) === 'large') ||
      (value.expected !== null &&
        (typeof value.expected !== 'number' ||
          !Number.isSafeInteger(value.expected) ||
          value.expected < 0))
    )
      throw new Error('Invalid clipboard image')
    previous?.stop.abort()
    const item = { token: value.token, stop: new AbortController() }
    pending.set(window, item)
    const sender = (caller.event as Electron.IpcMainInvokeEvent | undefined)?.sender
    const cancel = () => item.stop.abort()
    sender?.once('destroyed', cancel)
    sender?.once('did-start-navigation', cancel)
    try {
      await write({ bytes: value.bytes, expected: value.expected, signal: item.stop.signal })
    } finally {
      sender?.removeListener('destroyed', cancel)
      sender?.removeListener('did-start-navigation', cancel)
      if (pending.get(window) === item) pending.delete(window)
    }
  })
}

/** The device that controls this computer. */
export interface HostClip {
  files?: HostClipboardFiles
  link: ClipTransfer
  /** Whether a picture still waits for its place among the input, or for its contents. */
  readonly placing?: boolean
  /** Notes what is on this clipboard as a text comes that is only taken later. */
  came?(part: RemoteDesktopClipboardPart): void
  aim(id: number): void
  blur(discard?: boolean): void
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
      | FileStatus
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
  /** The change number when a sync came. */
  stamp?: Promise<number | null>
}

/** A click or a shortcut that may copy, until its looks are over. */
interface Operation {
  /** The change number as it came. */
  at: Promise<number | null>
  /** The number to compare with: that of the earliest one whose looks it took over. */
  from: Promise<number | null>
  /** Its text went over, or its looks are over. */
  done?: boolean
}

/** Shares the clipboard with one device at a time, and only looks at it after that one's input. */
export class ClipboardShare {
  private peer: ClipboardPeer | null = null
  private assembler = new ClipboardAssembler()
  /** What the clipboard held when last looked at, which is not sent again. */
  private known: ClipboardText = { kind: 'none' }
  /** The change number that goes with it. Null when there is none to tell by. */
  private knownAt: Promise<number | null> = Promise.resolve(null)
  private looks: NodeJS.Timeout[] = []
  private operation?: Operation | undefined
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
  private lastChange?: Promise<number | null>
  /** The change number after the last write of our own. */
  private own?: Promise<number | null>
  /** The change number when a text came that a route switch holds back. */
  private readonly arrivals = new WeakMap<RemoteDesktopClipboardPart, Promise<number | null>>()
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
    paste: (current: () => boolean) => Promise<boolean>,
  ): HostClip {
    if (
      !this.images ||
      version !== 1 ||
      !viewer.clipboard ||
      !viewer.dataLaneControl ||
      viewer.dataLaneVideo?.controlId !== viewer.dataLaneControl.id
    )
      throw new PortRequestError({ code: 'forbidden', message: 'Invalid clipboard stream' })
    viewer.clip?.close()
    const pace = viewer.caller.via === 'relay' ? new ClipPace() : undefined
    let file: { id: number; focus: number; input: ViewerRecord['inputTarget'] } | undefined
    /** The picture that was offered last. Files have no place among the input. */
    let picture: number | undefined
    const images = new Map<number, ImagePaste>()
    /** Pictures that were over before the control lane said where they go. */
    const ended = new Set<number>()
    let started = false
    const active = () =>
      started &&
      viewer.clip === clip &&
      this.peer?.viewerId === viewer.viewerId &&
      !viewer.closing &&
      viewer.mode === 'control' &&
      !viewer.paused &&
      enabled()
    const deliver = (
      offer: Omit<IncomingClip, 'signal'>,
      write: (committed: () => void, expected: number) => Promise<void>,
      done: (pasted: boolean) => void,
    ) => {
      const run = async () => {
        await this.free()
        if (!offer.current()) return
        const expected = await this.unchanged(offer.stamp)
        if (expected === null) throw new Error('Clipboard changed')
        if (!offer.current()) return
        this.writes++
        let written: Promise<number | null> | undefined
        const writing = write(() => {
          // Record a committed write even when cancellation beats its reply.
          this.known = { kind: 'none' }
          this.lastChange = this.own = this.knownAt = written = this.sequence()
        }, expected)
        this.writing = writing
        try {
          await writing
        } finally {
          if (this.writing === writing) this.writing = null
        }
        if (!written) return
        const stamp = await written
        if (stamp === null || (await this.sequence()) !== stamp)
          throw new Error('Clipboard changed')
        // Its place may have come while it was being written.
        const image = images.get(offer.id)
        const current = () =>
          offer.current() &&
          (image
            ? image.focused(viewer.inputTarget, this.focus, PASTE_MS)
            : // A picture that nobody waits for any more is only stored.
              offer.id !== picture &&
              file?.id === offer.id &&
              file.focus === this.focus &&
              file.input === viewer.inputTarget)
        const pasted = offer.paste && current() && (await paste(current))
        if (image) image.pressed = pasted
        if (pasted) this.leaveForPaste()
        if (offer.current()) done(pasted)
        if (pasted) await this.free()
        image?.finish(pasted)
      }
      // Waiting for its place on the writer would block the text that goes before it.
      const ready = images.get(offer.id)?.ready
      return ready ? ready.then(() => this.enqueue(run)) : this.enqueue(run)
    }
    const files =
      viewer.dataLaneControl.files && sink.grant && this.clipboard.shelf
        ? new HostClipboardFiles(this.clipboard.shelf, {
            active,
            grant: sink.grant,
            status: (status) => this.peer?.send(status),
            sequence: () => this.sequence(),
            deliver,
          })
        : undefined
    const link = new ClipTransfer({
      files,
      active,
      offered: (id, kind) => {
        if (kind === 'files') images.get(id)?.finish(true)
        else picture = id
      },
      ended: (id) => {
        const image = images.get(id)
        // The two lanes may differ in speed, so the end can come before the place.
        if (!image) {
          ended.add(id)
          if (ended.size > 16) ended.delete(ended.values().next().value!)
        } else if (!image.pressed) image.finish(false, viewer.capture?.awaitingHandoverAck)
      },
      sequence: async (id) => {
        // Only our own earlier write can replace the stamp sampled at the offer.
        // A local copy during the shortcut's settling time must still win.
        const stamp = this.sequence()
        await images.get(id)?.ready
        return stamp
      },
      pace,
      write: (bytes) => sink.write(bytes),
      failed: () => clip.close(),
      large: () => this.peer?.send({ type: 'clipboard.image', status: 'large' }),
      image: (bytes, offer) =>
        deliver(
          offer,
          (committed, expected) =>
            this.clipboard.writeImage!(bytes, offer.signal, expected, committed),
          (pasted) =>
            this.peer?.send({
              type: 'clipboard.image',
              id: offer.id,
              status: pasted ? 'pasted' : 'stored',
            }),
        ),
    })
    const clip: HostClip = {
      files,
      link,
      get placing() {
        return [...images.values()].some((image) => !image.placed || image.pending)
      },
      came: (part) => void this.arrivals.set(part, this.sequence()),
      blur: (discard) => {
        file = undefined
        for (const image of images.values()) {
          if (discard) image.discard()
          else if (!image.pressed) image.finish(false)
        }
      },
      aim: (id) => {
        file = { id, focus: this.focus, input: viewer.inputTarget }
        if (viewer.mode !== 'control' || viewer.paused || images.has(id)) return
        if (viewer.inputTarget.late) this.newest?.abort()
        // The device says which picture a newer one replaces. That can arrive after this, and
        // the count alone does not tell the one that waits from the one on its way.
        const open = [...images.values()].filter((other) => other.pending && !other.pressed)
        if (open.length >= MAX_PICTURES) open.at(-1)!.finish(false)
        const image = new ImagePaste(viewer.inputTarget, () => images.delete(id))
        images.set(id, image)
        // What was typed right behind it could not know, as with an offer declined before a switch.
        if (ended.delete(id)) image.finish(false, true)
        const place = (kept: boolean) => {
          if (kept) return image.attach(() => this.focus)
          if (file?.id === id) file = undefined
          image.discard()
        }
        if (viewer.capture) viewer.capture.placePaste(place)
        else place(true)
      },
      picture: (bytes) => pace?.picture(bytes),
      start: () => {
        started = true
        if (!active()) return
        this.lastChange = this.sequence()
      },
      close: () => {
        if (viewer.clip !== clip) return
        clip.blur(true)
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
    private readonly clipboard: RemoteDesktopOwnClipboard & { shelf?: FileShelf },
    private readonly warn: (message: string) => void,
    private readonly platform: NodeJS.Platform = process.platform,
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
    const old = this.peer?.clip?.()
    old?.blur(true)
    old?.link.cancel()
    this.peer = peer
    this.assembler = new ClipboardAssembler()
    this.stopLooking()
    this.operation = undefined
    this.lastChange = peer?.clip?.() ? this.sequence() : undefined
    if (peer) void this.look(peer)
  }

  /** Never finish a paste with pieces from another screen or control stream. */
  cancelInput(): void {
    const clip = this.peer?.clip?.()
    clip?.blur(true)
    if (!clip?.link.sending && !clip?.files?.activeBatch) clip?.link.cancel()
    this.assembler = new ClipboardAssembler()
    this.newest?.abort()
  }

  /** The device clicked or typed: something may be copied now. */
  noteInput(event: RemoteDesktopInputEvent, pressed?: ReadonlySet<string>): void {
    const peer = this.peer
    if (
      (event.kind === 'key' && event.action !== 'up') ||
      event.kind === 'text' ||
      (event.kind === 'mouseButton' && event.action !== 'up')
    )
      this.focus++
    if (mayPaste(event)) this.leaveForPaste()
    if (!peer) return
    if (!mayCopy(event, pressed) && !(peer.clip?.() && screenshot(event, this.platform, pressed)))
      return
    this.stopLooking()
    // Asked for before the input goes on to the system.
    const at = this.sequence()
    const before = this.operation
    const operation: Operation = { at, from: before && !before.done ? before.from : at }
    this.operation = operation
    this.looks = LOOKS_AFTER_MS.map((ms, i) =>
      setTimeout(async () => {
        await this.look(peer, operation)
        if (i === LOOKS_AFTER_MS.length - 1) operation.done = true
      }, ms).unref(),
    )
  }

  /**
   * Takes a part as it comes, and gives the text once it is complete. What came before it and still
   * waits, or is being written, makes way.
   */
  receive(part: RemoteDesktopClipboardPart, image?: ImagePaste): CameText | null {
    const text = this.assembler.push(part)
    if (text === null) return null
    const clip = part.paste && this.peer?.clip?.()
    if (clip && !image?.pending && !clip.placing && !clip.files?.finishingDrop) clip.link.cancel()
    this.newest?.abort()
    this.newest = part.paste ? null : new AbortController()
    const stamp = part.paste ? undefined : (this.arrivals.get(part) ?? this.sequence())
    return { text, paste: part.paste === true, signal: this.newest?.signal, stamp }
  }

  /** Puts a text that came on the clipboard, one at a time, and says whether it is there now. */
  async keep({ text, signal, stamp }: CameText): Promise<boolean> {
    if (signal?.aborted) return false
    // What was copied here while a sync waited is newer than the sync.
    if (stamp) {
      const found = await stamp
      if (found !== null && (await this.unchanged(found)) === null) return false
      if (signal?.aborted) return false
    }
    let kept = true
    this.writes += 1
    const writing = this.clipboard.write(text, signal).then(
      () => {
        this.known = { kind: 'text', text }
        this.own = this.knownAt = this.sequence()
        if (this.operation) this.settle(this.operation)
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
      if (this.writing) await this.writing.catch(() => {})
      const left = this.pasteUntil - Date.now()
      if (left <= 0) return
      await new Promise((resolve) => setTimeout(resolve, left))
    }
  }

  private stopLooking(): void {
    for (const look of this.looks) clearTimeout(look)
    this.looks = []
  }

  private async sequence(): Promise<number | null> {
    return this.clipboard.sequence?.().catch(() => null) ?? null
  }

  /** The change number now, or null if something else than our own writes moved it from `stamp`. */
  private async unchanged(stamp: number | null): Promise<number | null> {
    const now = await this.sequence()
    return stamp !== null && (now === stamp || now === (await this.own)) ? now : null
  }

  /** The same text goes over once per operation. A later one counts from its own number. */
  private settle(operation: Operation): void {
    operation.done = true
    const latest = this.operation
    if (latest && latest !== operation) latest.from = latest.at
  }

  /** Looks for what an operation copied, or only notes what is there. */
  private async look(peer: ClipboardPeer, operation?: Operation): Promise<void> {
    let now: ClipboardText
    let writes: number
    let turn: number
    try {
      await this.free()
      writes = this.writes
      turn = ++this.reads
      now = await this.clipboard.read()
    } catch (error) {
      this.warn(`Could not read the clipboard: ${(error as Error).message}`)
      return
    }
    // What was read may be from before a text that came meanwhile.
    if (this.peer !== peer || this.writes !== writes) return
    // Nor is it sent after what a later look found.
    if (turn < this.answered) return
    this.answered = turn
    const before = this.known
    this.known = now
    const differs = now.kind !== before.kind || textOf(now) !== textOf(before)
    // Only after reading, which can make an app put its text there and so count as a change.
    if (differs || !operation) this.knownAt = this.sequence()
    if (!operation) return
    if (now.kind === 'none') return this.lookMedia(peer, writes)
    if (!differs && !(await this.copiedAgain(now, peer, writes, operation))) return
    this.settle(operation)
    if (now.kind === 'text') peer.clip?.()?.link.cancel()
    if (now.kind === 'long') peer.send({ type: 'clipboard.long' })
    if (now.kind !== 'text') return
    for (const part of clipboardParts(this.nextId++, now.text)) peer.send(part)
  }

  /** The same text copied again is news to a device that holds something else by now. */
  private async copiedAgain(
    now: ClipboardText,
    peer: ClipboardPeer,
    writes: number,
    operation: Operation,
  ): Promise<boolean> {
    const stamp = await this.sequence()
    let at: Promise<number | null>
    let last: number | null
    do {
      at = this.knownAt
      last = await at
    } while (at !== this.knownAt)
    const from = await operation.from
    if (this.peer !== peer || this.writes !== writes || this.known !== now) return false
    if (stamp === null || stamp === last) return false
    this.knownAt = Promise.resolve(stamp)
    return last !== null && from !== null && stamp !== from && !operation.done
  }

  private async lookMedia(peer: ClipboardPeer, writes: number): Promise<void> {
    const clip = peer.clip?.()
    if (!clip) return
    const before = this.lastChange
    const [previous, stamp] = await Promise.all([before, this.sequence()])
    if (stamp === null || stamp === previous || this.lastChange !== before) return
    const current = () =>
      this.peer === peer &&
      peer.clip?.() === clip &&
      writes === this.writes &&
      this.known.kind === 'none'
    if (!current()) return
    if (previous == null) {
      this.lastChange = Promise.resolve(stamp)
      return
    }
    if (clip.files) {
      const selection = await clip.files.read().catch(() => undefined)
      if (
        selection === undefined ||
        (await this.sequence()) !== stamp ||
        this.lastChange !== before ||
        !current()
      )
        return
      if (selection) {
        if (clip.files.offer(clip.link, selection)) this.lastChange = Promise.resolve(stamp)
        return
      }
    }
    if (!this.clipboard.readImage) return
    // Claim this change before reading a large image. Another probe may overlap.
    const reading = (this.lastChange = Promise.resolve(stamp))
    const image = await this.clipboard.readImage().catch(() => null)
    if (!image || (await this.sequence()) !== stamp || reading !== this.lastChange || !current())
      return
    if (image === 'large') peer.send({ type: 'clipboard.image', status: 'large' })
    else clip.link.offer(image)
  }
}

function screenshot(
  event: RemoteDesktopInputEvent,
  platform: NodeJS.Platform,
  pressed?: ReadonlySet<string>,
): boolean {
  if (event.kind !== 'key' || event.action === 'up') return false
  if (event.code === 'PrintScreen') return true
  const down = (key: 'Meta' | 'Shift') =>
    event.modifiers?.includes(key === 'Meta' ? 'meta' : 'shift') ||
    pressed?.has(key + 'Left') ||
    pressed?.has(key + 'Right')
  if (!down('Meta') || !down('Shift')) return false
  return platform === 'darwin'
    ? event.code === 'Digit3' || event.code === 'Digit4'
    : platform === 'win32' && event.code === 'KeyS'
}

const mayPaste = (event: RemoteDesktopInputEvent): boolean =>
  event.kind === 'key' &&
  event.action !== 'up' &&
  (event.code === 'KeyV' || event.code === 'Insert')

const textOf = (held: ClipboardText): string | null => (held.kind === 'text' ? held.text : null)
