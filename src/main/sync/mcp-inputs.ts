import { specInputs } from '@shared/marketplace'
import type { McpClear } from '../market-keys'
import type { PersistedSyncState } from './manager'
import type { ExportedSyncItems, PortableMcpItem, PortableSecretItem } from './provider'
import { itemKey } from './rollback-keys'
import { computeSyncChecksum } from './merge'

type Entry = PersistedSyncState['items'][string]
type Vault = { exported: ExportedSyncItems; mcpClears: readonly McpClear[] }

const prefix = 'mcp-values:'
const serverOf = (id: string) => 'server:' + id.slice(prefix.length)

function inputs(raw: unknown) {
  const item = raw as PortableSecretItem | undefined
  return item?.kind === 'mcp_values' ? item.values : undefined
}

function declared(raw: unknown): string[] {
  const item = raw as PortableMcpItem | undefined
  return item?.kind === 'server' ? specInputs(item.spec).map(({ name }) => name) : []
}

function clearsFor(local: Vault, id: string): string[] {
  return local.mcpClears.filter((c) => prefix + c.serverId === id).map((c) => c.name)
}

// A synced item can be redacted on disk. Retain names, never values, for the next comparison.
export function remember(state: PersistedSyncState, local: Vault) {
  for (const [id, value] of Object.entries(local.exported.secrets)) {
    const fields = inputs(value)
    if (!fields) continue
    const entry = state.items[itemKey('secrets', id)]
    if (
      entry &&
      !entry.pendingApply &&
      !entry.conflictHold &&
      !entry.pendingUpload &&
      entry.record.checksum === computeSyncChecksum(value)
    ) {
      delete entry.missingAtApproval
      entry.mcpNames = Object.keys(fields)
      const cleared = clearedNames(local, entry, fields)
      if (cleared.length) entry.mcpClears = cleared
      else delete entry.mcpClears
    }
  }
  return local.mcpClears.filter(({ serverId, name }) => {
    const id = prefix + serverId
    const entry = state.items[itemKey('secrets', id)]
    return (
      entry &&
      !entry.conflictHold &&
      !entry.pendingUpload &&
      !entry.pendingApply &&
      !entry.reread &&
      (entry.record.deleted || (entry.mcpNames && !entry.mcpNames.includes(name)))
    )
  })
}

// Legacy stores could drop part or all of a snapshot without a user edit. Ask for
// the same revision again before allowing the local side to replace that snapshot.
export function revisit(state: PersistedSyncState, local: Vault, entry: Entry): boolean {
  const { record } = entry
  const id = record.itemId
  if (!id.startsWith(prefix) || entry.pendingApply || entry.conflictHold || entry.etag === null)
    return false
  if (record.deleted && !entry.pendingUpload) return false
  const here = local.exported.secrets[id]
  if (here && computeSyncChecksum(here) === record.checksum && !entry.pendingUpload) return false
  const clears = clearsFor(local, id)
  // Old target lists only describe secrets, even if the same record also held
  // ordinary environment variables. A redacted record cannot prove completeness.
  const names = entry.mcpNames ?? Object.keys(inputs(record.value) ?? {})
  if (
    !entry.reread &&
    (names.length
      ? names.every((name) => Object.hasOwn(inputs(here) ?? {}, name) || clears.includes(name))
      : clears.length > 0)
  )
    return false
  entry.reread = true
  state.cursor = Math.min(state.cursor, Math.max(0, entry.revision - 1))
  return true
}

export function clearedHere(local: Vault, id: string, remote: unknown): boolean {
  const fields = inputs(remote)
  return !!fields && clearsFor(local, id).some((name) => Object.hasOwn(fields, name))
}

export function complete(here: unknown, remote: unknown): boolean {
  const fields = inputs(here)
  return !!fields && Object.keys(inputs(remote) ?? {}).every((name) => Object.hasOwn(fields, name))
}

// Approval can precede the first pull after an upgrade. Only the fields
// already missing then may be restored on account of this pending command.
export function noteApproval(
  state: PersistedSyncState,
  secrets: ExportedSyncItems['secrets'],
  serverId: string,
  value: unknown,
) {
  const id = prefix + serverId.slice('server:'.length)
  const entry = state.items[itemKey('secrets', id)]
  if (!entry || entry.record.deleted) return
  const here = secrets[id]
  if (here && computeSyncChecksum(here) === entry.record.checksum) return
  entry.missingAtApproval = declared(value).filter(
    (name) => !Object.hasOwn(inputs(here) ?? {}, name),
  )
}

