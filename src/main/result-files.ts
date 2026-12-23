// The files a Bot's result holds, handed on by the user: put on the clipboard as files, or dragged
// out of the window. The page names an artifact's version or a path in a Bot's folder, never a path
// on the disk, so nothing else of the computer leaves this way.

import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, clipboard, ClipboardItem, nativeImage, type WebContents } from 'electron'
import { BOT_MAX_DELIVERABLES } from '@shared/bots'
import type { BotFileResult } from '@shared/host-control'
import type { ResultFile } from '@shared/ipc'
import { PortRequestError } from '@shared/port-rpc'
import { parseVersion } from './artifacts/files'
import { loadDragIcon } from './file-access'
import { t } from './i18n'

const MAX_BOT_ID_CHARS = 128
const MAX_PATH_CHARS = 4_096

function invalid(message: string): PortRequestError {
  return new PortRequestError({ code: 'invalid_params', message })
}

function isText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0')
  )
}

/** A file of a result as the renderer names it, checked. */
export function parseResultFile(value: unknown): ResultFile {
  if (typeof value !== 'object' || value === null) throw invalid('Not a file of a result')
  const { kind, id, version, botId, path } = value as Record<string, unknown>
  if (kind === 'artifact') return { kind, ...parseVersion(id, version) }
  if (kind === 'file' && isText(botId, MAX_BOT_ID_CHARS) && isText(path, MAX_PATH_CHARS)) {
    return { kind, botId, path }
  }
  throw invalid('Not a file of a result')
}

/** The files of one result, checked. */
export function parseResultFiles(value: unknown): ResultFile[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > BOT_MAX_DELIVERABLES) {
    throw invalid('Not the files of a result')
  }
  return value.map(parseResultFile)
}

export interface ResultFilesDeps {
  /** An artifact's version as one file to send, made in the temporary folder. */
  artifact(id: string, version: number): Promise<string>
  /** Where a file in the folder of a Bot of this computer lies, as the host checked it. */
  botFile(botId: string, path: string): Promise<BotFileResult>
}

async function dragIcon(file: string): Promise<Electron.NativeImage> {
  const own = await app.getFileIcon(file, { size: 'normal' }).catch(() => nativeImage.createEmpty())
  return own.isEmpty() ? loadDragIcon() : own
}

export class ResultFiles {
  /** The last file each window asked for, with what its drag carries once the file is there. */
  private readonly drags = new WeakMap<WebContents, { item?: Electron.Item }>()

  constructor(private readonly deps: ResultFilesDeps) {}

  /** `result:copy-files`: the files on the clipboard as a file manager puts them there. */
  async copy(files: unknown): Promise<void> {
    const paths = await Promise.all(parseResultFiles(files).map((file) => this.locate(file)))
    const list = paths.map((file) => pathToFileURL(file).href).join('\r\n')
    await clipboard.write([new ClipboardItem({ 'text/uri-list': list })])
  }

  /** `result:ready-drag`: finds or makes the file, so that `drag` can start at once. */
  async readyDrag(contents: WebContents, file: unknown): Promise<void> {
    const drag: { item?: Electron.Item } = {}
    this.drags.set(contents, drag)
    const located = await this.locate(parseResultFile(file))
    drag.item = { file: located, icon: await dragIcon(located) }
  }

  /** `result:drag`: the system's drag of the file `readyDrag` last made ready for the window. */
  drag(contents: WebContents): void {
    const item = this.drags.get(contents)?.item
    this.drags.delete(contents)
    if (item && !contents.isDestroyed()) contents.startDrag(item)
  }

  private async locate(file: ResultFile): Promise<string> {
    if (file.kind === 'artifact') return this.deps.artifact(file.id, file.version)
    const found = await this.deps.botFile(file.botId, file.path)
    if (found.kind === 'found') return found.path
    throw new Error(
      found.kind === 'not_found'
        ? t('media.goneNamed', { name: basename(file.path) })
        : t('artifacts.hostSilent'),
    )
  }
}
