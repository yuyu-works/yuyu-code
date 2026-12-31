// Pinning a choice to its versions and deciding when a conflict may keep both copies.

import { createHash } from 'node:crypto'
import type { ConfigSyncDomain, SyncConflictCopy } from '@shared/config-sync'

// The opaque local version keeps the remote checksum private. A change on either side
// makes an earlier choice unusable, even if the masked text is identical.
export function conflictChoiceId(id: string, version: string, remoteChecksum: string): string {
  const tag = createHash('sha256')
    .update(JSON.stringify([id, version, remoteChecksum]))
    .digest('hex')
  return `${id}.${tag}`
}

export function skillChoiceId(conflict?: SyncConflictCopy): string | undefined {
  if (conflict?.domain !== 'skills') return undefined
  return conflictChoiceId(conflict.id, conflict.localChecksum, conflict.remoteChecksum)
}

/** Whether a conflicted item can be saved a second time under another name. */
export function canCopyConflictValue(domain: ConfigSyncDomain, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const item = value as { kind?: unknown; body?: unknown; content?: unknown }
  if (domain === 'memory') return item.kind === 'memory' && typeof item.body === 'string'
  return (domain === 'commands-roles' || domain === 'workflows') && typeof item.content === 'string'
}

interface CopyState {
  items: Readonly<
    Record<
      string,
      { record: { domain: string; itemId: string; deleted: boolean }; conflictHold?: boolean }
    >
  >
  stagedExecutables: Readonly<Record<string, { domain: string; itemId: string }>>
}

/**
 * The ids of what is synced or still has to be written here, which a copy must not take. In lower
 * case, since some file systems ignore the case of a name.
 */
export function syncedCopyIds(domain: ConfigSyncDomain, state: CopyState): Set<string> {
  const items = Object.values(state.items)
    .filter(({ record, conflictHold }) => !record.deleted || conflictHold)
    .map(({ record }) => record)
  return new Set(
    [...items, ...Object.values(state.stagedExecutables)]
      .filter((item) => item.domain === domain)
      .map(({ itemId }) => itemId.toLowerCase()),
  )
}
