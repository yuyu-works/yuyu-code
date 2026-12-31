// Shared types for built-in bidirectional file transfers and client-side port tunnels.
// Used across Desktop (main/preload/renderer), Web client, and Remote Host with zero Node.js deps.

import type { HostConnection } from './hosts'

export type RemoteTransferDirection = 'download' | 'upload'
export type RemoteTransferKind = 'file' | 'archive'
export type RemoteTransferState = 'running' | 'done' | 'error' | 'cancelled' | 'unconfirmed'

/** What a running transfer does besides moving bytes. */
export type RemoteTransferPhase = 'reconnecting' | 'verifying'

/** Why a transfer failed, which the interface words; `failed` is anything else. */
export type RemoteTransferFailure =
  /** The connection was lost and did not come back in time. */
  | 'connection_lost'
  /** No connection to the host could be made. */
  | 'unreachable'
  | 'not_found'
  | 'no_access'
  | 'disk_full'
  /** The file kept changing while it was sent. */
  | 'changed'
  /** What arrived is not what was sent. */
  | 'corrupt'
  | 'failed'

/** The way a transfer's bytes go, which can differ from its host's session. */
export interface RemoteTransferRoute {
  connection: HostConnection
  ssh?: true
}

export interface RemoteTransferItem {
  id: string
  hostId: string
  direction: RemoteTransferDirection
  kind: RemoteTransferKind
  name: string
  bytesDone: number
  bytesTotal: number | null
  state: RemoteTransferState
  savedPath?: string
  retryable?: boolean
  cancelable?: boolean
  phase?: RemoteTransferPhase
  route?: RemoteTransferRoute
  failure?: RemoteTransferFailure
  /** The failure in its own words, for a client that gives no `failure`. */
  error?: string
  startedAt: number
  updatedAt: number
}

export interface ClientForwardTunnel {
  id: string
  hostId: string
  localHost: '127.0.0.1'
  localPort: number
  remoteHost: string
  remotePort: number
  via: 'direct' | 'relay'
  createdAt: number
}

export interface DownloadRemoteFileInput {
  hostId: string
  path: string
  projectPath?: string
  suggestedName?: string
}

export interface DownloadRemoteArchiveInput {
  hostId: string
  paths: string[]
  projectPath?: string
  archiveName?: string
}

export interface UploadRemoteFileInput {
  hostId: string
  targetDir?: string
  projectPath?: string
  overwrite?: 'rename' | 'replace'
}

export interface OpenClientTunnelInput {
  hostId: string
  remoteHost?: string
  remotePort: number
  localPort?: number
}

/** Maximum entries kept in the transfer tray before oldest finished entries are evicted. */
export const MAX_TRANSFER_ITEMS = 20

/**
 * Prunes a newest-first transfer list toward `maxItems` by evicting only the oldest non-running
 * (`done` / `error` / `cancelled`) entries. Active (`running`) transfers are never evicted so every
 * running task remains visible and cancellable even when more than `maxItems` transfers overlap.
 */
export function pruneTransferItems(
  items: readonly RemoteTransferItem[],
  maxItems = MAX_TRANSFER_ITEMS,
): RemoteTransferItem[] {
  if (items.length <= maxItems) return [...items]
  let overflow = items.length - maxItems
  const kept: RemoteTransferItem[] = []
  for (let i = items.length - 1; i >= 0; i--) {
    const entry = items[i]!
    if (overflow > 0 && entry.state !== 'running') {
      overflow -= 1
      continue
    }
    kept.push(entry)
  }
  kept.reverse()
  return kept
}

/**
 * Inserts a new transfer at the front or updates an existing transfer in place, preserving all
 * active (`running`) transfers while trimming older finished entries beyond `maxItems`.
 */
export function upsertTransferItem(
  items: readonly RemoteTransferItem[],
  item: RemoteTransferItem,
  maxItems = MAX_TRANSFER_ITEMS,
): { items: RemoteTransferItem[]; isNew: boolean } {
  const idx = items.findIndex((existing) => existing.id === item.id)
  const isNew = idx === -1
  const merged = isNew
    ? [item, ...items]
    : items.map((existing, i) => (i === idx ? item : existing))
  return {
    items: pruneTransferItems(merged, maxItems),
    isNew,
  }
}
