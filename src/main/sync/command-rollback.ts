// Local evidence for undoing command additions. Only the writer knows which files were not there
// before and actually landed. A file missing in a snapshot alone proves neither.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { decodeSyncItemId } from '@shared/config-sync'
import { SyncGaps } from './availability'
import { computeSyncChecksum } from './merge'
import type { SyncApplyBatch, SyncApplyItemOutcome, SyncRollbackItemRef } from './manager'
import type { ExportedSyncItems } from './provider'

/** Null counts a write without allowing removal, including one over a file that was there. */
export type CommandAdditions = Record<string, { content: string; file: string } | null>

export interface CommandUndo {
  dir: string
  added?: CommandAdditions
  retry?: readonly SyncRollbackItemRef[]
}

const domain = 'commands-roles'

/** A different file can have the same name and contents, even after a restart. */
async function fileIdentity(path: string): Promise<string> {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile()) throw new Error('Expected a command file')
  return computeSyncChecksum([stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].map(String))
}

export async function recordCommand(
  writes: CommandAdditions,
  path: string,
  stem: string,
  content: string,
  isNew: boolean,
): Promise<void> {
  const file = isNew ? await fileIdentity(path).catch(() => null) : null
  writes[`command:${stem}`] = file ? { file, content: computeSyncChecksum(content) } : null
}

/** What the sync of this snapshot and every later one added, by the newest receipt of each. */
export function additionsSince(
  receipts: Readonly<Record<string, CommandAdditions>> | undefined,
  snapshotId: string,
): CommandAdditions | undefined {
  // Without receipts of its own, nobody can tell what that sync brought.
  if (!receipts?.[snapshotId]) return undefined
  const added: CommandAdditions = {}
  // Each sync adds its receipts last, so the keys are in the order of the snapshots.
  const ids = Object.keys(receipts)
  for (const id of ids.slice(ids.indexOf(snapshotId))) Object.assign(added, receipts[id])
  return added
}

export function planCommandUndo(
  undo: CommandUndo,
  snapshot: ExportedSyncItems,
  current: ExportedSyncItems,
  asked: (id: string) => boolean,
  batch: SyncApplyBatch,
  failed: SyncApplyItemOutcome[],
): void {
  batch.undoCommands = undo
  const before = new SyncGaps(snapshot)
  const now = SyncGaps.fromSnapshot(current)
  const { added, retry } = undo
  // An interrupted sync may leave the snapshot and files but no receipts.
  const ids = new Set(Object.keys(added ?? current[domain]))
  for (const item of added ? [] : now.listItems()) {
    if (item.domain === domain) ids.add(item.itemId)
  }
  for (const item of retry ?? []) {
    if (item.domain === domain && item.operation === 'delete')
      ids.add(decodeSyncItemId(item.itemId) ?? item.itemId)
  }
  for (const itemId of ids) {
    if (!itemId.startsWith('command:') || !asked(itemId)) continue
    if (Object.hasOwn(snapshot[domain] ?? {}, itemId)) continue
    const file = current[domain][itemId]
    const receipt = added?.[itemId]
    const keep = (reason: string) => failed.push({ domain, itemId, status: 'failed', reason })
    if (now.has(domain, itemId) || before.has(domain, itemId)) {
      keep('not_readable')
    } else if (file) {
      if (!receipt) keep('not_readable')
      else if (computeSyncChecksum(file.content) !== receipt.content) keep('local_change')
      else batch.deletes.push({ domain, itemId })
    }
  }
}

/** Rename on the same volume so even a save racing the move remains recoverable. */
export async function moveCommand(dir: string, stem: string, undo: CommandUndo): Promise<void> {
  const path = join(dir, `${stem}.md`)
  const receipt = undo.added?.[`command:${stem}`]
  if (!receipt || !(await lstat(dir)).isDirectory()) throw new Error('Unconfirmed command')
  if (
    (await fileIdentity(path)) !== receipt.file ||
    computeSyncChecksum(await readFile(path, 'utf8')) !== receipt.content
  ) {
    throw Object.assign(new Error('Command changed during restore'), { code: 'local_change' })
  }
  await mkdir(undo.dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(undo.dir)).isDirectory()) throw new Error('Invalid restore folder')
  await rename(path, join(undo.dir, `${stem}-${randomUUID()}.md`))
}
