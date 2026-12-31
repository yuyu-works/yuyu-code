import {
  encodeSyncItemId,
  type ConfigSyncDomain,
  type SyncRemoteGetResult,
  type SyncStorageBackend,
} from '@shared/config-sync'
import { SyncBackendError } from './cloud-backend'
import type { CollectionItemRecord } from './merge'

/** Reads and cursor limits for one round. A new round asks the backend again. */
export class RemoteReads {
  private readonly pending = new Set<string>()
  private holdBelow: number | null = null

  constructor(private readonly backend: SyncStorageBackend) {}

  /** Leave the cursor below the earliest revision that could not land. */
  holdCursor(revision: number): void {
    const below = Math.max(0, revision - 1)
    this.holdBelow = this.holdBelow === null ? below : Math.min(this.holdBelow, below)
  }

  nextCursor(cursor: number): number {
    return this.holdBelow === null ? cursor : Math.min(cursor, this.holdBelow)
  }

  hasPending(domain?: ConfigSyncDomain): boolean {
    if (domain === undefined) return this.pending.size > 0
    for (const key of this.pending) {
      if (key.startsWith(`${domain}\0`)) return true
    }
    return false
  }

  isPending(domain: ConfigSyncDomain, wireItemId: string): boolean {
    return this.pending.has(`${domain}\0${wireItemId}`)
  }

  /** A retry can refer to a legacy plugin key or a first upload with no receipt yet. */
  isItemPending(entry: { record: CollectionItemRecord; remoteItemId?: string }): boolean {
    if (this.pending.size === 0) return false
    const { domain, itemId } = entry.record
    return (
      this.isPending(domain, entry.remoteItemId ?? itemId) ||
      this.isPending(domain, encodeSyncItemId(itemId))
    )
  }

  async get(
    domain: ConfigSyncDomain,
    wireItemId: string,
    listedRevision?: number,
  ): Promise<SyncRemoteGetResult | 'blob_missing' | 'blob_pending'> {
    if (!this.isPending(domain, wireItemId)) {
      try {
        return await this.backend.get(domain, wireItemId)
      } catch (error) {
        if (!(error instanceof SyncBackendError)) throw error
        if (error.code === 'blob_missing') return 'blob_missing'
        if (error.code !== 'blob_pending') throw error
        // A gateway can see the manifest before the content. Repairing it from
        // this computer's copy could overwrite a change we have never read.
        this.pending.add(`${domain}\0${wireItemId}`)
      }
    }
    if (listedRevision !== undefined) this.holdCursor(listedRevision)
    return 'blob_pending'
  }
}
