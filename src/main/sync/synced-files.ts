// `sync/files.json`: which files with synced content this computer has had. One that is gone was
// lost, not emptied by the user, so its content must not look deleted to sync. Nor must what an
// older copy of a file does not hold yet, which its stamp tells from the file it replaced.

import { lstat, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { stamped, stampOf } from '@shared/file-stamp'
import { readJsonFile, UnreadFileError, writeFileAtomic } from '../json-file'
import { createLogger } from '../log'
import { SyncBackendError, syncErrorKind } from './cloud-backend'

const log = createLogger('synced-files')

/** `writeFileAtomic`, whose failure tells the settings page why the sync did not finish. */
export async function writeForSync(path: string, data: string, mode?: number): Promise<void> {
  try {
    await writeFileAtomic(path, data, mode)
  } catch (error) {
    throw new SyncBackendError(
      'write_failed',
      `${basename(path)} could not be written: ${syncErrorKind(error)}`,
    )
  }
}

/** The files and folders whose content sync takes as deleted when they are missing. */
export const SYNCED_FILES = [
  'settings.json',
  'market-keys.json',
  'memory/settings.json',
  'ssh-secrets.json',
  'ssh-servers.json',
  'published-artifacts.json',
  'remote/hosts.json',
  'remote/relay-access-key.json',
  'state/kettu-plugins.json',
  'state/projects.json',
  'state/providers.json',
  'state/routines.json',
  'bots',
  'theme-tweaks',
  'themes',
] as const
export type SyncedFile = (typeof SYNCED_FILES)[number]

/** A copy moved aside as corrupt, by `quarantineFile` or by the agent host's `corruptName`. */
const CORRUPT_RE =
  /^(.+?)(?:\.json)?\.corrupt-(?:(\d{10,16})|(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z)\.json$/

interface Ledger {
  version: 1
  /** The files that were there when sync last read this computer. */
  present: string[]
  /** Independent of the vault and its resettable file stamp. */
  pluginClearRevision?: string
  /** When some of them were found gone, in Unix milliseconds, each only once. */
  losses: number[]
  /** Which files a loss was of, by its time. */
  lost?: Record<string, LostFiles>
  /** The latest stamp sync read in each file, for those that have one. */
  stamps?: Record<string, number>
  /** Only settings eligible for sync, to survive losing an edit between two syncs. */
  settings?: SavedSettings
  /** The lost files whose content has not come back through a sync yet. */
  awaited?: string[]
}

interface SavedSettings {
  savedAt: number
  choices: Record<string, unknown>
}

interface LostFiles {
  /** Gone, or moved aside as corrupt. */
  gone: string[]
  /** Replaced by an older copy. */
  replaced: string[]
}

export interface SyncedFilesLoss {
  at: number
  /** Null when nothing tells which files it was of, so it may have been any of them. */
  files: LostFiles | null
}

const ledgerPath = (dataPath: string): string => join(dataPath, 'sync', 'files.json')

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR',
  )

/** Ledgers that are not on the disk yet, by data path; they count until a write lands. */
const unwritten = new Map<string, Ledger>()
/** The missing files this process has counted as lost, which the ledger keeps for the next start. */
const counted = new Set<string>()

/** How the synced files were at a start, or which one that start moved aside. */
interface Seen {
  missing: string[]
  stamps: Record<string, number>
  setAside: string[]
}
/**
 * What a start could not note because the ledger did not read, by data path. It is noted once the
 * ledger reads: by then the app may have written new files in place of the lost ones.
 */
const unnoted = new Map<string, Seen>()

async function readLedger(dataPath: string): Promise<Ledger | null> {
  const waiting = unwritten.get(dataPath)
  if (waiting) return waiting
  const read = await readJsonFile(ledgerPath(dataPath))
  // It may well be whole, so it is neither taken for a damaged one nor written over.
  if (read.kind === 'failed') throw new UnreadFileError(ledgerPath(dataPath), read.reason)
  const seen = unnoted.get(dataPath)
  unnoted.delete(dataPath)
  if (read.kind === 'missing') return null
  const value = read.kind === 'ok' ? (read.value as Partial<Ledger> | null) : null
  if (value && Array.isArray(value.present) && Array.isArray(value.losses)) {
    const ledger: Ledger = {
      version: 1,
      present: namesIn(value.present),
      ...(typeof value.pluginClearRevision === 'string'
        ? { pluginClearRevision: value.pluginClearRevision }
        : {}),
      losses: value.losses.filter((at) => Number.isFinite(at)),
      lost: Object.fromEntries(
        Object.entries(value.lost ?? {}).map(([at, files]) => [
          at,
          { gone: namesIn(files?.gone), replaced: namesIn(files?.replaced) },
        ]),
      ),
      stamps: Object.fromEntries(
        Object.entries(value.stamps ?? {}).filter(([, stamp]) => Number.isFinite(stamp)),
      ),
      ...(stampOf(value.settings) > 0 &&
      value.settings?.choices &&
      typeof value.settings.choices === 'object'
        ? { settings: value.settings }
        : {}),
      awaited: namesIn(value.awaited),
    }
    const noted = seen && withSeen(ledger, seen)
    if (!noted) return ledger
    unwritten.set(dataPath, noted)
    return noted
  }
  // Nothing tells what else was lost with it, so that counts as a loss.
  log.warn('The list of synced files is damaged and starts over')
  const ledger = withLoss({ version: 1, present: [], losses: [], awaited: [...SYNCED_FILES] }, null)
  unwritten.set(dataPath, ledger)
  return ledger
}

function namesIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : []
}

