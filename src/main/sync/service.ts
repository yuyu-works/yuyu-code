// 主进程配置 E2EE 云同步编排服务：
// 负责挂载与管理 ConfigSyncManager 生命周期、账号/Pro 档位联动、同步偏好持久化、
// 恢复码导出与恢复、基于 Noise 数据面的 6 位安全码主密钥转交、可执行资产门禁、
// 并发冲突处理、本地回滚快照及状态实时广播。

import { createHash, randomBytes } from 'node:crypto'
import { access, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AccountStatus } from '@shared/account'
import { CLOUD_SYNC } from '@shared/yuyu/features'
import { ACCOUNT_URL, normalizeClientName, type AccountClient } from '@shared/account-api'
import { DEFAULT_BOT_LIMITS } from '@shared/bots'
import {
  CONFIG_SYNC_CORE_DOMAINS,
  CONFIG_SYNC_OPTIONAL_KEYS,
  isOwnRelaySyncBackendId,
  OFFICIAL_SYNC_BACKEND_ID,
  SYNC_MASTER_KEY_EXISTS_MESSAGE as MASTER_KEY_EXISTS_MESSAGE,
  OWN_RELAY_SYNC_BACKEND_ID,
  ownRelaySyncBackendId,
  parseOwnRelaySyncBackendId,
  SYNC_MAX_BACKUPS,
  syncErrorText,
  type ConfigSyncBackendOption,
  type ConfigSyncBotTakeoverFallback,
  type ConfigSyncConflictItem,
  type ConfigSyncCoreDomain,
  type ConfigSyncDomain,
  type ConfigSyncDomainKey,
  type ConfigSyncKeyHandoffRequest,
  type ConfigSyncOnlinePeer,
  type ConfigSyncPlanKind,
  type ConfigSyncRecoveryCodeResult,
  type ConfigSyncResolveConflictInput,
  type ConfigSyncResolveGateInput,
  type ConfigSyncState,
  type ConfigSyncTakeoverBotResult,
  type SyncBackendUnavailableReason,
  type SyncConfirmKind,
  type SyncConflictCopy,
  type SyncOptionalDomains,
  type SyncPeerChangeNotification,
  type SyncPeerNotifier,
  type SyncStateKind,
  type SyncStorageBackend,
} from '@shared/config-sync'
import { SYNC_FEATURE } from '@shared/remote/relay'
import type { OwnRelayConfig } from '@shared/settings'
import type {
  RemoteSyncHandoffConfirmPrompt,
  RemoteSyncHandoffResult,
  RemoteSyncPeerNotificationWire,
} from '@shared/host-control'
import { USER_COMMANDS_DIR } from '../../agent-host/commands/service'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import { computeHandoffSasCode } from '../../remote-host/sync-relay'
import { t } from '../i18n'
import { readJsonFile, UnreadFileError, writeFileAtomic, type JsonReadResult } from '../json-file'
import { forgetUnread, noteUnread } from '../unread-files'
import type { IdentityCipher } from '../remote-identity'
import { AutoSync, type AutoSyncEnvironment, type AutoSyncOutcome } from './auto-sync'
import {
  SyncBackendError,
  type SyncBackendErrorCode,
  syncErrorKind,
  YuyuCloudSyncBackend,
} from './cloud-backend'
import { conflictChoiceId, skillChoiceId } from './conflict-copy'
import {
  encodeRecoveryCode,
  masterKeyFingerprint,
  SafeStorageSyncKeyStore,
  SyncCryptoError,
  type SyncCryptoErrorCode,
  type SyncKeyStore,
} from './crypto'
import {
  ConfigSyncManager,
  SyncRollbackError,
  type LocalSyncAdapter,
  type SyncRunOptions,
  type SyncRunResult,
} from './manager'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import type { DesktopBotSyncContext } from './local-adapter'
import { syncItemTitle, type LocalBotOwnerIdentity } from './provider'
import { conflictPreview, groupConflicts, providerPairOf, providerPreview } from './provider-pairs'
import { RestoreStopped } from './retry-backup'
import { SnapshotRetries } from './snapshot-retries'
import { differingHostKeys } from './ssh-bookmarks'

import {
  CONFIG_FILE_MODE,
  mergeConfigEdit,
  loadSyncConfigFile,
  writeSyncConfigFile,
  type PersistedSyncConfig,
  type SyncConfigLoadResult,
} from './config-file'
import { createLogger } from '../log'
const defaultLog = createLogger('config-sync')
const OFFICIAL_BACKEND_ID = OFFICIAL_SYNC_BACKEND_ID
const FREE_DEFAULT_QUOTA_BYTES = 1 * 1024 * 1024 * 1024
const PRO_DEFAULT_QUOTA_BYTES = 20 * 1024 * 1024 * 1024
const HANDOFF_TTL_MS = 60_000
const DEVICE_NAMES_TTL_MS = 5 * 60_000
/** Errors that trying again cannot end, so automatic sync stops until something changes. */
const AUTO_SYNC_STOPS: ReadonlySet<string> = new Set([
  'sync_disabled',
  'vault_erased',
  'unauthorized',
])
const LOCAL_ACCOUNT_FALLBACK = '__local__'

/** Self-hosted relay zero-knowledge sync backend configuration (strictly isolated to its own key). */
export interface OwnRelaySyncConfig {
  /** Self-hosted relay entry ID (for `'own-relay:<id>'` multi-relay binding). */
  id?: string
  /** Optional display name shown in backend selectors. */
  name?: string | null
  url: string
  pin: string | null
  supportsSync: boolean
  /** Structured reason when `supportsSync === false`. */
  unavailableReason?: SyncBackendUnavailableReason
  getAccessKey: () => Promise<string | null>
  fetch?: typeof fetch
}

/** Builds sync backend configs for all enabled self-hosted relays in priority order. */
export function resolveOwnRelaySyncConfigs(input: {
  ownRelays: readonly OwnRelayConfig[]
  accessKeys: Readonly<Record<string, string>>
  featuresFor: (relay: OwnRelayConfig) => readonly string[] | null
  createFetch?: (pin: string | null) => typeof fetch
}): OwnRelaySyncConfig[] {
  const out: OwnRelaySyncConfig[] = []
  for (const entry of input.ownRelays) {
    if (!entry.enabled || !entry.url.trim()) continue
    const key = input.accessKeys[entry.id] ?? null
    const base = resolveOwnRelaySyncConfig({
      ownRelayEnabled: true,
      ownRelay: { url: entry.url, pin: entry.pin },
      accessKey: key,
      features: input.featuresFor(entry),
      ...(input.createFetch ? { createFetch: input.createFetch } : {}),
    })
    if (base) {
      out.push({ ...base, id: entry.id, name: entry.name })
    }
  }
  return out
}

/** 根据当前自建中继设置、访问密钥与能力缓存构造同步后端配置（未启用时返回 null；启用但暂不可用时保留禁用态原因）。 */
export function resolveOwnRelaySyncConfig(input: {
  ownRelayEnabled: boolean
  ownRelay: { url: string; pin: string | null } | null
  accessKey: string | null
  features: readonly string[] | null
  createFetch?: (pin: string | null) => typeof fetch
}): OwnRelaySyncConfig | null {
  const url = input.ownRelay?.url.trim() ?? ''
  if (!input.ownRelayEnabled || !url) return null
  const pin = input.ownRelay?.pin ?? null
  const fetchImpl = input.createFetch ? input.createFetch(pin) : undefined

  if (!input.accessKey) {
    return {
      url,
      pin,
      supportsSync: false,
      unavailableReason: 'missing_access_key',
      getAccessKey: async () => null,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }
  }
  if (input.features === null) {
    return {
      url,
      pin,
      supportsSync: false,
      unavailableReason: 'probe_failed',
      getAccessKey: async () => input.accessKey,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }
  }
  if (!input.features.includes(SYNC_FEATURE)) {
    return {
      url,
      pin,
      supportsSync: false,
      unavailableReason: 'sync_unsupported',
      getAccessKey: async () => input.accessKey,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }
  }
  return {
    url,
    pin,
    supportsSync: true,
    getAccessKey: async () => input.accessKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  }
}

function normalizeSyncEndpointUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.protocol}//${parsed.host}${pathname}${parsed.search}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

function unavailableBackendErrorMessage(option: ConfigSyncBackendOption): string {
  switch (option.unavailableReason) {
    case 'missing_access_key':
      return 'Self-hosted relay sync backend requires an access key'
    case 'sync_unsupported':
      return 'Self-hosted relay does not advertise sync support'
    case 'probe_failed':
      return 'Could not reach self-hosted relay to verify sync support'
    default:
      return `Sync storage backend "${option.id}" is currently unavailable`
  }
}

/** `ConfigSyncService` 的可注入外部依赖（便于主进程挂载与隔离单测）。 */
export interface ConfigSyncServiceDeps {
  userDataPath: string
  /** 当前设备的稳定标识（用于写入同步记录与密钥交接信封）。 */
  getDeviceId: () => string
  /** 当前设备的友好显示名（用于冲突双栏对比中的本机名称）。 */
  getDeviceName: () => string
  getAccountClients?: () => Promise<AccountClient[]>
  /** Optional paired host ID derived from this computer's remote-host public key. */
  getHostId?: () => Promise<string | null> | string | null
  /** 返回当前账号登录态。 */
  getAccountStatus: () => AccountStatus
  /** 是否开启 Kettu 云服务（false 表示本地模式）。 */
  isCloudEnabled: () => boolean
  /**
   * An access token of the account signed in now, or null without one. `refused` is a token the
   * service just rejected.
   */
  getAccessToken: (refused?: string) => Promise<string | null>
  /** 账号服务基地址（默认 `https://www.kettu.sh`）。 */
  accountBaseUrl?: string
  /** Why the official backend cannot be used in this run; absent when it can. */
  officialUnavailable?: string
  /** 桌面端安全钥匙串加密器（未注入自定义 `keyStore` 时必填）。 */
  identityCipher?: IdentityCipher
  /** 可选自定义密钥存储（用于测试注入内存存储）。 */
  keyStore?: SyncKeyStore
  /** 本机工作区同步读写适配器。 */
  adapter: LocalSyncAdapter & {
    setBotSyncContext?: (context: DesktopBotSyncContext) => void
  }
  /**
   * Makes another backend, for tests and storage plugins. The token getter it receives serves
   * `accountId` only and throws once another account is signed in.
   */
  createBackend?: (
    backendId: string,
    accountId: string,
    getAccessToken: (refused?: string) => Promise<string | null>,
  ) => SyncStorageBackend
  /** 可选：列出已安装的第三方同步后端插件选项。 */
  listPluginBackends?: () => ConfigSyncBackendOption[]
  /** Legacy single enabled self-hosted relay sync config callback. */
  getOwnRelaySyncConfig?: () => OwnRelaySyncConfig | null
  /** Lists all enabled self-hosted relay sync configs (each bound to `'own-relay:<id>'`). */
  listOwnRelaySyncConfigs?: () => OwnRelaySyncConfig[]
  /** On-demand capability re-probe for enabled self-hosted relays. */
  ensureOwnRelaySyncCapabilities?: () => Promise<void>
  /** 可选：列出当前在线、可发起 Noise 密钥转交的已配对主机。 */
  listOnlinePeers?: () => ConfigSyncOnlinePeer[]
  /** 可选：将本机变更经 remote-host 热推给在线配对主机。 */
  sendPeerNotification?: (notification: RemoteSyncPeerNotificationWire) => boolean
  /** 可选：经 remote-host 向目标在线主机发起 Noise 密钥交接拉取请求。 */
  requestRemoteKeyHandoff?: (params: {
    hostId: string
    accountId: string
    targetDeviceId: string
    nonce: string
    ttlMs?: number
  }) => Promise<RemoteSyncHandoffResult>
  /** 可选：回传源主机主人的入站密钥交接审批结果。 */
  answerRemoteKeyHandoffConfirm?: (
    confirmId: number,
    approved: boolean,
    masterKeyBase64?: string,
  ) => boolean
  /** 可选：注入 fetch（用于官方云后端）。 */
  fetch?: typeof fetch
  now?: () => number
  log?: {
    info(message: string): void
    warn(message: string): void
    error(message: string, error?: unknown): void
  }
}

// Separate from config so a failed or concurrent preference write cannot lift the block.
type VaultReset =
  | { phase: 'paused' }
  | { phase: 'requested'; generation: number; backend: string }
  | { phase: 'erased' }
  | { phase: 'unknown' }

type ResetTask = Promise<'unchanged' | 'left' | void>

/** What a file says once it was read; one that is there but does not read throws. */
type SyncFileRead = Exclude<JsonReadResult, { kind: 'failed' }>

