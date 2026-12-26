// Rows of a live database that this version cannot read, such as those a newer one wrote. They stay
// in it as they are, so a version that reads them has them back. The user is told of a copy of them
// beside it, and until they remove that nothing is cleaned up because what the rows stand for seems
// to be gone. The rows of a removed copy are noted, and hold nothing back again.

import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { UnreadableKind, UnreadableNotice } from '@shared/unreadable'
import { corruptName, writeFileAtomic, writeFileAtomicExclusive, type LogFn } from './storage'
import type { UnreadableSource } from './unreadable'

const VERSION = 1
/** The rows hold the user's work, so nobody else on the computer gets to read them. */
const PRIVATE = 0o600

interface Row {
  /** A hash of what it holds, which tells it from any other. */
  hash: string
  /** The id it holds, to look it up by; null without one. */
  id: string | null
}

interface Copy {
  /** Beside the database. */
  name: string
  /** Null when the copy does not say, so it may be of any row. */
  rows: Row[] | null
  told?: true
}

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | null)?.code

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRow = (value: unknown): value is Row =>
  isRecord(value) &&
  typeof value.hash === 'string' &&
  (value.id === null || typeof value.id === 'string')

const isCopy = (value: unknown): value is Copy =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  (value.rows === null || (Array.isArray(value.rows) && value.rows.every(isRow)))

function rowOf(value: unknown): Row {
  const id = isRecord(value) ? (value.id ?? value.databaseId) : null
  return {
    hash: createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    id: typeof id === 'string' && id !== '' ? id : null,
  }
}

export class UnreadableRows implements UnreadableSource {
  private copies: Copy[] = []
  /** The rows whose copy the user removed, by their hash. */
  private readonly dealtWith = new Set<string>()
  /** Removing a copy releases cleanup but cannot establish who sent the work. */
  private readonly dealtIds = new Set<string>()
  /** Those that did not read since the start and are not dealt with, by their hash. */
  private readonly found = new Map<string, unknown>()
  /** Written by a newer version, so this one leaves it alone. */
  private newer = false
  /** yuyu: State folder could not be listed on load, so whole-store hold stays until restart. */
  private dirUnread = false
  /** yuyu: Database did not answer `check`, so whole-store hold stays until restart. */
  private unanswered = false
  private started = false
  private writes: Promise<void> = Promise.resolve()
  private readonly dir: string
  private readonly stateFile: string
  /** What the copies are named after. The name of the database itself is for copies of all of it. */
  private readonly copyOf: string

  constructor(
    /** The database whose rows these are. */
    private readonly file: string,
    private readonly kind: UnreadableKind,
    private readonly log: LogFn,
    /** Told of rows that hold the clean-ups back from now on, null for one that may be any. */
    private readonly hold: (rows: readonly unknown[]) => void,
    private readonly now: () => number = Date.now,
    /** yuyu: Told of the rows still held after a refresh removes handled copies. */
    private readonly syncHold?: (rows: readonly unknown[]) => void,
  ) {
    this.dir = path.dirname(file)
    this.stateFile = `${file}-unreadable.json`
    this.copyOf = `${file}-rows`
  }

  /** To be called before anything is read of the database. */
  async load(): Promise<void> {
    const state = await this.readState()
    if (state === 'newer') {
      this.newer = true
      this.hold([null])
      return
    }
    for (const id of state.dealtIds) this.dealtIds.add(id)
    for (const hash of state.dealtWith) this.dealtWith.add(hash)
    const names = await readdir(this.dir).catch((error: unknown) =>
      errorCode(error) === 'ENOENT' ? [] : null,
    )
    if (!names) {
      this.dirUnread = true
      this.copies = state.copies
      this.hold([null])
      return
    }
    const there = new Set(names)
    const removed = state.copies.filter(({ name }) => !there.has(name))
    for (const { rows } of removed) for (const row of rows ?? []) this.release(row)
    this.copies = state.copies.filter(({ name }) => there.has(name))
    // One that was written while the note of it was not, or whose note is damaged.
    const noted = new Set(this.copies.map(({ name }) => name))
    const prefix = `${path.basename(this.copyOf)}.corrupt-`
    const others = names.filter((name) => name.startsWith(prefix) && !noted.has(name))
    for (const name of others) this.copies.push({ name, rows: await this.rowsIn(name) })
    if (removed.length > 0 || others.length > 0) await this.write()
  }

