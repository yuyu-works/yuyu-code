import { uriListPaths } from '../attachments'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, rm, copyFile, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { formatCollisionFilename, sanitizeInboxFilename } from '@shared/remote/inbox'
import {
  grantToken,
  parseFileOffer,
  type FileAction,
  type FileGrant,
  type FileOffer,
  type FileResult,
  type FileStatus,
  type PageFileRequest,
} from '@shared/remote-desktop-files'
import type { ClipTransfer } from '@shared/remote-desktop-clip'
import { transfer, type TransferHost } from './clipboard-transfers'

export const URI_LIST = 'text/uri-list'
export async function localClipboardFiles(
  clipboard: Partial<Pick<Electron.Clipboard, 'read'>> & Pick<Electron.Clipboard, 'has'>,
): Promise<string[]> {
  if (!clipboard.read || !(await clipboard.has(URI_LIST))) return []
  const paths: string[] = []
  for (const item of await clipboard.read()) {
    if (!item.types.includes(URI_LIST)) continue
    const list = await item.getType(URI_LIST)
    if (list.size > 1024 * 1024) throw new Error('File list too long')
    for (const path of uriListPaths(await list.text())) {
      if (/^[\\/]{2}/.test(path)) throw new Error('Not a local file')
      paths.push(path)
    }
  }
  return paths
}
const day = 86400000
const nonce = () => randomBytes(16).toString('hex')
interface FileSystem {
  data(): string
  downloads(): string
  read(): Promise<string[]>
  write(paths: string[]): Promise<void>
  mark(path: string): Promise<void>
  show(path: string): void
}
type Selection = { offer: FileOffer; paths: string[]; key: string }
export class FileShelf {
  constructor(readonly system: FileSystem) {}
  private async root(): Promise<string> {
    const root = join(await realpath(this.system.data()), 'rd-clipboard')
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
      throw new Error('Invalid clipboard storage')
    return root
  }
  async batch(): Promise<string> {
    const path = join(await this.root(), 'batch-' + nonce())
    await mkdir(path, { mode: 0o700 })
    return path
  }
  async clean(): Promise<void> {
    const root = await this.root()
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^batch-[a-f0-9]{32}$/.test(entry.name)) continue
      const path = join(root, entry.name)
      const stat = await lstat(path).catch(() => null)
      if (stat?.isDirectory() && Date.now() - stat.mtimeMs > day && (await realpath(path)) === path)
        await rm(path, { recursive: true })
    }
  }
  async inspect(paths: string[]): Promise<Selection | 'folder' | null> {
    if (!paths.length) return null
    if (paths.length > 128) throw new Error('Too many files')
    const names: string[] = [],
      keys: string[] = []
    let total = 0
    for (const path of paths) {
      const name = sanitizeInboxFilename(basename(path))
      if (!name || !isAbsolute(path)) throw new Error('Invalid filename')
      const info = await lstat(path)
      if (!info.isFile()) return 'folder'
      let safe = name
      for (
        let n = 1;
        names.some((s) => s.normalize().toLowerCase() === safe.normalize().toLowerCase());
        n++
      )
        safe = formatCollisionFilename(name, n)
      names.push(safe)
      keys.push(JSON.stringify([path, info.size, info.mtimeMs]))
      total += info.size
    }
    const offer = parseFileOffer({ kind: 'files', count: names.length, names, total })
    if (!offer) throw new Error('Invalid file selection')
    return { paths, offer, key: keys.join('\n') }
  }
  async stage(offer: FileOffer): Promise<string[]> {
    const dir = await this.batch()
    return offer.names.map((name) => join(dir, name))
  }
  async finish(
    paths: string[],
    offer: FileOffer,
    download: boolean,
    current: () => boolean,
  ): Promise<string[]> {
    const actual = await this.inspect(paths)
    if (
      !actual ||
      actual === 'folder' ||
      actual.offer.total !== offer.total ||
      paths.some((p, i) => basename(p) !== offer.names[i])
    )
      throw new Error('Incomplete clipboard transfer')
    const result: string[] = []
    for (const path of paths) {
      if (!current()) throw new Error('Transfer cancelled')
      if (!download) {
        await this.system.mark(path)
        result.push(path)
        continue
      }
      for (let i = 0; ; i++) {
        if (!current()) throw new Error('Transfer cancelled')
        const dest = join(this.system.downloads(), formatCollisionFilename(basename(path), i))
        try {
          await copyFile(path, dest, constants.COPYFILE_EXCL)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
          throw error
        }
        await this.system.mark(dest)
        result.push(dest)
        break
      }
    }
    return result
  }
}