function withLoss(ledger: Ledger, files: LostFiles | null): Ledger {
  let at = Date.now()
  while (ledger.losses.includes(at)) at += 1
  return {
    ...ledger,
    losses: [...ledger.losses, at],
    ...(files ? { lost: { ...ledger.lost, [at]: files } } : {}),
  }
}

/** The ledger with the files that were gone or older than it knows them, or null when none was. */
function withSeen(ledger: Ledger, { missing, stamps, setAside }: Seen): Ledger | null {
  const gone = ledger.present.filter((name) => missing.includes(name))
  const present = ledger.present.filter((name) => !gone.includes(name))
  const known = ledger.stamps ?? {}
  // A folder on an older client has no baseline. Its first stamp is not a loss.
  const replaced = present.filter(
    (name) => known[name] && stamps[name] !== undefined && stamps[name] < known[name],
  )
  const awaited = [...new Set([...(ledger.awaited ?? []), ...gone, ...replaced, ...setAside])]
  if (gone.length + replaced.length === 0) {
    return awaited.length > (ledger.awaited?.length ?? 0) ? { ...ledger, awaited } : null
  }
  if (gone.length > 0) log.warn(`Gone since the last sync: ${gone.join(', ')}`)
  if (replaced.length > 0) log.warn(`Older than at the last sync: ${replaced.join(', ')}`)
  const kept = Object.entries(known).filter(([name]) => !gone.includes(name))
  const next = {
    ...ledger,
    present,
    // Counted once: from now on the older copy is the one to compare with.
    stamps: {
      ...Object.fromEntries(kept),
      ...Object.fromEntries(replaced.map((name) => [name, stamps[name]!])),
    },
    awaited,
  }
  if (gone.includes('market-keys.json') || replaced.includes('market-keys.json')) {
    delete next.pluginClearRevision
  }
  return withLoss(next, { gone, replaced })
}

// A folder backup carries this file even when copying it gives the folder a new mtime.
export const FOLDER_STAMP = '.sync-stamp'
const folders = new Set<string>(SYNCED_FILES.filter((name) => !name.endsWith('.json')))

export type FolderIssue =
  | { name: string; reason: 'folder_restored'; stamp: number }
  | { name: string; reason: 'write_failed' | 'read_failed' }

/** The stamps of the files that can be read; 0 for a file without one. */
async function stampsOf(
  dataPath: string,
  names: readonly string[],
  issues?: FolderIssue[],
): Promise<{ stamps: Record<string, number>; checksums: Map<string, string> }> {
  const checksums = new Map<string, string>()
  const read = await Promise.all(
    names.map(async (name) => {
      const path = join(dataPath, name)
      if (folders.has(name)) {
        // Do not read or write a marker through a symlink or directory junction.
        const info = await lstat(path).catch(() => null)
        if (!info) issues?.push({ name, reason: 'read_failed' })
        if (!info?.isDirectory()) return null
        const file = await readJsonFile(join(path, FOLDER_STAMP))
        if (file.kind === 'ok') {
          const checksum = (file.value as { checksum?: unknown } | null)?.checksum
          if (typeof checksum === 'string') checksums.set(name, checksum)
        }
        return [name, file.kind === 'ok' ? stampOf(file.value) : 0] as const
      }
      const file = await readJsonFile(path)
      return file.kind === 'ok' ? ([name, stampOf(file.value)] as const) : null
    }),
  )
  return { stamps: Object.fromEntries(read.filter((entry) => entry !== null)), checksums }
}