  private async readState(): Promise<
    { copies: Copy[]; dealtWith: string[]; dealtIds: string[] } | 'newer'
  > {
    // Without it every row that does not read holds back again, and the copies there tell of theirs.
    const nothing = { copies: [], dealtWith: [], dealtIds: [] }
    let state: unknown
    try {
      state = JSON.parse(await readFile(this.stateFile, 'utf8'))
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return nothing
      this.log('error', `Could not read ${this.stateFile}: ${String(error)}`)
      return nothing
    }
    if (isRecord(state) && typeof state.version === 'number' && state.version > VERSION) {
      return 'newer'
    }
    if (!isRecord(state) || !Array.isArray(state.copies) || !Array.isArray(state.dealtWith)) {
      this.log('error', `${this.stateFile} is damaged and starts over`)
      return nothing
    }
    return {
      copies: state.copies.filter(isCopy),
      dealtIds: Array.isArray(state.dealtIds)
        ? state.dealtIds.filter((id): id is string => typeof id === 'string')
        : [],
      dealtWith: state.dealtWith.filter((hash) => typeof hash === 'string'),
    }
  }

  private async rowsIn(name: string): Promise<Row[] | null> {
    try {
      const copy = JSON.parse(await readFile(path.join(this.dir, name), 'utf8')) as {
        rows: unknown[]
      }
      return copy.rows.map(rowOf)
    } catch {
      return null
    }
  }

  private release(row: Row): void {
    this.dealtWith.add(row.hash)
    if (row.id) this.dealtIds.add(row.id)
    this.found.delete(row.hash)
  }

  releasedId(id: string): boolean {
    return this.dealtIds.has(id)
  }

  /** Takes rows as they were found, whenever some do not read. */
  note(values: readonly unknown[]): void {
    const fresh = values.filter((value) => {
      const { hash, id } = rowOf(value)
      if (this.dealtWith.has(hash)) {
        // Older state files kept only the hash.
        if (id) this.dealtIds.add(id)
        return false
      }
      if (this.found.has(hash)) return false
      this.found.set(hash, value)
      return true
    })
    if (fresh.length === 0) return
    this.hold(fresh)
    if (this.started) void this.keep()
  }

  /**
   * To be called once the start has read what it needs. When it did not come across a row of an
   * earlier run, that one may read by now, be gone or only be old: `lookUp` reads the rows with
   * these ids and all whose content does not say theirs, passes what does not read to `note`, and
   * says whether the database answered. Resolves once a copy of the new ones is on the disk.
   */
  async check(lookUp: (ids: readonly string[]) => Promise<boolean>): Promise<void> {
    const unseen = this.copies
      .flatMap(({ rows }) => rows ?? [])
      .filter(({ hash }) => !this.dealtWith.has(hash) && !this.found.has(hash))
    const answered = unseen.length === 0 || (await lookUp(unseen.flatMap(({ id }) => id ?? [])))
    if (!answered) this.unanswered = true
    if (!answered || this.copies.some(({ rows }) => rows === null)) this.hold([null])
    this.started = true
    await this.keep()
  }

  /** Copies the rows no copy has yet. They hold back either way. */
  private keep(): Promise<void> {
    this.writes = this.writes
      .then(() => this.keepNew())
      .catch((error: unknown) =>
        this.log('error', `Could not copy the rows of ${this.file} left out: ${String(error)}`),
      )
    return this.writes
  }

  private async keepNew(): Promise<void> {
    if (this.newer) return
    const kept = new Set(this.copies.flatMap(({ rows }) => rows?.map(({ hash }) => hash) ?? []))
    const rows = [...this.found].flatMap(([hash, value]) => (kept.has(hash) ? [] : [value]))
    if (rows.length === 0) return
    const file = path.basename(this.file)
    const name = await this.writeCopy(
      `${JSON.stringify({ file, count: rows.length, rows }, null, 2)}\n`,
    )
    this.copies.push({ name, rows: rows.map(rowOf) })
    await this.write()
    this.log(
      'error',
      `${rows.length} row(s) of ${file} could not be read and stay in it; they are copied to ${name}`,
    )
  }

