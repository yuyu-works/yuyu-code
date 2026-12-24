// Keeps the latest page of other hosts' sessions, a folder for each host and a file for each
// session. The files are encrypted with a key of their own that the system's keyring protects;
// without one nothing is kept, since every page can be read from its host again. What the user
// looked at last is each file's modification time, which is 0 for a page read ahead.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmod, mkdir, open, readdir, readFile, rm, stat, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { DEVICE_ID } from '@shared/remote/device'
import type { KnownHost } from '@shared/remote/hosts'
import {
  MAX_PAGE_CHARS,
  PAGE_SESSION_ID,
  type KeptPageInfo,
  type PageToKeep,
} from '@shared/session-pages'
import { writeFileAtomic } from './json-file'
import type { Logger } from './log'
import type { IdentityCipher } from './remote-identity'
import { canProtectSecrets } from './secret-storage'

export const SESSION_PAGES_DIR = 'session-pages'

/** What one host's pages may take. */
export const MAX_HOST_BYTES = 200 * 1024 * 1024

/** The format of the files; those of another are deleted. */
const MAGIC = Buffer.from('YYP1')
const MAGIC_WITH_STATE = Buffer.from('YYP2')
const IV_BYTES = 12
const TAG_BYTES = 16
/** The magic, `updatedAt` and state flags, then what decrypting needs. */
const LEGACY_HEADER_BYTES = MAGIC.length + 8
const HEADER_BYTES = MAGIC_WITH_STATE.length + 8 + 1
const KEY_BYTES = 32

const KEY_FILE = 'key'
const SIGNED_OUT_FILE = 'signed-out.json'
const PAGE_EXTENSION = '.page'

interface Kept {
  size: number
  updatedAt: number
  running: boolean
  waiting: boolean
  /** When the user last looked at it, or 0. */
  viewedAt: number
}

export interface SessionPagesOptions {
  dir: string
  cipher: IdentityCipher
  log: Pick<Logger, 'warn'>
  maxHostBytes?: number
  now?: () => number
}

type PageHost = Pick<KnownHost, 'id' | 'removed' | 'account'>

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
/** An error's kind alone, since its message may name a session. */
const kindOf = (error: unknown): string =>
  (error as NodeJS.ErrnoException).code ?? (error as Error).name

// In hex, since a file system may take ids that differ in case for one.
const fileOf = (sessionId: string): string =>
  `${Buffer.from(sessionId).toString('hex')}${PAGE_EXTENSION}`

function sessionOf(file: string): string | null {
  const id = Buffer.from(file.slice(0, -PAGE_EXTENSION.length), 'hex').toString()
  return PAGE_SESSION_ID.test(id) && fileOf(id) === file ? id : null
}

export class SessionPages {
  private readonly kept = new Map<string, Map<string, Kept>>()
  /** The hosts whose pages may be kept, null until the list of hosts is known. */
  private allowed: Set<string> | null = null
  private hosts: readonly PageHost[] | null = null
  private signedOut = new Set<string>()
  private key: Promise<Buffer | null> | null = null
  /** Writes and deletions, one after another in the order they were asked for. */
  private queue: Promise<unknown>
  private readonly ready: Promise<void>

  constructor(private readonly options: SessionPagesOptions) {
    this.ready = this.scan().catch((error: unknown) => {
      options.log.warn(`Could not read the pages kept of other hosts: ${kindOf(error)}`)
    })
    this.queue = this.ready
  }

  async list(hostId: string): Promise<KeptPageInfo[]> {
    await this.ready
    if (!(await this.dataKey())) return []
    return [...(this.kept.get(hostId) ?? [])].map(
      ([sessionId, { updatedAt, running, waiting }]) => ({
        sessionId,
        updatedAt,
        running,
        waiting,
      }),
    )
  }

