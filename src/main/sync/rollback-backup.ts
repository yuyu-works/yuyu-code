import { isDeepStrictEqual } from 'node:util'
import {
  syncErrorText,
  type ConfigSyncCollectionDomain,
  type ConfigSyncDomain,
  type SyncBackupSnapshot,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import { SyncGaps } from './availability'
import type {
  LocalSyncAdapter,
  PersistedSyncState,
  SyncApplyItemOutcome,
  SyncRestoreContext,
  SyncRollbackOptions,
} from './manager'
import { computeSyncChecksum, type SyncBackupStore } from './merge'
import {
  exportPortableWorkspace,
  localOriginals,
  type ExportedSyncItems,
  type LocalOriginals,
} from './provider'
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
  state: PersistedSyncState
  context: SyncRestoreContext
  options?: SyncRollbackOptions
  now: () => number
}

/** Only a restore treats an incomplete local copy as a gap. Never alter a normal sync export. */
export async function readForRollback(
  adapter: LocalSyncAdapter,
  optionalDomains: SyncOptionalDomains,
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
  for (const skill of input.skills?.customRefs ?? []) {
    const id = 'custom:' + skill.id
    if (!current.skills[id]) omit('skills', id)
  }
  for (const skill of input.skills?.custom ?? []) {
    if (skill.omittedFiles) omit('skills', 'custom:' + skill.id)
  }
  const localKey = (id: string) => {
    const key = current.secrets[id]
    const record = source?.state.items[itemKey('secrets', id)]?.record
    return gaps.has('secrets', id) || (key && record?.baseChecksum !== computeSyncChecksum(key))
  }
  if (optionalDomains.modelProviders) {
    for (const provider of input.optional?.modelProviders ?? []) {
      const key = 'provider-key:' + provider.id
      if (localKey(key) || (provider.key?.set && !current.secrets[key])) {
        omit('optional', 'model-provider:' + provider.id)
      }
    }
  }
  for (const domain of ['hosts-network', 'optional'] as const) {
    for (const [id, value] of Object.entries(current[domain])) {
      const login =
        value.kind === 'ssh_bookmark'
          ? value.credentialId
          : value.kind === 'ssh_credential'
            ? value.id
            : null
      if (login && localKey('ssh-secret:' + login)) omit(domain, id)
    }
  }
  return source ? backupStateOf(current, localOriginals(input)) : current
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
): Promise<ExportedSyncItems | undefined> {
  const { context, options, snapshot, now } = source
  if (context.retryItems) {
    await options?.beforeRestore?.()
    return undefined
  }
  const { restoreDomains, effectiveOptional } = rollbackDomains(context)
  const domains = [...restoreDomains]
  const failed = (cause?: unknown) =>
    new Error(
      syncErrorText('sync_snapshot_save_failed', 'Could not save a snapshot before restoring'),
      { cause },
    )
  const read = () =>
    readForRollback(adapter, effectiveOptional, source).catch((cause) => {
      throw failed(cause)
    })
  let state = await read()
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await store.createBackup({
        reason: 'pre-rollback',
        restoringId: snapshot.id,
        domains,
        optionalDomains: effectiveOptional,
        itemCount: domains.reduce((count, domain) => count + Object.keys(state[domain]).length, 0),
        state,
        now: now(),
      })
    } catch (cause) {
      throw failed(cause)
    }
    if (!attempt) await options?.beforeRestore?.()
    const latest = await read()
    if (isDeepStrictEqual(state, latest)) return latest
    state = latest
  }
  throw failed()
}
