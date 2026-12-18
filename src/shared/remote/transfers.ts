// Shared types for built-in bidirectional file transfers and client-side port tunnels.
// Used across Desktop (main/preload/renderer), Web client, and Remote Host with zero Node.js deps.

import type { HostConnection } from './hosts'

export type RemoteTransferDirection = 'download' | 'upload'
export type RemoteTransferKind = 'file' | 'archive'
export type RemoteTransferState = 'running' | 'done' | 'error' | 'cancelled'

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
