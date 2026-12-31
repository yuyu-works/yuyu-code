import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, clipboard, ClipboardItem, shell } from 'electron'
import { readOpenText } from '../clipboard-text'
import { markDownloaded } from '../../agent-host/plugins/mac-app'
import { FileShelf, PageFiles } from './clipboard-files'
import type { TransferHost } from './clipboard-transfers'
import type { SafeIpcHandle } from '../native-plugins/ipc'
import type { PageFileRequest } from '@shared/remote-desktop-files'

const URI_LIST = 'text/uri-list'
export function filePaths(text: string): string[] {
  const paths: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const url = new URL(line)
    if (url.protocol !== 'file:' || url.host || url.search || url.hash)
      throw new Error('Not a local file')
    paths.push(fileURLToPath(url))
  }
  return paths
}

export const fileShelf = new FileShelf({
  data: () => app.getPath('userData'),
  downloads: () => app.getPath('downloads'),
  read: async () => {
    if (
      !(await clipboard.has(URI_LIST)) ||
      (await readOpenText(process.platform, clipboard)) === null
    )
      return []
    const items = await clipboard.read()
    const paths: string[] = []
    for (const item of items) {
      if (!item.types.includes(URI_LIST)) continue
      const list = await item.getType(URI_LIST)
      if (list.size > 1024 * 1024) throw new Error('File list too long')
      paths.push(...filePaths(await list.text()))
    }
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
