// The records the host left out of its files because they did not read. Such a record was not
// deleted, so whatever cleans up after sessions and Bot work that are gone asks here first.

import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { DAMAGED_LISTS, type DamagedRecordsNotice } from '@shared/agent-host'
import { DEVICE_ID } from '@shared/remote/device'
import { ROUTINE_ID } from '@shared/routines'
import type { OpenList } from './damaged-lists'
import { JsonFile, type DamagedFile, type LogFn } from './storage'

export type DamagedKind = DamagedRecordsNotice['kind']

const HOST_LEDGER_COPY = 'damaged-hosts.json.corrupt-'
const KINDS: readonly DamagedKind[] = ['sessions', 'bot-requests', 'bot-handoffs', ...DAMAGED_LISTS]

/** The files that tell which work is still open and what waits for the user. */
const OPEN_WORK = [
  'agent-inbox.json',
  'bots.db',
  'bots-handoffs.json',
  'bots-requests.json',
  'dispatches.json',
  'returned.json',
  'threads.db',
  'workflow-suggestions.json',
]

interface DamagedEntry {
  kind: DamagedKind
  /** The name of the copy, which lies beside the file. */
  backup: string
  /** How many records did not read, or null when the file gave nothing at all. */
  count: number | null
  /** The sessions and requests the records were for, or null when one does not tell. */
  ids: string[] | null
  /** What the records hang on, as `USES` has it, or null when one does not tell. */
  uses: string[] | null
  told: boolean
}

interface DamagedRecordsFile {
  version: 1
  files: DamagedEntry[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === 'string')

function isEntry(value: unknown): value is DamagedEntry {
  return (
    isRecord(value) &&
    KINDS.includes(value.kind as DamagedKind) &&
    typeof value.backup === 'string' &&
    (value.count === null || typeof value.count === 'number') &&
    (value.ids === null || isNames(value.ids)) &&
    (value.uses === null || isNames(value.uses)) &&
    typeof value.told === 'boolean'
  )
}

function listIds(entries: DamagedEntry[], kind: 'routines' | 'hosts'): string[] | null {
  const valid = kind === 'routines' ? ROUTINE_ID : DEVICE_ID
  const ids = new Set<string>()
  for (const entry of entries) {
    if (entry.kind !== kind) continue
    if (!entry.ids || !entry.ids.every((id) => valid.test(id))) return null
    for (const id of entry.ids) ids.add(id)
  }
  return [...ids]
}

/** The writer can be in a different process or stopped. Never recover or rewrite its ledger here. */
async function remoteEntries(dir: string, kind: 'devices' | 'hosts'): Promise<DamagedEntry[]> {
  const file = path.join(dir, 'remote', `damaged-${kind}.json`)
  const data: unknown = JSON.parse(await readFile(file, 'utf8'))
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    !Array.isArray(data.files) ||
    !data.files.every(isEntry)
  ) {
    throw new Error('Unreadable damage ledger')
  }
  return data.files.filter(
    ({ kind: owner, backup }) =>
      owner === kind &&
      path.basename(backup) === backup &&
      (backup.startsWith(kind + '.json.corrupt-') ||
        (kind === 'hosts' && backup.startsWith(HOST_LEDGER_COPY))),
  )
}

/** What the records tell, `[]` being what one does without, or null when one does not tell. */
function allTold(
  records: readonly unknown[],
  tell: (record: Record<string, unknown>) => unknown[],
): string[] | null {
  const told = records.map((record) => (isRecord(record) ? tell(record) : null)).flat(2)
  return isNames(told) ? told : null
}

/** What a damaged session record hangs on (parent session or worktree path), or null when unknown. */
export function sessionUses(record: unknown): string[] | null {
  if (!isRecord(record)) return null
  const uses: string[] = []
  const { parentId, worktree } = record
  // Only `null` says that it has none.
  if (parentId !== null) {
    if (typeof parentId !== 'string' || parentId === '') return null
    uses.push(parentId)
  }
  if (worktree !== undefined && worktree !== null) {
    if (!isRecord(worktree) || typeof worktree.path !== 'string' || worktree.path === '') {
      return null
    }
    uses.push(worktree.path)
  }
  return uses
}

