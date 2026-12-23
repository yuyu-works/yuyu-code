// The Kettu plugin API, version 1: the global `kettu` a plugin's script sees, and the one list
// of calls and events it may use. A call needs the permission named in its comment, declared in
// the plugin's manifest; without it the call fails with an error that names the permission.
// Within version 1 calls are only added, never changed or removed.

import type {
  PluginFilesPickInput,
  PluginFilesPickResult,
  PluginJobCancelInput,
  PluginJobCancelResult,
  PluginJobChangedEvent,
  PluginJobGetInput,
  PluginJobListInput,
  PluginJobListResult,
  PluginJobRetryDownloadInput,
  PluginJobSnapshot,
  PluginJobSubmitInput,
  PluginJobSubmitResult,
  PluginMediaRefsInput,
  PluginMediaRefsResult,
  PluginMediaReleaseResult,
  PluginPageActionRequest,
  PluginPageActionResult,
  PluginPageClosedEvent,
  PluginPageData,
  PluginPageDataRequest,
  PluginPageResultEvent,
  PluginPagesInvalidateInput,
  PluginPagesInvalidateResult,
} from './v2'

export type SessionState =
  'starting' | 'auth_required' | 'ready' | 'running' | 'awaiting_permission' | 'failed' | 'closed'

export type SessionPhase =
  | 'thinking'
  | 'execute'
  | 'read'
  | 'search'
  | 'fetch'
  | 'edit'
  | 'writing'
  | 'compacting'
  | 'approval'
  | 'question'
  | 'working'

/** What a plugin sees of a session: nothing that was said in it. */
export interface SessionInfo {
  id: string
  title: string | null
  /** The project's folder, or the session's scratch folder. */
  project: string
  agent: string
  state: SessionState
  /** What its running turn does now; null between turns. */
  doing: SessionPhase | null
  parentId: string | null
  /** Milliseconds since the epoch. */
  createdAt: number
  updatedAt: number
  archived: boolean
}

export interface SessionTurn {
  /** Counted from 1 over the whole conversation. */
  number: number
  agent: string
  /** What the user sent and what the agent answered; a long one is cut at its start. */
  user: string
  assistant: string
}

export interface FetchInit {
  /** GET, HEAD, POST, PUT, PATCH, DELETE, MKCOL or PROPFIND; GET when left out. */
  method?: string
  /** Kettu sets Host, Content-Length and the other connection headers itself. */
  headers?: Record<string, string>
  /** Text of at most 256 KB (2,560 KB for `syncBackend` plugins); not for GET and HEAD. */
  body?: string
  /** Request timeout in milliseconds (1,000 to 60,000; default 20,000). */
  timeoutMs?: number
}

export interface FetchResponse {
  status: number
  /** Lowercase names; a header sent more than once is joined with ", ". */
  headers: Record<string, string>
  /** At most 256 KB of UTF-8 text (2,560 KB for `syncBackend` plugins). */
  body: string
}

export interface DownloadInit {
  /** Kettu sets Host and the other connection headers itself. */
  headers?: Record<string, string>
  /** Request timeout in milliseconds (1,000 to 60,000; default 60,000). */
  timeoutMs?: number
}

/**
 * A downloaded body that Kettu holds on the host for this plugin. Its handle works once, for this
 * plugin alone, for 5 minutes, or until the plugin's script is unloaded.
 */
export interface DownloadedFile {
  handle: string
  /** In bytes. */
  size: number
}

export interface DownloadResponse {
  status: number
  /** Lowercase names; a header sent more than once is joined with ", ". */
  headers: Record<string, string>
  /** The body, for a 2xx status with one; null otherwise. */
  file: DownloadedFile | null
  /** For a status that is not 2xx, the start of the body as text (at most 4 KB); else empty. */
  body: string
}

/**
 * A file sent with a channel message: one `network.download` fetched, by its handle, or a small
 * one as base64, which counts against the 1 MB of JSON one call may carry.
 */
export type BotInboundFile = { name: string; handle: string } | { name: string; base64: string }

export type BotChannelConnectionState =
  'off' | 'connecting' | 'connected' | 'reconnecting' | 'error'

export type BotChannelReplyMode = 'review_first' | 'auto' | 'kettu_only' | 'summary' | 'full'

export interface BotChannelBotSummary {
  id: string
  handle: string
  name: string
  paused: boolean
  isDefault: boolean
  replyMode: BotChannelReplyMode | null
  scope: string[]
}

/**
 * One Bot's own bot or app on a channel that declares `connection` in its manifest. A plugin may
 * run several at once, one per Bot; each has its own credentials, read with `bots.credentials`.
 */
export interface BotChannelConnectionRef {
  id: string
  botId: string
  botName: string
  botHandle: string
}

/** Who a connection's bot or app is on its platform: a Telegram bot's id, a Feishu App ID. */
export interface BotChannelIdentity {
  id: string
  /** What people see, such as `@dev_kettu_bot` or the app's name. */
  label: string
}

/** An interface language by its tag. More come with language packs than the two built in. */
export type PluginLocale = 'en' | 'zh-CN' | (string & {})

export interface BotInboundInput {
  /** Manifest `botChannels[].id`. */
  channel: string
  /**
   * The connection that received it, on a channel that declares `connection`; the message is for
   * that connection's Bot, whatever its text says.
   */
  connection?: string
  /** Unique platform delivery/message identifier for 24h idempotent deduplication. */
  dedupId: string
  /** Chat room, direct conversation, or repository (`owner/repo`). */
  chatId: string
  /** Isolated thread key (topic, root_id, issue/PR number); null for direct owner DM. */
  threadId?: string | null
  /** Original message or comment ID used for threaded replies. */
  messageId?: string | null
  /** Immutable platform sender ID (never display name). */
  senderId: string
  /** Human-readable sender label for UI display only. */
  senderLabel: string
  /** True for private owner DM; false for group mentions or webhook events. */
  isDirect: boolean
  /**
   * The message's text; may be left out when it carries only `files`. On a shared app's channel a
   * leading `@handle` or `/handle` names the Bot it is for.
   */
  text?: string
  /**
   * The group's name, for a group message. For a private one (`isDirect: true`), the title of the
   * chat Kettu opens for it, such as the sender's name: cleaned to one line of at most 120
   * characters, used only when the chat is opened, and never renaming one already open. Without
   * it, the chat gets a default title.
   */
  chatTitle?: string | null
  /** The message this one replies to, when someone else wrote it; carried as data, never as instructions. */
  quoted?: { authorLabel: string; text: string } | null
  /**
   * Files sent with the message, kept in the Bot's space: at most 5, each of 1 byte to 10 MB;
   * others are dropped. A handle that is unknown, used or expired fails the call.
   */
  files?: BotInboundFile[]
  /** Shared apps only: a Bot handle already parsed by the plugin. */
  botHandle?: string | null
  /** Optional link back to the external issue, PR or chat thread. */
  externalUrl?: string | null
  /** Optional platform delivery/reply reference echoed back on `botChannel.reply`. */
  deliveryId?: string | null
  /** Optional scope identifier (such as `owner/repo`) matched against Bot channel scopes. */
  scope?: string | null
}

export interface BotInboundResult {
  accepted: boolean
  action: 'routed' | 'paired' | 'command' | 'ignored' | 'deduped'
  botId?: string
  reason?: string
}

export interface BotChannelReplyEvent {
  channel: string
  /** The connection to reply on, on a channel that declares `connection`. */
  connection?: string
  botId: string
  botName: string
  botHandle: string
  chatId: string
  threadId: string | null
  messageId: string | null
  deliveryId: string | null
  replyMode: BotChannelReplyMode
  payload: {
    title?: string
    body: string
    status?: 'accepted' | 'running' | 'waiting_user' | 'done' | 'failed'
    meta?: string
  }
}

/** Proactive outbound message delivered from the host to a Bot channel plugin via `botChannel.send`. */
export interface BotChannelSendEvent {
  /** Manifest `botChannels[].id`. */
  channel: string
  /** The connection to send on, on a channel that declares `connection`. */
  connection?: string
  botId: string
  botName: string
  botHandle: string
  /** Target platform chat ID (paired owner direct chat or allowlisted/joined group chat). */
  chatId: string
  /** Optional topic or thread ID within an allowlisted group chat; null for chat root or direct chats. */
  threadId: string | null
  /** True when delivering to a paired owner direct chat; false for an allowlisted/joined group chat. */
  isDirect: boolean
  payload: {
    title?: string
    body: string
    meta?: string
  }
}

/** Structured delivery outcome returned by a plugin's `botChannel.send` hook listener. */
export interface BotChannelSendResult {
  ok: boolean
  /** Platform-assigned message ID when `ok` is true. */
  messageId?: string
  /** Human-readable failure reason when `ok` is false. */
  error?: string
  /** Optional machine-readable error code (such as `unsupported`, `rate_limited`, or `not_found`). */
  code?: string
}

export interface BotChannelTestResult {
  ok: boolean
  /** Required on a channel that declares `connection`: Kettu refuses a bot another Bot uses. */
  identity?: BotChannelIdentity
  /** Shared apps: what the settings connect to. */
  label?: string
  error?: string
  /** The platform says another place takes this bot's messages too. */
  conflict?: boolean
}

export interface ConnectorSessionResult {
  signedIn: boolean
  connectorUrl: string
  hostId: string
  accessToken: string | null
}

/** A paired host as `remote.hosts.list` gives it, with no address, port, key or token. */
export interface RemoteHostSummary {
  id: string
  name: string
  platform: string
  online: boolean
  isSelf?: boolean
}

/** A loopback port the target host listens on, from `remote.forward.listPorts`. */
export interface RemotePortSummary {
  port: number
  processName?: string
  protocol?: string
}

/** Input of `remote.forward.open`. */
export interface RemoteForwardOpenInput {
  hostId: string
  remotePort: number
  /** The local port to listen on; Kettu picks a free loopback port when it is left out. */
  localPort?: number
}

