import { writesElsewhere, type RemoteDesktopOwnClipboard } from '@shared/remote-desktop-clipboard'
import { imageInfo } from '@shared/remote-desktop-clip'
import { rasterBlobToPng } from '@renderer/web/raster-png'
import { writeClipboardItem } from '@renderer/lib/clipboard-access'
/** A page in a browser may not look at the clipboard, and write only when the browser lets it. */
const PAGE_CLIPBOARD: RemoteDesktopOwnClipboard = {
  read: async () => ({ kind: 'none' }),
  async writeImage(bytes) {
    const image = imageInfo(bytes)
    if (!image || image === 'large') return
    const blob = new Blob([new Uint8Array(bytes)], { type: image.mime })
    await writeClipboardItem({
      'image/png': image.mime === 'image/png' ? blob : await rasterBlobToPng(blob),
    })
  },
  write: async (text) => navigator.clipboard.writeText(text),
}

export function deviceClipboard(): RemoteDesktopOwnClipboard {
  const own = typeof window !== 'undefined' ? window.kettu?.remoteDesktop?.clipboard : undefined
  return own ? { ...own, write: writesElsewhere(own.write) } : PAGE_CLIPBOARD
}
