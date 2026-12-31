import type { ConfigSyncDomain, SyncKeyHandoffEnvelope } from './config-sync'

/** 跨进程 JSON 安全的配置同步在线热推变更条目载荷。 */
export interface RemoteSyncPeerChangeWire {
  domain: ConfigSyncDomain
  itemId: string
  revision: number
  deleted: boolean
  etag?: string | null
  schemaVersion?: number
  ciphertextBase64?: string
  updatedAt: number
}

/** 跨进程 JSON 安全的配置同步在线热推通知载荷。 */
export interface RemoteSyncPeerNotificationWire {
  accountId: string
  sourceDeviceId: string
  vaultGeneration: number
  changes: RemoteSyncPeerChangeWire[]
  sentAt: number
}

/** remote-host 上报给主进程的入站 Noise 密钥交接确认请求上下文。 */
export interface RemoteSyncHandoffConfirmPrompt {
  confirmId: number
  accountId: string
  targetDeviceId: string
  requestingDeviceId: string
  requestingDeviceName: string
  via: 'direct' | 'relay'
  sasCode: string
  createdAt: number
  expiresAt: number
}

/** remote-host 响应出向密钥交接拉取的结果。 */
export type RemoteSyncHandoffResult =
  | { ok: true; masterKeyBase64: string; envelope: SyncKeyHandoffEnvelope }
  | { ok: false; code: string; message: string }
