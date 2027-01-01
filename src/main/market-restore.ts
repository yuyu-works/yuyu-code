import { isLocalBundleId } from '@shared/market-server-id'
import type { MarketServer } from '@shared/marketplace'
import { mcpProjectRevision } from '@shared/mcp-server-edit'
import type { ListEdit, SettingsPatch } from '@shared/settings'
import type { MarketKeyVersions } from './market-key-version'

export interface RestoreOptions {
  versions?: MarketKeyVersions
  restoreTargets?(servers: MarketServer[], conditionalId?: string): void
}

type Patch = NonNullable<SettingsPatch['marketplace']>

export function restoreId(patch: Patch): string | undefined {
  if (!patch.mcpExpectedRevision) return undefined
  const entry = patch.mcpEdit?.put?.[0]
  // Local command edits use the same revision check, without requesting a sign-in rollback.
  if (entry?.source === 'manual' && entry.spec.type === 'stdio' && isLocalBundleId(entry.id)) {
    return undefined
  }
  return entry?.id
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

/**
 * A local bundle install uses registry on the wire, including whole lists from iOS 0.2.14-17.
 * Settings and explicit edits use manual. Neither a spec change nor its absence signals intent.
 */
export function serverEdit(
  current: readonly MarketServer[],
  edit: ListEdit<MarketServer> | MarketServer[],
): ListEdit<MarketServer> {
  const install = (server: MarketServer): boolean =>
    server.source === 'registry' && isLocalBundleId(server.id)
  if (Array.isArray(edit)) {
    // Older clients copied the other rows from their last read to install a single bundle.
    const installs = edit.filter(install)
    edit = installs.length ? { put: installs } : { remove: current.map((s) => s.id), put: edit }
  }
  const next = structuredClone(edit)
  if (!next.put) return next
  next.put = next.put.map((entry) => {
    if (!install(entry)) return entry
    const previous = current.find((item) => item.id === entry.id)
    if (!previous) return { ...entry, source: 'manual' }
    const { title, version, spec } = entry
    return { ...previous, title, version, spec }
  })
  return next
}