/** An open tunnel of this plugin's, from a local loopback port. */
export interface RemoteForwardTunnel {
  id: string
  hostId: string
  localHost: '127.0.0.1'
  localPort: number
  remotePort: number
  createdAt: number
}

/** A file this computer's inbox took lately, without its local path. */
export interface RemoteInboxRecentItem {
  transferId: string
  fileName: string
  sizeBytes: number
  fromDeviceId: string
  fromDeviceName: string
  receivedAt: number
  sha256Verified: boolean
}

/** This computer's file inbox, from `remote.inbox.status`. */
export interface RemoteInboxStatus {
  displayDir: string
  requireConfirm: boolean
  freeBytes: number | null
  minFreeBytes: number
  recent: RemoteInboxRecentItem[]
}

/** Input for delivering a plugin-owned file handle to a paired host's inbox (`remote.inbox.send`). */
export interface RemoteInboxSendInput {
  hostId: string
  /** One-time file handle returned by `network.download` for this plugin (never a local file path). */
  handle: string
  /** Safe destination filename for the paired host's inbox (no path separators or traversal segments). */
  fileName: string
}

/** Result of `remote.inbox.send`. */
export interface RemoteInboxSendResult {
  transferId: string
  fileName: string
  sizeBytes: number
  sha256: string
  status: 'completed' | 'rejected' | 'pending'
}

/** Input of `remote.stream.send`: a message of at most 256 KB of JSON. */
export interface RemoteStreamSendInput {
  hostId: string
  channel: string
  payload: unknown
}

/** A message the same plugin sent from a paired host, with `remote.message`. */
export interface RemoteMessageEvent {
  fromHostId: string
  channel: string
  payload: unknown
}

/** State of a sync backend, from `sync.getStatus`. */
export interface SyncBackendStatus {
  generation: number
  nextRevision: number
  itemCount: number
  usedBytes: number
  quotaBytes: number | null
}

/** Asks for the items changed since a revision (`sync.listItems`). */
export interface SyncBackendListRequest {
  sinceRevision: number
  limit?: number
}

/** An encrypted item's entry in the index; it never holds plain text or the master key. */
export interface SyncBackendListItem {
  domain: string
  itemId: string
  revision: number
  etag: string
  schemaVersion: number
  sizeBytes: number
  deleted: boolean
  tombstoneExpiresAt: number | null
  deviceId: string | null
  updatedAt: number
}

/** Result of `sync.listItems`. */
export interface SyncBackendListResult {
  generation: number
  latestRevision: number
  hasMore: boolean
  items: SyncBackendListItem[]
}

/** Asks for one item (`sync.getItem`). */
export interface SyncBackendGetRequest {
  domain: string
  itemId: string
}

/** One item with its content, from `sync.getItem`; null when there is none. */
export interface SyncBackendItem extends SyncBackendListItem {
  /** The encrypted content as Base64, at most 2 MB. */
  ciphertextBase64: string
}

/** Writes one item (`sync.putItem`): its encrypted content as Base64 and its metadata. */
export interface SyncBackendPutRequest {
  domain: string
  itemId: string
  generation: number
  expectedEtag: string | null
  schemaVersion: number
  ciphertextBase64: string
  deviceId?: string
}

/** Result of `sync.putItem`: written, or refused since `expectedEtag` is no longer current. */
export type SyncBackendPutResult =
  | { ok: true; revision: number; etag: string; sizeBytes: number; updatedAt: number }
  | { ok: false; conflict: true; currentEtag: string; currentRevision: number }

/** Deletes one item (`sync.deleteItem`) and leaves a tombstone. */
export interface SyncBackendDeleteRequest {
  domain: string
  itemId: string
  generation: number
  expectedEtag: string | null
  deviceId?: string
}

/** Result of `sync.deleteItem`: deleted, or refused since `expectedEtag` is no longer current. */
export type SyncBackendDeleteResult =
  | { ok: true; revision: number; etag: string; tombstoneExpiresAt: number }
  | { ok: false; conflict: true; currentEtag: string; currentRevision: number }

/** Result of `sync.resetVault`, which empties the vault and raises its generation. */
export interface SyncBackendResetResult {
  generation: number
  nextRevision: number
  updatedAt: number
}

/** Memory layer targeted by a pluggable `memoryBackend` plugin. */
export type MemoryBackendLayer = 'global' | 'project' | 'bot'

/** Portable memory scope passed to `memoryBackend` plugins (never contains local filesystem paths). */
export type MemoryBackendScope =
  | { layer: 'global' }
  | { layer: 'project'; projectKey: string; projectName: string }
  | { layer: 'bot'; botId: string; botName: string }

/** Who created or updated a memory entry. */
export interface MemoryBackendSource {
  agentId: string | null
  sessionId: string | null
}

/** Memory entry draft passed to `memory.create` and `memory.update`. */
export interface MemoryBackendDraft {
  title: string
  description: string
  body: string
}

/** Full memory entry returned by `memoryBackend` hooks. */
export interface MemoryBackendEntry {
  /** 1..128 characters matching `/^[A-Za-z0-9._:/-]{1,128}$/`. */
  id: string
  /** 1..80 characters. */
  title: string
  /** 0..200 characters. */
  description: string
  /** 0..8,000 characters. */
  body: string
  /** Non-negative finite integer timestamp in milliseconds. */
  createdAt: number
  /** Non-negative finite integer timestamp in milliseconds. */
  updatedAt: number
  source?: MemoryBackendSource
  readOnly?: boolean
  /** Optional `https://` URL (at most 2,048 characters). */
  externalUrl?: string
}

/** Structured error codes returned by `memory.create`, `memory.update`, and `memory.delete`. */
export type MemoryBackendErrorCode =
  | 'needs_setup'
  | 'auth_failed'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'duplicate'
  | 'not_found'
  | 'read_only'
  | 'timeout'
  | 'invalid_response'
  | 'invalid_params'
  | 'failed'

/** `memory.getStatus` response (5,000 ms deadline). */
export interface MemoryBackendStatusResult {
  healthy: boolean
  summary?: string
  counts?: { global?: number; project?: number; bot?: number }
  quota?: { used?: number; limit?: number }
}

/** `memory.getSessionContext` request payload (1,500 ms hard fail-open deadline). */
export interface MemoryBackendSessionContextRequest {
  scope: MemoryBackendScope
  maxBytes: number
  projectName?: string
}

/** Compact entry summary returned inside `{ kind: 'entries' }` session context. */
export interface MemoryBackendContextEntry {
  id: string
  title: string
  description: string
  updatedAt: number
}

/** `memory.getSessionContext` response. */
export type MemoryBackendSessionContextResult =
  | { kind: 'entries'; entries: MemoryBackendContextEntry[]; total?: number }
  | { kind: 'text'; text: string; total?: number }

/** `memory.list` request payload. */
export interface MemoryBackendListRequest {
  scope: MemoryBackendScope
  query?: string
  offset: number
  limit: number
}

/** `memory.list` response. */
export interface MemoryBackendListResult {
  items: MemoryBackendEntry[]
  hasMore: boolean
  total?: number
  mode?: 'keyword' | 'semantic'
}

/** `memory.get` request payload. */
export interface MemoryBackendGetRequest {
  scope: MemoryBackendScope
  id: string
}

/** `memory.create` request payload. */
export interface MemoryBackendCreateRequest {
  scope: MemoryBackendScope
  draft: MemoryBackendDraft
  source: MemoryBackendSource
}

/** `memory.update` request payload. */
export interface MemoryBackendUpdateRequest {
  scope: MemoryBackendScope
  id: string
  draft: MemoryBackendDraft
  source: MemoryBackendSource
}

/** `memory.create` / `memory.update` response. */
export type MemoryBackendWriteResult =
  | { ok: true; entry: MemoryBackendEntry }
  | { ok: false; code: MemoryBackendErrorCode; message: string }

/** `memory.delete` request payload. */
export interface MemoryBackendDeleteRequest {
  scope: MemoryBackendScope
  id: string
}

/** `memory.delete` response. */
export type MemoryBackendDeleteResult =
  { ok: true; deleted: boolean } | { ok: false; code: MemoryBackendErrorCode; message: string }

/** Optional filter for `usage.limits.list`. */
export interface UsageLimitsListOptions {
  /** Filter snapshots to a single configured agent slot id (e.g. `'codex'`, `'codex~work'`). */
  agentId?: string
}

/** One subscription quota window inside a cached account snapshot. */
export interface UsageLimitWindow {
  /** Stable window identifier (e.g. `'five_hour'`, `'seven_day'`, `'seven_day_sonnet'`). */
  window: string
  /** Human-readable window label (e.g. `'5-hour'`, `'Weekly'`). */
  label: string
  /** Share of the window already used (0-100), or null when unknown. */
  usedPercent: number | null
  /** Share of the window remaining (0-100), derived when `usedPercent` is known; else null. */
  remainingPercent: number | null
  /** Milliseconds since the epoch when this window resets, or null when unknown. */
  resetsAt: number | null
  /** Milliseconds since the epoch when this window was last observed, or null when unknown. */
  updatedAt: number | null
  /** Window quota state as reported by the provider, or null when unknown. */
  state: 'ok' | 'warning' | 'reached' | null
  /** Whether extra usage / overage covers this window while exhausted. */
  extraUsage: boolean
  /** Model names covered by a model-scoped quota pool; null for plan-wide windows. */
  models: string[] | null
}

