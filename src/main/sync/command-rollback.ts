// Local evidence for undoing command additions. Only the writer knows whether it created the
// directory and which files actually landed. A missing folder in a snapshot alone proves neither.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SyncGaps } from './availability'
import { computeSyncChecksum } from './merge'
import type { SyncApplyBatch, SyncApplyItemOutcome } from './manager'
import type { ExportedSyncItems } from './provider'

/** Null counts a write without allowing removal, including writes to an existing directory. */
export type CommandAdditions = Record<string, { content: string; file: string } | null>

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
  const file = createdDir
    ? await fileIdentity(join(dir, `${stem}.md`)).catch(() => null)
    : null
  writes[`command:${stem}`] = file ? { file, content: computeSyncChecksum(content) } : null
}

export function planCommandUndo(
  added: CommandAdditions,
  snapshot: ExportedSyncItems,
  current: ExportedSyncItems,
  asked: (id: string) => boolean,
  batch: SyncApplyBatch,
  failed: SyncApplyItemOutcome[],
): void {
  batch.undoCommands = added
  const before = new SyncGaps(snapshot)
  const now = SyncGaps.fromSnapshot(current)
  for (const [itemId, receipt] of Object.entries(added)) {
    if (!itemId.startsWith('command:') || !asked(itemId)) continue
    const file = current[domain][itemId]
    if (now.has(domain, itemId)) {
      failed.push({ domain, itemId, status: 'failed', reason: 'not_readable' })
    } else if (!file) {
      // An earlier attempt already removed it from a readable folder.
      continue
    } else if (
      !snapshot.missingScopes?.includes(scope) ||
      before.has(domain, itemId) ||
      Object.hasOwn(snapshot[domain], itemId) ||
      !receipt ||
      computeSyncChecksum(file.content) !== receipt.content
    ) {
      failed.push({ domain, itemId, status: 'failed', reason: 'local_change' })
    } else {
      batch.deletes.push({ domain, itemId })
    }
  }
}

/** Recheck the actual path after batch validation, immediately before removal. */
export async function checkCommandRemoval(
  dir: string,
  stem: string,
  added: CommandAdditions,
): Promise<void> {
  const path = join(dir, `${stem}.md`)
  const receipt = added[`command:${stem}`]
  if (
    !receipt ||
    !(await lstat(dir)).isDirectory() ||
    (await fileIdentity(path)) !== receipt.file ||
    computeSyncChecksum(await readFile(path, 'utf8')) !== receipt.content
  ) {
    throw new Error('Command changed during restore')
  }
}
