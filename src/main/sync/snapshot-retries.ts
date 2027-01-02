import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isConfigSyncDomain, type SyncBackupSnapshot } from '@shared/config-sync'
import { quarantineFile, readJsonFile, writeFileAtomic } from '../json-file'
import type { SyncRollbackError, SyncRollbackItemRef } from './manager'
import { CLIENT_PREFS_KEYS, PORTABLE_SETTINGS_KEYS } from './provider'

interface PendingRetry {
  snapshotId: string
  createdAt: number
  token: string
  items: (SyncRollbackItemRef & { reason?: string })[]
}

const keptReason = (why?: string) => (why === 'local_change' ? why : undefined)

function summary({ snapshotId, token, items }: PendingRetry) {
  const reasons = ['local_change', 'unknown'] as const
  const kept = reasons.flatMap((reason) => {
    const names = items.flatMap((item) => {
      const { domain, itemId } = item
      if (reason === 'unknown' && /^[\w.:-]+$/.test(itemId)) {
        if (domain === 'workflows') return [itemId]
        if (/^(custom|ref|server|model-provider|ssh-bookmark|ssh-credential):/.test(itemId))
          return [itemId]
      }
      if (item.domain !== 'commands-roles' || item.operation !== 'delete') return []
      if ((keptReason(item.reason) ?? 'unknown') !== reason) return []
      return /^command:([a-zA-Z0-9_-][a-zA-Z0-9._-]{0,119})$/.exec(item.itemId)?.slice(1) ?? []
    })
    return names.length ? [{ reason, names: names.slice(0, 3), total: names.length }] : []
  })
  return { snapshotId, token, count: items.length, ...(kept.length && { kept }) }
}

function validItem(item: SyncRollbackItemRef, { domains }: SyncBackupSnapshot): boolean {
  if (item?.operation !== 'upsert' && item?.operation !== 'delete') return false
  const { domain, itemId } = item
  if (typeof itemId !== 'string' || !itemId.trim() || !isConfigSyncDomain(domain)) return false
  // Mirrored preferences fail by setting. Never accept a selector for their whole group.
  if (domain === 'client-prefs') return false
  if (domain !== 'settings') return domains.includes(domain)
  return (
    item.operation === 'upsert' &&
    ((domains.includes('settings') && PORTABLE_SETTINGS_KEYS.some((key) => key === itemId)) ||
      (domains.includes('client-prefs') && CLIENT_PREFS_KEYS.some((key) => key === itemId)))
  )
}

function validRetry(entry: PendingRetry, snapshots: readonly SyncBackupSnapshot[]): boolean {
  const snapshot = snapshots.find((s) => s.id === entry?.snapshotId)
  return (
    !!snapshot &&
    snapshot.createdAt === entry.createdAt &&
    typeof entry.token === 'string' &&
    /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.token) &&
    Array.isArray(entry.items) &&
    entry.items.length > 0 &&
    entry.items.every((item) => validItem(item, snapshot))
  )
}

/** Local to the same account and backend as its backups. Never store values or error messages. */
export class SnapshotRetries {
  private readonly path: string
  private unsaved?: PendingRetry[]

  constructor(
    dir: string,
    private readonly accountId: string,
  ) {
    this.path = join(dir, 'snapshot-retries.json')
  }

  async read(snapshots: readonly SyncBackupSnapshot[]): Promise<PendingRetry[] | 'corrupt' | null> {
    if (this.unsaved) return this.unsaved.filter((entry) => validRetry(entry, snapshots))
    const file = await readJsonFile(this.path)
    if (file.kind === 'missing') return []
    if (file.kind === 'unreadable') return 'corrupt'
    if (file.kind !== 'ok') return null
    const data = file.value as { version: number; accountId: string; entries: PendingRetry[] }
    // Respect a foreign account or an unfamiliar format even if the other field is missing.
    if (data?.version != null && data.version !== 1) return null
    if (data?.accountId && data.accountId !== this.accountId) return null
    if (data?.version !== 1 || !data.accountId || !Array.isArray(data.entries)) return 'corrupt'
    return data.entries.filter((entry) => validRetry(entry, snapshots))
  }

  async quarantine(): Promise<boolean> {
    return quarantineFile(this.path).then(
      () => true,
      () => false,
    )
  }

  async summaries(snapshots: readonly SyncBackupSnapshot[]) {
    if (!snapshots.length) return []
    const entries = await this.read(snapshots)
    if (!Array.isArray(entries)) return []
    return entries.map(summary)
  }

  /** Offers them again as they were, after a retry that changed nothing. */
  async putBack(entries: PendingRetry[]): Promise<void> {
    if (!(await this.save(entries))) this.unsaved = entries
  }

  async save(others: PendingRetry[], error?: SyncRollbackError): Promise<boolean> {
    const entries = [...others]
    // Deferred content is still managed elsewhere. Only failed operations are offered here.
    if (error?.snapshot && error.failed.length) {
      const { id, createdAt } = error.snapshot
      entries.push({
        snapshotId: id,
        createdAt,
        token: randomUUID(),
        items: error.failed.map(({ operation, domain, itemId, reason }) => {
          return { operation, domain, itemId, reason: keptReason(reason) }
        }),
      })
    }
    const data = { version: 1, accountId: this.accountId, entries }
    try {
      await writeFileAtomic(this.path, JSON.stringify(data), 0o600)
      this.unsaved = undefined
      return true
    } catch {
      // A full disk may have caused the original failure. Keep the new attempt until the
      // user can free space. Never consume an existing attempt if we cannot retire it on disk.
      if (error) this.unsaved = entries
      return false
    }
  }
}