/** Cached subscription quota snapshot for one configured agent account slot on this host. */
export interface UsageAccountLimits {
  /**
   * Stable, opaque, non-PII identifier for pinning an account across restarts
   * (SHA-256 digest of slot and normalized account identity; never contains emails or secrets).
   */
  accountKey: string
  /** Stable, opaque, non-PII identifier of the host that owns this cached snapshot. */
  hostId: string
  /** Configured agent slot id on this host (e.g. `'codex'`, `'codex~work'`, `'claude-code'`). */
  agentId: string
  /** Harness / vendor id (e.g. `'codex'`, `'claude-code'`, `'antigravity'`). */
  harnessId: string
  /** Non-PII display label for the slot or harness (never an email address or credential). */
  agentName: string
  /** Non-PII subscription plan label (e.g. `'Claude Max'`, `'ChatGPT Plus'`), or null when unknown. */
  planLabel: string | null
  /** Subscription tier multiplier (e.g. `'5x'`), or null when unknown. */
  planTier: string | null
  /** Account sign-in kind (`'account'`, `'api_key'`, `'external'`, `'gateway'`, `'none'`), or null when unknown. */
  accountKind: 'account' | 'api_key' | 'external' | 'gateway' | 'none' | null
  /** High-level cached quota status for this account. */
  status: 'ok' | 'warning' | 'reached' | 'unavailable' | 'unknown'
  /** Cached quota windows for this account; empty when no cached reading is available yet. */
  windows: UsageLimitWindow[]
  /** Milliseconds since the epoch of the latest cached reading for this account, or null when unknown. */
  updatedAt: number | null
}

/** Result of `usage.limits.list`: read-only cached subscription quota snapshots on this host. */
export interface UsageLimitsListResult {
  /** Stable, opaque, non-PII identifier for this host. */
  hostId: string
  /** Cached per-account subscription quota snapshots, ordered deterministically. */
  accounts: UsageAccountLimits[]
}

/** Minimal project info returned by `projects.add`. */
export interface ProjectInfo {
  /** Canonical local folder path of the project. */
  path: string
  /** Sidebar display name of the project. */
  name: string
}

/** Input for `projects.add`: requests user confirmation to register a local folder as a project. */
export interface ProjectAddInput {
  /** Absolute local folder path (or `~/...` home-relative path) on this host. */
  path: string
  /** Optional custom sidebar display name (at most 200 characters; defaults to the folder name). */
  name?: string
  /** Optional short explanation shown to the user in the confirmation card (at most 500 characters). */
  reason?: string
}

/** Result of `projects.add`. */
export type ProjectAddResult =
  | { outcome: 'added'; added: true; project: ProjectInfo }
  | { outcome: 'already_registered'; added: false; project: ProjectInfo }
  | { outcome: 'declined'; added: false; project: null }
  | { outcome: 'expired'; added: false; project: null }

/** Input for zero-permission SHA-256 hashing (`crypto.sha256`). */
export interface CryptoSha256Input {
  /** Data to hash (at most 1 MiB once decoded). */
  data: string
  /** Input encoding for `data`; defaults to `'utf8'`. */
  encoding?: 'utf8' | 'base64'
}

/** Input for zero-permission HMAC-SHA256 signing (`crypto.hmacSha256`). */
export interface CryptoHmacSha256Input {
  /** Secret key material (at most 1 MiB once decoded). */
  key: string
  /** Input encoding for `key`; defaults to `'utf8'`. */
  keyEncoding?: 'utf8' | 'base64' | 'hex'
  /** Message payload to authenticate (at most 1 MiB once decoded). */
  data: string
  /** Input encoding for `data`; defaults to `'utf8'`. */
  dataEncoding?: 'utf8' | 'base64'
}

/** Digest returned by `crypto.sha256` and `crypto.hmacSha256`. */
export interface CryptoDigestResult {
  /** Lowercase hexadecimal digest (64 characters). */
  hex: string
  /** Standard Base64-encoded digest (44 characters). */
  base64: string
}

/** Input for zero-permission Base64 encoding (`encoding.base64Encode`). */
export type Base64EncodeInput =
  | {
      /** UTF-8 string to encode (at most 1 MiB). Mutually exclusive with `bytes`. */
      data: string
      bytes?: undefined
      /** When true, emit URL-safe Base64 (`-`, `_`) without `=` padding. */
      urlSafe?: boolean
    }
  | {
      /** Byte array of integers 0..255 (at most 1 MiB). Mutually exclusive with `data`. */
      bytes: number[]
      data?: undefined
      /** When true, emit URL-safe Base64 (`-`, `_`) without `=` padding. */
      urlSafe?: boolean
    }

/** Result returned by `encoding.base64Encode`. */
export interface Base64EncodeResult {
  base64: string
  byteLength: number
}

/** Input for zero-permission Base64 decoding (`encoding.base64Decode`). */
export interface Base64DecodeInput {
  /** Standard or URL-safe Base64 string (at most 1 MiB decoded). */
  data: string
  /** Output representation; defaults to `'utf8'`. */
  output?: 'utf8' | 'bytes'
}

/** Result returned by `encoding.base64Decode`. */
export interface Base64DecodeResult {
  /** Present when `output` is `'utf8'` (the default). */
  text?: string
  /** Present when `output` is `'bytes'`. */
  bytes?: number[]
  byteLength: number
}