async function missingFrom(dataPath: string, names: readonly string[]): Promise<string[]> {
  const found = await Promise.all(names.map((name) => exists(join(dataPath, name))))
  return names.filter((_, index) => !found[index])
}

let queue: Promise<unknown> = Promise.resolve()

/** Runs one change of a ledger at a time. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run)
  queue = next.catch(() => {})
  return next
}

async function write(dataPath: string, ledger: Ledger): Promise<void> {
  unwritten.set(dataPath, ledger)
  await writeFileAtomic(ledgerPath(dataPath), `${JSON.stringify(ledger, null, 2)}\n`, 0o600)
  unwritten.delete(dataPath)
}

// The settings writer calls this only after its atomic rename. A profile which never synced
// has no ledger and needs no second copy.
export function rememberSettings(
  dataPath: string,
  settings: SavedSettings,
  recovering: boolean,
): Promise<void> {
  return inTurn(async () => {
    const ledger = await readLedger(dataPath)
    if (!ledger || (!recovering && ledger.awaited?.includes('settings.json'))) return
    const present = ledger.present.includes('settings.json')
      ? ledger.present
      : [...ledger.present, 'settings.json']
    await write(dataPath, {
      ...ledger,
      present,
      settings,
      stamps: { ...ledger.stamps, 'settings.json': settings.savedAt },
    })
  }).catch((error: unknown) => {
    // settings.json already landed. The next sync retries the ledger from unwritten.
    log.error('Could not write sync/files.json', error)
  })
}

export function savedChoices(dataPath: string): Promise<Record<string, unknown> | undefined> {
  return inTurn(async () => {
    // One that does not read keeps its copy for a later start.
    const ledger = await readLedger(dataPath).catch(unlessUnread(null))
    if (!ledger?.awaited?.includes('settings.json')) return undefined
    // Editing a setting removes it from the store's pending choices. The ledger can still
    // be waiting for a retry, so do not hand out its own copy.
    return structuredClone(ledger.settings?.choices)
  })
}

/** Notes what is gone since sync last ran. Called at start, before anything writes a new file. */
export function noteLostFiles(dataPath: string): Promise<void> {
  return inTurn(async () => {
    let ledger: Ledger | null
    try {
      ledger = await readLedger(dataPath)
    } catch (error) {
      if (!unnoted.has(dataPath)) unnoted.set(dataPath, await seenIn(dataPath, SYNCED_FILES))
      throw error
    }
    if (!ledger) {
      // A version without the ledger synced here: only settings.json is sure to have been there.
      if (!(await exists(join(dataPath, 'sync', 'owner.json')))) return
      ledger = { version: 1, present: ['settings.json'], losses: [] }
    }
    const next = withSeen(ledger, await seenIn(dataPath, ledger.present))
    if (next) await write(dataPath, next)
  }).catch((error: unknown) => log.error('Could not note the lost files', error))
}

async function seenIn(dataPath: string, names: readonly string[]): Promise<Seen> {
  const missing = await missingFrom(dataPath, names)
  const found = names.filter((name) => !missing.includes(name))
  return { missing, stamps: (await stampsOf(dataPath, found)).stamps, setAside: [] }
}

/** A live store has reloaded this particular backup. Only lower the baseline for that
 * copy, so a second replacement during the reload still gets a turn of its own. */
export function noteRestoredFolder(
  dataPath: string,
  name: string,
  stamp: number,
): Promise<boolean> {
  return inTurn(async () => {
    const ledger = await readLedger(dataPath)
    if (!ledger || !folders.has(name) || (ledger.stamps?.[name] ?? 0) <= stamp) return false
    const { stamps } = await stampsOf(dataPath, [name])
    if (stamps[name] !== stamp) return false
    const next = { ...ledger, stamps: { ...ledger.stamps, [name]: stamp } }
    await write(dataPath, withLoss(next, { gone: [], replaced: [name] }))
    return true
  })
}

