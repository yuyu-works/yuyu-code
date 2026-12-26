import { INSTALL_BY_HAND, PLUGIN_DOWNLOAD_FAILED } from '@shared/config-sync-bridge'

const PLUGIN_RETRY_MS = 60 * 60_000

export interface PendingApply {
  /**
   * Set when a remote item could not be applied locally yet (`'deferred'` e.g. unmapped project,
   * `'failed'` for transient write failure). Never tombstoned as a local deletion; retried on
   * subsequent syncs until applied.
   */
  pendingApply?: 'deferred' | 'failed'
  /** Machine-readable reason recorded alongside `pendingApply` (e.g. `single_host_remote_owner`). */
  pendingApplyReason?: string
  /** What this computer had when the item could not be written; null for nothing. */
  pendingLocalChecksum?: string | null
  /** A checksum alone cannot tell a listing drop from a user edit during a failed write. */
  pendingProvider?: unknown
  /** Only the same download waits. A new remote version gets its own attempt. */
  retryPluginAt?: number
}

export function clearPendingApply(entry: PendingApply): void {
  delete entry.pendingApply
  delete entry.retryPluginAt
  delete entry.pendingApplyReason
  delete entry.pendingLocalChecksum
  delete entry.pendingProvider
}

export function notePendingApply(
  entry: PendingApply,
  status: 'deferred' | 'failed',
  reason: string | undefined,
  now: number,
): void {
  entry.pendingApply = status
  if (reason) entry.pendingApplyReason = reason
  else delete entry.pendingApplyReason
  if (reason === PLUGIN_DOWNLOAD_FAILED) entry.retryPluginAt = now + PLUGIN_RETRY_MS
  else delete entry.retryPluginAt
}

export function waitingForDownload(entry: PendingApply, now: number): boolean {
  return entry.pendingApplyReason === PLUGIN_DOWNLOAD_FAILED && (entry.retryPluginAt ?? 0) > now
}

export function pluginIssue(
  reason?: string,
): reason is typeof INSTALL_BY_HAND | typeof PLUGIN_DOWNLOAD_FAILED {
  return reason === INSTALL_BY_HAND || reason === PLUGIN_DOWNLOAD_FAILED
}
