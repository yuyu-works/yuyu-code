import { pathToFileURL } from 'node:url'
import { app, clipboard, ClipboardItem, shell } from 'electron'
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
  write: async (paths) => {
    const list = paths.map((path) => pathToFileURL(path).href).join('\r\n')
    await clipboard.write([new ClipboardItem({ [URI_LIST]: list })])
  },
  mark: async (file) => {
    if (process.platform === 'darwin') await markDownloaded(file)
  },
  show: (file) => shell.showItemInFolder(file),
})
export function registerFileClipboard(handle: SafeIpcHandle, host: TransferHost): void {
  const pages = new PageFiles(fileShelf, host)
  void fileShelf.clean().catch(() => {})
  handle('remote-desktop:clip-files', 2, async ({ event }, request, drop) => {
    const page = (event as Electron.IpcMainInvokeEvent).sender.id
    return pages
      .request(page, request as PageFileRequest, drop as string[] | undefined)
      .catch(() => 'failed' as const)
  })
}