export function canRestore(
  state: PersistedSyncState,
  local: Vault,
  entry: Entry,
  remote: unknown,
): boolean {
  const id = entry.record.itemId
  const cloud = inputs(remote)
  const here = inputs(local.exported.secrets[id]) ?? {}
  if (!cloud || !Object.entries(here).every(([name, v]) => cloud[name] === v)) return false
  const command = serverOf(id)
  const server = state.items[itemKey('mcp', command)]
  if (server?.pendingApply || server?.conflictHold || state.stagedExecutables['mcp:' + command])
    return true
  // An older client did not say why a declared field went away. Keep both
  // versions for a decision, including after a downgrade that left names on disk.
  return declared(local.exported.mcp[command]).every(
    (name) =>
      !Object.hasOwn(cloud, name) ||
      Object.hasOwn(here, name) ||
      entry.missingAtApproval?.includes(name),
  )
}

// Choosing this computer's copy explicitly settles its missing fields. Persist
// that choice with the upload so a restart cannot ask the same question twice.
export function chooseLocal(entry: Entry, remote: unknown) {
  if (!entry.record.itemId.startsWith(prefix)) return
  const fields = inputs(entry.record.value) ?? {}
  const removed = Object.keys(inputs(remote) ?? {}).filter((name) => !Object.hasOwn(fields, name))
  if (removed.length) entry.mcpClears = removed
  entry.mcpNames = Object.keys(fields)
}

// Receipts in the vault expire on delivery. A peer that skipped this revision
// still needs the explicit names on later snapshots. Bound them by the live spec.
function clearedNames(local: Vault, entry: Entry, fields: Record<string, string>) {
  const id = entry.record.itemId
  const cleared = new Set([...(entry.mcpClears ?? []), ...clearsFor(local, id)])
  return declared(local.exported.mcp[serverOf(id)]).filter(
    (name) => cleared.has(name) && !Object.hasOwn(fields, name),
  )
}

export function proof(local: Vault, entry: Entry) {
  const fields = inputs(entry.record.value)
  return fields ? { mcpClears: clearedNames(local, entry, fields) } : {}
}

export function hold(
  state: PersistedSyncState,
  local: Vault,
  entry: Entry,
  afterCommands: boolean,
): boolean {
  const { itemId: id, deleted, value } = entry.record
  if (!id.startsWith(prefix)) return false
  if (entry.reread) return true
  const clears = clearsFor(local, id)
  if (deleted) return !clears.length && !entry.mcpClears?.length
  const serverId = serverOf(id)
  const server = state.items[itemKey('mcp', serverId)]
  const names = Object.keys(inputs(value) ?? {})
  const known = entry.mcpNames ?? []
  if (
    server?.conflictHold ||
    server?.pendingApply ||
    (server?.gated && !server.pendingUpload) ||
    state.stagedExecutables['mcp:' + serverId] ||
    (afterCommands && server?.pendingUpload)
  ) {
    return !clears.length || names.some((name) => !known.includes(name))
  }
  // A conflict may have been settled in favour of a command without these inputs.
  const allowed = declared(local.exported.mcp[serverId])
  return !!server && names.some((name) => !allowed.includes(name) && !known.includes(name))
}

// A legacy sender can replace a whole record after pruning values its command
// never saw. Missing declared fields of an established command are normal clears.
export function ambiguous(
  state: PersistedSyncState,
  local: Vault,
  id: string,
  remote: unknown,
  proof?: unknown,
): boolean {
  if (!id.startsWith(prefix)) return false
  const here = inputs(local.exported.secrets[id])
  if (!here) return false
  const missing = Object.keys(here).filter((name) => !Object.hasOwn(inputs(remote) ?? {}, name))
  if (!missing.length) return false
  if (Array.isArray(proof)) return missing.some((name) => !proof.includes(name))
  const serverId = serverOf(id)
  const server = state.items[itemKey('mcp', serverId)]
  if (server?.record.deleted) return false
  const installed = local.exported.mcp[serverId]
  const names = declared(installed)
  return (
    !!server?.conflictHold ||
    !!server?.gated ||
    missing.some((name) => !names.includes(name) || server?.mcpAdded?.includes(name))
  )
}

// A later edit of the same command does not prove that every peer has
// installed the version introducing an input.
export function newInputs(previous: unknown, next: unknown, added: string[] = []): string[] {
  const old = declared(previous)
  const command = next as PortableMcpItem
  return previous && command?.kind === 'server' && command.spec.type === 'stdio'
    ? declared(next).filter((name) => !old.includes(name) || added.includes(name))
    : []
}
