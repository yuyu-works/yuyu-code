// What did not read of one of the host's JSON files. The original is copied before anything is
// written over it, and the entries themselves are kept in a file beside it: each start tries them
// again, so those a newer version wrote come back with it, and until then nothing is cleaned up
// because what they stand for seems to be gone. Only a damaged file ever gets one of these.

import { append } from '@shared/append'
import { constants } from 'node:fs'
import { copyFile, link, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { UnreadableKind, UnreadableNotice } from '@shared/unreadable'
import { corruptName, writeFileAtomic, type LogFn } from './storage'

/** An entry of the file's list `list` as it was found. */
export interface UnreadableEntry {
  list: string
  value: unknown
}

interface Copy {
  /** Beside the original. */
  name: string
  kind: UnreadableKind
  /** Null when nothing of the original read. */
  entries: number | null
  sessionNames?: string[]
  told?: true
}

/** What keeps copies the user is to be told of once. */
export interface UnreadableSource {
  notices(): UnreadableNotice[]
  seen(ids: ReadonlySet<string>): Promise<void>
}

const VERSION = 1

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | null)?.code

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isCopy = (value: unknown): value is Copy =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  path.basename(value.name) === value.name &&
  typeof value.kind === 'string' &&
  (value.entries === null || typeof value.entries === 'number')

const isEntry = (value: unknown): value is UnreadableEntry =>
  isRecord(value) && typeof value.list === 'string' && 'value' in value

const idOf = (value: unknown): string | null =>
  isRecord(value) && typeof value.id === 'string' && value.id !== '' ? value.id : null

const keyOf = (entry: UnreadableEntry): string => `${entry.list}\n${JSON.stringify(entry.value)}`

function sessionNamesOf(entries: readonly UnreadableEntry[]): string[] {
  const names: string[] = []
  for (const { value } of entries) {
    if (!isRecord(value)) continue
    const id = idOf(value)?.slice(0, 128)
    const title = [value.customTitle, value.title].find(
      (text): text is string => typeof text === 'string' && text.trim() !== '',
    )
    const name = title?.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (name) names.push(id && name !== id ? `${name} (${id})` : name)
    else if (id) names.push(id)
    if (names.length === 3) break
  }
  return names
}

export class UnreadableEntries implements UnreadableSource {
  private copies: Copy[] = []
  private entries: UnreadableEntry[] = []
  private readonly dealtIds = new Set<string>()
  /** Unreadable rows observed from a live database whose file stays untouched. */
  private live: UnreadableEntry[] = []
  private rev = 0
  /** Live notices for files that could not be read and were left untouched this run. */
  private untouched: UnreadableNotice[] = []
  private readonly untouchedSeen = new Set<string>()
  /** Written by a newer version, so this one leaves it alone. yuyu: So is one that did not read. */
  private newer = false
  /** yuyu: Strict state writes failed, so bad records stay in the live file until a strict write succeeds. */
  private stateStuck = false
  private fileStuck = false
  private lostStuck = false
  private readonly stateFile: string
  private readonly dir: string

  constructor(
    /** The file whose entries these are. */
    private readonly file: string,
    private readonly kind: UnreadableKind,
    private readonly log: LogFn,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = path.dirname(file)
    this.stateFile = path.join(this.dir, `${path.basename(file, '.json')}-unreadable.json`)
  }