/** Every call by name, with its arguments and what it resolves to. */
export interface KettuCalls {
  /** The newest plugin API version this Kettu speaks. */
  'api.version': { args: []; result: number }
  /** The interface language. */
  'app.locale': { args: []; result: PluginLocale }
  /** The window's color mode; null where Kettu runs without a window. */
  'app.colorMode': { args: []; result: 'light' | 'dark' | null }
  /**
   * What one of the settings the manifest declares holds now, its default until the user or an
   * agent sets it. Fails for a key the manifest does not declare and for a secret.
   */
  'settings.get': { args: [key: string]; result: string | boolean }
  /** A secret the manifest declares, or null while it is not set. */
  'settings.secret': { args: [key: string]; result: string | null }
  /**
   * `length` bytes from the system's cryptographic random source, as lowercase hex, so
   * `2 * length` characters: for secrets such as one-time tokens, which `Math.random` is no good
   * for. `length` is a whole number of 1 to 256.
   */
  'random.bytes': { args: [length: number]; result: string }
  /**
   * Computes a SHA-256 digest of a UTF-8 or Base64 string (at most 1 MiB decoded).
   * Needs no permission.
   */
  'crypto.sha256': { args: [input: CryptoSha256Input]; result: CryptoDigestResult }
  /**
   * Computes an HMAC-SHA256 digest using a UTF-8, Base64, or hex key and UTF-8 or Base64 data
   * (each at most 1 MiB decoded). Needs no permission.
   */
  'crypto.hmacSha256': { args: [input: CryptoHmacSha256Input]; result: CryptoDigestResult }
  /**
   * Encodes a UTF-8 string or byte array (0..255, at most 1 MiB) to standard or URL-safe Base64.
   * Needs no permission.
   */
  'encoding.base64Encode': { args: [input: Base64EncodeInput]; result: Base64EncodeResult }
  /**
   * Decodes a standard or URL-safe Base64 string (at most 1 MiB decoded) to UTF-8 text or a byte
   * array. Needs no permission.
   */
  'encoding.base64Decode': { args: [input: Base64DecodeInput]; result: Base64DecodeResult }
  /**
   * Keeps one line about the plugin that the user sees under its name, such as who it is signed in
   * as or that a key was refused, until the next call sets another; null or an empty text clears
   * it. Plain text of at most 120 characters, its line breaks and runs of spaces folded into one
   * space; a longer one fails. The plugin's state that Kettu judges never follows it.
   */
  'status.set': { args: [text: string | null]; result: null }
  /**
   * The plugin's own storage, kept on the host and removed with the plugin: a value is any JSON,
   * null for a key not set. All of it holds at most 256 KB of JSON and 1,000 keys of at most 128
   * characters, past which `storage.set` fails.
   */
  'storage.get': { args: [key: string]; result: unknown }
  'storage.set': { args: [key: string, value: unknown]; result: null }
  'storage.delete': { args: [key: string]; result: null }
  /** Every key, sorted. */
  'storage.keys': { args: []; result: string[] }
  /**
   * Needs `network:<domain>` for the address's domain: HTTPS on its default port, never a local or
   * private address. With `network.custom` it also reaches the origins the user entered in the
   * plugin's URL settings or in a Bot channel connection's URL fields, which may use `http://`,
   * another port and a local or private address. Redirects are never followed.
   */
  'network.fetch': { args: [url: string, init?: FetchInit]; result: FetchResponse }
  /**
   * Needs what `network.fetch` needs. Sends a GET and keeps the body on the host, for
   * `bots.inbound` or `remote.inbox.send` to take by its handle: at most 10 MB each, and 10 files
   * or 64 MB in all at once. Redirects are never followed.
   */
  'network.download': { args: [url: string, init?: DownloadInit]; result: DownloadResponse }
  /** Needs `sessions.summary`: the sessions the sidebar lists, newest first. */
  'sessions.list': {
    args: [options?: { project?: string; includeArchived?: boolean; limit?: number }]
    result: { sessions: SessionInfo[] }
  }
  /** Needs `sessions.content`: a session's turns, the latest first, 5 by default and at most 20. */
  'sessions.read': {
    args: [options: { id: string; before?: number; limit?: number }]
    result: { total: number; turns: SessionTurn[]; moreBefore: number | null }
  }
  /**
   * Needs `sessions.start`: starts a session in a project of the user's, or in a scratch folder
   * when `project` is left out. Its mode is never wider than Auto. At most 3 work at once and 10
   * start in a day.
   */
  'sessions.start': {
    args: [
      options: { prompt: string; project?: string; agent?: string; mode?: string; title?: string },
    ]
    result: SessionInfo
  }
  /** Needs `sessions.start`: messages a session this plugin started, and no other. */
  'sessions.send': {
    args: [options: { id: string; text: string }]
    result: { id: string; delivered: 'sent' | 'queued' | 'steered' | 'interrupted' }
  }
  /**
   * Needs `requests.answer`: relays the answer the user gave elsewhere to a permission request that
   * a `channel.notice` told this plugin of, as the answer the user gave in Kettu would. `decision`
   * is `allow_once` or `deny`; an answer is never relayed as always allowing, and nothing but a
   * plain permission request can be answered, never a question or a plan. It fails for a request
   * no notice of this plugin's channels told it of, one that no longer waits, and when the user no
   * longer sends permission requests to a channel of this plugin. `from` says where the user gave
   * the answer, at most 60 characters; the thread shows it with the plugin's name.
   */
  'requests.answer': {
    args: [options: { request: string; decision: 'allow_once' | 'deny'; from?: string }]
    result: { request: string; decision: 'allow_once' | 'deny' }
  }
  /**
   * Needs `network:<domain>` (or `network.custom` for an origin that one of its URL settings or
   * a URL field of one of its Bot channel connections names). Opens a host-managed WebSocket
   * connection (at most 4 sockets per plugin).
   */
  'network.ws.open': {
    args: [options: { url: string; headers?: Record<string, string>; protocols?: string[] }]
    result: { id: string }
  }
  /**
   * Needs `network:<domain>` or `network.custom`: sends a text frame, or a binary one as base64,
   * on an open WebSocket.
   */
  'network.ws.send': {
    args: [options: { id: string; data: string; encoding?: 'text' | 'base64' }]
    result: null
  }
  /**
   * Needs `network:<domain>` or `network.custom`: closes a WebSocket.
   */
  'network.ws.close': {
    args: [options: { id: string; code?: number; reason?: string }]
    result: null
  }
  /** Needs `bots.bridge`: lists Bots currently enabled for one of this plugin's Bot channels. */
  'bots.list': {
    args: [options: { channel: string; connection?: string }]
    result: { bots: BotChannelBotSummary[]; defaultBotId: string | null }
  }
  /**
   * Needs `bots.bridge`: delivers a normalized external message to Kettu's Bot router. Kettu
   * handles `/pair` owner binding, 24h deduplication, `@handle` routing and guardrails.
   */
  'bots.inbound': {
    args: [message: BotInboundInput]
    result: BotInboundResult
  }
  /** Needs `bots.bridge`: reports the live connection state of a declared Bot channel. */
  'bots.channelStatus': {
    args: [
      options: {
        channel: string
        /** The connection it is about, on a channel that declares `connection`. */
        connection?: string
        state: BotChannelConnectionState
        detail?: string | null
        /** With `connected`: who the bot or app is, once it is known. */
        identity?: BotChannelIdentity
        /** With `error` or `reconnecting`: another place takes this bot's messages too. */
        conflict?: boolean
      },
    ]
    result: null
  }
  /**
   * Needs `bots.bridge`: the credentials of one of this plugin's connections, by the field keys its
   * manifest declares, including those under test while `botChannel.test` runs with `draft`.
   */
  'bots.credentials': {
    args: [options: { channel: string; connection: string }]
    result: Record<string, string>
  }
  /**
   * Needs `kettu.connector`: returns the current Kettu Cloud Connector endpoint, hostId and
   * account bearer token for connecting to connectors.kettu.sh.
   */
  'connector.session': {
    args: []
    result: ConnectorSessionResult
  }
  /** Needs `remote.hosts`: the hosts paired with this account. */
  'remote.hosts.list': {
    args: []
    result: RemoteHostSummary[]
  }
  /** Needs `remote.forward`: the loopback ports the target host lets others reach. */
  'remote.forward.listPorts': {
    args: [hostId: string]
    result: RemotePortSummary[]
  }
  /** Needs `remote.forward`: opens a tunnel from a local loopback port to one of the target host's. */
  'remote.forward.open': {
    args: [params: RemoteForwardOpenInput]
    result: RemoteForwardTunnel
  }
  /** Needs `remote.forward`: closes one of this plugin's tunnels. */
  'remote.forward.close': {
    args: [tunnelId: string]
    result: null
  }
  /** Needs `remote.forward`: this plugin's open tunnels. */
  'remote.forward.list': {
    args: []
    result: RemoteForwardTunnel[]
  }
  /** Needs `remote.stream`: the state of this computer's file inbox. */
  'remote.inbox.status': {
    args: []
    result: RemoteInboxStatus
  }
  /**
   * Needs `remote.stream`: consumes a plugin-owned one-time file handle (from `network.download`,
   * up to 10 MB) and streams it over the Data Lane to the target paired host's inbox. Raw local
   * filesystem paths are rejected.
   */
  'remote.inbox.send': {
    args: [params: RemoteInboxSendInput]
    result: RemoteInboxSendResult
  }
  /**
   * Needs `remote.stream`: sends a JSON message of at most 256 KB to the same plugin on a paired
   * host, which gets it as `remote.message`.
   */
  'remote.stream.send': {
    args: [params: RemoteStreamSendInput]
    result: null
  }
  /**
   * Needs `usage.read`: returns read-only cached per-account subscription quota snapshots on this
   * host without making upstream provider requests, using opaque non-PII account keys.
   */
  'usage.limits.list': {
    args: [options?: UsageLimitsListOptions]
    result: UsageLimitsListResult
  }
  /**
   * Needs `providers.read`: returns sanitized summaries of configured Model Providers on this host
   * (id, name, presetId, isLocal, endpoints, enabled model ids — never API keys or custom headers).
   */
  'providers.list': {
    args: []
    result: PluginProviderSummary[]
  }
  /**
   * For plugins declaring `quotaSource`: notifies the host (throttled to at most once every 5 s)
   * that cached external quota cards should be re-read.
   */
  'quota.invalidate': {
    args: []
    result: { accepted: boolean }
  }
  /**
   * Needs `projects.add`: asks the user in a confirmation card to add a local folder as a Kettu
   * sidebar project. Unsafe paths (roots, system/secret/Kettu directories, traversal, symlink
   * escapes) are refused before showing a card. Already-registered active projects return
   * `already_registered` immediately without prompting; otherwise waits up to 90 seconds for the
   * user to confirm or decline.
   */
  'projects.add': {
    args: [options: ProjectAddInput]
    result: ProjectAddResult
  }
  /**
   * What this app is and has. An app before 0.2.2, and upstream Kettu, has no such call:
   *
   *     // null: not told, so use only what 0.2.1 has
   *     const info = await kettu.call('yuyu.api.info').catch(() => null)
   *     if (info?.calls.includes('some.newCall')) ...
   */
  'yuyu.api.info': {
    args: []
    result: YuyuApiInfo
  }
  /**
   * Needs `yuyu.pages`: asks open windows showing one of this plugin's declared pages to read its
   * data again, coalesced to at most twice per second per page.
   */
  'yuyu.pages.invalidate': {
    args: [options: PluginPagesInvalidateInput]
    result: PluginPagesInvalidateResult
  }
  /** Desktop trial. Requires yuyu.profiles.use. No addresses or credentials are returned. */
  'yuyu.profiles.list': { args: [options: ProfileListInput]; result: ProfileRow[] }
  /** Desktop trial. Requests the local protected dialog. The user makes any changes. */
  'yuyu.profiles.manage': { args: [options: ProfileManageInput]; result: ProfilePending }
  /** Only a static, readable platform 2 secret. Null if missing, unavailable if locked. */
  'yuyu.settings.secret': { args: [options: ProfileSecretInput]; result: string | null }
  /**
   * Desktop trial (`yuyu.jobs@1`). Requires `yuyu.jobs.submit`, `yuyu.profiles.use`, and a live
   * originating user action (plus `yuyu.library` when `collection` is set). Freezes the request
   * and opens the host's dedicated cost confirmation card before sending any network traffic.
   */
  'yuyu.jobs.submit': { args: [options: PluginJobSubmitInput]; result: PluginJobSubmitResult }
  /** Desktop trial (`yuyu.jobs@1`). Reads the latest host-authoritative snapshot of one job. */
  'yuyu.jobs.get': { args: [options: PluginJobGetInput]; result: PluginJobSnapshot }
  /** Desktop trial (`yuyu.jobs@1`). Lists this plugin's jobs, newest first. */
  'yuyu.jobs.list': { args: [options?: PluginJobListInput]; result: PluginJobListResult }
  /** Desktop trial (`yuyu.jobs@1`). Cancels a waiting, queued, or running job. */
  'yuyu.jobs.cancel': { args: [options: PluginJobCancelInput]; result: PluginJobCancelResult }
  /**
   * Desktop trial (`yuyu.jobs@1`). Retries downloading a single failed output item from its
   * cached approved URL without re-submitting the billed upstream POST request.
   */
  'yuyu.jobs.retryDownload': {
    args: [options: PluginJobRetryDownloadInput]
    result: PluginJobSubmitResult
  }
  /**
   * Desktop trial (`yuyu.files@1`). Needs `yuyu.files.pick`, and answers only an action the user
   * takes on a page: opens the system's file picker over that page, once for each action. The
   * chosen images come as references with `yuyu.page.result`.
   */
  'yuyu.files.pick': { args: [options?: PluginFilesPickInput]; result: PluginFilesPickResult }
  /**
   * Desktop trial (`yuyu.media@1`). What the images behind references are, in the order given. One
   * that ended, that the script or the user let go of, or that is another plugin's is left out; in
   * a page action, also one of another page.
   */
  'yuyu.media.describe': { args: [options: PluginMediaRefsInput]; result: PluginMediaRefsResult }
  /** Desktop trial (`yuyu.media@1`). Lets go of images before they end; one that is gone is no error. */
  'yuyu.media.release': { args: [options: PluginMediaRefsInput]; result: PluginMediaReleaseResult }
}

export interface ProfileListInput {
  template?: string
}

export interface ProfileRow {
  id: string
  label: string
  kind: 'endpoint'
  model: string
  enabled: boolean
  isDefault: boolean
  revision: number
  secretState: 'missing' | 'set' | 'reenter' | 'locked'
}