/** What a record of each kind hangs on: what it came out of, and the worktree a session works in. */
const USES: Record<DamagedKind, (record: Record<string, unknown>) => unknown[]> = {
  sessions: (record) => sessionUses(record) ?? [null],
  projects: ({ icon }) => (isRecord(icon) && icon.kind === 'image' ? [icon.value] : []),
  routines: () => [],
  returned: ({ sessionId }) => [sessionId ?? []],
  'agent-inbox': ({ sessionId }) => [sessionId],
  'workflow-suggestions': ({ hash }) => [hash],
  devices: () => [],
  hosts: () => [],
  'bot-requests': ({ parentRequestId }) => [parentRequestId ?? []],
  'bot-handoffs': ({ parentHandoffId: id }) => (typeof id === 'string' ? [id] : []),
}

export class DamagedRecords {
  private readonly state: string
  private readonly file: JsonFile<DamagedRecordsFile>
  private entries: DamagedEntry[] = []
  /** yuyu: Entries noted this run whose backup copy has not been seen on disk yet. */
  private readonly unseen = new Set<DamagedEntry>()
  private openWorkCopies: string[] = []
  private stateUnread = false
  private remoteCopies: string[] = []
  /** Whether a copy from an earlier start may hold work that is still open, for any session. */
  openWork = false

  // The two remote stores can be owned by different processes. Each has just its own ledger
  // beside its originals, so no writer can replace the agent host's or the other store's notes.
  constructor(
    private readonly userDataPath: string,
    private readonly log: LogFn,
    private readonly remote?: 'devices' | 'hosts',
  ) {
    this.state = path.join(userDataPath, remote ? 'remote' : 'state')
    this.file = new JsonFile<DamagedRecordsFile>({
      file: path.join(this.state, remote ? `damaged-${remote}.json` : 'damaged-records.json'),
      version: 1,
      migrations: {},
      parse: ({ files }) =>
        Array.isArray(files) && files.every(isEntry)
          ? { version: 1, files }
          : 'files is not a list of damaged files',
      empty: () => ({ version: 1, files: [] }),
      log,
      debounceMs: 0,
    })
  }

  openList<T>(kind: (typeof DAMAGED_LISTS)[number], open: OpenList<T>): JsonFile<T> {
    return open(this.userDataPath, this.log, (damage) => this.note(kind, damage))
  }

  async load(): Promise<void> {
    const names = await this.scanOpenWork()
    const { files } = await this.file.load()
    const kept = await Promise.all(files.map((entry) => this.isKept(entry)))
    // Whoever removes the copy has no more use for what it holds.
    this.entries = files.filter((_, index) => kept[index])
    // Moved aside on an earlier start too, when what stands for it could not be written after.
    const own = `${path.basename(this.file.file)}.corrupt-`
    const lost =
      this.file.status === 'missing'
        ? names?.find((name) => name.startsWith(own))
        : this.file.status === 'corrupt' && path.basename(this.file.backupPath!)
    if (lost) {
      this.entries = (this.remote ? [this.remote] : KINDS).map((kind) => {
        return { kind, backup: lost, count: null, ids: null, uses: null, told: true }
      })
      this.save()
    }
  }

