import {
  CONFIG_SYNC_DOMAINS,
  decodeSyncItemId,
  encodeSyncItemId,
  type ConfigSyncDomain,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import type {
  SyncApplySettingOutcome,
  SyncRestoreContext,
  SyncRollbackFailureStatus,
  SyncRollbackItemOutcome,
} from './manager'

export function rollbackDomains(context?: SyncRestoreContext) {
  const restoreDomains = new Set<ConfigSyncDomain>(
    context?.domains && context.domains.length > 0 ? context.domains : CONFIG_SYNC_DOMAINS,
  )
  const effectiveOptional: SyncOptionalDomains = context?.optionalDomains
    ? {
        botPersonas: context.optionalDomains.botPersonas === true,
        routines: context.optionalDomains.routines === true,
        sshBookmarks: context.optionalDomains.sshBookmarks === true,
        modelProviders: context.optionalDomains.modelProviders === true,
      }
    : {
        botPersonas: restoreDomains.has('optional'),
        routines: restoreDomains.has('optional'),
        sshBookmarks: restoreDomains.has('optional'),
        modelProviders: restoreDomains.has('optional'),
      }
  return { restoreDomains, effectiveOptional }
}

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

export function formatSyncRollbackErrorMessage(params: {
  status: SyncRollbackFailureStatus
  appliedCount: number
  failed: readonly SyncRollbackItemOutcome[]
  deferred: readonly SyncRollbackItemOutcome[]
}): string {
  const counts: string[] = []
  if (params.appliedCount > 0) counts.push(`${params.appliedCount} applied`)
  if (params.failed.length > 0) counts.push(`${params.failed.length} failed`)
  if (params.deferred.length > 0) counts.push(`${params.deferred.length} deferred`)
  const retryItems = [...params.failed, ...params.deferred]
  const preview = retryItems
    .slice(0, 5)
    .map((item) => {
      const detail = item.reason ? `${item.status}: ${item.reason}` : item.status
      return `${item.domain}/${item.itemId} (${item.operation}, ${detail})`
    })
    .join(', ')
  const suffix = retryItems.length > 5 ? `, and ${retryItems.length - 5} more` : ''
  const heading =
    params.status === 'partial'
      ? 'Sync rollback partially completed'
      : params.status === 'deferred'
        ? 'Sync rollback deferred'
        : 'Sync rollback failed'
  return `${heading} (${counts.join(', ')}): ${preview}${suffix}`
}
