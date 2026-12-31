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
    read: () => (own() ?? PAGE_CLIPBOARD).read(),
    write(text, signal) {
      const clipboard = own()
      return clipboard ? writesElsewhere(clipboard.write)(text, signal) : PAGE_CLIPBOARD.write(text)
    },
    writeImage: (bytes, signal) => {
      const desktop = own()
      return desktop ? desktop.writeImage!(bytes) : PAGE_CLIPBOARD.writeImage!(bytes, signal)
    },
  }
}
