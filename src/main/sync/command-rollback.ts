// Local evidence for undoing command additions. Only the writer knows whether it created the
// directory and which files actually landed. A missing folder in a snapshot alone proves neither.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { decodeSyncItemId } from '@shared/config-sync'
import { SyncGaps } from './availability'
import { computeSyncChecksum } from './merge'
import type { SyncApplyBatch, SyncApplyItemOutcome, SyncRollbackItemRef } from './manager'
import type { ExportedSyncItems } from './provider'

/** Null counts a write without allowing removal, including writes to an existing directory. */
export type CommandAdditions = Record<string, { content: string; file: string } | null>

export interface CommandUndo {
  dir: string
  added?: CommandAdditions
  retry?: readonly SyncRollbackItemRef[]
}

const domain = 'commands-roles'
const scope = 'commandsRoles.commands'

/** A different file can have the same name and contents, even after a restart. */
async function fileIdentity(path: string): Promise<string> {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile()) throw new Error('Expected a command file')
  return computeSyncChecksum([stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].map(String))
}

export async function recordCommand(
  writes: CommandAdditions,
  dir: string,
  stem: string,
  content: string,
  createdDir: boolean,
): Promise<void> {
  const file = createdDir ? await fileIdentity(join(dir, `${stem}.md`)).catch(() => null) : null
  writes[`command:${stem}`] = file ? { file, content: computeSyncChecksum(content) } : null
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
      if (receipt === undefined) keep('not_readable')
      else if (!snapshot.missingScopes?.includes(scope)) keep('existing_folder')
      else if (!receipt) keep('not_readable')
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
