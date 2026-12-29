import type { ConfigSyncDomain } from '@shared/config-sync'
import type { PersistedSyncState } from './manager'
import type { CollectionItemRecord } from './merge'
import type { ExportedSyncItems, PortableMcpItem } from './provider'
import { itemKey } from './rollback-keys'

export interface StagedExecutableEntry {
  approvalId: string
  domain: Exclude<ConfigSyncDomain, 'settings'>
  itemId: string
  value: unknown
  record: CollectionItemRecord
  /** Null for a new server, absent on older versions. */
  localMcp?: PortableMcpItem | null
}

/** A previous run may have pruned the inputs before the server could be installed.
 * Revisit their cloud revision instead of treating their absence as a local clear. */
export function recoverPendingInputs(
  state: Pick<PersistedSyncState, 'cursor' | 'stagedExecutables' | 'items'>,
  { mcp, secrets }: ExportedSyncItems,
): void {
  for (const { domain, itemId, localMcp } of Object.values(state.stagedExecutables)) {
    if (domain !== 'mcp' || !itemId.startsWith('server:') || localMcp || mcp[itemId]) continue
    const values = `mcp-values:${itemId.slice('server:'.length)}`
    const key = itemKey('secrets', values)
    const entry = state.items[key]
    if (!entry || secrets[values] || entry.pendingApply || entry.conflictHold) continue
    // Also cancel a deletion inferred on an earlier run, never a confirmed one.
    if (entry.record.deleted && !entry.pendingUpload) continue
    state.cursor = Math.min(state.cursor, Math.max(0, entry.revision - 1))
    delete state.items[key]
  }
}
