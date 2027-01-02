import { inputCanvas } from './remote-desktop-canvas'
import { pictureSuspended, type ManagedSession } from './remote-desktop-session-model'
import type { RemoteDesktopSessionSnapshot } from './remote-desktop-sessions'
import { randomId } from '@shared/random-id'
import {
  planRemoteDesktopKeyEvent,
  repeatedRemoteDesktopModifier,
  type RemoteDesktopInputEvent,
  type RemoteDesktopKeyboardInputLike,
  type RemoteDesktopKeyTracker,
  type RemoteDesktopModifierFlagsLike,
} from '@shared/remote-desktop'
import {
  ViewerClipboard,
  type RemoteCopyState,
  type ViewerClipboardDeps,
} from '@shared/remote-desktop-viewer-clipboard'
import {
  isClipboardImage,
  writesElsewhere,
  type RemoteDesktopOwnClipboard,
} from '@shared/remote-desktop-clipboard'
import { imageInfo } from '@shared/remote-desktop-clip'
import { rasterBlobToPng } from '@renderer/web/raster-png'
import { writeClipboardItem } from '@renderer/lib/clipboard-access'
/** A page in a browser may not look at the clipboard, and write only when the browser lets it. */
const PAGE_CLIPBOARD: RemoteDesktopOwnClipboard = {
  read: async () => ({ kind: 'none' }),
  async writeImage(bytes, signal) {
    const image = imageInfo(bytes)
    if (!image || image === 'large') return
    const blob = new Blob([new Uint8Array(bytes)], { type: image.mime })
    const png = image.mime === 'image/png' ? blob : await rasterBlobToPng(blob)
    if (!signal?.aborted) await writeClipboardItem({ 'image/png': png })
  },
  write: async (text) => navigator.clipboard.writeText(text),
}

