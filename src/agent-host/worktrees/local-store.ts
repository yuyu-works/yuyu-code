// Only the host reads these files. Neither their names nor their contents belong in Git.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises'
import path from 'node:path'
import { SAVED_COMMITS_DAYS } from '@shared/git'
import type { WorktreeRecord } from '../storage'

export const FILE_LIMIT = 5 * 1024 * 1024
export const TOTAL_LIMIT = 50 * 1024 * 1024
const DAYS = SAVED_COMMITS_DAYS * 86400000
const HEX = /^[0-9a-f]{64}$/
const INDEX = 'index.json'

export interface LocalFile {
  repo: string
  name: string
  mode: number
  size: number
  hash: string
}

interface Index {
  folder: string
  saved: number
  files: LocalFile[]
}

export function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw new Error('Cannot verify local files')
}

const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

/** Older records have no nonce. Newly created trees may reuse both the path and branch. */
function key(project: string, record: WorktreeRecord): string {
  return digest(
    JSON.stringify([project, record.path, record.localFilesId ?? [record.branch, record.baseOid]]),
  )
}

export async function info(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
  requireSafe((await lstat(dir)).isDirectory())
  if (process.platform !== 'win32') await chmod(dir, 0o700)
}

/** Never traverse a link in a relative path, including one checked out on a new branch. */
export async function localPath(root: string, name: string, create = false): Promise<string> {
  requireSafe(path.isAbsolute(root) && (await lstat(root)).isDirectory())
  const parts = name.split('/')
  let dir = root
  for (const [i, part] of parts.entries()) {
    requireSafe(part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
    if (process.platform === 'win32') requireSafe(!/[\\:]|[. ]$/.test(part))
    dir = path.join(dir, part)
    if (i === parts.length - 1) break
    if (create)
      await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    const parent = await info(dir)
    requireSafe(parent === null || parent.isDirectory())
  }
  return dir
}

/** Stream even very large files: an identical project copy does not count against the limit. */
export async function fingerprint(file: string) {
  const before = await lstat(file)
  requireSafe(before.isFile())
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(65536)
    let size = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      size += bytesRead
      requireSafe(size <= before.size)
      hash.update(buffer.subarray(0, bytesRead))
    }
    const after = await handle.stat()
    requireSafe(
      size === before.size && before.ino === after.ino && before.ctimeMs === after.ctimeMs,
    )
    return { size, mode: before.mode & 0o777, hash: hash.digest('hex') }
  } finally {
    await handle.close()
  }
}

