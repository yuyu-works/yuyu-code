// A retry changes only what failed before, so only that is saved first: each item it would
// overwrite or delete has a copy to go back to before anything changes.

import { isDeepStrictEqual } from 'node:util'
import {
  CONFIG_SYNC_COLLECTION_DOMAINS,
  syncErrorText,
  type ConfigSyncDomain,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import { canonicalPluginId } from '@shared/plugin-sync-id'
import { SyncBackendError } from './cloud-backend'
import type { SyncRestoreContext, SyncRollbackItemRef } from './manager'
import { computeSyncChecksum as checksum, type SyncBackupStore } from './merge'
import type { ExportedSyncItems, LocalOriginals } from './provider'
import { itemKey } from './rollback-keys'

/** A restore that ended before it changed anything here. */
export class RestoreStopped extends Error {
  constructor(code: 'sync_snapshot_save_failed' | 'sync_retry_changed', cause?: unknown) {
    const message =
      code === 'sync_retry_changed'
        ? 'An item to restore changed meanwhile'
        : 'Could not save a snapshot before restoring'
    const isLocked = cause instanceof SyncBackendError && cause.code === 'keyring_unavailable'
    super(syncErrorText(isLocked ? cause.code : code, message), { cause })
    this.name = 'RestoreStopped'
  }
}

interface Touched {
  domain: ConfigSyncDomain
  itemId: string
  /** The checksum of what is here now, or null when nothing is. */
  content: string | null
}

type Ref = Pick<SyncRollbackItemRef, 'domain' | 'itemId'>

/** The key an item has in this state: a plugin can have an older ID here. */
function keyIn(state: ExportedSyncItems, { domain, itemId }: Ref): string | undefined {
  const items = (state[domain] ?? {}) as Record<string, unknown>
  if (Object.hasOwn(items, itemId)) return itemId
  if (domain !== 'plugins') return undefined
  const id = canonicalPluginId(itemId)
  return Object.keys(items).find((key) => canonicalPluginId(key) === id)
}

function originalsFor(
  originals: LocalOriginals | undefined,
  has: (domain: ConfigSyncDomain, itemId: string) => boolean,
): LocalOriginals {
  const { servers = [], skills = [], modelProviders = [] } = originals ?? {}
  return {
    servers: servers.filter(({ id }) => has('mcp', `server:${id}`)),
    skills: skills.filter((s) =>
      has('skills', `${s.source === 'local' ? 'custom' : 'ref'}:${s.id}`),
    ),
    modelProviders: modelProviders.filter(({ id }) => has('optional', `model-provider:${id}`)),
  }
}

function contentIn(state: ExportedSyncItems, ref: Ref): string | null {
  const key = keyIn(state, ref)
  if (key !== undefined) {
    const value = (state[ref.domain] as Record<string, unknown>)[key]
    const originals = originalsFor(
      state.originals,
      (domain, itemId) => domain === ref.domain && itemId === key,
    )
    return checksum([value, originals])
  }
  if (ref.domain !== 'settings') return null
  // A snapshot of the preferences alone holds them as one item.
  for (const prefs of Object.values(state['client-prefs'] ?? {})) {
    const fields = prefs.fields as Record<string, unknown>
    if (Object.hasOwn(fields, ref.itemId)) {
      return checksum([fields[ref.itemId], originalsFor(undefined, () => false)])
    }
  }
  return null
}

/** Only these items. The others here are listed, so that restoring the copy deletes none of them. */
function copyOf(state: ExportedSyncItems, items: readonly Touched[]): ExportedSyncItems {
  const keys = new Set(items.map((item) => itemKey(item.domain, keyIn(state, item)!)))
  const has = (domain: ConfigSyncDomain, itemId: string) => keys.has(itemKey(domain, itemId))
  const pick = (domain: ConfigSyncDomain) =>
    Object.fromEntries(Object.entries(state[domain] ?? {}).filter(([id]) => has(domain, id)))
  const domains = new Set(items.map(({ domain }) => domain))
  const others = CONFIG_SYNC_COLLECTION_DOMAINS.filter((domain) => domains.has(domain)).flatMap(
    (domain) =>
      Object.keys(state[domain] ?? {})
        .filter((itemId) => !has(domain, itemId))
        .map((itemId) => ({ domain, itemId, reason: 'not_portable' as const })),
  )
  return {
    ...state,
    ...Object.fromEntries(CONFIG_SYNC_COLLECTION_DOMAINS.map((domain) => [domain, pick(domain)])),
    settings: pick('settings'),
    secrets: {},
    originals: originalsFor(state.originals, has),
    unavailableItems: [...(state.unavailableItems ?? []), ...others],
    partial: true,
  }
}

interface RetrySource {
  store: SyncBackupStore<ExportedSyncItems>
  snapshotId: string
  optionalDomains: SyncOptionalDomains
  now: () => number
  read: () => Promise<ExportedSyncItems>
  /** What the retry would write or delete if the computer held this state. */
  plan: (state: ExportedSyncItems) => readonly Ref[]
  beforeRestore?: () => Promise<void>
}

/** Resolves with the state the copies were checked against, or stops with everything as it was. */
export async function saveForRetry(source: RetrySource): Promise<ExportedSyncItems> {
  const { store, snapshotId, now } = source
  const failed = (cause?: unknown): never => {
    throw new RestoreStopped('sync_snapshot_save_failed', cause)
  }
  const touchedIn = (state: ExportedSyncItems): Record<string, Touched> =>
    Object.fromEntries(
      source.plan(state).map(({ domain, itemId }) => {
        const content = contentIn(state, { domain, itemId })
        return [itemKey(domain, itemId), { domain, itemId, content }]
      }),
    )
  const state = await source.read().catch(failed)
  const touched = touchedIn(state)
  const present = Object.values(touched).filter(({ content }) => content !== null)

  /** Those without a readable copy of what they hold now. */
  const uncopied = async (): Promise<Touched[]> => {
    let left = present
    if (left.length === 0) return left
    for (const { id, reason } of await store.listBackups()) {
      if (reason !== 'pre-rollback' || id === snapshotId) continue
      const copy = await store.readBackup(id).catch(() => null)
      if (copy) left = left.filter((item) => contentIn(copy.state, item) !== item.content)
      if (left.length === 0) break
    }
    return left
  }

  try {
    let missing = await uncopied()
    for (let attempt = 0; missing.length > 0 && attempt < 2; attempt++) {
      // A new snapshot can push out the one that held the others, and then one holds them all.
      const items = attempt === 0 ? missing : present
      await store.createBackup({
        reason: 'pre-rollback',
        restoringId: snapshotId,
        domains: items.map(({ domain }) => domain),
        optionalDomains: source.optionalDomains,
        itemCount: items.length,
        hasReplacements: true,
        state: copyOf(state, items),
        now: now(),
      })
      missing = await uncopied()
    }
    if (missing.length > 0) failed()
  } catch (error) {
    if (error instanceof RestoreStopped) throw error
    failed(error)
  }

  // An edit made meanwhile wins, also where nothing was before.
  const unchanged = async (): Promise<ExportedSyncItems> => {
    const latest = await source.read().catch(failed)
    if (!isDeepStrictEqual(touchedIn(latest), touched)) {
      throw new RestoreStopped('sync_retry_changed')
    }
    return latest
  }
  await unchanged()
  await source.beforeRestore?.()
  return unchanged()
}

/** What a planned batch or, without one, the retry itself names. */
export function retryRefs(
  batch:
    | { settings?: Record<string, unknown>; upserts: readonly Ref[]; deletes: readonly Ref[] }
    | undefined,
  context: SyncRestoreContext,
): readonly Ref[] {
  if (!batch) return context.retryItems ?? []
  const settings = Object.keys(batch.settings ?? {}).map((itemId) => ({
    domain: 'settings' as const,
    itemId,
  }))
  return [...settings, ...batch.upserts, ...batch.deletes]
}
