import { decodeSyncItemId, encodeSyncItemId, type ConfigSyncDomain } from '@shared/config-sync'
import type { SyncApplySettingOutcome, SyncRollbackItemOutcome } from './manager'

/** Settings count toward progress, but only unsuccessful ones need a retry selector. */
export function resolveRollbackSettings(
  outcomes: readonly SyncApplySettingOutcome[] | undefined,
  failed: SyncRollbackItemOutcome[],
  deferred: SyncRollbackItemOutcome[],
): number {
  let applied = 0
  for (const { key, status, reason } of outcomes ?? []) {
    if (status === 'applied') {
      applied++
      continue
    }
    const items = status === 'failed' ? failed : deferred
    items.push({ operation: 'upsert', domain: 'settings', itemId: key, status, reason })
  }
  return applied
}

export function rollbackOutcomeLookupKeys(
  domain: Exclude<ConfigSyncDomain, 'settings'>,
  rawItemId: string,
): string[] {
  const keys = [itemKey(domain, rawItemId)]
  const decoded = decodeSyncItemId(rawItemId)
  if (decoded && decoded !== rawItemId) {
    keys.push(itemKey(domain, decoded))
  }
  if (rawItemId.length > 0) {
    const encoded = encodeSyncItemId(rawItemId)
    if (encoded !== rawItemId) {
      keys.push(itemKey(domain, encoded))
    }
  }
  return keys
}

export function itemKey(domain: ConfigSyncDomain, itemId: string): string {
  return `${domain}\0${itemId}`
}
