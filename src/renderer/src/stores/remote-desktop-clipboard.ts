import { randomId } from '@shared/random-id'
import {
  planRemoteDesktopKeyEvent,
  type RemoteDesktopKeyboardInputLike,
  type RemoteDesktopKeyTracker,
  type RemoteDesktopModifierFlagsLike,
} from '@shared/remote-desktop'
import { ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
import { writesElsewhere, type RemoteDesktopOwnClipboard } from '@shared/remote-desktop-clipboard'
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
    read: () => (own() ?? PAGE_CLIPBOARD).read(),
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

// Only a DOM paste event tells us whether a captured shortcut carried an image.
export class DesktopClipboard extends ViewerClipboard {
  private captured?: RemoteDesktopKeyboardInputLike

  key(
    tracker: RemoteDesktopKeyTracker,
    action: 'down' | 'up',
    key: RemoteDesktopKeyboardInputLike,
    { captureShortcuts = false, dom = true }: { captureShortcuts?: boolean; dom?: boolean } = {},
  ) {
    const pasteModifier =
      dom && this.supportsImages && key.code === 'KeyV' && !key.isComposing && key.keyCode !== 229
        ? window.kettu.platform === 'darwin'
          ? 'meta'
          : 'ctrl'
        : undefined
    const options = { mode: 'control', captureShortcuts, pasteModifier } as const
    // A held key can outlive the connection. Local shortcuts still need their browser events.
    if (
      action === 'down' &&
      key.repeat &&
      !tracker.has(key.code) &&
      planRemoteDesktopKeyEvent(action, key, options).event
    )
      return { events: [], intercept: true }
    const pending =
      this.captured &&
      (action === 'down' || key.code === 'KeyV'
        ? this.fromEvent(tracker, false, '')
        : this.finishV(tracker, key))
    const plan = tracker.plan(action, key, options)
    if (pending) plan.events.unshift(...pending)
    if (action === 'down' && pasteModifier && captureShortcuts && !plan.intercept)
      this.captured = key
    return plan
  }
  // A browser can omit V-up while the shortcut modifier is held.
  finishV(tracker: RemoteDesktopKeyTracker, flags?: RemoteDesktopModifierFlagsLike) {
    const v = this.captured
    if (!v || (v.metaKey ? flags?.metaKey : flags?.ctrlKey)) return []
    const down = this.fromEvent(tracker, false, '')
    const up = tracker.plan('up', v, { mode: 'control', captureShortcuts: true })
    return [...down, ...up.events]
  }
  override cancelInput(all = false): void {
    this.captured = undefined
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
    const image = files.find(isImage)
    const file = shares && this.filesConnected && files.length > 0 && !image
    if (key && !file && (text || !image))
      return tracker.plan('down', key, { mode: 'control', captureShortcuts: true }).events
    void pasteOnDevice(this, shares, text, files)
    return []
  }
}

const isImage = (file: File) => file.type === 'image/png' || file.type === 'image/jpeg'

export async function pasteOnDevice(
  viewer: ViewerClipboard,
  shares: boolean,
  text: string,
  files: File[],
): Promise<void> {
  const image = files.find(isImage)
  if (text && (image || !files.length)) return viewer.paste(text, shares)
  if (shares && viewer.filesConnected) return viewer.paste(text, shares, files, image)
  if (text) return viewer.paste(text, shares)
  if (shares && image && viewer.supportsImages) await viewer.pasteImage(image)
}
