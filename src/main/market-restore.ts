import type { MarketServer } from '@shared/marketplace'
import { mcpProjectRevision } from '@shared/mcp-server-edit'
import type { SettingsPatch } from '@shared/settings'
import type { MarketKeyVersions } from './market-key-version'

export interface RestoreOptions {
  versions?: MarketKeyVersions
  restoreTargets?(servers: MarketServer[], conditionalId?: string): void
}

type Patch = NonNullable<SettingsPatch['marketplace']>

export function restoreId(patch: Patch): string | undefined {
  return patch.mcpExpectedRevision ? patch.mcpEdit?.put?.[0]?.id : undefined
}

/** Bind a restore to one put. A whole-list replacement must never supply its own baseline. */
export function checkedRestore(patch: Patch, expected: unknown, undo?: unknown): Patch | string {
  if (expected === undefined && undo === undefined) return patch
  if (patch.mcp || patch.mcpEdit?.put?.length !== 1 || patch.mcpEdit.remove) {
    return 'Restoring an MCP server requires exactly one server to put'
  }
  if (undo !== undefined) {
    if (undo !== true || expected !== undefined) return 'Invalid MCP undo request'
    return { ...patch, mcpUndo: true }
  }
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    return '"marketplace.mcpExpectedRevision" must be a server revision'
  }
  return { ...patch, mcpExpectedRevision: expected }
}

/** Both the preview and the final synchronous update check the latest server. */
export function canRestoreServer(
  servers: readonly MarketServer[],
  patch: Patch,
  { versions }: RestoreOptions,
): boolean {
  if (patch.mcpExpectedRevision === undefined) return true
  const id = patch.mcpEdit?.put?.[0]?.id
  const server = servers.find((item) => item.id === id)
  if (!server) return false
  const revision = versions ? versions.revision(server) : mcpProjectRevision(server)
  return revision === patch.mcpExpectedRevision
}
