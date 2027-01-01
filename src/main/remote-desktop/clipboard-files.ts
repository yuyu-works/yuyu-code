import { uriListPaths } from '../attachments'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { commitUploadWithoutOverwrite } from '../../remote-host/file-transfer'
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
import type { ClipTransfer, IncomingClip } from '@shared/remote-desktop-clip'
import { transferFailureOf, TransferFailure } from '../../remote-host/transfer-run'
import { ClipboardBatch, type TransferHost } from './clipboard-transfers'

export class UnsupportedFiles extends Error {}
export const URI_LIST = 'text/uri-list'
export async function localClipboardFiles(
  clipboard: Partial<Pick<Electron.Clipboard, 'read'>> & Pick<Electron.Clipboard, 'has'>,
): Promise<string[]> {
  if (!clipboard.read || !(await clipboard.has(URI_LIST))) return []
  let text = ''
  for (const item of await clipboard.read()) {
    if (!item.types.includes(URI_LIST)) continue
    const list = await item.getType(URI_LIST)
    if (list.size > 1024 * 1024) throw new UnsupportedFiles('File list too long')
    text += (await list.text()) + '\n'
  }
  const entries = text.split(/\r?\n/).filter((line) => !/^\s*(?:#|$)/.test(line))
  const fileUri = /^\s*(?:file|smb|cifs|scp|sftp|ftps?|nfs|afp|(?:web)?davs?):/i
  if (!entries.some((line) => fileUri.test(line))) return []
  const paths = uriListPaths(text)
  if (paths.length !== entries.length || paths.some((path) => /^[\\/]{2}/.test(path)))
    throw new UnsupportedFiles('Not a local file')
  return paths
}
const day = 86400000
const nonce = () => randomBytes(16).toString('hex')
interface FileSystem {
  data(): string
  downloads(): string
  read(): Promise<string[]>
  sequence?(): Promise<number | null>
  write(paths: string[], current: () => boolean, expected: number | null): Promise<void>
  mark(path: string): Promise<void>
  show(path: string): void
}
type Selection = { offer: FileOffer; paths: string[]; versions: FileVersion[] }
type Owned = { path: string; id: string }
const identity = ({ dev, ino }: { dev: bigint; ino: bigint }) =>
  ino ? String(dev) + '/' + String(ino) : ''
const temporaryName = (batch: string) => '.' + basename(batch) + '.tmp'
const journal = (batch: string) => join(batch, temporaryName(batch))
function missing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error
  return undefined
}
/** What a journal says of the temporary file called `name`, or null when it is damaged. */
function recorded(journal: string, name: string): Owned | null {
  try {
    const { path, id } = JSON.parse(journal) as Partial<Owned>
    if (typeof path !== 'string' || typeof id !== 'string') return null
    return isAbsolute(path) && basename(path) === name ? { path, id } : null
  } catch {
    return null
  }
}
async function removeOwned({ path, id }: Owned) {
  const now = await fs.lstat(path, { bigint: true }).catch(missing)
  if (!now) return !!(await fs.stat(dirname(path)).catch(missing))
  if (id && now.isFile() && identity(now) === id) await fs.unlink(path)
  return true
}

export class FileShelf {
  constructor(readonly system: FileSystem) {}
  private async root(): Promise<string> {
    const root = join(await fs.realpath(this.system.data()), 'rd-clipboard')
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(root)).isDirectory() || (await fs.realpath(root)) !== root)
      throw new Error('Invalid clipboard storage')
    return root
  }
  async batch(): Promise<string> {
    const path = join(await this.root(), 'batch-' + nonce())
    await fs.mkdir(path, { mode: 0o700 })
    return path
  }
  async clean(): Promise<void> {
    const root = await this.root()
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^batch-[a-f0-9]{32}$/.test(entry.name)) continue
      const path = join(root, entry.name)
      try {
        const stat = await fs.lstat(path)
        if (!stat.isDirectory() || Date.now() - stat.mtimeMs <= day) continue
        if ((await fs.realpath(path)) !== path) continue
        const record = await fs.readFile(journal(path), 'utf8').catch(missing)
        if (record !== undefined) {
          const name = temporaryName(path)
          const temp = recorded(record, name)
          if (!temp || !(await removeOwned(temp))) {
            // The destination is offline, or the journal does not say where it is. Keep only the
            // journal eligible for the next startup; without it, only files are surely staged ones.
            for (const file of await fs.readdir(path, { withFileTypes: true }))
              if (file.name !== name && (temp || file.isFile()))
                await fs.rm(join(path, file.name), { recursive: true })
            await fs.utimes(path, stat.atime, stat.mtime)
            continue
          }
        }
        await fs.rm(path, { recursive: true })
      } catch {
        // A damaged or inaccessible batch must not block the others.
      }
    }
  }
  async inspect(paths: string[]): Promise<Selection | 'folder' | null> {
    if (!paths.length) return null
    if (paths.length > 128) throw new UnsupportedFiles('Too many files')
    const versions: FileVersion[] = []
    const names: string[] = []
    let total = 0
    for (const path of paths) {
      const name = sanitizeInboxFilename(basename(path))
      if (!name || !isAbsolute(path)) throw new UnsupportedFiles('Invalid filename')
      const info = await fs.lstat(path)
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
      total += info.size
    }
    const offer = parseFileOffer({ kind: 'files', count: names.length, names, total })
    if (!offer) throw new UnsupportedFiles('Invalid file selection')
    return { paths, offer, versions }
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
    saved: string[] = [],
    published?: (path: string) => void,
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
      if (!current()) throw Error('Transfer cancelled')
    }
    for (const path of paths) {
      check()
      await this.system.mark(path)
    }
    check()
    if (!download) return paths
    const dir = this.system.downloads()
    await fs.mkdir(dir, { recursive: true })
    for (const path of paths) {
      check()
      const result = await this.publish(path, dir, check)
      saved.push(result)
      published?.(result)
    }
    return saved
  }

  private async publish(source: string, dir: string, check: () => void): Promise<string> {
    const move = (path: string) => commitUploadWithoutOverwrite(path, dir, basename(source))
    try {
      return (await move(source)).savedPath
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    }
    // The same batch uses one temporary name, moved away before the next file starts.
    check()
    const batch = dirname(source)
    const path = join(dir, temporaryName(batch))
    const file = await fs.open(path, 'wx', 0o600)
    const temp = { path, id: '' }
    try {
      try {
        temp.id = identity(await file.stat({ bigint: true }))
        await fs.writeFile(journal(batch), JSON.stringify(temp), { flush: true, mode: 0o600 })
        await file.writeFile(createReadStream(source))
      } finally {
        await file.close()
      }
      await this.system.mark(path)
      if (identity(await fs.lstat(path, { bigint: true })) !== temp.id)
        throw Error('Temporary file changed')
      check()
      return (await move(path)).savedPath
    } catch (error) {
      await removeOwned(temp)
      throw error
    }
  }
}

