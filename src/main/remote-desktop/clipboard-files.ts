import { uriListPaths } from '../attachments'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  rm,
  copyFile,
  readdir,
  realpath,
  link,
  mkdtemp,
  unlink,
} from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { formatCollisionFilename, sanitizeInboxFilename } from '@shared/remote/inbox'
import {
  grantToken,
  matchesVersion,
  type FileVersion,
  parseFileOffer,
  type FileAction,
  type FileGrant,
  type FileOffer,
  type FileResult,
  type FileProgress,
  type FileSelection,
  type FileStatus,
  type PageFileRequest,
} from '@shared/remote-desktop-files'
import type { ClipTransfer } from '@shared/remote-desktop-clip'
import type { RemoteTransferFailure } from '@shared/remote/transfers'
import { transferFailureOf, TransferFailure } from '../../remote-host/transfer-run'
import { ClipboardBatch, type TransferHost } from './clipboard-transfers'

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
type Selection = { offer: FileOffer; paths: string[]; versions: FileVersion[]; key: string }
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
    const versions: FileVersion[] = []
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
      versions.push({ size: info.size, mtimeMs: info.mtimeMs })
      keys.push(JSON.stringify([path, info.size, info.mtimeMs]))
      total += info.size
    }
    const offer = parseFileOffer({ kind: 'files', count: names.length, names, total })
    if (!offer) throw new Error('Invalid file selection')
    return { paths, offer, versions, key: keys.join('\n') }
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
    commit?: (paths: string[]) => Promise<void>,
  ): Promise<string[]> {
    const actual = await this.inspect(paths)
    if (
      !actual ||
      actual === 'folder' ||
      actual.offer.total !== offer.total ||
      paths.some((p, i) => basename(p) !== offer.names[i])
    )
      throw new Error('Incomplete clipboard transfer')
    const check = () => {
      if (!current()) throw new Error('Transfer cancelled')
    }
    check()
    if (!download) {
      for (const path of paths) {
        await this.system.mark(path)
        check()
      }
      return paths
    }
    const dir = this.system.downloads()
    await mkdir(dir, { recursive: true })
    // Prepare every file on the destination volume before publishing any final name.
    const staging = await mkdtemp(join(dir, '.rd-clip-'))
    const temporary = paths.map((_, i) => join(staging, String(i)))
    const result: string[] = []
    try {
      for (const [i, path] of paths.entries()) {
        check()
        await copyFile(path, temporary[i]!, constants.COPYFILE_EXCL)
        check()
        await this.system.mark(temporary[i]!)
      }
      for (const [i, name] of offer.names.entries()) {
        for (let n = 0; ; n++) {
          check()
          const dest = join(dir, formatCollisionFilename(name, n))
          try {
            await link(temporary[i]!, dest)
            result.push(dest)
            break
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          }
        }
      }
      check()
      await commit?.(result)
      return result
    } catch (error) {
      // Keep a reference to each inode until the batch commits. Never remove a replacement.
      for (const [i, path] of result.entries()) {
        const original = await lstat(temporary[i]!, { bigint: true }).catch(() => null)
        const now = await lstat(path, { bigint: true }).catch(() => null)
        if (original?.ino && now?.ino === original.ino && now.dev === original.dev)
          await unlink(path).catch(() => {})
      }
      throw error
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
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
  versions?: FileVersion[]
  link?: ClipTransfer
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
  private say(
    id: number,
    status: FileStatus['status'],
    token?: string,
    failure?: RemoteTransferFailure,
  ): void {
    if (this.events.active())
      this.events.status({
        type: 'clipboard.files',
        id,
        status,
        ...(failure ? { failure } : {}),
        ...(token ? { token } : {}),
      })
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
    if (send && selected.key !== this.known) this.offer(link, selected)
    this.known = selected.key
    return true
  }
  private offer(link: ClipTransfer, selected: Selection): void {
    link.offerFiles(selected.offer, false, (id) => {
      this.batch = {
        id,
        offer: selected.offer,
        paths: selected.paths,
        versions: selected.versions,
        link,
        paste: false,
        upload: false,
        phase: 'offered',
      }
    })
  }
  private async refresh(batch: Batch, link: ClipTransfer): Promise<void> {
    const next = await this.shelf.inspect(batch.paths)
    if (!this.current(batch)) return
    if (!next || next === 'folder') throw new TransferFailure('changed', 'The files changed')
    this.offer(link, next)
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
      .catch((error) => this.fail(batch, error))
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
      versions: batch.versions,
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
    if (action.action === 'refresh') {
      if (!batch.link) return
      batch.phase = 'finishing'
      this.events.grant()
      void this.refresh(batch, batch.link).catch((error) => this.fail(batch, error))
      return
    }
    this.events.grant()
    batch.phase = 'finishing'
    if (!batch.upload) {
      this.batch = undefined
      return
    }
    void this.finish(batch, action.action === 'done').catch((error) => this.fail(batch, error))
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
  private fail(batch: Batch, error: unknown): void {
    if (this.current(batch)) {
      this.cancel(batch.id)
      this.say(batch.id, 'failed', undefined, transferFailureOf(error))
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
  private inspecting = new Map<string, symbol>()
  private running = new Map<string, ClipboardBatch>()
  constructor(
    private readonly shelf: FileShelf,
    private readonly host: TransferHost,
  ) {}
  private remember(page: number, hostId: string, selected: Selection): FileSelection {
    for (const [id, s] of this.sources) if (s.until < Date.now()) this.sources.delete(id)
    const source = nonce()
    this.sources.set(source, { ...selected, page, hostId, until: Date.now() + 300000 })
    return { source, offer: selected.offer }
  }
  close(page: number): void {
    for (const key of this.inspecting.keys())
      if (key.startsWith(page + ':')) this.inspecting.delete(key)
    for (const [id, source] of this.sources) if (source.page === page) this.sources.delete(id)
    for (const [token, batch] of this.running)
      if (batch.page === page) {
        batch.finish('cancelled')
        this.running.delete(token)
      }
  }
  async request(
    page: number,
    r: PageFileRequest,
    drop?: string[],
    progress?: FileProgress,
  ): Promise<FileResult> {
    if (!r || typeof r !== 'object') return 'failed'
    if (r.op === 'cancel' || r.op === 'retry' || r.op === 'settle') {
      const pending = this.running.get(r.token)
      if (!pending || pending.page !== page) return 'failed'
      if (r.op === 'retry') return pending.retry() ? 'done' : 'failed'
      if (r.op === 'settle' && !pending.awaitingReceipt) return 'failed'
      pending.finish(
        r.op === 'cancel' ? 'cancelled' : r.success === true ? undefined : (r.failure ?? 'failed'),
      )
      this.running.delete(r.token)
      return null
    }
    if (typeof r.hostId !== 'string' || !r.hostId || r.hostId.length > 256) return 'failed'
    if (r.op === 'inspect') {
      if (drop && (!Array.isArray(drop) || !drop.every((p) => typeof p === 'string' && !!p)))
        return 'failed'
      const key = page + ':' + r.hostId
      const turn = Symbol()
      this.inspecting.set(key, turn)
      for (const [id, s] of this.sources)
        if (s.page === page && s.hostId === r.hostId) this.sources.delete(id)
      try {
        const selected = await this.shelf.inspect(drop ?? (await this.shelf.system.read()))
        if (this.inspecting.get(key) !== turn) return 'cancelled'
        if (!selected || selected === 'folder') return selected
        return this.remember(page, r.hostId, selected)
      } finally {
        if (this.inspecting.get(key) === turn) this.inspecting.delete(key)
      }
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
    const batch = new ClipboardBatch(page, this.host, progress)
    this.running.set(r.token, batch)
    try {
      const paths = source?.paths ?? (await this.shelf.stage(offer))
      for (const [i, name] of offer.names.entries()) {
        const alias = 'rd-clip:' + r.token + ':' + i
        const expected = source?.versions[i]
        if (expected) {
          const now = await lstat(paths[i]!)
          if (!now.isFile() || !matchesVersion(now, expected))
            throw new TransferFailure('changed', 'The selected file changed')
        }
        await batch.transfer(
          r.hostId,
          source
            ? {
                kind: 'push-file',
                localPath: paths[i]!,
                expected,
                name,
                filename: name,
                targetDir: alias,
                overwrite: 'rename',
              }
            : { kind: 'pull-file', path: alias, name, destPath: paths[i]! },
        )
      }
      if (!batch.current()) return 'cancelled'
      if (source) {
        // The remote side still has to mark and publish its staged files.
        batch.awaitingReceipt = true
      } else {
        const delivered = await this.shelf.finish(paths, offer, true, batch.current, (paths) =>
          this.shelf.system.write(paths),
        )
        batch.finish(undefined, delivered)
      }
      return 'done'
    } catch (error) {
      if (!batch.current()) return 'cancelled'
      const failure = transferFailureOf(error)
      batch.finish(failure)
      if (failure === 'changed' && source) {
        const next = await this.shelf.inspect(source.paths).catch(() => null)
        if (next && next !== 'folder')
          return { failure, updated: this.remember(page, r.hostId, next) }
      }
      return { failure }
    } finally {
      if (!batch.awaitingReceipt && this.running.get(r.token) === batch)
        this.running.delete(r.token)
    }
  }
}
