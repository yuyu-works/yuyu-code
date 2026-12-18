// The stable types of plugin API version 1, as plugins were written against them. `check.ts`
// compares them with `../index.d.ts`, so a change there that would break such a plugin does not
// compile. Only add here: what becomes stable, as the contract lists it. Never change or remove.

/** The host may send more of these later, which a plugin is told to expect. */
type Open = string & {}

export type SessionState =
  | 'starting'
  | 'auth_required'
  | 'ready'
  | 'running'
  | 'awaiting_permission'
  | 'failed'
  | 'closed'
  | Open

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
  | Open

export interface SessionInfo {
  id: string
  title: string | null
  project: string
  agent: string
  state: SessionState
  doing: SessionPhase | null
  parentId: string | null
  createdAt: number
  updatedAt: number
  archived: boolean
}

export interface FetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface FetchResponse {
  status: number
  headers: Record<string, string>
  body: string
}

export interface DownloadInit {
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface DownloadedFile {
  handle: string
  size: number
}

export interface DownloadResponse {
  status: number
  headers: Record<string, string>
  file: DownloadedFile | null
  body: string
}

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

export interface BotChannelConnectionRef {
  id: string
  botId: string
  botName: string
  botHandle: string
}

export interface BotChannelIdentity {
  id: string
  label: string
}

export type PluginLocale = 'en' | 'zh-CN' | (string & {})

export interface BotInboundInput {
  channel: string
  connection?: string
  dedupId: string
  chatId: string
  threadId?: string | null
  messageId?: string | null
  senderId: string
  senderLabel: string
  isDirect: boolean
  text?: string
  chatTitle?: string | null
  quoted?: { authorLabel: string; text: string } | null
  files?: BotInboundFile[]
  botHandle?: string | null
  externalUrl?: string | null
  deliveryId?: string | null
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

export interface BotChannelTestResult {
  ok: boolean
  identity?: BotChannelIdentity
  label?: string
  error?: string
  conflict?: boolean
}

export interface SyncBackendStatus {
  generation: number
  nextRevision: number
  itemCount: number
  usedBytes: number
  quotaBytes: number | null
}

export interface SyncBackendListRequest {
  sinceRevision: number
  limit?: number
}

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

export interface SyncBackendListResult {
  generation: number
  latestRevision: number
  hasMore: boolean
  items: SyncBackendListItem[]
}

export interface SyncBackendGetRequest {
  domain: string
  itemId: string
}

export interface SyncBackendItem extends SyncBackendListItem {
  ciphertextBase64: string
}

export interface SyncBackendPutRequest {
  domain: string
  itemId: string
  generation: number
  expectedEtag: string | null
  schemaVersion: number
  ciphertextBase64: string
  deviceId?: string
}

export type SyncBackendPutResult =
  | { ok: true; revision: number; etag: string; sizeBytes: number; updatedAt: number }
  | { ok: false; conflict: true; currentEtag: string; currentRevision: number }

export interface SyncBackendDeleteRequest {
  domain: string
  itemId: string
  generation: number
  expectedEtag: string | null
  deviceId?: string
}

export type SyncBackendDeleteResult =
  | { ok: true; revision: number; etag: string; tombstoneExpiresAt: number }
  | { ok: false; conflict: true; currentEtag: string; currentRevision: number }

export interface SyncBackendResetResult {
  generation: number
  nextRevision: number
  updatedAt: number
}

export interface CryptoSha256Input {
  data: string
  encoding?: 'utf8' | 'base64'
}

export interface CryptoHmacSha256Input {
  key: string
  keyEncoding?: 'utf8' | 'base64' | 'hex'
  data: string
  dataEncoding?: 'utf8' | 'base64'
}

export interface CryptoDigestResult {
  hex: string
  base64: string
}

export type Base64EncodeInput =
  | {
      data: string
      bytes?: undefined
      urlSafe?: boolean
    }
  | {
      bytes: number[]
      data?: undefined
      urlSafe?: boolean
    }

export interface Base64EncodeResult {
  base64: string
  byteLength: number
}

export interface Base64DecodeInput {
  data: string
  output?: 'utf8' | 'bytes'
}

export interface Base64DecodeResult {
  text?: string
  bytes?: number[]
  byteLength: number
}

export interface KettuCalls {
  'api.version': { args: []; result: number }
  'app.locale': { args: []; result: PluginLocale }
  'app.colorMode': { args: []; result: 'light' | 'dark' | null }
  'settings.get': { args: [key: string]; result: string | boolean }
  'settings.secret': { args: [key: string]; result: string | null }
  'random.bytes': { args: [length: number]; result: string }
  'crypto.sha256': { args: [input: CryptoSha256Input]; result: CryptoDigestResult }
  'crypto.hmacSha256': { args: [input: CryptoHmacSha256Input]; result: CryptoDigestResult }
  'encoding.base64Encode': { args: [input: Base64EncodeInput]; result: Base64EncodeResult }
  'encoding.base64Decode': { args: [input: Base64DecodeInput]; result: Base64DecodeResult }
  'status.set': { args: [text: string | null]; result: null }
  'storage.get': { args: [key: string]; result: unknown }
  'storage.set': { args: [key: string, value: unknown]; result: null }
  'storage.delete': { args: [key: string]; result: null }
  'storage.keys': { args: []; result: string[] }
  'network.fetch': { args: [url: string, init?: FetchInit]; result: FetchResponse }
  'network.download': { args: [url: string, init?: DownloadInit]; result: DownloadResponse }
  'sessions.list': {
    args: [options?: { project?: string; includeArchived?: boolean; limit?: number }]
    result: { sessions: SessionInfo[] }
  }
  'requests.answer': {
    args: [options: { request: string; decision: 'allow_once' | 'deny'; from?: string }]
    result: { request: string; decision: 'allow_once' | 'deny' }
  }
  'network.ws.open': {
    args: [options: { url: string; headers?: Record<string, string>; protocols?: string[] }]
    result: { id: string }
  }
  'network.ws.send': {
    args: [options: { id: string; data: string; encoding?: 'text' | 'base64' }]
    result: null
  }
  'network.ws.close': {
    args: [options: { id: string; code?: number; reason?: string }]
    result: null
  }
  'bots.list': {
    args: [options: { channel: string; connection?: string }]
    result: { bots: BotChannelBotSummary[]; defaultBotId: string | null }
  }
  'bots.inbound': {
    args: [message: BotInboundInput]
    result: BotInboundResult
  }
  'bots.channelStatus': {
    args: [
      options: {
        channel: string
        connection?: string
        state: BotChannelConnectionState
        detail?: string | null
        identity?: BotChannelIdentity
        conflict?: boolean
      },
    ]
    result: null
  }
  'bots.credentials': {
    args: [options: { channel: string; connection: string }]
    result: Record<string, string>
  }
}

export type NoticeKind = 'permission' | 'turnEnded' | 'error' | 'routines' | 'planLimits' | Open

export interface ChannelNotice {
  channel: string
  kind: NoticeKind
  title: string
  text?: string
  request?: {
    id: string
    tool: string
    kind: ToolKind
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

export interface ViewRequest {
  view: string
  params: Record<string, string>
  locale: PluginLocale
}

export interface ViewActionRequest extends ViewRequest {
  action: string
  row?: string
  values?: Record<string, string | boolean>
}

export interface ActionRunRequest {
  action: string
  locale: PluginLocale
}

export interface ViewAction {
  id: string
  label: string
  icon?: ViewIcon
  description?: string
  primary?: boolean
  destructive?: boolean
  confirm?: string
  disabled?: boolean
  open?: { view: string; params?: Record<string, string> }
}

export interface ViewBadge {
  text: string
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
}

interface ViewCommon {
  scope?: string[]
  actions?: ViewAction[]
}

export interface ViewRow {
  id: string
  title: string
  subtitle?: string
  mono?: boolean
  icon?: ViewIcon
  badges?: ViewBadge[]
  end?: string
  actions?: ViewAction[]
}

export interface ListViewData extends ViewCommon {
  rows: ViewRow[]
  empty?: { title: string; description?: string }
}

export interface DetailViewData extends ViewCommon {
  title?: string
  subtitle?: string
  icon?: ViewIcon
  badges?: ViewBadge[]
  fields?: { label: string; value: string; mono?: boolean }[]
  body?: string
}

interface FormFieldBase {
  key: string
  label: string
  description?: string
}

export type FormField =
  | (FormFieldBase & { type: 'switch'; value?: boolean })
  | (FormFieldBase & {
      type: 'choice'
      options: { value: string; label: string }[]
      value?: string
    })
  | (FormFieldBase & {
      type: 'text'
      value?: string
      placeholder?: string
      maxLength?: number
      required?: boolean
    })

export interface FormViewData extends ViewCommon {
  fields: FormField[]
  submit: ViewAction
}

export interface ActionsViewData extends ViewCommon {
  text?: string
  actions: ViewAction[]
}

export type ViewData = ListViewData | DetailViewData | FormViewData | ActionsViewData

export interface ViewActionResult {
  notice?: string
  error?: string
  open?: { view: string; params?: Record<string, string> }
}

export interface MentionSearchRequest {
  source: string
  query: string
  locale: PluginLocale
}

export interface MentionContentRequest {
  source: string
  item: string
  locale: PluginLocale
}

export interface LinkCardRequest {
  link: string
  url: string
  match: Record<string, string>
  locale: PluginLocale
}

export interface MentionItem {
  id: string
  title: string
  subtitle?: string
  end?: string
  icon?: ViewIcon
  word?: string
}

export interface MentionSearchResult {
  items: MentionItem[]
}

export interface MentionContent {
  text: string
  title?: string
}

export type LinkCardTemplate = 'summary' | 'grid' | 'media-row' | 'media-banner' | 'reference'

export interface LinkCardField {
  label: string
  value: string
  mono?: boolean
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
}

export interface LinkCardMedia {
  src: string
  alt?: string
}

export interface LinkCardFooter {
  text: string
  secondary?: string
  image?: string
  tag?: string
}

export interface LinkCard {
  template?: LinkCardTemplate
  label?: string
  end?: string
  title: string
  subtitle?: string
  icon?: ViewIcon
  badges?: LinkCardBadge[]
  fields?: LinkCardField[]
  body?: string
  media?: LinkCardMedia
  footer?: LinkCardFooter
}

export type LinkCardBadge = ViewBadge

export type StopReason =
  'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | Open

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
  | Open

export interface KettuEvents {
  'app.locale': { locale: PluginLocale }
  'app.colorMode': { colorMode: 'light' | 'dark' }
  'settings.changed': { key: string; secret: boolean; value: string | boolean | null }
  'session.started': { session: SessionInfo }
  'session.beforeSend': {
    sessionId: string
    session?: SessionInfo
    text?: string
  }
  'session.permissionRequested': {
    sessionId: string
    session?: SessionInfo
    request: {
      tool: string
      kind: ToolKind
      command: string | null
      paths: string[]
    }
  }
  'session.toolFinished': {
    session: SessionInfo
    kind: ToolKind
    status: 'completed' | 'failed'
    title?: string
  }
  'session.turnEnded': {
    session: SessionInfo
    outcome: StopReason | 'error'
    durationMs: number
  }
  'session.needsUser': { session: SessionInfo; reason: 'permission' | 'error' }
  'channel.notice': ChannelNotice
  'view.data': ViewRequest
  'view.action': ViewActionRequest
  'action.run': ActionRunRequest
  'mention.search': MentionSearchRequest
  'mention.content': MentionContentRequest
  'link.card': LinkCardRequest
  'botChannel.start': { channel: string; connection?: BotChannelConnectionRef }
  'botChannel.stop': { channel: string; connection?: string }
  'botChannel.reply': BotChannelReplyEvent
  'botChannel.test': { channel: string; connection?: BotChannelConnectionRef; draft?: boolean }
  'network.ws.open': { id: string }
  'network.ws.message': { id: string; data: string; encoding: 'text' | 'base64' }
  'network.ws.close': { id: string; code: number; reason: string }
  'network.ws.error': { id: string; message: string }
  'sync.getStatus': Record<string, never>
  'sync.listItems': SyncBackendListRequest
  'sync.getItem': SyncBackendGetRequest
  'sync.putItem': SyncBackendPutRequest
  'sync.deleteItem': SyncBackendDeleteRequest
  'sync.resetVault': Record<string, never>
}

export interface Attachment {
  text: string
  title?: string
}

export interface KettuHookResults {
  'session.beforeSend': { attach?: Attachment[] } | void
  'session.permissionRequested': { deny: string } | void
  'view.data': ViewData | void
  'view.action': ViewActionResult | void
  'action.run': ViewActionResult | void
  'mention.search': MentionSearchResult | void
  'mention.content': MentionContent | void
  'link.card': LinkCard | void
  'botChannel.test': BotChannelTestResult | void
  'sync.getStatus': SyncBackendStatus
  'sync.listItems': SyncBackendListResult
  'sync.getItem': SyncBackendItem | null
  'sync.putItem': SyncBackendPutResult
  'sync.deleteItem': SyncBackendDeleteResult
  'sync.resetVault': SyncBackendResetResult
}

export type PluginLocaleTexts = string | Record<string, string>

export type PluginCategory =
  'bots' | 'notifications' | 'devtools' | 'productivity' | 'integration' | 'desktop' | (string & {})

export type PluginManifestLocaleEntry = Record<string, string> & {
  name?: string
  title?: string
  description?: string
  summary?: string
  about?: string
}

export type PluginManifestLocales = Record<string, PluginManifestLocaleEntry>

export type PluginPermission =
  | 'sessions.summary'
  | 'tools'
  | 'prompt.attach'
  | 'requests.check'
  | 'sessions.content'
  | 'requests.answer'
  | 'bots.bridge'
  | 'network.custom'
  | `network:${string}`

export interface PluginManifestSetting {
  key: string
  type: 'boolean' | 'string' | 'select' | 'secret' | 'url'
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  default?: string | boolean
  options?: { value: string; title: PluginLocaleTexts }[]
  required?: boolean
}

export interface PluginManifestToolArgument {
  type: 'string' | 'number' | 'integer' | 'boolean'
  description?: string
  enum?: string[]
  minimum?: number
  maximum?: number
}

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

export interface PluginManifestView {
  id: string
  kind: 'list' | 'detail' | 'form' | 'actions'
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  icon?: ViewIcon
  pane?: boolean
  page?: boolean
}

export interface PluginManifestAction {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  icon?: ViewIcon
}

export interface PluginManifestMention {
  id: string
  title: PluginLocaleTexts
  icon?: ViewIcon
}

export interface PluginManifestLink {
  id: string
  patterns: string[]
  icon?: ViewIcon
}

export interface PluginManifestChannel {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
}

export interface PluginManifestBotChannelConnection {
  noun?: PluginLocaleTexts
  help?: PluginLocaleTexts
  fields: (Omit<PluginManifestSetting, 'type'> & {
    type: 'string' | 'select' | 'secret' | 'url'
  })[]
  ownerIdentity: 'platform' | 'connection'
}

export interface PluginManifestBotChannelCapabilities {
  direct?: boolean
  group?: boolean
  pairing?: boolean
  replyModes?: BotChannelReplyMode[]
  scopes?: boolean
  sharedApp?: boolean
}

export interface PluginManifestBotChannel {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
  shortLabel?: string
  capabilities?: PluginManifestBotChannelCapabilities
  howToAsk?: string
  connection?: PluginManifestBotChannelConnection
}

export interface PluginManifestSyncBackend {
  id: string
  title: PluginLocaleTexts
  description?: PluginLocaleTexts
}

export interface KettuPluginExtension {
  format: 1
  kettu?: string
  category?: PluginCategory
  tags?: string[]
  locales?: PluginManifestLocales
  title?: PluginLocaleTexts
  description?: PluginLocaleTexts
  script?: string
  api?: number
  permissions?: PluginPermission[]
  events?: (keyof KettuEvents | (string & {}))[]
  settings?: PluginManifestSetting[]
  tools?: PluginManifestTool[]
  views?: PluginManifestView[]
  actions?: PluginManifestAction[]
  mentions?: PluginManifestMention[]
  links?: PluginManifestLink[]
  channels?: PluginManifestChannel[]
  botChannels?: PluginManifestBotChannel[]
  syncBackend?: PluginManifestSyncBackend
}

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
  category?: PluginCategory
  locales?: PluginManifestLocales
  i18n?: PluginManifestLocales
  extensions?: {
    'sh.kettu'?: KettuPluginExtension
    [namespace: string]: unknown
  }
}
