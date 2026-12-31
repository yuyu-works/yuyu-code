import type { ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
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
  const own = () =>
    typeof window !== 'undefined' ? window.kettu?.remoteDesktop?.clipboard : undefined
  return {
    get files() {
      return own()?.files
    },
    read: () => (own() ?? PAGE_CLIPBOARD).read(),
    write(text, signal) {
      const clipboard = own()
      return clipboard ? writesElsewhere(clipboard.write)(text, signal) : PAGE_CLIPBOARD.write(text)
    },
    writeImage: (bytes) => (own() ?? PAGE_CLIPBOARD).writeImage!(bytes),
  }
}

export async function pasteOnDevice(
  viewer: ViewerClipboard,
  shares: boolean,
  text: string,
  files: File[],
  drop: boolean,
): Promise<void> {
  if (drop) {
    if (shares) await viewer.pasteFiles(files)
    return
  }
  const focus = viewer.inputTarget
  if (shares && (!text || files.length) && (await viewer.pasteFiles())) return
  if (text) return viewer.paste(text, shares)
  const image = files.find((file) => file.type === 'image/png' || file.type === 'image/jpeg')
  if (shares && image) await viewer.pasteImage(image, focus)
}
