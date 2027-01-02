import { isDeepStrictEqual } from 'node:util'
import {
  CONFIG_SYNC_DOMAINS,
  type ConfigSyncCollectionDomain,
  type ConfigSyncDomain,
  type SyncBackupSnapshot,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import * as kept from '@shared/left-out-values'
import { SyncGaps } from './availability'
import type {
  LocalSyncAdapter,
  PersistedSyncState,
  SyncApplyBatch,
  SyncApplyItemOutcome,
  SyncRestoreContext,
  SyncRollbackOptions,
} from './manager'
import { computeSyncChecksum as checksum, type SyncBackupStore } from './merge'
import {
  exportPortableWorkspace,
  localOriginals,
  type ExportedSyncItems,
  type LocalOriginals,
} from './provider'
import { RestoreStopped, retryRefs, saveForRetry } from './retry-backup'
import { itemKey, rollbackDomains } from './rollback-keys'

export function backupStateOf(
  state: ExportedSyncItems,
  originals: LocalOriginals,
): ExportedSyncItems {
  return { ...state, originals, secrets: {} }
}

interface Restore {
  snapshot: SyncBackupSnapshot
  snapshotState: ExportedSyncItems
  replacesItem: (state: ExportedSyncItems, item: SyncApplyBatch['upserts'][number]) => boolean
  state: PersistedSyncState
  context: SyncRestoreContext
  options?: SyncRollbackOptions
  now: () => number
}

/** Only a restore treats an incomplete local copy as a gap. Never alter a normal sync export. */
export async function readForRollback(
  adapter: LocalSyncAdapter,
  optionalDomains: SyncOptionalDomains,
  snapshotState: ExportedSyncItems,
  source?: Restore,
): Promise<ExportedSyncItems> {
  const input = await adapter.readLocalInput()
  const current = exportPortableWorkspace(input, { optionalDomains })
  const gaps = new SyncGaps(current)
  const omit = (domain: ConfigSyncCollectionDomain, itemId: string) => {
    delete current[domain][itemId]
    current.unavailableItems ??= []
    if (current.unavailableItems.some((i) => i.domain === domain && i.itemId === itemId)) return
    current.unavailableItems.push({ domain, itemId, reason: 'not_portable' })
  }
  for (const workflow of input.workflows ?? []) {
    if (workflow.hasSiblings) omit('workflows', workflow.id)
  }
  for (const { id } of input.skills?.customRefs ?? []) {
    if (!current.skills['custom:' + id]) omit('skills', 'custom:' + id)
  }
  for (const skill of input.skills?.custom ?? []) {
    if (skill.omittedFiles) omit('skills', 'custom:' + skill.id)
  }
  // A matching checksum allows an update, but cannot bring a key back after its owner is deleted.
  const protectKey = (id: string, deleting: boolean) => {
    const key = current.secrets[id]
    const record = source?.state.items[itemKey('secrets', id)]?.record
    return gaps.has('secrets', id) || (key && (deleting || record?.baseChecksum !== checksum(key)))
  }
  for (const { source, origin, id } of input.skills?.refs ?? []) {
    if (source === 'github' && kept.sanitizeUrlSecrets(origin).stripped) omit('skills', 'ref:' + id)
  }
  for (const { id, spec } of input.mcp?.servers ?? []) {
    const item = current.mcp['server:' + id]
    if (item?.kind !== 'server') continue
    const target = source?.snapshotState.mcp?.['server:' + id]
    if (spec.type === 'http' && target?.kind === 'server') {
      const old = source?.snapshotState.originals?.servers?.find((s) => s.id === id)
      const next = kept.keepSpecSecrets(target.spec, old?.spec ?? spec, !!target.keyLeftOut).spec
      const addressOnly = checksum({ ...next, url: spec.url }) === checksum(spec)
      if (addressOnly && !kept.sanitizeUrlSecrets(spec.url).stripped) continue
    }
    if (
      (item.needsCredentials && checksum(item.spec) !== checksum(spec)) ||
      protectKey('mcp-values:' + id, !target) ||
      protectKey('mcp-oauth:' + id, !target)
    )
      omit('mcp', 'server:' + id)
  }
  if (optionalDomains.modelProviders) {
    for (const provider of input.optional?.modelProviders ?? []) {
      const key = 'provider-key:' + provider.id
      const itemId = 'model-provider:' + provider.id
      if (
        protectKey(key, !source?.snapshotState.optional?.[itemId]) ||
        (provider.key?.set && !current.secrets[key]) ||
        Object.values(provider.endpoints).some((url) => kept.sanitizeUrlSecrets(url).stripped) ||
        Object.entries(provider.headers ?? {}).some(([k, v]) =>
          kept.isSensitiveProviderHeader(k, v),
        )
      ) {
        omit('optional', itemId)
      }
    }
  }
  for (const domain of ['hosts-network', 'optional'] as const) {
    const local = domain === 'hosts-network' ? input.hostsNetwork : input.optional
    const bindings = new Map(local?.sshBookmarks?.map((s) => [s.id, s.credentialId]))
    const authTypes = new Map(local?.sshCredentials?.map((c) => [c.id, c.authType]))
    for (const [id, value] of Object.entries(current[domain])) {
      if (value.kind !== 'ssh_bookmark' && value.kind !== 'ssh_credential') continue
      const deleting = !snapshotState[domain]?.[id]
      let login = value.kind === 'ssh_bookmark' ? value.credentialId : value.id
      // Portable bookmarks omit local key files, but deleting the last bookmark removes its login.
      if (deleting && value.kind === 'ssh_bookmark') {
        login = bindings.get(value.id) ?? login
        if (login && authTypes.get(login) === 'key_file') {
          omit(domain, id)
          continue
        }
      }
      if (login && protectKey('ssh-secret:' + login, deleting)) omit(domain, id)
    }
  }
  if (!source) return current
  const { restoreDomains: domains } = rollbackDomains(source.context)
  const { servers, skills, modelProviders } = localOriginals(input)
  for (const domain of CONFIG_SYNC_DOMAINS) {
    if (domain === 'settings' && domains.has('client-prefs')) continue
    if (!domains.has(domain)) current[domain] = {}
  }
  current.warnings = []
  current.unavailableItems = current.unavailableItems?.filter((i) => domains.has(i.domain))
  return backupStateOf(current, {
    servers: servers.filter(({ id, spec }) => {
      const item = current.mcp['server:' + id]
      return item?.kind === 'server' && checksum(item.spec) === checksum(spec)
    }),
    skills: skills.filter(
      (s) => current.skills[`${s.source === 'local' ? 'custom' : 'ref'}:${s.id}`],
    ),
    modelProviders: modelProviders.filter(({ id }) => current.optional['model-provider:' + id]),
  })
}

export function skippedDeletes(
  gaps: SyncGaps,
  target: ExportedSyncItems,
  domains: Set<ConfigSyncDomain>,
): SyncApplyItemOutcome[] {
  const before = SyncGaps.fromSnapshot(target)
  return gaps.listItems().flatMap(({ domain, itemId }) => {
    if (!domains.has(domain) || domain === 'commands-roles' || !gaps.blocksRestore(domain, itemId))
      return []
    if (before.has(domain, itemId) || Object.hasOwn(target[domain] ?? {}, itemId)) return []
    return [{ domain, itemId, status: 'failed', reason: 'not_readable' }]
  })
}

export async function saveForRollback(
  store: SyncBackupStore<ExportedSyncItems>,
  adapter: LocalSyncAdapter,
  source: Restore,
): Promise<ExportedSyncItems> {
  const { context, options, snapshot, snapshotState, now } = source
  const { restoreDomains, effectiveOptional } = rollbackDomains(context)
  if (context.retryItems) {
    return saveForRetry({
      store,
      snapshotId: snapshot.id,
      optionalDomains: effectiveOptional,
      now,
      read: () => readForRollback(adapter, effectiveOptional, snapshotState, source),
      plan: (current) =>
        retryRefs(adapter.planRestore?.(snapshotState, { ...context, current })?.batch, context),
      beforeRestore: options?.beforeRestore,
    })
  }
  const domains = [...restoreDomains]
  const failed = (cause?: unknown): never => {
    throw new RestoreStopped('sync_snapshot_save_failed', cause)
  }
  const read = () =>
    readForRollback(adapter, effectiveOptional, snapshotState, source).catch(failed)
  let state = await read()
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const batch = adapter.planRestore?.(snapshotState, { ...context, current: state })?.batch
      await store.createBackup({
        hasDeletions: !!batch?.deletes.length,
        hasReplacements:
          batch?.upserts.some((item) => source.replacesItem(state, item)) ||
          Object.keys(batch?.settings ?? {}).some((key) => Object.hasOwn(state.settings, key)),
        reason: 'pre-rollback',
        restoringId: snapshot.id,
        domains,
        optionalDomains: effectiveOptional,
        itemCount: domains.reduce((count, domain) => count + Object.keys(state[domain]).length, 0),
        state: restoreDomains.has('settings') ? state : { ...state, settings: {} },
        now: now(),
      })
    } catch (cause) {
      failed(cause)
    }
    if (!attempt) await options?.beforeRestore?.()
    const latest = await read()
    if (isDeepStrictEqual(state, latest)) return latest
    state = latest
  }
  return failed()
}
