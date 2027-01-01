import {
  syncErrorText,
  type SyncBackupSnapshot,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import type { LocalSyncAdapter } from './manager'
import type { SyncBackupStore } from './merge'
import {
  exportPortableWorkspace,
  localOriginals,
  type ExportedSyncItems,
  type LocalOriginals,
} from './provider'
import { rollbackDomains } from './rollback-keys'

export function backupStateOf(
  state: ExportedSyncItems,
  originals: LocalOriginals,
): ExportedSyncItems {
  return { ...state, originals, secrets: {} }
}

/** Plan the restore against the same local content that was saved, including any read gaps. */
export async function saveForRollback(
  store: SyncBackupStore<ExportedSyncItems>,
  adapter: LocalSyncAdapter,
  target: SyncBackupSnapshot,
  optionalDomains: SyncOptionalDomains,
  now: number,
): Promise<ExportedSyncItems> {
  try {
    const { restoreDomains, effectiveOptional } = rollbackDomains({
      domains: target.domains,
      optionalDomains,
    })
    const input = await adapter.readLocalInput()
    const current = exportPortableWorkspace(input, { optionalDomains: effectiveOptional })
    const state = backupStateOf(current, localOriginals(input))
    const domains = [...restoreDomains]
    await store.createBackup({
      reason: 'pre-rollback',
      restoringId: target.id,
      domains,
      optionalDomains: effectiveOptional,
      itemCount: domains.reduce((count, domain) => count + Object.keys(state[domain]).length, 0),
      state,
      now,
    })
    return current
  } catch (cause) {
    throw new Error(
      syncErrorText('sync_snapshot_save_failed', 'Could not save a snapshot before restoring'),
      { cause },
    )
  }
}
