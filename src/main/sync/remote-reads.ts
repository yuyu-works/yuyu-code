import type { ConfigSyncDomain, SyncRemoteGetResult, SyncStorageBackend } from '@shared/config-sync'
import { SyncBackendError } from './cloud-backend'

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

  isPending(domain: ConfigSyncDomain, wireItemId: string): boolean {
    return this.pending.has(`${domain}\0${wireItemId}`)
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
