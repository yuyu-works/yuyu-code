// The copies of attachments that links sent to an agent point to, in attachments/sent/, named by
// SHA-256 and extension, so sessions that sent the same file share one. A copy stays as long as
// something refers to it. It goes with the last session that does, when that is gone for good; if
// it could still be imported again, the copy goes a while after it was last sent, as any that
// nothing refers to. When what refers to them cannot be told, all stay.

import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { mapLimit } from './map-limit'
import { JsonFile, notifyStorageWrite, type LoadStatus, type LogFn } from './storage'
import { addSentHashes, type SentRefsPage } from './threads/sent-refs'

/** Once the host is up, so the sweep never slows a start. */
const SWEEP_DELAY_MS = 30_000
const STAT_LIMIT = 8
const COPY_NAME = /^([0-9a-f]{64})(?:\.[a-z0-9]+)?$/
/** The lists of sessions, returned messages and drafts, and the threads, moved aside as damaged. */
const MOVED_ASIDE = /^(?:sessions\.json|returned\.json|attachments\.json|threads\.db)\.corrupt-/
const KEPT_FILE = 'sent-kept.json'
const KEPT_CORRUPT = /^sent-kept\.json\.corrupt-/
const HASH_VALUE = /^[0-9a-f]{64}$/
/** The files in state/ that `addFromState` skips (live session state or kept-hash index). */
const IN_SESSIONS: ReadonlySet<string> = new Set(['sessions.json', 'returned.json', KEPT_FILE])

interface SentKeptFile {
  version: 1
  /** Copies that an importable session outside Kettu may still name; wait for a sweep. */
  hashes: string[]
}

function parseSentKeptFile(data: Record<string, unknown>): SentKeptFile | string {
  if (!Array.isArray(data.hashes)) return 'hashes is not a list'
  const hashes: string[] = []
  for (const item of data.hashes) {
    if (typeof item !== 'string' || !HASH_VALUE.test(item)) {
      return 'hashes contains an invalid hash'
    }
    hashes.push(item)
  }
  return { version: 1, hashes }
}

/** What the sessions hold beside their stored threads. */
export interface SessionSentRefs {
  /** How the session list was read; the messages kept for a composer count with it. */
  status: LoadStatus
  /** Named by what is not stored yet: threads in memory, queued and returned messages. */
  hashes: ReadonlySet<string>
  /** The sessions whose messages only a stored thread can tell. */
  stored: ReadonlySet<string>
  /** Whether any listed session was imported and has not been opened yet. */
  hasUnopenedImported?: boolean
}

export interface SentRefSources {
  threads: { sentRefs(after: string | null): Promise<SentRefsPage> } | null
  sessions: () => SessionSentRefs
}

export interface SentCopiesOptions {
  dir: string
  /** The folder of the host's own files, state/. */
  stateDir: string
  maxAgeMs: number
  log: LogFn
  now: () => number
  /** The copies that drafts point to, as after an edit of a sent message. */
  drafts: () => ReadonlySet<string>
}

/**
 * Whether a list that says what is in use was ever moved aside as damaged, also when that cannot be
 * told: what it held is not known, and it may still be brought back.
 */
export async function listMovedAside(stateDir: string, extra?: RegExp): Promise<boolean> {
  const names = await readdir(stateDir).catch(() => null)
  return !names || names.some((name) => MOVED_ASIDE.test(name) || (extra?.test(name) ?? false))
}