/**
 * Remembers the files that are there when sync reads this computer, and notes what went missing
 * while the app runs. Such a file stays known: what memory still holds of it is gone at the next
 * start, which then counts a loss of its own.
 */
export function rememberFiles(
  dataPath: string,
  choices?: Record<string, unknown>,
  folderChecksums: Partial<Record<SyncedFile, string>> = {},
  unreadableFolders?: ReadonlySet<string>,
): Promise<FolderIssue[]> {
  return inTurn(async () => {
    const ledger = (await readLedger(dataPath)) ?? { version: 1, present: [], losses: [] }
    const missing = await missingFrom(dataPath, SYNCED_FILES)
    const added = SYNCED_FILES.filter(
      (name) => !missing.includes(name) && !ledger.present.includes(name),
    )
    const gone = ledger.present.filter(
      // A live settings store still holds every choice. Keep the file on the list so
      // the next start can recover it if it is still missing then.
      (name) =>
        !(choices && name === 'settings.json') &&
        missing.includes(name) &&
        !counted.has(join(dataPath, name)),
    )
    const known = ledger.stamps ?? {}
    // An older copy put back while the app runs is noticed at the next start, unless the app
    // writes the file again before, so a stamp only ever rises here.
    const issues: FolderIssue[] = []
    for (const name of unreadableFolders ?? []) issues.push({ name, reason: 'read_failed' })
    const { stamps, checksums } = await stampsOf(
      dataPath,
      SYNCED_FILES.filter((name) => !missing.includes(name) && !unreadableFolders?.has(name)),
      issues,
    )
    for (const name of folders) {
      const stamp = stamps[name]
      if (stamp === undefined) continue
      if (stamp < (known[name] ?? 0)) {
        // The live stores may still expose the previous contents. Pause just this folder.
        // Only resume after reloading it and recording the loss for the next pull.
        issues.push({ name, reason: 'folder_restored', stamp })
        continue
      }
      const checksum = folderChecksums[name as SyncedFile]
      if (stamp && (checksum === undefined || checksum === checksums.get(name))) continue
      const path = join(dataPath, name, FOLDER_STAMP)
      const marker = stamped(path, { checksum })
      try {
        await writeFileAtomic(path, JSON.stringify(marker), 0o600)
        stamps[name] = stampOf(marker)
      } catch {
        issues.push({ name, reason: 'write_failed' })
      }
    }
    const later = Object.entries(stamps).filter(([name, stamp]) => stamp > (known[name] ?? 0))
    const savedAt = stamps['settings.json']
    const seed =
      choices &&
      !ledger.awaited?.includes('settings.json') &&
      savedAt &&
      savedAt >= (known['settings.json'] ?? 0) &&
      (ledger.settings?.savedAt !== savedAt || !isDeepStrictEqual(choices, ledger.settings.choices))
        ? { savedAt, choices }
        : undefined
    if (seed || added.length + gone.length + later.length > 0 || unwritten.has(dataPath)) {
      const next = {
        ...ledger,
        present: [...ledger.present, ...added],
        ...(seed ? { settings: seed } : {}),
        stamps: { ...known, ...Object.fromEntries(later) },
      }
      if (gone.length > 0) log.warn(`Gone while the app runs: ${gone.join(', ')}`)
      await write(dataPath, gone.length > 0 ? withLoss(next, { gone, replaced: [] }) : next)
    }
    for (const name of SYNCED_FILES) {
      if (missing.includes(name)) counted.add(join(dataPath, name))
      else counted.delete(join(dataPath, name))
    }
    return issues
  })
}

/** Removes a file the user has emptied, so that its absence is no loss. */
export function removeEmptiedFile(dataPath: string, name: SyncedFile): Promise<void> {
  return inTurn(async () => {
    try {
      const ledger = await readLedger(dataPath)
      if (ledger?.present.includes(name)) {
        const present = ledger.present.filter((known) => known !== name)
        const stamps = { ...ledger.stamps }
        delete stamps[name]
        await write(dataPath, { ...ledger, present, stamps })
      }
    } catch (error) {
      log.error(`Could not note that ${name} is empty`, error)
    }
    await rm(join(dataPath, name), { force: true })
  })
}