interface HostEvents {
  active(): boolean
  grant(grant?: FileGrant): void
  status(s: FileStatus): void
  paste(current: () => boolean): Promise<void>
  focused(): boolean
}
interface Batch {
  id: number
  offer: FileOffer
  paths: string[]
  paste: boolean
  upload: boolean
  phase: 'offered' | 'transferring' | 'finishing' | 'dropped'
}

export class HostClipboardFiles {
  private batch?: Batch
  private known = ''
  private reads = 0
  constructor(
    private readonly shelf: FileShelf,
    private readonly events: HostEvents,
  ) {}
  private current(batch: Batch): boolean {
    return this.batch === batch && this.events.active()
  }
  private say(id: number, status: FileStatus['status'], token?: string): void {
    if (this.events.active())
      this.events.status({ type: 'clipboard.files', id, status, ...(token ? { token } : {}) })
  }
  async look(
    link: ClipTransfer,
    send: boolean,
    current: () => boolean = () => true,
  ): Promise<boolean> {
    const turn = ++this.reads
    const selected = await this.shelf.inspect(await this.shelf.system.read())
    if (!current() || turn !== this.reads || !this.events.active()) return true
    if (!selected) {
      this.known = ''
      return false
    }
    if (selected === 'folder') {
      if (send && this.known !== 'folder') this.say(0, 'folder')
      this.known = 'folder'
      return true
    }
    if (send && selected.key !== this.known) {
      link.offerFiles(selected.offer, false, (id) => {
        this.batch = {
          id,
          offer: selected.offer,
          paths: selected.paths,
          paste: false,
          upload: false,
          phase: 'offered',
        }
      })
    }
    this.known = selected.key
    return true
  }
  offered(offer: FileOffer, id: number, paste: boolean): void {
    if (!this.events.active()) return
    const batch: Batch = { offer, id, paste, paths: [], upload: true, phase: 'offered' }
    this.batch = batch
    void this.shelf
      .stage(offer)
      .then((paths) => {
        if (!this.current(batch)) return
        batch.paths = paths
        this.want(id)
      })
      .catch(() => this.fail(batch))
  }
  want(id: number): void {
    const batch = this.batch
    if (
      !batch ||
      batch.id !== id ||
      !this.current(batch) ||
      batch.phase !== 'offered' ||
      !batch.paths.length
    )
      return
    batch.phase = 'transferring'
    const token = nonce()
    this.events.grant({
      token,
      paths: batch.paths,
      direction: batch.upload ? 'upload' : 'download',
    })
    this.say(id, 'ready', token)
  }
  action(action: FileAction): void {
    const batch = this.batch
    if (!batch || batch.id !== action.id || !this.current(batch)) return
    if (action.action === 'cancel') return this.cancel(batch.id)
    if (action.action === 'show') {
      if (batch.phase === 'dropped') this.shelf.system.show(batch.paths[0]!)
      return
    }
    if (batch.phase !== 'transferring') return
    this.events.grant()
    batch.phase = 'finishing'
    if (!batch.upload) {
      this.batch = undefined
      return
    }
    void this.finish(batch, action.action === 'done').catch(() => this.fail(batch))
  }
  private async finish(batch: Batch, shouldPaste: boolean): Promise<void> {
    const current = () => this.current(batch)
    const paths = await this.shelf.finish(batch.paths, batch.offer, !batch.paste, current)
    if (!current()) return
    if (!batch.paste) {
      batch.paths = paths
      batch.phase = 'dropped'
      this.say(batch.id, 'dropped')
      return
    }
    const selected = await this.shelf.inspect(paths)
    if (!selected || selected === 'folder' || !current()) return
    this.reads++
    await this.shelf.system.write(paths)
    this.known = selected.key
    const focused = () => current() && shouldPaste && this.events.focused()
    if (focused()) await this.events.paste(focused)
    if (current()) {
      this.say(batch.id, focused() ? 'done' : 'stored')
      this.batch = undefined
    }
  }
  private fail(batch: Batch): void {
    if (this.current(batch)) {
      this.cancel(batch.id)
      this.say(batch.id, 'failed')
    }
  }
  cancel(id: number): void {
    if (this.batch?.id !== id) return
    this.batch = undefined
    this.events.grant()
  }
}