export class SentCopies {
  private sources: SentRefSources | null = null
  /** Who sent each copy since the host started; null for a workflow task. */
  private readonly sentTo = new Map<string, Set<string | null>>()
  private readonly locks = new Map<string, Promise<void>>()
  /** Copies that an importable session outside Kettu may still name, persisted across restarts. */
  private readonly keptFile: JsonFile<SentKeptFile>
  private readonly kept = new Set<string>()
  private keptLoaded = false
  /** Leaves immediate deletions to a later start's sweep when kept hashes are unsure. */
  private keepAll = false
  private readonly pendingKeeps = new Set<Promise<void>>()
  /** Named by a deleted session, and not looked at yet. */
  private leaving = new Set<string>()
  private work: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly options: SentCopiesOptions) {
    this.keptFile = new JsonFile<SentKeptFile>({
      file: path.join(options.stateDir, KEPT_FILE),
      version: 1,
      migrations: {},
      parse: parseSentKeptFile,
      empty: () => ({ version: 1, hashes: [] }),
      log: options.log,
      now: options.now,
      // Written at once: a quit or crash right after keeping a copy must not lose the record.
      debounceMs: 0,
    })
  }

  /** Reads the copies kept for importable sessions outside Kettu. */
  async load(): Promise<void> {
    try {
      const data = await this.keptFile.load()
      for (const hash of data.hashes) this.kept.add(hash)
      if (this.keptFile.status === 'missing') {
        await this.keepExistingOnDisk(true)
        await this.keptFile.flush()
      }
    } catch (error) {
      this.keepAll = true
      this.options.log(
        'warn',
        `Sent files stay until a sweep, since ${KEPT_FILE} could not be read: ${(error as Error).message}`,
      )
      // Fold every copy currently on disk into `kept` so a later write cannot drop earlier hashes;
      // if the folder itself cannot be read, leave sent-kept.json untouched this run.
      if (!(await this.keepExistingOnDisk(true))) {
        this.keptFile.readOnly = true
      } else {
        await this.keptFile.flush()
      }
    }
    this.keptLoaded = true
  }

  /** Waits for pending keep lookups and writes any updated kept-hash index to disk. */
  async flush(): Promise<void> {
    await this.drainPendingKeeps()
    await this.keptFile.flush()
  }

  use(sources: SentRefSources): void {
    this.sources = sources
  }

  /** Removes the old copies nothing refers to, once, a while from now. */
  start(delayMs = SWEEP_DELAY_MS): void {
    this.timer ??= setTimeout(() => void this.sweep(), delayMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.sources = null
  }

  /** Writes a copy that `sessionId` sends, and returns its path. */
  async write(name: string, data: Uint8Array, sessionId: string | null): Promise<string> {
    const { dir, now } = this.options
    const file = path.join(dir, name)
    const hash = hashOf(name)
    // Before the bytes are there: the message that names them is stored only later.
    if (hash) {
      const senders = this.sentTo.get(hash) ?? new Set()
      this.sentTo.set(hash, senders.add(sessionId))
    }
    await this.locked(hash ?? name, async () => {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        await writeFile(file, data, { mode: 0o600 })
        notifyStorageWrite(file, true)
      } catch (error) {
        notifyStorageWrite(file, false, error)
        throw error
      }
      const at = new Date(now())
      await utimes(file, at, at)
    })
    return file
  }

  /** The sessions are gone for good, and their threads, which named `hashes`, with them. */
  sessionsRemoved(sessionIds: readonly string[], hashes: readonly string[]): Promise<void> {
    for (const hash of hashes) this.leaving.add(hash)
    for (const [hash, senders] of this.sentTo) {
      for (const sessionId of sessionIds) if (senders.delete(sessionId)) this.leaving.add(hash)
      if (senders.size === 0) this.sentTo.delete(hash)
    }
    return this.leaving.size === 0 ? this.work : this.enqueue(() => this.removeLeaving())
  }

  /**
   * The sessions left Kettu while an agent may still hold them to be imported again. Their files
   * wait for a later start's sweep, even if another session that sent the same file is deleted.
   */
  sessionsLeft(sessionIds: readonly string[], hashes: readonly string[] = []): void {
    const add: string[] = [...hashes]
    for (const [hash, senders] of this.sentTo) {
      let matched = false
      for (const sessionId of sessionIds) {
        if (senders.delete(sessionId)) matched = true
      }
      if (matched) add.push(hash)
      if (senders.size === 0) this.sentTo.delete(hash)
    }
    this.keepHashes(add)
  }

  /**
   * Keeps the copies a still-listed session may have left in a replaced upstream session, both
   * those already known (`hashes`) and any it sent since this start.
   */
  keepSession(sessionId: string, hashes: Iterable<string> = []): void {
    const add: string[] = [...hashes]
    for (const [hash, senders] of this.sentTo) {
      if (senders.has(sessionId)) add.push(hash)
    }
    this.keepHashes(add)
  }

  /** Marks sent copies as possibly named by an importable session outside Kettu. */
  keepHashes(hashes: Iterable<string>): void {
    let changed = false
    for (const hash of hashes) {
      const normalized = hash.toLowerCase()
      if (HASH_VALUE.test(normalized) && !this.kept.has(normalized)) {
        this.kept.add(normalized)
        changed = true
      }
    }
    if (changed) this.saveKept()
  }

  /** Leaves immediate deletions to a later start's sweep when kept hashes cannot be read. */
  keepAllUntilSweep(): void {
    this.keepAll = true
    const tracked: Promise<void> = this.keepExistingOnDisk(false)
      .then(
        () => {},
        () => {
          this.keepAll = true
        },
      )
      .finally(() => {
        this.pendingKeeps.delete(tracked)
      })
    this.pendingKeeps.add(tracked)
  }

  /** Registers an in-flight keep lookup so deletions and shutdown wait for its hashes. */
  trackKeep(pending: Promise<void>): void {
    const tracked: Promise<void> = pending
      .catch(() => {
        this.keepAllUntilSweep()
      })
      .finally(() => {
        this.pendingKeeps.delete(tracked)
      })
    this.pendingKeeps.add(tracked)
  }

  private async drainPendingKeeps(): Promise<void> {
    while (this.pendingKeeps.size > 0) {
      await Promise.allSettled([...this.pendingKeeps])
    }
  }

  /**
   * Records every sent copy currently in `attachments/sent/` into `kept` and saves the list. When
   * the folder cannot be read (other than not existing), falls back to `keepAll` without writing.
   */
  private async keepExistingOnDisk(saveWhenEmpty: boolean): Promise<boolean> {
    const names = await this.namesOrNull()
    if (names === null) {
      this.keepAll = true
      return false
    }
    let changed = false
    for (const name of names) {
      const hash = hashOf(name)
      if (hash !== null && !this.kept.has(hash)) {
        this.kept.add(hash)
        changed = true
      }
    }
    if (changed || saveWhenEmpty) this.saveKept()
    return true
  }

  sweep(): Promise<void> {
    return this.enqueue(async () => {
      const cutoff = this.options.now() - this.options.maxAgeMs
      const old = (
        await mapLimit(await this.names(), STAT_LIMIT, async (name) =>
          (await this.sentBefore(name, cutoff)) ? [name] : [],
        )
      ).flat()
      if (old.length > 0 && !(await listMovedAside(this.options.stateDir))) {
        await this.drainPendingKeeps()
        const refs = await this.references()
        // A list that is not there says nothing of the sessions these were sent in.
        if (refs && refs.status !== 'missing') {
          const respectKept = refs.hasUnopenedImported
          if (!respectKept || (await this.canRemoveLeaving())) {
            await this.remove(old, refs.hashes, cutoff, respectKept)
          }
        }
      }
      await this.pruneKept()
    })
  }

  private async removeLeaving(): Promise<void> {
    // Several deletions in a row are one look at the threads.
    const leaving = this.leaving
    if (leaving.size === 0) return
    this.leaving = new Set()
    await this.drainPendingKeeps()
    if (!(await this.canRemoveLeaving())) return
    const names = (await this.names()).filter((name) => {
      const hash = hashOf(name)
      return hash !== null && leaving.has(hash) && !this.kept.has(hash)
    })
    if (names.length === 0) return
    const refs = await this.references()
    if (refs) await this.remove(names, refs.hashes, null, true)
  }

  private async canRemoveLeaving(): Promise<boolean> {
    if (!this.keptLoaded || this.keepAll) return false
    if (this.keptFile.status === 'corrupt' || this.keptFile.status === 'newer') return false
    if (await listMovedAside(this.options.stateDir, KEPT_CORRUPT)) return false
    return true
  }

  private saveKept(): void {
    if (this.keptFile.readOnly) {
      this.keepAll = true
      return
    }
    this.keptFile.save({ version: 1, hashes: [...this.kept].sort() })
  }

  /** Drops kept hashes whose files are already gone from attachments/sent/. */
  private async pruneKept(): Promise<void> {
    if (!this.keptLoaded || this.keepAll || this.kept.size === 0 || this.keptFile.readOnly) return
    if (this.keptFile.status === 'corrupt' || this.keptFile.status === 'newer') return
    await this.drainPendingKeeps()
    if (this.keepAll) return
    const names = await this.namesOrNull()
    if (names === null) return
    const present = new Set<string>()
    for (const name of names) {
      const hash = hashOf(name)
      if (hash !== null) present.add(hash)
    }
    let changed = false
    for (const hash of [...this.kept]) {
      if (!present.has(hash) && !this.sentTo.has(hash)) {
        this.kept.delete(hash)
        changed = true
      }
    }
    if (changed) this.saveKept()
  }

  private async remove(
    names: readonly string[],
    held: ReadonlySet<string>,
    cutoff: number | null,
    respectKept: boolean,
  ): Promise<void> {
    let removed = 0
    for (const name of names) {
      const hash = hashOf(name)!
      if (held.has(hash)) continue
      await this.locked(hash, async () => {
        // Sent again or kept for an importable session meanwhile.
        if (this.sentTo.has(hash)) return
        if (respectKept && (this.keepAll || this.kept.has(hash))) return
        if (cutoff !== null && !(await this.sentBefore(name, cutoff))) return
        const file = path.join(this.options.dir, name)
        await rm(file, { force: true }).then(
          () => removed++,
          (error: unknown) =>
            this.options.log('warn', `Could not remove ${file}: ${(error as Error).message}`),
        )
      })
    }
    if (removed > 0) {
      this.options.log('info', `Removed ${removed} sent file(s) that no session refers to`)
    }
  }

  /** Every copy something refers to, or null when that cannot be told. */
  private async references(): Promise<{
    hashes: Set<string>
    status: LoadStatus
    hasUnopenedImported: boolean
  } | null> {
    const sources = this.sources
    if (!sources?.threads) return null
    try {
      // Around the reads of what is stored: a thread may be stored and leave memory during them,
      // and a fork may join.
      const before = sources.sessions()
      if (before.status === 'corrupt' || before.status === 'newer') return null
      const hashes = new Set(before.hashes)
      const stored = new Set<string>()
      let after: string | null = null
      do {
        const page: SentRefsPage = await sources.threads.sentRefs(after)
        for (const hash of page.hashes) hashes.add(hash)
        for (const sessionId of page.sessionIds) stored.add(sessionId)
        after = page.after
      } while (after !== null)
      await this.addFromState(hashes)
      const now = sources.sessions()
      // Its thread is gone, as after the database was damaged, but the session is still there.
      for (const sessionId of before.stored) {
        if (!stored.has(sessionId) && now.stored.has(sessionId)) return null
      }
      for (const hash of now.hashes) hashes.add(hash)
      for (const hash of this.options.drafts()) hashes.add(hash)
      return {
        hashes,
        status: before.status,
        hasUnopenedImported: Boolean(before.hasUnopenedImported || now.hasUnopenedImported),
      }
    } catch (error) {
      this.options.log(
        'warn',
        `Sent files stay, since what refers to them could not be read: ${(error as Error).message}`,
      )
      return null
    }
  }

  /**
   * Adds the copies the other files in state/ name: a Bot's job that waits for its session, a
   * Routine and a workflow keep prompts of their own, a list of drafts from a newer app was not
   * read, and a list moved aside is there with what it held.
   */
  private async addFromState(hashes: Set<string>): Promise<void> {
    const { stateDir } = this.options
    for (const entry of await readdir(stateDir, { withFileTypes: true })) {
      if (entry.isDirectory() || !entry.name.endsWith('.json') || IN_SESSIONS.has(entry.name)) {
        continue
      }
      addSentHashes(await readFile(path.join(stateDir, entry.name), 'utf8'), hashes)
    }
  }

  private enqueue(run: () => Promise<void>): Promise<void> {
    this.work = this.work.then(run).catch((error: unknown) => {
      this.options.log('warn', `Could not clear sent files: ${(error as Error).message}`)
    })
    return this.work
  }

  private async names(): Promise<string[]> {
    return (await this.namesOrNull()) ?? []
  }

  private async namesOrNull(): Promise<string[] | null> {
    try {
      const entries = await readdir(this.options.dir, { withFileTypes: true })
      return entries.filter((e) => e.isFile() && hashOf(e.name) !== null).map((e) => e.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      return null
    }
  }

  private sentBefore(name: string, cutoff: number): Promise<boolean> {
    return stat(path.join(this.options.dir, name)).then(
      (info) => info.mtimeMs < cutoff,
      () => false,
    )
  }

  private async locked(key: string, run: () => Promise<void>): Promise<void> {
    const turn = (this.locks.get(key) ?? Promise.resolve()).then(run)
    const settled = turn.catch(() => {})
    this.locks.set(key, settled)
    try {
      await turn
    } finally {
      if (this.locks.get(key) === settled) this.locks.delete(key)
    }
  }
}

function hashOf(name: string): string | null {
  return COPY_NAME.exec(name)?.[1] ?? null
}