interface HostEvents {
  active(): boolean
  grant(grant?: FileGrant): void
  status(s: FileStatus): void
  sequence(): Promise<number | null>
  deliver(
    offer: Omit<IncomingClip, 'signal'>,
    write: (committed: () => void) => Promise<void>,
    done: (pasted: boolean) => void,
  ): Promise<void>
}
interface Batch {
  id: number
  offer: FileOffer
  paths: string[]
  saved?: string[]
  versions?: FileVersion[]
  link?: ClipTransfer
  stamp?: Promise<number | null>
  paste: boolean
  upload: boolean
  phase: 'offered' | 'transferring' | 'finishing' | 'dropped'
}

export class HostClipboardFiles {
  private batch?: Batch
  constructor(
    private readonly shelf: FileShelf,
    private readonly events: HostEvents,
  ) {}
  get activeBatch(): boolean {
    return !!this.batch && this.batch.phase !== 'dropped'
  }
  get finishingDrop(): boolean {
    return !!this.batch?.upload && !this.batch.paste && this.batch.phase === 'finishing'
  }
  private current(batch: Batch): boolean {
    return this.batch === batch && this.events.active()
  }
  private say(id: number, status: FileStatus['status'], detail?: Partial<FileStatus>): void {
    if (this.events.active()) this.events.status({ ...detail, type: 'clipboard.files', id, status })
  }
  async read() {
    try {
      return await this.shelf.inspect(await this.shelf.system.read())
    } catch (error) {
      if (error instanceof UnsupportedFiles) return 'failed' as const
      throw error
    }
  }
  offer(link: ClipTransfer, selected: Selection | 'folder' | 'failed'): boolean {
    if (!this.events.active()) return false
    if (typeof selected === 'string') {
      if (this.batch?.phase === 'offered' && !this.batch.upload) link.cancel()
      this.say(0, selected)
      return true
    }
    let sent = false
    link.offerFiles(selected.offer, false, (id) => {
      sent = true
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
    return sent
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
    if (paste) batch.stamp = this.events.sequence()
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
    this.say(id, 'ready', { token })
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
    const { paths, offer, paste } = batch
    if (!paste) batch.saved = []
    await this.shelf.finish(paths, offer, !paste, current, batch.saved)
    if (!current()) return
    if (batch.saved) {
      batch.paths = batch.saved
      batch.phase = 'dropped'
      this.say(batch.id, 'dropped')
      return
    }
    const stamp = await batch.stamp!
    await this.events.deliver(
      { id: batch.id, current, stamp, paste: shouldPaste },
      async (committed) => {
        await this.shelf.system.write(paths, current, stamp)
        committed()
      },
      (pasted) => {
        this.batch = undefined
        this.say(batch.id, pasted ? 'done' : 'stored')
      },
    )
  }
  private fail(batch: Batch, error: unknown): void {
    if (this.current(batch)) {
      this.cancel(batch.id)
      const savedCount = batch.saved?.length
      const failure = transferFailureOf(error)
      this.say(batch.id, 'failed', savedCount ? { failure, savedCount } : { failure })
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
        batch.finish(batch.awaitingReceipt === 'drop' ? 'unconfirmed' : 'cancelled')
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
      if ((r.op === 'settle') !== !!pending.awaitingReceipt) return 'failed'
      if (r.op === 'cancel') pending.finish('cancelled')
      else if (r.success === null && pending.awaitingReceipt === 'drop')
        pending.finish('unconfirmed')
      else pending.finish(r.success === true ? undefined : (r.failure ?? 'failed'), r.savedCount)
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
        const paths = r.paste || !drop ? await this.shelf.system.read() : drop
        if (
          r.paste &&
          (paths.length !== (drop?.length ?? 0) || paths.some((path, i) => path !== drop?.[i]))
        )
          return 'pasteAgain'
        const selected = await this.shelf.inspect(paths)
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
    const stamp =
      !source && r.expected === undefined
        ? this.shelf.system.sequence?.().catch(() => null)
        : r.expected
    const batch = new ClipboardBatch(page, this.host, progress)
    this.running.set(r.token, batch)
    try {
      const paths = source?.paths ?? (await this.shelf.stage(offer))
      for (const [i, name] of offer.names.entries()) {
        const alias = 'rd-clip:' + r.token + ':' + i
        const expected = source?.versions[i]
        if (expected) {
          const now = await fs.lstat(paths[i]!)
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
        batch.handoff(r.drop)
        return 'done'
      }
      const expected = await stamp
      batch.delivery = this.shelf.finish(paths, offer, true, batch.current, [], batch.settleNext)
      const delivered = await batch.delivery
      // Cancelled as the last file took its name: the file stays, the clipboard is not touched.
      if (!batch.current()) return 'downloaded'
      batch.finish()
      if (expected == null) return 'downloaded'
      const current = () => this.running.get(r.token) === batch
      try {
        await this.shelf.system.write(delivered, current, expected)
        return 'done'
      } catch {
        return 'downloaded'
      }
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