async function readReset(
  dir: string,
  pausePaths: readonly string[],
  readFile: (path: string) => Promise<SyncFileRead>,
): Promise<VaultReset | null> {
  const read = await readFile(join(dir, 'reset.json'))
  if (read.kind === 'missing') {
    // A pause alone cannot authorize a request, a remote check or key deletion.
    for (const path of pausePaths) {
      try {
        await access(path)
        return { phase: 'paused' }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { phase: 'paused' }
      }
    }
    return null
  }
  const value = read.kind === 'ok' ? (read.value as VaultReset | null) : null
  if (value?.phase === 'erased') return value
  if (
    value?.phase === 'requested' &&
    Number.isSafeInteger(value.generation) &&
    value.generation > 0 &&
    typeof value.backend === 'string'
  )
    return value
  // An unreadable marker cannot authorize either a sync or a key deletion.
  return { phase: 'unknown' }
}

/** What sync keeps for one account; another account signing in never sees it. */
interface AccountSync {
  readonly accountId: string
  readonly dir: string
  config: PersistedSyncConfig
  storedConfig: PersistedSyncConfig
  queuedConfig?: PersistedSyncConfig
  configNotice: string | null
  configBlocked: boolean
  reset: VaultReset | null
  pendingResetId?: string
  setupVault?: { backend: string; generation: number }
  resetTask?: ResetTask
  keyEpoch: number
  /** The user turned sync on while the content here belongs to another account. */
  confirmRequested: boolean
  lastError: string | null
  /** The last sync was unauthorized only for want of an access token, as without the network. */
  isOffline?: boolean
  lastVaultGeneration: number
  syncing: boolean
  deviceNames?: Map<string, string>
  deviceNamesExpireAt?: number
  deviceNameLookup?: Promise<void>
  handoff: ConfigSyncKeyHandoffRequest | null
}

interface PendingIncomingConfirm {
  requestId: string
  confirmId: number
  accountId: string
  timer: ReturnType<typeof setTimeout>
}

/** 判定账号在配置云同步中的档位（Pro / Free / SignedOut）。 */
export function resolveConfigSyncPlan(
  accountStatus: AccountStatus,
  cloudEnabled: boolean,
): ConfigSyncPlanKind {
  if (!cloudEnabled || accountStatus.state !== 'signed-in') return 'signedOut'
  const planId = accountStatus.plan?.id.toLowerCase() ?? ''
  const sub = accountStatus.subscription.toLowerCase()
  if (
    planId.includes('pro') ||
    planId.includes('team') ||
    planId.includes('enterprise') ||
    sub === 'active' ||
    sub === 'trialing' ||
    sub === 'pro' ||
    (accountStatus.plan?.storageBytes ?? 0) >= 10 * 1024 * 1024 * 1024
  ) {
    return 'pro'
  }
  return 'free'
}

function enabledDomainsFromConfig(config: PersistedSyncConfig): ConfigSyncDomain[] {
  const out: ConfigSyncDomain[] = []
  for (const domain of CONFIG_SYNC_CORE_DOMAINS) {
    if (config.coreDomains[domain]) out.push(domain)
  }
  if (CONFIG_SYNC_OPTIONAL_KEYS.some((key) => config.optionalDomains[key])) {
    out.push('optional')
  }
  return out
}

/** The name of an item, the title of a memory, or the alias of an SSH server. */
function nameIn(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined
  const { kind, name, title, alias } = value as Record<string, unknown>
  return name ?? title ?? (kind === 'ssh_bookmark' ? alias : undefined)
}

function hostKeysOf(conflict: SyncConflictCopy): Pick<ConfigSyncConflictItem, 'hostKeys'> {
  const keys = differingHostKeys(conflict.localValue, conflict.remoteValue)
  if (!keys) return {}
  return { hostKeys: { local: keys.local.fingerprint, remote: keys.remote.fingerprint } }
}

function conflictTitleOf(
  conflict: Pick<SyncConflictCopy, 'domain' | 'itemId' | 'localValue' | 'remoteValue'>,
): string {
  const candidate = nameIn(conflict.localValue) ?? nameIn(conflict.remoteValue)
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    if (conflict.domain === 'commands-roles') {
      return conflict.itemId.startsWith('command:') ? `/${candidate}.md` : `${candidate}.md`
    }
    return candidate
  }
  return conflict.itemId
}

/** What automatic sync does after a sync that ended this way. */
function outcomeOf(
  { status, needsUser }: SyncRunResult,
  errorCode?: string | null,
): AutoSyncOutcome {
  if (status === 'ok') return 'ok'
  if (status === 'disabled') return 'skipped'
  if (errorCode === 'network') return 'retry'
  return status === 'error' && !needsUser ? 'trouble' : 'blocked'
}

export type ConfigSyncServiceErrorCode =
  | 'reset_cleanup_pending'
  | 'reset_unconfirmed'
  | 'reset_not_applied'
  | 'reset_record_failed'
  | 'reset_leave_failed'
  | 'master_key_exists'
  | 'account_confirm'
  | 'account_changed'
  | 'vault_has_key'
  | 'recovery_code_mismatch'
  | 'sync_retry_unavailable'
  | 'sync_retry_save_failed'
  | SyncRollbackError['code']
  | SyncBackendErrorCode
  | SyncCryptoErrorCode

export class ConfigSyncServiceError extends Error {
  readonly code: ConfigSyncServiceErrorCode

  constructor(code: ConfigSyncServiceErrorCode, message: string) {
    super(syncErrorText(code, message))
    this.name = 'ConfigSyncServiceError'
    this.code = code
  }
}

function resetRecordError(): ConfigSyncServiceError {
  return new ConfigSyncServiceError(
    'reset_record_failed',
    'Could not save the reset request on this computer. The cloud copy was not erased. Free up disk space or check the data folder permissions, then confirm the reset again.',
  )
}

function resetError(acct: AccountSync): ConfigSyncServiceError {
  if (acct.reset?.phase === 'paused') return resetRecordError()
  return acct.reset?.phase === 'erased'
    ? new ConfigSyncServiceError(
        'reset_cleanup_pending',
        'The cloud copy was erased. Sync is off until this computer finishes cleanup. Restart the app to retry.',
      )
    : new ConfigSyncServiceError(
        'reset_unconfirmed',
        'The cloud reset has not been confirmed. Sync is paused. Restart the app to check again.',
      )
}

const ACCOUNT_CONFIRM_MESSAGE =
  'The content on this computer was last synced with another account. Confirm merging it first.'

const VAULT_HAS_KEY_MESSAGE =
  'The cloud already holds synced content. Enter its recovery code, take the key over from another computer, or reset the cloud content.'

/** An error of something the user started, with a code the interface can say it by. */
function withErrorCode(error: unknown): unknown {
  if (!(error instanceof SyncBackendError) && !(error instanceof SyncCryptoError)) return error
  if (error.code === 'key_mismatch') {
    return new ConfigSyncServiceError(
      'recovery_code_mismatch',
      'This key does not open the synced content in the cloud',
    )
  }
  return new ConfigSyncServiceError(error.code, error.message)
}

function rethrowWithCode(error: unknown): never {
  throw withErrorCode(error)
}

/** Leaves out the message, which may quote what was read, before the timing layer logs it. */
function rethrowForLog(error: unknown): never {
  throw new Error(syncErrorKind(error))
}

/** An account ID as a folder name; one that could leave the sync folder or clash is hashed. */
function accountDirName(accountId: string): string {
  if (accountId === LOCAL_ACCOUNT_FALLBACK) return 'local'
  if (/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(accountId) && accountId !== 'local') {
    return accountId
  }
  return createHash('sha256').update(accountId).digest('hex')
}

/**
 * 配置 E2EE 云同步主进程编排服务。
 */
export class ConfigSyncService {
  // Keep even the local adapter and device identity lazy when sync is unavailable.
  static async create(
    load: () => Promise<ConfigSyncServiceDeps>,
  ): Promise<ConfigSyncService | null> {
    return CLOUD_SYNC ? new ConfigSyncService(await load()) : null
  }

