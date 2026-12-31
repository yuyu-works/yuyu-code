import { decodeSyncItemId } from '@shared/config-sync'
import type { SyncUnavailableItem } from '@shared/config-sync-bridge'
import { isLocalBundleId } from '@shared/market-server-id'
import type { LocalSecretsVaultInput } from './provider'

/** Apply the same boundary to live records, old snapshots and deletions without a payload. */
export function isLocalBundleItem(domain: string, itemId: string, value?: unknown): boolean {
  if (domain !== 'mcp' && domain !== 'secrets') return false
  const id = decodeSyncItemId(itemId) ?? itemId
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  if (domain === 'mcp') {
    return (
      isLocalBundleId(id.startsWith('server:') ? id.slice(7) : id) ||
      (record?.kind === 'server' && isLocalBundleId(record.id))
    )
  }
  return (
    ((id.startsWith('mcp-values:') || id.startsWith('mcp-oauth:')) &&
      isLocalBundleId(id.slice(id.indexOf(':') + 1))) ||
    ((record?.kind === 'mcp_values' || record?.kind === 'mcp_oauth') &&
      isLocalBundleId(record.serverId))
  )
}

export function portableVault(
  vault: LocalSecretsVaultInput,
  skip: (item: SyncUnavailableItem) => void,
): LocalSecretsVaultInput {
  const result = { ...vault }
  for (const field of ['mcpValues', 'mcpTargets', 'mcpOauth'] as const) {
    const entries = vault[field]
    if (!entries) continue
    const local = Object.keys(entries).filter(isLocalBundleId)
    if (!local.length) continue
    const kept = { ...entries }
    for (const id of local) {
      delete kept[id]
      const itemId = (field === 'mcpOauth' ? 'mcp-oauth:' : 'mcp-values:') + id
      if (field !== 'mcpTargets' || !vault.mcpValues?.[id]) {
        skip({ domain: 'secrets', itemId, reason: 'not_portable' })
      }
    }
    Object.assign(result, { [field]: kept })
  }
  return result
}
