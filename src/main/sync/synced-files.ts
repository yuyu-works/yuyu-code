// `sync/files.json`: which files with synced content this computer has had. One that is gone was
// lost, not emptied by the user, so its content must not look deleted to sync.

import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonFile, writeFileAtomic } from '../json-file'
import { createLogger } from '../log'

const log = createLogger('synced-files')

/** The files and folders whose content sync takes as deleted when they are missing. */
export const SYNCED_FILES = [
  'settings.json',
  'market-keys.json',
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
  /** When some of them were found gone, in Unix milliseconds, each only once. */
  losses: number[]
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

async function readLedger(dataPath: string): Promise<Ledger | null> {
  const waiting = unwritten.get(dataPath)
  if (waiting) return waiting
  const read = await readJsonFile(ledgerPath(dataPath))
  if (read.kind === 'missing') return null
  const value = read.kind === 'ok' ? (read.value as Partial<Ledger> | null) : null
  if (value && Array.isArray(value.present) && Array.isArray(value.losses)) {
    return {
      version: 1,
      present: value.present.filter((name) => typeof name === 'string'),
      losses: value.losses.filter((at) => Number.isFinite(at)),
    }
  }
  // Nothing tells what else was lost with it, so that counts as a loss.
  log.warn('The list of synced files is damaged and starts over')
  const ledger = withLoss({ version: 1, present: [], losses: [] })
  unwritten.set(dataPath, ledger)
  return ledger
}

function withLoss(ledger: Ledger): Ledger {
  let at = Date.now()
  while (ledger.losses.includes(at)) at += 1
  return { ...ledger, losses: [...ledger.losses, at] }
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

/** Notes what is gone since sync last ran. Called at start, before anything writes a new file. */
export function noteLostFiles(dataPath: string): Promise<void> {
  return inTurn(async () => {
    let ledger = await readLedger(dataPath)
    if (!ledger) {
      // A version without the ledger synced here: only settings.json is sure to have been there.
      if (!(await exists(join(dataPath, 'sync', 'owner.json')))) return
      ledger = { version: 1, present: ['settings.json'], losses: [] }
    }
    const gone = await missingFrom(dataPath, ledger.present)
    if (gone.length === 0) return
    log.warn(`Gone since the last sync: ${gone.join(', ')}`)
    const present = ledger.present.filter((name) => !gone.includes(name))
    await write(dataPath, withLoss({ ...ledger, present }))
  }).catch((error: unknown) => log.error('Could not note the lost files', error))
}

/**
 * Remembers the files that are there when sync reads this computer, and notes what went missing
 * while the app runs. Such a file stays known: what memory still holds of it is gone at the next
 * start, which then counts a loss of its own.
 */
export function rememberFiles(dataPath: string): Promise<void> {
  return inTurn(async () => {
    const ledger = (await readLedger(dataPath)) ?? { version: 1, present: [], losses: [] }
    const missing = await missingFrom(dataPath, SYNCED_FILES)
    const added = SYNCED_FILES.filter(
      (name) => !missing.includes(name) && !ledger.present.includes(name),
    )
    const gone = ledger.present.filter(
      (name) => missing.includes(name) && !counted.has(join(dataPath, name)),
    )
    if (added.length > 0 || gone.length > 0 || unwritten.has(dataPath)) {
      const next = { ...ledger, present: [...ledger.present, ...added] }
      if (gone.length > 0) log.warn(`Gone while the app runs: ${gone.join(', ')}`)
      await write(dataPath, gone.length > 0 ? withLoss(next) : next)
    }
    for (const name of SYNCED_FILES) {
      if (missing.includes(name)) counted.add(join(dataPath, name))
      else counted.delete(join(dataPath, name))
    }
  })
}

/** Removes a file the user has emptied, so that its absence is no loss. */
export function removeEmptiedFile(dataPath: string, name: SyncedFile): Promise<void> {
  return inTurn(async () => {
    try {
      const ledger = await readLedger(dataPath)
      if (ledger?.present.includes(name)) {
        const present = ledger.present.filter((known) => known !== name)
        await write(dataPath, { ...ledger, present })
      }
    } catch (error) {
      log.error(`Could not note that ${name} is empty`, error)
    }
    await rm(join(dataPath, name), { force: true })
  })
}

/** Every time synced content was lost here: files that were gone, and those moved aside as corrupt. */
export async function lossTimes(dataPath: string): Promise<number[]> {
  const times = [...((await readLedger(dataPath))?.losses ?? [])]
  for (const folder of ['', 'remote/', 'state/']) {
    for (const name of await readdir(join(dataPath, folder)).catch(() => [])) {
      const [, stem, ms, hour, minute, second, rest] = CORRUPT_RE.exec(name) ?? []
      if (!(SYNCED_FILES as readonly string[]).includes(`${folder}${stem}.json`)) continue
      times.push(ms ? Number(ms) : Date.parse(`${hour}:${minute}:${second}.${rest}Z`))
    }
  }
  return times
}