  private readonly syncDir: string
  private readonly ownerPath: string
  private readonly keyStore: SyncKeyStore
  private readonly now: () => number
  private readonly listeners = new Set<(state: ConfigSyncState) => void>()
  private readonly peerListeners = new Set<(notification: SyncPeerChangeNotification) => void>()
  private readonly accounts = new Map<string, AccountSync>()
  /** The account this computer's content last synced with; undefined until read. */
  private owner: string | null | undefined = undefined
  private stopped = false
  private manager: ConfigSyncManager | null = null
  private restoringSnapshot = false
  private snapshotRetries?: SnapshotRetries
  private managerKey: string | null = null
  private pendingIncoming: PendingIncomingConfirm | null = null
  private enableFreshInFlight = false
  private autoSyncAccount: string | null = null
  /** The error automatic sync stopped for, until the account changes or a sync succeeds. */
  private autoSyncStoppedBy: string | null = null
  /** The sync that runs found no access token to be had, although still signed in. */
  private lacksToken = false
  /** The sync that runs by itself, which one the user asks for follows. */
  private automaticSync: Promise<void> | null = null
  /** When it does; null until this process is told to sync by itself. */
  private auto: AutoSync | null = null
  /** The plugin backend and its settings, as last seen. */
  private seenPlugin: string | null = null
  private saveQueue: Promise<void> = Promise.resolve()
  private reconcileQueue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: ConfigSyncServiceDeps) {
    this.syncDir = join(deps.userDataPath, 'sync')
    this.ownerPath = join(this.syncDir, 'owner.json')
    this.now = deps.now ?? (() => Date.now())
    if (deps.keyStore) {
      this.keyStore = deps.keyStore
    } else if (deps.identityCipher) {
      this.keyStore = new SafeStorageSyncKeyStore(this.syncDir, deps.identityCipher)
    } else {
      throw new Error('ConfigSyncService requires either keyStore or identityCipher')
    }
    deps.adapter.setBotSyncContext?.({
      getSelf: () => this.resolveLocalBotOwner(),
      isBackupOnly: () => this.loadedAccount()?.config.botPersonasBackupOnly ?? false,
    })
  }

  private async resolveLocalBotOwner(): Promise<LocalBotOwnerIdentity> {
    const rawHostId = this.deps.getHostId ? await this.deps.getHostId() : null
    const hostId =
      typeof rawHostId === 'string' && rawHostId.trim().length > 0 ? rawHostId.trim() : null
    const rawName = this.deps.getDeviceName()
    const hostName =
      typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : null
    const rawDeviceId = this.deps.getDeviceId()
    const deviceId =
      typeof rawDeviceId === 'string' && rawDeviceId.trim().length > 0 ? rawDeviceId.trim() : null
    return { hostId, hostName, deviceId }
  }

  /** 启动时加载持久化配置并初始化当前账号上下文的同步管理器（未登录/Free 均安全降级）。 */
  async start(): Promise<void> {
    const acct = await this.readableAccount()
    if (!acct) return
    await this.resumeReset(acct)
    await this.reconcileManager()
    this.autoSyncAccount = acct.accountId
    this.auto?.startOver()
    await this.emitChanged(acct)
  }

  /**
   * Syncs by itself from now on, while sync is on. Each data folder has one process that calls
   * this: the app for its own, the daemon for the one it keeps apart from the app's.
   */
  startAutomatic(environment: AutoSyncEnvironment): void {
    if (this.stopped || this.auto) return
    this.auto = new AutoSync({
      ...environment,
      folders: [USER_COMMANDS_DIR, USER_ROLES_DIR, 'workflows'].map((folder) =>
        join(this.deps.userDataPath, folder),
      ),
      enabled: () => {
        // Settings that did not read say nothing of the switch: `ready` reads them again.
        const acct = this.loadedAccount()
        return acct === null || this.maySync(acct)
      },
      ready: () => this.canAutoSync().catch(rethrowForLog),
      changes: () => this.pendingChanges().catch(rethrowForLog),
      sync: () => this.autoSync().catch(rethrowForLog),
      warn: (message) => this.deps.log?.warn(message),
    })
    this.auto.startOver()
  }

  /** The computer woke up, so what others changed meanwhile is fetched. */
  resumed(): void {
    this.auto?.request()
  }

  /** Something in the workspace may have changed; whether it did is looked up once it is quiet. */
  localChanged(): void {
    this.auto?.localChanged()
  }

  /** Before a quit: uploads what still waits, for a few seconds at most, and ends automatic sync. */
  async flushAutomatic(): Promise<void> {
    await this.auto?.flush()
  }

  /** 退出应用时停止监听、拒绝未决密钥转交并清理定时器。 */
  stop(): void {
    this.stopped = true
    this.auto?.stop()
    const prev = this.manager
    this.manager = null
    this.managerKey = null
    void prev?.dispose()
    this.rejectPendingIncoming()
    this.listeners.clear()
    this.peerListeners.clear()
  }

  /** 订阅云同步完整状态变化，返回取消订阅函数。 */
  onChange(listener: (state: ConfigSyncState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 账号登录态、订阅套餐或本地模式切换时重新校准同步引擎与状态推送。 */
  async onAccountChanged(): Promise<void> {
    if (this.stopped) return
    const accountId = this.storageAccountId()
    if (this.manager && this.manager.accountId !== accountId) this.manager.abort()
    if (this.pendingIncoming && this.pendingIncoming.accountId !== accountId) {
      this.rejectPendingIncoming()
    }
    const acct = await this.readableAccount()
    if (!acct) return
    await this.resumeReset(acct)
    await this.reconcileManager()
    if (this.autoSyncAccount !== null && this.autoSyncAccount !== accountId) {
      this.autoSyncAccount = accountId
      // A service without sync has none for the next account either.
      if (this.autoSyncStoppedBy !== 'sync_disabled') this.autoSyncStoppedBy = null
      this.auto?.startOver()
    } else {
      this.auto?.accountChanged()
    }
    await this.emitChanged(acct)
  }

  /** The account signed in now, or null while a file of its sync does not read. */
  private async readableAccount(): Promise<AccountSync | null> {
    try {
      return await this.current()
    } catch (error) {
      if (!(error instanceof UnreadFileError)) throw error
      this.deps.log?.warn(`Config sync waits for its settings: ${syncErrorKind(error)}`)
      // What another account stopped for does not keep this one from trying again.
      if (this.autoSyncStoppedBy !== 'sync_disabled') this.autoSyncStoppedBy = null
      this.auto?.startOver()
      return null
    }
  }

  /** Makes up for a start or a change of account that had to wait for a file to read. */
  private async catchUp(): Promise<void> {
    await this.current()
    await (this.autoSyncAccount === null ? this.start() : this.onAccountChanged())
  }

  /** Throws for a file that is there but does not read: nothing may go on as if it said nothing. */
  private async readSyncFile(path: string): Promise<SyncFileRead> {
    const read = await readJsonFile(path)
    if (read.kind !== 'failed') {
      forgetUnread(path)
      return read
    }
    noteUnread(path, async () => {
      await this.catchUp()
      return true
    })
    throw new UnreadFileError(path, read.reason)
  }

  /** Whether a sync could run by itself now; without it only the user or a sign-in can help. */
  private async canAutoSync(): Promise<boolean> {
    const { accountId } = await this.current()
    if (this.autoSyncAccount !== accountId) {
      // Its first sync has its own time.
      await this.catchUp()
      return false
    }
    const acct = this.loadedAccount()
    if (!acct || !this.maySync(acct) || this.autoSyncStoppedBy !== null) return false
    if (acct.config.backendId === OFFICIAL_BACKEND_ID && this.activeAccountId() === null) {
      return false
    }
    if (this.activeManagerOf(acct)?.waitsForUser) return false
    return this.keyStore.hasKey(acct.accountId)
  }

  private async pendingChanges(): Promise<string | null> {
    const acct = this.loadedAccount()
    const manager = acct && this.activeManagerOf(acct)
    return manager ? manager.pendingLocalChanges() : null
  }

  private autoSync(): Promise<void> {
    this.automaticSync ??= this.runAutoSync().finally(() => {
      this.automaticSync = null
    })
    return this.automaticSync
  }

  /** Syncs on its own, only while sync is on and nothing waits for the user. */
  private async runAutoSync(): Promise<void> {
    const acct = this.loadedAccount()
    // A sync the user asked for may have been refused since `canAutoSync` was asked.
    if (!acct || !this.maySync(acct) || this.autoSyncStoppedBy !== null) return
    let manager: ConfigSyncManager | null
    try {
      if (isOwnRelaySyncBackendId(acct.config.backendId)) {
        await this.ensureOwnRelayCapabilitiesIfNeeded()
      }
      manager = await this.managerOf(acct)
    } catch (error) {
      // No sync began that would report this; one the user asked for reports itself.
      if (!acct.syncing) this.auto?.ended('retry')
      throw error
    }
    if (!manager) {
      // Its relay or plugin is not there yet, which the state already says.
      this.auto?.ended('retry')
    } else if (!manager.waitsForUser) {
      await this.runSyncInternal(acct, manager, { automatic: true })
      await this.emitChanged(acct)
    }
  }

  private rejectPendingIncoming(): void {
    if (!this.pendingIncoming) return
    clearTimeout(this.pendingIncoming.timer)
    this.deps.answerRemoteKeyHandoffConfirm?.(this.pendingIncoming.confirmId, false)
    this.pendingIncoming = null
  }

  /** 在线已配对主机列表变更时刷新 UI 中可选的密钥转交源主机列表。 */
  onOnlinePeersChanged(): void {
    if (this.stopped || this.listeners.size === 0) return
    void this.current()
      .then((acct) => this.emitChanged(acct))
      .catch((error: unknown) => {
        this.deps.log?.warn(`Config sync state is not available: ${syncErrorKind(error)}`)
      })
  }

  /** 已安装或启停的第三方同步后端插件列表发生变化时，实时刷新并推送下拉列表状态。 */
  async onPluginBackendsChanged(): Promise<void> {
    if (this.stopped) return
    const acct = await this.readableAccount()
    if (!acct) return
    await this.reconcileManager()
    await this.emitChanged(acct)
    const { backendId } = acct.config
    const plugin = this.deps.listPluginBackends?.().find(({ id }) => id === backendId)
    const seen = plugin && `${plugin.id} ${plugin.settingsRevision ?? 0}`
    // Its settings may hold the right password now. Not there, it is being loaded again.
    if (!seen || seen === this.seenPlugin) return
    this.seenPlugin = seen
    if (this.autoSyncStoppedBy === 'unauthorized') this.autoSyncStoppedBy = null
    this.auto?.accountChanged()
  }

  /** 接收来自 remote-host 的在线热推变更通知并触发本地同步合并。 */
  handleIncomingPeerNotification(wire: RemoteSyncPeerNotificationWire): void {
    const acct = this.loadedAccount()
    if (
      !acct ||
      !this.maySync(acct) ||
      !acct.config.relayPushEnabled ||
      !this.activeManagerOf(acct) ||
      this.resolveConfiguredBackendUnavailableError(acct)
    )
      return
    if (this.autoSyncStoppedBy !== null) return
    const notification: SyncPeerChangeNotification = {
      accountId: wire.accountId,
      sourceDeviceId: wire.sourceDeviceId,
      vaultGeneration: wire.vaultGeneration,
      sentAt: wire.sentAt,
      changes: wire.changes.map((entry) => ({
        domain: entry.domain,
        itemId: entry.itemId,
        revision: entry.revision,
        deleted: entry.deleted,
        ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
        ...(entry.schemaVersion !== undefined ? { schemaVersion: entry.schemaVersion } : {}),
        ...(entry.ciphertextBase64 !== undefined
          ? { ciphertext: new Uint8Array(Buffer.from(entry.ciphertextBase64, 'base64')) }
          : {}),
        updatedAt: entry.updatedAt,
      })),
    }
    for (const listener of [...this.peerListeners]) {
      try {
        listener(notification)
      } catch (error) {
        this.deps.log?.warn(`Sync peer notification listener failed: ${syncErrorKind(error)}`)
      }
    }
  }

  /** 源主机收到新设备的 Noise 密钥转交请求：高信任模式下自动放行并记录，关闭时退回 6 位 SAS 人工确认。 */
  handleIncomingKeyHandoffConfirm(prompt: RemoteSyncHandoffConfirmPrompt): void {
    if (this.stopped || this.storageAccountId() !== prompt.accountId) {
      this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false)
      return
    }
    const acct = this.loadedAccount()
    if (acct) {
      this.processIncomingKeyHandoffConfirm(prompt, acct)
      return
    }
    void this.current().then(
      (loaded) => this.processIncomingKeyHandoffConfirm(prompt, loaded),
      () => this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false),
    )
  }

  private processIncomingKeyHandoffConfirm(
    prompt: RemoteSyncHandoffConfirmPrompt,
    acct: AccountSync,
  ): void {
    if (
      this.stopped ||
      acct.reset ||
      acct.resetTask ||
      acct.accountId !== prompt.accountId ||
      this.loadedAccount() !== acct
    ) {
      this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false)
      return
    }
    const epoch = acct.keyEpoch
    if (acct.config.autoTrustPairedKeyHandoff) {
      let answered = false
      void this.keyStore
        .loadKey(acct.accountId)
        .then(async (loaded) => {
          if (
            this.stopped ||
            !loaded ||
            acct.keyEpoch !== epoch ||
            !acct.config.autoTrustPairedKeyHandoff ||
            this.loadedAccount() !== acct
          ) {
            this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false)
            return
          }
          const now = this.now()
          answered = true
          this.deps.answerRemoteKeyHandoffConfirm?.(
            prompt.confirmId,
            true,
            Buffer.from(loaded.masterKey).toString('base64'),
          )
          acct.handoff = {
            requestId: `handoff-in-${prompt.confirmId}`,
            direction: 'incoming',
            peerDeviceId: prompt.requestingDeviceId,
            peerDeviceName: prompt.requestingDeviceName,
            viaLabel: prompt.via === 'direct' ? 'direct' : 'noise',
            sasCode: prompt.sasCode,
            createdAt: prompt.createdAt,
            expiresAt: prompt.expiresAt,
            status: 'approved',
          }
          acct.config.lastKeyVerifiedAt = now
          await this.saveConfig(acct)
          this.deps.log?.info('Auto-approved a sync key handoff for a paired device')
          await this.emitChanged(acct)
        })
        .catch(() => {
          if (!answered) this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false)
        })
      return
    }
    this.rejectPendingIncoming()

    const requestId = `handoff-in-${prompt.confirmId}`
    const ttl = Math.max(1_000, prompt.expiresAt - this.now())
    const timer = setTimeout(() => {
      if (this.pendingIncoming?.requestId !== requestId) return
      this.pendingIncoming = null
      if (acct.handoff?.requestId === requestId && acct.handoff.status === 'pending') {
        acct.handoff = { ...acct.handoff, status: 'expired' }
      }
      this.deps.answerRemoteKeyHandoffConfirm?.(prompt.confirmId, false)
      void this.emitChanged(acct)
    }, ttl)
    timer.unref?.()

    this.pendingIncoming = {
      requestId,
      confirmId: prompt.confirmId,
      accountId: prompt.accountId,
      timer,
    }
    acct.handoff = {
      requestId,
      direction: 'incoming',
      peerDeviceId: prompt.requestingDeviceId,
      peerDeviceName: prompt.requestingDeviceName,
      viaLabel: prompt.via === 'direct' ? 'direct' : 'noise',
      sasCode: prompt.sasCode,
      createdAt: prompt.createdAt,
      expiresAt: prompt.expiresAt,
      status: 'pending',
    }
    void this.emitChanged(acct)
  }

  /** 返回完整的配置 E2EE 云同步状态快照（若已启用自建中继且能力未缓存或探败，先按需幂等重探）。 */
  async getState(): Promise<ConfigSyncState> {
    const acct = await this.current()
    await this.ensureOwnRelayCapabilitiesIfNeeded()
    await this.reconcileManager()
    return this.buildState(acct)
  }

  private ownRelayConfigs(): OwnRelaySyncConfig[] {
    if (this.deps.listOwnRelaySyncConfigs) {
      return this.deps.listOwnRelaySyncConfigs().filter((cfg) => Boolean(cfg?.url))
    }
    const single = this.deps.getOwnRelaySyncConfig?.()
    return single?.url ? [single] : []
  }

  private resolveOwnRelayForBackend(backendId: string): OwnRelaySyncConfig | null {
    const relayId = parseOwnRelaySyncBackendId(backendId)
    if (relayId === null) return null
    const configs = this.ownRelayConfigs()
    if (configs.length === 0) return null
    if (backendId === OWN_RELAY_SYNC_BACKEND_ID) {
      // Legacy `'own-relay'` binds to `'default'` if present & sync-capable, else first sync-capable, else `'default'` or first.
      const defaultEntry = configs.find((cfg) => (cfg.id ?? 'default') === 'default')
      if (defaultEntry?.supportsSync) return defaultEntry
      const firstSupported = configs.find((cfg) => cfg.supportsSync)
      return firstSupported ?? defaultEntry ?? configs[0] ?? null
    }
    return configs.find((cfg) => (cfg.id ?? 'default') === relayId) ?? null
  }

  private async ensureOwnRelayCapabilitiesIfNeeded(): Promise<void> {
    if (!this.deps.ensureOwnRelaySyncCapabilities) return
    const configs = this.ownRelayConfigs()
    const needsProbe = configs.some(
      (cfg) => !cfg.supportsSync && cfg.unavailableReason !== 'missing_access_key',
    )
    if (!needsProbe) return
    try {
      await this.deps.ensureOwnRelaySyncCapabilities()
    } catch (error) {
      this.deps.log?.warn(`On-demand own-relay capability probe failed: ${syncErrorKind(error)}`)
    }
  }

  /** 首次开启全新同步（Free 与 Pro 登录账号均开放，自建 Relay / 插件后端支持本地模式）：生成 256-bit 主密钥并执行首轮推送。 */
  async enableFresh(): Promise<{
    state: ConfigSyncState
    recovery: ConfigSyncRecoveryCodeResult
  }> {
    if (this.enableFreshInFlight) {
      throw new ConfigSyncServiceError('master_key_exists', MASTER_KEY_EXISTS_MESSAGE)
    }
    this.enableFreshInFlight = true
    try {
      const acct = await this.current(true)
      this.requireNoReset(acct)
      const plan = resolveConfigSyncPlan(this.deps.getAccountStatus(), this.deps.isCloudEnabled())
      if (acct.config.backendId === OFFICIAL_BACKEND_ID && plan === 'signedOut') {
        throw new Error(
          this.deps.officialUnavailable ??
            `Sign in to your ${PRODUCT_NAME} account or choose a self-hosted / plugin sync backend`,
        )
      }
      if (await this.keyStore.hasKey(acct.accountId)) {
        throw new ConfigSyncServiceError('master_key_exists', MASTER_KEY_EXISTS_MESSAGE)
      }
      await this.requireConfirmedAccount(acct)
      const manager = await this.requireManager(acct)
      // Re-check after manager reconciliation in case a recovery import or handoff completed meanwhile.
      if (await this.keyStore.hasKey(acct.accountId)) {
        throw new ConfigSyncServiceError('master_key_exists', MASTER_KEY_EXISTS_MESSAGE)
      }
      if (await manager.isVaultInUse().catch(rethrowWithCode)) {
        throw new ConfigSyncServiceError('vault_has_key', VAULT_HAS_KEY_MESSAGE)
      }
      const { recoveryCode, fingerprint } = await manager.initializeNewKey()
      const verifiedAt = this.now()
      await this.claimContent(acct)
      this.requireNoReset(acct)
      acct.config.enabled = true
      acct.config.lastKeyVerifiedAt = verifiedAt
      if (acct.handoff?.direction === 'outgoing') acct.handoff = null
      acct.lastError = null
      this.reconcilePeerListening(acct, manager)
      await this.saveConfig(acct)

      await this.runSyncInternal(acct, manager)
      if ((await manager.getStatus()).errorCode === 'key_mismatch') {
        // Another computer set up its key first. This one opens nothing and is in no one's hands.
        acct.config.enabled = false
        acct.config.lastKeyVerifiedAt = null
        await this.forgetKey(acct)
        await this.emitChanged(acct)
        throw new ConfigSyncServiceError('vault_has_key', VAULT_HAS_KEY_MESSAGE)
      }
      const state = await this.buildState(acct)
      this.broadcast(state)
      this.auto?.update()
      return {
        state,
        recovery: {
          recoveryCode,
          segments: recoveryCode.split('-'),
          fingerprint,
          verifiedAt,
        },
      }
    } finally {
      this.enableFreshInFlight = false
    }
  }

  /** 新设备输入格式化恢复码校验、写入安全存储、开启同步并立即拉取解密恢复。 */
  async restoreWithRecoveryCode(code: string): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    await this.requireConfirmedAccount(acct)
    const manager = await this.requireManager(acct)
    await manager.importRecoveryCode(code).catch(rethrowWithCode)
    await this.claimContent(acct)
    this.requireNoReset(acct)
    acct.config.enabled = true
    acct.config.lastKeyVerifiedAt = this.now()
    if (acct.handoff?.direction === 'outgoing') acct.handoff = null
    acct.lastError = null
    this.reconcilePeerListening(acct, manager)
    await this.saveConfig(acct)

    await this.runSyncInternal(acct, manager, { acceptGenerationReset: true })
    return this.emitChanged(acct)
  }

  /** 导出当前账号已就绪的同步主密钥格式化恢复码与指纹供用户查看与复制。 */
  async getRecoveryCode(): Promise<ConfigSyncRecoveryCodeResult> {
    const acct = await this.current()
    this.requireNoReset(acct)
    const epoch = acct.keyEpoch
    const loaded = await this.keyStore.loadKey(acct.accountId)
    if (acct.keyEpoch !== epoch || !loaded) {
      throw new Error('Sync master key is not initialized on this computer')
    }
    const recoveryCode = encodeRecoveryCode(loaded.masterKey)
    const fingerprint = masterKeyFingerprint(loaded.masterKey)
    const verifiedAt = acct.config.lastKeyVerifiedAt ?? this.now()
    if (acct.config.lastKeyVerifiedAt === null && !acct.configNotice) {
      acct.config.lastKeyVerifiedAt = verifiedAt
      await this.saveConfig(acct)
    }
    return {
      recoveryCode,
      segments: recoveryCode.split('-'),
      fingerprint,
      verifiedAt,
    }
  }

  /** 新设备向在线已配对源主机发起 Noise 密钥转交（支持云账号与本地模式自建 Relay）。 */
  async requestKeyHandoff(targetHostId?: string): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    this.requireNoReset(acct)
    const accountId = acct.accountId
    if (acct.config.backendId === OFFICIAL_BACKEND_ID && accountId === LOCAL_ACCOUNT_FALLBACK) {
      throw new Error(`Sign in to your ${PRODUCT_NAME} account before requesting a key handoff`)
    }
    await this.requireConfirmedAccount(acct)
    const unavailable = this.resolveConfiguredBackendUnavailableError(acct)
    if (unavailable) throw new Error(unavailable)
    const peers = this.deps.listOnlinePeers?.() ?? []
    const chosen = targetHostId ? peers.find((p) => p.hostId === targetHostId) : peers[0]
    if (!chosen) {
      throw new Error('No online paired computer is available for key handoff')
    }

    const nonce = randomBytes(16).toString('base64url')
    const targetDeviceId = this.deps.getDeviceId()
    const sasCode = computeHandoffSasCode({ accountId, targetDeviceId, nonce })
    const createdAt = this.now()
    const requestId = `handoff-out-${createdAt}-${nonce.slice(0, 8)}`

    acct.handoff = {
      requestId,
      direction: 'outgoing',
      peerDeviceId: chosen.hostId,
      peerDeviceName: chosen.name,
      viaLabel: 'noise',
      sasCode,
      createdAt,
      expiresAt: createdAt + HANDOFF_TTL_MS,
      status: 'pending',
    }
    const pendingState = await this.emitChanged(acct)

    if (!this.deps.requestRemoteKeyHandoff) {
      return pendingState
    }

    void this.deps
      .requestRemoteKeyHandoff({
        hostId: chosen.hostId,
        accountId,
        targetDeviceId,
        nonce,
        ttlMs: HANDOFF_TTL_MS,
      })
      .then(async (result) => {
        if (this.stopped || acct.handoff?.requestId !== requestId) return
        if (!result.ok) {
          acct.handoff = {
            ...acct.handoff,
            status: result.code === 'forbidden' ? 'rejected' : 'failed',
            error: result.message,
          }
          await this.emitChanged(acct)
          return
        }
        const manager = await this.requireManager(acct)
        await manager.acceptKeyHandoff(JSON.stringify(result.envelope))
        await this.claimContent(acct)
        this.requireNoReset(acct)
        acct.config.enabled = true
        acct.config.lastKeyVerifiedAt = this.now()
        acct.lastError = null
        this.reconcilePeerListening(acct, manager)
        await this.saveConfig(acct)
        acct.handoff = { ...acct.handoff, status: 'completed' }
        await this.runSyncInternal(acct, manager, { acceptGenerationReset: true })
        await this.emitChanged(acct)
      })
      .catch(async (reason: unknown) => {
        const error = withErrorCode(reason)
        if (this.stopped || acct.handoff?.requestId !== requestId) return
        acct.handoff = {
          ...acct.handoff,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        }
        await this.emitChanged(acct)
      })

    return pendingState
  }

  /** 源主机主人核对 6 位安全码一致后批准转交主密钥。 */
  async approveKeyHandoff(requestId: string): Promise<ConfigSyncState> {
    const acct = await this.current()
    const pending = this.pendingIncoming
    if (!pending || pending.requestId !== requestId) {
      throw new Error('Key handoff request is no longer pending')
    }
    const loaded = await this.keyStore.loadKey(pending.accountId)
    if (!loaded || pending !== this.pendingIncoming) {
      throw new Error('Sync master key is not initialized on this computer')
    }
    clearTimeout(pending.timer)
    this.pendingIncoming = null
    this.deps.answerRemoteKeyHandoffConfirm?.(
      pending.confirmId,
      true,
      Buffer.from(loaded.masterKey).toString('base64'),
    )
    if (acct.handoff?.requestId === requestId) {
      acct.handoff = { ...acct.handoff, status: 'approved' }
    }
    acct.config.lastKeyVerifiedAt = this.now()
    if (!acct.configNotice) await this.saveConfig(acct)
    return this.emitChanged(acct)
  }

  /** 拒绝或取消当前进行中的密钥转交请求。 */
  async rejectKeyHandoff(requestId: string): Promise<ConfigSyncState> {
    const acct = await this.current()
    if (this.pendingIncoming?.requestId === requestId) {
      clearTimeout(this.pendingIncoming.timer)
      const confirmId = this.pendingIncoming.confirmId
      this.pendingIncoming = null
      this.deps.answerRemoteKeyHandoffConfirm?.(confirmId, false)
    }
    if (acct.handoff?.requestId === requestId) {
      acct.handoff = { ...acct.handoff, status: 'rejected' }
    }
    return this.emitChanged(acct)
  }

  /** 切换配置云同步总开关。 */
  async setEnabled(enabled: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    this.requireNoReset(acct)
    if (enabled) {
      const unavailable = this.resolveConfiguredBackendUnavailableError(acct)
      if (unavailable) throw new Error(unavailable)
    }
    acct.config.enabled = enabled
    acct.confirmRequested = false
    if (!enabled) {
      acct.lastError = null
    }
    await this.saveConfig(acct)
    if (!enabled) this.activeManagerOf(acct)?.pauseWrites()
    const manager = await this.managerOf(acct)
    if (enabled && manager && !this.needsAccountConfirm(acct)) {
      if (await this.keyStore.hasKey(acct.accountId)) {
        await this.claimContent(acct)
        await this.runSyncInternal(acct, manager)
      }
    }
    return this.emitChanged(acct)
  }

  /** 切换核心域或可选扩展域中的单项开关（开启凭据库时自动联动开启模型服务商结构）。 */
  async setDomainEnabled(domain: ConfigSyncDomainKey, enabled: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    if ((CONFIG_SYNC_CORE_DOMAINS as readonly string[]).includes(domain)) {
      acct.config.coreDomains[domain as ConfigSyncCoreDomain] = enabled
      if (domain === 'secrets' && enabled && !acct.config.optionalDomains.modelProviders) {
        acct.config.optionalDomains.modelProviders = true
      }
    } else if ((CONFIG_SYNC_OPTIONAL_KEYS as readonly string[]).includes(domain)) {
      acct.config.optionalDomains[domain as keyof SyncOptionalDomains] = enabled
    } else {
      throw new Error(`Unknown sync domain: ${String(domain)}`)
    }
    await this.saveConfig(acct)
    this.activeManagerOf(acct)?.updateDomainConfig(
      enabledDomainsFromConfig(acct.config),
      acct.config.optionalDomains,
    )
    this.localChanged()
    return this.emitChanged(acct)
  }

  /** Toggles backup-only mode for Bot personas (never auto-instantiates remote Bots locally). */
  async setBotPersonasBackupOnly(backupOnly: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    acct.config.botPersonasBackupOnly = backupOnly
    await this.saveConfig(acct)
    if (!backupOnly) {
      const manager = await this.managerOf(acct)
      if (manager) {
        await manager.retryBackupOnlyBots()
        if (acct.config.enabled && (await this.keyStore.hasKey(acct.accountId))) {
          await this.runSyncInternal(acct, manager)
        }
      }
    }
    return this.emitChanged(acct)
  }

  /**
   * Explicitly takes over a single-host or backed-up Bot onto this computer, restoring its persona
   * and synced Bot memory locally and publishing the new Home Host claim to the sync vault.
   */
  async takeoverBot(
    botId: string,
    fallback?: ConfigSyncBotTakeoverFallback,
  ): Promise<ConfigSyncTakeoverBotResult> {
    const acct = await this.current()
    const owner = await this.resolveLocalBotOwner()
    const manager = await this.managerOf(acct)
    if (manager) {
      await manager.takeoverBotPersona(botId, owner, fallback)
      if (acct.config.enabled && (await this.keyStore.hasKey(acct.accountId))) {
        await this.runSyncInternal(acct, manager).catch((error: unknown) => {
          this.deps.log?.warn(`Post-takeover sync failed: ${syncErrorKind(error)}`)
        })
      }
    } else if (fallback) {
      const now = this.now()
      const applyResult = await this.deps.adapter.applyRemoteChanges({
        settings: {},
        upserts: [
          {
            domain: 'optional',
            itemId: `bot-persona:${botId}`,
            value: {
              kind: 'bot_persona',
              id: botId,
              name: fallback.name,
              handle: fallback.handle,
              description: fallback.description,
              avatar: structuredClone(fallback.avatar),
              agentId: fallback.agentId,
              model: fallback.model,
              effort: fallback.effort,
              roleMarkdown: fallback.roleMarkdown,
              limits: structuredClone(fallback.limits ?? DEFAULT_BOT_LIMITS),
              syncMode: 'single_host',
              homeHostId: owner.hostId,
              homeHostName: owner.hostName,
              homeDeviceId: owner.deviceId,
              homeClaimedAt: now,
              forceInstantiate: true,
            },
          },
        ],
        deletes: [],
      })
      const outcome = applyResult?.upserts?.find(
        (u) => u.domain === 'optional' && u.itemId === `bot-persona:${botId}`,
      )
      if (outcome && outcome.status === 'failed') {
        throw new Error(outcome.reason || `Failed to take over Bot "${botId}"`)
      }
    } else {
      throw new Error(`No synced backup found for Bot "${botId}"`)
    }
    const state = await this.emitChanged(acct)
    return { botId, state }
  }

  /** 切换已配对设备高信任自动密钥转交策略（默认开启）。 */
  async setAutoTrustKeyHandoff(enabled: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    acct.config.autoTrustPairedKeyHandoff = enabled
    await this.saveConfig(acct)
    return this.emitChanged(acct)
  }

  /** 切换新机可执行资产 S6 审批门禁（默认关闭，高信任直接放行）。 */
  async setRequireExecutableGate(enabled: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    acct.config.requireExecutableGate = enabled
    await this.saveConfig(acct)
    this.activeManagerOf(acct)?.setRequireExecutableGate(enabled)
    return this.emitChanged(acct)
  }

  /** 切换在线设备中继热推开关（Free 与 Pro 账号均可独立开关）。 */
  async setRelayPushEnabled(enabled: boolean): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    acct.config.relayPushEnabled = enabled
    await this.saveConfig(acct)
    this.reconcilePeerListening(acct, this.activeManagerOf(acct))
    return this.emitChanged(acct)
  }

  /** 切换离线密文存储后端（官方 Kettu Cloud、自建 Relay 或已安装的社区同步后端插件）。 */
  async setBackend(backendId: string): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    if (isOwnRelaySyncBackendId(backendId)) {
      await this.ensureOwnRelayCapabilitiesIfNeeded()
    }
    const available = this.listAvailableBackends()
    let resolvedId = backendId
    let target = available.find((b) => b.id === backendId)
    if (!target && backendId === OWN_RELAY_SYNC_BACKEND_ID) {
      // Map legacy `'own-relay'` selection onto `'own-relay:default'` or first sync-capable own relay.
      const resolved = this.resolveOwnRelayForBackend(backendId)
      if (resolved?.id) {
        const candidateId = ownRelaySyncBackendId(resolved.id)
        target = available.find((b) => b.id === candidateId)
        if (target) resolvedId = candidateId
      }
    }
    if (!target) {
      throw new Error(`Unknown sync storage backend: ${backendId}`)
    }
    if (target.id === OFFICIAL_BACKEND_ID && this.deps.officialUnavailable !== undefined) {
      throw new Error(this.deps.officialUnavailable)
    }
    if (target.disabled) {
      throw new Error(unavailableBackendErrorMessage(target))
    }
    this.requireNoReset(acct)
    acct.config.backendId = resolvedId
    acct.lastError = null
    await this.saveConfig(acct)
    await this.reconcileManager(true)
    return this.emitChanged(acct)
  }

  /** 立即触发一轮端到端加密双向同步。 */
  async syncNow(options?: SyncRunOptions): Promise<ConfigSyncState> {
    const acct = await this.current()
    if (
      !this.maySync(acct) ||
      (acct.config.backendId === OFFICIAL_BACKEND_ID && acct.accountId === LOCAL_ACCOUNT_FALLBACK)
    ) {
      return this.buildState(acct)
    }
    const manager = await this.requireManager(acct)
    await this.runSyncInternal(acct, manager, options)
    return this.emitChanged(acct)
  }

  /** 批量批准或拒绝 S6 待确认可执行资产。 */
  async resolveGateItems(input: ConfigSyncResolveGateInput): Promise<ConfigSyncState> {
    const acct = await this.current()
    const manager = await this.requireManager(acct)
    if (input.approveIds.length > 0) {
      await manager.approveExecutables(input.approveIds)
      this.auto?.answered()
    }
    if (input.rejectIds.length > 0) {
      await manager.rejectExecutables(input.rejectIds)
    }
    this.localChanged()
    return this.emitChanged(acct)
  }

  /** 解决一条文本并发冲突（保留本机 / 采用远端 / 两份都保留）。 */
  async resolveConflict(input: ConfigSyncResolveConflictInput): Promise<ConfigSyncState> {
    // Pin the choice before account lookup or the manager queue can yield to a save.
    const { adapter } = this.deps
    const current = adapter.capturePluginVersions?.()
    const id = input.id.replace(/\.[a-f0-9]{64}$/, '')
    const matches = (pluginId: string, remoteChecksum: string) => {
      const preview = adapter.pluginConflictPreview?.(pluginId)
      return (
        !!preview &&
        !!current?.(pluginId) &&
        input.id === conflictChoiceId(id, preview.version, remoteChecksum)
      )
    }
    const acct = await this.current()
    const manager = await this.requireManager(acct)
    try {
      const result = await manager.resolveConflict(id, input.strategy, undefined, matches, input.id)
      if (result.domain === 'skills' && !result.resolved) return this.emitChanged(acct)
    } catch (error) {
      if (id !== input.id) await this.emitChanged(acct)
      throw error
    }
    this.auto?.answered()
    this.localChanged()
    return this.emitChanged(acct)
  }

  /** 从指定的同步前本地自动快照一键回滚。 */
  restoreSnapshot(snapshotId: string): Promise<ConfigSyncState> {
    return this.applySnapshot(snapshotId, null)
  }

  retrySnapshot(snapshotId: string, token: string): Promise<ConfigSyncState> {
    return this.applySnapshot(snapshotId, { token })
  }

  private async applySnapshot(
    snapshotId: string,
    retry: { token: string } | null,
  ): Promise<ConfigSyncState> {
    const unavailable = () =>
      new ConfigSyncServiceError('sync_retry_unavailable', 'Snapshot retry is unavailable')
    if (this.restoringSnapshot) throw unavailable()
    this.restoringSnapshot = true
    try {
      const acct = await this.current()
      const manager = await this.requireManager(acct)
      const retries = this.snapshotRetries
      if (!retries || manager !== this.manager) throw unavailable()
      const snapshots = await manager.listBackups()
      const entries = await retries.read(snapshots)
      const checkRestore = () => {
        this.requireCurrent(acct)
        this.requireNoReset(acct)
        if (manager !== this.manager) throw unavailable()
      }
      checkRestore()
      if (!entries) throw unavailable()
      const corrupt = entries === 'corrupt'
      if (corrupt && (retry || !snapshots.some(({ id }) => id === snapshotId))) throw unavailable()
      const attempts = corrupt ? [] : entries
      const pending = attempts.find((entry) => entry.snapshotId === snapshotId)
      if (retry && (!pending || retry.token !== pending.token)) throw unavailable()
      const others = attempts.filter((entry) => entry.snapshotId !== snapshotId)
      // Keep the last attempt until the backup is safe, then retire it before changing local data.
      let retired = false
      const beforeRestore = async () => {
        checkRestore()
        if (corrupt && !(await retries.quarantine())) throw unavailable()
        if (pending && !(await retries.save(others))) throw unavailable()
        retired = true
        checkRestore()
      }
      try {
        await manager.rollback(snapshotId, {
          beforeRestore,
          retryItems: retry ? pending!.items : undefined,
        })
      } catch (error) {
        if (retry && retired && error instanceof RestoreStopped) await retries.putBack(attempts)
        if (!(error instanceof SyncRollbackError)) throw error
        let code: ConfigSyncServiceErrorCode = error.code
        if (error.snapshot?.id === snapshotId && error.failed.length) {
          if (!(await retries.save(others, error))) code = 'sync_retry_save_failed'
        }
        this.localChanged()
        await this.emitChanged(acct)
        throw new ConfigSyncServiceError(code, 'Snapshot restore incomplete')
      }
      this.localChanged()
      return await this.emitChanged(acct)
    } finally {
      this.restoringSnapshot = false
    }
  }

  /** 清空云端密文库并刷新加密代次（绝不删除本机现有配置文件）。 */
  async resetCloudVault(): Promise<ConfigSyncState> {
    const acct = await this.current(true)
    if (acct.resetTask || acct.reset) {
      const result = await (acct.resetTask ?? this.resumeReset(acct))
      this.requireNoReset(acct)
      if (result === 'left') throw resetError(acct)
      if (result === 'unchanged') {
        await this.emitChanged(acct)
        throw new ConfigSyncServiceError(
          'reset_not_applied',
          'The cloud reset did not run. Sync is off. Confirm the reset again to erase the cloud copy.',
        )
      }
    } else {
      const manager = await this.requireManager(acct)
      this.requireNoReset(acct)
      try {
        await this.runReset(acct, () => this.eraseCloud(acct, manager))
      } catch (error) {
        await this.emitChanged(acct)
        throw error
      }
    }
    return this.emitChanged(acct)
  }

  /** Stop checking one uncertain request locally. Its outcome cannot authorize key deletion. */
  async leavePendingReset(pendingResetId: string): Promise<ConfigSyncState> {
    const acct = this.loadedAccount()
    if (acct?.resetTask || acct?.reset?.phase === 'erased') throw resetError(acct)
    if (!acct?.reset || !pendingResetId || acct.pendingResetId !== pendingResetId) {
      throw new ConfigSyncServiceError('account_changed', 'The pending reset has changed')
    }
    await this.runReset(acct, async () => {
      this.requireCurrent(acct)
      try {
        await this.stopResetChecks(acct)
      } catch (error) {
        if (error instanceof ConfigSyncServiceError) throw error
        throw new ConfigSyncServiceError(
          'reset_leave_failed',
          'Could not clear the local reset request',
        )
      }
      return 'left'
    })
    const state = await this.emitChanged(acct)
    this.requireCurrent(acct)
    return state
  }

  private async stopResetChecks(acct: AccountSync): Promise<void> {
    // The marker must outlive any persisted preference that could restart uploads.
    acct.config.enabled = false
    acct.config.resumeAfterReset = true
    await this.saveConfig(acct)
    this.requireCurrent(acct)
    await this.clearReset(acct)
  }

  private requireNoReset(acct: AccountSync): void {
    if (acct.reset || acct.resetTask) throw resetError(acct)
  }

  private runReset(acct: AccountSync, run: () => ResetTask): ResetTask {
    if (acct.resetTask) return acct.resetTask
    acct.keyEpoch++
    acct.handoff = null
    if (this.pendingIncoming?.accountId === acct.accountId) this.rejectPendingIncoming()
    acct.resetTask = Promise.resolve()
      .then(run)
      .finally(() => {
        delete acct.resetTask
      })
    return acct.resetTask
  }

  // Bind a recovery probe to the same endpoint, including a self-hosted relay's address.
  private resetBackend(): string {
    return createHash('sha256')
      .update(JSON.stringify([this.deps.accountBaseUrl ?? ACCOUNT_URL, this.managerKey]))
      .digest('hex')
  }

  private pausePaths(accountId: string, dir: string): string[] {
    const key = accountDirName(accountId)
    return [
      join(dir, 'reset-pause'),
      // Dot-prefixed fallbacks cannot clash with accountDirName(), which never starts with '.'.
      join(this.syncDir, `.reset-pause-${key}`),
      join(this.deps.userDataPath, `.sync-reset-pause-${key}`),
    ]
  }

  private async eraseCloud(acct: AccountSync, manager: ConfigSyncManager): Promise<void> {
    const pause = async (): Promise<void> => {
      this.requireCurrent(acct)
      acct.reset = { phase: 'paused' }
      // Creating the directory is the whole write. Even a crash before the queue drains
      // leaves uploads blocked, without suggesting a reset was sent. Fall back to a
      // writable parent directory when the account directory itself is read-only.
      for (const path of this.pausePaths(acct.accountId, acct.dir)) {
        try {
          await mkdir(path, { recursive: true, mode: 0o700 })
          return
        } catch {
          // Try the next writable parent directory.
        }
      }
      throw resetRecordError()
    }
    try {
      acct.lastVaultGeneration = await manager.eraseVault(async (generation) => {
        this.requireCurrent(acct)
        const marker: VaultReset = { phase: 'requested', generation, backend: this.resetBackend() }
        try {
          await this.writeSyncFile(join(acct.dir, 'reset.json'), marker)
        } catch {
          throw resetRecordError()
        }
        acct.reset = marker
        this.requireCurrent(acct)
      }, pause)
    } catch (error) {
      if (!acct.reset) rethrowWithCode(error)
      if (acct.reset.phase === 'paused') {
        // Save the preference before removing the pause. Startup retries if this fails.
        await this.stopResetChecks(acct).catch((failure: unknown) => {
          this.deps.log?.warn(`Could not persist sync off: ${syncErrorKind(failure)}`)
        })
        rethrowWithCode(error)
      }
      // An explicit refusal leaves the old vault intact. A lost response proves nothing.
      if (
        error instanceof SyncBackendError &&
        error.status &&
        [400, 401, 403, 409].includes(error.status)
      ) {
        await this.clearReset(acct)
        rethrowWithCode(error)
      }
      throw resetError(acct)
    }
    await this.finishReset(acct)
  }

  /** Retry local work only. A crash between the request and its receipt needs a read-only check. */
  private async resumeReset(acct: AccountSync): ResetTask {
    if (!acct.reset && !acct.resetTask) return
    return this.runReset(acct, async () => {
      const marker = acct.reset
      if (!marker || marker.phase === 'unknown') return
      if (marker.phase === 'paused') {
        await this.stopResetChecks(acct)
        return 'unchanged'
      }
      if (marker.phase === 'requested') {
        const manager = await this.reconcileManager()
        if (manager?.accountId !== acct.accountId || marker.backend !== this.resetBackend()) return
        const result = await manager.checkReset(marker.generation)
        // The account or relay endpoint may have changed while the status request was in flight.
        if (result === 'unknown' || (await this.reconcileManager()) !== manager) return
        this.requireCurrent(acct)
        if (result === 'unchanged') {
          // Keep the key, but never resume an upload automatically after an uncertain request.
          await this.stopResetChecks(acct)
          return result
        }
      }
      await this.finishReset(acct)
    }).catch((error: unknown) => {
      this.deps.log?.warn(`Cloud reset recovery failed: ${syncErrorKind(error)}`)
    })
  }

  private async finishReset(acct: AccountSync): Promise<void> {
    delete acct.setupVault
    acct.config.enabled = false
    acct.config.lastKeyVerifiedAt = null
    acct.lastError = null
    try {
      if (acct.reset?.phase !== 'erased') {
        acct.reset = { phase: 'erased' }
        await this.writeSyncFile(join(acct.dir, 'reset.json'), acct.reset)
      }
      await this.forgetKey(acct)
      await this.clearReset(acct)
    } catch {
      throw resetError(acct)
    }
  }

  private async clearReset(acct: AccountSync): Promise<void> {
    for (const path of this.pausePaths(acct.accountId, acct.dir)) {
      await rmdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await rm(join(acct.dir, 'reset.json'), { force: true })
    acct.reset = null
    delete acct.pendingResetId
  }

  /** Drops the key of `acct` and all it tells about the cloud; the content here stays. */
  private async forgetKey(acct: AccountSync): Promise<void> {
    await this.disposeManagerOf(acct)
    await this.keyStore.deleteKey(acct.accountId)
    delete acct.config.resumeAfterReset
    await this.saveConfig(acct)
    await this.dropSyncStates(acct)
  }

  /** Confirms what sync waits for, then carries on. */
  async confirmSync(kind: SyncConfirmKind): Promise<ConfigSyncState> {
    const acct = await this.current()
    this.requireNoReset(acct)
    if (kind === 'generation') {
      // Only a replacement the user was told about: a later one asks again.
      const status = await this.activeManagerOf(acct)?.getStatus()
      return this.syncNow({ acceptGenerationReset: status?.state === 'generation_mismatch' })
    }
    if (!this.needsAccountConfirm(acct)) return this.emitChanged(acct)
    await this.runReconcile(async () => {
      const previous = this.manager
      this.manager = null
      this.managerKey = null
      await previous?.dispose()
      this.requireCurrent(acct)
      // What this account once synced here says nothing about the other account's content: without
      // dropping it, files that account deleted would be deleted from this account's cloud too.
      await this.dropSyncStates(acct)
      await this.claimContent(acct)
    })
    acct.confirmRequested = false
    const manager = await this.managerOf(acct)
    if (manager && (await this.keyStore.hasKey(acct.accountId))) {
      await this.runSyncInternal(acct, manager)
    }
    return this.emitChanged(acct)
  }

  private async dropSyncStates(acct: AccountSync): Promise<void> {
    const backends = join(acct.dir, 'backends')
    const names = await readdir(backends).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const dir of [acct.dir, ...names.map((name) => join(backends, name))]) {
      await rm(join(dir, 'state.json'), { force: true })
    }
  }

  private loadConfig(path: string): Promise<SyncConfigLoadResult> {
    return loadSyncConfigFile(path, { now: () => this.now(), log: this.deps.log ?? defaultLog })
  }

  private async retryBlockedConfig(acct: AccountSync): Promise<void> {
    this.requireCurrent(acct)
    this.requireNoReset(acct)
    if (!acct.configBlocked) return
    const path = join(acct.dir, 'config.json')
    const read = await this.loadConfig(path)
    this.requireNoReset(acct)
    if (read.kind === 'failed') throw new UnreadFileError(path, read.reason)
    if (read.kind !== 'ok' && (read.kind !== 'quarantined' || read.previous)) {
      throw new Error(acct.configNotice!)
    }
    // Base the next edit on the repaired file, keeping sync paused even if the save fails.
    acct.config = { ...read.config, enabled: false }
    acct.storedConfig = structuredClone(acct.config)
    if (read.kind === 'quarantined') acct.configNotice = read.notice
    acct.configBlocked = false
    // Retain a completed backup on the original account, but never apply the edit after a switch.
    this.requireCurrent(acct)
  }

  /** The account signed in now, with its own preferences loaded. */
  private async current(writable = false): Promise<AccountSync> {
    for (;;) {
      const accountId = this.storageAccountId()
      if (this.owner === undefined) {
        const read = await this.readSyncFile(this.ownerPath)
        const value = read.kind === 'ok' ? (read.value as { accountId?: unknown } | null) : null
        // A damaged file leaves the owner unknown, which asks the user rather than assuming.
        this.owner ??=
          read.kind === 'missing'
            ? null
            : typeof value?.accountId === 'string'
              ? value.accountId
              : ''
      }
      const known = this.accounts.get(accountId)
      if (known) {
        if (writable && known.configBlocked) {
          await this.queueSave(() => this.retryBlockedConfig(known))
        }
        return known
      }
      const dir = join(this.syncDir, accountDirName(accountId))
      const path = join(dir, 'config.json')
      const read = await this.loadConfig(path)
      if (read.kind === 'failed') {
        noteUnread(path, async () => {
          await this.catchUp()
          return true
        })
        throw new UnreadFileError(path, read.reason)
      }
      forgetUnread(path)
      const reset = await readReset(dir, this.pausePaths(accountId, dir), (path) =>
        this.readSyncFile(path),
      )
      if (!this.accounts.has(accountId)) {
        this.accounts.set(accountId, {
          accountId,
          dir,
          reset,
          keyEpoch: 0,
          config: read.config,
          storedConfig: structuredClone(read.config),
          configNotice: 'notice' in read ? read.notice : null,
          configBlocked: read.kind === 'corrupt-unquarantined',
          confirmRequested: false,
          lastError: null,
          lastVaultGeneration: 0,
          syncing: false,
          handoff: null,
        })
      }
    }
  }

  /** The current account when its preferences were already read, for callers that cannot wait. */
  private loadedAccount(): AccountSync | null {
    return this.accounts.get(this.storageAccountId()) ?? null
  }

  private requireCurrent(acct: AccountSync): void {
    if (this.storageAccountId() !== acct.accountId) {
      throw new ConfigSyncServiceError('account_changed', 'The signed-in account has changed')
    }
  }

  private needsAccountConfirm(acct: AccountSync): boolean {
    return typeof this.owner === 'string' && this.owner !== acct.accountId
  }

  private async requireConfirmedAccount(acct: AccountSync): Promise<void> {
    this.requireNoReset(acct)
    if (!this.needsAccountConfirm(acct)) return
    acct.confirmRequested = true
    await this.emitChanged(acct)
    throw new ConfigSyncServiceError('account_confirm', ACCOUNT_CONFIRM_MESSAGE)
  }

  /** Records that this computer's content now syncs with `acct`. */
  private async claimContent(acct: AccountSync): Promise<void> {
    this.requireCurrent(acct)
    if (this.owner === acct.accountId) return
    await this.writeSyncFile(this.ownerPath, { version: 1, accountId: acct.accountId })
    this.owner = acct.accountId
  }

  private maySync(acct: AccountSync): boolean {
    return (
      !this.stopped &&
      !acct.reset &&
      !acct.resetTask &&
      acct.config.enabled &&
      !this.needsAccountConfirm(acct) &&
      this.storageAccountId() === acct.accountId
    )
  }

  private queueSave(run: () => Promise<void>): Promise<void> {
    const next = this.saveQueue.then(run, run)
    this.saveQueue = next.catch(() => {})
    return next
  }

  private async writeSyncFile(path: string, value: unknown, acct?: AccountSync): Promise<void> {
    const edit = acct ? structuredClone(acct.config) : undefined
    const base = acct?.queuedConfig ?? acct?.storedConfig
    if (acct) acct.queuedConfig = edit
    return this.queueSave(async () => {
      try {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        if (!acct || !base || !edit) {
          await writeFileAtomic(path, JSON.stringify(value, null, 2) + '\n', CONFIG_FILE_MODE)
          return
        }
        if (acct.configBlocked) throw new Error(acct.configNotice!)
        const latest = await this.loadConfig(path)
        if (latest.kind === 'failed') throw new UnreadFileError(path, latest.reason)
        const reported = latest.kind === 'quarantined' && latest.previous && acct.configNotice
        if ('notice' in latest && !reported) {
          acct.configNotice = latest.notice
          acct.configBlocked = latest.kind === 'corrupt-unquarantined'
          acct.storedConfig = latest.config
          this.activeManagerOf(acct)?.pauseWrites()
          throw new Error(latest.notice)
        }
        const source = latest.kind === 'ok' ? latest.source : null
        const disk = latest.kind === 'ok' ? latest.config : acct.storedConfig
        const merged = mergeConfigEdit(base, edit, disk)
        // A repaired file may still contain an old opt-in. Only an explicit enable resumes sync.
        if (acct.configNotice && !edit.enabled) merged.enabled = false
        const serialized = JSON.stringify(merged, null, 2) + '\n'
        await writeSyncConfigFile(path, serialized, source)
        acct.storedConfig = merged
        acct.configNotice = null
      } finally {
        // Only the last queued edit owns the live snapshot. A failed save restores the last
        // committed values, including policies, without disabling sync or blocking a retry.
        if (acct && acct.queuedConfig === edit) {
          delete acct.queuedConfig
          acct.config = structuredClone(acct.storedConfig)
          this.activeManagerOf(acct)?.setRequireExecutableGate(acct.config.requireExecutableGate)
        }
      }
    })
  }

  private saveConfig(acct: AccountSync): Promise<void> {
    if (acct.config.enabled) delete acct.config.resumeAfterReset
    return this.writeSyncFile(join(acct.dir, 'config.json'), acct.config, acct)
  }

  private activeAccountId(): string | null {
    if (!this.deps.isCloudEnabled()) return null
    const status = this.deps.getAccountStatus()
    return status.state === 'signed-in' ? status.account.id : null
  }

  private storageAccountId(): string {
    return this.activeAccountId() ?? LOCAL_ACCOUNT_FALLBACK
  }

  private listAvailableBackends(): ConfigSyncBackendOption[] {
    const official: ConfigSyncBackendOption = {
      id: OFFICIAL_BACKEND_ID,
      name: `${PRODUCT_NAME} Cloud`,
      kind: 'official',
      requiresPro: false,
      ...(this.deps.officialUnavailable !== undefined ? { disabled: true } : {}),
    }
    const out: ConfigSyncBackendOption[] = [official]
    const seen = new Set<string>([official.id])
    if (this.deps.listOwnRelaySyncConfigs) {
      for (const ownRelay of this.ownRelayConfigs()) {
        const id = ownRelaySyncBackendId(ownRelay.id ?? 'default')
        if (seen.has(id)) continue
        seen.add(id)
        out.push({
          id,
          name: ownRelay.name?.trim() || ownRelay.url,
          kind: 'own-relay',
          description: ownRelay.url,
          requiresPro: false,
          ...(!ownRelay.supportsSync
            ? {
                disabled: true,
                unavailableReason: ownRelay.unavailableReason ?? 'sync_unsupported',
              }
            : {}),
        })
      }
    } else {
      const ownRelay = this.deps.getOwnRelaySyncConfig?.()
      if (ownRelay?.url) {
        out.push({
          id: OWN_RELAY_SYNC_BACKEND_ID,
          name: 'Self-hosted Relay',
          kind: 'own-relay',
          description: ownRelay.url,
          requiresPro: false,
          ...(!ownRelay.supportsSync
            ? {
                disabled: true,
                unavailableReason: ownRelay.unavailableReason ?? 'sync_unsupported',
              }
            : {}),
        })
        seen.add(OWN_RELAY_SYNC_BACKEND_ID)
      }
    }
    const plugins = this.deps.listPluginBackends?.() ?? []
    for (const item of plugins) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        out.push(item)
      }
    }
    return out
  }

  private reconcilePeerListening(acct: AccountSync, manager: ConfigSyncManager | null): void {
    if (!manager) return
    if (this.maySync(acct) && acct.config.relayPushEnabled) {
      manager.startPeerListening(
        (error) =>
          this.deps.log?.warn(`Peer-triggered config sync failed: ${syncErrorKind(error)}`),
        async () => {
          if (this.manager === manager && this.maySync(acct)) await this.emitChanged(acct)
        },
      )
    } else {
      manager.stopPeerListening()
    }
  }

  private createPeerNotifier(acct: AccountSync): SyncPeerNotifier {
    return {
      notify: async (notification) => {
        if (
          !this.maySync(acct) ||
          !acct.config.relayPushEnabled ||
          !this.deps.sendPeerNotification
        ) {
          return
        }
        const wire: RemoteSyncPeerNotificationWire = {
          accountId: notification.accountId,
          sourceDeviceId: notification.sourceDeviceId,
          vaultGeneration: notification.vaultGeneration,
          sentAt: notification.sentAt,
          changes: notification.changes.map((entry) => ({
            domain: entry.domain,
            itemId: entry.itemId,
            revision: entry.revision,
            deleted: entry.deleted,
            ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
            ...(entry.schemaVersion !== undefined ? { schemaVersion: entry.schemaVersion } : {}),
            ...(entry.ciphertext !== undefined
              ? { ciphertextBase64: Buffer.from(entry.ciphertext).toString('base64') }
              : {}),
            updatedAt: entry.updatedAt,
          })),
        }
        this.deps.sendPeerNotification(wire)
      },
      subscribe: (listener) => {
        this.peerListeners.add(listener)
        return () => {
          this.peerListeners.delete(listener)
        }
      },
    }
  }

  private runReconcile<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.reconcileQueue.then(fn, fn)
    this.reconcileQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private disposeManagerOf(acct: AccountSync): Promise<void> {
    return this.runReconcile(async () => {
      const prev = this.activeManagerOf(acct)
      if (!prev) return
      this.manager = null
      this.managerKey = null
      await prev.dispose()
    })
  }

  private resolveConfiguredBackendUnavailableError(
    acct: AccountSync,
    availableBackends?: readonly ConfigSyncBackendOption[],
  ): string | null {
    const backendId = acct.config.backendId
    if (backendId === OFFICIAL_BACKEND_ID) return this.deps.officialUnavailable ?? null
    if (isOwnRelaySyncBackendId(backendId)) {
      if (!this.deps.listOwnRelaySyncConfigs && !this.deps.getOwnRelaySyncConfig) {
        return null
      }
      const ownRelay = this.resolveOwnRelayForBackend(backendId)
      if (ownRelay?.supportsSync) return null
      const backends = availableBackends ?? this.listAvailableBackends()
      const option =
        backends.find((item) => item.id === backendId && item.kind === 'own-relay') ??
        (backendId === OWN_RELAY_SYNC_BACKEND_ID
          ? backends.find((item) => item.kind === 'own-relay')
          : undefined)
      if (option) return unavailableBackendErrorMessage(option)
      return 'Self-hosted relay sync backend is not available or lacks sync support'
    }
    const backends = availableBackends ?? this.deps.listPluginBackends?.() ?? []
    const pluginOption = backends.find((item) => item.id === backendId && item.kind === 'plugin')
    if (!pluginOption) {
      return `Sync backend plugin "${backendId}" is not installed or enabled`
    }
    if (pluginOption.disabled) {
      return unavailableBackendErrorMessage(pluginOption)
    }
    return null
  }

  private activeManagerOf(acct: AccountSync): ConfigSyncManager | null {
    return this.manager?.accountId === acct.accountId ? this.manager : null
  }

  /** The manager of `acct`, or null once another account is signed in. */
  private async managerOf(acct: AccountSync): Promise<ConfigSyncManager | null> {
    const manager = await this.reconcileManager()
    return !acct.reset && !acct.resetTask && manager?.accountId === acct.accountId ? manager : null
  }

  /** An access token of one account, never of whoever signed in since. */
  private async accessTokenOf(accountId: string, refused?: string): Promise<string | null> {
    const check = (): void => {
      if (this.storageAccountId() !== accountId) {
        throw new SyncBackendError('account_changed', 'The signed-in account has changed')
      }
    }
    check()
    const token = await this.deps.getAccessToken(refused)
    check()
    if (token === null) this.lacksToken = true
    return token
  }

  private reconcileManager(forceRebuild = false): Promise<ConfigSyncManager | null> {
    return this.runReconcile(async () => {
      if (this.stopped) {
        const prev = this.manager
        this.manager = null
        this.managerKey = null
        await prev?.dispose()
        return null
      }
      const acct = await this.current()
      const accountId = acct.accountId
      const backendId = acct.config.backendId
      if (
        acct.reset?.phase === 'erased' ||
        acct.reset?.phase === 'unknown' ||
        (backendId === OFFICIAL_BACKEND_ID && accountId === LOCAL_ACCOUNT_FALLBACK)
      ) {
        const prev = this.manager
        this.manager = null
        this.managerKey = null
        await prev?.dispose()
        return null
      }
      const targetsOwnRelay = isOwnRelaySyncBackendId(backendId)
      const ownRelay = targetsOwnRelay ? this.resolveOwnRelayForBackend(backendId) : null
      if (this.resolveConfiguredBackendUnavailableError(acct)) {
        const prev = this.manager
        this.manager = null
        this.managerKey = null
        await prev?.dispose()
        return null
      }
      const normalizedOwnRelayUrl =
        targetsOwnRelay && ownRelay ? normalizeSyncEndpointUrl(ownRelay.url) : ''
      const ownRelaySuffix =
        targetsOwnRelay && ownRelay
          ? `\0${ownRelay.id ?? 'default'}\0${normalizedOwnRelayUrl}\0${ownRelay.pin ?? ''}`
          : ''
      const key = `${accountId}\0${backendId}${ownRelaySuffix}`
      if (!forceRebuild && this.manager && this.managerKey === key) {
        this.manager.updateDomainConfig(
          enabledDomainsFromConfig(acct.config),
          acct.config.optionalDomains,
        )
        this.reconcilePeerListening(acct, this.manager)
        return this.manager
      }

      const prev = this.manager
      this.manager = null
      this.managerKey = null
      await prev?.dispose()
      if (this.stopped) return null

      const getAccessToken = (refused?: string) => this.accessTokenOf(accountId, refused)
      const backend: SyncStorageBackend = this.deps.createBackend
        ? this.deps.createBackend(backendId, accountId, getAccessToken)
        : targetsOwnRelay && ownRelay?.supportsSync
          ? new YuyuCloudSyncBackend({
              id: backendId,
              syncBaseUrl: `${ownRelay.url.replace(/\/+$/, '')}/v1/sync`,
              getAccessToken: () => ownRelay.getAccessKey(),
              deviceId: this.deps.getDeviceId(),
              ...((ownRelay.fetch ?? this.deps.fetch)
                ? { fetch: ownRelay.fetch ?? this.deps.fetch }
                : {}),
            })
          : new YuyuCloudSyncBackend({
              accountUrl: this.deps.accountBaseUrl ?? ACCOUNT_URL,
              accountId,
              getAccessToken,
              deviceId: this.deps.getDeviceId(),
              ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
            })

      const accountDir = acct.dir
      // Isolate cursor, ETag, and backup state per storage endpoint so editing a self-hosted relay's
      // URL under the same relay ID never reuses a stale cursor against a different vault.
      const backendIdentity =
        targetsOwnRelay && normalizedOwnRelayUrl
          ? `${backendId}\0${normalizedOwnRelayUrl}`
          : backendId
      const backendDir =
        backendId === OFFICIAL_BACKEND_ID
          ? accountDir
          : join(
              accountDir,
              'backends',
              createHash('sha256').update(backendIdentity).digest('hex').slice(0, 16),
            )
      if (backendId !== OFFICIAL_BACKEND_ID && backendIdentity !== backendId) {
        const legacyDir = join(
          accountDir,
          'backends',
          createHash('sha256').update(backendId).digest('hex').slice(0, 16),
        )
        await this.migrateLegacyBackendDirIfNeeded(legacyDir, backendDir)
      }
      if (this.stopped) return null

      if (acct.setupVault?.backend !== key) acct.setupVault = { backend: key, generation: 0 }
      const nextManager = new ConfigSyncManager({
        accountId,
        setupVault: acct.setupVault,
        deviceId: this.deps.getDeviceId(),
        dataDir: backendDir,
        keyStore: this.keyStore,
        backend,
        adapter: this.deps.adapter,
        peerNotifier: this.createPeerNotifier(acct),
        deviceNames: async () => {
          await this.refreshDeviceNames(acct)
          return acct.deviceNames ?? new Map()
        },
        onFolderRestore: async () => {
          await this.emitChanged(acct)
        },
        enabledDomains: enabledDomainsFromConfig(acct.config),
        optionalDomains: acct.config.optionalDomains,
        requireExecutableGate: acct.config.requireExecutableGate,
        isSyncEnabled: () => this.maySync(acct),
        maxBackups: SYNC_MAX_BACKUPS,
        now: this.now,
        ...(this.deps.log ? { log: this.deps.log } : {}),
      })

      this.reconcilePeerListening(acct, nextManager)

      this.snapshotRetries = new SnapshotRetries(backendDir, accountId)
      this.manager = nextManager
      this.managerKey = key
      return nextManager
    })
  }

  private async migrateLegacyBackendDirIfNeeded(
    legacyDir: string,
    targetDir: string,
  ): Promise<void> {
    if (legacyDir === targetDir) return
    try {
      await access(targetDir)
      return
    } catch {
      // Target endpoint directory does not exist yet; check for legacy ID-only state to migrate.
    }
    try {
      await access(legacyDir)
    } catch {
      return
    }
    try {
      await mkdir(dirname(targetDir), { recursive: true, mode: 0o700 })
      await rename(legacyDir, targetDir)
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'EEXIST' || code === 'ENOTEMPTY') return
      this.deps.log?.warn(
        `Failed to migrate legacy sync backend directory: ${syncErrorKind(error)}`,
      )
    }
  }

  private async requireManager(acct: AccountSync): Promise<ConfigSyncManager> {
    if (this.needsAccountConfirm(acct)) {
      throw new ConfigSyncServiceError('account_confirm', ACCOUNT_CONFIRM_MESSAGE)
    }
    const manager = await this.managerOf(acct)
    this.requireCurrent(acct)
    this.requireNoReset(acct)
    if (!manager)
      throw new Error(
        this.resolveConfiguredBackendUnavailableError(acct) ?? 'Config sync manager is unavailable',
      )
    return manager
  }

  private async runSyncInternal(
    acct: AccountSync,
    manager: ConfigSyncManager,
    options: SyncRunOptions = {},
  ): Promise<void> {
    if (!options.automatic && this.automaticSync) await this.automaticSync.catch(() => {})
    if (!this.maySync(acct) || acct.syncing) return
    acct.syncing = true
    this.auto?.began()
    // It throws only for what does not read here, before it asks the cloud for anything.
    let outcome: AutoSyncOutcome = 'retry'
    this.lacksToken = false
    try {
      await this.emitChanged(acct)
      const result = await manager.sync(options)
      outcome = outcomeOf(result)
      if (this.manager !== manager || this.stopped) return
      const status = await manager.getStatus()
      // No token to be had, as without the network, says nothing against the sign-in.
      acct.isOffline = this.lacksToken && status.errorCode === 'unauthorized'
      const errorCode = acct.isOffline ? 'network' : status.errorCode
      outcome = outcomeOf(result, errorCode)
      this.autoSyncStoppedBy = errorCode && AUTO_SYNC_STOPS.has(errorCode) ? errorCode : null
      if (result.status === 'error') {
        acct.lastError = result.error ?? 'Config sync failed'
      } else if (result.status === 'pro_required') {
        acct.lastError = 'pro_required'
      } else if (result.status !== 'disabled') {
        acct.lastError = null
      }
    } catch (error) {
      if (this.manager === manager && !this.stopped) {
        acct.lastError = error instanceof Error ? error.message : String(error)
      }
    } finally {
      acct.syncing = false
      this.auto?.ended(outcome)
    }
  }

  private async refreshDeviceNames(acct: AccountSync): Promise<void> {
    const list = this.deps.getAccountClients
    if (!list || (acct.deviceNamesExpireAt ?? 0) > this.now()) return
    if (acct.deviceNameLookup) return acct.deviceNameLookup
    acct.deviceNameLookup = list()
      .then((clients) => {
        if (this.activeAccountId() !== acct.accountId) return
        const names = new Map<string, string>()
        // The account lists the newest sign-in first. Its ID differs from the installation ID.
        for (const { deviceId, name, kind } of clients) {
          if (!deviceId || names.has(deviceId) || (kind !== 'desktop' && kind !== 'daemon'))
            continue
          names.set(deviceId, normalizeClientName(name) ?? '')
        }
        acct.deviceNames = names
        acct.deviceNamesExpireAt = this.now() + DEVICE_NAMES_TTL_MS
      })
      .catch(() => {
        // Keep the last good list offline, and avoid retrying on every status read.
        acct.deviceNamesExpireAt = this.now() + 60_000
      })
      .finally(() => {
        delete acct.deviceNameLookup
      })
    return acct.deviceNameLookup
  }

  private async buildState(acct: AccountSync): Promise<ConfigSyncState> {
    // Look names up before taking the snapshot: a conflict can be settled during the request.
    // Keep the last names during the 'syncing' broadcast so a lookup never delays a round.
    const active = this.maySync(acct) ? this.activeManagerOf(acct) : null
    if (
      this.deps.getAccountClients &&
      !acct.syncing &&
      active &&
      ((await active.needsPeerNames()) || (await active.listPendingApprovals()).length > 0) &&
      this.maySync(acct) &&
      this.activeAccountId() === acct.accountId
    ) {
      await this.refreshDeviceNames(acct)
      if (this.storageAccountId() !== acct.accountId) return this.getState()
    }
    const accountStatus = this.deps.getAccountStatus()
    const cloudEnabled = this.deps.isCloudEnabled()
    const plan = resolveConfigSyncPlan(accountStatus, cloudEnabled)
    const blocked = acct.reset || acct.resetTask
    const key = blocked
      ? null
      : await this.keyStore
          .loadKey(acct.accountId)
          .catch((error: unknown) => (error instanceof UnreadFileError ? error : null))
    const unreadKey = key instanceof UnreadFileError ? key : null
    const keyEntry = key instanceof UnreadFileError ? null : key
    // A key that does not read now is still there: asking for a new one would invite a reset.
    const keyInitialized = key !== null
    const keyFingerprint = keyEntry ? masterKeyFingerprint(keyEntry.masterKey) : null
    const manager = blocked ? null : this.activeManagerOf(acct)
    const retries = manager && this.snapshotRetries
    const summary = manager ? await manager.getStatus() : null
    const stats = manager
      ? await manager.getObjectStats()
      : { objectCount: 0, syncedDomainCount: 0 }
    const approvals = manager ? await manager.listPendingApprovals() : []
    const rawConflicts = manager ? await manager.listConflicts() : []
    const copyable = await manager?.copyableConflictIds(rawConflicts)
    // The status says why they cannot be read.
    const snapshots = manager ? await manager.listBackups().catch(() => []) : []
    const remoteBotBackups = manager ? await manager.listRemoteBotBackups() : []
    const notices = manager ? await manager.listPeerConflictNotices() : []
    const localDeviceName = this.deps.getDeviceName()
    const names = new Map(acct.deviceNames)
    for (const { homeDeviceId, homeHostName } of remoteBotBackups) {
      if (homeDeviceId && homeHostName && !names.get(homeDeviceId)) {
        names.set(homeDeviceId, normalizeClientName(homeHostName) ?? '')
      }
    }
    // The ID of a computer tells its user nothing.
    const pendingApprovals = approvals.map((approval) => ({
      ...approval,
      sourceDevice: names.get(approval.sourceDevice ?? '') || null,
    }))

    const conflicts = groupConflicts(rawConflicts).map((group): ConfigSyncConflictItem => {
      const { conflict: c, pair, halves } = group
      const known = pair && manager?.knownItem(pair.provider)
      const isKeyAlone = pair !== undefined && !halves?.provider
      const title = isKeyAlone ? syncItemTitle(c.itemId, known) : conflictTitleOf(c)
      const maskName =
        pair &&
        manager?.providerNameMask(
          pair,
          halves?.provider?.localValue,
          halves?.provider?.remoteValue,
          halves?.key?.localValue,
          halves?.key?.remoteValue,
        )
      // Bind both buttons to the credentials displayed, without exposing a key or checksum.
      const pluginId =
        c.domain === 'secrets' && c.itemId.startsWith('plugin-secret:')
          ? c.itemId.slice('plugin-secret:'.length)
          : undefined
      const plugin = pluginId ? this.deps.adapter.pluginConflictPreview?.(pluginId) : undefined
      const preview = (side: 'localValue' | 'remoteValue'): string => {
        if (pluginId && side === 'localValue') {
          if (plugin?.deleted) return ''
          return plugin?.values
            ? conflictPreview('secrets', { kind: 'plugin_secret', pluginId, values: plugin.values })
            : t('marketKeys.pluginUnavailable')
        }
        const provider = halves?.provider ? halves.provider[side] : known
        return maskName && provider
          ? providerPreview(provider, halves?.key?.[side], maskName)
          : conflictPreview(c.domain, c[side])
      }
      return {
        ...hostKeysOf(c),
        id: plugin
          ? conflictChoiceId(c.id, plugin.version, c.remoteChecksum)
          : (skillChoiceId(c) ?? c.id),
        domain: c.domain,
        itemId: c.itemId,
        ...(c.entry ? { entry: c.entry } : {}),
        title: maskName ? maskName(title) : title,
        detectedAt: c.detectedAt,
        localUpdatedAt: c.localUpdatedAt,
        remoteUpdatedAt: c.remoteUpdatedAt,
        localDeviceName,
        remoteDeviceName: names.get(c.remoteDeviceId ?? '') ?? '',
        localPreview: preview('localValue'),
        remotePreview: preview('remoteValue'),
        canKeepBoth: copyable?.has(c.id) ?? false,
        ...(halves?.key &&
        halves.key.remoteChecksum !== 'deleted' &&
        halves.key.localChecksum !== 'deleted'
          ? { mayUseRemoteKey: true }
          : {}),
        // Without its key a provider is still there.
        ...((pluginId ? plugin?.deleted : c.localChecksum === 'deleted' && !isKeyAlone)
          ? { localDeleted: true }
          : {}),
        ...(c.remoteChecksum === 'deleted' && !isKeyAlone ? { remoteDeleted: true } : {}),
      }
    })
    // By item, since a bookmark is in two domains and a provider has its key beside it.
    const pausedTitles = new Map<string, string>()
    for (const { domain, itemId, value } of summary?.pausedItems ?? []) {
      const pair = providerPairOf(domain, itemId)
      if (manager && pair) {
        const title = syncItemTitle(itemId, manager.knownItem(pair.provider))
        pausedTitles.set(pair.provider.itemId, manager.providerNameMask(pair, value)(title))
      } else {
        const item = { domain, itemId, localValue: value, remoteValue: null }
        pausedTitles.set(itemId, conflictTitleOf(item))
      }
    }

    const quotaBytes =
      acct.config.backendId !== OFFICIAL_BACKEND_ID
        ? (summary?.quotaBytes ?? null)
        : (summary?.quotaBytes ??
          (accountStatus.state === 'signed-in' && accountStatus.plan
            ? accountStatus.plan.storageBytes
            : plan === 'pro'
              ? PRO_DEFAULT_QUOTA_BYTES
              : plan === 'free'
                ? FREE_DEFAULT_QUOTA_BYTES
                : null))

    const managePlanUrl =
      accountStatus.state === 'signed-in'
        ? accountStatus.manageUrl
        : `${(this.deps.accountBaseUrl ?? ACCOUNT_URL).replace(/\/+$/, '')}/account/`

    const availableBackends = this.listAvailableBackends()
    const failure = acct.reset && !acct.resetTask ? resetError(acct) : null
    const syncError = summary?.errorCode ?? null
    const isOffline = acct.isOffline && syncError === 'unauthorized'
    // A stale settings page must not dismiss a different account's or a later reset.
    const pendingResetId =
      failure?.code === 'reset_unconfirmed'
        ? (acct.pendingResetId ??= randomBytes(16).toString('hex'))
        : undefined
    const unavailable =
      !blocked && acct.config.enabled
        ? this.resolveConfiguredBackendUnavailableError(acct, availableBackends)
        : null
    const derivedStatus: SyncStateKind =
      failure || unavailable || (unreadKey && acct.config.enabled)
        ? 'error'
        : acct.resetTask || acct.syncing
          ? 'syncing'
          : this.needsAccountConfirm(acct) && (acct.config.enabled || acct.confirmRequested)
            ? 'account_confirm'
            : !acct.config.enabled
              ? 'disabled'
              : !keyInitialized
                ? 'locked'
                : (summary?.state ?? 'idle')

    const enabledCoreCount = CONFIG_SYNC_CORE_DOMAINS.filter(
      (d) => acct.config.coreDomains[d],
    ).length

    return {
      enabled: !blocked && acct.config.enabled && !unavailable,
      status: derivedStatus,
      plan,
      cloudOff: !cloudEnabled,
      keyInitialized,
      keyFingerprint,
      lastKeyVerifiedAt: acct.config.lastKeyVerifiedAt,
      lastSyncAt: summary?.lastSyncAt ?? null,
      vaultGeneration: summary?.vaultGeneration || acct.lastVaultGeneration,
      objectCount: stats.objectCount,
      syncedDomainCount: stats.syncedDomainCount > 0 ? stats.syncedDomainCount : enabledCoreCount,
      usedBytes: summary?.usedBytes ?? 0,
      quotaBytes,
      coreDomains: { ...acct.config.coreDomains },
      optionalDomains: { ...acct.config.optionalDomains },
      botPersonasBackupOnly: acct.config.botPersonasBackupOnly,
      remoteBotBackups,
      backendId: acct.config.backendId,
      availableBackends,
      relayPushEnabled: acct.config.relayPushEnabled,
      autoTrustPairedKeyHandoff: acct.config.autoTrustPairedKeyHandoff,
      requireExecutableGate: acct.config.requireExecutableGate,
      pendingApprovals,
      conflicts,
      peerConflictNotices: notices.map(({ id, sourceDeviceId, slot }) => ({
        id,
        slot,
        deviceName: names.get(sourceDeviceId) ?? '',
      })),
      pausedItems: [...pausedTitles.values()],
      snapshots,
      snapshotRetries: retries ? await retries.summaries(snapshots) : [],
      maxSnapshots: SYNC_MAX_BACKUPS,
      handoff: acct.handoff ? { ...acct.handoff } : null,
      onlinePeers: this.deps.listOnlinePeers?.() ?? [],
      managePlanUrl,
      issues: summary?.issues ?? [],
      error:
        acct.configNotice ??
        failure?.message ??
        unavailable ??
        (acct.config.backendId === OFFICIAL_BACKEND_ID ? this.deps.officialUnavailable : null) ??
        unreadKey?.message ??
        acct.lastError ??
        summary?.error ??
        null,
      errorCode: failure?.code ?? (isOffline ? 'network' : syncError),
      ...(pendingResetId ? { pendingResetId } : {}),
      ...(keyInitialized && acct.config.resumeAfterReset ? { resumeAfterReset: true } : {}),
    }
  }

  private broadcast(state: ConfigSyncState): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        this.deps.log?.warn(`Config sync listener failed: ${syncErrorKind(error)}`)
      }
    }
  }

  private async emitChanged(acct: AccountSync): Promise<ConfigSyncState> {
    const state = await this.buildState(acct)
    if (!this.stopped && this.storageAccountId() === acct.accountId) this.broadcast(state)
    this.auto?.update()
    return state
  }
}