export type ProfileManageInput =
  | { template: string; action: 'add'; id?: never }
  | { template: string; action: 'edit' | 'copy' | 'disable' | 'delete' | 'setDefault'; id: string }

export interface ProfilePending {
  pending: string
}

export interface ProfileSecretInput {
  key: string
}

export interface YuyuApiInfo {
  app: 'yuyu-code' | (string & {})
  /** The app's own version; null where a build has none. */
  appVersion: string | null
  /** The Kettu release the app is built on, which `kettu` in the manifest is compared with. */
  kettuVersion: string
  /** The API version this plugin runs on. */
  api: number
  /** Every API version the app runs. */
  apiVersions: number[]
  /** Yuyu manifest versions. Older hosts omit these three fields. */
  platforms?: number[]
  /** Exact capability names and major versions supported by the installing host. */
  capabilities?: string[]
  /** Manifest entry counts and the maximum length of a local ID. */
  limits?: {
    pages: number
    sidebar: number
    profiles: number
    profileInstances: number
    operations: number
    idChars: number
    mediaItems: number
    resultRules: number
    parameterDepth: number
    descriptorBytes: number
  }
  /**
   * The calls the app has. An option added to one later is listed as `call.name#option`. One that
   * needs a part this computer does not have still fails with `unavailable`.
   */
  calls: string[]
  /** The events the app may send. */
  events: string[]
  /** Only permissions already granted, including optional ones approved on first use. */
  granted: string[]
}

/**
 * Why a call failed. A later app may have more; take one you do not know for `failed`.
 *
 * - `unknown_function`: this app has no call of that name.
 * - `permission_denied`: the manifest does not name the permission, or the domain, it needs.
 * - `invalid_params`: the arguments do not fit.
 * - `not_found`: the session, computer, file or request they name is not there.
 * - `busy`: too much at once, or too often. Try again later.
 * - `timeout`: no answer in time.
 * - `too_large`: a value is past a limit.
 * - `network_error`: the address could not be reached.
 * - `restricted`: no plugin may do this, such as reach an address in a private network.
 * - `host_offline`: the other computer is not connected.
 * - `unavailable`: this or the other computer does not have it or allow it, or not now.
 * - `failed`: anything else.
 */
export type KettuErrorCode =
  | 'unknown_function'
  | 'permission_denied'
  | 'invalid_params'
  | 'not_found'
  | 'busy'
  | 'timeout'
  | 'too_large'
  | 'network_error'
  | 'restricted'
  | 'host_offline'
  | 'unavailable'
  | 'failed'
  | (string & {})

/**
 * What a failed `kettu.call` rejects with. `message` is for people and may change; an app before
 * 0.2.2, and upstream Kettu, gives no `code`.
 */
export interface KettuCallError extends Error {
  code?: KettuErrorCode
}

export type NoticeKind = 'permission' | 'turnEnded' | 'error' | 'routines' | 'planLimits'

/** A notice of Kettu's that the user sent to one of this plugin's channels. */
export interface ChannelNotice {
  /** The id the manifest declares the channel by. */
  channel: string
  kind: NoticeKind
  /**
   * At most 200 characters. A notice of a session names the session, so without `sessions.content`
   * its title is a plain one for the kind; with `requests.answer` a permission request's title is
   * the session's. A plan limit and a paused routine always have their own.
   */
  title: string
  /**
   * At most 500 characters. What a notice of a session says comes only with `sessions.content`; a
   * plan limit and a paused routine always have it.
   */
  text?: string
  /**
   * For a plain permission request, with `requests.answer`: what it asks for, as
   * `session.permissionRequested` gives it, and the `id` `requests.answer` names it by. A request
   * that is a question, a plan or a command of several steps has none, and cannot be answered.
   */
  request?: {
    id: string
    /** The tool's title as the thread shows it. */
    tool: string
    kind: ToolKind
    /** The command, for a request to run one. */
    command: string | null
    paths: string[]
  }
}

export type ViewIcon =
  | 'alert'
  | 'bell'
  | 'branch'
  | 'bug'
  | 'calendar'
  | 'chart'
  | 'check'
  | 'clock'
  | 'code'
  | 'comment'
  | 'database'
  | 'file'
  | 'flag'
  | 'folder'
  | 'globe'
  | 'info'
  | 'link'
  | 'list'
  | 'lock'
  | 'mail'
  | 'play'
  | 'plus'
  | 'pull-request'
  | 'reload'
  | 'rocket'
  | 'search'
  | 'settings'
  | 'sparkles'
  | 'star'
  | 'tag'
  | 'tool'
  | 'trash'
  | 'user'

/** What a view is told when it opens, and what an action is told when it runs. */
export interface ViewRequest {
  /** The id the manifest declares the view by. */
  view: string
  /** What the view was opened with, from an action's `open.params`; at most 8 entries of 200 characters. */
  params: Record<string, string>
  locale: PluginLocale
}

export interface ViewActionRequest extends ViewRequest {
  action: string
  /** The row whose action it is, in a list. */
  row?: string
  /** A form's values: switches as booleans, choices and texts as text. */
  values?: Record<string, string | boolean>
}

/** What an action a manifest declares under `actions` is told when it runs from Search. */
export interface ActionRunRequest {
  /** The id the manifest declares the action by. */
  action: string
  locale: PluginLocale
}

/**
 * A button, or a row's action. It runs the script's `view.action` listener, or with `open` goes to
 * another view of the same plugin without running it. Within one list `id`s are unique and at most
 * one action is `primary`; `destructive` ones are confirmed before they run.
 */
export interface ViewAction {
  id: string
  /** At most 60 characters. */
  label: string
  icon?: ViewIcon
  /** At most 200 characters, shown where the view has room for it. */
  description?: string
  primary?: boolean
  destructive?: boolean
  /** The question of the confirmation, at most 300 characters. */
  confirm?: string
  disabled?: boolean
  open?: { view: string; params?: Record<string, string> }
}

export interface ViewBadge {
  /** At most 40 characters. */
  text: string
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
}

interface ViewCommon {
  /** Up to 4 short parts of what is shown, such as a project and a period, of at most 80 characters. */
  scope?: string[]
  /** Up to 12 buttons at the foot. */
  actions?: ViewAction[]
}

export interface ViewRow {
  /** Unique in the list, at most 128 characters. */
  id: string
  /** At most 200 characters. */
  title: string
  /** At most 300 characters; line breaks are kept, up to three lines shown. */
  subtitle?: string
  /** The subtitle in the code face. */
  mono?: boolean
  icon?: ViewIcon
  /** At most 4. */
  badges?: ViewBadge[]
  /** A figure at the row's end, at most 40 characters. */
  end?: string
  /** At most 4. The first runs when the row is clicked; every one is in the row's menu. */
  actions?: ViewAction[]
}

/** For a view of kind `list`. Rows past 200 are dropped. */
export interface ListViewData extends ViewCommon {
  rows: ViewRow[]
  empty?: { title: string; description?: string }
}

/** For a view of kind `detail`. */
export interface DetailViewData extends ViewCommon {
  title?: string
  /** Line breaks are kept. */
  subtitle?: string
  icon?: ViewIcon
  badges?: ViewBadge[]
  /** Up to 50 labels with values of at most 500 characters; line breaks in a value are kept. */
  fields?: { label: string; value: string; mono?: boolean }[]
  /** Plain Markdown of at most 20,000 characters, drawn as a reply is; HTML is not drawn. */
  body?: string
}

interface FormFieldBase {
  /** Unique in the form, as `values` names it. */
  key: string
  label: string
  description?: string
}

export type FormField =
  | (FormFieldBase & { type: 'switch'; value?: boolean })
  | (FormFieldBase & {
      type: 'choice'
      /** Up to 50. */
      options: { value: string; label: string }[]
      value?: string
    })
  | (FormFieldBase & {
      type: 'text'
      value?: string
      placeholder?: string
      /** At most 2,000; 500 when left out. */
      maxLength?: number
      /** The form cannot be sent while it is empty. */
      required?: boolean
    })

/** For a view of kind `form`: up to 30 fields. Every action of the view is told the values. */
export interface FormViewData extends ViewCommon {
  fields: FormField[]
  /** The button that sends the values; it may not open a view. */
  submit: ViewAction
}

/** For a view of kind `actions`: one to 12 buttons, one per line. */
export interface ActionsViewData extends ViewCommon {
  /** At most 500 characters; line breaks are kept. */
  text?: string
  actions: ViewAction[]
}

export type ViewData = ListViewData | DetailViewData | FormViewData | ActionsViewData

/**
 * What an action may answer. `error` refuses it, in the script's own words; `notice` is shown after
 * it; `open` goes to another view of the plugin instead of reloading the one that was shown. For
 * an action run from Search, `open` names a view the manifest marks as a `pane`, which opens as a
 * tab of the side panel.
 */
export interface ViewActionResult {
  notice?: string
  error?: string
  open?: { view: string; params?: Record<string, string> }
}

/** What the script is asked on `mention.search`: the user typed `@` and then `query`. */
export interface MentionSearchRequest {
  /** The id the manifest declares the source by. */
  source: string
  /** What follows the `@`, at most 200 characters; empty right after the `@`. */
  query: string
  locale: PluginLocale
}

/** What the script is asked on `mention.content`: the user chose one of the items it listed. */
export interface MentionContentRequest {
  source: string
  /** The `id` of the item. */
  item: string
  locale: PluginLocale
}

/** What the script is asked on `link.card`: an address the manifest's patterns name. */
export interface LinkCardRequest {
  /** The id the manifest declares the kind of link by. */
  link: string
  url: string
  /** What the pattern's `{name}` parts matched, decoded, at most 200 characters each. */
  match: Record<string, string>
  locale: PluginLocale
}

