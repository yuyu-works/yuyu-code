// A failed folder replacement can leave the old skill, a new draft or the exact
// version we meant to apply. Decide from a fresh read before recording a conflict.

import { syncErrorText, type SyncConflictCopy } from '@shared/config-sync'
import type { SyncGaps } from './availability'
import { SyncBackendError } from './cloud-backend'
import type { PersistedSyncState, SyncApplyBatch, SyncApplyResult } from './manager'
import { computeSyncChecksum, type CollectionItemRecord } from './merge'
import { clearPendingApply, type PendingApply } from './pending-apply'
import type { ExportedSyncItems } from './provider'
import { itemKey } from './rollback-keys'

interface SkillRead {
  exported: Pick<ExportedSyncItems, 'skills'>
  gaps: Pick<SyncGaps, 'has'>
}

/** Wait for the pull in case the other computer has since reinstalled the skill. */
export function clearRemovedSkills(state: PersistedSyncState, local: SkillRead): void {
  for (const conflict of state.conflicts) {
    const { domain, itemId } = conflict
    if (domain !== 'skills' || conflict.resolved || conflict.pendingChoice) continue
    if (!itemId.startsWith('custom:') || conflict.remoteChecksum !== 'deleted') continue
    if (local.exported.skills[itemId] || local.gaps.has(domain, itemId)) continue
    conflict.resolved = true
    delete state.items[itemKey(domain, itemId)]
  }
}

/** A save while the choice waited in the queue may not have reached the conflict yet. */
export function refreshSkillChoice(
  conflict: SyncConflictCopy,
  local: SkillRead,
  now: () => number,
): boolean {
  if (conflict.domain !== 'skills' || !conflict.itemId.startsWith('custom:')) return false
  const here = local.exported.skills[conflict.itemId]
  const checksum = here ? computeSyncChecksum(here) : 'deleted'
  if (checksum === conflict.localChecksum) return false
  conflict.localValue = structuredClone(here ?? null)
  conflict.localChecksum = checksum
  conflict.localUpdatedAt = now()
  return true
}

/** Keep the original conflict and its remote version if applying a choice failed. */
export async function keepSkillChoiceOpen(
  conflict: SyncConflictCopy,
  batch: SyncApplyBatch,
  result: SyncApplyResult | void,
  read: () => Promise<SkillRead>,
  now: () => number,
): Promise<boolean> {
  const { domain, itemId } = conflict
  const failed = result?.upserts?.find(
    (item) => item.domain === domain && item.itemId === itemId && item.status !== 'applied',
  )
  if (!failed) return false
  const after = await read()
  if (after.gaps.has('skills', itemId)) return true
  refreshSkillChoice(conflict, after, now)
  const wanted = batch.upserts.find((item) => item.domain === domain && item.itemId === itemId)
  if (wanted && conflict.localChecksum === computeSyncChecksum(wanted.value)) {
    // The same edit landed independently. Do not schedule a stale write for the next sync.
    failed.status = 'applied'
    delete failed.reason
    return false
  }
  return true
}

/** The choice changed nothing here, so the page has to hear why the conflict is still open. */
export function assertSkillSaved(
  conflict: SyncConflictCopy,
  before: SyncConflictCopy['localChecksum'],
): void {
  if (conflict.localChecksum === before) {
    throw new SyncBackendError(
      'write_failed',
      syncErrorText('sync_skill_save_failed', 'The skill could not be saved here'),
    )
  }
}

/** Called only after a reported local change and a successful read of this item. */
export function settleSkillChange(
  entry: PendingApply & { record: CollectionItemRecord },
  before: SkillRead,
  after: SkillRead,
): 'done' | 'retry' | 'conflict' {
  const { domain, itemId, deleted, checksum } = entry.record
  const original = before.exported.skills[itemId]
  if (domain !== 'skills' || deleted || original?.kind !== 'custom') return 'conflict'
  const latest = after.exported.skills[itemId]
  if (!latest) return 'conflict'
  const here = computeSyncChecksum(latest)
  if (here === checksum) {
    clearPendingApply(entry)
    entry.record.baseChecksum = checksum
    return 'done'
  }
  return here === computeSyncChecksum(original) ? 'retry' : 'conflict'
}