/** Notes a file that the start moves aside as corrupt, if this computer ever synced. */
export function noteSetAside(dataPath: string, name: SyncedFile): Promise<void> {
  return inTurn(async () => {
    let ledger: Ledger | null
    try {
      ledger = await readLedger(dataPath)
    } catch (error) {
      unnoted.get(dataPath)?.setAside.push(name)
      throw error
    }
    if (!ledger || ledger.awaited?.includes(name)) return
    await write(dataPath, { ...ledger, awaited: [...(ledger.awaited ?? []), name] })
  }).catch((error: unknown) => log.error(`Could not note that ${name} was set aside`, error))
}

/** Whether a file was lost and a sync may still bring its content back; true while nothing tells. */
export function isAwaited(dataPath: string, name: SyncedFile): Promise<boolean> {
  return inTurn(async () => (await readLedger(dataPath))?.awaited?.includes(name) ?? false).catch(
    unlessUnread(true),
  )
}

/** What to go by while the ledger does not read. */
function unlessUnread<T>(value: T): (error: unknown) => T {
  return (error) => {
    if (error instanceof UnreadFileError) return value
    throw error
  }
}

/** A missing or quarantined vault cannot be used to restore a proof later. */
export function acceptPluginClears(
  dataPath: string,
  revision: string | undefined,
): Promise<boolean> {
  return inTurn(async () => {
    const ledger = await readLedger(dataPath)
    if (!ledger?.pluginClearRevision) return false
    if (ledger.pluginClearRevision === revision) return true
    const next = { ...ledger }
    delete next.pluginClearRevision
    await write(dataPath, next)
    return false
  })
}

/** Invalidate older proofs before changing the vault, even between two sync rounds. */
export function reservePluginClearRevision(
  dataPath: string,
  revision: string | undefined,
): Promise<boolean> {
  return inTurn(async () => {
    // Keys are saved without the ledger, too, only with no proof. The next start ends an older one.
    const ledger = await readLedger(dataPath).catch(unlessUnread(null))
    if (!ledger?.present.includes('market-keys.json')) return false
    const next = { ...ledger }
    if (revision) next.pluginClearRevision = revision
    else delete next.pluginClearRevision
    await write(dataPath, next)
    return true
  })
}

// A rejected setting must not come back after a failed pull or while MCP is waiting
// for approval. Keep the loss itself, and never discard a later edit from another store.
export function discardInvalidChoices(
  dataPath: string,
  rejected: Record<string, unknown>,
): Promise<void> {
  return inTurn(async () => {
    const ledger = await readLedger(dataPath)
    if (!ledger?.awaited?.includes('settings.json') || !ledger.settings) return
    const choices = { ...ledger.settings.choices }
    for (const [key, value] of Object.entries(rejected)) {
      if (isDeepStrictEqual(choices[key], value)) delete choices[key]
    }
    if (Object.keys(choices).length !== Object.keys(ledger.settings.choices).length) {
      await write(dataPath, { ...ledger, settings: { ...ledger.settings, choices } })
    }
  })
}

/** A sync brought back what the cloud has of the lost files. */
export function noteReturned(dataPath: string): Promise<void> {
  return inTurn(async () => {
    const ledger = await readLedger(dataPath)
    if (ledger?.awaited?.length) await write(dataPath, { ...ledger, awaited: [] })
  })
}

/** Every loss of synced content here: files gone, replaced by an older copy or set aside as corrupt. */
export async function lossesOf(dataPath: string): Promise<SyncedFilesLoss[]> {
  const ledger = await readLedger(dataPath)
  const losses: SyncedFilesLoss[] = (ledger?.losses ?? []).map((at) => ({
    at,
    files: ledger?.lost?.[at] ?? null,
  }))
  for (const folder of ['', 'memory/', 'remote/', 'state/']) {
    for (const file of await readdir(join(dataPath, folder)).catch(() => [])) {
      const [, stem, ms, hour, minute, second, rest] = CORRUPT_RE.exec(file) ?? []
      const name = `${folder}${stem}.json`
      if (!(SYNCED_FILES as readonly string[]).includes(name)) continue
      // A rewritten list still has a baseline for its readable rows. Its ledger covers the rest.
      if (
        (name === 'state/routines.json' || name === 'remote/hosts.json') &&
        (await exists(join(dataPath, name)))
      )
        continue
      losses.push({
        at: ms ? Number(ms) : Date.parse(`${hour}:${minute}:${second}.${rest}Z`),
        files: { gone: [name], replaced: [] },
      })
    }
  }
  return losses
}