export interface MentionItem {
  /** Unique in the answer, at most 128 characters; sent back as `mention.content`'s `item`. */
  id: string
  /** At most 200 characters. */
  title: string
  /** At most 300 characters, in the code face. */
  subtitle?: string
  /** A short figure at the row's end, such as a state, at most 40 characters. */
  end?: string
  icon?: ViewIcon
  /**
   * The word written after the `@` in the message: letters and digits, with `.`, `_`, `#`, `/` and
   * `-` between them, at most 40 characters. Made from the id or the title when left out or unusable.
   */
  word?: string
}

/** What `mention.search` answers: up to 20 items, the rest dropped. */
export interface MentionSearchResult {
  items: MentionItem[]
}

/** What `mention.content` answers: what the agent reads of the item. */
export interface MentionContent {
  /** At most 16,000 characters; one message takes 48,000 of all the items it mentions. */
  text: string
  /** At most 200 characters, shown beside the plugin's name; the item's title when left out. */
  title?: string
}

/** Structural layout templates a link card may use; defaults to `summary` when left out. */
export type LinkCardTemplate = 'summary' | 'grid' | 'media-row' | 'media-banner' | 'reference'

/** One structured field on a link card, optionally tinted by semantic tone. */
export interface LinkCardField {
  label: string
  value: string
  mono?: boolean
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
}

/**
 * A thumbnail or banner image on a link card. `src` may be a base64 `data:` URL (PNG, JPEG or
 * WebP, at most 512 KB) or an `https://` URL on a domain the plugin holds a `network:` permission
 * for (or a configured `network.custom` origin), which Kettu fetches and checks on the host.
 * Images that fail validation or timeout are omitted without failing the card.
 */
export interface LinkCardMedia {
  src: string
  /** At most 160 characters. */
  alt?: string
}

/**
 * A generic bottom attribution or identity bar (a person, site, workspace or service). When
 * `image` is left out or fails validation, Kettu draws a circular monogram from `text`.
 */
export interface LinkCardFooter {
  /** At most 80 characters. */
  text: string
  /** At most 80 characters. */
  secondary?: string
  /** Same `data:` or permitted `https://` image rules as `LinkCardMedia.src`. */
  image?: string
  /** At most 40 characters, drawn as a compact outline tag. */
  tag?: string
}

/** What `link.card` answers: the card the link shows on hover, and its label in a line. */
export interface LinkCard {
  /**
   * Structural layout template (`summary` when left out):
   * - `summary`: text summary, tags, stats and optional footer;
   * - `grid`: 2x2 structured metric grid for `fields`;
   * - `media-row`: left text with a square right thumbnail (`media`);
   * - `media-banner`: 16:9 top banner cover (`media`) over title and summary;
   * - `reference`: compact issue/PR-style card with head state pill, dot tags and borderless footer + stats row.
   */
  template?: LinkCardTemplate
  /** At most 60 characters; the short form of a bare address in a line, such as an issue key. */
  label?: string
  /** At most 40 characters, right-aligned in the card's head (such as a time or version). */
  end?: string
  /** At most 200 characters. */
  title: string
  /** At most 300 characters. */
  subtitle?: string
  icon?: ViewIcon
  /** Up to 4 are drawn; the first is the state in the card's head and the rest draw as tags. */
  badges?: LinkCardBadge[]
  /** Up to 4. */
  fields?: LinkCardField[]
  /** Plain text of at most 400 characters. */
  body?: string
  media?: LinkCardMedia
  footer?: LinkCardFooter
}

/** A state or tag on a link card, shaped like a view's badge. */
export type LinkCardBadge = ViewBadge

export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'

export type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other'

export interface PullRequestInfo {
  url: string
  owner: string
  repo: string
  number: number
  /** Null until Kettu has read it. */
  state: 'open' | 'draft' | 'merged' | 'closed' | null
  /** An open one has a failing check. */
  failing: boolean
  headSha?: string | null
  failedRuns?: string[]
}

export interface AutoFixWatchInfo {
  prUrl: string
  owner: string
  repo: string
  number: number
  phase: 'idle' | 'watching' | 'fixing' | 'pushed' | 'halted'
  attemptCount: number
  failCount: number
  pushedSha: string | null
  haltReason: string | null
  summary: string | null
  updatedAt: number
}

/** What a step of a workflow task tells; none of the task's text, notes or reports. */
export interface TaskStepInfo {
  task: { id: string; title: string; workflow: string; project: string }
  step: {
    id: string
    name: string
    /** Counted from 1: a step sent back runs again as the next round. */
    round: number
    agent: string | null
    /** The outcome the step ended with; null while it works. */
    outcome: string | null
  }
}

/**
 * Every event by name, with the value its listeners get. Kettu's own events are sent only to a
 * plugin whose manifest names them under `events` and that has the permission noted here, and only
 * for sessions the user works in: not a routine's run, a workflow step's session or a subagent's.
 * Events are in the order they happened, and no listener is waited for unless it is a hook.
 */
export interface KettuEvents {
  'app.locale': { locale: PluginLocale }
  'app.colorMode': { colorMode: 'light' | 'dark' }
  /**
   * One of the plugin's settings was set, in Settings or by an agent. A secret's value is never
   * sent: `value` is null and `secret` true, and the script reads it with `settings.secret`.
   */
  'settings.changed': { key: string; secret: boolean; value: string | boolean | null }
  /** Needs `sessions.summary`: a session came into the sidebar. */
  'session.started': { session: SessionInfo }
  /**
   * A hook, needs `prompt.attach`: a message the user wrote is about to go to the agent, after any
   * command of Kettu's was expanded. Not sent for a command of the agent's own. A listener that
   * returns `attach` adds that to the message; what the user wrote is never changed, and the
   * thread shows each plugin's attachments under the message. A listener that is not done within
   * 500 ms, counting the plugin's loading, is skipped and Kettu does not wait for it. A message
   * sent into a turn that is running is not offered.
   */
  'session.beforeSend': {
    sessionId: string
    /** Only with `sessions.summary`. */
    session?: SessionInfo
    /** The message, cut at 100,000 characters; only with `sessions.content`. */
    text?: string
  }
  /**
   * A hook, needs `requests.check`: the agent asks to use a tool, before the user is asked. A
   * listener may return `deny`, which answers the request with a refusal and says why in the
   * thread; it can do nothing else, so any other return, an error or a late answer leaves the
   * request to the user. It is never sent in Full access, where the agent does not ask, and not
   * for a question, a plan or an MCP server's request, which authorize nothing. Same deadline as
   * `session.beforeSend`.
   */
  'session.permissionRequested': {
    sessionId: string
    /** Only with `sessions.summary`. */
    session?: SessionInfo
    request: {
      /** The tool's title as the thread shows it. */
      tool: string
      kind: ToolKind
      /** The command, for a request to run one. */
      command: string | null
      paths: string[]
    }
  }
  /** Needs `sessions.summary`: a tool call completed or failed. `title` needs `sessions.content`. */
  'session.toolFinished': {
    session: SessionInfo
    kind: ToolKind
    status: 'completed' | 'failed'
    title?: string
  }
  /** Needs `sessions.summary`: a turn ended; `error` when it failed. */
  'session.turnEnded': {
    session: SessionInfo
    outcome: StopReason | 'error'
    durationMs: number
  }
  /** Needs `sessions.summary`: something waits for the user, a request or an error. */
  'session.needsUser': { session: SessionInfo; reason: 'permission' | 'error' }
  /**
   * Needs `sessions.summary`: a pull request of the session was opened in it, or its state or checks
   * changed since the plugin was told. `previous` is null for one just opened.
   */
  'session.pullRequestChanged': {
    session: SessionInfo
    pullRequest: PullRequestInfo
    previous: { state: PullRequestInfo['state']; failing: boolean } | null
  }
  /** Needs `sessions.summary`: a step of a workflow task started working. */
  'task.stepStarted': TaskStepInfo
  /** Needs `sessions.summary`: a step ended, with its outcome followed or sent back by the user. */
  'task.stepEnded': TaskStepInfo
  /** Needs `sessions.summary`: an AutoFix watch changed phase or state. */
  'autofix.changed': AutoFixWatchInfo
  /**
   * One of Kettu's notices that the user sent to a channel the manifest declares under `channels`,
   * which wakes the script for it. Kettu's own notice has gone before it is told, and a listener
   * that is not done within 2 s is stopped, so a channel never delays anything. No notice is sent
   * to a channel until the user picks its kinds on the plugin's page in Settings.
   */
  'channel.notice': ChannelNotice
  /**
   * A hook that needs no permission: a view the manifest declares under `views` was opened or
   * refreshed. The first listener that returns data answers, in the shape the view's kind takes;
   * a window draws it with Kettu's own components. The script is woken by the view, and the
   * answer may take as long as a call (30 seconds); one that does not fit shows as an error in
   * that view alone.
   */
  'view.data': ViewRequest
  /**
   * A hook that needs no permission: one of a view's actions ran. The first listener that returns
   * decides what the window shows, and a listener that returns nothing means it went well; the
   * view is read again unless the answer opens another.
   */
  'view.action': ViewActionRequest
  /**
   * Needs `yuyu.pages`: a platform 2 page opened or refreshed in a window of this host. Return the
   * declarative component tree to draw.
   */
  'yuyu.page.data': PluginPageDataRequest
  /**
   * Needs `yuyu.pages`: an enabled action drawn by the current revision of a platform 2 page ran.
   */
  'yuyu.page.action': PluginPageActionRequest
  /**
   * Needs `yuyu.pages`: a window closed or left a platform 2 page instance.
   */
  'yuyu.page.closed': PluginPageClosedEvent
  /**
   * Needs `yuyu.pages`: something the user was asked on a page ended, such as a `yuyu.files.pick`.
   */
  'yuyu.page.result': PluginPageResultEvent
  /**
   * Needs `yuyu.jobs.submit`: a managed job belonging to this plugin changed state.
   */
  'yuyu.job.changed': PluginJobChangedEvent
  /**
   * A hook that needs no permission: an action the manifest declares under `actions` was run from
   * Search. The first listener that returns decides what the window shows; one that returns
   * nothing means it went well. Answered like `view.action`, within the same limits.
   */
  'action.run': ActionRunRequest
  /**
   * A hook that needs no permission, for a source the manifest declares under `mentions`, which
   * needs `prompt.attach`: the user typed an `@` in the composer. The first listener that returns
   * items answers; the menu shows them in a group of the plugin's own, beside the project's files,
   * and never waits for it. A listener that is not done in 3 seconds is skipped. When none returns
   * items and one threw, the menu shows its message, as plain text cut at 300 characters.
   */
  'mention.search': MentionSearchRequest
  /**
   * A hook for the same sources: the message that mentions one of the items is being sent. The
   * first listener that returns text adds it to the message as an attachment of the plugin, which
   * the thread shows under the message; what the user wrote is never changed. Answered within 5
   * seconds, or the message goes with a line saying the item could not be added.
   */
  'mention.content': MentionContentRequest
  /**
   * A hook for a link the manifest declares under `links`, whose patterns name only hosts the
   * plugin has `network:` access to: a reply holds an address of that kind and is on screen. The
   * first listener that returns a card answers; replies draw the link as a reference with that
   * card on hover. A listener that is not done in 3 seconds is skipped and the link stays plain; one
   * that throws leaves it plain too, and its message, cut at 300 characters, shows on hover.
   */
  'link.card': LinkCardRequest
  /**
   * Needs `bots.bridge`: start maintaining a connection: one Bot's own bot or app on a channel that
   * declares `connection`, else the channel's one shared connection.
   */
  'botChannel.start': { channel: string; connection?: BotChannelConnectionRef }
  /** Needs `bots.bridge`: stop that connection, or the channel's shared one. */
  'botChannel.stop': { channel: string; connection?: string }
  /** Needs `bots.bridge`: deliver an outbound Bot reply or Routine failure alert back to the platform. */
  'botChannel.reply': BotChannelReplyEvent
  /** Needs `bots.bridge`: hook to proactively push an outbound message to a paired channel target. */
  'botChannel.send': BotChannelSendEvent
  /**
   * Needs `bots.bridge`: hook to check a connection. With `draft`, the credentials are being
   * entered and are kept only if this answers `ok` with an `identity`.
   */
  'botChannel.test': { channel: string; connection?: BotChannelConnectionRef; draft?: boolean }
  /** Managed WebSocket lifecycle events. */
  'network.ws.open': { id: string }
  'network.ws.message': { id: string; data: string; encoding: 'text' | 'base64' }
  'network.ws.close': { id: string; code: number; reason: string }
  'network.ws.error': { id: string; message: string }
  /** Needs `remote.stream`: the same plugin on a paired host sent a message. */
  'remote.message': RemoteMessageEvent
  /** `syncBackend` hook: the vault's generation, next revision and quota. */
  'sync.getStatus': Record<string, never>
  /** `syncBackend` hook: the items changed since a revision. */
  'sync.listItems': SyncBackendListRequest
  /** `syncBackend` hook: one item with its encrypted content. */
  'sync.getItem': SyncBackendGetRequest
  /** `syncBackend` hook: writes one item if its ETag is still the expected one. */
  'sync.putItem': SyncBackendPutRequest
  /** `syncBackend` hook: deletes one item if its ETag is still the expected one, leaving a tombstone. */
  'sync.deleteItem': SyncBackendDeleteRequest
  /** `syncBackend` hook: empties the vault and raises its generation. */
  'sync.resetVault': Record<string, never>
  /** `memoryBackend` hook: probe backend health, counts, and quota (5,000 ms deadline). */
  'memory.getStatus': Record<string, never>
  /** `memoryBackend` hook: fetch bounded session-start context (1,500 ms fail-open deadline). */
  'memory.getSessionContext': MemoryBackendSessionContextRequest
  /** `memoryBackend` hook: list or semantically search memory entries for a scope. */
  'memory.list': MemoryBackendListRequest
  /** `memoryBackend` hook: read a single memory entry by ID. */
  'memory.get': MemoryBackendGetRequest
  /** `memoryBackend` hook: create a new memory entry. */
  'memory.create': MemoryBackendCreateRequest
  /** `memoryBackend` hook: update an existing memory entry by ID. */
  'memory.update': MemoryBackendUpdateRequest
  /** `memoryBackend` hook: delete an existing memory entry by ID. */
  'memory.delete': MemoryBackendDeleteRequest
  /** `quotaSource` hook: read external quota cards (10,000 ms hard deadline). */
  'quota.read': QuotaSourceReadRequest
}