  /** Re-checks backup copies on disk so removing them resumes cleanup without restart. */
  async refresh(): Promise<void> {
    await this.scanOpenWork()
    const entries = [...this.entries]
    if (entries.length === 0) return
    const states = await Promise.all(entries.map((entry) => this.probe(entry)))
    const gone = new Set<DamagedEntry>()
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      const state = states[i]!
      if (state === 'present') {
        this.unseen.delete(entry)
      } else if (state === 'missing' && !this.unseen.has(entry)) {
        gone.add(entry)
      }
    }
    if (gone.size === 0) return
    this.entries = this.entries.filter((entry) => !gone.has(entry))
    this.save()
  }

  /** Open-work backup copies currently on disk, or the state dir if it cannot be listed. */
  openWorkFiles(): string[] {
    return this.stateUnread ? [this.state] : [...this.openWorkCopies]
  }

  /** Files that hold back every session (not only named ones) from idle archiving. */
  allSessionHoldFiles(): string[] {
    const files: string[] = []
    if (this.file.readOnly) files.push(this.file.file)
    for (const entry of this.entries) {
      if (entry.kind === 'sessions' && entry.uses === null) {
        files.push(path.join(this.state, this.unseen.has(entry) ? 'sessions.json' : entry.backup))
      }
    }
    return files
  }

  /** All files or copies in this ledger pausing auto-archive across the host. */
  holdFiles(): string[] {
    return [...this.openWorkFiles(), ...this.allSessionHoldFiles()]
  }

  private async scanOpenWork(): Promise<string[] | null> {
    const names = await readdir(this.state).catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : null,
    )
    const mayHold = (name: string) => OPEN_WORK.some((file) => name.startsWith(`${file}.corrupt-`))
    this.stateUnread = !names
    if (this.remote) {
      this.remoteCopies = (names ?? []).filter((name) =>
        name.startsWith(`${this.remote}.json.corrupt-`),
      )
    }
    this.openWorkCopies = names
      ? names
          .filter(mayHold)
          .sort()
          .map((name) => path.join(this.state, name))
      : []
    this.openWork = this.stateUnread || this.openWorkCopies.length > 0
    return names
  }

  flush(): Promise<void> {
    return this.file.flush()
  }

  /**
   * Remembers what a file left out, once however often it is told, and returns whether that is on
   * the disk. Until it is, the file must stay as it is, or the next start would not know.
   */
  note(kind: DamagedKind, { backup, records }: DamagedFile): Promise<boolean> {
    const name = path.basename(backup)
    let entry = this.entries.find((item) => item.kind === kind && item.backup === name)
    if (!entry) {
      entry = {
        kind,
        backup: name,
        count: records === null ? null : records.length,
        ids:
          records &&
          allTold(records, ({ id, sessionId, path }) =>
            kind === 'projects' ? [path] : [id, sessionId ?? []],
          ),
        // Whatever is listed after a file that gave nothing is newer than what it held.
        uses: records ? allTold(records, USES[kind]) : kind === 'projects' ? null : [],
        told: false,
      }
      this.entries.push(entry)
      // yuyu: Keep unwritten backups as unread until seen on disk at least once.
      this.unseen.add(entry)
    }
    // A newer version's file is not written, and rules nothing out for as long as it is there.
    this.save()
    const noted = entry
    return Promise.all([this.probe(noted), this.file.flushWritten()]).then(([state, written]) => {
      if (state === 'present') this.unseen.delete(noted)
      return written
    })
  }

  /** Null means at least one missing routine cannot be identified. */
  ids(kind: 'routines'): string[] | null {
    return this.file.readOnly ? null : listIds(this.entries, kind)
  }

  static async hostIds(dir: string): Promise<string[] | null> {
    try {
      const entries = await remoteEntries(dir, 'hosts')
      const kept = await Promise.all(
        entries.map(async ({ backup }) => {
          try {
            await access(path.join(dir, 'remote', backup))
            return true
          } catch (error) {
            return (error as NodeJS.ErrnoException).code !== 'ENOENT'
          }
        }),
      )
      return listIds(
        entries.filter((_, index) => kept[index]),
        'hosts',
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
      // Recovery moves a corrupt ledger aside before its replacement reaches disk.
      const names = await readdir(path.join(dir, 'remote')).catch((cause: NodeJS.ErrnoException) =>
        cause.code === 'ENOENT' ? [] : null,
      )
      return names && !names.some((name) => name.startsWith(HOST_LEDGER_COPY)) ? [] : null
    }
  }

  /** The ledger predates distinguishing a broken grant from an unreadable removal.
   * Only the original can tell which list lost an entry. Null means we cannot tell. */
  deviceCopies(): string[] | null {
    const entries = this.entries.filter((entry) => entry.kind === 'devices')
    if (
      this.file.readOnly ||
      entries.some(
        ({ count, backup }) =>
          count === null ||
          path.basename(backup) !== backup ||
          !backup.startsWith('devices.json.corrupt-'),
      )
    )
      return null
    if (this.stateUnread) return null
    // Older copies have no entry. Check their removal keys too, without assuming all were lost.
    const names = new Set([...this.remoteCopies, ...entries.map(({ backup }) => backup)])
    return [...names].map((name) => path.join(this.state, name))
  }

  /** Whether records of the kind did not read. */
  has(kind: DamagedKind): boolean {
    return (
      this.file.readOnly ||
      (this.remote === kind && (this.stateUnread || this.remoteCopies.length > 0)) ||
      this.entries.some((entry) => entry.kind === kind)
    )
  }

  /** Whether what is missing from the list may be one of the records that did not read. */
  mayBe(kind: DamagedKind, id: string): boolean {
    return (
      this.file.readOnly ||
      this.entries.some((entry) => entry.kind === kind && (entry.ids?.includes(id) ?? true))
    )
  }

  /** Whether a record of the kind that did not read may hang on what has this id or path. */
  mayUse(kind: DamagedKind, idOrPath: string): boolean {
    return (
      this.file.readOnly ||
      this.entries.some((entry) => entry.kind === kind && (entry.uses?.includes(idOrPath) ?? true))
    )
  }

  /** Whether a record of the kind that did not read says that it does, unlike one that cannot tell. */
  names(kind: DamagedKind, idOrPath: string): boolean {
    return this.entries.some((entry) => entry.kind === kind && entry.uses?.includes(idOrPath))
  }

  private copy(entry: DamagedEntry): string {
    const { kind, backup } = entry
    return (kind === 'devices' || kind === 'hosts') && backup.startsWith(kind + '.json.corrupt-')
      ? path.join(this.userDataPath, 'remote', backup)
      : path.join(this.state, backup)
  }

  /** Only the store writes its notes. Only the agent host records which the windows have seen. */
  private async readRemote(kind: 'devices' | 'hosts'): Promise<void> {
    try {
      for (const entry of await remoteEntries(this.userDataPath, kind)) {
        if (entry.told) continue
        const { backup } = entry
        if (!this.entries.some((item) => item.kind === kind && item.backup === backup)) {
          this.entries.push(entry)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log('warn', `Could not read damaged ${kind} records: ${String(error)}`)
      }
    }
  }

  takeLists(kinds: readonly string[] = []): Promise<DamagedRecordsNotice[]> {
    return this.take(DAMAGED_LISTS.filter((kind) => kinds.includes(kind)))
  }

  /** What the user was not told of yet, given once. */
  async take(kinds: readonly string[] = KINDS): Promise<DamagedRecordsNotice[]> {
    // The remote process can finish loading either list after this host started.
    if (!this.remote) {
      for (const kind of ['devices', 'hosts'] as const) {
        if (kinds.includes(kind)) await this.readRemote(kind)
      }
    }
    const entries = this.entries.filter(({ kind }) => kinds.includes(kind))
    const states = await Promise.all(entries.map((entry) => this.probe(entry)))
    const fresh: DamagedEntry[] = []
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      const state = states[i]!
      if (state === 'present') this.unseen.delete(entry)
      if (state !== 'missing' && !entry.told) fresh.push(entry)
    }
    if (fresh.length === 0) return []
    for (const entry of fresh) entry.told = true
    this.save()
    await this.file.flush()
    return fresh.map((entry) => ({
      kind: entry.kind,
      count: entry.count,
      backup: this.copy(entry),
    }))
  }

  /** Whether the copy is present, missing, or could not be checked. */
  private probe(entry: DamagedEntry): Promise<'present' | 'missing' | 'unknown'> {
    return access(this.copy(entry)).then(
      () => 'present' as const,
      (error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? ('missing' as const) : ('unknown' as const),
    )
  }

  /** Whether the copy is still there, as it is taken to be when that cannot be told. */
  private isKept(entry: DamagedEntry): Promise<boolean> {
    return this.probe(entry).then((state) => state !== 'missing')
  }

  private save(): void {
    this.file.save({ version: 1, files: this.entries })
  }
}
