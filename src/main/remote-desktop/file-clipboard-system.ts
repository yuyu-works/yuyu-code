import { pathToFileURL } from 'node:url'
import { app, clipboard, ClipboardItem, shell } from 'electron'
import { writeInOrder } from './clipboard'
import { clipboardSequence } from './clipboard-sequence'
import { sendEvent } from '../events'
import { readOpenText } from '../clipboard-text'
import { markDownloaded } from '../../agent-host/plugins/mac-app'
import { FileShelf, PageFiles, URI_LIST, localClipboardFiles } from './clipboard-files'
import type { TransferHost } from './clipboard-transfers'
import type { SafeIpcHandle } from '../native-plugins/ipc'
import type { PageFileRequest } from '@shared/remote-desktop-files'

export const fileShelf = new FileShelf({
  data: () => app.getPath('userData'),
  downloads: () => app.getPath('downloads'),
  read: async () => {
    if (
      !(await clipboard.has(URI_LIST)) ||
      (await readOpenText(process.platform, clipboard)) === null
    )
      return []
    const paths = await localClipboardFiles(clipboard)
    return (await readOpenText(process.platform, clipboard)) === null ? [] : paths
  },
  sequence: clipboardSequence,
  write: (paths, current, expected) =>
    writeInOrder(clipboard, async () => {
      const list = paths.map((path) => pathToFileURL(path).href).join('\r\n')
      if (expected === null || (await clipboardSequence()) !== expected || !current())
        throw new Error('Clipboard changed')
      await clipboard.write([new ClipboardItem({ [URI_LIST]: list })])
    }),
  mark: async (file) => {
    if (process.platform === 'darwin') await markDownloaded(file)
  },
  show: (file) => shell.showItemInFolder(file),
})
export function registerFileClipboard(handle: SafeIpcHandle, host: TransferHost): void {
  const pages = new PageFiles(fileShelf, host)
  const watched = new WeakSet<Electron.WebContents>()
  void fileShelf.clean().catch(() => {})
  handle('remote-desktop:clip-files', 2, async ({ event }, request, drop) => {
    const { sender } = event as Electron.IpcMainInvokeEvent
    if (!watched.has(sender)) {
      watched.add(sender)
      const id = sender.id
      sender.once('destroyed', () => pages.close(id))
    }
    const operation = request as PageFileRequest
    return pages
      .request(sender.id, operation, drop as string[] | undefined, (retry) => {
        if (operation?.op === 'transfer')
          sendEvent(sender, 'remote-desktop:clip-progress', { token: operation.token, retry })
      })
      .catch(() => 'failed' as const)
  })
}