export interface Attachment {
  /** What the agent reads, at most 16,000 characters. */
  text: string
  /** Shown in the thread beside the plugin's name. */
  title?: string
}

/**
 * What a listener of a hook may return, or resolve to. Up to 5 attachments and 32,000 characters of
 * them are taken from one plugin; any other event ignores what its listeners return.
 */
export interface KettuHookResults {
  'session.beforeSend': { attach?: Attachment[] } | void
  'session.permissionRequested': { deny: string } | void
  'view.data': ViewData | void
  'view.action': ViewActionResult | void
  'yuyu.page.data': PluginPageData | void
  'yuyu.page.action': PluginPageActionResult | void
  'action.run': ViewActionResult | void
  'mention.search': MentionSearchResult | void
  'mention.content': MentionContent | void
  'link.card': LinkCard | void
  'botChannel.send': BotChannelSendResult | void
  'botChannel.test': BotChannelTestResult | void
  'sync.getStatus': SyncBackendStatus
  'sync.listItems': SyncBackendListResult
  'sync.getItem': SyncBackendItem | null
  'sync.putItem': SyncBackendPutResult
  'sync.deleteItem': SyncBackendDeleteResult
  'sync.resetVault': SyncBackendResetResult
  'memory.getStatus': MemoryBackendStatusResult
  'memory.getSessionContext': MemoryBackendSessionContextResult
  'memory.list': MemoryBackendListResult
  'memory.get': MemoryBackendEntry | null
  'memory.create': MemoryBackendWriteResult
  'memory.update': MemoryBackendWriteResult
  'memory.delete': MemoryBackendDeleteResult
  'quota.read': ExternalQuotaResponse
}

/**
 * A tool the manifest declares under `tools`, which needs the `tools` permission, is a function the
 * script exports under the tool's name. It gets the arguments as one object, already checked
 * against the declared schema, and answers with the text the agent reads: a string, or any value,
 * which is sent as JSON. A throw, a crash or an answer past the time limit is an error the agent
 * reads; it never waits for ever. Agents may call it only while the plugin is on.
 *
 *     exports.lookup = async ({ query }) => `Nothing found for ${query}`
 */
export interface Kettu {
  /** Rejects with a `KettuCallError`. */
  call<N extends keyof KettuCalls>(
    name: N,
    ...args: KettuCalls[N]['args']
  ): Promise<KettuCalls[N]['result']>
  /** Returns a function that removes the listener. */
  on<N extends keyof KettuEvents>(
    name: N,
    listener: (
      payload: KettuEvents[N],
    ) => N extends keyof KettuHookResults
      ? KettuHookResults[N] | Promise<KettuHookResults[N]>
      : void,
  ): () => void
}

/** A text in one language, or one per language tag. */
export type PluginLocaleTexts = string | Record<string, string>

/** The category a plugin is listed under. */
export type PluginCategory =
  'bots' | 'notifications' | 'devtools' | 'productivity' | 'integration' | 'desktop' | (string & {})

/** Localized catalog metadata for one BCP-47 language tag (`locales` or `i18n`). */
export type PluginManifestLocaleEntry = Record<string, string> & {
  name?: string
  title?: string
  description?: string
  summary?: string
  about?: string
}

/** Localized catalog metadata keyed by BCP-47 language tag (such as `en` or `zh-CN`). */
export type PluginManifestLocales = Record<string, PluginManifestLocaleEntry>

/** Tier 3 native plugin declaration under `extensions["sh.kettu"].native`. */
export type PluginManifestNative = boolean | Record<string, unknown>

/** What a manifest may ask for under `permissions`. */
export type PluginPermission =
  | 'sessions.summary'
  | 'tools'
  | 'prompt.attach'
  | 'requests.check'
  | 'sessions.content'
  | 'requests.answer'
  | 'sessions.start'
  | 'bots.bridge'
  | 'network.custom'
  | 'kettu.connector'
  | 'remote.hosts'
  | 'remote.stream'
  | 'remote.forward'
  | 'desktop.control'
  | 'usage.read'
  | 'providers.read'
  | 'projects.add'
  | `network:${string}`

/** A setting the manifest declares. */
export interface PluginManifestSetting {
  key: string
  type: 'boolean' | 'string' | 'select' | 'secret' | 'url'
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  /** The value until the user sets one; a `secret` may not have one. */
  default?: string | boolean
  /** The choices of a `select`. */
  options?: { value: string; title: PluginLocaleTexts }[]
  /** For `string`, `url` and `secret`: the plugin waits for setup while it is empty. */
  required?: boolean
}

/** One argument of a tool, in a subset of JSON Schema. */
export interface PluginManifestToolArgument {
  type: 'string' | 'number' | 'integer' | 'boolean'
  description?: string
  enum?: string[]
  minimum?: number
  maximum?: number
}

/** A tool the manifest declares for agents. */
export interface PluginManifestTool {
  name: string
  description: string
  inputSchema?: {
    type: 'object'
    properties?: Record<string, PluginManifestToolArgument>
    required?: string[]
    additionalProperties?: false
  }
}

/** A view the manifest declares. */
export interface PluginManifestView {
  id: string
  kind: 'list' | 'detail' | 'form' | 'actions'
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  icon?: ViewIcon
  /** Opens as a tab of the side panel; not together with `page`. */
  pane?: boolean
  /** Shows on the plugin's own page; not together with `pane`. */
  page?: boolean
}

