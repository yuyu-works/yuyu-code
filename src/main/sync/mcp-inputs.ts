import { specInputs } from '@shared/marketplace'
import { type KeyTargets, withoutDigests } from '@shared/yuyu/mcp-key-targets'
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

export function declared(raw: unknown): string[] {
  const item = raw as PortableMcpItem | undefined
  return item?.kind === 'server' ? specInputs(item.spec).map(({ name }) => name) : []
}

function clearsFor(local: Vault, id: string): string[] {
  return local.mcpClears.filter((c) => prefix + c.serverId === id).map((c) => c.name)
}

function waiting(state: PersistedSyncState, command: string): boolean {
  const server = state.items[itemKey('mcp', command)]
  // Rejection keeps the command gated against a reverse deletion. Only a
  // staged decision, conflict or unfinished application still holds its inputs.
  return !!(
    server?.conflictHold ||
    server?.pendingApply ||
    state.stagedExecutables['mcp:' + command]
  )
}

// After rejection the old command remains installed. Use the cloud declarations
// until this computer publishes a replacement.
function cloudInputs(state: PersistedSyncState, id: string, command: unknown, publishing: boolean) {
  const server = state.items[itemKey('mcp', id)]
  if (!server?.gated || waiting(state, id)) return undefined
  if (
    publishing &&
    (server.pendingUpload || computeSyncChecksum(command) !== server.record.checksum)
  )
    return undefined
  return server.mcpCloudInputs
}

type View = {
  exported: ExportedSyncItems
  keyTargets: ReadonlyMap<string, KeyTargets>
  localMcpInputs: Map<string, string[]>
}

function projectInputs(view: View, id: string, names: readonly string[], known: readonly string[]) {
  const item = view.exported.secrets[id]
  if (item?.kind !== 'mcp_values') return
  const shared = new Set([...names, ...known])
  const hidden = Object.keys(item.values).filter((name) => !shared.has(name))
  if (!hidden.length) return
  const { localMcpInputs } = view
  localMcpInputs.set(item.serverId, [...(localMcpInputs.get(item.serverId) ?? []), ...hidden])
  const lists = view.keyTargets.get(id)
  for (const name of hidden) {
    delete item.values[name]
    if (lists) delete lists[name]
  }
  if (!Object.keys(item.values).length) delete view.exported.secrets[id]
}

// Use one view for comparison, pending-change detection and upload. Keep
// inputs already shared with a peer even when only its command declares them.
// Other undeclared names stay in the vault, including across incoming edits.
export function project(
  state: PersistedSyncState,
  exported: ExportedSyncItems,
  vault: { mcpTargets?: Record<string, KeyTargets> } | undefined,
  domains: ReadonlySet<string>,
) {
  const localMcpInputs = new Map<string, string[]>()
  const keyTargets = new Map(
    Object.entries(vault?.mcpTargets ?? {}).map(([id, lists]) => [
      prefix + id,
      withoutDigests(lists),
    ]),
  )
  for (const [id, item] of Object.entries(exported.secrets)) {
    if (item.kind !== 'mcp_values') continue
    const serverId = serverOf(id)
    const command = exported.mcp[serverId]
    if (!command || waiting(state, serverId)) continue
    const entry = state.items[itemKey('secrets', id)]
    let known = entry?.mcpNames
    if (!known && entry?.etag && !entry.record.deleted) {
      const existing = inputs(entry.record.value)
      // A redacted or edited legacy record cannot establish the last shared names.
      if (!existing || entry.pendingUpload) continue
      known = Object.keys(existing)
    }
    const names = cloudInputs(state, serverId, command, domains.has('mcp')) ?? declared(command)
    if (entry?.pendingApply && entry.mcpClears) known = [...(known ?? []), ...entry.mcpClears]
    projectInputs({ exported, keyTargets, localMcpInputs }, id, names, known ?? [])
  }
  return { localMcpInputs, keyTargets }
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
export function revisit(
  state: PersistedSyncState,
  local: Vault,
  entry: Entry,
  preview = false,
): boolean {
  const { record } = entry
  const id = record.itemId
  if (!id.startsWith(prefix) || entry.pendingApply || entry.conflictHold || entry.etag === null)
    return false
  if (record.deleted && !entry.pendingUpload) return false
  const here = local.exported.secrets[id]
  if (here && computeSyncChecksum(here) === record.checksum && !entry.pendingUpload) return false
  const clears = clearsFor(local, id)
  // An explicit empty intersection is a settled choice too. Re-reading
  // the rejected version would ask about the same two disjoint sets again.
  if (entry.mcpNames?.length === 0 && !entry.reread) return false
  // Old target lists only describe secrets, even if the same record also held
  // ordinary environment variables. A redacted record cannot prove completeness.
  const names = entry.mcpNames ?? Object.keys(inputs(record.value) ?? {})
  // A preview cannot fetch an older redacted snapshot. Show a complete edit
  // as due, still verifying it against the cloud during the actual pull.
  if (preview && !names.length && here && !entry.reread) {
    const expected = [
      ...declared(local.exported.mcp[serverOf(id)]),
      ...Object.keys(entry.keyTargets ?? {}),
    ]
    if (expected.every((name) => Object.hasOwn(inputs(here) ?? {}, name) || clears.includes(name)))
      return false
  }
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
  if (waiting(state, command)) return true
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
  // Choosing the local value cannot publish a name belonging to a command
  // that may still lose its own conflict. Project again after both choices.
  entry.mcpNames = Object.keys(inputs(remote) ?? {}).filter((name) => Object.hasOwn(fields, name))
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
  if (waiting(state, serverId) || (afterCommands && server?.pendingUpload)) {
    return !clears.length || names.some((name) => !known.includes(name))
  }
  return known.some((name) => !names.includes(name) && !clears.includes(name))
}

// A legacy sender can replace a whole record after pruning values its command
// never saw. Missing declared fields of an established command are normal clears.
export function projectIncoming(
  state: PersistedSyncState,
  local: Vault & View,
  id: string,
  remote: unknown,
  proof?: unknown,
): boolean {
  if (!id.startsWith(prefix)) return false
  const command = serverOf(id)
  const cloud = cloudInputs(state, command, local.exported.mcp[command], false)
  if (cloud) {
    // The arriving snapshot replaces the last shared names. A name that
    // disappears from both the command and the snapshot now belongs here.
    const cleared = Array.isArray(proof) ? proof : []
    projectInputs(local, id, cloud, [...Object.keys(inputs(remote) ?? {}), ...cleared])
  }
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
    waiting(state, serverId) ||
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
