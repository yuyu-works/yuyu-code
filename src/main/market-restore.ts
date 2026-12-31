import { isDeepStrictEqual } from 'node:util'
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
  return patch.mcpExpectedRevision ? patch.mcpEdit?.put?.[0]?.id : undefined
}

/** Bind a restore to one put. A whole-list replacement must never supply its own baseline. */
export function checkedRestore(patch: Patch, expected: unknown): Patch | string {
  if (expected === undefined) return patch
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    return '"marketplace.mcpExpectedRevision" must be a server revision'
  }
  if (patch.mcp || patch.mcpEdit?.put?.length !== 1 || patch.mcpEdit.remove) {
    return '"marketplace.mcpExpectedRevision" requires exactly one server to put'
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

/** Merge new bundle contents at write time. A put of the same contents can be a normal switch edit. */
export function serverEdit(
  current: readonly MarketServer[],
  edit: ListEdit<MarketServer>,
): ListEdit<MarketServer> {
  const next = structuredClone(edit)
  if (!next.put) return next
  next.put = next.put.map((entry) => {
    if (!isLocalBundleId(entry.id)) return entry
    const previous = current.find((item) => item.id === entry.id)
    if (!previous) return entry
    const { title, version, spec } = entry
    if (
      previous.title === title &&
      previous.version === version &&
      isDeepStrictEqual(previous.spec, spec)
    ) {
      return entry
    }
    return { ...previous, title, version, spec }
  })
  return next
}