export function deviceClipboard(): RemoteDesktopOwnClipboard {
  const own = () =>
    typeof window !== 'undefined' ? window.kettu?.remoteDesktop?.clipboard : undefined
  return {
    get files() {
      return own()?.files
    },
    read: (purpose) => (own() ?? PAGE_CLIPBOARD).read(purpose),
    sequence: own()?.sequence,
    write(text, signal) {
      const clipboard = own()
      return clipboard ? writesElsewhere(clipboard.write)(text, signal) : PAGE_CLIPBOARD.write(text)
    },
    async writeImage(bytes, signal, expected = null) {
      if (signal?.aborted) return
      const desktop = own()
      if (!desktop?.image) return PAGE_CLIPBOARD.writeImage!(bytes, signal)
      if (window.kettu.platform === 'linux' && bytes[0] === 0xff) {
        const png = await rasterBlobToPng(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
        bytes = new Uint8Array(await png.arrayBuffer())
        if (signal?.aborted) return
      }
      const token = randomId()
      const cancel = () => void desktop.image!({ cancel: token }).catch(() => {})
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        await desktop.image({ token, bytes, expected })
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    },
  }
}

/** How long a key that outlasts its shortcut may take to repeat. Linux itself repeats after 500. */
const REPEATS_WITHIN_MS = 400

// Only a DOM paste event tells us whether a captured shortcut carried an image.
export class DesktopClipboard extends ViewerClipboard {
  private captured?: RemoteDesktopKeyboardInputLike
  /** Whether the paste shortcut that the page handles itself was pressed here and is still down. */
  private pasteHeld = false
  /** Keys pressed during a ⌘ shortcut. A browser on a Mac does not say when they are let go of. */
  private readonly shortcutKeys = new Set<string>()
  /** The ones released without a word from the browser. A late repeat may still come. */
  private readonly assumedUp = new Set<string>()
  /** The ones that ⌘ left behind. Nobody can tell yet whether they are still down. */
  private readonly leftDown = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    deps: ViewerClipboardDeps,
    private readonly sendKey: (event: RemoteDesktopInputEvent) => void = deps.type,
  ) {
    super(deps)
  }

  key(
    tracker: RemoteDesktopKeyTracker,
    action: 'down' | 'up',
    key: RemoteDesktopKeyboardInputLike,
    { captureShortcuts = false, dom = true }: { captureShortcuts?: boolean; dom?: boolean } = {},
  ) {
    const ime = key.isComposing || key.keyCode === 229
    const pasteModifier =
      dom && this.supportsImages && key.code === 'KeyV' && !ime
        ? window.kettu.platform === 'darwin'
          ? 'meta'
          : 'ctrl'
        : undefined
    const options = { mode: 'control', captureShortcuts, pasteModifier } as const
    const { event } = planRemoteDesktopKeyEvent(action, key, options)
    // The tracker does not know of a paste, which the page gets as an event of its own.
    const pastes = dom && !ime && key.code === 'KeyV' && !event
    // A held key can outlive the connection. Local shortcuts still need their browser events.
    if (
      action === 'down' &&
      key.repeat &&
      (event ? !tracker.has(key.code) && !this.assumedUp.has(key.code) : pastes && !this.pasteHeld)
    )
      return { events: [], intercept: true }
    if (key.code === 'KeyV' && (action === 'up' || pastes)) this.pasteHeld = action === 'down'
    const pending =
      this.captured && (action === 'down' || key.code === 'KeyV')
        ? this.fromEvent(tracker, false, '')
        : this.finishV(tracker, key)
    // A repeat or its own release settles that key. Any other key ends the wait for all.
    if (action === 'up' || key.repeat) {
      // An input method that took the key over keeps its release too.
      if (ime) pending.push(...this.letGo(tracker, key.code))
      else this.settle(key.code)
    }
    if (action === 'down' && !repeatedRemoteDesktopModifier(key))
      pending.push(...this.letGo(tracker))
    const plan = tracker.plan(action, key, options)
    plan.events.unshift(...pending)
    this.assumedUp.delete(key.code)
    if (action === 'down' && dom) this.pressed(tracker, key)
    if (action === 'down' && pasteModifier && captureShortcuts && !plan.intercept)
      this.captured = key
    return plan
  }
  private pressed(tracker: RemoteDesktopKeyTracker, key: RemoteDesktopKeyboardInputLike) {
    const { code, metaKey, repeat } = key
    // One that was already down before ⌘ may be held for longer.
    if (metaKey && repeat) return
    if (
      metaKey &&
      tracker.has(code) &&
      !repeatedRemoteDesktopModifier({ code, repeat: true }) &&
      typeof window !== 'undefined' &&
      window.kettu?.platform === 'darwin'
    )
      this.shortcutKeys.add(code)
    else this.shortcutKeys.delete(code)
  }
  private finishShortcut(
    tracker: RemoteDesktopKeyTracker,
    { metaKey }: RemoteDesktopModifierFlagsLike,
  ) {
    if (metaKey) return
    for (const code of this.shortcutKeys) {
      if (!tracker.has(code)) continue
      this.settle(code)
      const release = () => this.letGo(tracker, code).forEach(this.sendKey)
      this.leftDown.set(code, setTimeout(release, REPEATS_WITHIN_MS))
    }
    this.shortcutKeys.clear()
  }
  private settle(code: string) {
    clearTimeout(this.leftDown.get(code))
    return this.leftDown.delete(code)
  }
  /** Releases the keys that were left down, or just one of them. */
  letGo(tracker: RemoteDesktopKeyTracker, only?: string) {
    const codes = only ? [only] : [...this.leftDown.keys()].reverse()
    return codes.flatMap((code) => {
      if (!this.settle(code) || !tracker.has(code)) return []
      const key = { code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
      const { event } = planRemoteDesktopKeyEvent('up', key, {
        mode: 'control',
        captureShortcuts: true,
      })
      if (!event) return []
      tracker.recordEvent(event)
      this.assumedUp.add(code)
      return [event]
    })
  }
  // A browser can omit V-up while the shortcut modifier is held.
  finishV(tracker: RemoteDesktopKeyTracker, flags?: RemoteDesktopModifierFlagsLike) {
    if (flags) this.finishShortcut(tracker, flags)
    const v = this.captured
    if (!v || (v.metaKey ? flags?.metaKey : flags?.ctrlKey)) return []
    const down = this.fromEvent(tracker, false, '')
    const up = tracker.plan('up', v, { mode: 'control', captureShortcuts: true })
    return [...down, ...up.events]
  }
  /** Releases the keys alone. A paste on its way goes on. */
  releaseKeys(tracker: RemoteDesktopKeyTracker) {
    this.captured = undefined
    this.pasteHeld = false
    return tracker.releaseAll()
  }
  override cancelInput(all = false): void {
    this.captured = undefined
    this.pasteHeld = false
    this.assumedUp.clear()
    super.cancelInput(all)
  }
  fromEvent(
    tracker: RemoteDesktopKeyTracker,
    shares: boolean,
    text: string,
    files: File[] = [],
    drop = false,
  ) {
    const key = this.captured
    this.captured = undefined
    if (drop) {
      if (shares) void this.pasteFiles(files)
      return []
    }
    const image = files.find(isClipboardImage)
    const file = shares && this.filesConnected && files.length > 0 && !image
    if (key && !file && (text || !image)) {
      const plan = tracker.plan('down', key, { mode: 'control', captureShortcuts: true })
      this.pressed(tracker, key)
      return plan.events
    }
    void pasteOnDevice(this, shares, text, files)
    return []
  }
}

export async function pasteOnDevice(
  viewer: ViewerClipboard,
  shares: boolean,
  text: string,
  files: File[],
): Promise<void> {
  const image = files.find(isClipboardImage)
  if (text && (image || !files.length)) return viewer.paste(text, shares)
  if (shares && viewer.filesConnected) return viewer.paste(text, shares, files, image)
  if (text) return viewer.paste(text, shares)
  if (shares && image && viewer.supportsImages) await viewer.pasteImage(image)
}

/** Whether a copy from the computer can be written here now, or once the next picture is there. */
export function remoteCopyState(
  entry: ManagedSession,
  controlled: (hostId: string | null) => ManagedSession | null,
): RemoteCopyState {
  const canvas = inputCanvas(entry)
  if (canvas?.interactive === false) return 'gone'
  if (controlled(entry.hostId)) return 'ready'
  const { sink, target, snapshot, documentHidden } = entry
  const { phase, attached, mode, watchOnly, locked, hasFirstFrame } = snapshot
  const shown = sink?.small ? canvas?.interactive : attached && !documentHidden
  return shown &&
    phase === 'live' &&
    mode === 'control' &&
    watchOnly !== 'owner' &&
    !locked &&
    !pictureSuspended(entry) &&
    (target.selecting || !hasFirstFrame)
    ? 'waiting'
    : 'gone'
}

export function clipboardOf(
  entry: () => ManagedSession,
  hostId: string | null,
  sendInputNow: (
    session: ManagedSession,
    event: import('@shared/remote-desktop').RemoteDesktopInputEvent,
  ) => void,
  commitSnapshot: (session: ManagedSession, patch: Partial<RemoteDesktopSessionSnapshot>) => void,
  sendInput = sendInputNow,
): DesktopClipboard {
  const deps: ViewerClipboardDeps = {
    own: deviceClipboard(),
    hostId,
    fileAction: (m) => entry().binary?.send(m),
    active: () => {
      const session = entry()
      if (session.sink?.small && !inputCanvas(session)?.interactive) return false
      const { mode, sharesClipboard, locked } = session.snapshot
      return mode === 'control' && sharesClipboard && !locked
    },
    aim: (id) => entry().binary?.send({ type: 'clipboard.target', id }),
    send: (part) => entry().binary?.send(part),
    type: (event) => sendInputNow(entry(), event),
    say: (clipboardNotice) => {
      const session = entry()
      if (session.snapshot.clipboardNotice === clipboardNotice) return
      // A display reset already publishes the snapshot that cancels this progress.
      if (!clipboardNotice && session.target.selecting)
        session.snapshot = { ...session.snapshot, clipboardNotice }
      else commitSnapshot(session, { clipboardNotice })
    },
  }
  return new DesktopClipboard(deps, (event) => sendInput(entry(), event))
}