  async read(hostId: string, sessionId: string): Promise<string | null> {
    await this.ready
    const kept = this.kept.get(hostId)?.get(sessionId)
    const key = kept && (await this.dataKey())
    // Before the hosts are known, at launch, what an earlier run kept still shows.
    if (!kept || !key || (this.allowed !== null && !this.allows(hostId))) return null
    let data: Buffer
    try {
      data = await readFile(this.path(hostId, sessionId))
    } catch {
      return null
    }
    const text = unseal(key, hostId, sessionId, data)
    if (text === null) {
      await this.run(async () => {
        // A newer page may have taken its place meanwhile.
        if (this.kept.get(hostId)?.get(sessionId) === kept) await this.drop(hostId, sessionId)
      })
      return null
    }
    void this.run(async () => {
      const now = this.kept.get(hostId)?.get(sessionId)
      if (now) await this.stamp(hostId, sessionId, now, this.now())
    })
    return text
  }

  save(hostId: string, page: PageToKeep): Promise<boolean> {
    return this.run(async () => {
      const key = this.allows(hostId) ? await this.dataKey() : null
      if (!key) return false
      const { sessionId, updatedAt, running, waiting } = page
      const data = seal(key, hostId, sessionId, updatedAt, running, waiting, page.text)
      const before = this.kept.get(hostId)?.get(sessionId)
      const viewedAt = page.viewed ? this.now() : (before?.viewedAt ?? 0)
      const kept: Kept = { size: data.length, updatedAt, running, waiting, viewedAt }
      if (!(await this.makeRoom(hostId, sessionId, kept))) return false
      await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
      await mkdir(join(this.options.dir, hostId), { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.path(hostId, sessionId), data, 0o600)
      let pages = this.kept.get(hostId)
      if (!pages) this.kept.set(hostId, (pages = new Map()))
      pages.set(sessionId, kept)
      await this.stamp(hostId, sessionId, kept, viewedAt)
      return true
    }, false)
  }

  remove(hostId: string, sessionIds: readonly string[]): Promise<void> {
    return this.run(async () => {
      for (const sessionId of sessionIds) await this.drop(hostId, sessionId)
    })
  }

  /** The hosts this computer has now: the pages of any other go, those still being written too. */
  hostsChanged(hosts: readonly PageHost[] | null): Promise<void> {
    this.hosts = hosts
    return this.sync()
  }

  /** Signed in to an account: the pages of its hosts may be kept. */
  async signedIn(accountId: string): Promise<void> {
    await this.ready
    if (this.signedOut.delete(accountId)) await this.accountsChanged()
  }

  /** Signed out of an account: the pages of its hosts go, and none are kept until it is back. */
  async signedOutOf(accountId: string): Promise<void> {
    await this.ready
    if (this.signedOut.has(accountId)) return
    this.signedOut.add(accountId)
    await this.accountsChanged()
  }

  /** Waits for what was asked for so far. */
  async flush(): Promise<void> {
    await this.queue
  }

  private async accountsChanged(): Promise<void> {
    const synced = this.sync()
    await this.run(async () => {
      await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
      const text = JSON.stringify([...this.signedOut])
      await writeFileAtomic(join(this.options.dir, SIGNED_OUT_FILE), text, 0o600)
    })
    await synced
  }

  private async sync(): Promise<void> {
    if (this.hosts === null) return
    await this.run(async () => {
      const allowed = new Set(
        (this.hosts ?? [])
          .filter((host) => !host.removed && !(host.account && this.signedOut.has(host.account)))
          .map((host) => host.id),
      )
      // Set in the turn that deletes, so that no write after it brings a page back.
      this.allowed = allowed
      for (const hostId of [...this.kept.keys()]) {
        if (allowed.has(hostId)) continue
        await rm(join(this.options.dir, hostId), { recursive: true, force: true, maxRetries: 3 })
        this.kept.delete(hostId)
      }
    })
  }

  private allows(hostId: string): boolean {
    return this.allowed?.has(hostId) ?? false
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private path(hostId: string, sessionId: string): string {
    return join(this.options.dir, hostId, fileOf(sessionId))
  }

  private run(task: () => Promise<void>): Promise<void>
  private run<T>(task: () => Promise<T>, failed: T): Promise<T>
  private run<T>(task: () => Promise<T>, failed?: T): Promise<T | undefined> {
    const run = this.queue.then(task).catch((error: unknown) => {
      this.options.log.warn(`Could not keep a page of another host: ${kindOf(error)}`)
      return failed
    })
    this.queue = run
    return run
  }

  /**
   * Deletes what was looked at longest ago until `page` fits, first the pages read ahead and never
   * looked at. A page read ahead takes only the place of older ones like it.
   */
  private async makeRoom(hostId: string, sessionId: string, page: Kept): Promise<boolean> {
    const max = this.options.maxHostBytes ?? MAX_HOST_BYTES
    const others = [...(this.kept.get(hostId) ?? [])].filter(([id]) => id !== sessionId)
    let total = others.reduce((sum, [, { size }]) => sum + size, page.size)
    if (total <= max) return true
    const going: string[] = []
    const oldest = others
      .filter(([, o]) => page.viewedAt > 0 || (o.viewedAt === 0 && o.updatedAt < page.updatedAt))
      .sort(([, a], [, b]) => a.viewedAt - b.viewedAt || a.updatedAt - b.updatedAt)
    for (const [id, { size }] of oldest) {
      if (total <= max) break
      going.push(id)
      total -= size
    }
    if (total > max) return false
    for (const id of going) await this.drop(hostId, id)
    return true
  }

  private async stamp(
    hostId: string,
    sessionId: string,
    kept: Kept,
    viewedAt: number,
  ): Promise<void> {
    kept.viewedAt = viewedAt
    const seconds = viewedAt / 1000
    await utimes(this.path(hostId, sessionId), seconds, seconds)
  }

  private async drop(hostId: string, sessionId: string): Promise<void> {
    await unlinkIfThere(this.path(hostId, sessionId))
    this.kept.get(hostId)?.delete(sessionId)
  }

  /** What an earlier run left. Files of another format, and those a crash cut short, go. */
  private async scan(): Promise<void> {
    const { dir } = this.options
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    // An older folder may have been made with wider access.
    await chmod(dir, 0o700)
    this.signedOut = await readSignedOut(join(dir, SIGNED_OUT_FILE))
    for (const hostId of names.filter((name) => DEVICE_ID.test(name))) {
      const pages = new Map<string, Kept>()
      this.kept.set(hostId, pages)
      for (const file of await readdir(join(dir, hostId))) {
        const path = join(dir, hostId, file)
        const sessionId = file.endsWith(PAGE_EXTENSION) ? sessionOf(file) : null
        const kept = sessionId === null ? null : await readKept(path)
        if (sessionId !== null && kept) pages.set(sessionId, kept)
        else await unlinkIfThere(path)
      }
    }
  }

  private dataKey(): Promise<Buffer | null> {
    return (this.key ??= this.loadKey().catch((error: unknown) => {
      this.options.log.warn(`Pages of other hosts are not kept: ${kindOf(error)}`)
      return null
    }))
  }

  private async loadKey(): Promise<Buffer | null> {
    const { dir, cipher } = this.options
    if (!(await canProtectSecrets(cipher))) return null
    const path = join(dir, KEY_FILE)
    let stored: Buffer | null = null
    try {
      stored = await readFile(path)
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    if (stored) {
      const opened = await cipher.decrypt(stored).catch(() => null)
      const key = Buffer.from(opened?.result ?? '', 'base64')
      if (key.length === KEY_BYTES) return key
    }
    // Pages under a key that is gone can never be read.
    for (const [hostId, pages] of this.kept) {
      for (const sessionId of [...pages.keys()]) await this.drop(hostId, sessionId)
    }
    const key = randomBytes(KEY_BYTES)
    const sealed = await cipher.encrypt(key.toString('base64'))
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFileAtomic(path, sealed, 0o600)
    return key
  }
}

async function unlinkIfThere(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

async function readSignedOut(path: string): Promise<Set<string>> {
  try {
    const ids = JSON.parse(await readFile(path, 'utf8')) as unknown
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

async function readKept(path: string): Promise<Kept | null> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(HEADER_BYTES)
    const { bytesRead } = await file.read(header, 0, HEADER_BYTES, 0)
    const legacy = header.subarray(0, MAGIC.length).equals(MAGIC)
    const current = header.subarray(0, MAGIC_WITH_STATE.length).equals(MAGIC_WITH_STATE)
    if ((!legacy && !current) || bytesRead < (legacy ? LEGACY_HEADER_BYTES : HEADER_BYTES))
      return null
    const flags = current ? header[LEGACY_HEADER_BYTES] : 0
    if (flags === undefined || flags & ~3) return null
    const { size, mtimeMs } = await stat(path)
    return {
      size,
      updatedAt: header.readDoubleBE(MAGIC.length),
      running: (flags & 1) !== 0,
      waiting: (flags & 2) !== 0,
      viewedAt: Math.max(0, mtimeMs),
    }
  } finally {
    await file.close()
  }
}

/** What a page is bound to, so that no file passes for another session's or for a newer page. */
const boundTo = (hostId: string, sessionId: string, header: Buffer): Buffer =>
  Buffer.concat([Buffer.from(`${hostId}/${sessionId}/`), header])

function seal(
  key: Buffer,
  hostId: string,
  sessionId: string,
  updatedAt: number,
  running: boolean,
  waiting: boolean,
  text: string,
): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  MAGIC_WITH_STATE.copy(header)
  header.writeDoubleBE(updatedAt, MAGIC_WITH_STATE.length)
  header[LEGACY_HEADER_BYTES] = Number(running) | (Number(waiting) << 1)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(boundTo(hostId, sessionId, header))
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return Buffer.concat([header, iv, cipher.getAuthTag(), body])
}

/** The page's text, or null for a file cut short, changed or of another format. */
function unseal(key: Buffer, hostId: string, sessionId: string, data: Buffer): string | null {
  const legacy = data.subarray(0, MAGIC.length).equals(MAGIC)
  const current = data.subarray(0, MAGIC_WITH_STATE.length).equals(MAGIC_WITH_STATE)
  const headerBytes = legacy ? LEGACY_HEADER_BYTES : HEADER_BYTES
  const prefixBytes = headerBytes + IV_BYTES + TAG_BYTES
  if ((!legacy && !current) || data.length < prefixBytes) return null
  const header = data.subarray(0, headerBytes)
  const iv = data.subarray(headerBytes, headerBytes + IV_BYTES)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
    decipher.setAAD(boundTo(hostId, sessionId, header))
    decipher.setAuthTag(data.subarray(headerBytes + IV_BYTES, prefixBytes))
    const body = decipher.update(data.subarray(prefixBytes))
    return Buffer.concat([body, decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/** The window's arguments, checked. */
export function pageHostId(value: unknown): string {
  if (typeof value !== 'string' || !DEVICE_ID.test(value)) throw new Error('Not a host id')
  return value
}

export function pageSessionId(value: unknown): string {
  if (typeof value !== 'string' || !PAGE_SESSION_ID.test(value)) throw new Error('Not a session id')
  return value
}

export function pageToKeep(value: unknown): PageToKeep {
  const page = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const { updatedAt, viewed, text, running, waiting } = page
  if (
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    typeof viewed !== 'boolean' ||
    (running !== undefined && typeof running !== 'boolean') ||
    (waiting !== undefined && typeof waiting !== 'boolean') ||
    typeof text !== 'string' ||
    text.length > MAX_PAGE_CHARS
  ) {
    throw new Error('Not a page to keep')
  }
  return {
    sessionId: pageSessionId(page.sessionId),
    updatedAt,
    running: running === true,
    waiting: waiting === true,
    viewed,
    text,
  }
}