export class PageFiles {
  private sources = new Map<string, Selection & { page: number; hostId: string; until: number }>()
  private running = new Map<string, { page: number; controller: AbortController }>()
  constructor(
    private readonly shelf: FileShelf,
    private readonly host: TransferHost,
  ) {}
  async request(page: number, r: PageFileRequest, drop?: string[]): Promise<FileResult> {
    if (!r || typeof r !== 'object') return 'failed'
    if (r.op === 'cancel') {
      const pending = this.running.get(r.token)
      if (pending?.page === page) pending.controller.abort()
      return null
    }
    if (typeof r.hostId !== 'string' || !r.hostId || r.hostId.length > 256) return 'failed'
    if (r.op === 'inspect') {
      if (drop && (!Array.isArray(drop) || !drop.every((p) => typeof p === 'string' && !!p)))
        return 'failed'
      const selected = await this.shelf.inspect(drop ?? (await this.shelf.system.read()))
      if (!selected || selected === 'folder') return selected
      for (const [id, s] of this.sources)
        if (s.until < Date.now() || (s.page === page && s.hostId === r.hostId))
          this.sources.delete(id)
      const source = nonce()
      this.sources.set(source, { ...selected, page, hostId: r.hostId, until: Date.now() + 300000 })
      return { source, offer: selected.offer }
    }
    if (r.op !== 'transfer' || !grantToken(r.token) || this.running.has(r.token)) return 'failed'
    const offer = parseFileOffer(r.offer)
    if (!offer) return 'failed'
    const source = r.source ? this.sources.get(r.source) : null
    if (r.source !== undefined) {
      if (
        !source ||
        source.page !== page ||
        source.hostId !== r.hostId ||
        source.until < Date.now() ||
        JSON.stringify(source.offer) !== JSON.stringify(offer)
      )
        return 'failed'
      this.sources.delete(r.source)
    }
    const controller = new AbortController()
    this.running.set(r.token, { page, controller })
    const current = () => !controller.signal.aborted
    try {
      const paths = source?.paths ?? (await this.shelf.stage(offer))
      if (source) {
        const check = await this.shelf.inspect(paths)
        if (!check || check === 'folder' || check.key !== source.key) return 'failed'
      }
      const saved = []
      for (const [i, name] of offer.names.entries()) {
        const alias = 'rd-clip:' + r.token + ':' + i
        const reveal = await transfer(
          this.host,
          r.hostId,
          source
            ? {
                kind: 'push-file',
                localPath: paths[i]!,
                name,
                filename: name,
                targetDir: alias,
                overwrite: 'rename',
              }
            : { kind: 'pull-file', path: alias, name, destPath: paths[i]! },
          controller.signal,
        )
        saved.push(reveal)
      }
      if (!source) {
        const downloaded = await this.shelf.finish(paths, offer, true, current)
        if (!current()) return 'failed'
        for (const [i, path] of downloaded.entries()) saved[i]?.(path)
        await this.shelf.system.write(downloaded)
      }
      return 'done'
    } finally {
      this.running.delete(r.token)
    }
  }
}