async function write(file: string, data: Buffer | string, mode: number): Promise<void> {
  const temp = path.join(path.dirname(file), '.local-' + randomBytes(12).toString('hex'))
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
      await handle.chmod(mode)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

async function contents(file: string, entry: LocalFile): Promise<Buffer> {
  const stat = await lstat(file)
  requireSafe(stat.isFile() && stat.size === entry.size && stat.size <= FILE_LIMIT)
  const data = await readFile(file)
  requireSafe(digest(data) === entry.hash)
  return data
}

/** A damaged or unexpected entry must not be treated as an empty or expired snapshot. */
async function readIndex(dir: string, verify = true): Promise<Index> {
  requireSafe((await lstat(dir)).isDirectory())
  const index = path.join(dir, INDEX)
  requireSafe((await lstat(index)).isFile())
  const parsed: Index = JSON.parse(await readFile(index, 'utf8'))
  requireSafe(path.isAbsolute(parsed.folder) && Number.isSafeInteger(parsed.saved))
  requireSafe(Array.isArray(parsed.files) && parsed.files.length > 0)
  const known = new Set([INDEX])
  let total = 0
  for (const file of parsed.files) {
    requireSafe(HEX.test(file.hash) && path.isAbsolute(file.repo) && typeof file.name === 'string')
    requireSafe(Number.isInteger(file.mode) && file.mode >= 0 && file.mode <= 0o777)
    total += file.size
    requireSafe(total <= TOTAL_LIMIT)
    if (verify) await contents(path.join(dir, file.hash), file)
    known.add(file.hash)
  }
  requireSafe((await readdir(dir)).every((name) => known.has(name)))
  return parsed
}

export class LocalStore {
  private readonly root: string | undefined
  private readonly busy = new Set<string>()

  constructor(
    data: string | undefined,
    private readonly now: () => number,
  ) {
    this.root = data && path.join(data, 'worktree-files')
  }

  private async using<T>(dir: string, fn: () => Promise<T>): Promise<T> {
    requireSafe(!this.busy.has(dir))
    this.busy.add(dir)
    try {
      return await fn()
    } finally {
      this.busy.delete(dir)
    }
  }

  /** A failed cleanup can leave a snapshot behind. When the whole tree is still
   * present its contents take precedence. Let the old version expire normally. */
  async retire(project: string, record: WorktreeRecord): Promise<void> {
    const root = this.root
    if (!root || !(await info(root))) return
    requireSafe((await lstat(root)).isDirectory())
    const dir = path.join(root, key(project, record))
    await this.using(dir, async () => {
      if (!(await info(dir))) return
      requireSafe((await readIndex(dir)).folder === record.path)
      await rename(dir, path.join(root, randomBytes(32).toString('hex')))
    })
  }

  async save(
    project: string,
    record: WorktreeRecord,
    files: LocalFile[],
    sources: Map<string, string>,
    whole: boolean,
  ): Promise<() => Promise<void>> {
    const root = this.root
    requireSafe(root)
    const relative = path.relative(await realpath(record.path), await realpath(path.dirname(root)))
    requireSafe(
      relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
    )
    await privateDir(root)
    const dir = path.join(root, key(project, record))
    let expected = files
    const check = async () => {
      const saved = await readIndex(dir)
      requireSafe(
        saved.folder === record.path && JSON.stringify(saved.files) === JSON.stringify(expected),
      )
    }
    await this.using(dir, async () => {
      const existing = (await info(dir)) ? await readIndex(dir) : null
      if (existing) {
        requireSafe(existing.folder === record.path)
        if (!whole) {
          // Earlier parts of a task may already be gone. Never replace their only copy.
          const known = new Set(existing.files.map((file) => JSON.stringify(file)))
          requireSafe(files.every((file) => known.has(JSON.stringify(file))))
          expected = existing.files
        }
        if (JSON.stringify(existing.files) === JSON.stringify(expected)) {
          await write(
            path.join(dir, INDEX),
            JSON.stringify({ ...existing, saved: this.now() }),
            0o600,
          )
          return
        }
      }
      const staging = path.join(root, '.saving-' + randomBytes(16).toString('hex'))
      await mkdir(staging, { mode: 0o700 })
      try {
        for (const file of files) {
          const dest = path.join(staging, file.hash)
          if (await info(dest)) continue
          if (existing?.files.some((saved) => saved.hash === file.hash)) {
            await link(path.join(dir, file.hash), dest)
          } else {
            await write(dest, await contents(sources.get(file.hash)!, file), 0o600)
          }
        }
        await write(
          path.join(staging, INDEX),
          JSON.stringify({ folder: record.path, saved: this.now(), files }),
          0o600,
        )
        if (existing) await rename(dir, path.join(root, randomBytes(32).toString('hex')))
        await rename(staging, dir)
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    })
    return check
  }

  async restore(
    project: string,
    previous: WorktreeRecord,
    next: WorktreeRecord,
    created: ReadonlySet<string>,
  ): Promise<number> {
    const root = this.root
    if (!root || !(await info(root))) return 0
    requireSafe((await lstat(root)).isDirectory())
    const dir = path.join(root, key(project, previous))
    return this.using(dir, async () => {
      if (!(await info(dir))) return 0
      const saved = await readIndex(dir)
      requireSafe(saved.folder === previous.path)
      const targets = next.repositories?.length
        ? next.repositories
        : [{ repo: project, path: next.path }]
      let kept = 0
      for (const file of saved.files) {
        const target = targets.find((part) => part.repo === file.repo)
        if (!target || !created.has(target.path)) {
          // Missing files can be deliberate deletions. Never recreate them in a live tree.
          try {
            requireSafe(target)
            await contents(await localPath(target.path, file.name), file)
          } catch {
            kept++
          }
          continue
        }
        const dest = await localPath(target.path, file.name, true)
        const existing = await info(dest)
        requireSafe(!existing || existing.isFile())
        await write(dest, await contents(path.join(dir, file.hash), file), file.mode)
        await contents(dest, file)
      }
      if (!kept) await rm(dir, { recursive: true })
      return kept
    })
  }

  async sweep(gone: (folder: string) => Promise<boolean>): Promise<void> {
    const root = this.root
    if (!root || !(await info(root))?.isDirectory()) return
    for (const id of await readdir(root)) {
      if (!HEX.test(id)) continue
      const dir = path.join(root, id)
      await this.using(dir, async () => {
        const saved = await readIndex(dir, false)
        if (this.now() - saved.saved >= DAYS && (await gone(saved.folder))) {
          await readIndex(dir)
          await rm(dir, { recursive: true })
        }
      }).catch(() => {})
    }
  }
}