  async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.stateFile, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      this.leaveAlone()
      throw error
    }
    let state: unknown
    try {
      state = JSON.parse(text)
    } catch {
      state = null
    }
    if (isRecord(state) && typeof state.version === 'number' && state.version > VERSION) {
      this.leaveAlone()
      return
    }
    if (!isRecord(state) || !Array.isArray(state.copies) || !Array.isArray(state.entries)) {
      const aside = await this.copyOf(this.stateFile).catch((error: unknown) => {
        this.leaveAlone()
        throw error
      })
      this.copies = [{ name: path.basename(aside), kind: this.kind, entries: null }]
      this.rev++
      this.stateStuck = true
      await this.write(true)
      return
    }
    if (Array.isArray(state.dealtIds)) {
      for (const id of state.dealtIds) if (typeof id === 'string') this.dealtIds.add(id)
    }
    this.entries = state.entries.filter(isEntry)
    const savedCopies = state.copies.filter(isCopy)
    // A copy the user removed is dealt with, and holds nothing back any more.
    const there = await Promise.all(
      savedCopies.map(async (copy) => ((await this.exists(copy)) ? [copy] : [])),
    )
    this.copies = there.flat()
    if (savedCopies.length > 0 && this.copies.length === 0) {
      this.releaseEntries()
      await this.write()
    }
    if (this.entries.length > 0 || this.lost) this.rev++
  }

  /** yuyu: Nobody knows what the ledger holds, so it stays as it is and everything is held. */
  private leaveAlone(): void {
    this.newer = true
    this.rev++
  }

  /** Incremented whenever unreadable entries or damaged copies are recorded. */
  get revision(): number {
    return this.rev
  }

  /** Records unreadable rows from a store whose own file stays untouched (such as bots.db). */
  noteLive(list: string, values: readonly unknown[]): void {
    const known = new Set(this.live.map(keyOf))
    let added = false
    for (const value of values) {
      const entry: UnreadableEntry = { list, value }
      const key = keyOf(entry)
      if (known.has(key)) continue
      known.add(key)
      this.live.push(entry)
      added = true
    }
    if (added) this.rev++
  }

  /** yuyu: Drops live entries in `list` that are no longer among `kept`. */
  keepLive(list: string, kept: readonly unknown[]): void {
    const keep = new Set(kept.map((value) => keyOf({ list, value })))
    this.live = this.live.filter((entry) => entry.list !== list || keep.has(keyOf(entry)))
  }

  /** Whether something of the file is missing from what was read of it, now or in an earlier run. */
  get any(): boolean {
    return this.entries.length > 0 || this.live.length > 0 || this.lost
  }

  /** yuyu: Whether any kept unreadable entry (not whole-file loss) satisfies `predicate`. */
  hasEntry(predicate: (value: unknown) => boolean, list?: string): boolean {
    return this.entries.some(
      (entry) => (list === undefined || entry.list === list) && predicate(entry.value),
    )
  }

  /** yuyu: Whether the ledger itself did not read, or a newer version wrote it. */
  get stateUnread(): boolean {
    const own = `${path.basename(this.stateFile)}.corrupt-`
    return this.newer || this.stateStuck || this.copies.some((copy) => copy.name.startsWith(own))
  }

  /** yuyu: Files representing an unreadable-state ledger that itself could not be read. */
  stateHoldFiles(): string[] {
    const files: string[] = []
    if (this.newer || this.stateStuck) files.push(this.stateFile)
    const own = `${path.basename(this.stateFile)}.corrupt-`
    for (const copy of this.copies) {
      if (copy.name.startsWith(own)) files.push(path.join(this.dir, copy.name))
    }
    return files
  }

  /** yuyu: Backup copies or live files currently holding back cleanup for this store. */
  holdFiles(): string[] {
    if (!this.lost && !this.fileStuck && this.entries.length === 0) return []
    const files: string[] = []
    if (this.newer || this.stateStuck) files.push(this.stateFile)
    for (const copy of this.copies) files.push(path.join(this.dir, copy.name))
    if (
      this.fileStuck ||
      this.lostStuck ||
      this.untouched.length > 0 ||
      (this.entries.length > 0 && files.length === 0)
    ) {
      files.push(this.file)
    }
    return [...new Set(files)]
  }

  /** yuyu: Re-checks backup copies on disk so removing them clears this ledger without restart. */
  async refresh(): Promise<void> {
    if (this.copies.length === 0) return
    const snapshot = [...this.copies]
    const kept = await Promise.all(snapshot.map((copy) => this.exists(copy)))
    const gone = new Set(snapshot.filter((_, index) => !kept[index]))
    if (gone.size === 0) return
    this.copies = this.copies.filter((copy) => !gone.has(copy))
    const stuck = this.fileStuck || this.lostStuck || this.stateStuck
    if (this.copies.length === 0 && !stuck) this.releaseEntries()
    if (!stuck) await this.write()
  }

  /** Releasing cleanup does not establish the origin of descendants of missing work. */
  private releaseEntries(): void {
    for (const entry of this.entries) {
      if (entry.list !== 'requests') continue
      const id = idOf(entry.value)
      if (id) this.dealtIds.add(id)
    }
    this.entries = []
  }

  releasedId(id: string): boolean {
    return this.dealtIds.has(id)
  }

  private get lost(): boolean {
    // Database backups noted via noteDatabase belong to this ledger too (e.g. botRecords for
    // botRequests), so any full-file loss copy here holds cleanup until the user removes it.
    return (
      this.newer ||
      this.stateStuck ||
      this.lostStuck ||
      this.untouched.length > 0 ||
      this.copies.some((c) => c.entries === null)
    )
  }

  /** Records that the file itself could not be read and was left untouched this run. */
  noteUntouched(id = `${path.basename(this.file)}:unreadable`): void {
    if (this.untouched.some((item) => item.id === id)) return
    this.untouched.push({ id, kind: this.kind, entries: null, copy: this.file, untouched: true })
  }

  /** Clears transient untouched notices once a later load reads the file. */
  clearUntouched(): void {
    this.untouched = []
    this.untouchedSeen.clear()
  }

  /** Whether the entry with this id, which was not read, may be one of these. */
  mayHold(id: string): boolean {
    return (
      this.lost ||
      this.entries.some(({ value }) => (idOf(value) ?? id) === id) ||
      this.live.some(({ value }) => (idOf(value) ?? id) === id)
    )
  }

  /** Whether an unreadable entry in `list` (or any list when omitted) satisfies `predicate`. */
  mayMatch(list: string | undefined, predicate: (value: unknown) => boolean): boolean {
    if (this.lost) return true
    const matches = (entry: UnreadableEntry): boolean =>
      (list === undefined || entry.list === list) && predicate(entry.value)
    return this.entries.some(matches) || this.live.some(matches)
  }

  /** Whether an unreadable entry may point at `id` through `field`. */
  mayName(field: string, id: string, list?: string): boolean {
    return this.mayMatch(list, (value) => {
      if (!isRecord(value)) return true
      const ref = value[field]
      return typeof ref !== 'string' || ref === '' || ref === id
    })
  }

  /** Whether an unreadable entry explicitly names `id` in `field`. */
  namesField(field: string, id: string, list?: string, fileOnly = false): boolean {
    const matches = (entry: UnreadableEntry): boolean =>
      (list === undefined || entry.list === list) &&
      isRecord(entry.value) &&
      entry.value[field] === id
    return this.entries.some(matches) || (!fileOnly && this.live.some(matches))
  }

  /** `data` with the entries kept from earlier runs back in their lists, to be read again. */
  join(data: Record<string, unknown>): Record<string, unknown> {
    const joined = { ...data }
    for (const { list, value } of this.entries) {
      const items = joined[list]
      if (!Array.isArray(items)) continue
      const id = idOf(value)
      if (id !== null && items.some((item) => idOf(item) === id)) continue
      joined[list] = [...(items as unknown[]), value]
    }
    return joined
  }

  /**
   * Takes what did not read of the joined data, copying the file first when some of it is new.
   * `changed`: the file is to be written as it was read, and `finish` called once it is. Throws
   * when the file could not be kept, and then nothing may be written over it.
   */
  async settle(
    left: readonly UnreadableEntry[],
  ): Promise<{ changed: boolean; copy: string | null; finish: () => Promise<void> }> {
    const known = new Set(this.entries.map(keyOf))
    const still = new Set(left.map(keyOf))
    const fresh = left.filter((entry) => !known.has(keyOf(entry)))
    const readNow = this.entries.some((entry) => !still.has(keyOf(entry)))
    let copy: string | null = null
    if (fresh.length > 0) {
      copy = await this.keep(fresh)
      append(this.entries, fresh)
      this.rev++
      this.fileStuck = true
      await this.write(true)
      this.log(
        'error',
        `${fresh.length} entries of ${path.basename(this.file)} could not be read and were left out; the original is kept as ${path.basename(copy)}`,
      )
    }
    return {
      changed: fresh.length > 0 || readNow,
      copy,
      finish: async () => {
        if (!readNow) return
        this.entries = this.entries.filter((entry) => still.has(keyOf(entry)))
        await this.write()
      },
    }
  }

  /**
   * `settle` for a file whose store writes what read with `write`, which says whether it reached
   * the disk. False when the original could not be kept, so nothing may be written over it.
   */
  async settleWith(
    left: readonly UnreadableEntry[],
    write: () => Promise<boolean>,
  ): Promise<boolean> {
    try {
      const { changed, finish } = await this.settle(left)
      if (changed && (await write())) await finish()
      return true
    } catch (error) {
      this.log('error', `${this.file} could not be kept, so it is not written: ${String(error)}`)
      return false
    }
  }

  /** Nothing of the file read: copies it and returns the copy's path. */
  async lose(): Promise<string> {
    const copy = await this.keep(null)
    this.rev++
    this.lostStuck = true
    await this.write(true)
    return copy
  }

  /** Takes on the copies of a damaged database, which names them `<file>.corrupt-<time>`. */
  async noteDatabase(name: string, kind: UnreadableKind): Promise<void> {
    const found = (await readdir(this.dir).catch(() => [])).filter(
      (item) =>
        item.startsWith(`${name}.corrupt-`) &&
        !/-(?:wal|shm)$/.test(item) &&
        !this.copies.some((copy) => copy.name === item),
    )
    if (found.length === 0) return
    this.copies.push(...found.map((item) => ({ name: item, kind, entries: null })))
    this.rev++
    await this.write()
  }

  /** What the user has not been told of yet. */
  notices(): UnreadableNotice[] {
    const copies = this.copies
      .filter((copy) => !copy.told)
      .map(({ name, kind, entries, sessionNames }) => ({
        id: name,
        kind,
        entries,
        ...(kind === 'sessions' &&
        Array.isArray(sessionNames) &&
        sessionNames.every((s) => typeof s === 'string')
          ? { sessionNames }
          : {}),
        copy: path.join(this.dir, name),
      }))
    return [...copies, ...this.untouched.filter((notice) => !this.untouchedSeen.has(notice.id))]
  }

  async seen(ids: ReadonlySet<string>): Promise<void> {
    for (const notice of this.untouched) {
      if (ids.has(notice.id)) this.untouchedSeen.add(notice.id)
    }
    const told = this.copies.filter((copy) => !copy.told && ids.has(copy.name))
    if (told.length === 0) return
    for (const copy of told) copy.told = true
    await this.write()
  }

  private async keep(fresh: readonly UnreadableEntry[] | null): Promise<string> {
    const copy = await this.copyOf(this.file)
    const name = path.basename(copy)
    if (!this.copies.some((item) => item.name === name)) {
      const sessionNames = this.kind === 'sessions' && fresh ? sessionNamesOf(fresh) : []
      this.copies.push({
        name,
        kind: this.kind,
        entries: fresh?.length ?? null,
        ...(sessionNames.length ? { sessionNames } : {}),
      })
    }
    return copy
  }

  private exists(copy: Copy): Promise<boolean> {
    return stat(path.join(this.dir, copy.name)).then(
      () => true,
      (error: unknown) => errorCode(error) !== 'ENOENT',
    )
  }

  /** A copy of `file` beside it: the one an earlier start made of the same bytes, or a new one. */
  private async copyOf(file: string): Promise<string> {
    const bytes = await readFile(file)
    for (const name of await readdir(this.dir)) {
      if (!name.startsWith(`${path.basename(file)}.corrupt-`)) continue
      const earlier = path.join(this.dir, name)
      const same = await stat(earlier)
        .then(async (info) => info.size === bytes.length && bytes.equals(await readFile(earlier)))
        .catch(() => false)
      if (same) return earlier
    }
    for (let at = this.now(); ; at++) {
      const target = corruptName(file, at)
      try {
        // The host replaces its files and never writes into them, so a link keeps these bytes,
        // also on a full disk.
        await link(file, target)
        return target
      } catch (error) {
        if (errorCode(error) === 'EEXIST') continue
      }
      try {
        await copyFile(file, target, constants.COPYFILE_EXCL)
        return target
      } catch (error) {
        if (errorCode(error) === 'EEXIST') continue
        await rm(target, { force: true }).catch(() => {})
      }
      await rename(file, target)
      return target
    }
  }

  private async write(strict = false): Promise<void> {
    if (this.newer) {
      if (strict) {
        this.stateStuck = false
        this.fileStuck = false
        this.lostStuck = false
      }
      return
    }
    const state = {
      version: VERSION,
      copies: this.copies,
      entries: this.entries,
      ...(this.dealtIds.size ? { dealtIds: [...this.dealtIds] } : {}),
    }
    const written = writeFileAtomic(this.stateFile, `${JSON.stringify(state)}\n`)
    if (strict) {
      await written
      this.stateStuck = false
      this.fileStuck = false
      this.lostStuck = false
      return
    }
    // The copy is there either way; a later write of this has it all again.
    await written.catch((error: unknown) =>
      this.log('error', `Could not write ${this.stateFile}: ${(error as Error).message}`),
    )
  }
}

/** Marks the notices in `seen` as told, and returns those that are not. */
export async function unreadableNotices(
  sources: readonly (UnreadableSource | undefined)[],
  seen: readonly string[] = [],
): Promise<UnreadableNotice[]> {
  const ids = new Set(seen)
  const known = sources.filter((source) => source !== undefined)
  for (const source of known) await source.seen(ids)
  return known.flatMap((source) => source.notices())
}