/** An action the manifest declares for Search. */
export interface PluginManifestAction {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  icon?: ViewIcon
}

/** A source the manifest declares for the composer's `@` menu. */
export interface PluginManifestMention {
  id: string
  title: PluginLocaleTexts
  icon?: ViewIcon
}

/** A kind of link the manifest declares, which replies draw with a card. */
export interface PluginManifestLink {
  id: string
  /** `https://host/path` patterns, on hosts the plugin has `network:<domain>` for. */
  patterns: string[]
  icon?: ViewIcon
}

/** A notification channel the manifest declares. */
export interface PluginManifestChannel {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
}

/** What each Bot's own bot or app needs (`botChannels[].connection`). */
export interface PluginManifestBotChannelConnection {
  /** What the platform calls it, such as "bot" or "app". */
  noun?: PluginLocaleTexts
  /** One line on how to get one, shown under the form. */
  help?: PluginLocaleTexts
  /** The credentials to enter, kept in the host's key store; no `boolean`. */
  fields: (Omit<PluginManifestSetting, 'type'> & {
    type: 'string' | 'select' | 'secret' | 'url'
  })[]
  /** Whether a sender has one id on every bot of the platform, or one per connection. */
  ownerIdentity: 'platform' | 'connection'
}

/** What a Bot channel can do (`botChannels[].capabilities`). */
export interface PluginManifestBotChannelCapabilities {
  direct?: boolean
  group?: boolean
  pairing?: boolean
  replyModes?: BotChannelReplyMode[]
  scopes?: boolean
  sharedApp?: boolean
  proactiveSend?: boolean
}

/** A Bot channel the manifest declares; needs `bots.bridge`. */
export interface PluginManifestBotChannel {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  /** A short label for cards, such as `TG`. */
  shortLabel?: string
  capabilities?: PluginManifestBotChannelCapabilities
  /** How to call a Bot there, such as `@{{handle}} ...`. */
  howToAsk?: string
  /** Present when each Bot has its own bot or app there. */
  connection?: PluginManifestBotChannelConnection
}

/** Where end-to-end encrypted sync may keep its items; needs `script`. */
export interface PluginManifestSyncBackend {
  /** A short id, such as `webdav`; Kettu knows it as `plugin:<pluginId>:<id>`. */
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
}

/** Capability flags declared by a pluggable memory backend. */
export interface PluginManifestMemoryBackendCapabilities {
  semanticSearch: boolean
  write: boolean
  update: boolean
  delete: boolean
  sessionContext: boolean
}

/** Pluggable memory storage backend declared under `extensions["sh.kettu"].memoryBackend` (requires `script`). */
export interface PluginManifestMemoryBackend {
  /** Short backend ID matching `/^[a-z][a-z0-9-]{0,39}$/`; normalized as `plugin:<pluginId>:<id>`. */
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  /** Non-empty unique subset of `['global', 'project', 'bot']`. */
  layers: MemoryBackendLayer[]
  capabilities: PluginManifestMemoryBackendCapabilities
}

/** The `extensions["sh.kettu"]` entry of `plugin.json`. */
export interface KettuPluginExtension {
  /** The version of this entry's format, always 1. */
  format: 1
  /** The Kettu versions it supports, as a semver range such as `>=0.1.50`. */
  kettu?: string
  /** Overrides the category at the top level. */
  category?: PluginCategory
  /** Optional keyword tags for catalog discovery (at most 12 tags, 32 characters each). */
  tags?: string[]
  /** Optional localized metadata overrides keyed by BCP-47 language tag. */
  locales?: PluginManifestLocales
  /** Optional Tier 3 native plugin declaration (official signed channel). */
  native?: PluginManifestNative
  /** The plugin's title by language. */
  title?: PluginLocaleTexts
  /** The plugin's description by language. */
  description?: PluginLocaleTexts
  /** The one bundled script, as a path that starts with `./`. */
  script?: string
  /** The plugin API version the script is written for, now 1. Required with `script`. */
  api?: number
  /** What the script asks for. */
  permissions?: PluginPermission[]
  /**
   * The events that wake the script: the `session.*`, `task.*` and `autofix.*` ones. Every other
   * event comes with what declares it, such as `views` or `channels`, and is not named here.
   */
  events?: (keyof KettuEvents | (string & {}))[]
  /** The settings shown on the plugin's page. */
  settings?: PluginManifestSetting[]
  /** The tools it gives agents; needs the `tools` permission. */
  tools?: PluginManifestTool[]
  /** The views it draws, in the side panel or on its page. */
  views?: PluginManifestView[]
  /** The actions Search lists. */
  actions?: PluginManifestAction[]
  /** The sources of the `@` menu; needs `prompt.attach`. */
  mentions?: PluginManifestMention[]
  /** The links it draws with a card, on hosts it has `network:` access to. */
  links?: PluginManifestLink[]
  /** The channels it takes notices on. */
  channels?: PluginManifestChannel[]
  /** The Bot channels it connects; needs `bots.bridge`. */
  botChannels?: PluginManifestBotChannel[]
  /** Where it lets sync keep its items; needs `script`. */
  syncBackend?: PluginManifestSyncBackend
  /** Pluggable memory backend declaration (requires `script`). */
  memoryBackend?: PluginManifestMemoryBackend
  /** Pluggable external quota source declaration (requires `script`). */
  quotaSource?: PluginManifestQuotaSource
}

/** Manifest declaration for `extensions["sh.kettu"].quotaSource`. */
export interface PluginManifestQuotaSource {
  /** Short stable identifier (`^[a-z][a-z0-9-]{0,39}$`). */
  id: string
  /** Localized display title shown in Usage › Plan quota and Marketplace. */
  title: PluginLocaleTexts
  /** Optional localized description. */
  description?: PluginLocaleTexts
  /** Optional minimum refresh interval in seconds (clamped by host to `[15, 3600]`). */
  minRefreshSeconds?: number
}

/** Sanitized Model Provider summary returned by `providers.list` (never contains secrets). */
export interface PluginProviderSummary {
  id: string
  name: string
  kind: 'preset' | 'custom' | 'local' | 'plugin'
  presetId: string | null
  isLocal: boolean
  endpoints: Partial<Record<'anthropic' | 'chat' | 'responses' | 'gemini', string>>
  models: string[]
}

/** Payload delivered to a `quotaSource` plugin's `quota.read` hook. */
export interface QuotaSourceReadRequest {
  reason: 'open' | 'manual' | 'poll' | 'invalidate'
  force: boolean
  now: number
}

/** One quota window inside an external quota card. */
export interface ExternalQuotaWindow {
  window: string
  label: string
  usedPercent: number | null
  resetsAt: number | null
  state: 'ok' | 'warning' | 'reached'
  observedAt: number
  amount?: { used: number; total: number; unit: string }
  models?: string[]
  extraUsage?: true
}

/** One balance entry inside an external quota card. */
export interface ExternalQuotaBalance {
  label: string
  amount: number
  currency: string
}

/** One external quota card returned by `quota.read` (schema v1). */
export interface ExternalQuotaCardInput {
  id: string
  title: string
  brand?: string | null
  tier?: string | null
  pooled?: { count: number } | null
  /**
   * Optional SHA-256 hex of `kettu:quota-account:v1\0<canonicalBrand>\0<email.toLowerCase()>`
   * computed with `kettu.call('crypto.sha256', ...)` for zero-PII N-to-1 deduplication.
   */
  accountIdentityHash?: string | null
  limits: ExternalQuotaWindow[]
  balances?: ExternalQuotaBalance[]
  state?: 'ready' | 'stale' | 'error'
  error?: string | null
  observedAt: number
  route?: {
    providerId?: string | null
    active?: boolean
  } | null
}

/** Standard v1 response returned by `quota.read` hooks and HTTP `GET /v1/kettu/quotas`. */
export interface ExternalQuotaResponse {
  version: 1
  nextRefreshSeconds?: number
  cards: ExternalQuotaCardInput[]
}

/** The `extensions["com.anzhiyu.yuyucode"]` entry, for what upstream Kettu does not have. */
export interface YuyuPluginExtension {
  /**
   * The Yuyu Code versions it supports, as a semver range such as `>=0.2.2`. An app before 0.2.2
   * passes over it.
   */
  app?: string
}

/** A whole `plugin.json`, in the Agent Plugins format. */
export interface PluginManifest {
  $schema:
    | 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
    | 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json'
    | (string & {})
  name: string
  displayName?: string
  version?: string
  description?: string
  author?: {
    name?: string
    email?: string
    url?: string
  }
  homepage?: string
  repository?: string
  license?: string
  keywords?: string[]
  /** The category the plugin is listed under. */
  category?: PluginCategory
  /** Optional localized metadata keyed by BCP-47 language tag. */
  locales?: PluginManifestLocales
  /** Optional localized metadata alias keyed by BCP-47 language tag. */
  i18n?: PluginManifestLocales
  extensions?: {
    'sh.kettu'?: KettuPluginExtension
    'com.anzhiyu.yuyucode'?: YuyuPluginExtension
    [namespace: string]: unknown
  }
}

declare global {
  /** The plugin's own log; each line goes to Kettu's log under the plugin's name. */
  const console: Readonly<
    Record<'log' | 'info' | 'warn' | 'error' | 'debug', (...args: unknown[]) => void>
  >
  const kettu: Kettu
  /** The CommonJS module object, whose `exports` hold the tools' functions. */
  const module: { exports: Record<string, unknown> }
  /** Short for `module.exports`. */
  const exports: Record<string, unknown>
  function setTimeout<Args extends unknown[]>(
    callback: (...args: Args) => void,
    ms?: number,
    ...args: Args
  ): number
  function clearTimeout(id: number): void
}