  private async writeCopy(text: string): Promise<string> {
    for (let at = this.now(); ; at++) {
      const target = corruptName(this.copyOf, at)
      try {
        await writeFileAtomicExclusive(target, text, PRIVATE)
        return path.basename(target)
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error
      }
    }
  }

  /** What the user has not been told of yet, but for rows that read by now. */
  notices(): UnreadableNotice[] {
    const holdsBack = ({ hash }: Row): boolean => this.found.has(hash) && !this.dealtWith.has(hash)
    return this.copies
      .filter(({ told, rows }) => !told && (!rows || rows.some(holdsBack)))
      .map(({ name, rows }) => ({
        id: name,
        kind: this.kind,
        entries: rows?.length ?? null,
        copy: path.join(this.dir, name),
      }))
  }

  async seen(ids: ReadonlySet<string>): Promise<void> {
    const told = this.copies.filter((copy) => !copy.told && ids.has(copy.name))
    if (told.length === 0) return
    for (const copy of told) copy.told = true
    await this.write()
  }

  /** yuyu: Backup copies or live files currently holding back cleanup for unreadable rows. */
  holdFiles(): string[] {
    const files: string[] = []
    if (this.newer) files.push(this.stateFile)
    if (this.dirUnread) files.push(this.dir)
    if (this.unanswered) files.push(this.file)
    const covered = new Set<string>()
    const holdsBack = ({ hash }: Row): boolean => this.found.has(hash) && !this.dealtWith.has(hash)
    for (const { name, rows } of this.copies) {
      if (rows === null) {
        if (!this.dirUnread) files.push(path.join(this.dir, name))
        continue
      }
      for (const row of rows) covered.add(row.hash)
      if (!this.dirUnread && rows.some(holdsBack)) files.push(path.join(this.dir, name))
    }
    if (!this.newer && !this.dirUnread) {
      for (const hash of this.found.keys()) {
        if (!this.dealtWith.has(hash) && !covered.has(hash)) {
          files.push(this.file)
          break
        }
      }
    }
    return [...new Set(files)]
  }

  /** yuyu: Re-checks row backup copies on disk, releasing removed ones and persisting `dealtWith`. */
  refresh(): Promise<void> {
    const run = this.writes.then(() => this.refreshCopies())
    this.writes = run.catch(() => {})
    return run
  }

  private async refreshCopies(): Promise<void> {
    if (this.newer || this.dirUnread || this.copies.length === 0) return
    const snapshot = [...this.copies]
    const kept = await Promise.all(snapshot.map(({ name }) => this.exists(name)))
    const removed = snapshot.filter((_, index) => !kept[index])
    if (removed.length === 0) return
    const gone = new Set(removed)
    this.copies = this.copies.filter((copy) => !gone.has(copy))
    for (const { rows } of removed) {
      for (const row of rows ?? []) this.release(row)
    }
    await this.write()
    const held: unknown[] = [...this.found.values()]
    if (this.unanswered || this.copies.some(({ rows }) => rows === null)) held.push(null)
    this.syncHold?.(held)
  }

  private exists(name: string): Promise<boolean> {
    return stat(path.join(this.dir, name)).then(
      () => true,
      (error: unknown) => errorCode(error) !== 'ENOENT',
    )
  }

  /** Waits for the copies that are being written. */
  settled(): Promise<void> {
    return this.writes
  }

  private async write(): Promise<void> {
    if (this.newer) return
    const state = {
      version: VERSION,
      copies: this.copies,
      dealtWith: [...this.dealtWith],
      dealtIds: [...this.dealtIds],
    }
    await writeFileAtomic(this.stateFile, `${JSON.stringify(state)}\n`, PRIVATE).catch(
      // Then the next start tells of the copies again, and holds back as long as they are there.
      (error: unknown) =>
        this.log('error', `Could not write ${this.stateFile}: ${(error as Error).message}`),
    )
  }
}
