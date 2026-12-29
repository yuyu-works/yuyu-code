import type { MarketServer } from '@shared/marketplace'
import type { SettingsFile } from '@shared/settings'
import { isAppMcpName } from '@shared/yuyu/mcp-names'

/** The current snapshot of each store carries its own in-memory Undo window. */
const removedNames = new WeakMap<SettingsFile, Map<string, { name: string; expiresAt: number }>>()

/** Preview and commit both check the same id and name. */
export function reservedMcpEdit(
  current: SettingsFile,
  server: MarketServer,
  previous: MarketServer | undefined,
): boolean {
  if (!isAppMcpName(server.name)) return false
  if (previous) return previous.name !== server.name
  const held = removedNames.get(current)?.get(server.id)
  return !held || held.name !== server.name || held.expiresAt <= Date.now()
}

/** Carry pending Undo entries across snapshots. Only local edits start an uninstall hold. */
export function transferMcpUndo(
  current: SettingsFile,
  next: SettingsFile,
  holdMs: number | null,
): void {
  let held = removedNames.get(current)
  const before = current.marketplace.mcp
  const after = next.marketplace.mcp
  if (!held && (holdMs === null || before === after)) return
  const now = Date.now()
  const installed = new Set(after.map(({ id }) => id))
  if (held) {
    removedNames.delete(current)
    for (const [id, { expiresAt }] of held) {
      if (installed.has(id) || expiresAt <= now) held.delete(id)
    }
  }
  if (holdMs !== null) {
    for (const { id, name } of before) {
      if (installed.has(id) || !isAppMcpName(name)) continue
      held ??= new Map()
      held.set(id, { name, expiresAt: now + holdMs })
    }
  }
  if (held?.size) removedNames.set(next, held)
}
