// 配置同步统一编排管理器：串联密钥存储、E2EE 加密内核、白名单提供器、
// 细粒度合并与本地备份、可执行资产确认门禁、可插拔存储后端以及在线主机热推通知。

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DEFAULT_BOT_LIMITS, isBotSyncMode } from '@shared/bots'
import type { SyncUnavailableScope } from '@shared/config-sync-bridge'
import {
  CONFIG_SYNC_COLLECTION_DOMAINS,
  CONFIG_SYNC_DOMAINS,
  CONFIG_SYNC_OPTIONAL_KEYS,
  CONFIG_SYNC_SCHEMA_VERSION,
  decodeSyncItemId,
  DEFAULT_SYNC_OPTIONAL_DOMAINS,
  encodeSyncItemId,
  isConflictNoticeGroup,
  SYNC_MAX_BACKUPS,
  type ConfigSyncBotTakeoverFallback,
  type ConfigSyncConflictStrategy,
  type ConfigSyncDomain,
  type PendingExecutableApproval,
  type SyncBackupSnapshot,
  type SyncErrorCode,
  type SyncConflictCopy,
  type SyncDeleteResult,
  type SyncedRemoteBotBackup,
  type SyncIssue,
  type SyncIssueReason,
  type SyncOptionalDomains,
  type SyncPeerChangeEntry,
  type SyncPeerChangeNotification,
  type SyncPeerNotifier,
  type SyncPutResult,
  type SyncRemoteItemMeta,
  type SyncStateKind,
  type SyncStatusSummary,
  type SyncStorageBackend,
} from '@shared/config-sync'
<<<<<<< HEAD
import type { ProviderEndpoints } from '@shared/providers'
import { isGivenFor, keyOriginsOf } from '@shared/yuyu/key-origins'
import { providerNameMask } from '@shared/yuyu/provider-secrets'
import {
  isSameProviderChoice,
  modelsHere,
  providerChoiceOf,
  type ModelsHere,
} from '@shared/yuyu/provider-choices'
import {
  resolveProfileFields,
  type MarketKeys,
  type MarketKeyValues,
  type PluginVersionCheck,
} from '../market-keys'
import { readJsonFile } from '../json-file'
import { t } from '../i18n'
import {
  folderScope,
  isUntouchedItem,
  optionalDomainKeyOf,
  scopeOfItem,
  SINGLETON_ITEM_IDS,
  SyncGaps,
} from './availability'
import { SyncBackendError, type SyncBackendErrorCode } from './cloud-backend'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { readJsonFile, writeFileAtomic } from '../json-file'
import { SyncBackendError } from './cloud-backend'
=======
import { normalizeMemoryProvidersConfig } from '@shared/plugin-memory'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { readJsonFile, writeFileAtomic } from '../json-file'
import { SyncBackendError } from './cloud-backend'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import {
  decodeKeyHandoff,
  decodeRecoveryCode,
  decryptSyncJson,
  encodeKeyHandoff,
  encodeRecoveryCode,
  encryptSyncJson,
  generateMasterKey,
  masterKeyFingerprint,
<<<<<<< HEAD
  syncKeyId,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  SyncCryptoError,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  type SyncKeyStore,
} from './crypto'
import { approvalIdFor, ExecutableApprovalGate, inspectExecutableCandidate } from './gate'
import {
  canCopyConflictValue,
  computeSyncChecksum,
  createActiveRecord,
  createTombstoneRecord,
  mergeCollectionItem,
  mergeScalarFields,
  pruneExpiredTombstones,
  SyncBackupStore,
  withoutLaterFields,
  type CollectionItemRecord,
  type ScalarFieldMap,
  type MergeScalarFieldsResult,
  type ScalarFieldRecord,
} from './merge'
import {
  assertNoSensitiveLeak,
  assertSafeSecretsVaultItem,
  CLIENT_PREFS_KEYS,
  exportPortableWorkspace,
  extractPortableSettings,
  isAddedAgentEnv,
  isClearedSetting,
  prepareBotPersonaForApply,
  prepareRoutineForApply,
  sanitizeOwnRelay,
  sanitizeSshCredential,
  sanitizeThemeItem,
  sanitizeThemeTweakItem,
  syncItemTitle,
  localOriginals,
  type ExportedSyncItems,
  type LocalOriginals,
  type LocalBotOwnerIdentity,
  type LocalSyncInput,
  portableProviderKey,
  type PortableBotPersonaItem,
  type PortableClientPrefsItem,
  type PortableRoutineItem,
  type PortableSecretItem,
  type PortableTasksBoardItem,
  type PortableThemeItem,
  type SyncProviderOptions,
  PORTABLE_SETTINGS_SECTIONS,
} from './provider'
import {
  besideItem,
  hasSameHosts,
  omitLegacyHeaders,
  providerPairOf,
  renameWithLegacyListing,
  type BesideItem,
  type ProviderPair,
} from './provider-pairs'
import {
  contentOf,
  hasPlaces,
  placeNameOf,
  SyncRanges,
  updatedAtOf,
  valueAt,
  type KnownPlace,
} from './read-ranges'
import { writeForSync, type FolderIssue, type SyncedFilesLoss } from './synced-files'

const STATE_FILE_VERSION = 1
const STATE_FILE_MODE = 0o600
<<<<<<< HEAD
/** How many rounds may follow each other while writes keep finding the cloud changed. */
const DEFAULT_MAX_ROUNDS = 3

type CollectionDomain = Exclude<ConfigSyncDomain, 'settings'>

/** yuyu: A key given for other addresses than its provider has here. */
const OTHER_ADDRESSES = 'other_addresses'

/** Deferrals that only another change can end, so they are not tried again every round. */
const PERMANENT_DEFERRALS: ReadonlySet<string> = new Set([
  'single_host_remote_owner',
  'relocated_to_other_host',
  'backup_only',
  'unmapped_bot',
  'not_visible',
  'plugin_field_conflict',
])

/** Deferrals where the copy here differs from the cloud's on purpose. */
const BOT_OWNERSHIP_DEFERRALS: ReadonlySet<string> = new Set([
  'single_host_remote_owner',
  'relocated_to_other_host',
  'backup_only',
])

/** Folders the user can repair, by the domain the settings page names them with. */
const FOLDER_SCOPES: Partial<Record<SyncUnavailableScope, ConfigSyncDomain>> = {
  themes: 'themes',
  'theme-tweaks': 'themes',
  'optional.botPersonas': 'optional',
  'commandsRoles.commands': 'commands-roles',
  'commandsRoles.roles': 'commands-roles',
  workflows: 'workflows',
}

/** The domains of the content the agent host keeps, for what it cannot write. */
const HOST_SCOPES: Partial<
  Record<SyncUnavailableScope, { domain: CollectionDomain; optional?: keyof SyncOptionalDomains }>
> = {
  plugins: { domain: 'plugins' },
  'skills.custom': { domain: 'skills' },
  memory: { domain: 'memory' },
  'optional.botPersonas': { domain: 'optional', optional: 'botPersonas' },
  'optional.routines': { domain: 'optional', optional: 'routines' },
  'optional.modelProviders': { domain: 'optional', optional: 'modelProviders' },
  tasksBoard: { domain: 'tasks-board' },
}
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
const DEFAULT_MAX_CONFLICT_RETRIES = 3
const SAFE_CONFLICT_STEM_RE = /^[a-zA-Z0-9._-]+$/
const MAX_CONFLICT_STEM_LEN = 120
=======
const DEFAULT_MAX_CONFLICT_RETRIES = 3
const SAFE_CONFLICT_STEM_RE = /^[a-zA-Z0-9._-]+$/
const MAX_CONFLICT_STEM_LEN = 120
const MODEL_PROVIDER_PREFIX = 'model-provider:'
const PROVIDER_KEY_PREFIX = 'provider-key:'
/** Preferences every device has from the start, which a first sync takes from the cloud. */
const PREFERENCE_ITEM_IDS: ReadonlySet<string> = new Set([
  '_kettu-builtin',
  '_builtin-disabled',
  'relay-prefs:default',
  'prefs:default',
])
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

/** 应用到本机的增量变更批次（经脱敏、合并与可执行门禁过滤）。 */
export interface SyncApplyBatch {
  settings: Record<string, unknown>
  upserts: Array<{ domain: Exclude<ConfigSyncDomain, 'settings'>; itemId: string; value: unknown }>
  expectedPluginSecrets?: MarketKeyValues
  pluginChoiceCurrent?: PluginVersionCheck
  providerKeyHolds?: Array<{ id: string; waiting: boolean }>
  deletes: Array<{ domain: Exclude<ConfigSyncDomain, 'settings'>; itemId: string }>
}

/** Per-item apply status returned by a local sync adapter after applying remote changes. */
export type SyncApplyItemStatus = 'applied' | 'deferred' | 'failed'

/** Per-item outcome for an upsert or delete inside `SyncApplyBatch`. */
export interface SyncApplyItemOutcome {
  domain: Exclude<ConfigSyncDomain, 'settings'>
  itemId: string
  status: SyncApplyItemStatus
  reason?: string
}

/** Optional per-item result returned by `LocalSyncAdapter.applyRemoteChanges`. */
export interface SyncApplyResult {
  upserts?: SyncApplyItemOutcome[]
  deletes?: SyncApplyItemOutcome[]
}

/** 快照回滚上下文：显式限定参与回滚的同步域与可选扩展开关，防止误触未启用域。 */
export interface SyncRestoreContext {
  domains?: readonly ConfigSyncDomain[]
  optionalDomains?: Partial<SyncOptionalDomains>
}

/**
 * 本地工作区数据读写适配器：将主进程/host 的配置存储与配置同步引擎解耦。
 */
export interface LocalSyncAdapter {
  capturePluginVersions?(): PluginVersionCheck | null
  pluginClearState?: MarketKeys['pluginClearState']
  pluginConflictPreview?(id: string): ReturnType<MarketKeys['pluginConflictPreview']> | undefined
  /** An unchanged key is absent from sync state after a restart. */
  providerKeyForMasking?(id: string): string | undefined
  /** 读取当前本机待导出的数据源（由同步 provider 负责白名单提取与脱敏）。 */
  readLocalInput(canReloadFolder?: (name: string) => boolean): Promise<LocalSyncInput>
  /** Read only the workflows in question without flushing stores or advancing sync state. */
  readConflictWorkflows?(ids: ReadonlySet<string>): Promise<LocalSyncInput>
  /** 将经过合并与审批门禁的远端增量变更落盘到本机。 */
  applyRemoteChanges(batch: SyncApplyBatch): Promise<SyncApplyResult | void>
<<<<<<< HEAD
  /** Every time a file this adapter reads was lost, replaced by an older copy or moved aside. */
  losses?(): Promise<SyncedFilesLoss[]>
  writeConflictBothCopy?: (params: {
    domain: ConfigSyncDomain
    itemId: string
    remoteValue: unknown
    remoteDeviceLabel: string
  }) => Promise<void>
  recoverSyncedSettings?(): Promise<boolean>
  resumeRestoredFolders?(issues: readonly FolderIssue[]): Promise<boolean>
  /**
   * A value from the cloud as it would read back here once taken over, or undefined when this
   * version does not accept it. `key` is a setting, or `section.field` for one field of a section.
   */
  settingHere?(key: string, value: unknown): unknown
  /** What the cloud has of the lost files is here again. */
  lostContentReturned?(): Promise<void>
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  /**
   * Gives a local model provider another id, along with its key and everything that refers to it.
   * Rejects, leaving the provider as it was, when it cannot.
   */
  moveModelProvider?(fromId: string, toId: string): Promise<void>
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  /** 回滚时将快照中的完整导出状态写回本机。 */
  restoreBackupState(snapshotState: ExportedSyncItems, context?: SyncRestoreContext): Promise<void>
}

interface ConflictNotice {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
}

// One slot per writer and recipient. Repeated conflicts never grow the vault by one item each.
function noticeGroupId(source: string, target: string): string {
  return 'conflict-notice-' + computeSyncChecksum([source, target])
}

interface SyncedSettingsGroupPayload {
  conflictNotice?: ConflictNotice
  kind: 'settings_group'
  groupId: string
  fields: ScalarFieldMap
}

function isEmptyNoticeGroup(groupId: string, payload: SyncedSettingsGroupPayload): boolean {
  return (
    payload.kind === 'settings_group' &&
    payload.groupId === groupId &&
    !!payload.fields &&
    typeof payload.fields === 'object' &&
    !Array.isArray(payload.fields) &&
    Object.keys(payload.fields).length === 0
  )
}

function readConflictNotice(
  groupId: string,
  payload: SyncedSettingsGroupPayload,
): ConflictNotice | null {
  const notice = payload.conflictNotice
  if (
    !isEmptyNoticeGroup(groupId, payload) ||
    !notice ||
    typeof notice.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(notice.id) ||
    typeof notice.sourceDeviceId !== 'string' ||
    !notice.sourceDeviceId.trim() ||
    typeof notice.targetDeviceId !== 'string' ||
    !notice.targetDeviceId.trim() ||
    notice.sourceDeviceId === notice.targetDeviceId ||
    noticeGroupId(notice.sourceDeviceId, notice.targetDeviceId) !== groupId
  )
    return null
  const { id, sourceDeviceId, targetDeviceId } = notice
  return { id, sourceDeviceId, targetDeviceId }
}

interface SyncedCollectionItemPayload {
  kind: 'collection_item'
  itemId: string
  value: unknown
  lamport: number
  updatedAt: number
  deviceId: string
  baseChecksum: string | null
  /** yuyu: Of a provider or its key, see `BesideItem`. */
  keyFollows?: boolean
  keyOrigins?: string[]
  editedModels?: string[]
  presetOrigins?: string[]
}

interface StagedExecutableEntry {
  approvalId: string
  domain: Exclude<ConfigSyncDomain, 'settings'>
  itemId: string
  value: unknown
  record: CollectionItemRecord
}

interface PersistedSettingsGroupState {
  etag: string | null
  revision: number
  /** 远端实际存储使用的传输层键名（兼容编码键与历史未编码键）。 */
  remoteItemId?: string
  /** True while local field changes have not yet been confirmed by a successful remote PUT. */
  pendingUpload?: boolean
<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  /**
   * Remote-winning field records from a confirmed push conflict merge that have not yet been
   * applied to the local adapter. Replayed before local reconciliation on the next sync round so
   * unapplied local values are never mistaken for fresh user edits.
   */
  pendingApplyFields?: ScalarFieldMap
=======
  /**
   * Remote-winning field records from a confirmed push conflict merge that have not yet been
   * applied to the local adapter. Replayed before local reconciliation on the next sync round so
   * unapplied local values are never mistaken for fresh user edits.
   */
  pendingApplyFields?: ScalarFieldMap
  /**
   * Item ids of `ITEM_MERGED_SETTINGS` last known to be in the cloud. One that a newer value leaves
   * out was cleared there, while one that is not listed was never synced and stays.
   */
  syncedItems?: Record<string, string[]>
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  fields: ScalarFieldMap
}

interface PersistedItemState extends BesideItem {
  /** Before editing client preferences, so a retry can still tell which fields both sides changed. */
  preferenceBase?: Record<string, unknown>
  etag: string | null
  revision: number
  /** 远端实际存储使用的传输层键名（兼容 `_e1_`/`_h1_` 编码键、安全短键与历史插件后端未编码键）。 */
  remoteItemId?: string
  /** 为 true 时表示远端条目被门禁挂起/拒绝，未落盘到本机，绝不视为本机删除反向删云端。 */
  gated?: boolean
  /**
   * Set when a remote item could not be applied locally yet (`'deferred'` e.g. unmapped project,
   * `'failed'` for transient write failure). Never tombstoned as a local deletion; retried on
   * subsequent syncs until applied.
   */
  pendingApply?: 'deferred' | 'failed'
  /** Machine-readable reason recorded alongside `pendingApply` (e.g. `single_host_remote_owner`). */
  pendingApplyReason?: string
<<<<<<< HEAD
  /** What this computer had when the item could not be written; null for nothing. */
  pendingLocalChecksum?: string | null
  /** A checksum alone cannot tell a listing drop from a user edit during a failed write. */
  pendingProvider?: unknown
  /** Local checksum after applying a remote record that intentionally omitted local-only fields. */
  preservedLocalChecksum?: string
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  /**
   * Set when a remote deletion tombstone could not be applied locally yet (`'deferred'` e.g.
   * external memory backend or unmapped project, `'failed'` for transient delete failure).
   * Retried on subsequent syncs and prevents `reconcileLocalCollections()` from resurrecting the
   * undeleted local item.
   */
  pendingDeleteApply?: 'deferred' | 'failed'
  /** Machine-readable reason recorded alongside `pendingDeleteApply`. */
  pendingDeleteApplyReason?: string
=======
  /**
   * Set when a remote deletion tombstone could not be applied locally yet (`'deferred'` e.g.
   * external memory backend or unmapped project, `'failed'` for transient delete failure).
   * Retried on subsequent syncs and prevents `reconcileLocalCollections()` from resurrecting the
   * undeleted local item.
   */
  pendingDeleteApply?: 'deferred' | 'failed'
  /** Machine-readable reason recorded alongside `pendingDeleteApply`. */
  pendingDeleteApplyReason?: string
  /**
   * Checksum of the local item a pending apply or delete replaces, null when there was none. Other
   * local content by the time of the retry was never synced, so the retry must not touch it.
   */
  pendingLocalChecksum?: string | null
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  /** True while local record changes or deletions have not yet been confirmed by the backend. */
  pendingUpload?: boolean
  /** Deleted because its project goes by another key now, where the content already is. */
  moved?: boolean
  /** True while an unresolved conflict holds this item from automatic reconcile, upload, or tombstone. */
  conflictHold?: boolean
  /**
   * AES-256-GCM ciphertext (base64) holding a pending `secrets` item value at rest so `state.json`
   * never persists plaintext secret payloads.
   */
  encryptedValue?: string
  record: CollectionItemRecord
}

interface PersistedConflictCopy extends SyncConflictCopy {
  /** Keep both sides under the conflict hold until this computer approves the remote one. */
  pendingChoice?: { id: string; strategy: 'remote' | 'both' }
  /**
   * AES-256-GCM ciphertext (base64) holding `{ localValue, remoteValue }` for an unresolved
   * `secrets` conflict at rest so `state.json` never persists plaintext secret payloads.
   */
  encryptedValues?: string
  /** yuyu: What stands beside the cloud's version. */
  beside?: BesideItem
}

interface PersistedSyncState {
  version: 1
  vaultGeneration: number
  cursor: number
  lamport: number
  lastSyncAt: number | null
  /** The times of the `losses` already dealt with, told apart by value since the clock may be wrong. */
  knownLosses?: number[]
  /**
   * Settings whose value in the cloud this version cannot hold, with the checksum of the one here.
   * While that one stays as it is, it is no change, so the cloud keeps its own.
   */
  held?: Record<string, string | null>
  /** Settings to take from the cloud in this round whatever they are here. */
  retaken?: string[]
  usedBytes: number | null
  quotaBytes: number | null
  settingsGroups: Record<string, PersistedSettingsGroupState>
  items: Record<string, PersistedItemState>
  /** The cloud still holds headers 0.2.1 would delete on any replacement. Never retain their values. */
  legacyProviderHeaders?: Record<string, true | { names: string[]; seen?: boolean }>
  /** Addresses where an exact key was active here. Never read from a peer or uploaded. */
  localProviderKeys?: Record<string, { checksum: string; origins: string[] }>
  conflicts: PersistedConflictCopy[]
  /** Last remote state. Unsent notices are derived from the open conflicts. */
  noticeGroups: Record<string, UploadItem['entry'] & { notice: ConflictNotice }>
  stagedExecutables: Record<string, StagedExecutableEntry>
  /** What the last round could not sync from here. */
  issues: SyncIssue[]
  /** Broken cloud items, kept until they change, since the cursor has moved past them. */
  remoteIssues: RemoteIssue[]
  /** The folders read so far, under every name they had. */
  places?: Record<string, KnownPlace>
  /** The domains and switches the last round covered. */
  coverage?: string[]
  /** This key has opened or written something in this vault. */
  keyConfirmed?: boolean
}

interface RemoteIssue extends SyncIssue {
  remoteItemId: string
}

type SyncUpsert = SyncApplyBatch['upserts'][number]

/** Before the key of a client preference in `held`, which differs from the setting of that key. */
const HELD_PREF = 'prefs:'

const MEMORY_SETTINGS = 'memory/settings.json'
/** The one item that says which of its values nobody chose, as `unset` does. */
const PREFS_ITEM = 'prefs:default'
/** The first start picks them by what is installed, also when only the settings file was lost. */
const FIRST_START_SETTINGS = ['general.defaultAgent']

/** One pass of pull and push, with what it has gathered so far. */
interface SyncRound {
  masterKey: Uint8Array
  state: PersistedSyncState
  now: number
  pulled: number
  pushed: number
  deleted: number
  conflicts: SyncConflictCopy[]
  backup: SyncBackupSnapshot | null
  issues: Map<string, SyncIssue>
  /** A failed write needs a retry. A restored folder can wait for the next scheduled sync. */
  rerun: false | 'write' | 'folder'
  /** The cursor may not move past this revision, since something above it did not land. */
  holdBelow: number | null
  /** An older relay's list also supplies the cursor needed to open the vault. */
  earlyList?: { since: number; list: Awaited<ReturnType<SyncStorageBackend['list']>> }
  peerChanges: SyncPeerChangeEntry[]
  deferredSettings: Set<string>
}

/** One reading of this computer's content, with what could not be read. */
interface LocalRead {
  exported: ExportedSyncItems
  /** The settings whose value is a default that was never chosen or synced here. */
  unset: ReadonlySet<string>
  /** Client preferences as last synced, which stand in for those unset or held here. */
  knownPrefs: Readonly<Record<string, unknown>>
  originals: LocalOriginals
  /** yuyu: What this computer's providers do not export, by their item. */
  providers: ReadonlyMap<string, LocalProvider>
  gaps: SyncGaps
  ranges: SyncRanges
  gapScopes: SyncUnavailableScope[]
  folderIssues: readonly FolderIssue[]
  unwrittenScopes: readonly SyncUnavailableScope[]
  owner: LocalBotOwnerScope
}

interface LocalProvider {
  endpoints: ProviderEndpoints
  models: ModelsHere
  /** Whether the key here was given for other addresses, which keeps it from use and upload. */
  isKeyHeld: boolean
  isKeyActive: boolean
  headerNames: Set<string>
  headersHeld: boolean
  presetOrigins: string[] | undefined
}

interface IncomingChanges {
  batch: SyncApplyBatch
  remoteSettings: Map<string, ScalarFieldMap>
  /** The entries as they were before this round took the incoming change. */
  touched: Map<string, PersistedItemState | undefined>
  gateRemovals: Array<{ domain: CollectionDomain; itemId: string }>
  wrongKey: boolean
}

type PullOutcome = 'merged' | 'skipped' | 'undecryptable' | 'invalid' | 'blob_missing'

/** Set once the cloud refuses more, for all uploads or only for new items. */
interface UploadLimits {
  all: SyncIssueReason | null
  added: SyncIssueReason | null
}

interface UploadItem {
  domain: ConfigSyncDomain
  itemId: string
  entry: Pick<PersistedItemState, 'etag' | 'revision' | 'remoteItemId' | 'pendingUpload'>
  payload: () => SyncedSettingsGroupPayload | SyncedCollectionItemPayload
  isSame: (remote: unknown) => boolean
  landed: () => void
}

export interface ConfigSyncManagerOptions {
  accountId: string
  /** Setup can outlive the manager when another computer creates the key first. */
  setupVault?: { generation: number }
  deviceId: string
  dataDir: string
  keyStore: SyncKeyStore
  backend: SyncStorageBackend
  adapter: LocalSyncAdapter
  peerNotifier?: SyncPeerNotifier
  enabledDomains?: readonly ConfigSyncDomain[]
  optionalDomains?: Partial<SyncOptionalDomains>
  /** 是否对来自其他设备的可执行资产启用 S6 逐项确认门禁（引擎默认 true 兼容旧单测；主服务默认 false 高信任）。 */
  requireExecutableGate?: boolean
  /** Optional guard invoked at unified sync entrypoints; when false, sync and peer notifications are no-ops. */
  isSyncEnabled?: () => boolean
  providerOptions?: Omit<SyncProviderOptions, 'optionalDomains'>
  onFolderRestore?: () => Promise<void>
  maxRounds?: number
  maxBackups?: number
  now?: () => number
}

export interface SyncRunOptions {
  /** 若服务端因其他设备重置库而提升了代次，传 true 接受新代次并重做全量同步。 */
  acceptGenerationReset?: boolean
}

export interface SyncRunResult {
  status: 'ok' | 'disabled' | 'locked' | 'pro_required' | 'generation_mismatch' | 'error'
  vaultGeneration: number
  serverGeneration?: number
  pulled: number
  pushed: number
  deleted: number
  conflicts: SyncConflictCopy[]
  pendingApprovals: PendingExecutableApproval[]
  backupCreated: SyncBackupSnapshot | null
  error?: string
}

function itemKey(domain: ConfigSyncDomain, itemId: string): string {
  return `${domain}\0${itemId}`
}

function exportedItem(
  exported: ExportedSyncItems,
  domain: CollectionDomain,
  itemId: string,
): unknown {
  const items = exported[domain] as Record<string, unknown>
  return Object.hasOwn(items, itemId) ? items[itemId] : undefined
}

function isFields(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function matchesProjectMetaPreservingOmitted(remote: unknown, local: unknown): boolean {
  if (!isFields(remote) || !isFields(local)) return false
  if (remote.kind !== 'project_meta' || local.kind !== 'project_meta') return false
  if (remote.icon !== undefined && remote.groupName !== undefined) return false
  const projected = { ...local }
  if (remote.icon === undefined) delete projected.icon
  if (remote.groupName === undefined) delete projected.groupName
  return computeSyncChecksum(projected) === computeSyncChecksum(remote)
}

type PluginChoiceCheck = (pluginId: string, remoteChecksum: string) => boolean

function pluginValues(item: unknown, pluginId: string) {
  if (
    !isFields(item) ||
    item.kind !== 'plugin_secret' ||
    item.pluginId !== pluginId ||
    !isFields(item.values) ||
    !Object.values(item.values).every((value) => typeof value === 'string')
  ) {
    throw new Error(t('marketKeys.pluginConflict'))
  }
  return item.values as Record<string, string>
}

/** The setting a name stands for, and which of its fields if it is a section. */
function settingOf(name: string): { key: string; field?: string } {
  const dot = name.indexOf('.')
  const section = name.slice(0, dot)
  if (dot < 0 || !PORTABLE_SETTINGS_SECTIONS.has(section)) return { key: name }
  return { key: section, field: name.slice(dot + 1) }
}

/** The value of a setting here, by its name in `unset` or `held`. */
function valueHere({ exported }: LocalRead, name: string): unknown {
  const { key, field } = settingOf(name.startsWith(HELD_PREF) ? name.slice(HELD_PREF.length) : name)
  const value = exported.settings[key]
  if (field === undefined) return value
  return isFields(value) ? value[field] : undefined
}

function checksumOf(value: unknown): string | null {
  return value === undefined ? null : computeSyncChecksum(value)
}

function bareEtag(etag: string | null): string | null {
  return etag === null ? null : etag.replace(/^W\//, '').replace(/^"|"$/g, '')
}

/** Whether `known` already stands for what the cloud lists. */
function isSameRevision(
  known: { etag: string | null; revision: number },
  meta: SyncRemoteItemMeta,
): boolean {
  if (known.revision !== meta.revision) return false
  return meta.deleted === true || bareEtag(known.etag) === bareEtag(meta.etag)
}

/** Whether this computer has seen later revisions than the vault now has: it lost some. */
function isAheadOf(state: PersistedSyncState, cursor: number): boolean {
  return (
    state.cursor > cursor ||
    Object.values(state.noticeGroups).some((group) => group.revision > cursor) ||
    Object.values(state.settingsGroups).some((group) => group.revision > cursor) ||
    Object.values(state.items).some((item) => item.revision > cursor)
  )
}

/** For a version of an item that says nothing beside it, unlike the one it takes the place of. */
const NOTHING_BESIDE = {
  keyFollows: undefined,
  keyOrigins: undefined,
  editedModels: undefined,
  presetOrigins: undefined,
} satisfies Partial<PersistedItemState>

function clearPendingApply(entry: PersistedItemState): void {
  delete entry.pendingApply
  delete entry.pendingApplyReason
  delete entry.pendingLocalChecksum
  delete entry.pendingProvider
}

function withoutPending(entry: PersistedItemState): PersistedItemState {
  const rest = { ...entry }
  clearPendingApply(rest)
  delete rest.pendingUpload
  return rest
}

interface LocalBotOwnerScope {
  deviceId: string
  hostId?: string | null
}

function isRemoteOwnedSingleHostBot(value: unknown, self: LocalBotOwnerScope): boolean {
  if (!value || typeof value !== 'object') return false
  const rec = value as Partial<PortableBotPersonaItem>
  if (rec.kind !== 'bot_persona') return false
  if (rec.syncMode === 'replica') return false
  if (rec.homeHostId && self.hostId) {
    return rec.homeHostId !== self.hostId
  }
  if (rec.homeDeviceId) {
    return rec.homeDeviceId !== self.deviceId
  }
  return false
}

function isSelfOwnedSingleHostBot(value: unknown, self: LocalBotOwnerScope): boolean {
  if (!value || typeof value !== 'object') return false
  const rec = value as Partial<PortableBotPersonaItem>
  if (rec.kind !== 'bot_persona') return false
  if (rec.syncMode === 'replica') return false
  if (rec.homeHostId && self.hostId) {
    return rec.homeHostId === self.hostId
  }
  if (rec.homeDeviceId) {
    return rec.homeDeviceId === self.deviceId
  }
  return false
}

<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** 匹配带冒号前缀的逻辑键或其超长哈希截断传输键（`_h1_<stem>-...` / `_h1_<stem>_...`）。 */
function hasSyncPrefixToken(itemId: string, prefixWithColon: string): boolean {
  const logical = decodeSyncItemId(itemId) ?? itemId
  if (logical.startsWith(prefixWithColon)) return true
  if (itemId.startsWith(SYNC_HASHED_ITEM_ID_PREFIX)) {
    const stem = prefixWithColon.slice(0, -1).replace(/[^a-zA-Z0-9-]+/g, '-')
    const rest = itemId.slice(SYNC_HASHED_ITEM_ID_PREFIX.length)
    return rest.startsWith(`${stem}-`) || rest.startsWith(`${stem}_`)
  }
  return false
}

/** 解析 `optional` 域条目对应的 4 个可选扩展开关之一；无法识别时返回 null。 */
function optionalDomainKeyOf(itemId: string, value?: unknown): keyof SyncOptionalDomains | null {
  if (value && typeof value === 'object' && 'kind' in value) {
    const kind = (value as { kind?: unknown }).kind
    if (kind === 'bot_persona') return 'botPersonas'
    if (kind === 'routine') return 'routines'
    if (kind === 'ssh_bookmark' || kind === 'ssh_credential') return 'sshBookmarks'
    if (kind === 'model_provider') return 'modelProviders'
  }
  if (hasSyncPrefixToken(itemId, 'bot-persona:')) return 'botPersonas'
  if (hasSyncPrefixToken(itemId, 'routine:')) return 'routines'
  if (
    hasSyncPrefixToken(itemId, 'ssh-bookmark:') ||
    hasSyncPrefixToken(itemId, 'ssh-credential:')
  ) {
    return 'sshBookmarks'
  }
  if (hasSyncPrefixToken(itemId, 'model-provider:')) return 'modelProviders'
  return null
}

/** 判断某集合条目所属托管子域当前是否不可用（如 agent-host 暂未就绪或钥匙串不可读）。 */
function isScopeUnavailable(
  domain: Exclude<ConfigSyncDomain, 'settings'>,
  itemId: string,
  unavailableScopes: ReadonlySet<SyncUnavailableScope>,
): boolean {
  if (unavailableScopes.size === 0) return false
  if (domain === 'plugins') return unavailableScopes.has('plugins')
  if (domain === 'skills' && hasSyncPrefixToken(itemId, 'custom:')) {
    return unavailableScopes.has('skills.custom')
  }
  if (domain === 'memory') {
    if (unavailableScopes.has('memory')) return true
    if (hasSyncPrefixToken(itemId, 'global:')) return unavailableScopes.has('memory.global')
    if (hasSyncPrefixToken(itemId, 'project:')) return unavailableScopes.has('memory.project')
    if (hasSyncPrefixToken(itemId, 'bot:')) return unavailableScopes.has('memory.bot')
    return false
  }
  if (domain === 'tasks-board') return unavailableScopes.has('tasksBoard')
  if (domain === 'secrets') {
    if (hasSyncPrefixToken(itemId, 'ssh-secret:')) return unavailableScopes.has('secrets.ssh')
    const decodedSecretId = decodeSyncItemId(itemId) ?? itemId
    if (decodedSecretId === 'service:cloudflare-token') {
      return unavailableScopes.has('secrets.cloudflare')
    }
    if (
      decodedSecretId === 'service:own-relay-key' ||
      hasSyncPrefixToken(itemId, 'service:own-relay-key:')
    ) {
      return unavailableScopes.has('secrets.ownRelay')
    }
    if (
      hasSyncPrefixToken(itemId, 'provider-key:') ||
      hasSyncPrefixToken(itemId, 'mcp-values:') ||
      hasSyncPrefixToken(itemId, 'mcp-oauth:') ||
      hasSyncPrefixToken(itemId, 'agent-env:') ||
      hasSyncPrefixToken(itemId, 'plugin-secret:') ||
      hasSyncPrefixToken(itemId, 'bot-webhook-secret:') ||
      hasSyncPrefixToken(itemId, 'bot-channel-secret:')
    ) {
      return unavailableScopes.has('secrets.marketKeys')
    }
  }
  if (domain === 'hosts-network' && hasSyncPrefixToken(itemId, 'host-alias:')) {
    return unavailableScopes.has('hostsNetwork.hostAliases')
  }
  if (domain === 'optional') {
    const optKey = optionalDomainKeyOf(itemId)
    if (optKey === 'botPersonas') return unavailableScopes.has('optional.botPersonas')
    if (optKey === 'routines') return unavailableScopes.has('optional.routines')
    if (optKey === 'modelProviders') return unavailableScopes.has('optional.modelProviders')
  }
  return false
}

=======
/** 匹配带冒号前缀的逻辑键或其超长哈希截断传输键（`_h1_<stem>-...` / `_h1_<stem>_...`）。 */
function hasSyncPrefixToken(itemId: string, prefixWithColon: string): boolean {
  const logical = decodeSyncItemId(itemId) ?? itemId
  if (logical.startsWith(prefixWithColon)) return true
  if (itemId.startsWith(SYNC_HASHED_ITEM_ID_PREFIX)) {
    const stem = prefixWithColon.slice(0, -1).replace(/[^a-zA-Z0-9-]+/g, '-')
    const rest = itemId.slice(SYNC_HASHED_ITEM_ID_PREFIX.length)
    return rest.startsWith(`${stem}-`) || rest.startsWith(`${stem}_`)
  }
  return false
}

/** 解析 `optional` 域条目对应的 4 个可选扩展开关之一；无法识别时返回 null。 */
function optionalDomainKeyOf(itemId: string, value?: unknown): keyof SyncOptionalDomains | null {
  if (value && typeof value === 'object' && 'kind' in value) {
    const kind = (value as { kind?: unknown }).kind
    if (kind === 'bot_persona') return 'botPersonas'
    if (kind === 'routine') return 'routines'
    if (kind === 'ssh_bookmark' || kind === 'ssh_credential') return 'sshBookmarks'
    if (kind === 'model_provider') return 'modelProviders'
  }
  if (hasSyncPrefixToken(itemId, 'bot-persona:')) return 'botPersonas'
  if (hasSyncPrefixToken(itemId, 'routine:')) return 'routines'
  if (
    hasSyncPrefixToken(itemId, 'ssh-bookmark:') ||
    hasSyncPrefixToken(itemId, 'ssh-credential:')
  ) {
    return 'sshBookmarks'
  }
  if (hasSyncPrefixToken(itemId, 'model-provider:')) return 'modelProviders'
  return null
}

/** 判断某集合条目所属托管子域当前是否不可用（如 agent-host 暂未就绪或钥匙串不可读）。 */
function isScopeUnavailable(
  domain: Exclude<ConfigSyncDomain, 'settings'>,
  itemId: string,
  unavailableScopes: ReadonlySet<SyncUnavailableScope>,
): boolean {
  if (unavailableScopes.size === 0) return false
  if (domain === 'plugins') return unavailableScopes.has('plugins')
  if (domain === 'skills' && hasSyncPrefixToken(itemId, 'custom:')) {
    return unavailableScopes.has('skills.custom')
  }
  if (domain === 'memory') {
    if (unavailableScopes.has('memory')) return true
    if (hasSyncPrefixToken(itemId, 'global:')) return unavailableScopes.has('memory.global')
    if (hasSyncPrefixToken(itemId, 'project:')) return unavailableScopes.has('memory.project')
    if (hasSyncPrefixToken(itemId, 'bot:')) return unavailableScopes.has('memory.bot')
    return false
  }
  if (domain === 'tasks-board') return unavailableScopes.has('tasksBoard')
  if (domain === 'secrets') {
    if (hasSyncPrefixToken(itemId, 'ssh-secret:')) return unavailableScopes.has('secrets.ssh')
    const decodedSecretId = decodeSyncItemId(itemId) ?? itemId
    if (decodedSecretId === 'service:cloudflare-token') {
      return unavailableScopes.has('secrets.cloudflare')
    }
    if (
      decodedSecretId === 'service:own-relay-key' ||
      hasSyncPrefixToken(itemId, 'service:own-relay-key:')
    ) {
      return unavailableScopes.has('secrets.ownRelay')
    }
    if (
      hasSyncPrefixToken(itemId, 'provider-key:') ||
      hasSyncPrefixToken(itemId, 'mcp-values:') ||
      hasSyncPrefixToken(itemId, 'mcp-oauth:') ||
      hasSyncPrefixToken(itemId, 'agent-env:') ||
      hasSyncPrefixToken(itemId, 'plugin-secret:') ||
      hasSyncPrefixToken(itemId, 'bot-webhook-secret:') ||
      hasSyncPrefixToken(itemId, 'bot-channel-secret:')
    ) {
      return unavailableScopes.has('secrets.marketKeys')
    }
  }
  if (domain === 'hosts-network' && hasSyncPrefixToken(itemId, 'host-alias:')) {
    return unavailableScopes.has('hostsNetwork.hostAliases')
  }
  if (domain === 'optional') {
    const optKey = optionalDomainKeyOf(itemId)
    if (optKey === 'botPersonas') return unavailableScopes.has('optional.botPersonas')
    if (optKey === 'routines') return unavailableScopes.has('optional.routines')
    if (optKey === 'modelProviders') return unavailableScopes.has('optional.modelProviders')
  }
  return false
}

/** Settings applied item by item, where leaving an item out keeps it and only `null` removes it. */
const ITEM_MERGED_SETTINGS: ReadonlySet<string> = new Set(['startModes'])

function itemIdsOf(record: ScalarFieldRecord | undefined): string[] {
  const value = record?.deleted ? null : record?.value
  return typeof value === 'object' && value !== null ? Object.keys(value) : []
}

/** The ids of the items a group's fields hold, for `syncedItems`. */
function settingItemIds(fields: ScalarFieldMap): Record<string, string[]> {
  return Object.fromEntries(
    Object.keys(fields)
      .filter((key) => ITEM_MERGED_SETTINGS.has(key))
      .map((key) => [key, itemIdsOf(fields[key])]),
  )
}

/** A value as the local adapter takes it, with the synced items it no longer has set to `null`. */
function settingToApply(
  group: PersistedSettingsGroupState | undefined,
  key: string,
  value: unknown,
): unknown {
  const next: unknown = structuredClone(value)
  if (!ITEM_MERGED_SETTINGS.has(key) || typeof next !== 'object' || next === null) return next
  const cleared = (group?.syncedItems?.[key] ?? []).filter((id) => !Object.hasOwn(next, id))
  return { ...next, ...Object.fromEntries(cleared.map((id) => [id, null])) }
}

>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** 按功能顶级前缀把 settings 字段分组，减少跨功能区并发修改碰撞。 */
function settingsGroupOf(fieldKey: string): string {
  const dot = fieldKey.indexOf('.')
  if (dot < 0) return 'agent-defaults'
  return fieldKey.slice(0, dot)
}

/** Checksums of the factory defaults, keyed like the exported portable settings. */
function defaultSettingChecksums(): Map<string, string> {
  const defaults: Record<string, unknown> = {
    ...extractPortableSettings(DEFAULT_SETTINGS),
    'memory.providers': normalizeMemoryProvidersConfig(undefined),
  }
  return new Map(
    Object.entries(defaults).map(([key, value]) => [key, computeSyncChecksum(value)] as const),
  )
}

/** The local item's checksum as exported, or null when this device does not have it. */
function exportedChecksum(
  exported: ExportedSyncItems,
  domain: Exclude<ConfigSyncDomain, 'settings'>,
  itemId: string,
): string | null {
  const items = exported[domain] as Record<string, unknown>
  return Object.hasOwn(items, itemId) ? computeSyncChecksum(items[itemId]) : null
}

/** Whether a tracked local item never matched the cloud's, so only this device has it. */
function isNeverSynced(entry: PersistedItemState | undefined): boolean {
  if (!entry) return true
  return (
    entry.revision === 0 &&
    entry.record.baseChecksum === null &&
    !entry.record.deleted &&
    !entry.gated &&
    !entry.pendingApply &&
    !entry.conflictHold
  )
}

/** Whether a project was only opened here: named after its folder, with nothing else set. */
function isPlainProject(value: unknown): boolean {
  const project = value as PortableTasksBoardItem | undefined
  return (
    project !== undefined &&
    project.name === project.folderName &&
    project.icon === null &&
    project.scripts?.length === 0 &&
    (project.pinnedAt ?? null) === null &&
    project.groupName === null
  )
}

/** Whether the item is deleted in the cloud too, rather than only here and still to be sent. */
function isSettledDeletion(entry: PersistedItemState): boolean {
  return entry.record.deleted && entry.pendingUpload !== true
}

function emptyPersistedState(): PersistedSyncState {
  return {
    version: STATE_FILE_VERSION,
    vaultGeneration: 0,
    cursor: 0,
    lamport: 0,
    lastSyncAt: null,
    usedBytes: null,
    quotaBytes: null,
    settingsGroups: {},
    items: {},
    conflicts: [],
    noticeGroups: {},
    stagedExecutables: {},
    issues: [],
    remoteIssues: [],
  }
}

/** Runs every call of `backend` only while `signal` is live, and lets go of one that hangs. */
function bindBackend(backend: SyncStorageBackend, signal: AbortSignal): SyncStorageBackend {
  const reset = backend.reset?.bind(backend)
  const run = <T>(call: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const stop = (): void => reject(new SyncBackendError('aborted', 'Cloud sync was stopped'))
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      call()
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', stop))
    })
  return {
    id: backend.id,
    status: () => run(() => backend.status()),
    list: (params) => run(() => backend.list(params)),
    get: (domain, itemId) => run(() => backend.get(domain, itemId)),
    put: (params) => run(() => backend.put(params)),
    delete: (params) => run(() => backend.delete(params)),
    reset: reset && ((params) => run(() => reset(params))),
  }
}

export class ConfigSyncManager {
  private readonly statePath: string
  private readonly gate: ExecutableApprovalGate
  private readonly backupStore: SyncBackupStore<ExportedSyncItems>
  private readonly seenHandoffNonces = new Set<string>()
  private readonly now: () => number
  private readonly maxRounds: number
  private readonly enabledDomains: Set<ConfigSyncDomain>
  private readonly optionalDomains: SyncOptionalDomains
  private readonly providerOptions: SyncProviderOptions
  private requireExecutableGate: boolean
  private state: PersistedSyncState = emptyPersistedState()
  private loaded = false
  private loadPromise: Promise<void> | null = null
  /** 当用户新开启了此前关闭的同步域或可选扩展开关时，需重置游标以拉回历史远端条目。 */
  private pendingCursorReset = false
  private cursorResetVersion = 0
  private runState: SyncStateKind = 'idle'
  private readonly setupVault: { generation: number }
  private resetRetryGeneration?: number
  private lastError: string | null = null
<<<<<<< HEAD
  private lastErrorCode: SyncBackendErrorCode | null = null
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
  private lastErrorCode: SyncErrorCode | null = null
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  private keyInitialized = false
  private localHostId: string | null = null
  /** Sent with every write of a round when the vault tracks its key. */
  private writeKeyId: string | null = null
  private peerUnsubscribe: (() => void) | null = null
  private operationQueue: Promise<void> = Promise.resolve()
  private activeOperations = 0
  private disposed = false
  private readonly lifetime = new AbortController()
  private writeAbort: AbortController | null = null
  private readonly backend: SyncStorageBackend
  private pendingPeerSync: {
    promise: Promise<SyncRunResult | null>
    resolve: (result: SyncRunResult | null) => void
    reject: (error: unknown) => void
  } | null = null

  constructor(private readonly options: ConfigSyncManagerOptions) {
    this.setupVault = options.setupVault ?? { generation: 0 }
    this.now = options.now ?? (() => Date.now())
    this.backend = bindBackend(options.backend, this.lifetime.signal)
    this.maxRounds = Math.max(1, options.maxRounds ?? DEFAULT_MAX_ROUNDS)
    this.statePath = join(options.dataDir, 'state.json')
    this.gate = new ExecutableApprovalGate(join(options.dataDir, 'approvals.json'), this.now)
    this.backupStore = new SyncBackupStore<ExportedSyncItems>(
      join(options.dataDir, 'backups'),
      options.maxBackups ?? SYNC_MAX_BACKUPS,
    )
    this.enabledDomains = new Set(options.enabledDomains ?? CONFIG_SYNC_DOMAINS)
    this.requireExecutableGate = options.requireExecutableGate !== false
    this.optionalDomains = {
      ...DEFAULT_SYNC_OPTIONAL_DOMAINS,
      ...options.optionalDomains,
    }
    this.providerOptions = {
      ...options.providerOptions,
      optionalDomains: this.optionalDomains,
    }
  }

  /** The account this manager was made for; it never serves another one. */
  get accountId(): string {
    return this.options.accountId
  }

  /** Stops requests in flight and every later write to this computer, the state and the keys. */
  abort(): void {
    this.disposed = true
    this.writeAbort?.abort()
    this.lifetime.abort()
    this.options.backend.abort?.()
    this.stopPeerListening()
  }

  /** Wakes pending write waits (retries or token fetches) without aborting the manager lifetime. */
  pauseWrites(): void {
    this.writeAbort?.abort()
  }

  private checkLive(): void {
    if (this.disposed) throw new SyncBackendError('aborted', 'Cloud sync was stopped')
  }

  private async applyLocally(batch: SyncApplyBatch): Promise<SyncApplyResult | void> {
    this.checkLive()
    return this.options.adapter.applyRemoteChanges(batch)
  }

  private async saveKey(masterKey: Uint8Array): Promise<void> {
    this.checkLive()
    await this.options.keyStore.saveKey(this.options.accountId, masterKey)
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.operationQueue.then(async () => {
      this.activeOperations += 1
      try {
        return await fn()
      } finally {
        this.activeOperations -= 1
      }
    })
    this.operationQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private disabledSyncResult(): SyncRunResult {
    return {
      status: 'disabled',
      vaultGeneration: this.state.vaultGeneration,
      pulled: 0,
      pushed: 0,
      deleted: 0,
      conflicts: [],
      pendingApprovals: this.loaded ? this.pendingApprovals() : [],
      backupCreated: null,
    }
  }

  /**
   * Aborts what is in flight, prevents queued or future sync/state mutations from starting,
   * and waits for any currently active serialized operation to finish.
   */
  async dispose(): Promise<void> {
    this.abort()
    if (this.pendingPeerSync) {
      const pending = this.pendingPeerSync
      this.pendingPeerSync = null
      pending.resolve(null)
    }
    await this.operationQueue
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (!this.loadPromise) {
      this.loadPromise = this.loadInternal()
        .then(() => {
          this.loaded = true
        })
        .catch((error) => {
          this.loadPromise = null
          throw error
        })
    }
    await this.loadPromise
  }

  private async loadInternal(): Promise<void> {
    await this.gate.load()
    this.keyInitialized = await this.options.keyStore.hasKey(this.options.accountId)
    let needsScrubSave = false
    let needsHydrate = false
    const read = await readJsonFile(this.statePath)
    if (read.kind === 'ok') {
      const parsed = read.value as Partial<PersistedSyncState> | null
      if (parsed && parsed.version === STATE_FILE_VERSION) {
        this.state = {
          ...emptyPersistedState(),
          ...parsed,
        }
        for (const entry of Object.values(this.state.items)) {
          const { record } = entry
          const names: string[] = []
          if (record.domain === 'optional' && omitLegacyHeaders(record.value, names)) {
            const wasClean = record.baseChecksum === record.checksum
            record.checksum = computeSyncChecksum(record.value)
            if (wasClean) record.baseChecksum = record.checksum
            if (entry.etag !== null && !record.deleted) {
              const own =
                wasClean &&
                !entry.pendingUpload &&
                !entry.conflictHold &&
                record.deviceId === this.options.deviceId
              ;(this.state.legacyProviderHeaders ??= {})[record.itemId] = own ? { names } : true
            }
            needsScrubSave = true
          }
          if (entry.record.domain !== 'secrets') continue
          // A key that could not be written was marked like one nobody can see, so each start tries
          // these once more.
          if (entry.pendingApplyReason === 'not_visible') delete entry.pendingApplyReason
          const hasPlaintext = entry.record.value !== null && entry.record.value !== undefined
          if (hasPlaintext) {
            needsScrubSave = true
            if (!entry.pendingApply || entry.record.deleted) {
              entry.record.value = null
            }
          }
          if (entry.encryptedValue) {
            if (entry.pendingApply && !entry.record.deleted) {
              needsHydrate = true
            } else {
              delete entry.encryptedValue
              needsScrubSave = true
            }
          }
        }
        for (const conflict of this.state.conflicts) {
          if (conflict.domain === 'optional') {
            if (omitLegacyHeaders(conflict.localValue)) {
              conflict.localChecksum = computeSyncChecksum(conflict.localValue)
              needsScrubSave = true
            }
            if (omitLegacyHeaders(conflict.remoteValue)) {
              conflict.remoteChecksum = computeSyncChecksum(conflict.remoteValue)
              if (!conflict.resolved)
                (this.state.legacyProviderHeaders ??= {})[conflict.itemId] = true
              needsScrubSave = true
            }
          }
          if (conflict.domain !== 'secrets') continue
          const hasPlaintext =
            (conflict.localValue !== null && conflict.localValue !== undefined) ||
            (conflict.remoteValue !== null && conflict.remoteValue !== undefined)
          if (hasPlaintext) {
            needsScrubSave = true
            if (conflict.resolved) {
              conflict.localValue = null
              conflict.remoteValue = null
            }
          }
          // A locked save may have kept only checksums. Revisit the cloud revision even
          // when its owner never edits it again, including after a local choice clears the hold.
          if (
            !conflict.resolved &&
            !conflict.encryptedValues &&
            conflict.remoteValue === null &&
            conflict.remoteChecksum !== 'deleted'
          ) {
            const entry = this.state.items[itemKey(conflict.domain, conflict.itemId)]
            this.state.cursor = Math.min(this.state.cursor, Math.max(0, (entry?.revision ?? 1) - 1))
          }
          if (conflict.encryptedValues) {
            if (!conflict.resolved) {
              needsHydrate = true
            } else {
              delete conflict.encryptedValues
              needsScrubSave = true
            }
          }
        }
      }
    }
    let loadedMasterKey: Uint8Array | null = null
    if (this.keyInitialized && (needsHydrate || needsScrubSave)) {
      loadedMasterKey =
        (await this.options.keyStore.loadKey(this.options.accountId).catch(() => null))
          ?.masterKey ?? null
      if (loadedMasterKey && needsHydrate) {
        this.hydrateEncryptedSecretState(loadedMasterKey)
      }
    }
    if (needsScrubSave) {
      // The end of every round saves it again, and says so when it cannot.
      await this.saveState(loadedMasterKey ?? undefined).catch(() => {})
    }
    if (this.pendingCursorReset) {
      this.state.cursor = 0
      this.pendingCursorReset = false
    }
    if (!this.keyInitialized) {
      this.runState = 'locked'
    }
  }

  private encryptStateSecretPayload(
    masterKey: Uint8Array,
    itemId: string,
    payload: unknown,
  ): string {
    const encrypted = encryptSyncJson({
      masterKey,
      accountId: this.options.accountId,
      domain: 'secrets',
      schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
      itemId,
      vaultGeneration: Math.max(1, this.state.vaultGeneration),
      payload,
    })
    return Buffer.from(encrypted.ciphertext).toString('base64')
  }

  private decryptStateSecretPayload<T>(
    masterKey: Uint8Array,
    itemId: string,
    encoded: string,
  ): T | null {
    try {
      const ciphertext = new Uint8Array(Buffer.from(encoded, 'base64'))
      return decryptSyncJson<T>({
        masterKey,
        accountId: this.options.accountId,
        domain: 'secrets',
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        itemId,
        ciphertext,
      })
    } catch {
      return null
    }
  }

  private hydrateEncryptedSecretState(masterKey: Uint8Array): void {
    for (const entry of Object.values(this.state.items)) {
      if (
        entry.record.domain === 'secrets' &&
        entry.encryptedValue &&
        entry.pendingApply &&
        !entry.record.deleted &&
        entry.record.value === null
      ) {
        const decrypted = this.decryptStateSecretPayload(
          masterKey,
          `state-item:${entry.record.itemId}`,
          entry.encryptedValue,
        )
        if (decrypted !== null) {
          entry.record.value = decrypted
          delete entry.encryptedValue
        }
      }
    }
    for (const conflict of this.state.conflicts) {
      if (conflict.domain === 'secrets' && conflict.encryptedValues && !conflict.resolved) {
        const decrypted = this.decryptStateSecretPayload<{
          localValue: unknown
          remoteValue: unknown
        }>(masterKey, `state-conflict:${conflict.id}`, conflict.encryptedValues)
        if (decrypted) {
          conflict.localValue = decrypted.localValue ?? null
          conflict.remoteValue = decrypted.remoteValue ?? null
          delete conflict.encryptedValues
        }
      }
    }
  }

  private publicConflictCopy(conflict: PersistedConflictCopy): SyncConflictCopy {
    const copy = structuredClone(conflict)
    delete copy.encryptedValues
    delete copy.beside
    delete copy.pendingChoice
    return copy
  }

  private backupStateOf(state: ExportedSyncItems, originals: LocalOriginals): ExportedSyncItems {
    return {
      ...state,
      originals,
      secrets: {},
    }
  }

  private async serializeStateForDisk(masterKeyOverride?: Uint8Array): Promise<PersistedSyncState> {
    const needsEncryptionKey =
      Object.values(this.state.items).some(
        (entry) =>
          entry.record.domain === 'secrets' &&
          Boolean(entry.pendingApply) &&
          !entry.record.deleted &&
          entry.record.value !== null &&
          entry.record.value !== undefined,
      ) ||
      this.state.conflicts.some(
        (conflict) =>
          conflict.domain === 'secrets' &&
          !conflict.resolved &&
          ((conflict.localValue !== null && conflict.localValue !== undefined) ||
            (conflict.remoteValue !== null && conflict.remoteValue !== undefined)),
      )

    let masterKey: Uint8Array | null = masterKeyOverride ?? null
    if (needsEncryptionKey && !masterKey) {
      masterKey =
        (await this.options.keyStore.loadKey(this.options.accountId).catch(() => null))
          ?.masterKey ?? null
    }

    const persistedItems: Record<string, PersistedItemState> = {}
    for (const [key, entry] of Object.entries(this.state.items)) {
      if (entry.record.domain !== 'secrets') {
        const rest: PersistedItemState = { ...entry }
        delete rest.encryptedValue
        persistedItems[key] = rest
        continue
      }
      const existingEncrypted = entry.encryptedValue
      const rest: PersistedItemState = { ...entry }
      delete rest.encryptedValue
      let encryptedValue: string | undefined
      if (entry.pendingApply && !entry.record.deleted) {
        if (entry.record.value !== null && entry.record.value !== undefined && masterKey) {
          encryptedValue = this.encryptStateSecretPayload(
            masterKey,
            `state-item:${entry.record.itemId}`,
            entry.record.value,
          )
        } else if (existingEncrypted) {
          encryptedValue = existingEncrypted
        }
      }
      persistedItems[key] = {
        ...rest,
        ...(encryptedValue ? { encryptedValue } : {}),
        record: {
          ...entry.record,
          value: null,
        },
      }
    }

    const persistedConflicts: PersistedConflictCopy[] = this.state.conflicts.map((conflict) => {
      if (conflict.domain !== 'secrets') {
        const rest: PersistedConflictCopy = { ...conflict }
        delete rest.encryptedValues
        return rest
      }
      const existingEncrypted = conflict.encryptedValues
      const rest: PersistedConflictCopy = { ...conflict }
      delete rest.encryptedValues
      let encryptedValues: string | undefined
      if (!conflict.resolved) {
        const hasValues =
          (conflict.localValue !== null && conflict.localValue !== undefined) ||
          (conflict.remoteValue !== null && conflict.remoteValue !== undefined)
        if (hasValues && masterKey) {
          encryptedValues = this.encryptStateSecretPayload(
            masterKey,
            `state-conflict:${conflict.id}`,
            { localValue: conflict.localValue, remoteValue: conflict.remoteValue },
          )
        } else if (existingEncrypted) {
          encryptedValues = existingEncrypted
        }
      }
      return {
        ...rest,
        localValue: null,
        remoteValue: null,
        ...(encryptedValues ? { encryptedValues } : {}),
      }
    })

    return {
      ...this.state,
      items: persistedItems,
      conflicts: persistedConflicts,
    }
  }

  private async saveState(masterKeyOverride?: Uint8Array): Promise<void> {
    const persisted = await this.serializeStateForDisk(masterKeyOverride)
    if (this.disposed) return
    await writeForSync(this.statePath, `${JSON.stringify(persisted, null, 2)}\n`, STATE_FILE_MODE)
  }

  /** Refuses a key that does not open the vault, before anything here is replaced by it. */
  private async checkKeyOpensVault(masterKey: Uint8Array): Promise<void> {
    const status = await this.backend.status()
    if (status.keyId && status.keyId !== syncKeyId(masterKey)) {
      throw new SyncBackendError('key_mismatch', 'The vault is encrypted with another key')
    }
  }

  /** Whether the vault already holds content or a key, so a new key could never open it. */
  async isVaultInUse(): Promise<boolean> {
    return this.runSerialized(async () => {
      this.checkLive()
      const status = await this.backend.status()
      if (status.proRequired) return false
      // Setup can offer a reset before the first sync has established a local generation.
      this.setupVault.generation = status.vaultGeneration
      if (status.keyId) return true
      if (status.itemCount !== undefined) return status.itemCount > 0
      const list = await this.backend.list({ since: 0, includeDeleted: false })
      return list.items.some((item) => !item.deleted)
    })
  }

  /** Sync waits for the user: only a confirmation or a key may end that, never a timer or a peer. */
  get waitsForUser(): boolean {
    return this.runState === 'generation_mismatch' || this.runState === 'locked'
  }

  private async initializeNewKeyUnlocked(): Promise<{ recoveryCode: string; fingerprint: string }> {
    await this.ensureLoaded()
    const masterKey = generateMasterKey()
    await this.saveKey(masterKey)
    this.keyInitialized = true
    if (this.runState === 'locked') this.runState = 'idle'
    return {
      recoveryCode: encodeRecoveryCode(masterKey),
      fingerprint: masterKeyFingerprint(masterKey),
    }
  }

  /** 为当前账号生成全新 256-bit 同步主密钥并存入安全密钥库，返回给用户保存的恢复码。 */
  async initializeNewKey(): Promise<{ recoveryCode: string; fingerprint: string }> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      return this.initializeNewKeyUnlocked()
    })
  }

  /** 通过用户输入的恢复码恢复本机同步主密钥。 */
  async importRecoveryCode(code: string): Promise<{ fingerprint: string }> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const masterKey = decodeRecoveryCode(code)
      await this.checkKeyOpensVault(masterKey)
      const prevKey = await this.options.keyStore.loadKey(this.options.accountId).catch(() => null)
      const prevFingerprint = prevKey ? masterKeyFingerprint(prevKey.masterKey) : null
      const nextFingerprint = masterKeyFingerprint(masterKey)
      await this.saveKey(masterKey)
      this.keyInitialized = true
      if (prevFingerprint !== nextFingerprint && this.state.vaultGeneration > 0) {
        // Rotating to a different master key invalidates prior-generation vault metadata.
        this.resetLocalMetadataForGeneration(this.state, 0)
        await this.saveState(masterKey)
      } else {
        this.hydrateEncryptedSecretState(masterKey)
      }
      if (this.runState === 'locked' || this.runState === 'generation_mismatch') {
        this.runState = 'idle'
        this.lastError = null
        this.lastErrorCode = null
      }
      return { fingerprint: nextFingerprint }
    })
  }

  /** 为另一台已配对在线设备打包限时防重放主密钥交接信封（经 Noise 加密通道发送）。 */
  async createKeyHandoff(targetDeviceId: string, ttlMs?: number): Promise<string> {
    await this.ensureLoaded()
    const loaded = await this.options.keyStore.loadKey(this.options.accountId)
    if (!loaded) {
      throw new Error('Cannot create key handoff before sync master key is initialized')
    }
    return encodeKeyHandoff({
      masterKey: loaded.masterKey,
      accountId: this.options.accountId,
      sourceDeviceId: this.options.deviceId,
      targetDeviceId,
      ttlMs,
      now: this.now(),
    })
  }

  /** 校验并导入来自另一台已配对设备的主密钥交接信封。 */
  async acceptKeyHandoff(rawEnvelope: string): Promise<{ fingerprint: string }> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const { masterKey, envelope } = decodeKeyHandoff(rawEnvelope, {
        expectedAccountId: this.options.accountId,
        expectedTargetDeviceId: this.options.deviceId,
        now: this.now(),
        seenNonces: this.seenHandoffNonces,
      })
      await this.checkKeyOpensVault(masterKey)
      const prevKey = await this.options.keyStore.loadKey(this.options.accountId).catch(() => null)
      const prevFingerprint = prevKey ? masterKeyFingerprint(prevKey.masterKey) : null
      const nextFingerprint = masterKeyFingerprint(masterKey)
      await this.saveKey(masterKey)
      this.keyInitialized = true
      if (prevFingerprint !== nextFingerprint && this.state.vaultGeneration > 0) {
        // Rotating to a different master key invalidates prior-generation vault metadata.
        this.resetLocalMetadataForGeneration(this.state, 0)
        await this.saveState(masterKey)
      } else {
        this.hydrateEncryptedSecretState(masterKey)
      }
      if (this.runState === 'locked' || this.runState === 'generation_mismatch') {
        this.runState = 'idle'
        this.lastError = null
        this.lastErrorCode = null
      }
      return { fingerprint: envelope.keyFingerprint }
    })
  }

  /** 开启对在线对端热推通知的订阅（由外部中继流式通道驱动）。 */
  startPeerListening(onSyncError?: (error: unknown) => void, onSynced?: () => Promise<void>): void {
    if (this.disposed || !this.options.peerNotifier || this.peerUnsubscribe) return
    this.peerUnsubscribe = this.options.peerNotifier.subscribe((notification) => {
      void this.handlePeerNotification(notification)
        .then((result) => result && onSynced?.())
        .catch((err) => onSyncError?.(err))
    })
  }

  /** 停止对在线对端热推通知的订阅。 */
  stopPeerListening(): void {
    this.peerUnsubscribe?.()
    this.peerUnsubscribe = null
  }

  /** 处理来自同账号其他在线设备的即时推送通知（过滤自身回声与无关账号）。 */
  async handlePeerNotification(
    notification: SyncPeerChangeNotification,
  ): Promise<SyncRunResult | null> {
    if (this.disposed) return null
    if (this.options.isSyncEnabled && !this.options.isSyncEnabled()) return null
    if (notification.accountId !== this.options.accountId) return null
    if (notification.sourceDeviceId === this.options.deviceId) return null
    if (this.waitsForUser) return null

    if (this.pendingPeerSync) {
      return this.pendingPeerSync.promise
    }

    let resolvePending!: (result: SyncRunResult | null) => void
    let rejectPending!: (error: unknown) => void
    const promise = new Promise<SyncRunResult | null>((resolve, reject) => {
      resolvePending = resolve
      rejectPending = reject
    })
    const entry = { promise, resolve: resolvePending, reject: rejectPending }
    this.pendingPeerSync = entry

    void this.runSerialized(async () => {
      if (this.pendingPeerSync === entry) {
        this.pendingPeerSync = null
      }
      if (this.isStopped() || this.waitsForUser) {
        entry.resolve(null)
        return
      }
      try {
        const result = await this.syncUnlocked({})
        entry.resolve(result)
      } catch (error) {
        entry.reject(error)
      }
    })

    return promise
  }

  private hasUnresolvedConflict(
    domain: ConfigSyncDomain,
    itemId: string,
    state: PersistedSyncState = this.state,
  ): boolean {
    return state.conflicts.some(
      (conflict) => !conflict.resolved && conflict.domain === domain && conflict.itemId === itemId,
    )
  }

  private latestUnresolvedConflict(
    domain: ConfigSyncDomain,
    itemId: string,
    state: PersistedSyncState = this.state,
  ): PersistedConflictCopy | undefined {
    for (let i = state.conflicts.length - 1; i >= 0; i--) {
      const conflict = state.conflicts[i]!
      if (!conflict.resolved && conflict.domain === domain && conflict.itemId === itemId) {
        return conflict
      }
    }
    return undefined
  }

  private localBotOwner(overrideHostId?: string | null): LocalBotOwnerScope {
    return {
      deviceId: this.options.deviceId,
      hostId: overrideHostId !== undefined ? overrideHostId : this.localHostId,
    }
  }

  /** 判断指定同步域及可选子域条目当前是否处于开启状态。 */
  private isItemEnabled(domain: ConfigSyncDomain, itemId: string, value?: unknown): boolean {
    if (isConflictNoticeGroup(domain, itemId)) return true
    if (!this.enabledDomains.has(domain)) return false
    if (domain === 'optional') {
      const optKey = optionalDomainKeyOf(itemId, value)
      if (optKey !== null && !this.optionalDomains[optKey]) return false
    }
    // What earlier versions uploaded stays as it is: never taken, changed or deleted from here.
    if (domain === 'secrets' && isAddedAgentEnv(itemId)) return false
    return true
  }

  /** 热更新当前启用的同步域与可选扩展域配置（立即作用于后续同步轮次）。 */
  updateDomainConfig(
    enabledDomains: readonly ConfigSyncDomain[],
    optionalDomains: SyncOptionalDomains,
  ): void {
    let newlyEnabled = false
    for (const domain of enabledDomains) {
      if (!this.enabledDomains.has(domain)) {
        newlyEnabled = true
        break
      }
    }
    if (!newlyEnabled) {
      for (const key of CONFIG_SYNC_OPTIONAL_KEYS) {
        if (optionalDomains[key] && !this.optionalDomains[key]) {
          newlyEnabled = true
          break
        }
      }
    }

    this.enabledDomains.clear()
    for (const domain of enabledDomains) this.enabledDomains.add(domain)
    Object.assign(this.optionalDomains, optionalDomains)
    this.providerOptions.optionalDomains = { ...this.optionalDomains }

    if (newlyEnabled) {
      this.cursorResetVersion += 1
      this.pendingCursorReset = true
      if (this.activeOperations === 0) {
        this.state.cursor = 0
      }
      if (this.loaded && !this.disposed) {
        void this.runSerialized(async () => {
          if (this.disposed || !this.pendingCursorReset) return
          this.state.cursor = 0
          await this.saveState()
        }).catch(() => {})
      }
    }
  }

  /** 动态切换是否对远端可执行资产启用 S6 审批门禁（默认关闭，高信任模式直接放行）。 */
  setRequireExecutableGate(enabled: boolean): void {
    this.requireExecutableGate = enabled
  }

  /** 统计本地已追踪的非删除同步对象总数与涉及的活跃同步域数。 */
  async getObjectStats(): Promise<{ objectCount: number; syncedDomainCount: number }> {
    await this.ensureLoaded()
    let objectCount = 0
    const domains = new Set<ConfigSyncDomain>()
    for (const group of Object.values(this.state.settingsGroups)) {
      const activeFields = Object.values(group.fields).filter((f) => !f.deleted)
      if (activeFields.length > 0) {
        objectCount += 1
        domains.add('settings')
      }
    }
    for (const entry of Object.values(this.state.items)) {
      if (
        !entry.record.deleted &&
        !entry.gated &&
        !entry.pendingApply &&
        !entry.conflictHold &&
        !this.hasUnresolvedConflict(entry.record.domain, entry.record.itemId) &&
        this.isItemEnabled(entry.record.domain, entry.record.itemId, entry.record.value)
      ) {
        objectCount += 1
        domains.add(entry.record.domain)
      }
    }
    return { objectCount, syncedDomainCount: domains.size }
  }

  /** 查询同步引擎当前状态摘要。 */
  async getStatus(): Promise<SyncStatusSummary> {
    await this.ensureLoaded()
    const backups = await this.backupStore.listBackups()
    return {
      state: this.runState,
      backendId: this.options.backend.id,
      keyInitialized: this.keyInitialized,
      vaultGeneration: this.state.vaultGeneration,
      cursor: this.state.cursor,
      lastSyncAt: this.state.lastSyncAt,
      usedBytes: this.state.usedBytes,
      quotaBytes: this.state.quotaBytes,
      pendingApprovals: this.pendingApprovals().length,
      unresolvedConflicts: this.visibleConflicts().length,
      backupCount: backups.length,
      enabledDomains: [...this.enabledDomains],
      optionalDomains: { ...this.optionalDomains },
<<<<<<< HEAD
      issues: [...this.state.issues, ...this.state.remoteIssues]
        .filter((issue) => this.isItemEnabled(issue.domain, issue.itemId))
        .map(({ domain, itemId, title, reason }) => {
          const pair = providerPairOf(domain, itemId)
          return {
            domain,
            itemId,
            title: pair ? this.providerNameMask(pair)(title) : title,
            reason,
          }
        }),
      error: this.lastError,
      errorCode: this.lastErrorCode,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      error: this.lastError ?? backupError,
=======
      error: this.lastError ?? backupError,
      ...(this.lastErrorCode ? { errorCode: this.lastErrorCode } : {}),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    }
  }

  private pendingApprovals(): PendingExecutableApproval[] {
    return this.gate.listPending().flatMap((item) => {
      const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
      if (!conflict) return [item]
      // A conflict supersedes a staged pull. Only show the choice the user made for this version.
      return conflict.pendingChoice ? [{ ...item, id: conflict.pendingChoice.id }] : []
    })
  }

  private selectedApprovalIds(ids: readonly string[]): string[] {
    // The gate remembers decisions by item. An old prompt must never decide a newer choice.
    const selected = new Set(ids)
    return this.pendingApprovals()
      .filter((item) => selected.has(item.id))
      .map((item) => approvalIdFor(item.domain, item.itemId))
  }

  /** 列出全部待本机确认的可执行同步资产。 */
  async listPendingApprovals(): Promise<PendingExecutableApproval[]> {
    await this.ensureLoaded()
    return this.pendingApprovals()
  }

  /** 批准指定可执行资产并立即将暂存的远端条目应用到本机（应用前自动留本地快照）。 */
  async approveExecutables(ids: readonly string[]): Promise<PendingExecutableApproval[]> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      // Settle each conflict separately. A failed copy must leave the remaining items pending.
      const settled: PendingExecutableApproval[] = []
      const pulls: string[] = []
      for (const id of this.selectedApprovalIds(ids)) {
        const item = this.gate.get(id)
        if (!item) continue
        const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
        if (!conflict) {
          pulls.push(id)
        } else if (conflict.pendingChoice) {
          const resolve = this.conflictResolution(conflict.id, conflict.pendingChoice.strategy)
          settled.push(...(await this.gate.approve([id])))
          await resolve()
        }
      }
      if (pulls.length === 0) return settled
      const approved = await this.gate.approve(pulls)
      const batch: SyncApplyBatch = { settings: {}, upserts: [], deletes: [] }
      const stagedList: StagedExecutableEntry[] = []
      for (const item of approved) {
        const staged = this.state.stagedExecutables[item.id]
        if (!staged) continue
        stagedList.push(staged)
        batch.upserts.push({
          domain: staged.domain,
          itemId: staged.itemId,
          value: structuredClone(staged.value),
        })
      }

      if (batch.upserts.length > 0) {
        const rawBefore = await this.options.adapter.readLocalInput()
        const snapshotBefore = exportPortableWorkspace(rawBefore, this.providerOptions)
        await this.backupStore.createBackup({
          reason: 'pre-approval-apply',
          domains: [...new Set(batch.upserts.map((u) => u.domain))].filter((d) => d !== 'secrets'),
          optionalDomains: { ...this.optionalDomains },
          itemCount: batch.upserts.length,
          state: this.backupStateOf(snapshotBefore, localOriginals(rawBefore)),
          now: this.now(),
        })
        const applyResult = await this.applyLocally(batch)

        for (const staged of stagedList) {
          const key = itemKey(staged.domain, staged.itemId)
          const prev = this.state.items[key]
          this.state.items[key] = {
            etag: prev?.etag ?? null,
            revision: prev?.revision ?? 0,
            ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
            gated: false,
            record: {
              ...structuredClone(staged.record),
              baseChecksum: staged.record.checksum,
            },
          }
          delete this.state.stagedExecutables[staged.approvalId]
        }
        this.recordApplyOutcomes(batch.upserts, applyResult)
        await this.saveState()
      }

      return [...settled, ...approved]
    })
  }

  /** 拒绝指定可执行资产，清除其暂存待应用载荷。 */
  async rejectExecutables(ids: readonly string[]): Promise<PendingExecutableApproval[]> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const rejected = await this.gate.reject(this.selectedApprovalIds(ids))
      for (const item of rejected) {
        const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
        if (conflict) delete conflict.pendingChoice
        const staged = this.state.stagedExecutables[item.id]
        if (staged) {
          const key = itemKey(staged.domain, staged.itemId)
          const existing = this.state.items[key]
          if (existing) existing.gated = true
        }
        delete this.state.stagedExecutables[item.id]
      }
      if (rejected.length > 0) await this.saveState()
      return rejected
    })
  }

  private visibleConflicts(): PersistedConflictCopy[] {
    // The gate is saved separately. If a write failed after approval, allow a retry here.
    return this.state.conflicts.filter(
      (c) =>
        !c.resolved &&
        (!c.pendingChoice ||
          this.gate.get(approvalIdFor(c.domain, c.itemId))?.status !== 'pending'),
    )
  }

  /** 列出所有尚未解决的并发冲突副本。 */
  async listConflicts(): Promise<SyncConflictCopy[]> {
    await this.ensureLoaded()
    if (
      this.keyInitialized &&
      this.state.conflicts.some(
        (c) => c.domain === 'secrets' && !c.resolved && Boolean(c.encryptedValues),
      )
    ) {
      const loaded = await this.options.keyStore.loadKey(this.options.accountId).catch(() => null)
      if (loaded) this.hydrateEncryptedSecretState(loaded.masterKey)
    }
    return this.visibleConflicts().map((c) => this.publicConflictCopy(c))
  }

  async needsPeerNames(): Promise<boolean> {
    await this.ensureLoaded()
    return (
      this.state.conflicts.some((c) => !c.resolved && c.remoteDeviceId) ||
      Object.values(this.state.noticeGroups).some(
        ({ notice }) => notice.targetDeviceId === this.options.deviceId,
      )
    )
  }

  async listPeerConflictNotices(): Promise<{ id: string; sourceDeviceId: string; slot: string }[]> {
    await this.ensureLoaded()
    return Object.entries(this.state.noticeGroups)
      .filter(([, { notice }]) => notice.targetDeviceId === this.options.deviceId)
      .map(([slot, { notice }]) => ({ slot, id: notice.id, sourceDeviceId: notice.sourceDeviceId }))
  }

  /** What this computer last knew of an item, without reading it again. */
  knownItem({ domain, itemId }: { domain: ConfigSyncDomain; itemId: string }): unknown {
    return this.state.items[itemKey(domain, itemId)]?.record.value ?? undefined
  }

  providerNameMask(pair: ProviderPair, ...sides: unknown[]): (name: string) => string {
    return providerNameMask(
      this.knownItem(pair.provider),
      this.knownItem(pair.key),
      { apiKey: this.options.adapter.providerKeyForMasking?.(pair.id) },
      ...sides,
    )
  }

  private async evaluateRemote(
    domain: ConfigSyncDomain,
    itemId: string,
    value: unknown,
    source: string | null,
    options?: { reconsiderRejected: boolean },
  ) {
    if (!this.requireExecutableGate || source === this.options.deviceId) return null
    const candidate = inspectExecutableCandidate(domain, itemId, value, source)
    return candidate ? this.gate.evaluate(candidate, options) : null
  }

  private supportsBoth(conflict: SyncConflictCopy): boolean {
    return (
      this.options.adapter.writeConflictBothCopy !== undefined &&
      canCopyConflictValue(conflict.domain, conflict.localValue) &&
      canCopyConflictValue(conflict.domain, conflict.remoteValue)
    )
  }

  private canKeepBoth(
    conflict: SyncConflictCopy,
    local: Pick<LocalRead, 'exported' | 'gaps'> | null,
  ): boolean {
    if (!this.supportsBoth(conflict)) return false
    const { domain, itemId } = conflict
    if (domain !== 'workflows') return true
    if (!local || local.gaps.has(domain, itemId)) return false
    return canCopyConflictValue(domain, exportedItem(local.exported, domain, itemId))
  }

  async copyableConflictIds(conflicts: readonly SyncConflictCopy[]): Promise<Set<string>> {
    const workflows = new Set(
      conflicts
        .filter((c) => c.domain === 'workflows' && this.supportsBoth(c))
        .map((c) => c.itemId),
    )
    let local: Pick<LocalRead, 'exported' | 'gaps'> | null = null
    if (workflows.size) {
      const { adapter } = this.options
      try {
        const input = adapter.readConflictWorkflows
          ? await adapter.readConflictWorkflows(workflows)
          : await adapter.readLocalInput()
        const exported = exportPortableWorkspace(input, this.providerOptions)
        local = { exported, gaps: new SyncGaps(exported) }
      } catch {
        // Keep the conflicts visible when the local originals cannot be verified.
      }
    }
    return new Set(conflicts.filter((c) => this.canKeepBoth(c, local)).map((c) => c.id))
  }

  async resolveConflict(
    conflictId: string,
    strategy: ConfigSyncConflictStrategy | 'custom',
    customValue?: unknown,
    pluginChoiceCurrent?: PluginChoiceCheck | null,
  ): Promise<SyncConflictCopy> {
    return this.runSerialized(
      this.conflictResolution(conflictId, strategy, customValue, pluginChoiceCurrent),
    )
  }

  /** Run in the same serialized operation as the user choice or the subsequent approval. */
  private conflictResolution(
    conflictId: string,
    strategy: ConfigSyncConflictStrategy | 'custom',
    customValue?: unknown,
    pluginChoiceCurrent:
      PluginChoiceCheck | null | undefined = this.options.adapter.capturePluginVersions?.(),
  ): () => Promise<SyncConflictCopy> {
    return async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const conflict = this.state.conflicts.find((c) => c.id === conflictId)
      if (!conflict) throw new Error(`Sync conflict not found: ${conflictId}`)
      if (conflict.resolved) throw new Error('This conflict is settled already')
      const asked = strategy === 'both' ? 'local' : strategy
      // yuyu: a provider's addresses and its key are settled together, from the same computer.
      const pair = asked === 'custom' ? null : providerPairOf(conflict.domain, conflict.itemId)
      const halves = pair
        ? [pair.provider, pair.key].flatMap(
            ({ domain, itemId }) => this.latestUnresolvedConflict(domain, itemId) ?? [],
          )
        : []
      const conflicts = halves.length > 0 ? halves : [conflict]
      if (conflicts.some((c) => c.domain === 'secrets' && !c.resolved && c.encryptedValues)) {
        const loaded = await this.options.keyStore.loadKey(this.options.accountId).catch(() => null)
        if (loaded) this.hydrateEncryptedSecretState(loaded.masterKey)
      }

      // The conflict shows what was here when it was found; what is here now may be newer.
      const local = conflict.domain === 'settings' ? null : await this.readLocal(this.state)
      for (const { domain, itemId, encryptedValues } of conflicts) {
        if (
          local &&
          domain !== 'settings' &&
          (asked !== 'local' ||
            pair ||
            (domain === 'secrets' && itemId.startsWith('plugin-secret:'))) &&
          local.gaps.has(domain, itemId)
        ) {
          throw new Error('This item cannot be read on this computer right now')
        }
        if (encryptedValues) throw new Error('The versions of this secret cannot be read right now')
      }
      if (pair && local?.gaps.has(pair.provider.domain, pair.provider.itemId)) {
        throw new Error('This item cannot be read on this computer right now')
      }
      const { domain, itemId, remoteValue, remoteDeviceId } = conflict
      if (strategy === 'both' && !this.canKeepBoth(conflict, local)) {
        // Do not recreate an original that disappeared while its copy waited for approval.
        throw new Error('This item cannot be kept twice')
      }
      const approvalId = approvalIdFor(domain, itemId)
      if (strategy === 'remote' || strategy === 'both') {
        const decision = await this.evaluateRemote(domain, itemId, remoteValue, remoteDeviceId, {
          reconsiderRejected: true,
        })
        if (decision && !decision.allowed) {
          // The conflict already holds the value. Do not release it for upload while waiting.
          delete this.state.stagedExecutables[approvalId]
          conflict.pendingChoice = { id: randomUUID(), strategy }
          await this.saveState()
          return this.publicConflictCopy(conflict)
        }
      }
      if (strategy === 'both') {
        await this.options.adapter.writeConflictBothCopy!({
          domain,
          itemId,
          remoteValue: structuredClone(remoteValue),
          remoteDeviceLabel: remoteDeviceId ?? 'remote',
        })
      }

      const sides = conflicts.map((c) => {
        const current =
          local && c.domain !== 'settings'
            ? exportedItem(local.exported, c.domain, c.itemId)
            : undefined
        const isRemovedHere = current === undefined && c.localChecksum === 'deleted'
        // A key that is missing or not in use here is none to choose, nor a deletion to pass on.
        const isUnused =
          pair !== null &&
          c.domain === 'secrets' &&
          !isRemovedHere &&
          (current === undefined || (local?.providers.get(pair.provider.itemId)?.isKeyHeld ?? true))
        const isLeftAlone =
          pair !== null &&
          asked === 'local' &&
          (!this.isItemEnabled(c.domain, c.itemId) || (isUnused && c.remoteValue === null))
        const choice = asked === 'local' && isUnused ? 'remote' : asked
        // Saved without its values while the keychain was locked, which is not a deletion.
        const isLost = (value: unknown, checksum: string): boolean =>
          c.domain === 'secrets' && value === null && checksum !== 'deleted'
        if (
          !isLeftAlone &&
          (choice === 'local'
            ? current === undefined && isLost(c.localValue, c.localChecksum)
            : choice === 'remote' && isLost(c.remoteValue, c.remoteChecksum))
        ) {
          throw new Error('The versions of this secret cannot be read right now')
        }
        return { conflict: c, current, choice, isLeftAlone }
      })
      const batch: SyncApplyBatch = { settings: {}, upserts: [], deletes: [] }
      const settled = new Map<string, PersistedItemState | undefined>()
      let lamport = this.state.lamport
      for (const { conflict, current, choice, isLeftAlone } of sides) {
        const isKeyOfProvider = pair !== null && conflict.domain === 'secrets'
        if (isLeftAlone) {
          // It stays as it is here, and is compared again once it syncs again.
          settled.set(itemKey(conflict.domain, conflict.itemId), undefined)
          continue
        }
        let chosenValue =
          choice === 'local'
            ? (current ?? conflict.localValue)
            : choice === 'remote'
              ? conflict.remoteValue
              : customValue
        let pluginBase: string | undefined
        if (conflict.domain === 'secrets' && conflict.itemId.startsWith('plugin-secret:')) {
          const pluginId = conflict.itemId.slice('plugin-secret:'.length)
          const matches = (id: string) =>
            pluginChoiceCurrent?.(id, conflict.remoteChecksum) === true
          if (!matches(pluginId)) throw new Error(t('marketKeys.pluginChoiceChanged'))
          batch.pluginChoiceCurrent = matches
          const values = current === undefined ? {} : pluginValues(current, pluginId)
          batch.expectedPluginSecrets = { [pluginId]: values }
          if (choice === 'local' && current === undefined) {
            // Revocation is immediate, even when the vault could not save the clear.
            if (
              !this.isItemEnabled(conflict.domain, conflict.itemId) ||
              !this.canUploadDeletion(conflict.domain, conflict.itemId)
            ) {
              throw new Error(t('marketKeys.pluginConflict'))
            }
            chosenValue = null
          }
          if (chosenValue != null && (choice === 'local' || choice === 'remote')) {
            if (conflict.remoteValue !== null) {
              const remote = pluginValues(conflict.remoteValue, pluginId)
              pluginBase = conflict.remoteChecksum
              chosenValue = {
                kind: 'plugin_secret',
                pluginId,
                values: resolveProfileFields(values, remote, choice),
              }
            } else if (conflict.remoteChecksum !== 'deleted') {
              throw new Error(t('marketKeys.pluginConflict'))
            }
          } else if (chosenValue != null) {
            pluginValues(chosenValue, pluginId)
          }
        }
        if (
          local &&
          choice !== 'local' &&
          conflict.domain !== 'secrets' &&
          current !== undefined &&
          checksumOf(current) !== conflict.localChecksum
        ) {
          await this.backupStore.createBackup({
            reason: 'pre-conflict-apply',
            domains: [conflict.domain],
            optionalDomains: { ...this.optionalDomains },
            itemCount: 1,
            hasDeletions: chosenValue === null || chosenValue === undefined,
            state: this.backupStateOf(local.exported, local.originals),
            now: this.now(),
          })
        }

        if (conflict.domain !== 'settings') {
          const key = itemKey(conflict.domain, conflict.itemId)
          const now = this.now()
          lamport += 1
          const stillConflicted = this.state.conflicts.some(
            (c) =>
              c.id !== conflict.id &&
              !c.resolved &&
              c.domain === conflict.domain &&
              c.itemId === conflict.itemId,
          )
          let nextItemState: PersistedItemState
          if (chosenValue === null || chosenValue === undefined) {
            const prev = this.state.items[key]
            const remoteOwnedSingleHost =
              choice === 'local' &&
              conflict.domain === 'optional' &&
              isRemoteOwnedSingleHostBot(conflict.remoteValue, this.localBotOwner())
            if (remoteOwnedSingleHost && conflict.remoteValue) {
              // Never upload a cloud DELETE from a non-Home Host for another host's single-host Bot.
              const remoteChecksum = computeSyncChecksum(conflict.remoteValue)
              nextItemState = {
                etag: prev?.etag ?? null,
                revision: prev?.revision ?? 0,
                ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
                ...(stillConflicted ? { conflictHold: true } : {}),
                pendingApply: 'deferred',
                pendingApplyReason: 'single_host_remote_owner',
                record: createActiveRecord({
                  domain: conflict.domain,
                  itemId: conflict.itemId,
                  value: conflict.remoteValue,
                  lamport,
                  updatedAt: conflict.remoteUpdatedAt,
                  deviceId: conflict.remoteDeviceId || 'remote',
                  baseChecksum: remoteChecksum,
                }),
              }
            } else {
              const needsUpload = choice !== 'remote' && Boolean(prev?.etag)
              const remoteBaseChecksum =
                conflict.remoteChecksum && conflict.remoteChecksum !== 'deleted'
                  ? conflict.remoteChecksum
                  : (prev?.record.checksum ?? null)
              batch.deletes.push({ domain: conflict.domain, itemId: conflict.itemId })
              nextItemState = {
                etag: prev?.etag ?? null,
                revision: prev?.revision ?? 0,
                ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
                ...(stillConflicted ? { conflictHold: true } : {}),
                ...(needsUpload ? { pendingUpload: true } : {}),
                record: createTombstoneRecord({
                  domain: conflict.domain,
                  itemId: conflict.itemId,
                  lamport,
                  deletedAt: now,
                  deviceId: this.options.deviceId,
                  baseChecksum: choice === 'remote' ? null : remoteBaseChecksum,
                }),
              }
            }
          } else {
            const prev = this.state.items[key]
            const chosenChecksum = computeSyncChecksum(chosenValue)
            // A remote choice may still include fields that only exist here.
            const baseChecksum =
              pluginBase ??
              (choice === 'remote' ? chosenChecksum : (prev?.record.baseChecksum ?? null))
            if (checksumOf(current) !== chosenChecksum) {
              batch.upserts.push({
                domain: conflict.domain,
                itemId: conflict.itemId,
                value: structuredClone(chosenValue),
              })
            }
            nextItemState = {
              ...(choice === 'remote' ? conflict.beside : {}),
              ...(isKeyOfProvider && choice === 'local'
                ? {
                    keyOrigins: keyOriginsOf(local!.providers.get(pair.provider.itemId)?.endpoints),
                  }
                : {}),
              etag: prev?.etag ?? null,
              revision: prev?.revision ?? 0,
              ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
              ...(stillConflicted ? { conflictHold: true } : {}),
              ...(choice !== 'remote' || chosenChecksum !== baseChecksum
                ? { pendingUpload: true }
                : {}),
              record: createActiveRecord({
                domain: conflict.domain,
                itemId: conflict.itemId,
<<<<<<< HEAD
                value: chosenValue,
                lamport,
                updatedAt: now,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
                value: conflict.remoteValue,
                lamport: nextLamport,
                updatedAt: conflict.remoteUpdatedAt,
                deviceId: conflict.remoteDeviceId || 'remote',
                baseChecksum: remoteChecksum,
              }),
            }
          } else {
            const needsUpload = effectiveChoice !== 'remote' && Boolean(prev?.etag)
            const remoteBaseChecksum =
              conflict.remoteChecksum && conflict.remoteChecksum !== 'deleted'
                ? conflict.remoteChecksum
                : (prev?.record.checksum ?? null)
            batch.deletes.push({ domain: conflict.domain, itemId: conflict.itemId })
            nextItemState = {
              etag: prev?.etag ?? null,
              revision: prev?.revision ?? 0,
              ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
              ...(stillConflicted ? { conflictHold: true } : {}),
              ...(needsUpload ? { pendingUpload: true } : {}),
              pendingDeleteApply: 'failed',
              record: createTombstoneRecord({
                domain: conflict.domain,
                itemId: conflict.itemId,
                lamport: nextLamport,
                deletedAt: now,
=======
                value: conflict.remoteValue,
                lamport: nextLamport,
                updatedAt: conflict.remoteUpdatedAt,
                deviceId: conflict.remoteDeviceId || 'remote',
                baseChecksum: remoteChecksum,
              }),
            }
          } else {
            const needsUpload = effectiveChoice !== 'remote' && Boolean(prev?.etag)
            const remoteBaseChecksum =
              conflict.remoteChecksum && conflict.remoteChecksum !== 'deleted'
                ? conflict.remoteChecksum
                : (prev?.record.checksum ?? null)
            batch.deletes.push({ domain: conflict.domain, itemId: conflict.itemId })
            nextItemState = {
              etag: prev?.etag ?? null,
              revision: prev?.revision ?? 0,
              ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
              ...(stillConflicted ? { conflictHold: true } : {}),
              ...(needsUpload ? { pendingUpload: true } : {}),
              pendingDeleteApply: 'failed',
              pendingLocalChecksum: conflict.localChecksum,
              record: createTombstoneRecord({
                domain: conflict.domain,
                itemId: conflict.itemId,
                lamport: nextLamport,
                deletedAt: now,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
                deviceId: this.options.deviceId,
                baseChecksum,
              }),
            }
          }
          settled.set(key, nextItemState)
        }
      }
      const items = { ...this.state.items }
      for (const [key, entry] of settled) {
        if (entry) items[key] = entry
        else delete items[key]
      }
      if (pair && local) this.matchKeys({ ...this.state, items }, local, batch)
      const applyResult =
        batch.upserts.length > 0 || batch.deletes.length > 0 || batch.providerKeyHolds?.length
          ? await this.applyLocally({
              ...batch,
              upserts: batch.upserts.map((item) =>
                this.withBeside(item, settled.get(itemKey(item.domain, item.itemId))),
              ),
            })
          : undefined
      if (batch.expectedPluginSecrets && (batch.upserts.length || batch.deletes.length)) {
        const outcomes = batch.deletes.length ? applyResult?.deletes : applyResult?.upserts
        if (
          !outcomes?.some(
            (item) => item.domain === domain && item.itemId === itemId && item.status === 'applied',
          )
        ) {
          throw new Error(t('marketKeys.pluginConflict'))
        }
      }
      this.state.lamport = lamport
      this.state.items = items
      this.recordApplyOutcomes(batch.upserts, applyResult)

      if (this.gate.get(approvalId)?.status === 'pending') await this.gate.remove(domain, itemId)
      delete this.state.stagedExecutables[approvalId]
      delete conflict.pendingChoice
      const resolvedCopy = this.publicConflictCopy({ ...conflict, resolved: true })
      for (const settledConflict of conflicts) {
        settledConflict.resolved = true
        if (settledConflict.domain !== 'secrets') continue
        settledConflict.localValue = null
        settledConflict.remoteValue = null
        delete settledConflict.encryptedValues
      }
      const open = this.openConflictNotices(this.state)
      this.state.issues = this.state.issues.filter(
        ({ domain, itemId }) => !isConflictNoticeGroup(domain, itemId) || open.has(itemId),
      )
      await this.saveState()
      return resolvedCopy
    }
  }

  /** 列出本地增量回滚快照列表。 */
  async listBackups(): Promise<SyncBackupSnapshot[]> {
    return this.backupStore.listBackups()
  }

  /** 一键回滚到指定的本地快照状态。 */
  async rollback(snapshotId: string): Promise<SyncBackupSnapshot> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      return this.backupStore.rollback(snapshotId, async (snapshotState, snapshot) => {
        this.checkLive()
        await this.options.adapter.restoreBackupState(snapshotState, {
          domains: snapshot.domains,
          optionalDomains: snapshot.optionalDomains ?? { ...this.optionalDomains },
        })
      })
    })
  }

  /** A service reset discards the key and the entire local index. Never pair the new
   * generation with the old key on disk, even briefly. */
  async eraseVault(
    beforeErase: (generation: number) => Promise<void>,
    pause?: () => Promise<void>,
  ): Promise<number> {
    const target = this.takeResetGeneration()
    // Pin the generation before any wait. Unsupported backends never start a reset.
    if (this.backend.reset && pause) {
      try {
        await pause()
      } finally {
        if (this.isStopped()) this.writeAbort?.abort()
      }
    }
    return this.runSerialized(async () => {
      const result = await this.resetRemote(target, beforeErase)
      this.abort()
      return result.vaultGeneration
    })
  }

  /** A lost response can be checked without issuing a second destructive request. */
  async checkReset(generation: number): Promise<'erased' | 'unchanged' | 'unknown'> {
    if (!Number.isSafeInteger(generation) || generation < 1) return 'unknown'
    const status = await this.backend.status()
    if (!status.enabled || status.proRequired || !Number.isSafeInteger(status.vaultGeneration))
      return 'unknown'
    if (status.vaultGeneration === generation) return 'unchanged'
    // Another device may already have set a key and written to the new generation.
    return status.vaultGeneration > generation ? 'erased' : 'unknown'
  }

  // Pin the target before queuing. Only a refused reset can offer a new target for
  // the next confirmation. A background sync or peer notification cannot do that.
  private takeResetGeneration(): number {
    const retry = this.resetRetryGeneration
    this.resetRetryGeneration = undefined
    if (this.runState === 'generation_mismatch' && retry) return retry
    return this.state.vaultGeneration || this.setupVault.generation
  }

  private async resetRemote(target: number, beforeErase?: (generation: number) => Promise<void>) {
    this.checkLive()
    // Refuse before recording a pending reset that recovery would later try to confirm.
    if (!this.backend.reset) {
      throw new SyncBackendError(
        'reset_unsupported',
        'This storage backend cannot safely reset the cloud vault.',
      )
    }
    await this.ensureLoaded()
    const vaultGeneration =
      target ||
      this.state.vaultGeneration ||
      Math.max(1, (await this.backend.status()).vaultGeneration)
    if (beforeErase) await beforeErase(vaultGeneration)
    this.checkLive()
    return this.backend.reset({ vaultGeneration }).catch((error: unknown) => {
      if (error instanceof SyncBackendError && error.code === 'vault_generation_mismatch') {
        const next = error.serverGeneration
        if (error.status === 409 && next && Number.isSafeInteger(next) && next > 0) {
          this.resetRetryGeneration = next
        }
        this.runState = 'generation_mismatch'
        this.lastError = error.message
      }
      throw error
    })
  }

  /** 清空远端密文库并重置本地同步游标与代次（常用于更换主密钥或彻底重置）。 */
  async resetVault(options: { rotateKey?: boolean } = {}): Promise<{
    vaultGeneration: number
    usedBytes: number
    recoveryCode?: string
  }> {
    const target = this.takeResetGeneration()
    return this.runSerialized(async () => {
      const result = await this.resetRemote(target)
      this.state = {
        ...emptyPersistedState(),
        vaultGeneration: result.vaultGeneration,
        usedBytes: result.usedBytes,
      }
      this.pendingCursorReset = false
      let recoveryCode: string | undefined
      if (options.rotateKey) {
        const rotated = await this.initializeNewKeyUnlocked()
        recoveryCode = rotated.recoveryCode
      }
      this.runState = this.keyInitialized ? 'idle' : 'locked'
      this.lastError = null
      this.lastErrorCode = null
      await this.saveState()
      return {
        vaultGeneration: result.vaultGeneration,
        usedBytes: result.usedBytes,
        ...(recoveryCode ? { recoveryCode } : {}),
      }
    })
  }

  private resetLocalMetadataForGeneration(state: PersistedSyncState, newGeneration: number): void {
    delete state.legacyProviderHeaders
    state.vaultGeneration = newGeneration
    state.noticeGroups = {}
    state.cursor = 0
    for (const group of Object.values(state.settingsGroups)) {
      group.etag = null
      group.revision = 0
      group.remoteItemId = undefined
<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      delete group.pendingApplyFields
=======
      delete group.pendingApplyFields
      delete group.syncedItems
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      if (Object.keys(group.fields).length > 0) group.pendingUpload = true
      else delete group.pendingUpload
    }
    state.remoteIssues = []
    delete state.keyConfirmed
    for (const [key, item] of Object.entries(state.items)) {
      const held =
        item.conflictHold ||
        this.hasUnresolvedConflict(item.record.domain, item.record.itemId, state)
      // Deletions belong to the vault that is gone: in the new one they would remove what others
      // have created since.
      if (item.record.deleted && !held) {
        delete state.items[key]
        continue
      }
      item.etag = null
      item.revision = 0
      delete item.remoteItemId
      item.record.baseChecksum = null
      if (held || item.gated || item.pendingApply) delete item.pendingUpload
      else item.pendingUpload = true
    }
  }

  /** 执行一轮完整双向同步：状态检查 -> 拉取解密合并 -> 门禁与备份落盘 -> 乐观锁推送与在线热推。 */
  async sync(options: SyncRunOptions = {}): Promise<SyncRunResult> {
    return this.runSerialized(() => this.syncUnlocked(options))
  }

  /**
   * One sync: a round, and at once another while a write found the cloud changed, so every
   * incoming change takes the path that compares, backs up and then applies it.
   */
  private async syncUnlocked(options: SyncRunOptions = {}): Promise<SyncRunResult> {
    let total: SyncRunResult | null = null
    for (let count = 1; ; count++) {
      const { result, rerun } = await this.syncRound(count === 1 ? options : {})
      total = total
        ? {
            ...result,
            pulled: total.pulled + result.pulled,
            pushed: total.pushed + result.pushed,
            deleted: total.deleted + result.deleted,
            conflicts: [...total.conflicts, ...result.conflicts],
            backupCreated: total.backupCreated ?? result.backupCreated,
          }
        : result
      if (!rerun || result.status !== 'ok') return total
      if (count >= this.maxRounds) {
        if (rerun === 'folder') return total
        this.runState = 'error'
        this.lastError = 'Remote content kept changing during sync. Try syncing again.'
        return { ...total, status: 'error', error: this.lastError }
      }
    }
  }

  private isStopped(): boolean {
    return (
      this.disposed || (this.options.isSyncEnabled !== undefined && !this.options.isSyncEnabled())
    )
  }

  private async syncRound(
    options: SyncRunOptions,
  ): Promise<{ result: SyncRunResult; rerun: SyncRound['rerun'] }> {
    if (this.isStopped()) return { result: this.disabledSyncResult(), rerun: false }
    await this.ensureLoaded()
    if (this.isStopped()) return { result: this.disabledSyncResult(), rerun: false }
    const keyEntry = await this.options.keyStore.loadKey(this.options.accountId)
    if (this.isStopped()) return { result: this.disabledSyncResult(), rerun: false }
    this.lastErrorCode = null
    if (!keyEntry) {
      this.keyInitialized = false
      this.runState = 'locked'
      this.lastError = null
      return { result: this.roundResult('locked'), rerun: false }
    }

    const masterKey = keyEntry.masterKey
    this.hydrateEncryptedSecretState(masterKey)
    this.runState = 'syncing'
    this.lastError = null
<<<<<<< HEAD
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    let reachedPushPhase = false
=======
    this.lastErrorCode = null
    let reachedPushPhase = false
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    // Everything pulled is staged on a draft until the backup and the local writes succeed, so
    // neither a failure nor a concurrent reader sees unapplied items or an advanced cursor.
    const round: SyncRound = {
      masterKey,
      state: structuredClone(this.state),
      now: this.now(),
      pulled: 0,
      pushed: 0,
      deleted: 0,
      conflicts: [],
      backup: null,
      issues: new Map(),
      rerun: false,
      holdBelow: null,
      peerChanges: [],
      deferredSettings: new Set(),
    }
    let committed = false
    const writes = new AbortController()
    this.writeAbort = writes

    try {
      const handledCursorResetVersion = this.cursorResetVersion
      if (this.pendingCursorReset) round.state.cursor = 0

      const stopped = await this.openVault(round, options)
      if (stopped) return { result: stopped, rerun: false }

      // What this computer changed since the last round. Content that never synced waits until the
      // cloud's side is known, so defaults and same-named files cannot overwrite it.
      let first = await this.readLocal(round.state)
      // Asked after reading, which may be what finds a file damaged and moves it aside.
      if (await this.forgetLostContent(round.state)) {
        first = await this.readLocal(round.state)
      }
      const relearn = this.coverNewDomains(round.state)
      this.reconcileLocal(round, first, { includeUnknown: false, relearn })

      const list =
        round.earlyList?.since === round.state.cursor
          ? round.earlyList.list
          : await this.backend.list({ since: round.state.cursor, includeDeleted: true })
      if (list.vaultGeneration > 0 && list.vaultGeneration !== round.state.vaultGeneration) {
        const result = this.generationMismatch(round, list.vaultGeneration)
        return { result, rerun: false }
      }

<<<<<<< HEAD
      const incoming = await this.pullChanges(round, first, list.items)
      if (incoming.wrongKey) return { result: this.keyMismatch(round), rerun: false }
      this.takeUnsetSettings(round.state, first, incoming.batch)
      this.holdConflictedPreferences(round, incoming)
      const latest = await this.applyIncoming(round, first, incoming)
      delete round.state.retaken
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      draftState.usedBytes = remoteStatus.usedBytes
      draftState.quotaBytes = remoteStatus.quotaBytes
      this.state.usedBytes = remoteStatus.usedBytes
      this.state.quotaBytes = remoteStatus.quotaBytes
=======
      let resetGeneration = false
      draftState.usedBytes = remoteStatus.usedBytes
      draftState.quotaBytes = remoteStatus.quotaBytes
      this.state.usedBytes = remoteStatus.usedBytes
      this.state.quotaBytes = remoteStatus.quotaBytes
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)

<<<<<<< HEAD
      // Backup and local writes succeeded: the pulled metadata and the cursor become the state.
      const nextCursor = Math.max(round.state.cursor, list.nextCursor)
      round.state.cursor =
        round.holdBelow === null ? nextCursor : Math.min(nextCursor, round.holdBelow)
      for (const removal of incoming.gateRemovals) {
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      if (draftState.vaultGeneration === 0) {
        draftState.vaultGeneration = Math.max(1, remoteStatus.vaultGeneration)
      } else if (
        remoteStatus.vaultGeneration > 0 &&
        remoteStatus.vaultGeneration !== draftState.vaultGeneration
      ) {
        if (!options.acceptGenerationReset) {
          this.runState = 'generation_mismatch'
          this.lastError = `Vault generation mismatch: local=${draftState.vaultGeneration}, remote=${remoteStatus.vaultGeneration}`
          return {
            status: 'generation_mismatch',
            vaultGeneration: draftState.vaultGeneration,
            serverGeneration: remoteStatus.vaultGeneration,
            pulled: 0,
            pushed: 0,
            deleted: 0,
            conflicts: [],
            pendingApprovals: this.gate.listPending(),
            backupCreated: null,
            error: this.lastError,
          }
        }
        this.resetLocalMetadataForGeneration(draftState, remoteStatus.vaultGeneration)
      }

      // 2. 导出本机白名单快照；对于已初始化过同步基线的设备先检测本地增量改动，
      //    而首次接入新设备（lastSyncAt === null）需先拉取云端基线，避免出厂默认值反向覆盖云端配置。
      let rawLocal = await this.options.adapter.readLocalInput()
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }
      if (rawLocal.optional?.botOwner?.hostId) {
        this.localHostId = rawLocal.optional.botOwner.hostId
      }
      let exportedLocal = exportPortableWorkspace(rawLocal, this.providerOptions)
      for (const warning of exportedLocal.warnings) {
        this.options.log?.warn(`Config sync export warning: ${warning}`)
      }
      const recoveredLocal = await this.recoverPendingSettingsApplies(
        rawLocal,
        exportedLocal,
        draftState,
        masterKey,
      )
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }
      rawLocal = recoveredLocal.rawLocal
      exportedLocal = recoveredLocal.exportedLocal
      if (rawLocal.optional?.botOwner?.hostId) {
        this.localHostId = rawLocal.optional.botOwner.hostId
      }
      const selfOwner = this.localBotOwner(rawLocal.optional?.botOwner?.hostId)
      const unavailableScopes = new Set<SyncUnavailableScope>(exportedLocal.unavailableScopes ?? [])
      const now = this.now()
      const isBootstrapSync = draftState.lastSyncAt === null && draftState.cursor === 0
      const dirtyGroups = isBootstrapSync
        ? new Set<string>()
        : this.reconcileLocalSettings(exportedLocal.settings, now, draftState)
      const dirtyItemKeys = isBootstrapSync
        ? new Set<string>()
        : this.reconcileLocalCollections(exportedLocal, now, draftState, selfOwner)

      // 清理过期 90 天墓碑
      const allRecords: Record<string, CollectionItemRecord> = {}
      for (const [k, entry] of Object.entries(draftState.items)) {
        if (
          entry.conflictHold ||
          entry.pendingDeleteApply ||
          this.hasUnresolvedConflict(entry.record.domain, entry.record.itemId, draftState)
        ) {
          continue
        }
        allRecords[k] = entry.record
      }
      const { prunedIds } = pruneExpiredTombstones(allRecords, now)
      for (const id of prunedIds) {
        delete draftState.items[id]
      }

      // 3. 拉取远端增量变化并执行解密、合并与可执行门禁检查
      const listRes = await this.options.backend.list({
        since: draftState.cursor,
        includeDeleted: true,
      })
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }

      if (listRes.vaultGeneration > 0 && listRes.vaultGeneration !== draftState.vaultGeneration) {
        if (!options.acceptGenerationReset) {
          this.runState = 'generation_mismatch'
          this.lastError = `Vault generation mismatch: local=${draftState.vaultGeneration}, remote=${listRes.vaultGeneration}`
          return {
            status: 'generation_mismatch',
            vaultGeneration: draftState.vaultGeneration,
            serverGeneration: listRes.vaultGeneration,
            pulled: 0,
            pushed: 0,
            deleted: 0,
            conflicts: [],
            pendingApprovals: this.gate.listPending(),
            backupCreated: null,
            error: this.lastError,
          }
        }
        this.resetLocalMetadataForGeneration(draftState, listRes.vaultGeneration)
      }

      const applyBatch: SyncApplyBatch = { settings: {}, upserts: [], deletes: [] }
      const preDeleteEntries = new Map<string, PersistedItemState>()
      const newConflicts: SyncConflictCopy[] = []
      const pendingGateRemovals: Array<{
        domain: Exclude<ConfigSyncDomain, 'settings'>
        itemId: string
      }> = []
      let pulledCount = 0
      let skippedUnavailableRemote = false

      // 建立 `wireItemId -> logicalItemId` 反查索引，确保超 128 字符 `_h1_` 哈希键在收到无密文 410 删除墓碑时也能精确还原业务 ID
      const wireToLogical = new Map<string, string>()
      for (const entry of Object.values(draftState.items)) {
        const recDomain = entry.record.domain
        const recLogical = entry.record.itemId
        wireToLogical.set(itemKey(recDomain, encodeSyncItemId(recLogical)), recLogical)
        if (entry.remoteItemId) {
          wireToLogical.set(itemKey(recDomain, entry.remoteItemId), recLogical)
        }
      }
      for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
        const localMap = exportedLocal[domain] as Record<string, unknown>
        for (const localLogical of Object.keys(localMap)) {
          const mapKey = itemKey(domain, encodeSyncItemId(localLogical))
          if (!wireToLogical.has(mapKey)) {
            wireToLogical.set(mapKey, localLogical)
          }
        }
      }

      for (const meta of listRes.items) {
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const knownLogical =
          wireToLogical.get(itemKey(meta.domain, meta.itemId)) ?? decodeSyncItemId(meta.itemId)
        const precheckItemId = knownLogical ?? meta.itemId
        if (!this.isItemEnabled(meta.domain, precheckItemId)) continue

        if (meta.domain === 'settings') {
          if (meta.deleted) continue
          const fetched = await this.options.backend.get('settings', meta.itemId)
          if (!fetched || fetched.deleted) continue
          const payload = decryptSyncJson<SyncedSettingsGroupPayload>({
            masterKey,
            accountId: this.options.accountId,
            domain: 'settings',
            schemaVersion: fetched.schemaVersion,
            itemId: meta.itemId,
            ciphertext: fetched.ciphertext,
          })
          const payloadGroupId =
            typeof payload.groupId === 'string' && payload.groupId.length > 0
              ? payload.groupId
              : null
          if (
            payloadGroupId !== null &&
            payloadGroupId !== meta.itemId &&
            encodeSyncItemId(payloadGroupId) !== meta.itemId
          ) {
            continue
          }
          const groupId = payloadGroupId ?? knownLogical ?? meta.itemId
          const localGroup = draftState.settingsGroups[groupId] ?? {
            etag: null,
            revision: 0,
            fields: {},
          }
          const mergeRes = mergeScalarFields(localGroup.fields, payload.fields, draftState.lamport)
          draftState.lamport = Math.max(draftState.lamport, mergeRes.nextLamport)
          const needsPush =
            computeSyncChecksum(mergeRes.merged) !== computeSyncChecksum(payload.fields)
          draftState.settingsGroups[groupId] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            ...(needsPush ? { pendingUpload: true } : {}),
            fields: mergeRes.merged,
          }
          for (const key of mergeRes.changedKeys) {
            const rec = mergeRes.merged[key]
            if (rec && !rec.deleted) {
              applyBatch.settings[key] = structuredClone(rec.value)
            }
          }
          // 若本地仍有较新字段胜过远端，保留该组为脏以便推送
          if (needsPush) {
            dirtyGroups.add(groupId)
          } else {
            dirtyGroups.delete(groupId)
          }
          pulledCount += 1
          continue
        }

        if (isScopeUnavailable(meta.domain, precheckItemId, unavailableScopes)) {
          skippedUnavailableRemote = true
          continue
        }

        const fetched = await this.options.backend.get(meta.domain, meta.itemId)

        if (fetched === null) continue

        if (fetched.deleted) {
          if (knownLogical === null) {
            // 超长哈希键在本机既无同步历史也无本地数据，删除墓碑直接视为空操作跳过
            pulledCount += 1
            continue
          }
          const logicalItemId = knownLogical
          const key = itemKey(meta.domain, logicalItemId)
          const existingState = draftState.items[key]
          const remoteDeleteRevision = fetched.revision || meta.revision
          const remoteTomb = createTombstoneRecord({
            domain: meta.domain,
            itemId: logicalItemId,
            lamport: Math.max(draftState.lamport + 1, (existingState?.record.lamport ?? 0) + 1),
            deletedAt: fetched.updatedAt || meta.updatedAt || now,
            deviceId: meta.deviceId ?? 'remote',
            baseChecksum: existingState?.record.baseChecksum ?? null,
          })
          if (
            existingState?.conflictHold ||
            this.hasUnresolvedConflict(meta.domain, logicalItemId, draftState)
          ) {
            // Hold conflicted items until explicit user resolution; refresh remote side metadata only.
            const unresolved = this.latestUnresolvedConflict(meta.domain, logicalItemId, draftState)
            if (unresolved) {
              unresolved.remoteValue = null
              unresolved.remoteChecksum = 'deleted'
              unresolved.remoteUpdatedAt = remoteTomb.updatedAt
              unresolved.remoteDeviceId = remoteTomb.deviceId
              delete unresolved.encryptedValues
            }
            draftState.items[key] = {
              etag: fetched.etag ?? meta.etag ?? null,
              revision: remoteDeleteRevision,
              remoteItemId: meta.itemId,
              conflictHold: true,
              record: existingState?.record ?? remoteTomb,
            }
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }
          const localLiveBot =
            meta.domain === 'optional' ? exportedLocal.optional[logicalItemId] : undefined
          const existingOwnedBySelf = Boolean(
            existingState &&
            !existingState.record.deleted &&
            isSelfOwnedSingleHostBot(existingState.record.value, selfOwner),
          )
          const existingOwnedByRemote = Boolean(
            existingState &&
            !existingState.record.deleted &&
            isRemoteOwnedSingleHostBot(existingState.record.value, selfOwner),
          )
          const protectLocalSingleHostBot =
            meta.domain === 'optional' &&
            localLiveBot !== undefined &&
            (existingOwnedBySelf ||
              (!existingOwnedByRemote && isSelfOwnedSingleHostBot(localLiveBot, selfOwner)))
          if (protectLocalSingleHostBot) {
            // Protect a Home Host's active single-host Bot from non-home DELETE tombstones and heal the vault.
            draftState.lamport = Math.max(draftState.lamport + 1, remoteTomb.lamport + 1)
            const preservedRecord =
              existingState && !existingState.record.deleted
                ? {
                    ...structuredClone(existingState.record),
                    lamport: draftState.lamport,
                    baseChecksum: null,
                  }
                : createActiveRecord({
                    domain: meta.domain,
                    itemId: logicalItemId,
                    value: localLiveBot,
                    lamport: draftState.lamport,
                    updatedAt: now,
                    deviceId: this.options.deviceId,
                    baseChecksum: null,
                  })
            draftState.items[key] = {
              etag: null,
              revision: remoteDeleteRevision,
              remoteItemId: meta.itemId,
              pendingUpload: true,
              record: preservedRecord,
            }
            dirtyItemKeys.add(key)
            pulledCount += 1
            continue
          }
          if (
            existingState &&
            existingState.record.deleted &&
            existingState.pendingDeleteApply &&
            remoteDeleteRevision > 0 &&
            existingState.revision >= remoteDeleteRevision
          ) {
            // Re-queue pending local delete retry without inflating the tombstone's Lamport clock.
            applyBatch.deletes.push({ domain: meta.domain, itemId: logicalItemId })
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }
          if (
            existingState &&
            !existingState.pendingDeleteApply &&
            remoteDeleteRevision > 0 &&
            existingState.revision >= remoteDeleteRevision &&
            (existingState.record.deleted || existingState.pendingUpload)
          ) {
            // Already applied this remote tombstone revision (e.g. cursor held back by another
            // failed delete in an earlier round); skip so a later local recreation is not wiped.
            continue
          }
          const mergeRes = mergeCollectionItem(existingState?.record ?? null, remoteTomb, { now })
          const localLiveWon = mergeRes.winner === 'local' && !mergeRes.record.deleted
          if (mergeRes.winner === 'remote' && existingState && !existingState.record.deleted) {
            preDeleteEntries.set(key, structuredClone(existingState))
          }
          const needsLocalDelete =
            mergeRes.winner === 'remote' &&
            (!existingState ||
              !existingState.record.deleted ||
              existingState.pendingDeleteApply !== undefined ||
              existingState.pendingApply !== undefined ||
              existingState.gated === true)
          draftState.items[key] = {
            etag: fetched.etag ?? meta.etag ?? null,
            revision: remoteDeleteRevision,
            remoteItemId: meta.itemId,
            ...(mergeRes.conflict ? { conflictHold: true } : {}),
            ...(localLiveWon ? { pendingUpload: true } : {}),
            ...(needsLocalDelete ? { pendingDeleteApply: 'failed' as const } : {}),
            record: mergeRes.record,
          }
          if (mergeRes.winner === 'remote') {
            if (needsLocalDelete) {
              applyBatch.deletes.push({ domain: meta.domain, itemId: logicalItemId })
            }
            pendingGateRemovals.push({ domain: meta.domain, itemId: logicalItemId })
            delete draftState.stagedExecutables[`${meta.domain}:${logicalItemId}`]
            dirtyItemKeys.delete(key)
          } else if (mergeRes.conflict) {
            draftState.conflicts.push(mergeRes.conflict)
            newConflicts.push(mergeRes.conflict)
            dirtyItemKeys.delete(key)
          } else if (localLiveWon) {
            dirtyItemKeys.add(key)
          } else {
            dirtyItemKeys.delete(key)
          }
          pulledCount += 1
          continue
        }

        const decrypted = decryptSyncJson<SyncedCollectionItemPayload>({
          masterKey,
          accountId: this.options.accountId,
          domain: meta.domain,
          schemaVersion: fetched.schemaVersion,
          itemId: meta.itemId,
          ciphertext: fetched.ciphertext,
        })

        // 校验并还原加密载荷内保存的完整原始业务 itemId（兼容超长哈希截断键与历史未编码键）
        const payloadItemId =
          typeof decrypted.itemId === 'string' && decrypted.itemId.length > 0
            ? decrypted.itemId
            : null
        if (
          payloadItemId !== null &&
          payloadItemId !== meta.itemId &&
          encodeSyncItemId(payloadItemId) !== meta.itemId
        ) {
          continue
        }
        const logicalItemId = payloadItemId ?? knownLogical ?? meta.itemId
        wireToLogical.set(itemKey(meta.domain, meta.itemId), logicalItemId)

        if (isScopeUnavailable(meta.domain, logicalItemId, unavailableScopes)) {
          skippedUnavailableRemote = true
          continue
        }

        const key = itemKey(meta.domain, logicalItemId)
        const existingState = draftState.items[key]

        // 远端资产反序列化安全校验与跨机降级
        const sanitizedRemoteValue = this.sanitizeIncomingItem(
          meta.domain,
          decrypted.value,
          decrypted.deviceId,
        )
        if (sanitizedRemoteValue === null) continue
        if (!this.isItemEnabled(meta.domain, logicalItemId, sanitizedRemoteValue)) continue

        const remoteRecord = createActiveRecord({
          domain: meta.domain,
          itemId: logicalItemId,
          value: sanitizedRemoteValue,
          lamport: decrypted.lamport,
          updatedAt: decrypted.updatedAt,
          deviceId: decrypted.deviceId,
          baseChecksum: decrypted.baseChecksum,
        })
        draftState.lamport = Math.max(draftState.lamport, remoteRecord.lamport)

        if (
          existingState?.conflictHold ||
          this.hasUnresolvedConflict(meta.domain, logicalItemId, draftState)
        ) {
          // Keep existing unresolved conflict intact while tracking latest remote revision and ETag.
          const unresolved = this.latestUnresolvedConflict(meta.domain, logicalItemId, draftState)
          if (unresolved) {
            unresolved.remoteValue = structuredClone(sanitizedRemoteValue)
            unresolved.remoteChecksum = remoteRecord.checksum ?? ''
            unresolved.remoteUpdatedAt = remoteRecord.updatedAt
            unresolved.remoteDeviceId = remoteRecord.deviceId
            delete unresolved.encryptedValues
          }
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            conflictHold: true,
            record: existingState?.record ?? remoteRecord,
          }
          dirtyItemKeys.delete(key)
          pulledCount += 1
          continue
        }

        const mergeRes = mergeCollectionItem(existingState?.record ?? null, remoteRecord, { now })
        if (mergeRes.conflict) {
          draftState.conflicts.push(mergeRes.conflict)
          newConflicts.push(mergeRes.conflict)
          // For local-delete vs remote-modify conflicts, keep the local tombstone in state.items under
          // conflictHold rather than storing an unapplied active record that could trigger a silent DELETE.
          const heldRecord = existingState?.record.deleted
            ? {
                ...structuredClone(existingState.record),
                lamport: mergeRes.record.lamport,
              }
            : mergeRes.record
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            conflictHold: true,
            record: heldRecord,
          }
          // 冲突期间暂停推送该条目，等待用户决策避免静默覆盖
          dirtyItemKeys.delete(key)
          pulledCount += 1
          continue
        }

        if (mergeRes.winner === 'remote') {
          const contentChanged =
            !existingState ||
            existingState.gated === true ||
            existingState.pendingApply !== undefined ||
            existingState.record.deleted ||
            existingState.record.checksum !== mergeRes.record.checksum

          const gateAllowed = await this.evaluateIncomingExecutableGate({
            domain: meta.domain,
            itemId: logicalItemId,
            value: sanitizedRemoteValue,
            sourceDeviceId: decrypted.deviceId,
            record: mergeRes.record,
            state: draftState,
          })
          if (!gateAllowed) {
            // Unapproved executable: keep staged and mark gated so local state never uploads a delete.
            draftState.items[key] = {
              etag: fetched.etag,
              revision: fetched.revision,
              remoteItemId: meta.itemId,
              gated: true,
              record: existingState?.record ?? mergeRes.record,
            }
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }

          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            gated: false,
            ...(contentChanged ? { pendingApply: 'failed' as const } : {}),
            record: mergeRes.record,
          }
          if (contentChanged) {
            applyBatch.upserts.push({
              domain: meta.domain,
              itemId: logicalItemId,
              value: structuredClone(sanitizedRemoteValue),
            })
          }
          dirtyItemKeys.delete(key)
        } else {
          const needsPush = mergeRes.record.checksum !== remoteRecord.checksum
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            ...(existingState?.pendingApply && !needsPush
              ? {
                  pendingApply: existingState.pendingApply,
                  ...(existingState.pendingApplyReason
                    ? { pendingApplyReason: existingState.pendingApplyReason }
                    : {}),
                }
              : {}),
            ...(existingState?.pendingDeleteApply && mergeRes.record.deleted
              ? {
                  pendingDeleteApply: existingState.pendingDeleteApply,
                  ...(existingState.pendingDeleteApplyReason
                    ? { pendingDeleteApplyReason: existingState.pendingDeleteApplyReason }
                    : {}),
                }
              : {}),
            ...(needsPush ? { pendingUpload: true } : {}),
            record: mergeRes.record,
          }
          if (needsPush) {
            dirtyItemKeys.add(key)
          } else {
            dirtyItemKeys.delete(key)
          }
        }
        pulledCount += 1
      }

      // Compute the target cursor, but do not advance cursor or commit pulled items until backup
      // and local application succeed.
      const nextCursor = !skippedUnavailableRemote
        ? Math.max(draftState.cursor, listRes.nextCursor)
        : draftState.cursor

      // 4. Snapshot before applying pulled remote changes and retry any previously deferred/failed items.
      let backupCreated: SyncBackupSnapshot | null = null
      let hasFailedDeleteApply = false
      const pendingRetryUpserts: SyncApplyBatch['upserts'] = []
      const pendingRetryDeletes: SyncApplyBatch['deletes'] = []
      const batchUpsertKeys = new Set(applyBatch.upserts.map((u) => itemKey(u.domain, u.itemId)))
      const batchDeleteKeys = new Set(applyBatch.deletes.map((d) => itemKey(d.domain, d.itemId)))
      for (const [key, entry] of Object.entries(draftState.items)) {
        if (entry.pendingDeleteApply) {
          if (!entry.record.deleted || entry.gated) {
            delete entry.pendingDeleteApply
            delete entry.pendingDeleteApplyReason
          } else if (entry.record.domain === 'settings') {
            delete entry.pendingDeleteApply
            delete entry.pendingDeleteApplyReason
          } else {
            const domain = entry.record.domain
            let shouldRetryDelete = true
            if (
              entry.pendingDeleteApply === 'deferred' &&
              entry.pendingDeleteApplyReason === 'unmapped_bot'
            ) {
              let retryUnmappedBotMemory = false
              if (domain === 'memory' && entry.record.itemId.startsWith('bot:')) {
                const secondColon = entry.record.itemId.indexOf(':', 4)
                if (secondColon > 4) {
                  const botPersonaId = `bot-persona:${entry.record.itemId.slice(4, secondColon)}`
                  retryUnmappedBotMemory =
                    batchUpsertKeys.has(itemKey('optional', botPersonaId)) ||
                    Object.hasOwn(exportedLocal.optional, botPersonaId)
                }
              }
              shouldRetryDelete = retryUnmappedBotMemory
            }
            if (
              shouldRetryDelete &&
              !batchUpsertKeys.has(key) &&
              !batchDeleteKeys.has(key) &&
              this.isItemEnabled(domain, entry.record.itemId) &&
              !isScopeUnavailable(domain, entry.record.itemId, unavailableScopes) &&
              !entry.conflictHold &&
              !this.hasUnresolvedConflict(domain, entry.record.itemId, draftState)
            ) {
              pendingRetryDeletes.push({
                domain,
                itemId: entry.record.itemId,
              })
            }
          }
        }
        if (!entry.pendingApply) continue
        if (entry.record.deleted || entry.gated || entry.record.value === null) {
          delete entry.pendingApply
          delete entry.pendingApplyReason
          continue
        }
        if (
          entry.pendingApply === 'deferred' &&
          (entry.pendingApplyReason === 'single_host_remote_owner' ||
            entry.pendingApplyReason === 'relocated_to_other_host' ||
            entry.pendingApplyReason === 'backup_only' ||
            entry.pendingApplyReason === 'unmapped_bot')
        ) {
          let retryUnmappedBotMemory = false
          if (
            entry.pendingApplyReason === 'unmapped_bot' &&
            entry.record.domain === 'memory' &&
            entry.record.itemId.startsWith('bot:')
          ) {
            const secondColon = entry.record.itemId.indexOf(':', 4)
            if (secondColon > 4) {
              const botPersonaId = `bot-persona:${entry.record.itemId.slice(4, secondColon)}`
              retryUnmappedBotMemory =
                batchUpsertKeys.has(itemKey('optional', botPersonaId)) ||
                Object.hasOwn(exportedLocal.optional, botPersonaId)
            }
          }
          if (!retryUnmappedBotMemory) continue
        }
        const domain = entry.record.domain
        if (domain === 'settings') {
          delete entry.pendingApply
          continue
        }
        if (batchUpsertKeys.has(key) || batchDeleteKeys.has(key)) continue
        if (!this.isItemEnabled(domain, entry.record.itemId, entry.record.value)) continue
        if (isScopeUnavailable(domain, entry.record.itemId, unavailableScopes)) continue
        if (this.hasUnresolvedConflict(domain, entry.record.itemId, draftState)) continue
        pendingRetryUpserts.push({
          domain,
          itemId: entry.record.itemId,
          value: structuredClone(entry.record.value),
        })
      }

      const pulledChangeCount =
        Object.keys(applyBatch.settings).length +
        applyBatch.upserts.length +
        applyBatch.deletes.length

      if (pulledChangeCount > 0) {
        for (const retryUpsert of pendingRetryUpserts) {
          applyBatch.upserts.push(retryUpsert)
        }
        for (const retryDelete of pendingRetryDeletes) {
          applyBatch.deletes.push(retryDelete)
        }
        const affectedDomains: ConfigSyncDomain[] = []
        if (Object.keys(applyBatch.settings).length > 0) affectedDomains.push('settings')
        for (const u of applyBatch.upserts) affectedDomains.push(u.domain)
        for (const d of applyBatch.deletes) affectedDomains.push(d.domain)

        const backupDomains = [...new Set(affectedDomains)].filter((d) => d !== 'secrets')
        if (backupDomains.length > 0) {
          if (this.disposed) {
            this.runState = 'idle'
            return this.disabledSyncResult()
          }
          backupCreated = await this.backupStore.createBackup({
            reason: 'pre-sync-apply',
            domains: backupDomains,
            optionalDomains: { ...this.optionalDomains },
            itemCount:
              Object.keys(applyBatch.settings).length +
              applyBatch.upserts.filter((u) => u.domain !== 'secrets').length +
              applyBatch.deletes.filter((d) => d.domain !== 'secrets').length,
            state: this.sanitizeBackupState(exportedLocal),
            now,
          })
        }
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const applyResult = await this.options.adapter.applyRemoteChanges(applyBatch)
        this.recordApplyOutcomes(applyBatch.upserts, applyResult, draftState)
        const deleteOutcomeSummary = this.recordDeleteOutcomes(
          applyBatch.deletes,
          applyResult,
          draftState,
          preDeleteEntries,
          dirtyItemKeys,
        )
        hasFailedDeleteApply = deleteOutcomeSummary.failedKeys.size > 0
      } else if (pendingRetryUpserts.length > 0 || pendingRetryDeletes.length > 0) {
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const applyResult = await this.options.adapter.applyRemoteChanges({
          settings: {},
          upserts: pendingRetryUpserts,
          deletes: pendingRetryDeletes,
        })
        const appliedKeys = this.recordApplyOutcomes(pendingRetryUpserts, applyResult, draftState)
        const deleteOutcomeSummary = this.recordDeleteOutcomes(
          pendingRetryDeletes,
          applyResult,
          draftState,
          preDeleteEntries,
          dirtyItemKeys,
        )
        hasFailedDeleteApply = deleteOutcomeSummary.failedKeys.size > 0
        const nonSecretAppliedCount =
          pendingRetryUpserts.filter(
            (u) => u.domain !== 'secrets' && appliedKeys.has(itemKey(u.domain, u.itemId)),
          ).length +
          pendingRetryDeletes.filter(
            (d) =>
              d.domain !== 'secrets' &&
              deleteOutcomeSummary.appliedKeys.has(itemKey(d.domain, d.itemId)),
          ).length
        if (nonSecretAppliedCount > 0) {
          const appliedDomains = [
            ...new Set([
              ...pendingRetryUpserts
                .filter((u) => appliedKeys.has(itemKey(u.domain, u.itemId)))
                .map((u) => u.domain),
              ...pendingRetryDeletes
                .filter((d) => deleteOutcomeSummary.appliedKeys.has(itemKey(d.domain, d.itemId)))
                .map((d) => d.domain),
            ]),
          ].filter((d) => d !== 'secrets')
          if (appliedDomains.length > 0) {
            backupCreated = await this.backupStore.createBackup({
              reason: 'pre-sync-apply',
              domains: appliedDomains,
              optionalDomains: { ...this.optionalDomains },
              itemCount: nonSecretAppliedCount,
              state: this.sanitizeBackupState(exportedLocal),
              now,
            })
          }
        }
      }

      // Commit staged pull/apply metadata and advance cursor only when backup & apply succeeded
      // and no delete tombstone failed to apply locally.
      draftState.cursor =
        !skippedUnavailableRemote && !hasFailedDeleteApply ? nextCursor : draftState.cursor
      for (const removal of pendingGateRemovals) {
=======
      if (draftState.vaultGeneration === 0) {
        draftState.vaultGeneration = Math.max(1, remoteStatus.vaultGeneration)
      } else if (
        remoteStatus.vaultGeneration > 0 &&
        remoteStatus.vaultGeneration !== draftState.vaultGeneration
      ) {
        if (!options.acceptGenerationReset) {
          this.runState = 'generation_mismatch'
          this.lastError = `Vault generation mismatch: local=${draftState.vaultGeneration}, remote=${remoteStatus.vaultGeneration}`
          return {
            status: 'generation_mismatch',
            vaultGeneration: draftState.vaultGeneration,
            serverGeneration: remoteStatus.vaultGeneration,
            pulled: 0,
            pushed: 0,
            deleted: 0,
            conflicts: [],
            pendingApprovals: this.gate.listPending(),
            backupCreated: null,
            error: this.lastError,
          }
        }
        this.resetLocalMetadataForGeneration(draftState, remoteStatus.vaultGeneration)
        resetGeneration = true
      }

      // 2. 导出本机白名单快照；对于已初始化过同步基线的设备先检测本地增量改动，
      //    而首次接入新设备（lastSyncAt === null）需先拉取云端基线，避免出厂默认值反向覆盖云端配置。
      let rawLocal = await this.options.adapter.readLocalInput()
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }
      if (rawLocal.optional?.botOwner?.hostId) {
        this.localHostId = rawLocal.optional.botOwner.hostId
      }
      let exportedLocal = exportPortableWorkspace(rawLocal, this.providerOptions)
      for (const warning of exportedLocal.warnings) {
        this.options.log?.warn(`Config sync export warning: ${warning}`)
      }
      const recoveredLocal = await this.recoverPendingSettingsApplies(
        rawLocal,
        exportedLocal,
        draftState,
        masterKey,
      )
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }
      rawLocal = recoveredLocal.rawLocal
      exportedLocal = recoveredLocal.exportedLocal
      if (rawLocal.optional?.botOwner?.hostId) {
        this.localHostId = rawLocal.optional.botOwner.hostId
      }
      const selfOwner = this.localBotOwner(rawLocal.optional?.botOwner?.hostId)
      let unavailableScopes = new Set<SyncUnavailableScope>(exportedLocal.unavailableScopes ?? [])
      const now = this.now()
      const isBootstrapSync = draftState.lastSyncAt === null && draftState.cursor === 0
      const dirtyGroups = isBootstrapSync
        ? new Set<string>()
        : this.reconcileLocalSettings(exportedLocal.settings, now, draftState)
      // A first sync that stopped halfway already tracks items, whose local changes count.
      const dirtyItemKeys =
        isBootstrapSync && Object.keys(draftState.items).length === 0
          ? new Set<string>()
          : this.reconcileLocalCollections(exportedLocal, now, draftState, selfOwner)

      // 清理过期 90 天墓碑
      const allRecords: Record<string, CollectionItemRecord> = {}
      for (const [k, entry] of Object.entries(draftState.items)) {
        if (
          entry.conflictHold ||
          entry.pendingDeleteApply ||
          this.hasUnresolvedConflict(entry.record.domain, entry.record.itemId, draftState)
        ) {
          continue
        }
        allRecords[k] = entry.record
      }
      const { prunedIds } = pruneExpiredTombstones(allRecords, now)
      for (const id of prunedIds) {
        delete draftState.items[id]
      }

      // 3. 拉取远端增量变化并执行解密、合并与可执行门禁检查
      const listRes = await this.options.backend.list({
        since: draftState.cursor,
        includeDeleted: true,
      })
      if (this.disposed) {
        this.runState = 'idle'
        return this.disabledSyncResult()
      }

      if (listRes.vaultGeneration > 0 && listRes.vaultGeneration !== draftState.vaultGeneration) {
        if (!options.acceptGenerationReset) {
          this.runState = 'generation_mismatch'
          this.lastError = `Vault generation mismatch: local=${draftState.vaultGeneration}, remote=${listRes.vaultGeneration}`
          return {
            status: 'generation_mismatch',
            vaultGeneration: draftState.vaultGeneration,
            serverGeneration: listRes.vaultGeneration,
            pulled: 0,
            pushed: 0,
            deleted: 0,
            conflicts: [],
            pendingApprovals: this.gate.listPending(),
            backupCreated: null,
            error: this.lastError,
          }
        }
        this.resetLocalMetadataForGeneration(draftState, listRes.vaultGeneration)
        resetGeneration = true
      }

      // A provider the cloud has under the id of another, never synced one here: the local one
      // moves to an id of its own first, so both stay. A reset vault only lost its sync history.
      if (
        !resetGeneration &&
        (await this.separateUnsyncedProviders(
          listRes.items,
          exportedLocal,
          unavailableScopes,
          draftState,
          masterKey,
        ))
      ) {
        rawLocal = await this.options.adapter.readLocalInput()
        exportedLocal = exportPortableWorkspace(rawLocal, this.providerOptions)
        unavailableScopes = new Set(exportedLocal.unavailableScopes ?? [])
        for (const [key, entry] of Object.entries(draftState.items)) {
          const { domain, itemId } = entry.record
          const providerId =
            domain === 'optional' && itemId.startsWith(MODEL_PROVIDER_PREFIX)
              ? itemId.slice(MODEL_PROVIDER_PREFIX.length)
              : domain === 'secrets' && itemId.startsWith(PROVIDER_KEY_PREFIX)
                ? itemId.slice(PROVIDER_KEY_PREFIX.length)
                : null
          if (
            providerId === null ||
            !isNeverSynced(entry) ||
            isScopeUnavailable('optional', MODEL_PROVIDER_PREFIX + providerId, unavailableScopes) ||
            Object.hasOwn(exportedLocal.optional, MODEL_PROVIDER_PREFIX + providerId)
          ) {
            continue
          }
          delete draftState.items[key]
          dirtyItemKeys.delete(key)
        }
        if (!isBootstrapSync) {
          for (const group of this.reconcileLocalSettings(
            exportedLocal.settings,
            now,
            draftState,
          )) {
            dirtyGroups.add(group)
          }
          for (const key of this.reconcileLocalCollections(
            exportedLocal,
            now,
            draftState,
            selfOwner,
          )) {
            dirtyItemKeys.add(key)
          }
        }
      }
      const unsyncedKeyOwners = this.unsyncedKeyOwners(rawLocal, draftState)
      const unexportedKeys = new Set(
        (exportedLocal.skippedSensitiveItems ?? []).map((item) =>
          itemKey(item.domain, item.itemId),
        ),
      )

      const applyBatch: SyncApplyBatch = { settings: {}, upserts: [], deletes: [] }
      const preDeleteEntries = new Map<string, PersistedItemState>()
      const newConflicts: SyncConflictCopy[] = []
      const pendingGateRemovals: Array<{
        domain: Exclude<ConfigSyncDomain, 'settings'>
        itemId: string
      }> = []
      let pulledCount = 0
      let skippedUnavailableRemote = false

      // 建立 `wireItemId -> logicalItemId` 反查索引，确保超 128 字符 `_h1_` 哈希键在收到无密文 410 删除墓碑时也能精确还原业务 ID
      const wireToLogical = new Map<string, string>()
      for (const entry of Object.values(draftState.items)) {
        const recDomain = entry.record.domain
        const recLogical = entry.record.itemId
        wireToLogical.set(itemKey(recDomain, encodeSyncItemId(recLogical)), recLogical)
        if (entry.remoteItemId) {
          wireToLogical.set(itemKey(recDomain, entry.remoteItemId), recLogical)
        }
      }
      for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
        const localMap = exportedLocal[domain] as Record<string, unknown>
        for (const localLogical of Object.keys(localMap)) {
          const mapKey = itemKey(domain, encodeSyncItemId(localLogical))
          if (!wireToLogical.has(mapKey)) {
            wireToLogical.set(mapKey, localLogical)
          }
        }
      }

      for (const meta of listRes.items) {
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const knownLogical =
          wireToLogical.get(itemKey(meta.domain, meta.itemId)) ?? decodeSyncItemId(meta.itemId)
        const precheckItemId = knownLogical ?? meta.itemId
        if (!this.isItemEnabled(meta.domain, precheckItemId)) continue

        if (meta.domain === 'settings') {
          if (meta.deleted) continue
          const fetched = await this.options.backend.get('settings', meta.itemId)
          if (!fetched || fetched.deleted) continue
          const payload = decryptSyncJson<SyncedSettingsGroupPayload>({
            masterKey,
            accountId: this.options.accountId,
            domain: 'settings',
            schemaVersion: fetched.schemaVersion,
            itemId: meta.itemId,
            ciphertext: fetched.ciphertext,
          })
          const payloadGroupId =
            typeof payload.groupId === 'string' && payload.groupId.length > 0
              ? payload.groupId
              : null
          if (
            payloadGroupId !== null &&
            payloadGroupId !== meta.itemId &&
            encodeSyncItemId(payloadGroupId) !== meta.itemId
          ) {
            continue
          }
          const groupId = payloadGroupId ?? knownLogical ?? meta.itemId
          const localGroup = draftState.settingsGroups[groupId] ?? {
            etag: null,
            revision: 0,
            fields: {},
          }
          const mergeRes = mergeScalarFields(
            this.withUnsyncedSettingsKept(
              localGroup,
              localGroup.fields,
              payload.fields,
              draftState.lamport,
            ),
            payload.fields,
            draftState.lamport,
          )
          draftState.lamport = Math.max(draftState.lamport, mergeRes.nextLamport)
          const needsPush =
            computeSyncChecksum(mergeRes.merged) !== computeSyncChecksum(payload.fields)
          draftState.settingsGroups[groupId] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            ...(needsPush ? { pendingUpload: true } : {}),
            syncedItems: settingItemIds(payload.fields),
            fields: mergeRes.merged,
          }
          for (const key of mergeRes.changedKeys) {
            const rec = mergeRes.merged[key]
            // A setting this device never synced keeps its value when the cloud's was cleared.
            const unsyncedHere = !localGroup.fields[key] && isClearedSetting(key, rec?.value)
            if (rec && !rec.deleted && !unsyncedHere) {
              applyBatch.settings[key] = settingToApply(localGroup, key, rec.value)
            }
          }
          // 若本地仍有较新字段胜过远端，保留该组为脏以便推送
          if (needsPush) {
            dirtyGroups.add(groupId)
          } else {
            dirtyGroups.delete(groupId)
          }
          pulledCount += 1
          continue
        }

        if (isScopeUnavailable(meta.domain, precheckItemId, unavailableScopes)) {
          skippedUnavailableRemote = true
          continue
        }

        const fetched = await this.options.backend.get(meta.domain, meta.itemId)

        if (fetched === null) continue

        if (fetched.deleted) {
          if (knownLogical === null) {
            // 超长哈希键在本机既无同步历史也无本地数据，删除墓碑直接视为空操作跳过
            pulledCount += 1
            continue
          }
          const logicalItemId = knownLogical
          const key = itemKey(meta.domain, logicalItemId)
          if (this.skipUnexportedLocal(key, draftState, unexportedKeys)) {
            pulledCount += 1
            continue
          }
          const existingState = this.localItemState(
            meta.domain,
            logicalItemId,
            draftState,
            exportedLocal,
            now,
          )
          const remoteDeleteRevision = fetched.revision || meta.revision
          const remoteTomb = createTombstoneRecord({
            domain: meta.domain,
            itemId: logicalItemId,
            lamport: Math.max(draftState.lamport + 1, (existingState?.record.lamport ?? 0) + 1),
            deletedAt: fetched.updatedAt || meta.updatedAt || now,
            deviceId: meta.deviceId ?? 'remote',
            baseChecksum: existingState?.record.baseChecksum ?? null,
          })
          if (
            existingState?.conflictHold ||
            this.hasUnresolvedConflict(meta.domain, logicalItemId, draftState)
          ) {
            // Hold conflicted items until explicit user resolution; refresh remote side metadata only.
            const unresolved = this.latestUnresolvedConflict(meta.domain, logicalItemId, draftState)
            if (unresolved) {
              unresolved.remoteValue = null
              unresolved.remoteChecksum = 'deleted'
              unresolved.remoteUpdatedAt = remoteTomb.updatedAt
              unresolved.remoteDeviceId = remoteTomb.deviceId
              delete unresolved.encryptedValues
            }
            draftState.items[key] = {
              etag: fetched.etag ?? meta.etag ?? null,
              revision: remoteDeleteRevision,
              remoteItemId: meta.itemId,
              conflictHold: true,
              record: existingState?.record ?? remoteTomb,
            }
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }
          const localLiveBot =
            meta.domain === 'optional' ? exportedLocal.optional[logicalItemId] : undefined
          const existingOwnedBySelf = Boolean(
            existingState &&
            !existingState.record.deleted &&
            isSelfOwnedSingleHostBot(existingState.record.value, selfOwner),
          )
          const existingOwnedByRemote = Boolean(
            existingState &&
            !existingState.record.deleted &&
            isRemoteOwnedSingleHostBot(existingState.record.value, selfOwner),
          )
          const protectLocalSingleHostBot =
            meta.domain === 'optional' &&
            localLiveBot !== undefined &&
            (existingOwnedBySelf ||
              (!existingOwnedByRemote && isSelfOwnedSingleHostBot(localLiveBot, selfOwner)))
          if (protectLocalSingleHostBot) {
            // Protect a Home Host's active single-host Bot from non-home DELETE tombstones and heal the vault.
            draftState.lamport = Math.max(draftState.lamport + 1, remoteTomb.lamport + 1)
            const preservedRecord =
              existingState && !existingState.record.deleted
                ? {
                    ...structuredClone(existingState.record),
                    lamport: draftState.lamport,
                    baseChecksum: null,
                  }
                : createActiveRecord({
                    domain: meta.domain,
                    itemId: logicalItemId,
                    value: localLiveBot,
                    lamport: draftState.lamport,
                    updatedAt: now,
                    deviceId: this.options.deviceId,
                    baseChecksum: null,
                  })
            draftState.items[key] = {
              etag: null,
              revision: remoteDeleteRevision,
              remoteItemId: meta.itemId,
              pendingUpload: true,
              record: preservedRecord,
            }
            dirtyItemKeys.add(key)
            pulledCount += 1
            continue
          }
          if (
            existingState &&
            existingState.record.deleted &&
            existingState.pendingDeleteApply &&
            remoteDeleteRevision > 0 &&
            existingState.revision >= remoteDeleteRevision
          ) {
            // Re-queue pending local delete retry without inflating the tombstone's Lamport clock.
            applyBatch.deletes.push({ domain: meta.domain, itemId: logicalItemId })
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }
          if (
            existingState &&
            !existingState.pendingDeleteApply &&
            remoteDeleteRevision > 0 &&
            existingState.revision >= remoteDeleteRevision &&
            (existingState.record.deleted || existingState.pendingUpload)
          ) {
            // Already applied this remote tombstone revision (e.g. cursor held back by another
            // failed delete in an earlier round); skip so a later local recreation is not wiped.
            continue
          }
          const mergeRes = this.mergeRemoteDeletion(
            existingState?.record ?? null,
            remoteTomb,
            unsyncedKeyOwners.has(key),
            now,
          )
          const localLiveWon = mergeRes.winner === 'local' && !mergeRes.record.deleted
          if (mergeRes.winner === 'remote' && existingState && !existingState.record.deleted) {
            preDeleteEntries.set(key, structuredClone(existingState))
          }
          // Without a state the item is either gone or was never synced: nothing to delete here.
          const needsLocalDelete =
            mergeRes.winner === 'remote' &&
            existingState !== undefined &&
            (!existingState.record.deleted ||
              existingState.pendingDeleteApply !== undefined ||
              existingState.pendingApply !== undefined ||
              existingState.gated === true)
          draftState.items[key] = {
            // Without an ETag, as after a delete of our own, so the next sync does not send it again.
            etag: mergeRes.record.deleted ? null : (fetched.etag ?? meta.etag ?? null),
            revision: remoteDeleteRevision,
            remoteItemId: meta.itemId,
            ...(mergeRes.conflict ? { conflictHold: true } : {}),
            ...(localLiveWon ? { pendingUpload: true } : {}),
            ...(needsLocalDelete
              ? {
                  pendingDeleteApply: 'failed' as const,
                  pendingLocalChecksum: exportedChecksum(exportedLocal, meta.domain, logicalItemId),
                }
              : {}),
            record: mergeRes.record,
          }
          if (mergeRes.winner === 'remote') {
            if (needsLocalDelete) {
              applyBatch.deletes.push({ domain: meta.domain, itemId: logicalItemId })
            }
            pendingGateRemovals.push({ domain: meta.domain, itemId: logicalItemId })
            delete draftState.stagedExecutables[`${meta.domain}:${logicalItemId}`]
            dirtyItemKeys.delete(key)
          } else if (mergeRes.conflict) {
            draftState.conflicts.push(mergeRes.conflict)
            newConflicts.push(mergeRes.conflict)
            dirtyItemKeys.delete(key)
          } else if (localLiveWon) {
            dirtyItemKeys.add(key)
          } else {
            dirtyItemKeys.delete(key)
          }
          pulledCount += 1
          continue
        }

        const decrypted = decryptSyncJson<SyncedCollectionItemPayload>({
          masterKey,
          accountId: this.options.accountId,
          domain: meta.domain,
          schemaVersion: fetched.schemaVersion,
          itemId: meta.itemId,
          ciphertext: fetched.ciphertext,
        })

        // 校验并还原加密载荷内保存的完整原始业务 itemId（兼容超长哈希截断键与历史未编码键）
        const payloadItemId =
          typeof decrypted.itemId === 'string' && decrypted.itemId.length > 0
            ? decrypted.itemId
            : null
        if (
          payloadItemId !== null &&
          payloadItemId !== meta.itemId &&
          encodeSyncItemId(payloadItemId) !== meta.itemId
        ) {
          continue
        }
        const logicalItemId = payloadItemId ?? knownLogical ?? meta.itemId
        wireToLogical.set(itemKey(meta.domain, meta.itemId), logicalItemId)

        if (isScopeUnavailable(meta.domain, logicalItemId, unavailableScopes)) {
          skippedUnavailableRemote = true
          continue
        }

        const key = itemKey(meta.domain, logicalItemId)
        if (this.skipUnexportedLocal(key, draftState, unexportedKeys)) {
          pulledCount += 1
          continue
        }
        const existingState = this.localItemState(
          meta.domain,
          logicalItemId,
          draftState,
          exportedLocal,
          now,
        )

        // 远端资产反序列化安全校验与跨机降级
        const sanitizedRemoteValue = this.sanitizeIncomingItem(
          meta.domain,
          decrypted.value,
          decrypted.deviceId,
        )
        if (sanitizedRemoteValue === null) continue
        if (!this.isItemEnabled(meta.domain, logicalItemId, sanitizedRemoteValue)) continue

        const remoteRecord = createActiveRecord({
          domain: meta.domain,
          itemId: logicalItemId,
          value: sanitizedRemoteValue,
          lamport: decrypted.lamport,
          updatedAt: decrypted.updatedAt,
          deviceId: decrypted.deviceId,
          baseChecksum: decrypted.baseChecksum,
        })
        draftState.lamport = Math.max(draftState.lamport, remoteRecord.lamport)

        if (
          existingState?.conflictHold ||
          this.hasUnresolvedConflict(meta.domain, logicalItemId, draftState)
        ) {
          // Keep existing unresolved conflict intact while tracking latest remote revision and ETag.
          const unresolved = this.latestUnresolvedConflict(meta.domain, logicalItemId, draftState)
          if (unresolved) {
            unresolved.remoteValue = structuredClone(sanitizedRemoteValue)
            unresolved.remoteChecksum = remoteRecord.checksum ?? ''
            unresolved.remoteUpdatedAt = remoteRecord.updatedAt
            unresolved.remoteDeviceId = remoteRecord.deviceId
            delete unresolved.encryptedValues
          }
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            conflictHold: true,
            record: existingState?.record ?? remoteRecord,
          }
          dirtyItemKeys.delete(key)
          pulledCount += 1
          continue
        }

        // A deletion the cloud already has says nothing about an item created again after it.
        const mergeRes = mergeCollectionItem(
          existingState && !isSettledDeletion(existingState) ? existingState.record : null,
          remoteRecord,
          { now },
        )
        if (mergeRes.conflict) {
          draftState.conflicts.push(mergeRes.conflict)
          newConflicts.push(mergeRes.conflict)
          // For local-delete vs remote-modify conflicts, keep the local tombstone in state.items under
          // conflictHold rather than storing an unapplied active record that could trigger a silent DELETE.
          const heldRecord = existingState?.record.deleted
            ? {
                ...structuredClone(existingState.record),
                lamport: mergeRes.record.lamport,
              }
            : mergeRes.record
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            conflictHold: true,
            record: heldRecord,
          }
          // 冲突期间暂停推送该条目，等待用户决策避免静默覆盖
          dirtyItemKeys.delete(key)
          pulledCount += 1
          continue
        }

        if (mergeRes.winner === 'remote') {
          const contentChanged =
            !existingState ||
            existingState.gated === true ||
            existingState.pendingApply !== undefined ||
            existingState.record.deleted ||
            existingState.record.checksum !== mergeRes.record.checksum

          const gateAllowed = await this.evaluateIncomingExecutableGate({
            domain: meta.domain,
            itemId: logicalItemId,
            value: sanitizedRemoteValue,
            sourceDeviceId: decrypted.deviceId,
            record: mergeRes.record,
            state: draftState,
          })
          if (!gateAllowed) {
            // Unapproved executable: keep staged and mark gated so local state never uploads a delete.
            draftState.items[key] = {
              etag: fetched.etag,
              revision: fetched.revision,
              remoteItemId: meta.itemId,
              gated: true,
              record: existingState?.record ?? mergeRes.record,
            }
            dirtyItemKeys.delete(key)
            pulledCount += 1
            continue
          }

          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            gated: false,
            ...(contentChanged
              ? {
                  pendingApply: 'failed' as const,
                  pendingLocalChecksum: exportedChecksum(exportedLocal, meta.domain, logicalItemId),
                }
              : {}),
            record: mergeRes.record,
          }
          if (contentChanged) {
            applyBatch.upserts.push({
              domain: meta.domain,
              itemId: logicalItemId,
              value: structuredClone(sanitizedRemoteValue),
            })
          }
          dirtyItemKeys.delete(key)
        } else {
          const needsPush = mergeRes.record.checksum !== remoteRecord.checksum
          draftState.items[key] = {
            etag: fetched.etag,
            revision: fetched.revision,
            remoteItemId: meta.itemId,
            ...(existingState?.pendingApply && !needsPush
              ? {
                  pendingApply: existingState.pendingApply,
                  ...(existingState.pendingLocalChecksum !== undefined
                    ? { pendingLocalChecksum: existingState.pendingLocalChecksum }
                    : {}),
                  ...(existingState.pendingApplyReason
                    ? { pendingApplyReason: existingState.pendingApplyReason }
                    : {}),
                }
              : {}),
            ...(existingState?.pendingDeleteApply && mergeRes.record.deleted
              ? {
                  pendingDeleteApply: existingState.pendingDeleteApply,
                  ...(existingState.pendingLocalChecksum !== undefined
                    ? { pendingLocalChecksum: existingState.pendingLocalChecksum }
                    : {}),
                  ...(existingState.pendingDeleteApplyReason
                    ? { pendingDeleteApplyReason: existingState.pendingDeleteApplyReason }
                    : {}),
                }
              : {}),
            ...(needsPush ? { pendingUpload: true } : {}),
            record: mergeRes.record,
          }
          if (needsPush) {
            dirtyItemKeys.add(key)
          } else {
            dirtyItemKeys.delete(key)
          }
        }
        pulledCount += 1
      }

      // Compute the target cursor, but do not advance cursor or commit pulled items until backup
      // and local application succeed.
      const nextCursor = !skippedUnavailableRemote
        ? Math.max(draftState.cursor, listRes.nextCursor)
        : draftState.cursor

      // 4. Snapshot before applying pulled remote changes and retry any previously deferred/failed items.
      let backupCreated: SyncBackupSnapshot | null = null
      let hasFailedDeleteApply = false
      const pendingRetryUpserts: SyncApplyBatch['upserts'] = []
      const pendingRetryDeletes: SyncApplyBatch['deletes'] = []
      const batchUpsertKeys = new Set(applyBatch.upserts.map((u) => itemKey(u.domain, u.itemId)))
      const batchDeleteKeys = new Set(applyBatch.deletes.map((d) => itemKey(d.domain, d.itemId)))
      for (const [key, entry] of Object.entries(draftState.items)) {
        if (entry.pendingDeleteApply) {
          if (!entry.record.deleted || entry.gated) {
            delete entry.pendingDeleteApply
            delete entry.pendingDeleteApplyReason
          } else if (entry.record.domain === 'settings') {
            delete entry.pendingDeleteApply
            delete entry.pendingDeleteApplyReason
          } else {
            const domain = entry.record.domain
            let shouldRetryDelete = true
            if (
              entry.pendingDeleteApply === 'deferred' &&
              entry.pendingDeleteApplyReason === 'unmapped_bot'
            ) {
              let retryUnmappedBotMemory = false
              if (domain === 'memory' && entry.record.itemId.startsWith('bot:')) {
                const secondColon = entry.record.itemId.indexOf(':', 4)
                if (secondColon > 4) {
                  const botPersonaId = `bot-persona:${entry.record.itemId.slice(4, secondColon)}`
                  retryUnmappedBotMemory =
                    batchUpsertKeys.has(itemKey('optional', botPersonaId)) ||
                    Object.hasOwn(exportedLocal.optional, botPersonaId)
                }
              }
              shouldRetryDelete = retryUnmappedBotMemory
            }
            if (
              shouldRetryDelete &&
              !batchUpsertKeys.has(key) &&
              !batchDeleteKeys.has(key) &&
              this.isItemEnabled(domain, entry.record.itemId) &&
              !isScopeUnavailable(domain, entry.record.itemId, unavailableScopes) &&
              !entry.conflictHold &&
              !this.hasUnresolvedConflict(domain, entry.record.itemId, draftState)
            ) {
              pendingRetryDeletes.push({
                domain,
                itemId: entry.record.itemId,
              })
            }
          }
        }
        if (!entry.pendingApply) continue
        if (entry.record.deleted || entry.gated || entry.record.value === null) {
          delete entry.pendingApply
          delete entry.pendingApplyReason
          continue
        }
        if (
          entry.pendingApply === 'deferred' &&
          (entry.pendingApplyReason === 'single_host_remote_owner' ||
            entry.pendingApplyReason === 'relocated_to_other_host' ||
            entry.pendingApplyReason === 'backup_only' ||
            entry.pendingApplyReason === 'unmapped_bot')
        ) {
          let retryUnmappedBotMemory = false
          if (
            entry.pendingApplyReason === 'unmapped_bot' &&
            entry.record.domain === 'memory' &&
            entry.record.itemId.startsWith('bot:')
          ) {
            const secondColon = entry.record.itemId.indexOf(':', 4)
            if (secondColon > 4) {
              const botPersonaId = `bot-persona:${entry.record.itemId.slice(4, secondColon)}`
              retryUnmappedBotMemory =
                batchUpsertKeys.has(itemKey('optional', botPersonaId)) ||
                Object.hasOwn(exportedLocal.optional, botPersonaId)
            }
          }
          if (!retryUnmappedBotMemory) continue
        }
        const domain = entry.record.domain
        if (domain === 'settings') {
          delete entry.pendingApply
          continue
        }
        if (batchUpsertKeys.has(key) || batchDeleteKeys.has(key)) continue
        if (!this.isItemEnabled(domain, entry.record.itemId, entry.record.value)) continue
        if (isScopeUnavailable(domain, entry.record.itemId, unavailableScopes)) continue
        if (this.hasUnresolvedConflict(domain, entry.record.itemId, draftState)) continue
        pendingRetryUpserts.push({
          domain,
          itemId: entry.record.itemId,
          value: structuredClone(entry.record.value),
        })
      }

      const pulledChangeCount =
        Object.keys(applyBatch.settings).length +
        applyBatch.upserts.length +
        applyBatch.deletes.length

      if (pulledChangeCount > 0) {
        for (const retryUpsert of pendingRetryUpserts) {
          applyBatch.upserts.push(retryUpsert)
        }
        for (const retryDelete of pendingRetryDeletes) {
          applyBatch.deletes.push(retryDelete)
        }
        const affectedDomains: ConfigSyncDomain[] = []
        if (Object.keys(applyBatch.settings).length > 0) affectedDomains.push('settings')
        for (const u of applyBatch.upserts) affectedDomains.push(u.domain)
        for (const d of applyBatch.deletes) affectedDomains.push(d.domain)

        const backupDomains = [...new Set(affectedDomains)].filter((d) => d !== 'secrets')
        if (backupDomains.length > 0) {
          if (this.disposed) {
            this.runState = 'idle'
            return this.disabledSyncResult()
          }
          backupCreated = await this.backupStore.createBackup({
            reason: 'pre-sync-apply',
            domains: backupDomains,
            optionalDomains: { ...this.optionalDomains },
            itemCount:
              Object.keys(applyBatch.settings).length +
              applyBatch.upserts.filter((u) => u.domain !== 'secrets').length +
              applyBatch.deletes.filter((d) => d.domain !== 'secrets').length,
            state: this.sanitizeBackupState(exportedLocal),
            now,
          })
        }
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const applyResult = await this.options.adapter.applyRemoteChanges(applyBatch)
        this.recordApplyOutcomes(applyBatch.upserts, applyResult, draftState)
        const deleteOutcomeSummary = this.recordDeleteOutcomes(
          applyBatch.deletes,
          applyResult,
          draftState,
          preDeleteEntries,
          dirtyItemKeys,
        )
        hasFailedDeleteApply = deleteOutcomeSummary.failedKeys.size > 0
      } else if (pendingRetryUpserts.length > 0 || pendingRetryDeletes.length > 0) {
        if (this.disposed) {
          this.runState = 'idle'
          return this.disabledSyncResult()
        }
        const applyResult = await this.options.adapter.applyRemoteChanges({
          settings: {},
          upserts: pendingRetryUpserts,
          deletes: pendingRetryDeletes,
        })
        const appliedKeys = this.recordApplyOutcomes(pendingRetryUpserts, applyResult, draftState)
        const deleteOutcomeSummary = this.recordDeleteOutcomes(
          pendingRetryDeletes,
          applyResult,
          draftState,
          preDeleteEntries,
          dirtyItemKeys,
        )
        hasFailedDeleteApply = deleteOutcomeSummary.failedKeys.size > 0
        const nonSecretAppliedCount =
          pendingRetryUpserts.filter(
            (u) => u.domain !== 'secrets' && appliedKeys.has(itemKey(u.domain, u.itemId)),
          ).length +
          pendingRetryDeletes.filter(
            (d) =>
              d.domain !== 'secrets' &&
              deleteOutcomeSummary.appliedKeys.has(itemKey(d.domain, d.itemId)),
          ).length
        if (nonSecretAppliedCount > 0) {
          const appliedDomains = [
            ...new Set([
              ...pendingRetryUpserts
                .filter((u) => appliedKeys.has(itemKey(u.domain, u.itemId)))
                .map((u) => u.domain),
              ...pendingRetryDeletes
                .filter((d) => deleteOutcomeSummary.appliedKeys.has(itemKey(d.domain, d.itemId)))
                .map((d) => d.domain),
            ]),
          ].filter((d) => d !== 'secrets')
          if (appliedDomains.length > 0) {
            backupCreated = await this.backupStore.createBackup({
              reason: 'pre-sync-apply',
              domains: appliedDomains,
              optionalDomains: { ...this.optionalDomains },
              itemCount: nonSecretAppliedCount,
              state: this.sanitizeBackupState(exportedLocal),
              now,
            })
          }
        }
      }

      // Commit staged pull/apply metadata and advance cursor only when backup & apply succeeded
      // and no delete tombstone failed to apply locally.
      draftState.cursor =
        !skippedUnavailableRemote && !hasFailedDeleteApply ? nextCursor : draftState.cursor
      for (const removal of pendingGateRemovals) {
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        await this.gate.remove(removal.domain, removal.itemId)
      }
      this.checkLive()
      this.state = round.state
      if (this.cursorResetVersion === handledCursorResetVersion) this.pendingCursorReset = false
      committed = true

      this.reconcileLocal(round, latest, { includeUnknown: true })
      const pushStopped = await this.pushChanges(round, latest)
      this.collectIssues(round, latest)
      if (pushStopped) {
        if (pushStopped.status === 'disabled') {
          this.runState = 'idle'
          await this.saveState(masterKey).catch(() => {})
        } else {
          await this.saveState(masterKey)
        }
        return { result: pushStopped, rerun: false }
      }

      // Tell the paired hosts that are online, so they sync without waiting for their timer.
      if (!this.disposed && round.peerChanges.length > 0 && this.options.peerNotifier) {
        await this.options.peerNotifier.notify({
          accountId: this.options.accountId,
          sourceDeviceId: this.options.deviceId,
          vaultGeneration: this.state.vaultGeneration,
          changes: round.peerChanges,
          sentAt: this.now(),
        })
      }

      this.pruneConfirmedTombstones(this.state)
      if (round.rerun !== 'write') this.state.lastSyncAt = this.now()
      this.runState = 'idle'
      await this.saveState(masterKey)
      // A server that still waits for the user needs the keys kept for it.
      const waits = Object.values(this.state.items).some(
        ({ record, gated, pendingApply }) =>
          record.domain === 'mcp' && !record.deleted && (gated || pendingApply),
      )
      if (!waits) await this.options.adapter.lostContentReturned?.()
      if (latest.folderIssues.some((issue) => issue.reason === 'folder_restored')) {
        await this.options.onFolderRestore?.()
        this.checkLive()
        if (await this.options.adapter.resumeRestoredFolders?.(latest.folderIssues))
          round.rerun ||= 'folder'
      }
      return { result: this.roundResult('ok', round), rerun: round.rerun }
    } catch (error) {
      if (this.disposed) {
        this.runState = 'idle'
        return { result: this.disabledSyncResult(), rerun: false }
      }
      if (committed) await this.saveState(masterKey).catch(() => {})
      if (error instanceof SyncBackendError && error.code === 'aborted' && this.isStopped()) {
        this.runState = 'idle'
        return { result: this.disabledSyncResult(), rerun: false }
      }
      const code = error instanceof SyncBackendError ? error.code : null
      this.lastErrorCode = code
      this.lastError = error instanceof Error ? error.message : String(error)
<<<<<<< HEAD
      const status = code === 'pro_required' ? 'pro_required' : 'error'
      this.runState = status
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
=======
      if (error instanceof SyncCryptoError && error.code === 'decrypt_failed') {
        this.lastErrorCode = 'key_mismatch'
      }
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      return {
        result: { ...this.roundResult(status), error: this.lastError },
        rerun: false,
      }
    } finally {
      if (this.writeAbort === writes) this.writeAbort = null
    }
  }

<<<<<<< HEAD
  private roundResult(status: SyncRunResult['status'], round?: SyncRound): SyncRunResult {
    return {
      status,
      vaultGeneration: this.state.vaultGeneration,
      pulled: round?.pulled ?? 0,
      pushed: round?.pushed ?? 0,
      deleted: round?.deleted ?? 0,
      conflicts: round?.conflicts.map((conflict) => this.publicConflictCopy(conflict)) ?? [],
      pendingApprovals: this.pendingApprovals(),
      backupCreated: round?.backup ?? null,
    }
  }

  private proRequired(round: SyncRound): SyncRunResult {
    this.runState = 'pro_required'
    this.lastError = 'pro_required'
    return { ...this.roundResult('pro_required', round), error: 'pro_required' }
  }

  /** Stops until the user confirms that this computer may fill the vault it found. */
  private generationMismatch(round: SyncRound, serverGeneration: number): SyncRunResult {
    this.runState = 'generation_mismatch'
    this.lastError = `Vault generation mismatch: local=${round.state.vaultGeneration}, remote=${serverGeneration}`
    return {
      ...this.roundResult('generation_mismatch', round),
      vaultGeneration: round.state.vaultGeneration,
      serverGeneration,
      error: this.lastError,
    }
  }

  /** The vault is encrypted with another key: only its recovery code or a handoff helps. */
  private keyMismatch(round: SyncRound): SyncRunResult {
    this.runState = 'locked'
    this.lastErrorCode = 'key_mismatch'
    this.lastError = 'The vault is encrypted with another key'
    return { ...this.roundResult('locked', round), error: this.lastError }
  }

  /** Reads the vault's status and settles whether this round may go on with it. */
  private async openVault(
    round: SyncRound,
    options: SyncRunOptions,
  ): Promise<SyncRunResult | null> {
    const status = await this.backend.status()
    if (status.proRequired) return this.proRequired(round)
    const { state } = round
    this.writeKeyId = status.keyId === undefined ? null : syncKeyId(round.masterKey)
    this.state.usedBytes = state.usedBytes = status.usedBytes
    this.state.quotaBytes = state.quotaBytes = status.quotaBytes

    const known = state.vaultGeneration > 0
    const replaced =
      known && status.vaultGeneration > 0 && status.vaultGeneration !== state.vaultGeneration
    let cursor = status.cursor
    if (known && !replaced && cursor === null) {
      const since = state.cursor
      const list = await this.backend.list({ since, includeDeleted: true })
      if (list.vaultGeneration !== status.vaultGeneration) {
        return this.generationMismatch(round, list.vaultGeneration)
      }
      round.earlyList = { since, list }
      cursor = list.nextCursor
    }
    if (replaced || (known && cursor !== null && isAheadOf(state, cursor))) {
      if (!options.acceptGenerationReset) {
        return this.generationMismatch(round, status.vaultGeneration)
      }
      // Another key's vault keeps the old generation here, so nothing is written to it.
      if (status.keyId && status.keyId !== this.writeKeyId) return this.keyMismatch(round)
      this.resetLocalMetadataForGeneration(state, Math.max(1, status.vaultGeneration))
    } else if (!known) {
      state.vaultGeneration = Math.max(1, status.vaultGeneration)
    }
    if (status.keyId && status.keyId !== this.writeKeyId) return this.keyMismatch(round)
    if (status.keyId) state.keyConfirmed = true
    return null
  }

  /**
   * A file that is gone, older than before or moved aside as corrupt leaves its content looking
   * deleted. Forget the affected items so they can come back from the cloud. Keep the baseline
   * of settings we can recover, so concurrent edits can still be compared.
   */
  private async forgetLostContent(state: PersistedSyncState): Promise<boolean> {
    const losses = await this.options.adapter.losses?.()
    if (!losses) return false
    const { knownLosses: known, lastSyncAt } = state
    state.knownLosses = losses.map(({ at }) => at)
    // A state from before they were kept has only the time of its last sync to go by.
    const fresh = losses.filter(({ at }) =>
      known ? !known.includes(at) : lastSyncAt !== null && at > lastSyncAt,
    )
    if (fresh.length === 0) return false
    const isUnknown = fresh.some(({ files }) => files === null)
    const gone = new Set(fresh.flatMap(({ files }) => files?.gone ?? []))
    const replaced = new Set(fresh.flatMap(({ files }) => files?.replaced ?? []))

    // A folder loss does not change other items' baselines or pending deletions.
    const scopes = [...gone, ...replaced].map(folderScope)
    if (!isUnknown && scopes.length > 0 && !scopes.includes(undefined)) {
      for (const [key, { record }] of Object.entries(state.items)) {
        if (record.domain === 'settings') continue
        const scope = scopeOfItem(record.domain, record.itemId)
        if (scope && scopes.includes(scope)) delete state.items[key]
      }
      state.cursor = 0
      return true
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  private reconcileLocalSettings(
    localSettings: Record<string, unknown>,
    now: number,
    state: PersistedSyncState = this.state,
  ): Set<string> {
    const dirtyGroups = new Set<string>()
    if (!this.enabledDomains.has('settings')) return dirtyGroups
    const grouped: Record<string, Record<string, unknown>> = {}
    for (const [key, value] of Object.entries(localSettings)) {
      const groupId = settingsGroupOf(key)
      grouped[groupId] ??= {}
      grouped[groupId]![key] = value
=======
  private reconcileLocalSettings(
    localSettings: Record<string, unknown>,
    now: number,
    state: PersistedSyncState = this.state,
  ): Set<string> {
    const dirtyGroups = new Set<string>()
    if (!this.enabledDomains.has('settings')) return dirtyGroups
    const defaultChecksums = defaultSettingChecksums()
    const grouped: Record<string, Record<string, unknown>> = {}
    for (const [key, value] of Object.entries(localSettings)) {
      const groupId = settingsGroupOf(key)
      grouped[groupId] ??= {}
      grouped[groupId]![key] = value
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    }

    // A saved local choice still has its common ancestor. Keep that baseline so simultaneous
    // edits meet as a conflict, just as they would without the loss.
    const recovered =
      !isUnknown &&
      (gone.has('settings.json') || replaced.has('settings.json')) &&
      (await this.options.adapter.recoverSyncedSettings?.())
    const { settingsGroups } = state
    for (const groupId of Object.keys(settingsGroups)) {
      // In an older copy nothing tells an old value from a new choice, so the cloud's counts.
      const file = groupId === 'memory' ? MEMORY_SETTINGS : 'settings.json'
      if (isUnknown || (replaced.has(file) && !(recovered && file === 'settings.json')))
        delete settingsGroups[groupId]
    }
    if (!recovered && gone.has('settings.json')) state.retaken = [...FIRST_START_SETTINGS]
    state.cursor = 0
    // Only the settings are in that file.
    if (!isUnknown && [...gone, ...replaced].every((file) => file === MEMORY_SETTINGS)) return true
    const isKept = (itemId: string): boolean => {
      if (recovered) return SINGLETON_ITEM_IDS.has(itemId)
      if (isUnknown || replaced.has('settings.json')) return false
      return gone.has('settings.json') ? itemId === PREFS_ITEM : SINGLETON_ITEM_IDS.has(itemId)
    }
    for (const [key, entry] of Object.entries(state.items)) {
      if (!isKept(entry.record.itemId)) delete state.items[key]
    }
    state.lastSyncAt = null
    state.stagedExecutables = {}
    return true
  }

  /**
   * Domains switched on since the last round are read from the start. What is missing here in one
   * of them was removed while nobody looked, so it comes back instead of being deleted everywhere.
   */
  private coverNewDomains(state: PersistedSyncState): ReadonlySet<string> {
    const covered = [
      ...this.enabledDomains,
      ...CONFIG_SYNC_OPTIONAL_KEYS.filter((key) => this.optionalDomains[key]).map(
        (key) => `optional.${key}`,
      ),
    ]
    const before = state.coverage
    state.coverage = covered
    if (!before) return new Set()
    const added = new Set(covered.filter((name) => !before.includes(name)))
    if (added.size > 0) state.cursor = 0
    return added
  }

  private async readLocal(
    state: PersistedSyncState,
    knownPrefs = this.knownPrefs(state),
  ): Promise<LocalRead> {
    const canReloadFolder = (name: string) =>
      name === 'bots'
        ? this.isItemEnabled('optional', 'bot-persona:')
        : this.enabledDomains.has('themes')
    const raw = await this.options.adapter.readLocalInput(canReloadFolder)
    this.checkLive()
    if (raw.optional?.botOwner?.hostId) this.localHostId = raw.optional.botOwner.hostId
    const exported = exportPortableWorkspace(raw, this.providerOptions)
    const unset = new Set([...(raw.unsetSettings ?? []), ...(state.retaken ?? [])])
    this.keepKnownPrefs(state, exported, unset, knownPrefs)
    const gaps = new SyncGaps(exported)
    const gapScopes: SyncUnavailableScope[] = [...(exported.unavailableScopes ?? [])]
    for (const scope of exported.missingScopes ?? []) {
      // A folder that held synced content and is gone as a whole was hardly emptied by hand.
      const held = Object.values(state.items).some(
        ({ record, etag, gated, pendingApply }) =>
          etag !== null &&
          !record.deleted &&
          !gated &&
          !pendingApply &&
          record.domain !== 'settings' &&
          scopeOfItem(record.domain, record.itemId) === scope,
      )
      if (!held) continue
      gaps.addScope(scope)
      gapScopes.push(scope)
    }
    return {
      exported,
      unset,
      knownPrefs,
      originals: localOriginals(raw),
      providers: new Map(
        (raw.optional?.modelProviders ?? []).map(
          ({ id, endpoints, models, key, presetOrigins, removedModels, headers }) => [
            `model-provider:${id}`,
            {
              endpoints,
              models: modelsHere(models, removedModels),
              isKeyHeld: key?.held === true,
              isKeyActive: key?.set === true,
              headerNames: new Set(Object.keys(headers ?? {}).map((name) => name.toLowerCase())),
              headersHeld: key?.headersHeld === true,
              presetOrigins,
            },
          ],
        ),
      ),
      gaps,
      ranges: new SyncRanges(exported.readRanges),
      gapScopes,
      folderIssues: (raw.folderIssues ?? []).filter(({ name }) => canReloadFolder(name)),
      unwrittenScopes: raw.unwrittenScopes ?? [],
      owner: this.localBotOwner(raw.optional?.botOwner?.hostId),
    }
  }

  /**
   * A preference that has no value here yet is not one the user removed from the last synced, and
   * one this version cannot hold is not one the user changed.
   */
  private keepKnownPrefs(
    state: PersistedSyncState,
    exported: ExportedSyncItems,
    unset: ReadonlySet<string>,
    known: Readonly<Record<string, unknown>>,
  ): void {
    const missing = Object.entries(known).filter(
      ([key]) => unset.has(key) || this.isHeld(state, HELD_PREF + key, exported.settings[key]),
    )
    if (missing.length === 0) return
    const prefs = exported['client-prefs']
    prefs[PREFS_ITEM] = {
      kind: 'client_prefs',
      fields: { ...prefs[PREFS_ITEM]?.fields, ...Object.fromEntries(missing) },
    }
  }

  /** The client preferences as last synced, unless they still wait to be written here. */
  private knownPrefs(state: PersistedSyncState): Record<string, unknown> {
    const entry = state.items[itemKey('client-prefs', PREFS_ITEM)]
    if (!entry || entry.record.deleted || entry.pendingApply || entry.conflictHold) return {}
    return (entry.record.value as Partial<PortableClientPrefsItem> | null)?.fields ?? {}
  }

  /** The cursor stays below what could not land now, so a later round sees it again. */
  private holdCursor(round: SyncRound, revision: number): void {
    const below = Math.max(0, revision - 1)
    round.holdBelow = round.holdBelow === null ? below : Math.min(round.holdBelow, below)
  }

  private noteRemoteIssue(
    round: SyncRound,
    meta: { domain: ConfigSyncDomain; itemId: string },
    logicalId: string | null,
    reason: SyncIssueReason,
  ): void {
    this.clearRemoteIssue(round.state, meta.domain, meta.itemId)
    const known = logicalId ? round.state.items[itemKey(meta.domain, logicalId)] : undefined
    round.state.remoteIssues.push({
      domain: meta.domain,
      itemId: logicalId ?? meta.itemId,
      title:
        meta.domain === 'secrets'
          ? syncItemTitle(logicalId ?? meta.itemId)
          : syncItemTitle(logicalId ?? meta.itemId, known?.record.value),
      reason,
      remoteItemId: meta.itemId,
    })
  }

  private clearRemoteIssue(
    state: PersistedSyncState,
    domain: ConfigSyncDomain,
    remoteItemId: string,
  ): void {
    state.remoteIssues = state.remoteIssues.filter(
      (issue) => issue.domain !== domain || issue.remoteItemId !== remoteItemId,
    )
  }

  private decryptRemote<T>(
    round: SyncRound,
    domain: ConfigSyncDomain,
    wireItemId: string,
    object: { schemaVersion: number; ciphertext: Uint8Array },
  ): T | null {
    try {
      const value = decryptSyncJson<T>({
        masterKey: round.masterKey,
        accountId: this.options.accountId,
        domain,
        schemaVersion: object.schemaVersion,
        itemId: wireItemId,
        ciphertext: object.ciphertext,
      })
      round.state.keyConfirmed = true
      return value
    } catch {
      return null
    }
  }

  /** Decrypts and merges everything the cloud lists, and collects what has to be written here. */
  private async pullChanges(
    round: SyncRound,
    local: LocalRead,
    metas: readonly SyncRemoteItemMeta[],
  ): Promise<IncomingChanges> {
    const { state } = round
    const incoming: IncomingChanges = {
      batch: { settings: {}, upserts: [], deletes: [] },
      touched: new Map(),
      remoteSettings: new Map(),
      gateRemovals: [],
      wrongKey: false,
    }
    // IDs over 128 characters go out hashed (`_h1_`), and a deletion carries no content to read
    // the full one from, so it is looked up among the items known here.
    const wireToLogical = new Map<string, string>()
    const learn = (domain: ConfigSyncDomain, logical: string): void => {
      const key = itemKey(domain, encodeSyncItemId(logical))
      if (!wireToLogical.has(key)) wireToLogical.set(key, logical)
    }
    for (const entry of Object.values(state.items)) {
      learn(entry.record.domain, entry.record.itemId)
      if (entry.remoteItemId) {
        wireToLogical.set(itemKey(entry.record.domain, entry.remoteItemId), entry.record.itemId)
      }
<<<<<<< HEAD
    }
    for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
      for (const logical of Object.keys(local.exported[domain])) learn(domain, logical)
    }
    for (const item of local.gaps.listItems()) learn(item.domain, item.itemId)

    let undecryptable = 0
    // Deletions come last: whether one only follows a project to its new key shows in the rest.
    const ordered = [...metas.filter((meta) => !meta.deleted), ...metas.filter((m) => m.deleted)]
    for (const meta of ordered) {
      this.checkLive()
      const logical =
        wireToLogical.get(itemKey(meta.domain, meta.itemId)) ?? decodeSyncItemId(meta.itemId)
      if (
        !this.isItemEnabled(
          meta.domain,
          meta.domain === 'settings' ? meta.itemId : (logical ?? meta.itemId),
        )
      )
        continue
      const outcome =
        meta.domain === 'settings'
          ? await this.pullSettingsGroup(round, incoming, meta, logical)
          : await this.pullItem(
              round,
              local,
              incoming,
              meta as SyncRemoteItemMeta & { domain: CollectionDomain },
              logical,
            )
      if (outcome === 'merged' && !isConflictNoticeGroup(meta.domain, meta.itemId))
        round.pulled += 1
      if (outcome === 'undecryptable') undecryptable += 1
      if (outcome !== 'skipped') {
        if (outcome !== 'merged') this.noteRemoteIssue(round, meta, logical, outcome)
        else this.clearRemoteIssue(state, meta.domain, meta.itemId)
      }
    }
    // One broken item is an issue; a key that never opened anything is the wrong key.
    incoming.wrongKey = undecryptable > 0 && !state.keyConfirmed
    return incoming
  }

  private async pullConflictNotice(
    round: SyncRound,
    meta: SyncRemoteItemMeta,
  ): Promise<PullOutcome> {
    const { state } = round
    const groupId = meta.itemId
    const known = state.noticeGroups[groupId]
    if (!meta.deleted && known && isSameRevision(known, meta)) return 'skipped'
    const fetched = meta.deleted ? null : await this.fetchRemote('settings', groupId)
    if (!fetched || (fetched !== 'blob_missing' && fetched.deleted)) {
      delete state.noticeGroups[groupId]
      return 'merged'
    }

    const { etag, revision } = fetched === 'blob_missing' ? meta : fetched
    if (fetched !== 'blob_missing') {
      const payload = this.decryptRemote<SyncedSettingsGroupPayload>(
        round,
        'settings',
        groupId,
        fetched,
      )
      if (!payload) return 'undecryptable'
      const notice = readConflictNotice(groupId, payload)
      if (notice) {
        if (
          notice.sourceDeviceId === this.options.deviceId ||
          notice.targetDeviceId === this.options.deviceId
        ) {
          state.noticeGroups[groupId] = { etag, revision, notice }
        }
        return 'merged'
      }
      // A reserved ID alone never authorizes overwriting actual settings or an unknown format.
      if (!isEmptyNoticeGroup(groupId, payload)) {
        return known?.notice.sourceDeviceId === this.options.deviceId ||
          this.openConflictNotices(state).has(groupId)
          ? 'invalid'
          : 'merged'
      }
    }
    // Older clients can restore a missing blob as an empty group. Only the sender
    // repairs it. Readers retain a previous notice until a deletion confirms withdrawal.
    const own = known?.notice ?? this.openConflictNotices(state).get(groupId)
    if (own?.sourceDeviceId === this.options.deviceId) {
      state.noticeGroups[groupId] = { etag, revision, notice: own, pendingUpload: true }
    }
    return 'merged'
  }

  private async pullSettingsGroup(
    round: SyncRound,
    incoming: IncomingChanges,
    meta: SyncRemoteItemMeta,
    knownLogical: string | null,
  ): Promise<PullOutcome> {
    const { state } = round
    if (isConflictNoticeGroup('settings', meta.itemId)) return this.pullConflictNotice(round, meta)
    if (meta.deleted) return 'skipped'
    const known = state.settingsGroups[knownLogical ?? meta.itemId]
    if (known && isSameRevision(known, meta)) return 'skipped'
    const fetched = await this.fetchRemote('settings', meta.itemId)
    if (fetched === 'blob_missing') {
      if (!known) return 'blob_missing'
      known.etag = meta.etag
      known.revision = meta.revision
      known.remoteItemId = meta.itemId
      known.pendingUpload = true
      return 'merged'
    }
    if (!fetched || fetched.deleted) return 'skipped'
    const payload = this.decryptRemote<SyncedSettingsGroupPayload>(
      round,
      'settings',
      meta.itemId,
      fetched,
    )
    if (!payload) return 'undecryptable'
    if (!payload.fields || typeof payload.fields !== 'object') return 'invalid'
    const payloadGroupId =
      typeof payload.groupId === 'string' && payload.groupId.length > 0 ? payload.groupId : null
    if (
      payloadGroupId !== null &&
      payloadGroupId !== meta.itemId &&
      encodeSyncItemId(payloadGroupId) !== meta.itemId
    ) {
      return 'invalid'
    }
    const groupId = payloadGroupId ?? knownLogical ?? meta.itemId
    incoming.remoteSettings.set(groupId, payload.fields)
    const localFields = state.settingsGroups[groupId]?.fields ?? {}
    const merged = mergeScalarFields(localFields, payload.fields, state.lamport)
    state.lamport = Math.max(state.lamport, merged.nextLamport)
    for (const key of PORTABLE_SETTINGS_SECTIONS) {
      this.keepOtherFields(round, merged, key, localFields[key], payload.fields[key])
    }
    const needsPush = computeSyncChecksum(merged.merged) !== computeSyncChecksum(payload.fields)
    state.settingsGroups[groupId] = {
      etag: fetched.etag,
      revision: fetched.revision,
      remoteItemId: meta.itemId,
      ...(needsPush ? { pendingUpload: true } : {}),
      fields: merged.merged,
    }
    for (const key of merged.changedKeys) {
      const record = merged.merged[key]
      if (record && !record.deleted) {
        incoming.batch.settings[key] = structuredClone(record.value)
      }
    }
    return 'merged'
  }

  /**
   * The newer of two versions of a section wins, but a field only the other one has was written by
   * a version that knows it, so it stays.
   */
  private keepOtherFields(
    round: SyncRound,
    { merged, changedKeys }: MergeScalarFieldsResult,
    key: string,
    ...sides: (ScalarFieldRecord | undefined)[]
  ): void {
    const winner = merged[key]
    const values = sides.flatMap((side) =>
      side && !side.deleted && isFields(side.value) ? [side.value] : [],
    )
    if (values.length < 2 || !winner || !isFields(winner.value)) return
    const value = structuredClone(Object.assign({}, ...values, winner.value)) as unknown
    if (computeSyncChecksum(value) === computeSyncChecksum(winner.value)) return
    round.state.lamport += 1
    merged[key] = {
      value,
      lamport: round.state.lamport,
      updatedAt: round.now,
      deviceId: this.options.deviceId,
    }
    if (!changedKeys.includes(key)) changedKeys.push(key)
  }

  private async fetchRemote(
    domain: ConfigSyncDomain,
    wireItemId: string,
  ): Promise<Awaited<ReturnType<SyncStorageBackend['get']>> | 'blob_missing'> {
    try {
      return await this.backend.get(domain, wireItemId)
    } catch (error) {
      if (error instanceof SyncBackendError && error.code === 'blob_missing') return 'blob_missing'
      throw error
    }
  }

  private async pullItem(
    round: SyncRound,
    local: LocalRead,
    incoming: IncomingChanges,
    meta: SyncRemoteItemMeta & { domain: CollectionDomain },
    knownLogical: string | null,
  ): Promise<PullOutcome> {
    const { state, now } = round
    const { domain } = meta
    if (local.gaps.has(domain, knownLogical ?? meta.itemId)) {
      this.holdCursor(round, meta.revision)
      return 'skipped'
    }
    if (knownLogical !== null) {
      const known = state.items[itemKey(domain, knownLogical)]
      // This computer's own write coming back, or one it has already taken.
      if (known && !known.gated && !known.pendingApply && isSameRevision(known, meta)) {
        const needsSecret =
          domain === 'secrets' &&
          known.conflictHold &&
          this.latestUnresolvedConflict(domain, knownLogical, state)?.remoteValue === null
        if (!needsSecret) return 'skipped'
      }
    }
    if (meta.deleted) {
      // A deletion of a hashed ID that this computer never had changes nothing here.
      if (knownLogical === null) return 'merged'
      return this.pullDeletion(round, local, incoming, meta, knownLogical)
    }

    const fetched = await this.fetchRemote(domain, meta.itemId)
    if (fetched === 'blob_missing') {
      const restored =
        knownLogical !== null && this.restoreMissingBlob(round, local, meta, knownLogical)
      return restored ? 'merged' : 'blob_missing'
    }
    if (fetched === null) return 'skipped'
    if (fetched.deleted) {
      if (knownLogical === null) return 'merged'
      return this.pullDeletion(
        round,
        local,
        incoming,
        { ...meta, revision: fetched.revision, updatedAt: fetched.updatedAt },
        knownLogical,
      )
    }

    const decrypted = this.decryptRemote<SyncedCollectionItemPayload>(
      round,
      domain,
      meta.itemId,
      fetched,
    )
    if (!decrypted) return 'undecryptable'
    // The content names its full ID, which is checked against the hashed or unencoded one.
    const payloadItemId =
      typeof decrypted.itemId === 'string' && decrypted.itemId.length > 0 ? decrypted.itemId : null
    if (
      payloadItemId !== null &&
      payloadItemId !== meta.itemId &&
      encodeSyncItemId(payloadItemId) !== meta.itemId
    ) {
      return 'invalid'
    }
    const itemId = payloadItemId ?? knownLogical ?? meta.itemId
    if (local.gaps.has(domain, itemId)) {
      this.holdCursor(round, meta.revision)
      return 'skipped'
    }

    // Validate what came in, and adapt what this computer cannot hold as it is.
    if (domain === 'optional' && itemId.startsWith('model-provider:')) {
      const names: string[] = []
      if (omitLegacyHeaders(decrypted.value, names)) {
        const own = decrypted.deviceId === this.options.deviceId
        ;(state.legacyProviderHeaders ??= {})[itemId] = own ? { names } : true
      } else delete state.legacyProviderHeaders?.[itemId]
    }
    let value: unknown
    try {
      value = this.sanitizeIncomingItem(domain, decrypted.value, decrypted.deviceId)
    } catch {
      return 'invalid'
    }
    if (value === null) return 'invalid'
    if (!this.isItemEnabled(domain, itemId, value)) return 'skipped'

    const key = itemKey(domain, itemId)
    const existing = state.items[key]
    const remoteRecord = createActiveRecord({
      domain,
      itemId,
      value,
      lamport: decrypted.lamport,
      updatedAt: decrypted.updatedAt,
      deviceId: decrypted.deviceId,
      baseChecksum: decrypted.baseChecksum,
    })
    state.lamport = Math.max(state.lamport, remoteRecord.lamport)
    const remoteMeta = {
      etag: fetched.etag,
      revision: fetched.revision,
      remoteItemId: meta.itemId,
    }
    const beside = besideItem(decrypted)
    // A peer resending the same unbound key cannot authorize it retroactively.
    if (
      domain === 'secrets' &&
      existing?.pendingApplyReason === OTHER_ADDRESSES &&
      !existing.keyOrigins?.length &&
      existing.record.checksum === remoteRecord.checksum
    ) {
      beside.keyOrigins = existing.keyOrigins ?? []
    }

    if (existing?.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) {
      // Keep existing unresolved conflict intact while tracking latest remote revision and ETag.
      const unresolved = this.latestUnresolvedConflict(domain, itemId, state)
      if (unresolved) {
        if (unresolved.pendingChoice && unresolved.remoteChecksum !== remoteRecord.checksum) {
          delete unresolved.pendingChoice
          incoming.gateRemovals.push({ domain, itemId })
        }
        unresolved.remoteValue = structuredClone(value)
        unresolved.remoteChecksum = remoteRecord.checksum ?? ''
        unresolved.remoteUpdatedAt = remoteRecord.updatedAt
        unresolved.remoteDeviceId = remoteRecord.deviceId
        unresolved.beside = beside
        delete unresolved.encryptedValues
      }
      state.items[key] = {
        ...remoteMeta,
        ...(existing?.preferenceBase ? { preferenceBase: existing.preferenceBase } : {}),
        conflictHold: true,
        record: existing?.record ?? remoteRecord,
      }
      return 'merged'
    }

    const localValue = exportedItem(local.exported, domain, itemId)
    const localChecksum = localValue === undefined ? null : computeSyncChecksum(localValue)
    // A key that is not in use here gives way to one that is.
    const isKeyHeld = this.isKeyHeld(local, domain, itemId)
    const side = isKeyHeld ? null : this.localSideOf(round, domain, itemId, existing, localValue)
    if (side && !existing && isUntouchedItem(domain, itemId, value)) {
      side.baseChecksum = remoteRecord.checksum
    }
    let merged = mergeCollectionItem(side, remoteRecord, { now })
    if (merged.conflict && this.isFilledInOnly(local, itemId, side?.value, value)) {
      merged = mergeCollectionItem(null, remoteRecord, { now })
    }
    if (
      merged.conflict &&
      side &&
      domain === 'optional' &&
      existing?.pendingUpload &&
      !beside.editedModels &&
      local.providers.get(itemId)?.models.removed.size === 0
    ) {
      const combined = renameWithLegacyListing(side, value)
      if (combined) {
        // Apply the listing here, but keep the rename pending against the new cloud revision.
        value = combined
        merged = {
          winner: 'remote',
          conflict: null,
          record: createActiveRecord({ ...side, value, baseChecksum: remoteRecord.checksum }),
        }
      }
    }
    if (merged.conflict) {
      state.conflicts.push(Object.assign(merged.conflict, { beside }))
      round.conflicts.push(merged.conflict)
      // For local-delete vs remote-modify conflicts, keep the local tombstone in state.items under
      // conflictHold rather than storing an unapplied active record that could trigger a silent DELETE.
      state.items[key] = {
        ...remoteMeta,
        ...(existing?.preferenceBase ? { preferenceBase: existing.preferenceBase } : {}),
        conflictHold: true,
        record: existing?.record.deleted
          ? { ...structuredClone(existing.record), lamport: merged.record.lamport }
          : merged.record,
      }
      return 'merged'
    }

    if (merged.winner === 'local') {
      const needsPush = merged.record.checksum !== remoteRecord.checksum
      state.items[key] = {
        ...remoteMeta,
        ...(needsPush ? besideItem(existing ?? {}) : beside),
        ...(existing?.pendingApply && !needsPush
          ? {
              pendingApply: existing.pendingApply,
              ...(existing.pendingApplyReason
                ? { pendingApplyReason: existing.pendingApplyReason }
                : {}),
              pendingLocalChecksum: existing.pendingLocalChecksum,
              pendingProvider: existing.pendingProvider,
            }
          : {}),
        ...(needsPush ? { pendingUpload: true } : {}),
        record: merged.record,
      }
      return 'merged'
    }

    const contentChanged =
      existing?.gated === true ||
      existing?.pendingApply !== undefined ||
      localChecksum !== merged.record.checksum
    if (contentChanged) {
      const decision = await this.evaluateRemote(domain, itemId, value, decrypted.deviceId)
      if (decision && !decision.allowed) {
        // Not approved here yet: held back unwritten, and marked so it does not look deleted.
        state.items[key] = {
          ...remoteMeta,
          gated: true,
          record: existing?.record ?? merged.record,
        }
        if (decision.approval.status === 'pending') {
          state.stagedExecutables[decision.approval.id] = {
            approvalId: decision.approval.id,
            domain,
            itemId,
            value: structuredClone(value),
            record: merged.record,
          }
        }
        return 'merged'
      }
    }

    state.items[key] = {
      ...remoteMeta,
      ...beside,
      gated: false,
      ...(contentChanged
        ? {
            pendingApply: 'failed' as const,
            pendingProvider: existing?.pendingApply
              ? existing.pendingProvider
              : domain === 'optional' && local.providers.has(itemId)
                ? localValue
                : undefined,
            pendingLocalChecksum: existing?.pendingApply
              ? existing.pendingLocalChecksum
              : this.isElsewhere(state, local, domain, itemId, existing)
                ? existing!.record.checksum
                : this.choiceChecksum(local, itemId, localValue),
          }
        : {}),
      record: merged.record,
    }
    if (contentChanged) {
      incoming.touched.set(key, existing)
      incoming.batch.upserts.push({ domain, itemId, value: structuredClone(value) })
    }
    return 'merged'
  }

  /**
   * This computer's side of a merge. Content that never synced counts as changed, so it meets the
   * cloud's copy as a conflict; the singletons every computer starts with yield to the cloud.
   */
  private localSideOf(
    round: SyncRound,
    domain: CollectionDomain,
    itemId: string,
    existing: PersistedItemState | undefined,
    localValue: unknown,
  ): CollectionItemRecord | null {
    if (existing) {
      // A deletion the cloud already has no longer competes with an item created again, and a
      // project that changed its key gave nothing up.
      if (existing.record.deleted && (!existing.pendingUpload || existing.moved)) return null
      if (
        existing.record.baseChecksum === null &&
        isUntouchedItem(domain, itemId, existing.record.value)
      ) {
        return null
      }
      return existing.record
    }
    if (localValue === undefined || isUntouchedItem(domain, itemId, localValue)) return null
    return createActiveRecord({
      domain,
      itemId,
      value: localValue,
      lamport: round.state.lamport,
      updatedAt: round.now,
      deviceId: this.options.deviceId,
      baseChecksum: null,
    })
  }

  /** The cloud lost an item's content: what this computer has replaces it. */
  private restoreMissingBlob(
    round: SyncRound,
    local: LocalRead,
    meta: SyncRemoteItemMeta & { domain: CollectionDomain },
    itemId: string,
  ): boolean {
    const { state } = round
    const key = itemKey(meta.domain, itemId)
    const existing = state.items[key]
    const remoteMeta = { etag: meta.etag, revision: meta.revision, remoteItemId: meta.itemId }
    if (existing?.record.deleted && existing.pendingUpload) {
      Object.assign(existing, remoteMeta)
      return true
    }
    const localValue = exportedItem(local.exported, meta.domain, itemId)
    if (localValue === undefined || existing?.conflictHold || existing?.pendingApply) return false
    state.lamport += 1
    state.items[key] = {
      ...remoteMeta,
      pendingUpload: true,
      record: createActiveRecord({
        domain: meta.domain,
        itemId,
        value: localValue,
        lamport: state.lamport,
        updatedAt: round.now,
        deviceId: this.options.deviceId,
        baseChecksum: existing?.record.baseChecksum ?? null,
      }),
    }
    return true
  }

  private pullDeletion(
    round: SyncRound,
    local: LocalRead,
    incoming: IncomingChanges,
    meta: SyncRemoteItemMeta & { domain: CollectionDomain },
    itemId: string,
  ): PullOutcome {
    const { state, now } = round
    const { domain } = meta
    const key = itemKey(domain, itemId)
    const existing = state.items[key]
    const localValue = exportedItem(local.exported, domain, itemId)
    if (domain === 'secrets') delete state.localProviderKeys?.[itemId]
    if (domain === 'optional') delete state.legacyProviderHeaders?.[itemId]
    if (SINGLETON_ITEM_IDS.has(itemId)) {
      // Every computer has one, so a deletion means nothing; it is uploaded again as a new item.
      delete state.items[key]
      return 'merged'
    }
    if (hasPlaces(domain) && this.isMoveOnly(round, local, incoming, meta, itemId)) {
      return 'merged'
    }
    const tombstone = createTombstoneRecord({
      domain,
      itemId,
      lamport: Math.max(state.lamport + 1, (existing?.record.lamport ?? 0) + 1),
      deletedAt: meta.updatedAt || now,
      deviceId: meta.deviceId ?? 'remote',
      baseChecksum: existing?.record.baseChecksum ?? null,
    })
    // A deleted item has no version to match: writing it again creates it.
    const remoteMeta = { etag: null, revision: meta.revision }

    if (existing?.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) {
      // Hold conflicted items until explicit user resolution; refresh remote side metadata only.
      const unresolved = this.latestUnresolvedConflict(domain, itemId, state)
      if (unresolved) {
        if (unresolved.pendingChoice) {
          delete unresolved.pendingChoice
          incoming.gateRemovals.push({ domain, itemId })
        }
        unresolved.remoteValue = null
        unresolved.remoteChecksum = 'deleted'
        unresolved.remoteUpdatedAt = tombstone.updatedAt
        unresolved.remoteDeviceId = tombstone.deviceId
        delete unresolved.encryptedValues
      }
      state.items[key] = {
        ...remoteMeta,
        conflictHold: true,
        record: existing?.record ?? tombstone,
      }
      return 'merged'
    }

    if (domain === 'optional' && localValue !== undefined) {
      const live = existing && !existing.record.deleted ? existing.record : null
      const ownedHere =
        isSelfOwnedSingleHostBot(live?.value, local.owner) ||
        (!isRemoteOwnedSingleHostBot(live?.value, local.owner) &&
          isSelfOwnedSingleHostBot(localValue, local.owner))
      if (ownedHere) {
        // Protect a Home Host's active single-host Bot from non-home DELETE tombstones and heal the vault.
        state.lamport = tombstone.lamport + 1
        state.items[key] = {
          ...remoteMeta,
          pendingUpload: true,
          record: createActiveRecord({
            domain,
            itemId,
            value: live?.value ?? localValue,
            lamport: state.lamport,
            updatedAt: now,
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      let changed = false
      for (const [fieldKey, val] of Object.entries(fields)) {
        if (stateGroup.pendingApplyFields?.[fieldKey]) continue
        const existing = stateGroup.fields[fieldKey]
        const nextChecksum = computeSyncChecksum(val)
        const prevChecksum =
          existing && !existing.deleted ? computeSyncChecksum(existing.value) : null
        if (nextChecksum !== prevChecksum) {
          state.lamport += 1
          stateGroup.fields[fieldKey] = {
            value: structuredClone(val),
            lamport: state.lamport,
            updatedAt: now,
=======
      // A state from before the ids were tracked: what is uploaded and unchanged is in the cloud.
      if (!stateGroup.syncedItems && stateGroup.etag !== null && !stateGroup.pendingUpload) {
        stateGroup.syncedItems = settingItemIds(stateGroup.fields)
      }
      let changed = false
      for (const [fieldKey, val] of Object.entries(fields)) {
        if (stateGroup.pendingApplyFields?.[fieldKey]) continue
        const existing = stateGroup.fields[fieldKey]
        // Never set as far as sync knows, so nothing was cleared.
        if ((!existing || existing.deleted) && isClearedSetting(fieldKey, val)) continue
        const nextChecksum = computeSyncChecksum(val)
        const prevChecksum =
          existing && !existing.deleted ? computeSyncChecksum(existing.value) : null
        if (nextChecksum !== prevChecksum) {
          // A default that no edit was ever recorded for, such as a setting an upgrade added, is
          // not a user edit: lamport 0 lets any real edit win. A later default still replaces an
          // earlier one through updatedAt.
          const untouchedDefault =
            (!existing || existing.lamport === 0) && nextChecksum === defaultChecksums.get(fieldKey)
          if (!untouchedDefault) state.lamport += 1
          stateGroup.fields[fieldKey] = {
            value: structuredClone(val),
            lamport: untouchedDefault ? 0 : state.lamport,
            updatedAt: untouchedDefault && !existing ? 0 : now,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
            deviceId: this.options.deviceId,
            baseChecksum: null,
          }),
        }
        return 'merged'
      }
    }

    // yuyu: the key that is gone never came here, and the one here is for other addresses.
    const isOthersKey =
      existing?.pendingApplyReason === OTHER_ADDRESSES ||
      (this.isKeyHeld(local, domain, itemId) &&
        existing?.record.checksum !== checksumOf(localValue))
    if (isOthersKey) {
      const pair = providerPairOf(domain, itemId)
      if (pair && this.isKeyHeld(local, domain, itemId) && localValue === undefined) {
        ;(incoming.batch.providerKeyHolds ??= []).push({ id: pair.id, waiting: false })
      }
      delete state.items[key]
      return 'merged'
    }

    const side = this.localSideOf(round, domain, itemId, existing, localValue)
    if (!side) {
      if (existing) {
        existing.etag = null
        existing.revision = meta.revision
      }
      return 'merged'
    }
    const merged = mergeCollectionItem(side, tombstone, { now })
    if (merged.conflict) {
      state.conflicts.push(merged.conflict)
      round.conflicts.push(merged.conflict)
      state.items[key] = { ...remoteMeta, conflictHold: true, record: merged.record }
      return 'merged'
    }
    state.items[key] = { ...remoteMeta, record: merged.record }
    if (!side.deleted) {
      incoming.touched.set(key, existing)
      incoming.batch.deletes.push({ domain, itemId })
      incoming.gateRemovals.push({ domain, itemId })
      delete state.stagedExecutables[`${domain}:${itemId}`]
    }
    return 'merged'
  }

<<<<<<< HEAD
  /** Items taken before that could not be written here then. */
  private pendingRetries(round: SyncRound, local: LocalRead, batch: SyncApplyBatch): SyncUpsert[] {
    const inBatch = new Set(
      [...batch.upserts, ...batch.deletes].map((item) => itemKey(item.domain, item.itemId)),
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  private reconcileLocalCollections(
    exported: ExportedSyncItems,
    now: number,
    state: PersistedSyncState = this.state,
    selfOwner: LocalBotOwnerScope = this.localBotOwner(),
  ): Set<string> {
    const dirtyKeys = new Set<string>()
    const unavailableScopes = new Set<SyncUnavailableScope>(exported.unavailableScopes ?? [])
    const failedThemeIds = new Set<string>(exported.failedThemeIds ?? [])
    const skippedSensitiveKeys = new Set<string>(
      (exported.skippedSensitiveItems ?? []).map((entry) => itemKey(entry.domain, entry.itemId)),
=======
  /**
   * The local fields for a merge, in which a value of a group that never synced outranks the mark
   * of a cleared setting: a deletion never takes along what the cloud did not have.
   */
  private withUnsyncedSettingsKept(
    group: PersistedSettingsGroupState,
    local: ScalarFieldMap,
    remote: ScalarFieldMap,
    lamport: number,
  ): ScalarFieldMap {
    if (group.etag !== null || group.revision > 0) return local
    const kept: ScalarFieldMap = { ...local }
    for (const [key, remoteRec] of Object.entries(remote)) {
      const localRec = local[key]
      if (!isClearedSetting(key, remoteRec.value)) continue
      if (!localRec || localRec.deleted || isClearedSetting(key, localRec.value)) continue
      kept[key] = { ...localRec, lamport: Math.max(lamport, remoteRec.lamport) + 1 }
    }
    return kept
  }

  private reconcileLocalCollections(
    exported: ExportedSyncItems,
    now: number,
    state: PersistedSyncState = this.state,
    selfOwner: LocalBotOwnerScope = this.localBotOwner(),
  ): Set<string> {
    const dirtyKeys = new Set<string>()
    const unavailableScopes = new Set<SyncUnavailableScope>(exported.unavailableScopes ?? [])
    const failedThemeIds = new Set<string>(exported.failedThemeIds ?? [])
    const skippedSensitiveKeys = new Set<string>(
      (exported.skippedSensitiveItems ?? []).map((entry) => itemKey(entry.domain, entry.itemId)),
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
    )
    const retries: SyncUpsert[] = []
    for (const [key, entry] of Object.entries(round.state.items)) {
      if (!entry.pendingApply) continue
      const { domain, itemId, value } = entry.record
      if (entry.record.deleted || entry.gated || value === null || domain === 'settings') {
        clearPendingApply(entry)
        continue
      }
      if (
        entry.pendingApply === 'deferred' &&
        PERMANENT_DEFERRALS.has(entry.pendingApplyReason ?? '') &&
        !(
          entry.pendingApplyReason === 'unmapped_bot' && this.hasBotOfMemory(itemId, local, inBatch)
        )
      ) {
        continue
      }
      if (inBatch.has(key)) continue
      if (!this.isItemEnabled(domain, itemId, value)) continue
      if (local.gaps.has(domain, itemId)) continue
      if (this.hasUnresolvedConflict(domain, itemId, round.state)) continue
      retries.push({ domain, itemId, value: structuredClone(value) })
    }
    return retries
  }

  private hasBotOfMemory(itemId: string, local: LocalRead, inBatch: ReadonlySet<string>): boolean {
    if (!itemId.startsWith('bot:')) return false
    const end = itemId.indexOf(':', 4)
    if (end <= 4) return false
    const persona = `bot-persona:${itemId.slice(4, end)}`
    return (
      inBatch.has(itemKey('optional', persona)) || Object.hasOwn(local.exported.optional, persona)
    )
  }

  /**
   * Writes the incoming batch to this computer. The local side is read once more right before, so
   * what changed since the round began becomes a conflict instead of being overwritten, and once
   * more after, to see what really landed. Returns the latest read.
   */
  private async applyIncoming(
    round: SyncRound,
    first: LocalRead,
    incoming: IncomingChanges,
  ): Promise<LocalRead> {
    const { state } = round
    const { batch } = incoming
    const retries = this.pendingRetries(round, first, batch)
    this.dropUnknownValues(state, first, batch, retries)
    await this.holdProviderPairs(round, first, incoming, retries)
    this.matchKeys(state, first, batch, retries)
    const changes = (): number =>
      Object.keys(batch.settings).length +
      batch.upserts.length +
      batch.deletes.length +
      (batch.providerKeyHolds?.length ?? 0)
    if (changes() + retries.length === 0) return first

    const before = await this.readLocal(state, first.knownPrefs)
    this.dropChangedSettings(round, first, before, batch)
    const writes = [...batch.upserts, ...retries]
    const lands = (item: SyncUpsert | { domain: CollectionDomain; itemId: string }): boolean =>
      this.settleBeforeWrite(round, first, before, incoming, item) &&
      (!('value' in item) || this.settleOtherKey(round, before, incoming, writes, item))
    batch.upserts = batch.upserts.filter(lands)
    batch.deletes = batch.deletes.filter(lands)
    const retried = retries.filter(lands)
    await this.holdProviderPairs(round, before, incoming, retried)
    this.matchKeys(state, before, batch, retried)
    const pulledChanges = changes()
    batch.upserts.push(...retried)
    if (changes() === 0) return before
    // Where two keys mean one entry, its own key goes first and the newest version last.
    const places = state.places ?? {}
    const isOwnKey = ({ domain, itemId, value }: SyncUpsert): boolean => {
      const home = hasPlaces(domain) ? before.ranges.homeOf(itemId, value, places) : null
      return !home || home.itemId === itemId
    }
    batch.upserts = [
      ...batch.upserts.filter(isOwnKey),
      ...batch.upserts
        .filter((item) => !isOwnKey(item))
        .sort((a, b) => updatedAtOf(a.value) - updatedAtOf(b.value))
        .map((item) => {
          const home = before.ranges.homeOf(item.itemId, item.value, places)!
          return { ...item, value: valueAt(home.itemId, item.value) }
        }),
    ]

    const backUp = async (upserts: readonly SyncUpsert[]): Promise<void> => {
      const settingsCount = Object.keys(batch.settings).length
      const items = [...upserts, ...batch.deletes].filter((item) => item.domain !== 'secrets')
      const domains = new Set<ConfigSyncDomain>(items.map((item) => item.domain))
      if (settingsCount > 0) domains.add('settings')
      if (domains.size === 0) return
      this.checkLive()
      round.backup = await this.backupStore.createBackup({
        reason: 'pre-sync-apply',
        domains: [...domains],
        optionalDomains: { ...this.optionalDomains },
        itemCount: settingsCount + items.length,
        hasDeletions: batch.deletes.some(({ domain }) => domain !== 'secrets'),
        state: this.backupStateOf(before.exported, before.originals),
        now: round.now,
      })
    }

    // A retry alone often changes nothing, and a backup of nothing would push out a real one.
    if (pulledChanges > 0) await backUp(batch.upserts)
    const result = await this.applyLocally({
      ...batch,
      upserts: batch.upserts.map((item) =>
        this.withBeside(item, state.items[itemKey(item.domain, item.itemId)]),
      ),
    })
    const applied = this.recordApplyOutcomes(batch.upserts, result, state)
    if (pulledChanges === 0) {
      const landed = retried.filter((item) => applied.has(itemKey(item.domain, item.itemId)))
      if (landed.length > 0) await backUp(landed)
    }
    for (const outcome of result?.deletes ?? []) {
      const key = itemKey(outcome.domain, outcome.itemId)
      const previous = incoming.touched.get(key)
      if (outcome.status === 'applied') continue
      if (outcome.reason !== 'single_host_local_owner') {
        const entry = state.items[key]
        if (entry?.record.deleted) this.postpone(round, incoming, key, entry)
        continue
      }
      if (!previous) continue
      state.lamport += 1
      state.items[key] = {
        ...previous,
        etag: null,
        pendingUpload: true,
        record: { ...previous.record, lamport: state.lamport, baseChecksum: null },
      }
    }

    const after = await this.readLocal(state)
    this.checkLanded(round, before, after, incoming, applied)
    return after
  }

  private conflictedPreferences(state: PersistedSyncState): Set<string> | undefined {
    const conflict = this.latestUnresolvedConflict('client-prefs', PREFS_ITEM, state)
    if (!conflict) return
    const local = (conflict.localValue as PortableClientPrefsItem | null)?.fields
    const remote = (conflict.remoteValue as PortableClientPrefsItem | null)?.fields
    const base = state.items[itemKey('client-prefs', PREFS_ITEM)]?.preferenceBase
    return new Set(
      CLIENT_PREFS_KEYS.filter((key) => {
        const mine = checksumOf(local?.[key])
        const theirs = checksumOf(remote?.[key])
        if (mine === theirs) return false
        // Without a common ancestor either side may be a deliberate choice.
        if (!base) return true
        const before = checksumOf(base[key])
        return mine !== before && theirs !== before
      }),
    )
  }

  /**
   * Preferences also travel as individual settings. While the user is choosing,
   * neither side's scalar copy may replace the other and come back as a new edit.
   * Keep the cloud field in its group so unrelated settings can still go out.
   */
  private holdConflictedPreferences(round: SyncRound, incoming: IncomingChanges): void {
    const held = this.conflictedPreferences(round.state)
    if (!held) return
    for (const key of held) {
      delete incoming.batch.settings[key]
      const id = settingsGroupOf(key)
      const group = round.state.settingsGroups[id]
      if (!group?.pendingUpload) continue
      const previous = this.state.settingsGroups[id]
      const pulled = incoming.remoteSettings.get(id)
      // A failed PUT leaves local values here. Keep the pending group until we
      // have a confirmed baseline again or the user settles the conflict.
      if (!pulled && previous?.pendingUpload && group.etag) {
        round.deferredSettings.add(id)
        continue
      }
      const cloud = pulled ?? (group.etag ? previous?.fields : undefined)
      if (cloud?.[key]) group.fields[key] = cloud[key]
      else delete group.fields[key]
      if (computeSyncChecksum(group.fields) === computeSyncChecksum(cloud ?? {})) {
        delete group.pendingUpload
      }
    }
  }

  /**
   * A version that does not know a preference yet keeps the cloud's value but cannot write it
   * here, and the cloud does not send it again, so the version that knows it does.
   */
  private takeUnsetSettings(
    state: PersistedSyncState,
    local: LocalRead,
    batch: SyncApplyBatch,
  ): void {
    const prefs = this.enabledDomains.has('client-prefs') ? this.knownPrefs(state) : {}
    // What was held may be one this version, newer than the one before, can take.
    const held = Object.keys(state.held ?? {}).map((name) =>
      name.startsWith(HELD_PREF) ? name.slice(HELD_PREF.length) : name,
    )
    for (const name of new Set([...local.unset, ...held])) {
      const { key, field } = settingOf(name)
      const record = this.enabledDomains.has('settings')
        ? state.settingsGroups[settingsGroupOf(key)]?.fields[key]
        : undefined
      const value = record && !record.deleted ? record.value : prefs[key]
      const known = field === undefined ? value : isFields(value) ? value[field] : undefined
      if (known === undefined || checksumOf(known) === checksumOf(valueHere(local, name))) continue
      if (field === undefined) {
        if (!Object.hasOwn(batch.settings, key)) batch.settings[key] = structuredClone(known)
        continue
      }
      const section = batch.settings[key]
      if (section !== undefined && (!isFields(section) || Object.hasOwn(section, field))) continue
      batch.settings[key] = { ...section, [field]: structuredClone(known) }
    }
  }

  /**
   * A setting as this computer has it, for the cloud. A default nobody chose never uploads, since
   * it would win over a choice that has yet to sync; undefined stands for it. What the cloud has
   * and this version cannot hold or does not know stays in place.
   */
  private ownSetting(state: PersistedSyncState, local: LocalRead, key: string): unknown {
    const value = local.exported.settings[key]
    const field = state.settingsGroups[settingsGroupOf(key)]?.fields[key]
    const known = field && !field.deleted ? field.value : undefined
    const knownFields = isFields(known) ? known : {}
    if (known !== undefined && this.isHeld(state, key, value)) return known
    if (!PORTABLE_SETTINGS_SECTIONS.has(key)) return local.unset.has(key) ? undefined : value
    if (!isFields(value)) return undefined
    const own = Object.entries(value).filter(
      ([name, chosen]) =>
        !local.unset.has(`${key}.${name}`) &&
        !(Object.hasOwn(knownFields, name) && this.isHeld(state, `${key}.${name}`, chosen)),
    )
    if (own.length === 0) return known
    return { ...knownFields, ...Object.fromEntries(own) }
  }

  private isHeld(state: PersistedSyncState, name: string, value: unknown): boolean {
    const held = state.held?.[name]
    return held !== undefined && held === checksumOf(value)
  }

  /** A setting changed here since it was held is a choice like any other. */
  private releaseHeld(state: PersistedSyncState, local: LocalRead): void {
    for (const name of Object.keys(state.held ?? {})) {
      if (!this.isHeld(state, name, valueHere(local, name))) delete state.held![name]
    }
  }

  /** Whether a value from the cloud is to be written here; the cloud keeps one that is not. */
  private takesSetting(
    state: PersistedSyncState,
    local: LocalRead,
    name: string,
    value: unknown,
  ): boolean {
    const { adapter } = this.options
    const key = name.startsWith(HELD_PREF) ? name.slice(HELD_PREF.length) : name
    const here = adapter.settingHere ? adapter.settingHere(key, value) : value
    if (here !== undefined && checksumOf(here) === checksumOf(value)) {
      delete state.held?.[name]
      return true
    }
    const own = checksumOf(valueHere(local, name))
    const left = here === undefined ? own : checksumOf(here)
    ;(state.held ??= {})[name] = left
    return left !== own
  }

  /** Leaves out what this version cannot hold, which would fail the whole round. */
  private dropUnknownValues(
    state: PersistedSyncState,
    local: LocalRead,
    batch: SyncApplyBatch,
    retries: readonly SyncUpsert[],
  ): void {
    for (const [key, value] of Object.entries(batch.settings)) {
      if (!PORTABLE_SETTINGS_SECTIONS.has(key) || !isFields(value)) {
        if (!this.takesSetting(state, local, key, value)) delete batch.settings[key]
        continue
      }
      const taken = Object.entries(value).filter(([name, field]) =>
        this.takesSetting(state, local, `${key}.${name}`, field),
      )
      if (taken.length > 0) batch.settings[key] = Object.fromEntries(taken)
      else delete batch.settings[key]
    }
    for (const upsert of [...batch.upserts, ...retries]) {
      const prefs = upsert.value as Partial<PortableClientPrefsItem> | null
      if (upsert.itemId !== PREFS_ITEM || !isFields(prefs?.fields)) continue
      const taken = Object.entries(prefs.fields).filter(([key, value]) =>
        this.takesSetting(state, local, `${HELD_PREF}${key}`, value),
      )
      upsert.value = { ...prefs, fields: Object.fromEntries(taken) }
    }
  }

  /** A setting changed while the round ran is the newest one, so it wins and is uploaded. */
  private dropChangedSettings(
    round: SyncRound,
    first: LocalRead,
    before: LocalRead,
    batch: SyncApplyBatch,
  ): void {
    const { state } = round
    for (const key of Object.keys(batch.settings)) {
      const was = checksumOf(first.exported.settings[key])
      if (checksumOf(before.exported.settings[key]) === was) continue
      const current = this.ownSetting(state, before, key)
      if (current === undefined) continue
      delete batch.settings[key]
      const group = state.settingsGroups[settingsGroupOf(key)]
      if (!group) continue
      state.lamport += 1
      group.fields[key] = {
        value: structuredClone(current),
        lamport: state.lamport,
        updatedAt: round.now,
        deviceId: this.options.deviceId,
      }
      group.pendingUpload = true
    }
  }

  /**
   * Whether an item under another key of a project here may be written. Its own key was compared
   * already, so this compares it with the entry it would really change.
   */
  private settleOtherKey(
    round: SyncRound,
    before: LocalRead,
    incoming: IncomingChanges,
    writes: readonly SyncUpsert[],
    item: SyncUpsert,
  ): boolean {
    const { state } = round
    const { domain, itemId, value } = item
    if (!hasPlaces(domain)) return true
    const places = (state.places ??= {})
    const home = before.ranges.homeOf(itemId, value, places)
    const entry = state.items[itemKey(domain, itemId)]
    if (!home || home.itemId === itemId || !entry) return true
    const name = placeNameOf(itemId)
    if (name) places[name] = { place: home.place, folder: home.folder }
    const skip = (): false => {
      entry.pendingApply = 'deferred'
      entry.pendingApplyReason = 'not_visible'
      entry.pendingLocalChecksum = null
      return false
    }
    const content = computeSyncChecksum(contentOf(value))
    const previous = incoming.touched.get(itemKey(domain, itemId))?.record
    if (previous && (previous.checksum ?? previous.baseChecksum) === entry.record.checksum) {
      return skip()
    }
    const mine = exportedItem(before.exported, domain, home.itemId)
    if (mine === undefined) {
      const own = writes.find((other) => other.domain === domain && other.itemId === home.itemId)
      return !own || updatedAtOf(value) > updatedAtOf(own.value) ? true : skip()
    }
    if (computeSyncChecksum(contentOf(mine)) === content) return skip()
    const own = state.items[itemKey(domain, home.itemId)]
    if (own?.pendingApply || own?.conflictHold || before.gaps.has(domain, home.itemId)) {
      // Tried again once the entry itself is settled.
      entry.pendingApply = 'deferred'
      delete entry.pendingApplyReason
      return false
    }
    const isUnchanged =
      own !== undefined &&
      !own.record.deleted &&
      own.record.checksum === own.record.baseChecksum &&
      own.record.checksum === checksumOf(mine)
    if (domain === 'tasks-board') return isUnchanged ? true : skip()
    if (isUnchanged) return updatedAtOf(value) > updatedAtOf(mine) ? true : skip()
    state.lamport += 1
    const record = (from: unknown, updatedAt: number, deviceId: string): CollectionItemRecord =>
      createActiveRecord({
        domain,
        itemId: home.itemId,
        value: from,
        lamport: state.lamport,
        updatedAt,
        deviceId,
        baseChecksum: own?.record.baseChecksum ?? null,
      })
    this.holdConflict(
      round,
      {
        ...(own ?? { etag: null, revision: 0 }),
        record: record(
          valueAt(home.itemId, value),
          entry.record.updatedAt,
          entry.record.deviceId ?? 'remote',
        ),
      },
      record(mine, round.now, this.options.deviceId),
    )
    return skip()
  }

  /** Whether an incoming item may still be written, after comparing the two local reads. */
  private settleBeforeWrite(
    round: SyncRound,
    first: LocalRead,
    before: LocalRead,
    incoming: IncomingChanges,
    item: { domain: CollectionDomain; itemId: string; value?: unknown },
  ): boolean {
    const { state } = round
    const { domain, itemId } = item
    const key = itemKey(domain, itemId)
    const entry = state.items[key]
    if (!entry) return false
    if (before.gaps.has(domain, itemId)) {
      // Unreadable by now.
      this.postpone(round, incoming, key, entry)
      return false
    }
    const current = exportedItem(before.exported, domain, itemId)
    const was = checksumOf(exportedItem(first.exported, domain, itemId))
    const now = checksumOf(current)
    if (now === was) {
      // A local save can still enter the vault queue ahead of a pull or retry.
      if (domain === 'secrets' && itemId.startsWith('plugin-secret:')) {
        const pluginId = itemId.slice('plugin-secret:'.length)
        const clear = this.options.adapter.pluginClearState?.(pluginId)
        if (clear === 'writing') {
          this.postpone(round, incoming, key, entry)
          return false
        }
        // A clear can finish between the initial snapshot and this second read.
        if (
          clear &&
          current === undefined &&
          !entry.record.deleted &&
          incoming.touched.get(key)?.record.deleted === false
        ) {
          this.keepConcurrentChange(round, entry, undefined)
          return false
        }
        const expected = (incoming.batch.expectedPluginSecrets ??= {})
        expected[pluginId] = current === undefined ? {} : pluginValues(current, pluginId)
      }
      return true
    }
    const known = exportedItem(first.exported, domain, itemId)
    if (this.isFilledInOnly(before, itemId, current, known)) return true

    const remote = entry.record
    if (now === remote.checksum) {
      // The same content arrived here another way.
      clearPendingApply(entry)
      entry.record.baseChecksum = remote.checksum
      return false
    }
    this.keepConcurrentChange(round, entry, current)
    return false
  }

  private keepConcurrentChange(
    round: SyncRound,
    entry: PersistedItemState,
    current: unknown,
  ): void {
    const { state } = round
    const { domain, itemId, checksum } = entry.record
    state.lamport += 1
    const mine =
      current === undefined
        ? createTombstoneRecord({
            domain,
            itemId,
            lamport: state.lamport,
            deletedAt: round.now,
            deviceId: this.options.deviceId,
          })
        : createActiveRecord({
            domain,
            itemId,
            value: current,
            lamport: state.lamport,
            updatedAt: round.now,
            deviceId: this.options.deviceId,
            baseChecksum: SINGLETON_ITEM_IDS.has(itemId) ? checksum : null,
          })
    if (SINGLETON_ITEM_IDS.has(itemId) && !mine.deleted) {
      state.items[itemKey(domain, itemId)] = {
        ...withoutPending(entry),
        pendingUpload: true,
        record: mine,
      }
      return
    }
    this.holdConflict(round, entry, mine)
  }

  /** Leaves an incoming change for a later round, as if this one had not seen it. */
  private postpone(
    round: SyncRound,
    incoming: IncomingChanges,
    key: string,
    entry: PersistedItemState,
  ): void {
    const { state } = round
    this.holdCursor(round, entry.revision)
    if (!incoming.touched.has(key)) return
    const previous = incoming.touched.get(key)
    if (previous) state.items[key] = previous
    else delete state.items[key]
  }

  /**
   * Keeps a provider's addresses and its key together. Once one of them is in conflict, or each was
   * changed on another computer, the other one is held as well: neither is taken over or uploaded
   * alone, and the user picks both from one computer. Takes what it holds out of the changes.
   */
  private async holdProviderPairs(
    round: SyncRound,
    local: LocalRead,
    incoming: IncomingChanges,
    retries: SyncUpsert[],
  ): Promise<void> {
    const { state } = round
    const { batch } = incoming
    const arriving = new Set(
      [...batch.upserts, ...batch.deletes, ...retries].map((item) =>
        itemKey(item.domain, item.itemId),
      ),
    )
    const pairs = new Map<string, ProviderPair>()
    const open = state.conflicts.filter(({ resolved }) => !resolved)
    for (const { domain, itemId } of [...open, ...batch.upserts, ...batch.deletes, ...retries]) {
      const pair = providerPairOf(domain, itemId)
      if (pair) pairs.set(pair.id, pair)
    }

    const held = new Set<string>()
    for (const { provider, key } of pairs.values()) {
      if (!this.isItemEnabled('secrets', key.itemId)) continue
      const address = this.changedSideOf(round, provider, arriving)
      const secret = this.changedSideOf(round, key, arriving)
      if (secret?.side === 'cloud' && local.gaps.has('optional', provider.itemId)) {
        // The addresses it belongs to may be waiting too, so both are taken in a later round.
        this.postpone(round, incoming, secret.id, secret.entry)
        held.add(secret.id)
        continue
      }
      if (!this.isItemEnabled('optional', provider.itemId)) continue
      // Revisions increase across the whole vault. An older key predates this
      // address upload, even when the key itself is unchanged and only its
      // allowed hosts are in flight. A later key still has to pass matchKeys.
      const knownKey = state.items[itemKey(key.domain, key.itemId)]
      if (
        address?.side === 'cloud' &&
        address.entry.keyFollows &&
        !address.entry.record.deleted &&
        (!secret || secret.side === 'cloud') &&
        knownKey &&
        knownKey.revision < address.entry.revision &&
        !local.gaps.has(key.domain, key.itemId)
      ) {
        address.entry.pendingApply = 'deferred'
        address.entry.pendingApplyReason = 'awaiting_provider_key'
        this.addIssue(round, provider.domain, provider.itemId, 'awaiting_provider_key')
        held.add(address.id)
        continue
      }
      if (!address || !secret || address.side === secret.side) continue
      const isInUse =
        exportedItem(local.exported, 'secrets', key.itemId) !== undefined &&
        !this.isKeyHeld(local, 'secrets', key.itemId)
      // Without a key in use here there is none to choose: the other one waits for its addresses.
      if (secret.side === 'cloud' && !isInUse) continue
      // Without a key on one side, none can go to the wrong host. A provider that may come back
      // needs its key all the same.
      if (address.side !== 'conflict' && secret.side !== 'conflict' && secret.entry.record.deleted)
        continue
      const here = exportedItem(local.exported, 'optional', provider.itemId)
      if (here === undefined && address.side === 'cloud') continue
      const changedHere = [address, secret].find(({ side }) => side === 'here')
      const cloud = changedHere && (await this.fetchCloudItem(round, changedHere.entry))
      if (changedHere && !cloud) continue
      const theirs =
        address.side === 'conflict'
          ? this.latestUnresolvedConflict('optional', provider.itemId, state)?.remoteValue
          : (address.side === 'here' ? cloud! : address.entry).record.value
      if (hasSameHosts(here, theirs)) continue

      for (const { side, id, entry } of [address, secret]) {
        if (side === 'here') {
          this.holdConflict(round, { ...entry, ...NOTHING_BESIDE, ...cloud! }, entry.record)
        }
        if (side !== 'cloud') continue
        const { itemId } = entry.record
        const domain = entry.record.domain as CollectionDomain
        const value = exportedItem(local.exported, domain, itemId)
        state.lamport += 1
        const mine = {
          domain,
          itemId,
          lamport: state.lamport,
          deviceId: this.options.deviceId,
          baseChecksum: null,
        }
        this.holdConflict(
          round,
          entry,
          value === undefined
            ? createTombstoneRecord({ ...mine, deletedAt: round.now })
            : createActiveRecord({ ...mine, value, updatedAt: round.now }),
        )
        held.add(id)
      }
    }
    if (held.size === 0) return
    const stays = ({ domain, itemId }: { domain: ConfigSyncDomain; itemId: string }): boolean =>
      !held.has(itemKey(domain, itemId))
    batch.upserts = batch.upserts.filter(stays)
    batch.deletes = batch.deletes.filter(stays)
    incoming.gateRemovals = incoming.gateRemovals.filter(stays)
    retries.splice(0, retries.length, ...retries.filter(stays))
  }

  /** Where one half of a provider was changed since the last sync, or null if nowhere. */
  private changedSideOf(
    { state }: SyncRound,
    { domain, itemId }: ProviderPair['provider' | 'key'],
    arriving: ReadonlySet<string>,
  ): { side: 'here' | 'cloud' | 'conflict'; id: string; entry: PersistedItemState } | null {
    const id = itemKey(domain, itemId)
    const entry = state.items[id]
    if (!entry) return null
    if (entry.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) {
      return { side: 'conflict', id, entry }
    }
    if (arriving.has(id)) return { side: 'cloud', id, entry }
    const { deleted, checksum, baseChecksum } = entry.record
    const isChanged = entry.pendingUpload && (deleted || checksum !== baseChecksum)
    return isChanged && entry.etag !== null ? { side: 'here', id, entry } : null
  }

  /** A provider as the agent host takes it, with what stands beside it. */
  private withBeside(item: SyncUpsert, beside: BesideItem | undefined): SyncUpsert {
    const { editedModels, presetOrigins } = item.domain === 'optional' ? (beside ?? {}) : {}
    if (!editedModels && !presetOrigins) return item
    return { ...item, value: { ...(item.value as object), editedModels, presetOrigins } }
  }

  private isKeyHeld(local: LocalRead, domain: CollectionDomain, itemId: string): boolean {
    const pair = domain === 'secrets' ? providerPairOf(domain, itemId) : null
    return pair !== null && local.providers.get(pair.provider.itemId)?.isKeyHeld === true
  }

  /**
   * Takes a key only for the addresses it was given for: one that arrived before them waits. A key
   * already here stays under local control, including when its owner must confirm it again.
   */
  private matchKeys(
    state: PersistedSyncState,
    local: LocalRead,
    batch: SyncApplyBatch,
    retries: SyncUpsert[] = [],
  ): void {
    const writes = [...batch.upserts, ...retries]
    const valueOf = ({ domain, itemId }: ProviderPair['provider' | 'key']): unknown =>
      writes.find((item) => item.domain === domain && item.itemId === itemId)?.value
    const endpointsOf = ({ provider }: ProviderPair): unknown =>
      (valueOf(provider) as { endpoints?: unknown } | undefined)?.endpoints ??
      local.providers.get(provider.itemId)?.endpoints

    const authorizedHere = (pair: ProviderPair, key: unknown): boolean => {
      const confirmed = state.localProviderKeys?.[pair.key.itemId]
      const endpoints = endpointsOf(pair)
      return (
        !!confirmed &&
        confirmed.checksum === checksumOf(key) &&
        keyOriginsOf(endpoints).length > 0 &&
        isGivenFor(confirmed.origins, endpoints)
      )
    }
    const waits = (item: SyncUpsert): boolean => {
      const pair = item.domain === 'secrets' ? providerPairOf(item.domain, item.itemId) : null
      const entry = state.items[itemKey(item.domain, item.itemId)]
      if (!pair || !entry) return false
      const endpoints = endpointsOf(pair)
      // A deletion in this batch happens before the key write. Keep the key pending
      // until the provider returns with an address it was given for.
      const removed = batch.deletes.some(
        (item) => item.domain === 'optional' && item.itemId === pair.provider.itemId,
      )
      const knownProvider = state.items[itemKey('optional', pair.provider.itemId)]
      const missing =
        endpoints === undefined &&
        (entry.pendingApplyReason === OTHER_ADDRESSES ||
          (knownProvider && this.isItemEnabled('optional', pair.provider.itemId)))
      // A repeated value is not a new key. The host already knows where this one
      // may go and restores it only when those locally confirmed addresses return.
      if (
        !removed &&
        !missing &&
        checksumOf(exportedItem(local.exported, 'secrets', item.itemId)) === checksumOf(item.value)
      ) {
        clearPendingApply(entry)
        return !authorizedHere(pair, item.value)
      }
      if (removed || missing) {
        // A legacy key with no provider says nothing about a future provider of that name.
        entry.keyOrigins ??= []
      } else if (entry.keyOrigins === undefined) {
        // 0.2.1 chose the two halves independently. An address beside a key is no binding.
        entry.keyOrigins = []
      } else if (
        endpoints === undefined ||
        (entry.keyOrigins.length > 0 && isGivenFor(entry.keyOrigins, endpoints))
      ) {
        return false
      }
      // Keep the value in encrypted pending state. Never put it in an active slot, even
      // briefly while the address is changing or the host is restarting.
      if (
        !removed &&
        endpoints !== undefined &&
        !this.isKeyHeld(local, 'secrets', item.itemId) &&
        exportedItem(local.exported, 'secrets', item.itemId) === undefined
      ) {
        ;(batch.providerKeyHolds ??= []).push({ id: pair.id, waiting: true })
      }
      entry.pendingApply = 'deferred'
      entry.pendingApplyReason = OTHER_ADDRESSES
      if (entry.pendingLocalChecksum === undefined) {
        const here = exportedItem(local.exported, 'secrets', item.itemId)
        entry.pendingLocalChecksum = this.choiceChecksum(local, item.itemId, here)
      }
      return true
    }
    batch.upserts = batch.upserts.filter((item) => !waits(item))
    retries.splice(0, retries.length, ...retries.filter((item) => !waits(item)))

    const ids = new Set([...local.providers.keys(), ...writes.map(({ itemId }) => itemId)])
    for (const itemId of ids) {
      const pair = providerPairOf('optional', itemId)
      if (!pair || !this.isItemEnabled('secrets', pair.key.itemId)) continue
      if (valueOf(pair.provider) === undefined && !local.providers.get(itemId)?.isKeyHeld) continue
      const entry = state.items[itemKey('secrets', pair.key.itemId)]
      const key = exportedItem(local.exported, 'secrets', pair.key.itemId)
      if (key === undefined || valueOf(pair.key) !== undefined) continue
      if (!entry || entry.conflictHold || entry.pendingApply) continue
      if (entry.record.checksum !== checksumOf(key)) continue
      if (!authorizedHere(pair, key)) continue
      batch.upserts.push({ ...pair.key, value: structuredClone(key) })
    }
  }

  /** The cloud's version of an item that was changed here. */
  private async fetchCloudItem(
    round: SyncRound,
    entry: PersistedItemState,
  ): Promise<(Pick<PersistedItemState, 'etag' | 'revision' | 'record'> & BesideItem) | null> {
    const { itemId } = entry.record
    const domain = entry.record.domain as CollectionDomain
    const wireItemId = entry.remoteItemId ?? encodeSyncItemId(itemId)
    const fetched = await this.fetchRemote(domain, wireItemId)
    if (fetched === null || fetched === 'blob_missing' || fetched.deleted) return null
    const payload = this.decryptRemote<SyncedCollectionItemPayload>(
      round,
      domain,
      wireItemId,
      fetched,
    )
    if (!payload) return null
    const { value, lamport, updatedAt, deviceId, baseChecksum } = payload
    if (domain === 'optional' && omitLegacyHeaders(value)) {
      ;(round.state.legacyProviderHeaders ??= {})[itemId] = true
    }
    return {
      ...besideItem(payload),
      etag: fetched.etag,
      revision: fetched.revision,
      record: createActiveRecord({
        domain,
        itemId,
        value,
        lamport,
        updatedAt,
        deviceId,
        baseChecksum,
      }),
    }
  }

  /** Keeps `mine` here and asks the user between it and the cloud's record in `entry`. */
  private holdConflict(
    round: SyncRound,
    entry: PersistedItemState,
    mine: CollectionItemRecord,
  ): void {
    const { state } = round
    const conflict: PersistedConflictCopy = {
      id: `conflict_${randomUUID()}`,
      domain: mine.domain,
      itemId: mine.itemId,
      detectedAt: round.now,
      localUpdatedAt: mine.updatedAt,
      remoteUpdatedAt: entry.record.updatedAt,
      localDeviceId: mine.deviceId,
      remoteDeviceId: entry.record.deviceId,
      localValue: structuredClone(mine.value),
      remoteValue: structuredClone(entry.record.value),
      localChecksum: mine.checksum ?? 'deleted',
      remoteChecksum: entry.record.checksum ?? 'deleted',
      resolved: false,
      beside: besideItem(entry),
    }
    state.conflicts.push(conflict)
    round.conflicts.push(conflict)
    state.items[itemKey(mine.domain, mine.itemId)] = {
      ...withoutPending(entry),
      ...NOTHING_BESIDE,
      conflictHold: true,
      record: mine,
    }
  }

  /**
   * Compares what was written with what this computer now exports. An item nobody can see here
   * would look deleted in the next round, and one that is still here was not deleted.
   */
  private checkLanded(
    round: SyncRound,
    before: LocalRead,
    after: LocalRead,
    incoming: IncomingChanges,
    applied: ReadonlySet<string>,
  ): void {
    const { state } = round
    const stampFailed = (domain: CollectionDomain, itemId: string): boolean =>
      after.folderIssues.some(
        ({ name, reason }) =>
          reason === 'write_failed' && folderScope(name) === scopeOfItem(domain, itemId),
      )
    for (const { domain, itemId, value } of incoming.batch.upserts) {
      const key = itemKey(domain, itemId)
      const entry = state.items[key]
      if (!entry || !applied.has(key)) continue
      if (stampFailed(domain, itemId)) {
        // An old backup still has the same stamp. Keep the write pending so a missing
        // item comes back and a new local edit meets the cloud's version as a conflict.
        this.holdCursor(round, entry.revision)
        entry.pendingApply = 'failed'
        entry.pendingLocalChecksum = checksumOf(exportedItem(before.exported, domain, itemId))
        continue
      }
      if (after.gaps.has(domain, itemId)) continue
      if (!this.isItemEnabled(domain, itemId, value)) continue
      const landed = exportedItem(after.exported, domain, itemId)
      if (landed !== undefined) {
        if (domain === 'tasks-board' && matchesProjectMetaPreservingOmitted(value, landed)) {
          entry.preservedLocalChecksum = computeSyncChecksum(landed)
        } else {
          delete entry.preservedLocalChecksum
        }
        continue
      }
      entry.pendingApply = 'deferred'
      entry.pendingApplyReason = 'not_visible'
      entry.pendingLocalChecksum = null
    }
    for (const { domain, itemId } of incoming.batch.deletes) {
      const key = itemKey(domain, itemId)
      const entry = state.items[key]
      if (!entry?.record.deleted) continue
      if (stampFailed(domain, itemId)) {
        this.postpone(round, incoming, key, entry)
        continue
      }
      const remaining = exportedItem(after.exported, domain, itemId)
      const left = checksumOf(remaining)
      if (left === null || after.gaps.has(domain, itemId)) continue
      if (left !== checksumOf(exportedItem(before.exported, domain, itemId))) {
        // An edit that won the vault queue still competes with the deletion.
        // Do not silently upload it as a new plugin snapshot.
        if (domain === 'secrets' && itemId.startsWith('plugin-secret:')) {
          const mine = this.localSideOf(round, domain, itemId, undefined, remaining)
          if (mine) this.holdConflict(round, entry, mine)
        }
        continue
      }
      this.holdCursor(round, entry.revision)
      const previous = incoming.touched.get(key)
      if (previous) state.items[key] = previous
    }
  }

  /**
   * Compares this computer's content with the state: changes are marked for upload, missing items
   * become deletions. Without `includeUnknown`, content that never synced is left for later.
   */
  private reconcileLocal(
    round: SyncRound,
    local: LocalRead,
    options: { includeUnknown: boolean; relearn?: ReadonlySet<string> },
  ): void {
    const { state, now } = round
    const { includeUnknown } = options
    this.releaseHeld(state, local)
    if (this.enabledDomains.has('settings')) {
      const heldPrefs = this.conflictedPreferences(state)
      for (const fieldKey of Object.keys(local.exported.settings)) {
        if (heldPrefs?.has(fieldKey)) continue
        const value = this.ownSetting(state, local, fieldKey)
        if (value === undefined) continue
        const groupId = settingsGroupOf(fieldKey)
        const existing = state.settingsGroups[groupId]?.fields[fieldKey]
        if (!existing && !includeUnknown) continue
        if (
          existing &&
          !existing.deleted &&
          computeSyncChecksum(existing.value) === computeSyncChecksum(value)
        ) {
          continue
        }
        const group = (state.settingsGroups[groupId] ??= { etag: null, revision: 0, fields: {} })
        state.lamport += 1
        group.fields[fieldKey] = {
          value: structuredClone(value),
          lamport: state.lamport,
          updatedAt: now,
          deviceId: this.options.deviceId,
        }
        group.pendingUpload = true
      }
      if (includeUnknown) {
        for (const group of Object.values(state.settingsGroups)) {
          if (group.etag === null && Object.keys(group.fields).length > 0)
            group.pendingUpload = true
        }
      }
    }

    for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
      if (!this.enabledDomains.has(domain)) continue
<<<<<<< HEAD
      const seen = new Set<string>()
      for (const [itemId, value] of Object.entries(local.exported[domain])) {
        if (!this.isItemEnabled(domain, itemId, value) || local.gaps.has(domain, itemId)) continue
        seen.add(itemId)
        this.reconcileItem(round, local, domain, itemId, value, includeUnknown)
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      const currentMap = exported[domain] as Record<string, unknown>
      const seenItemIds = new Set<string>()

      for (const [itemId, value] of Object.entries(currentMap)) {
        if (!this.isItemEnabled(domain, itemId, value)) continue
        if (isScopeUnavailable(domain, itemId, unavailableScopes)) continue
        seenItemIds.add(itemId)
        const key = itemKey(domain, itemId)
        const existing = state.items[key]
        if (existing?.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) {
          continue
        }
        const checksum = computeSyncChecksum(value)

        if (!existing) {
          state.lamport += 1
          state.items[key] = {
            etag: null,
            revision: 0,
            pendingUpload: true,
            record: createActiveRecord({
              domain,
              itemId,
              value,
              lamport: state.lamport,
              updatedAt: now,
              deviceId: this.options.deviceId,
              baseChecksum: null,
            }),
          }
          dirtyKeys.add(key)
          continue
        }

        if (existing.pendingDeleteApply) {
          // A remote delete tombstone has not been applied locally yet: never treat the
          // undeleted local copy as recreated or upload it to resurrect the deleted item.
          continue
        }

        if (existing.pendingApply) {
          if (!existing.record.deleted && existing.record.checksum === checksum) {
            delete existing.pendingApply
            delete existing.pendingApplyReason
            delete existing.encryptedValue
            if (domain === 'secrets' && existing.record.value === null) {
              existing.record.value = structuredClone(value)
            }
          }
          continue
        }

        if (existing.record.deleted || existing.record.checksum !== checksum) {
          state.lamport += 1
          existing.record = createActiveRecord({
            domain,
            itemId,
            value,
            lamport: state.lamport,
            updatedAt: now,
            deviceId: this.options.deviceId,
            baseChecksum: existing.record.baseChecksum,
          })
          delete existing.encryptedValue
          existing.pendingUpload = true
          dirtyKeys.add(key)
        } else {
          // Rehydrate redacted secret payloads in memory from the local store for push/merge use.
          if (domain === 'secrets' && existing.record.value === null) {
            existing.record.value = structuredClone(value)
          }
          const hasUnconfirmedLocal =
            !existing.gated &&
            !existing.pendingApply &&
            existing.record.baseChecksum !== existing.record.checksum &&
            !this.hasUnresolvedConflict(domain, itemId, state)
          if (existing.etag === null || existing.pendingUpload === true || hasUnconfirmedLocal) {
            existing.pendingUpload = true
            dirtyKeys.add(key)
          }
        }
=======
      const currentMap = exported[domain] as Record<string, unknown>
      const seenItemIds = new Set<string>()

      for (const [itemId, exportedValue] of Object.entries(currentMap)) {
        let value = exportedValue
        if (!this.isItemEnabled(domain, itemId, value)) continue
        if (isScopeUnavailable(domain, itemId, unavailableScopes)) continue
        seenItemIds.add(itemId)
        const key = itemKey(domain, itemId)
        const existing = state.items[key]
        if (existing?.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) {
          continue
        }
        let checksum = computeSyncChecksum(value)
        if (
          existing &&
          !existing.record.deleted &&
          existing.record.checksum !== checksum &&
          existing.record.deviceId !== this.options.deviceId
        ) {
          // Another computer's earlier version sent it without these: sending them back would only
          // have it answer again.
          const reduced = withoutLaterFields(value)
          if (computeSyncChecksum(reduced) === existing.record.checksum) {
            value = reduced
            checksum = existing.record.checksum
          }
        }

        if (!existing) {
          state.lamport += 1
          state.items[key] = {
            etag: null,
            revision: 0,
            pendingUpload: true,
            record: createActiveRecord({
              domain,
              itemId,
              value,
              lamport: state.lamport,
              updatedAt: now,
              deviceId: this.options.deviceId,
              baseChecksum: null,
            }),
          }
          dirtyKeys.add(key)
          continue
        }

        if (existing.pendingDeleteApply) {
          // A remote delete tombstone has not been applied locally yet: never treat the
          // undeleted local copy as recreated or upload it to resurrect the deleted item.
          // Content the deletion was not about is the user's own, which a retry must not delete.
          if (existing.pendingLocalChecksum !== checksum) {
            this.holdUnsyncedLocal(state, key, value, now)
          }
          continue
        }

        if (existing.pendingApply) {
          if (
            existing.pendingApply === 'failed' &&
            existing.pendingLocalChecksum !== undefined &&
            existing.pendingLocalChecksum !== checksum &&
            existing.record.checksum !== checksum
          ) {
            this.holdUnsyncedLocal(state, key, value, now)
            continue
          }
          if (!existing.record.deleted && existing.record.checksum === checksum) {
            delete existing.pendingApply
            delete existing.pendingApplyReason
            delete existing.encryptedValue
            if (domain === 'secrets' && existing.record.value === null) {
              existing.record.value = structuredClone(value)
            }
          }
          continue
        }

        if (existing.record.deleted || existing.record.checksum !== checksum) {
          state.lamport += 1
          existing.record = createActiveRecord({
            domain,
            itemId,
            value,
            lamport: state.lamport,
            updatedAt: now,
            deviceId: this.options.deviceId,
            baseChecksum: isSettledDeletion(existing) ? null : existing.record.baseChecksum,
          })
          delete existing.encryptedValue
          existing.pendingUpload = true
          dirtyKeys.add(key)
        } else {
          // Rehydrate redacted secret payloads in memory from the local store for push/merge use.
          if (domain === 'secrets' && existing.record.value === null) {
            existing.record.value = structuredClone(value)
          }
          const hasUnconfirmedLocal =
            !existing.gated &&
            !existing.pendingApply &&
            existing.record.baseChecksum !== existing.record.checksum &&
            !this.hasUnresolvedConflict(domain, itemId, state)
          if (existing.etag === null || existing.pendingUpload === true || hasUnconfirmedLocal) {
            existing.pendingUpload = true
            dirtyKeys.add(key)
          }
        }
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      }
      for (const [key, entry] of Object.entries(state.items)) {
        const { itemId } = entry.record
        if (entry.record.domain !== domain || seen.has(itemId) || entry.record.deleted) continue
        if (!this.isItemEnabled(domain, itemId, entry.record.value)) continue
        // What is unavailable, unreadable or on hold was not deleted here, so the cloud keeps it.
        if (local.gaps.has(domain, itemId) || SINGLETON_ITEM_IDS.has(itemId)) continue
        if (
          entry.gated ||
          entry.conflictHold ||
          state.stagedExecutables[`${domain}:${itemId}`] ||
          this.hasUnresolvedConflict(domain, itemId, state)
        ) {
          continue
        }
        if (entry.pendingApply) {
          // Hold the conflict even while the clear is being written. Only the
          // local choice needs proof of deletion. A first import still retries.
          if (
            domain === 'secrets' &&
            itemId.startsWith('plugin-secret:') &&
            (entry.pendingApply === 'failed' ||
              entry.pendingApplyReason === 'plugin_field_conflict') &&
            entry.pendingLocalChecksum != null &&
            entry.record.value !== null
          ) {
            this.keepConcurrentChange(round, entry, undefined)
          }
          continue
        }
        if (!this.canUploadDeletion(domain, itemId)) continue
        if (domain === 'optional' && isRemoteOwnedSingleHostBot(entry.record.value, local.owner)) {
          // A non-Home Host must never emit a DELETE tombstone for another host's single-host Bot.
          entry.pendingApply = 'deferred'
          entry.pendingApplyReason = 'single_host_remote_owner'
          delete entry.pendingUpload
          continue
        }
        const optionalKey = domain === 'optional' ? optionalDomainKeyOf(itemId) : null
        if (
          entry.etag === null ||
          options.relearn?.has(domain) ||
          (optionalKey && options.relearn?.has(`optional.${optionalKey}`))
        ) {
          delete state.items[key]
          continue
        }
        if (hasPlaces(domain)) {
          const absence = this.judgeAbsence(state, local, domain, entry)
          if (absence === 'kept') continue
          if (absence === 'moved') entry.moved = true
          if (absence === 'misplaced') {
            // Another folder took the place of the one it was in, so it is written there again.
            entry.pendingApply = 'deferred'
            entry.pendingLocalChecksum = null
            continue
          }
        }
        this.markDeleted(round, entry)
      }
    }
    if (this.enabledDomains.has('memory')) this.deleteOtherKeys(round, local)
    local.ranges.remember((state.places ??= {}))
  }

<<<<<<< HEAD
  private canUploadDeletion(domain: ConfigSyncDomain, itemId: string): boolean {
    if (domain !== 'secrets' || !itemId.startsWith('plugin-secret:')) return true
    return (
      this.options.adapter.pluginClearState?.(itemId.slice('plugin-secret:'.length)) === 'cleared'
    )
  }

  private markDeleted(round: SyncRound, entry: PersistedItemState): void {
    const { state } = round
    if (entry.record.domain === 'secrets') delete state.localProviderKeys?.[entry.record.itemId]
    state.lamport += 1
    entry.record = createTombstoneRecord({
      domain: entry.record.domain,
      itemId: entry.record.itemId,
      lamport: state.lamport,
      deletedAt: round.now,
      deviceId: this.options.deviceId,
      baseChecksum: entry.record.baseChecksum,
    })
    entry.pendingUpload = true
  }

  /** What it means that this computer no longer exports an item of a project, a Bot or the user. */
  private judgeAbsence(
    state: PersistedSyncState,
    local: LocalRead,
    domain: 'memory' | 'tasks-board',
    entry: PersistedItemState,
  ): 'deleted' | 'moved' | 'misplaced' | 'kept' {
    const { itemId, value } = entry.record
    const name = placeNameOf(itemId)
    const home = local.ranges.homeOf(itemId, value, state.places ?? {})
    if (!name || !home) {
      const isGone = domain === 'memory' && name !== null && this.deletedBot(state, name)
      return isGone ? 'deleted' : 'kept'
    }
    const known = state.places?.[name]
    if (domain === 'memory' && home.folder === null) {
      return known && known.place !== home.place ? 'misplaced' : 'kept'
    }
    if (local.gaps.has(domain, home.itemId)) return 'kept'
    if (home.itemId !== itemId && exportedItem(local.exported, domain, home.itemId) !== undefined) {
      // The old key only goes once the cloud has the content under the new one.
      return this.isInCloud(state.items[itemKey(domain, home.itemId)]) ? 'moved' : 'kept'
    }
    if (domain === 'tasks-board') return 'kept'
    const isSamePlace = known?.place === home.place && known.folder === home.folder
    return isSamePlace ? 'deleted' : 'misplaced'
  }

  /** Whether a Bot's memory goes with it: the user deleted the Bot here and the cloud knows. */
  private deletedBot(state: PersistedSyncState, placeName: string): boolean {
    if (!placeName.startsWith('bot:')) return false
    const botId = placeName.slice('bot:'.length)
    const persona = state.items[itemKey('optional', `bot-persona:${botId}`)]
    return (
      persona !== undefined &&
      persona.record.deleted &&
      !persona.pendingUpload &&
      persona.record.deviceId === this.options.deviceId
    )
  }

  private isInCloud(entry: PersistedItemState | undefined): boolean {
    return (
      entry !== undefined &&
      !entry.record.deleted &&
      entry.etag !== null &&
      !entry.pendingUpload &&
      !entry.pendingApply &&
      !entry.conflictHold
    )
  }

  /**
   * A memory deleted here also goes under the keys other computers know its project by. Without
   * that the next of them would bring it back.
   */
  private deleteOtherKeys(round: SyncRound, local: LocalRead): void {
    const { state } = round
    for (const [key, entry] of Object.entries(state.items)) {
      const { domain, itemId, value, deleted } = entry.record
      if (domain !== 'memory' || deleted || entry.pendingApplyReason !== 'not_visible') continue
      const home = local.ranges.homeOf(itemId, value, state.places ?? {})
      if (!home || home.itemId === itemId) continue
      const own = state.items[itemKey(domain, home.itemId)]?.record
      if (!own?.deleted || own.deviceId !== this.options.deviceId) continue
      if (exportedItem(local.exported, domain, home.itemId) !== undefined) continue
      clearPendingApply(entry)
      if (entry.etag === null) delete state.items[key]
      else this.markDeleted(round, entry)
    }
  }

  /** Whether a synced item is of a project or Bot that is not on this computer now. */
  private isElsewhere(
    state: PersistedSyncState,
    local: LocalRead,
    domain: CollectionDomain,
    itemId: string,
    existing: PersistedItemState | undefined,
  ): boolean {
    if (domain !== 'memory' || !existing || existing.record.deleted) return false
    const home = local.ranges.homeOf(itemId, existing.record.value, state.places ?? {})
    return home === null || home.folder === null
  }

  /**
   * Settles a deletion that leaves the content where it is. The cloud may hold a project's item
   * under two keys, since computers with more projects of one folder name use longer ones; one key
   * going while the other stays is a project that moved to the other.
   */
  private isMoveOnly(
    round: SyncRound,
    local: LocalRead,
    incoming: IncomingChanges,
    meta: SyncRemoteItemMeta & { domain: CollectionDomain },
    itemId: string,
  ): boolean {
    const { state } = round
    const { domain } = meta
    const key = itemKey(domain, itemId)
    const existing = state.items[key]
    const places = state.places ?? {}
    const home = local.ranges.homeOf(itemId, existing?.record.value, places)
    if (!home?.itemId.startsWith('project:')) return false
    if (existing?.conflictHold || this.hasUnresolvedConflict(domain, itemId, state)) return false
    const staysElsewhere = Object.values(state.items).some(
      ({ record, etag }) =>
        record.domain === domain &&
        record.itemId !== itemId &&
        !record.deleted &&
        etag !== null &&
        local.ranges.homeOf(record.itemId, record.value, places)?.itemId === home.itemId,
    )
    if (home.itemId === itemId) {
      if (exportedItem(local.exported, domain, itemId) === undefined) return false
      if (!staysElsewhere && domain === 'memory') return false
      // This computer still goes by the key that was dropped, so it uploads its item again.
      if (existing && !existing.record.deleted) {
        existing.etag = null
        existing.revision = meta.revision
        existing.pendingUpload = true
        delete existing.remoteItemId
      } else {
        delete state.items[key]
      }
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  private async evaluateIncomingExecutableGate(params: {
    domain: Exclude<ConfigSyncDomain, 'settings'>
    itemId: string
    value: unknown
    sourceDeviceId: string | null
    record: CollectionItemRecord
    state: Pick<PersistedSyncState, 'stagedExecutables'>
    pendingUpload?: boolean
  }): Promise<boolean> {
    if (!this.requireExecutableGate || params.sourceDeviceId === this.options.deviceId) {
=======
  /** Turns a pending apply or delete into a conflict because the local item changed meanwhile. */
  private holdUnsyncedLocal(
    state: PersistedSyncState,
    key: string,
    value: unknown,
    now: number,
  ): void {
    const { etag, revision, remoteItemId, record: remote } = state.items[key]!
    state.lamport += 1
    const merged = mergeCollectionItem(
      createActiveRecord({
        domain: remote.domain,
        itemId: remote.itemId,
        value,
        lamport: state.lamport,
        updatedAt: now,
        deviceId: this.options.deviceId,
        baseChecksum: null,
      }),
      remote,
      { now },
    )
    state.items[key] = {
      etag,
      revision,
      ...(remoteItemId ? { remoteItemId } : {}),
      // An expired deletion no longer holds, so the local item is uploaded.
      ...(merged.conflict ? { conflictHold: true } : { pendingUpload: true }),
      record: merged.record,
    }
    if (merged.conflict) state.conflicts.push(merged.conflict)
  }

  /**
   * The state of an item this device has, tracked or not yet, such as before its first sync.
   * One that holds nothing of the user's counts as missing, so the cloud's is taken.
   */
  private localItemState(
    domain: Exclude<ConfigSyncDomain, 'settings'>,
    itemId: string,
    state: PersistedSyncState,
    exported: ExportedSyncItems,
    now: number,
  ): PersistedItemState | undefined {
    const items = exported[domain] as Record<string, unknown>
    const tracked = state.items[itemKey(domain, itemId)]
    if (domain === 'tasks-board' && isNeverSynced(tracked) && isPlainProject(items[itemId])) {
      return undefined
    }
    if (tracked) return tracked
    if (!Object.hasOwn(items, itemId) || PREFERENCE_ITEM_IDS.has(itemId)) return undefined
    return {
      etag: null,
      revision: 0,
      record: createActiveRecord({
        domain,
        itemId,
        value: items[itemId],
        lamport: 0,
        updatedAt: now,
        deviceId: this.options.deviceId,
        baseChecksum: null,
      }),
    }
  }

  /**
   * Whether the local item exists but cannot be exported, so nobody could compare it with the
   * cloud's: it stays as it is. Once it can be exported, its upload meets the cloud's version.
   */
  private skipUnexportedLocal(
    key: string,
    state: PersistedSyncState,
    unexportedKeys: ReadonlySet<string>,
  ): boolean {
    const entry = state.items[key]
    if (!unexportedKeys.has(key) || entry?.conflictHold) return false
    if (entry && !entry.record.deleted) entry.pendingUpload = true
    return true
  }

  /**
   * Keys of the items that hold a key of this device the cloud does not have: deleting the item
   * would lose it for good, since backups leave keys out.
   */
  private unsyncedKeyOwners(raw: LocalSyncInput, state: PersistedSyncState): Set<string> {
    const owners = new Set<string>()
    const check = (secretId: string, secret: PortableSecretItem, owner: string): void => {
      const synced = state.items[itemKey('secrets', secretId)]?.record
      const held = [secret, withoutLaterFields(secret)].map(computeSyncChecksum)
      if (!synced?.baseChecksum || !held.includes(synced.baseChecksum)) owners.add(owner)
    }
    // Read from the vault itself: exporting it throws on an unsafe entry, even with keys not synced.
    const vault = raw.secretsVault
    for (const [providerId, apiKey] of Object.entries(vault?.providerKeys ?? {})) {
      if (!providerId || !apiKey) continue
      check(
        PROVIDER_KEY_PREFIX + providerId,
        portableProviderKey(vault ?? {}, providerId, apiKey),
        itemKey('optional', MODEL_PROVIDER_PREFIX + providerId),
      )
    }
    for (const [serverId, values] of Object.entries(vault?.mcpValues ?? {})) {
      if (!serverId || Object.keys(values).length === 0) continue
      check(
        `mcp-values:${serverId}`,
        { kind: 'mcp_values', serverId, values: { ...values } },
        itemKey('mcp', `server:${serverId}`),
      )
    }
    return owners
  }

  /** Merges a remote deletion, which never wins silently over an item holding an unsynced key. */
  private mergeRemoteDeletion(
    local: CollectionItemRecord | null,
    tombstone: CollectionItemRecord,
    holdsUnsyncedKey: boolean,
    now: number,
  ): ReturnType<typeof mergeCollectionItem> {
    return holdsUnsyncedKey && local
      ? mergeCollectionItem(
          { ...local, baseChecksum: null },
          { ...tombstone, baseChecksum: null },
          { now },
        )
      : mergeCollectionItem(local, tombstone, { now })
  }

  /**
   * Moves every local provider that was never synced to a new id when the cloud has a different
   * one under its id. One that cannot be moved is left for the merge to report as a conflict.
   * Returns whether any was tried, after which the local state has to be read again.
   */
  private async separateUnsyncedProviders(
    remoteItems: readonly SyncRemoteItemMeta[],
    exported: ExportedSyncItems,
    unavailableScopes: ReadonlySet<SyncUnavailableScope>,
    state: PersistedSyncState,
    masterKey: Uint8Array,
  ): Promise<boolean> {
    if (!this.options.adapter.moveModelProvider) return false
    let tried = false
    for (const meta of remoteItems) {
      if (meta.domain !== 'optional' || meta.deleted) continue
      const itemId = decodeSyncItemId(meta.itemId)
      if (!itemId?.startsWith(MODEL_PROVIDER_PREFIX)) continue
      const local = exported.optional[itemId]
      const providerId = itemId.slice(MODEL_PROVIDER_PREFIX.length)
      if (
        !local ||
        !this.isItemEnabled('optional', itemId, local) ||
        isScopeUnavailable('optional', itemId, unavailableScopes) ||
        this.hasUnresolvedConflict('optional', itemId, state) ||
        this.hasUnresolvedConflict('secrets', PROVIDER_KEY_PREFIX + providerId, state) ||
        !isNeverSynced(state.items[itemKey('optional', itemId)]) ||
        !isNeverSynced(state.items[itemKey('secrets', PROVIDER_KEY_PREFIX + providerId)])
      ) {
        continue
      }
      const fetched = await this.options.backend.get('optional', meta.itemId)
      if (!fetched || fetched.deleted) continue
      const payload = decryptSyncJson<SyncedCollectionItemPayload>({
        masterKey,
        accountId: this.options.accountId,
        domain: 'optional',
        schemaVersion: fetched.schemaVersion,
        itemId: meta.itemId,
        ciphertext: fetched.ciphertext,
      })
      if (payload.itemId !== itemId) continue
      const remote = this.sanitizeIncomingItem('optional', payload.value, payload.deviceId)
      if (
        remote === null ||
        computeSyncChecksum(withoutLaterFields(remote)) ===
          computeSyncChecksum(withoutLaterFields(local))
      ) {
        continue
      }
      if (this.disposed) return tried
      tried = true
      const movedId = `${providerId.slice(0, 50)}-${randomUUID().slice(0, 8)}`
      try {
        await this.options.adapter.moveModelProvider(providerId, movedId)
      } catch (error) {
        this.options.log?.warn(
          `Could not keep model provider "${providerId}" under another id: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    return tried
  }

  private async evaluateIncomingExecutableGate(params: {
    domain: Exclude<ConfigSyncDomain, 'settings'>
    itemId: string
    value: unknown
    sourceDeviceId: string | null
    record: CollectionItemRecord
    state: Pick<PersistedSyncState, 'stagedExecutables'>
    pendingUpload?: boolean
  }): Promise<boolean> {
    if (!this.requireExecutableGate || params.sourceDeviceId === this.options.deviceId) {
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      return true
    }
    state.items[key] = {
      etag: null,
      revision: meta.revision,
      record: createTombstoneRecord({
        domain,
        itemId,
        lamport: state.lamport,
        deletedAt: meta.updatedAt || round.now,
        deviceId: meta.deviceId ?? 'remote',
        baseChecksum: existing?.record.baseChecksum ?? null,
      }),
    }
    if (!staysElsewhere && domain === 'memory') {
      // The last copy in the cloud is gone, so the content here goes, under its own key.
      this.pullDeletion(round, local, incoming, meta, home.itemId)
    }
    return true
  }

  /** Whether a provider here differs from `other` only in what the app filled in, not its user. */
  private isFilledInOnly(
    local: LocalRead,
    itemId: string,
    value: unknown,
    other: unknown,
  ): boolean {
    return isSameProviderChoice(value, other, local.providers.get(itemId)?.models)
  }

  /** The checksum of what is here, which stays the same until its user changes it. */
  private choiceChecksum(local: LocalRead, itemId: string, value: unknown): string | null {
    const models = local.providers.get(itemId)?.models
    return value === undefined ? null : computeSyncChecksum(providerChoiceOf(value, models))
  }

  /**
   * Ends a conflict over a provider that its user never changed, as 0.2.1 kept them, with the
   * cloud's copy. Returns whether the item is still in conflict.
   */
  private isStillInConflict(
    round: SyncRound,
    local: LocalRead,
    domain: CollectionDomain,
    itemId: string,
    value: unknown,
  ): boolean {
    const { state } = round
    const entry = state.items[itemKey(domain, itemId)]
    const conflict = this.latestUnresolvedConflict(domain, itemId, state)
    if (!conflict) return entry?.conflictHold === true
    if (!entry || !this.isFilledInOnly(local, itemId, value, conflict.remoteValue)) return true
    for (const open of state.conflicts) {
      if (open.domain === domain && open.itemId === itemId) open.resolved = true
    }
    // Its details may be an edit of the other computer's user, so they are written here like a
    // change that just arrived.
    delete entry.conflictHold
    entry.record = createActiveRecord({
      domain,
      itemId,
      value: conflict.remoteValue,
      lamport: entry.record.lamport,
      updatedAt: conflict.remoteUpdatedAt,
      deviceId: conflict.remoteDeviceId || 'remote',
      baseChecksum: conflict.remoteChecksum,
    })
    Object.assign(entry, conflict.beside)
    entry.pendingApply = 'failed'
    if (domain === 'optional' && local.providers.has(itemId)) entry.pendingProvider = value
    entry.pendingLocalChecksum = this.choiceChecksum(local, itemId, value)
    return false
  }

  private reconcileItem(
    round: SyncRound,
    local: LocalRead,
    domain: CollectionDomain,
    itemId: string,
    value: unknown,
    includeUnknown: boolean,
  ): void {
    const { state, now } = round
    const key = itemKey(domain, itemId)
    const pair = domain === 'secrets' ? providerPairOf(domain, itemId) : null
    // Not in use here, so this computer has nothing to say about it.
    if (this.isKeyHeld(local, domain, itemId)) {
      const known = state.items[key]
      const isOther = known?.pendingUpload || known?.record.checksum !== checksumOf(value)
      const isSettled = known && !known.record.deleted && !known.pendingApply && !known.conflictHold
      if (isSettled && !isOther) known.keyOrigins ??= []
      if (!includeUnknown && isSettled && isOther) {
        // Look again if a local change never uploaded. A different key may be waiting.
        if (known.etag !== null) {
          state.cursor = Math.min(state.cursor, Math.max(0, known.revision - 1))
        }
        delete state.items[key]
      }
      return
    }
    if (this.isStillInConflict(round, local, domain, itemId, value)) return
    const keyOrigins = pair
      ? keyOriginsOf(local.providers.get(pair.provider.itemId)?.endpoints)
      : undefined
    const existing = state.items[key]
    // What the app filled in is no change of its user's, so it neither uploads nor conflicts.
    let rawChecksum: string | undefined
    const currentChecksum = (): string => (rawChecksum ??= computeSyncChecksum(value))
    const checksum =
      existing &&
      ((domain === 'themes' && isDeepStrictEqual(value, existing.record.value)) ||
        (existing.preservedLocalChecksum !== undefined &&
          currentChecksum() === existing.preservedLocalChecksum) ||
        this.isFilledInOnly(local, itemId, value, existing.record.value))
        ? existing.record.checksum
        : currentChecksum()
    if (
      pair &&
      checksum &&
      keyOrigins?.length &&
      local.providers.get(pair.provider.itemId)?.isKeyActive
    ) {
      const known = state.localProviderKeys?.[itemId]
      const origins = known?.checksum === checksum ? known.origins : []
      ;(state.localProviderKeys ??= {})[itemId] = {
        checksum,
        origins: [...new Set([...origins, ...keyOrigins])],
      }
    }
    // Only the original writer can distinguish removing a row from never receiving it.
    // A header-only removal does not change the sanitized checksum, so queue one clean PUT.
    const legacy = domain === 'optional' && state.legacyProviderHeaders?.[itemId]
    const provider = local.providers.get(itemId)
    if (
      legacy &&
      legacy !== true &&
      provider &&
      existing &&
      !existing.pendingApply &&
      !existing.record.deleted
    ) {
      if (legacy.names.some((name) => provider.headerNames.has(name))) legacy.seen = true
      else if (!provider.headersHeld && (legacy.seen || checksum !== existing.record.checksum)) {
        delete state.legacyProviderHeaders?.[itemId]
        existing.pendingUpload = true
      }
    }
    const activeRecord = (baseChecksum: string | null): CollectionItemRecord => {
      state.lamport += 1
      return createActiveRecord({
        domain,
        itemId,
        value,
        lamport: state.lamport,
        updatedAt: now,
        deviceId: this.options.deviceId,
        baseChecksum,
      })
    }

    if (!existing) {
      if (!includeUnknown) return
      state.items[key] = {
        etag: null,
        revision: 0,
        pendingUpload: true,
        ...(keyOrigins ? { keyOrigins } : {}),
        record: activeRecord(null),
      }
      return
    }

    if (existing.pendingApply) {
      const choice = this.choiceChecksum(local, itemId, value)
      const isChangedHere =
        existing.pendingProvider !== undefined
          ? !this.isFilledInOnly(local, itemId, value, existing.pendingProvider)
          : existing.pendingLocalChecksum !== undefined &&
            existing.pendingLocalChecksum !== choice &&
            existing.pendingLocalChecksum !== computeSyncChecksum(value)
      if (!existing.record.deleted && existing.record.checksum === computeSyncChecksum(value)) {
        clearPendingApply(existing)
        delete existing.encryptedValue
        if (domain === 'secrets' && existing.record.value === null) {
          existing.record.value = structuredClone(value)
        }
      } else if (isChangedHere && existing.pendingApplyReason === OTHER_ADDRESSES) {
        // The one that waits is of no use with the addresses here, so there is nothing to ask.
        clearPendingApply(existing)
        delete existing.encryptedValue
        existing.record = activeRecord(existing.record.baseChecksum)
        existing.keyOrigins = keyOrigins
        existing.pendingUpload = true
      } else if (
        (isChangedHere || existing.pendingApplyReason === 'plugin_field_conflict') &&
        existing.record.value !== null &&
        !isUntouchedItem(domain, itemId, value) &&
        !BOT_OWNERSHIP_DEFERRALS.has(existing.pendingApplyReason ?? '')
      ) {
        // The local copy changed or its field versions rule out the incoming snapshot.
        this.holdConflict(round, existing, activeRecord(null))
      }
      return
    }

    if (existing.record.deleted || existing.record.checksum !== checksum) {
      if (domain === 'client-prefs' && itemId === PREFS_ITEM && !existing.pendingUpload) {
        existing.preferenceBase = (existing.record.value as PortableClientPrefsItem | null)?.fields
      }
      existing.record = activeRecord(existing.record.baseChecksum)
      if (keyOrigins) existing.keyOrigins = keyOrigins
      delete existing.moved
      delete existing.encryptedValue
      delete existing.preservedLocalChecksum
      existing.pendingUpload = true
      return
    }
    if (pair && keyOrigins && existing.keyOrigins === undefined) {
      // The writer ID of an old record is not proof of confirmation. Only a
      // subsequent local change may publish a binding.
      existing.keyOrigins = keyOrigins
    }
    const added = keyOrigins?.filter((origin) => !existing.keyOrigins?.includes(origin)) ?? []
    if (added.length > 0) {
      // The addresses changed here and the key did not: its user gave it for the new ones too.
      existing.keyOrigins = [...existing.keyOrigins!, ...added]
      existing.pendingUpload = true
    }
    // Rehydrate redacted secret payloads in memory from the local store for push/merge use.
    if (domain === 'secrets' && existing.record.value === null) {
      existing.record.value = structuredClone(value)
    }
    if (
      existing.etag === null ||
      (!existing.gated && existing.record.baseChecksum !== existing.record.checksum)
    ) {
      existing.pendingUpload = true
    }
  }

  /** Forgets deletions the cloud has confirmed, once no computer can still need them here. */
  private pruneConfirmedTombstones(state: PersistedSyncState): void {
    const confirmed: Record<string, CollectionItemRecord> = {}
    for (const [key, entry] of Object.entries(state.items)) {
      if (!entry.record.deleted || entry.pendingUpload || entry.etag !== null) continue
      if (entry.conflictHold) continue
      if (this.hasUnresolvedConflict(entry.record.domain, entry.record.itemId, state)) continue
      confirmed[key] = entry.record
    }
    for (const key of pruneExpiredTombstones(confirmed, this.now()).prunedIds) {
      delete state.items[key]
    }
  }

  private sanitizeIncomingItem(
    domain: Exclude<ConfigSyncDomain, 'settings'>,
    value: unknown,
    sourceDeviceId: string,
  ): unknown | null {
    if (!value || typeof value !== 'object') return null

    if (domain === 'themes') {
      const item = value as Partial<PortableThemeItem>
      if (item.kind === 'tweak' && typeof item.themeId === 'string' && item.tweak) {
        return sanitizeThemeTweakItem({
          themeId: item.themeId,
          tweak: item.tweak,
          ...(typeof item.cssText === 'string' ? { cssText: item.cssText } : {}),
          ...(Array.isArray(item.assets) ? { assets: item.assets } : {}),
        })
      }
      if (item.kind === 'custom' && item.id) {
        if (Array.isArray(item.packageFiles) && item.packageFiles.length > 0) {
          return sanitizeThemeItem({
            id: item.id,
            ...(item.theme ? { theme: item.theme } : {}),
            packageFiles: item.packageFiles,
            ...(item.marketplace ? { marketplace: item.marketplace } : {}),
          })
        }
        if (item.theme) {
          return sanitizeThemeItem({
            id: item.id,
            theme: item.theme,
            ...(item.marketplace ? { marketplace: item.marketplace } : {}),
          })
        }
      }
      if (item.kind === 'catalog' && item.id && item.catalogVersion) {
        return sanitizeThemeItem({ id: item.id, catalogVersion: item.catalogVersion })
      }
      return null
    }

    if (domain === 'optional') {
      const opt = value as { kind?: string }
      if (opt.kind === 'bot_persona') {
        const prepared = prepareBotPersonaForApply(opt as PortableBotPersonaItem, {
          sourceDeviceId,
        })
        assertNoSensitiveLeak(prepared, `incoming sync item ${domain}`)
        return prepared
      }
      if (opt.kind === 'routine') {
        return prepareRoutineForApply(
          opt as Omit<PortableRoutineItem, 'enabled'> & { enabled?: boolean },
          {
            sourceDeviceId,
            currentDeviceId: this.options.deviceId,
          },
        )
      }
      if (opt.kind === 'ssh_credential') {
        assertNoSensitiveLeak(value, `incoming sync item ${domain}`)
        return sanitizeSshCredential(value as import('@shared/ssh-vault').SshCredentialMeta)
      }
    }

    if (domain === 'hosts-network') {
      const item = value as { kind?: string }
      if (item.kind === 'ssh_credential') {
        assertNoSensitiveLeak(value, `incoming sync item ${domain}`)
        return sanitizeSshCredential(value as import('@shared/ssh-vault').SshCredentialMeta)
      }
      if (item.kind === 'own_relay') {
        assertNoSensitiveLeak(value, `incoming sync item ${domain}`)
        return sanitizeOwnRelay(value as import('@shared/settings').OwnRelayConfig)
      }
    }

    if (domain === 'secrets') {
      assertSafeSecretsVaultItem(value, `incoming sync item ${domain}`)
      return value
    }

    assertNoSensitiveLeak(value, `incoming sync item ${domain}`)
    return value
  }

  private addIssue(
    round: SyncRound,
    domain: ConfigSyncDomain,
    itemId: string,
    reason: SyncIssueReason,
    title?: string,
  ): void {
    const value = domain === 'secrets' ? undefined : round.state.items[itemKey(domain, itemId)]
    round.issues.set(itemKey(domain, itemId), {
      domain,
      itemId,
      title: title || syncItemTitle(itemId, value?.record.value),
      reason,
    })
  }

  /** What did not sync in this round, for the settings page. */
  private collectIssues(round: SyncRound, local: LocalRead): void {
    for (const item of local.gaps.listItems()) {
      if (item.reason === 'not_portable' || !this.isItemEnabled(item.domain, item.itemId)) continue
      this.addIssue(round, item.domain, item.itemId, item.reason, item.title)
    }
<<<<<<< HEAD
    for (const scope of local.gapScopes) {
      const domain = FOLDER_SCOPES[scope]
      if (!domain || !this.enabledDomains.has(domain)) continue
      const folder = local.folderIssues.find(({ name }) => folderScope(name) === scope)
      // An absent host snapshot alone says nothing about a restored Bot folder.
      if (scope === 'optional.botPersonas' && !folder) continue
      round.issues.set(`scope\0${scope}`, {
        domain,
        itemId: scope === 'optional.botPersonas' ? 'bot-persona:' : (folder?.name ?? ''),
        title: folder?.name ?? '',
        reason: folder?.reason ?? 'read_failed',
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    const replaySettings: Record<string, unknown> = {}
    const replayTargets: Array<{
      groupId: string
      fieldKey: string
      record: ScalarFieldRecord
    }> = []
    const resolvedWithoutReplay: Array<{
      groupId: string
      fieldKey: string
      record: ScalarFieldRecord
    }> = []

    for (const [groupId, group] of Object.entries(draftState.settingsGroups)) {
      const pending = group.pendingApplyFields
      if (!pending || Object.keys(pending).length === 0) continue
      for (const [fieldKey, pendingRec] of Object.entries(pending)) {
        if (pendingRec.deleted) {
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
          continue
        }
        const hasLocal = Object.hasOwn(exportedLocal.settings, fieldKey)
        const localChecksum = hasLocal
          ? computeSyncChecksum(exportedLocal.settings[fieldKey])
          : null
        const pendingChecksum = computeSyncChecksum(pendingRec.value)
        const appliedRec = group.fields[fieldKey]
        const appliedChecksum =
          appliedRec && !appliedRec.deleted ? computeSyncChecksum(appliedRec.value) : null

        if (localChecksum === pendingChecksum) {
          // Local adapter already holds the pending remote winner (e.g. crash between apply and save).
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
        } else if (localChecksum === appliedChecksum) {
          // Local adapter still holds the unedited applied baseline -> replay the remote winner
          // before reconciliation so it is never mistaken for a fresh local edit.
          replaySettings[fieldKey] = structuredClone(pendingRec.value)
          replayTargets.push({ groupId, fieldKey, record: pendingRec })
        } else {
          // User genuinely edited the setting after the failed apply -> advance baseline and
          // lamport to the pending remote winner so reconciliation mints a newer user edit.
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
        }
      }
    }

    if (replayTargets.length === 0 && resolvedWithoutReplay.length === 0) {
      return { rawLocal, exportedLocal }
    }

    if (replayTargets.length > 0) {
      if (this.disposed) return { rawLocal, exportedLocal }
      await this.options.adapter.applyRemoteChanges({
        settings: replaySettings,
        upserts: [],
        deletes: [],
=======

    const replaySettings: Record<string, unknown> = {}
    const replayTargets: Array<{
      groupId: string
      fieldKey: string
      record: ScalarFieldRecord
    }> = []
    const resolvedWithoutReplay: Array<{
      groupId: string
      fieldKey: string
      record: ScalarFieldRecord
    }> = []

    for (const [groupId, group] of Object.entries(draftState.settingsGroups)) {
      const pending = group.pendingApplyFields
      if (!pending || Object.keys(pending).length === 0) continue
      for (const [fieldKey, pendingRec] of Object.entries(pending)) {
        if (pendingRec.deleted) {
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
          continue
        }
        const appliedRec = group.fields[fieldKey]
        // Never set here is no edit: only clearing a value that was applied is one.
        const hasLocal =
          Object.hasOwn(exportedLocal.settings, fieldKey) &&
          (appliedRec !== undefined ||
            !isClearedSetting(fieldKey, exportedLocal.settings[fieldKey]))
        const localChecksum = hasLocal
          ? computeSyncChecksum(exportedLocal.settings[fieldKey])
          : null
        const pendingChecksum = computeSyncChecksum(pendingRec.value)
        const appliedChecksum =
          appliedRec && !appliedRec.deleted ? computeSyncChecksum(appliedRec.value) : null

        if (localChecksum === pendingChecksum) {
          // Local adapter already holds the pending remote winner (e.g. crash between apply and save).
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
        } else if (localChecksum === appliedChecksum) {
          // Local adapter still holds the unedited applied baseline -> replay the remote winner
          // before reconciliation so it is never mistaken for a fresh local edit.
          replaySettings[fieldKey] = settingToApply(group, fieldKey, pendingRec.value)
          replayTargets.push({ groupId, fieldKey, record: pendingRec })
        } else {
          // User genuinely edited the setting after the failed apply -> advance baseline and
          // lamport to the pending remote winner so reconciliation mints a newer user edit.
          resolvedWithoutReplay.push({ groupId, fieldKey, record: pendingRec })
        }
      }
    }

    if (replayTargets.length === 0 && resolvedWithoutReplay.length === 0) {
      return { rawLocal, exportedLocal }
    }

    if (replayTargets.length > 0) {
      if (this.disposed) return { rawLocal, exportedLocal }
      await this.options.adapter.applyRemoteChanges({
        settings: replaySettings,
        upserts: [],
        deletes: [],
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      })
    }
<<<<<<< HEAD
    for (const scope of local.unwrittenScopes) {
      const part = HOST_SCOPES[scope]
      if (!part || !this.enabledDomains.has(part.domain)) continue
      if (part.optional && !this.optionalDomains[part.optional]) continue
      const { domain } = part
      round.issues.set(`unwritten\0${domain}`, {
        domain,
        itemId: '',
        title: '',
        reason: 'write_failed',
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    const commitResolved = (targetState: PersistedSyncState): void => {
      for (const item of [...resolvedWithoutReplay, ...replayTargets]) {
        const group = targetState.settingsGroups[item.groupId]
        if (!group) continue
        group.fields[item.fieldKey] = structuredClone(item.record)
        targetState.lamport = Math.max(targetState.lamport, item.record.lamport)
        if (group.pendingApplyFields) {
          delete group.pendingApplyFields[item.fieldKey]
          if (Object.keys(group.pendingApplyFields).length === 0) {
            delete group.pendingApplyFields
          }
        }
      }
    }

    // Commit recovered baselines to both draft and persisted state immediately so a later network
    // error during pull cannot re-replay an already-applied value over a subsequent user edit.
    commitResolved(draftState)
    commitResolved(this.state)
    await this.saveState(masterKey)

    if (replayTargets.length > 0 && !this.disposed) {
      const refreshedRaw = await this.options.adapter.readLocalInput()
      return {
        rawLocal: refreshedRaw,
        exportedLocal: exportPortableWorkspace(refreshedRaw, this.providerOptions),
      }
    }
    return { rawLocal, exportedLocal }
  }

  private async applyPendingSettingsGroup(groupId: string, masterKey: Uint8Array): Promise<void> {
    const group = this.state.settingsGroups[groupId]
    const pending = group?.pendingApplyFields
    if (!group || !pending) return

    const entries = Object.entries(pending)
    const settingsToApply: Record<string, unknown> = {}
    for (const [fieldKey, rec] of entries) {
      if (!rec.deleted) {
        settingsToApply[fieldKey] = structuredClone(rec.value)
      }
    }

    if (Object.keys(settingsToApply).length > 0) {
      await this.options.adapter.applyRemoteChanges({
        settings: settingsToApply,
        upserts: [],
        deletes: [],
=======

    const commitResolved = (targetState: PersistedSyncState): void => {
      for (const item of [...resolvedWithoutReplay, ...replayTargets]) {
        const group = targetState.settingsGroups[item.groupId]
        if (!group) continue
        group.fields[item.fieldKey] = structuredClone(item.record)
        if (ITEM_MERGED_SETTINGS.has(item.fieldKey)) {
          group.syncedItems = { ...group.syncedItems, [item.fieldKey]: itemIdsOf(item.record) }
        }
        targetState.lamport = Math.max(targetState.lamport, item.record.lamport)
        if (group.pendingApplyFields) {
          delete group.pendingApplyFields[item.fieldKey]
          if (Object.keys(group.pendingApplyFields).length === 0) {
            delete group.pendingApplyFields
          }
        }
      }
    }

    // Commit recovered baselines to both draft and persisted state immediately so a later network
    // error during pull cannot re-replay an already-applied value over a subsequent user edit.
    commitResolved(draftState)
    commitResolved(this.state)
    await this.saveState(masterKey)

    if (replayTargets.length > 0 && !this.disposed) {
      const refreshedRaw = await this.options.adapter.readLocalInput()
      return {
        rawLocal: refreshedRaw,
        exportedLocal: exportPortableWorkspace(refreshedRaw, this.providerOptions),
      }
    }
    return { rawLocal, exportedLocal }
  }

  private async applyPendingSettingsGroup(groupId: string, masterKey: Uint8Array): Promise<void> {
    const group = this.state.settingsGroups[groupId]
    const pending = group?.pendingApplyFields
    if (!group || !pending) return

    const entries = Object.entries(pending)
    const settingsToApply: Record<string, unknown> = {}
    for (const [fieldKey, rec] of entries) {
      if (!rec.deleted) {
        settingsToApply[fieldKey] = settingToApply(group, fieldKey, rec.value)
      }
    }

    if (Object.keys(settingsToApply).length > 0) {
      await this.options.adapter.applyRemoteChanges({
        settings: settingsToApply,
        upserts: [],
        deletes: [],
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      })
    }
<<<<<<< HEAD
    this.state.issues = [...round.issues.values()]
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

    for (const [fieldKey, rec] of entries) {
      group.fields[fieldKey] = structuredClone(rec)
    }
    delete group.pendingApplyFields
    await this.saveState(masterKey)
=======

    for (const [fieldKey, rec] of entries) {
      group.fields[fieldKey] = structuredClone(rec)
    }
    group.syncedItems = settingItemIds(group.fields)
    delete group.pendingApplyFields
    await this.saveState(masterKey)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
  }

  private openConflictNotices(state: PersistedSyncState): Map<string, ConflictNotice> {
    const sourceDeviceId = this.options.deviceId
    const open = new Map<string, ConflictNotice>()
    for (const conflict of state.conflicts) {
      const targetDeviceId = conflict.remoteDeviceId
      if (
        typeof targetDeviceId !== 'string' ||
        !targetDeviceId.trim() ||
        targetDeviceId === 'remote' ||
        targetDeviceId === sourceDeviceId
      )
        continue
      if (conflict.resolved && open.size === 0) continue
      const groupId = noticeGroupId(sourceDeviceId, targetDeviceId)
      const id = computeSyncChecksum([conflict.id, targetDeviceId])
      // Keep a newer delivered ID while earlier conflicts are open, so settling one
      // does not make an older alert unread again. Never revive a withdrawn notice.
      if (
        conflict.resolved &&
        (!open.has(groupId) || state.noticeGroups[groupId]?.notice.id !== id)
      )
        continue
      open.set(groupId, { id, sourceDeviceId, targetDeviceId })
    }
    return open
  }

  /**
   * Uploads what changed here: deletions first, since they free space, then settings and items.
   * Returns a result only when the round has to stop.
   */
  private async pushChanges(round: SyncRound, local: LocalRead): Promise<SyncRunResult | null> {
    const { state } = round
    const deletions: PersistedItemState[] = []
    const uploads: PersistedItemState[] = []
    for (const [key, entry] of Object.entries(state.items)) {
      const { domain, itemId, value, deleted } = entry.record
      if (!entry.pendingUpload || entry.conflictHold || domain === 'settings') continue
      if (entry.pendingApply || this.hasUnresolvedConflict(domain, itemId, state)) continue
      if (!this.isItemEnabled(domain, itemId, value) || local.gaps.has(domain, itemId)) continue
      if (deleted && entry.etag === null) delete state.items[key]
      else (deleted ? deletions : uploads).push(entry)
    }

    // A key goes after the addresses it was given for, and only if they were taken.
    const keysLast = (a: PersistedItemState, b: PersistedItemState): number =>
      Number(a.record.domain === 'secrets') - Number(b.record.domain === 'secrets')
    deletions.sort(keysLast)
    uploads.sort(keysLast)

    for (const entry of deletions) {
      if (!this.canUploadDeletion(entry.record.domain, entry.record.itemId)) continue
      if (this.isKeyAhead(round, local, entry)) continue
      this.checkLive()
      const stopped = await this.pushDeletion(round, entry, entry.record)
      if (stopped) return stopped
    }

<<<<<<< HEAD
    const notices = this.openConflictNotices(state)
    const unreadable = new Set(
      state.remoteIssues
        .filter(({ domain, remoteItemId }) => isConflictNoticeGroup(domain, remoteItemId))
        .map(({ remoteItemId }) => remoteItemId),
    )
    for (const [groupId, entry] of Object.entries(state.noticeGroups)) {
      if (
        entry.notice.sourceDeviceId !== this.options.deviceId ||
        notices.has(groupId) ||
        unreadable.has(groupId)
      )
        continue
      this.checkLive()
      if (entry.etag) {
        const stopped = await this.pushDeletion(round, entry, {
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
      const putRes = await this.options.backend.put({
        domain: 'settings',
        itemId: wireGroupId,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        vaultGeneration: this.state.vaultGeneration,
        ciphertext: encrypted.ciphertext,
        ...(useIfMatch && workingGroup.etag
          ? { ifMatch: workingGroup.etag }
          : { ifNoneMatch: '*' }),
        deviceId: this.options.deviceId,
      })

      if (putRes.ok) {
        const nextAppliedFields: ScalarFieldMap = structuredClone(group.fields)
        const pendingApplyFields: ScalarFieldMap = {}
        for (const [fieldKey, mergedRec] of Object.entries(workingGroup.fields)) {
          const appliedRec = group.fields[fieldKey]
          if (mergedRec.deleted) {
            nextAppliedFields[fieldKey] = structuredClone(mergedRec)
            continue
          }
          const alreadyMatchesApplied = Boolean(
            appliedRec &&
            !appliedRec.deleted &&
            computeSyncChecksum(appliedRec.value) === computeSyncChecksum(mergedRec.value),
          )
          if (alreadyMatchesApplied) {
            nextAppliedFields[fieldKey] = structuredClone(mergedRec)
          } else {
            pendingApplyFields[fieldKey] = structuredClone(mergedRec)
          }
        }

        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        group.etag = putRes.etag
        group.revision = putRes.revision
        group.remoteItemId = wireGroupId
        delete group.pendingUpload
        group.fields = nextAppliedFields
        if (Object.keys(pendingApplyFields).length > 0) {
          group.pendingApplyFields = pendingApplyFields
        } else {
          delete group.pendingApplyFields
        }
        if (putRes.usedBytes !== undefined) this.state.usedBytes = putRes.usedBytes
        return {
          status: 'pushed',
          pendingApplyFields,
          peerEntry: {
            domain: 'settings',
            itemId: wireGroupId,
            revision: putRes.revision,
            deleted: false,
            etag: putRes.etag,
            schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
            ciphertext: encrypted.ciphertext,
            updatedAt: putRes.updatedAt,
          },
        }
      }

      if (putRes.reason === 'pro_required') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'pro_required' }
      }
      if (putRes.reason === 'vault_generation_mismatch') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'generation_mismatch', serverGeneration: putRes.serverGeneration }
      }
      if (putRes.reason === 'quota_exceeded') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        group.pendingUpload = true
        return this.applyQuotaExceededResult(`settings/${groupId}`, putRes)
      }
      if (putRes.reason === 'etag_mismatch') {
        const latest = await this.options.backend.get('settings', wireGroupId)
        if (!latest || latest.deleted) {
          workingGroup.etag = null
          workingGroup.remoteItemId = undefined
          continue
        }
        const remotePayload = decryptSyncJson<SyncedSettingsGroupPayload>({
          masterKey,
          accountId: this.options.accountId,
=======
      const putRes = await this.options.backend.put({
        domain: 'settings',
        itemId: wireGroupId,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        vaultGeneration: this.state.vaultGeneration,
        ciphertext: encrypted.ciphertext,
        ...(useIfMatch && workingGroup.etag
          ? { ifMatch: workingGroup.etag }
          : { ifNoneMatch: '*' }),
        deviceId: this.options.deviceId,
      })

      if (putRes.ok) {
        const nextAppliedFields: ScalarFieldMap = structuredClone(group.fields)
        const previousSyncedItems = group.syncedItems
        const pendingApplyFields: ScalarFieldMap = {}
        for (const [fieldKey, mergedRec] of Object.entries(workingGroup.fields)) {
          const appliedRec = group.fields[fieldKey]
          if (mergedRec.deleted) {
            nextAppliedFields[fieldKey] = structuredClone(mergedRec)
            continue
          }
          const alreadyMatchesApplied = appliedRec
            ? !appliedRec.deleted &&
              computeSyncChecksum(appliedRec.value) === computeSyncChecksum(mergedRec.value)
            : isClearedSetting(fieldKey, mergedRec.value)
          if (alreadyMatchesApplied) {
            nextAppliedFields[fieldKey] = structuredClone(mergedRec)
          } else {
            pendingApplyFields[fieldKey] = structuredClone(mergedRec)
          }
        }

        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        group.etag = putRes.etag
        group.revision = putRes.revision
        group.remoteItemId = wireGroupId
        delete group.pendingUpload
        // One still to be applied keeps the ids from before, which tell what to clear then.
        group.syncedItems = settingItemIds(nextAppliedFields)
        for (const key of Object.keys(pendingApplyFields)) {
          const before = previousSyncedItems?.[key]
          if (before) group.syncedItems[key] = before
          else delete group.syncedItems[key]
        }
        group.fields = nextAppliedFields
        if (Object.keys(pendingApplyFields).length > 0) {
          group.pendingApplyFields = pendingApplyFields
        } else {
          delete group.pendingApplyFields
        }
        if (putRes.usedBytes !== undefined) this.state.usedBytes = putRes.usedBytes
        return {
          status: 'pushed',
          pendingApplyFields,
          peerEntry: {
            domain: 'settings',
            itemId: wireGroupId,
            revision: putRes.revision,
            deleted: false,
            etag: putRes.etag,
            schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
            ciphertext: encrypted.ciphertext,
            updatedAt: putRes.updatedAt,
          },
        }
      }

      if (putRes.reason === 'pro_required') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'pro_required' }
      }
      if (putRes.reason === 'vault_generation_mismatch') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'generation_mismatch', serverGeneration: putRes.serverGeneration }
      }
      if (putRes.reason === 'quota_exceeded') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        group.pendingUpload = true
        return this.applyQuotaExceededResult(`settings/${groupId}`, putRes)
      }
      if (putRes.reason === 'etag_mismatch') {
        const latest = await this.options.backend.get('settings', wireGroupId)
        if (!latest || latest.deleted) {
          workingGroup.etag = null
          workingGroup.remoteItemId = undefined
          continue
        }
        const remotePayload = decryptSyncJson<SyncedSettingsGroupPayload>({
          masterKey,
          accountId: this.options.accountId,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          domain: 'settings',
          itemId: groupId,
        })
        if (stopped) return stopped
      }
      if (!entry.etag) delete state.noticeGroups[groupId]
    }

    const limits: UploadLimits = { all: null, added: null }
    if (this.enabledDomains.has('settings')) {
      for (const [groupId, group] of Object.entries(state.settingsGroups)) {
        if (
<<<<<<< HEAD
          !group.pendingUpload ||
          round.deferredSettings.has(groupId) ||
          isConflictNoticeGroup('settings', groupId)
        )
          continue
        this.checkLive()
        const stopped = await this.upload(round, limits, {
          domain: 'settings',
          itemId: groupId,
          entry: group,
          payload: () => ({ kind: 'settings_group', groupId, fields: group.fields }),
          isSame: (remote) =>
            computeSyncChecksum((remote as SyncedSettingsGroupPayload).fields) ===
            computeSyncChecksum(group.fields),
          landed: () => undefined,
        })
        if (stopped) return stopped
      }
    }
    // Address-only edits must still travel when key sync is off or the key is held.
    const providersWithKeys = new Set<string>()
    for (const { record } of uploads) {
      if (record.domain !== 'secrets' || record.value === null) continue
      const pair = providerPairOf(record.domain, record.itemId)
      if (pair && !this.isKeyHeld(local, record.domain, record.itemId)) {
        providersWithKeys.add(pair.provider.itemId)
      }
    }
    for (const entry of uploads) {
      const { domain, itemId } = entry.record
      // A create is conditional on the cloud having no copy to replace.
      if (domain === 'optional' && entry.etag === null) delete state.legacyProviderHeaders?.[itemId]
      // 0.2.1 replaces the entire header map, even on a rename. Keep a genuine edit
      // pending until a clean revision arrives rather than copy a secret or delete a row.
      if (
        domain === 'optional' &&
        (state.legacyProviderHeaders?.[itemId] || omitLegacyHeaders(entry.record.value))
      ) {
        this.addIssue(round, domain, itemId, 'legacy_provider_headers')
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          payloadGroupId !== null &&
          payloadGroupId !== groupId &&
          payloadGroupId !== wireGroupId &&
          encodeSyncItemId(payloadGroupId) !== wireGroupId
        ) {
          return { status: 'skipped' }
        }
        const merged = mergeScalarFields(workingGroup.fields, remotePayload.fields, workingLamport)
        workingLamport = Math.max(workingLamport, merged.nextLamport)
        workingGroup.fields = merged.merged
        workingGroup.etag = latest.etag
        workingGroup.revision = latest.revision
        workingGroup.remoteItemId = wireGroupId
=======
          payloadGroupId !== null &&
          payloadGroupId !== groupId &&
          payloadGroupId !== wireGroupId &&
          encodeSyncItemId(payloadGroupId) !== wireGroupId
        ) {
          return { status: 'skipped' }
        }
        const merged = mergeScalarFields(
          this.withUnsyncedSettingsKept(
            group,
            workingGroup.fields,
            remotePayload.fields,
            workingLamport,
          ),
          remotePayload.fields,
          workingLamport,
        )
        workingLamport = Math.max(workingLamport, merged.nextLamport)
        workingGroup.fields = merged.merged
        workingGroup.etag = latest.etag
        workingGroup.revision = latest.revision
        workingGroup.remoteItemId = wireGroupId
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        continue
      }
      if (domain === 'secrets' && entry.record.value === null) continue
      if (this.isKeyAhead(round, local, entry)) continue
      const { models, presetOrigins } = local.providers.get(itemId) ?? {}
      this.checkLive()
      const stopped = await this.upload(round, limits, {
        domain,
        itemId,
        entry,
        payload: () => ({
          kind: 'collection_item',
          itemId,
          value: entry.record.value,
          lamport: entry.record.lamport,
          updatedAt: entry.record.updatedAt,
          deviceId: this.options.deviceId,
          baseChecksum: entry.record.baseChecksum,
          ...(domain === 'optional' && providersWithKeys.has(itemId) ? { keyFollows: true } : {}),
          ...(entry.keyOrigins ? { keyOrigins: entry.keyOrigins } : {}),
          ...(models ? { editedModels: [...models.edited] } : {}),
          ...(presetOrigins ? { presetOrigins } : {}),
        }),
        isSame: (remote) =>
          computeSyncChecksum((remote as SyncedCollectionItemPayload).value) ===
            entry.record.checksum &&
          (entry.keyOrigins ?? []).every((origin) =>
            besideItem(remote as object).keyOrigins?.includes(origin),
          ),
        landed: () => {
          entry.record.baseChecksum = entry.record.checksum
          delete entry.preferenceBase
        },
      })
      if (stopped) return stopped
    }
    for (const [groupId, notice] of notices) {
      const known = state.noticeGroups[groupId]
      if (unreadable.has(groupId) || (known?.notice.id === notice.id && !known.pendingUpload))
        continue
      this.checkLive()
      const entry = { etag: known?.etag ?? null, revision: known?.revision ?? 0 }
      const stopped = await this.upload(round, limits, {
        domain: 'settings',
        itemId: groupId,
        entry,
        payload: () => ({ kind: 'settings_group', groupId, fields: {}, conflictNotice: notice }),
        isSame: (remote) =>
          readConflictNotice(groupId, remote as SyncedSettingsGroupPayload)?.id === notice.id,
        landed: () => {
          state.noticeGroups[groupId] = { ...entry, notice }
        },
      })
      if (stopped) return stopped
    }
    return null
  }

  /** Whether a change of a key has to wait for what the cloud or this computer has of its provider. */
  private isKeyAhead({ state }: SyncRound, local: LocalRead, entry: PersistedItemState): boolean {
    const { domain, itemId, deleted } = entry.record
    const pair = domain === 'secrets' ? providerPairOf(domain, itemId) : null
    if (!pair) return false
    const { provider } = pair
    if (local.gaps.has(provider.domain, provider.itemId)) return true
    if (!deleted && this.isKeyHeld(local, domain as CollectionDomain, itemId)) return true
    if (!this.isItemEnabled(provider.domain, provider.itemId)) return false
    const address = state.items[itemKey(provider.domain, provider.itemId)]
    // Removing a key cannot send it to a different address. A rename waiting on an
    // old header map must not prevent revocation.
    const clearWhileWaiting =
      deleted && !address?.record.deleted && state.legacyProviderHeaders?.[provider.itemId]
    return (
      (address?.pendingUpload === true && !clearWhileWaiting) ||
      address?.conflictHold === true ||
      this.hasUnresolvedConflict(provider.domain, provider.itemId, state)
    )
  }

  /** The write lost to a newer one: the next round, right after this, takes that one first. */
  private rerunFrom(round: SyncRound, revision: number): void {
    round.rerun = 'write'
    round.state.cursor = Math.min(round.state.cursor, Math.max(0, revision - 1))
  }

  private async pushDeletion(
    round: SyncRound,
    entry: UploadItem['entry'],
    { domain, itemId }: Pick<UploadItem, 'domain' | 'itemId'>,
  ): Promise<SyncRunResult | null> {
    const { state } = round
    const wireItemId = entry.remoteItemId ?? encodeSyncItemId(itemId)
    const finish = (revision: number): void => {
      if (domain === 'optional') delete state.legacyProviderHeaders?.[itemId]
      entry.etag = null
      entry.revision = revision
      delete entry.remoteItemId
      delete entry.pendingUpload
    }
    if (this.isStopped()) return this.disabledSyncResult()
    let result: SyncDeleteResult
    try {
      result = await this.backend.delete({
        domain,
        itemId: wireItemId,
        vaultGeneration: state.vaultGeneration,
        ifMatch: entry.etag!,
        ...(this.writeKeyId ? { keyId: this.writeKeyId } : {}),
        canWrite: () => !this.isStopped(),
        ...(this.writeAbort ? { signal: this.writeAbort.signal } : {}),
      })
    } catch (error) {
      if (error instanceof SyncBackendError && error.code === 'aborted' && this.isStopped()) {
        return this.disabledSyncResult()
      }
      throw error
    }
    if (result.ok) {
      finish(result.revision)
      if (result.usedBytes !== undefined) state.usedBytes = result.usedBytes
      this.clearRemoteIssue(state, domain, wireItemId)
      if (!isConflictNoticeGroup(domain, itemId)) round.deleted += 1
      round.peerChanges.push({
        domain,
        itemId: wireItemId,
        revision: result.revision,
        deleted: true,
        updatedAt: result.updatedAt,
      })
      return null
    }
    switch (result.reason) {
      case 'pro_required':
        return this.proRequired(round)
      case 'vault_generation_mismatch':
        return this.generationMismatch(round, result.serverGeneration)
      case 'key_mismatch':
        return this.keyMismatch(round)
      case 'not_found':
        finish(entry.revision)
        return null
      case 'invalid_request':
        this.addIssue(round, domain, itemId, 'invalid')
        return null
      case 'etag_mismatch': {
        const latest = await this.fetchRemote(domain, wireItemId)
        if (latest === null || (latest !== 'blob_missing' && latest.deleted)) {
          finish(latest?.revision ?? entry.revision)
        } else if (latest !== 'blob_missing') {
          this.rerunFrom(round, latest.revision)
        }
        return null
      }
    }
  }

  private async upload(
    round: SyncRound,
    limits: UploadLimits,
    item: UploadItem,
  ): Promise<SyncRunResult | null> {
    const { state } = round
    const { domain, itemId, entry } = item
    const wireItemId = encodeSyncItemId(itemId)
    for (let attempt = 0; attempt < 2; attempt++) {
      const isNew = entry.etag === null
      const limit = limits.all ?? (isNew ? limits.added : null)
      if (limit) {
        this.addIssue(round, domain, itemId, limit)
        return null
      }
      const payload = item.payload()
      try {
        if (domain === 'secrets') {
          assertSafeSecretsVaultItem((payload as SyncedCollectionItemPayload).value)
        } else {
          assertNoSensitiveLeak(payload)
        }
      } catch {
        this.addIssue(round, domain, itemId, 'invalid')
        return null
      }
      const encrypted = encryptSyncJson({
        masterKey: round.masterKey,
        accountId: this.options.accountId,
        domain,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        itemId: wireItemId,
        vaultGeneration: state.vaultGeneration,
        payload,
      })
<<<<<<< HEAD
      const trackedRemoteId = entry.remoteItemId ?? itemId
      const ifMatch = entry.etag !== null && trackedRemoteId === wireItemId ? entry.etag : null
      if (this.isStopped()) return this.disabledSyncResult()
      let result: SyncPutResult
      try {
        result = await this.backend.put({
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)

      const putRes = await this.options.backend.put({
        domain,
        itemId: wireItemId,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        vaultGeneration: this.state.vaultGeneration,
        ciphertext: encrypted.ciphertext,
        ...(useIfMatch && workingEntry.etag
          ? { ifMatch: workingEntry.etag }
          : { ifNoneMatch: '*' }),
        deviceId: this.options.deviceId,
      })

      if (putRes.ok) {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        workingEntry.etag = putRes.etag
        workingEntry.revision = putRes.revision
        workingEntry.remoteItemId = wireItemId
        workingEntry.record.baseChecksum = workingEntry.record.checksum
        delete workingEntry.pendingUpload
        this.state.items[key] = workingEntry
        if (putRes.usedBytes !== undefined) this.state.usedBytes = putRes.usedBytes
        return {
          status: 'pushed',
          peerEntry: {
            domain,
            itemId: wireItemId,
            revision: putRes.revision,
            deleted: false,
            etag: putRes.etag,
            schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
            ciphertext: encrypted.ciphertext,
            updatedAt: putRes.updatedAt,
          },
        }
      }

      if (putRes.reason === 'pro_required') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'pro_required' }
      }
      if (putRes.reason === 'vault_generation_mismatch') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'generation_mismatch', serverGeneration: putRes.serverGeneration }
      }
      if (putRes.reason === 'quota_exceeded') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        initialEntry.pendingUpload = true
        return this.applyQuotaExceededResult(`${domain}/${itemId}`, putRes)
      }
      if (putRes.reason === 'etag_mismatch') {
        // 412 optimistic lock conflict: route remote data through the same validation,
        // sanitization, executable gate, and pre-sync backup pipeline as pull.
        const latest = await this.options.backend.get(domain, wireItemId)
        if (!latest || latest.deleted) {
          workingEntry.etag = null
          workingEntry.remoteItemId = undefined
          continue
        }
        const remotePayload = decryptSyncJson<SyncedCollectionItemPayload>({
          masterKey,
          accountId: this.options.accountId,
=======

      const putRes = await this.options.backend.put({
        domain,
        itemId: wireItemId,
        schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
        vaultGeneration: this.state.vaultGeneration,
        ciphertext: encrypted.ciphertext,
        ...(useIfMatch && workingEntry.etag
          ? { ifMatch: workingEntry.etag }
          : { ifNoneMatch: '*' }),
        deviceId: this.options.deviceId,
      })

      if (putRes.ok) {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        workingEntry.etag = putRes.etag
        workingEntry.revision = putRes.revision
        workingEntry.remoteItemId = wireItemId
        workingEntry.record.baseChecksum = workingEntry.record.checksum
        delete workingEntry.pendingUpload
        this.state.items[key] = workingEntry
        if (putRes.usedBytes !== undefined) this.state.usedBytes = putRes.usedBytes
        return {
          status: 'pushed',
          peerEntry: {
            domain,
            itemId: wireItemId,
            revision: putRes.revision,
            deleted: false,
            etag: putRes.etag,
            schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
            ciphertext: encrypted.ciphertext,
            updatedAt: putRes.updatedAt,
          },
        }
      }

      if (putRes.reason === 'pro_required') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'pro_required' }
      }
      if (putRes.reason === 'vault_generation_mismatch') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        return { status: 'generation_mismatch', serverGeneration: putRes.serverGeneration }
      }
      if (putRes.reason === 'quota_exceeded') {
        this.state.lamport = Math.max(this.state.lamport, workingLamport)
        initialEntry.pendingUpload = true
        return this.applyQuotaExceededResult(`${domain}/${itemId}`, putRes)
      }
      if (putRes.reason === 'etag_mismatch') {
        // 412 optimistic lock conflict: route remote data through the same validation,
        // sanitization, executable gate, and pre-sync backup pipeline as pull.
        const latest = await this.options.backend.get(domain, wireItemId)
        if (latest?.deleted) {
          const handled = await this.meetRemoteDeletion(key, workingEntry, latest, now)
          if (handled) return handled
        }
        if (!latest || latest.deleted) {
          workingEntry.etag = null
          workingEntry.remoteItemId = undefined
          continue
        }
        if (
          domain === 'optional' &&
          itemId.startsWith(MODEL_PROVIDER_PREFIX) &&
          isNeverSynced(workingEntry) &&
          this.options.adapter.moveModelProvider
        ) {
          // Another provider just took this id. The next pull moves the local one aside.
          initialEntry.pendingUpload = true
          this.state.cursor = 0
          return { status: 'skipped' }
        }
        const remotePayload = decryptSyncJson<SyncedCollectionItemPayload>({
          masterKey,
          accountId: this.options.accountId,
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          domain,
          itemId: wireItemId,
          schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
          vaultGeneration: state.vaultGeneration,
          ciphertext: encrypted.ciphertext,
          ...(ifMatch ? { ifMatch } : { ifNoneMatch: '*' }),
          deviceId: this.options.deviceId,
          ...(this.writeKeyId ? { keyId: this.writeKeyId } : {}),
          canWrite: () => !this.isStopped(),
          ...(this.writeAbort ? { signal: this.writeAbort.signal } : {}),
        })
      } catch (error) {
        if (error instanceof SyncBackendError && error.code === 'aborted' && this.isStopped()) {
          return this.disabledSyncResult()
        }
        throw error
      }
      if (result.ok) {
        entry.etag = result.etag
        entry.revision = result.revision
        entry.remoteItemId = wireItemId
        delete entry.pendingUpload
        item.landed()
        state.keyConfirmed = true
        if (result.usedBytes !== undefined) state.usedBytes = result.usedBytes
        this.clearRemoteIssue(state, domain, wireItemId)
        if (!isConflictNoticeGroup(domain, itemId)) round.pushed += 1
        round.peerChanges.push({
          domain,
          itemId: wireItemId,
          revision: result.revision,
          deleted: false,
          etag: result.etag,
          schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
          ciphertext: encrypted.ciphertext,
          updatedAt: result.updatedAt,
        })
<<<<<<< HEAD
        return null
      }
      switch (result.reason) {
        case 'pro_required':
          return this.proRequired(round)
        case 'vault_generation_mismatch':
          return this.generationMismatch(round, result.serverGeneration)
        case 'key_mismatch':
          return this.keyMismatch(round)
        case 'quota_exceeded':
          if (typeof result.usedBytes === 'number' && result.usedBytes >= 0)
            state.usedBytes = result.usedBytes
          if (typeof result.quotaBytes === 'number' && result.quotaBytes >= 0)
            state.quotaBytes = result.quotaBytes
          limits.all = 'quota'
          break
        case 'store_full':
          limits.all = 'store_full'
          break
        case 'item_limit':
          limits.added = 'item_limit'
          if (!isNew) limits.all = 'item_limit'
          break
        case 'item_too_large':
          this.addIssue(round, domain, itemId, 'too_large')
          return null
        case 'invalid_request':
          this.addIssue(round, domain, itemId, 'invalid')
          return null
        case 'etag_mismatch':
          if (!(await this.settleUploadMismatch(round, item, wireItemId, result.currentEtag))) {
            return null
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
        workingLamport = Math.max(workingLamport, remoteRecord.lamport)
        const merged = mergeCollectionItem(workingEntry.record, remoteRecord, { now })
        if (merged.conflict) {
          this.state.lamport = Math.max(this.state.lamport, workingLamport)
          workingEntry.etag = latest.etag
          workingEntry.revision = latest.revision
          workingEntry.remoteItemId = wireItemId
          workingEntry.record = merged.record
          delete workingEntry.pendingUpload
          workingEntry.conflictHold = true
          this.state.items[key] = workingEntry
          this.state.conflicts.push(merged.conflict)
          return { status: 'conflict', conflict: merged.conflict }
        }
        if (merged.winner === 'remote') {
          const contentChanged =
            workingEntry.gated === true ||
            workingEntry.pendingApply !== undefined ||
            workingEntry.record.deleted ||
            workingEntry.record.checksum !== merged.record.checksum
          const gateAllowed = await this.evaluateIncomingExecutableGate({
            domain,
            itemId,
            value: sanitizedRemoteValue,
            sourceDeviceId: remotePayload.deviceId,
            record: merged.record,
            state: this.state,
          })
          if (!gateAllowed) {
            this.state.lamport = Math.max(this.state.lamport, workingLamport)
            workingEntry.etag = latest.etag
            workingEntry.revision = latest.revision
            workingEntry.remoteItemId = wireItemId
            workingEntry.gated = true
            delete workingEntry.pendingUpload
            this.state.items[key] = workingEntry
            return { status: 'skipped' }
          }
          let backupCreated: SyncBackupSnapshot | null = null
          if (contentChanged) {
            if (domain !== 'secrets') {
              if (this.disposed) return { status: 'skipped' }
              const rawBefore = await this.options.adapter.readLocalInput()
              const snapshotBefore = exportPortableWorkspace(rawBefore, {
                ...this.providerOptions,
                enabledDomains: [...new Set([...this.enabledDomains, domain])].filter(
                  (d) => d !== 'secrets',
                ),
              })
              backupCreated = await this.backupStore.createBackup({
                reason: 'pre-sync-apply',
                domains: [domain],
                optionalDomains: { ...this.optionalDomains },
                itemCount: 1,
                state: this.sanitizeBackupState(snapshotBefore),
                now,
              })
            }
            if (this.disposed) return { status: 'skipped' }
          }
          this.state.lamport = Math.max(this.state.lamport, workingLamport)
          workingEntry.etag = latest.etag
          workingEntry.revision = latest.revision
          workingEntry.remoteItemId = wireItemId
          workingEntry.gated = false
          delete workingEntry.pendingUpload
          workingEntry.record = merged.record
          this.state.items[key] = workingEntry
          if (contentChanged) {
            workingEntry.pendingApply = 'failed'
            const remoteUpserts: SyncApplyBatch['upserts'] = [
              { domain, itemId, value: structuredClone(sanitizedRemoteValue) },
            ]
            const applyResult = await this.options.adapter.applyRemoteChanges({
              settings: {},
              upserts: remoteUpserts,
              deletes: [],
            })
            this.recordApplyOutcomes(remoteUpserts, applyResult)
=======
        workingLamport = Math.max(workingLamport, remoteRecord.lamport)
        const merged = mergeCollectionItem(workingEntry.record, remoteRecord, { now })
        if (merged.conflict) {
          this.state.lamport = Math.max(this.state.lamport, workingLamport)
          workingEntry.etag = latest.etag
          workingEntry.revision = latest.revision
          workingEntry.remoteItemId = wireItemId
          workingEntry.record = merged.record
          delete workingEntry.pendingUpload
          workingEntry.conflictHold = true
          this.state.items[key] = workingEntry
          this.state.conflicts.push(merged.conflict)
          return { status: 'conflict', conflict: merged.conflict }
        }
        if (merged.winner === 'remote') {
          const contentChanged =
            workingEntry.gated === true ||
            workingEntry.pendingApply !== undefined ||
            workingEntry.record.deleted ||
            workingEntry.record.checksum !== merged.record.checksum
          const gateAllowed = await this.evaluateIncomingExecutableGate({
            domain,
            itemId,
            value: sanitizedRemoteValue,
            sourceDeviceId: remotePayload.deviceId,
            record: merged.record,
            state: this.state,
          })
          if (!gateAllowed) {
            this.state.lamport = Math.max(this.state.lamport, workingLamport)
            workingEntry.etag = latest.etag
            workingEntry.revision = latest.revision
            workingEntry.remoteItemId = wireItemId
            workingEntry.gated = true
            delete workingEntry.pendingUpload
            this.state.items[key] = workingEntry
            return { status: 'skipped' }
          }
          let backupCreated: SyncBackupSnapshot | null = null
          if (contentChanged) {
            if (domain !== 'secrets') {
              if (this.disposed) return { status: 'skipped' }
              const rawBefore = await this.options.adapter.readLocalInput()
              const snapshotBefore = exportPortableWorkspace(rawBefore, {
                ...this.providerOptions,
                enabledDomains: [...new Set([...this.enabledDomains, domain])].filter(
                  (d) => d !== 'secrets',
                ),
              })
              backupCreated = await this.backupStore.createBackup({
                reason: 'pre-sync-apply',
                domains: [domain],
                optionalDomains: { ...this.optionalDomains },
                itemCount: 1,
                state: this.sanitizeBackupState(snapshotBefore),
                now,
              })
            }
            if (this.disposed) return { status: 'skipped' }
          }
          this.state.lamport = Math.max(this.state.lamport, workingLamport)
          workingEntry.etag = latest.etag
          workingEntry.revision = latest.revision
          workingEntry.remoteItemId = wireItemId
          workingEntry.gated = false
          delete workingEntry.pendingUpload
          workingEntry.record = merged.record
          this.state.items[key] = workingEntry
          if (contentChanged) {
            workingEntry.pendingApply = 'failed'
            workingEntry.pendingLocalChecksum = initialEntry.record.checksum
            const remoteUpserts: SyncApplyBatch['upserts'] = [
              { domain, itemId, value: structuredClone(sanitizedRemoteValue) },
            ]
            const applyResult = await this.options.adapter.applyRemoteChanges({
              settings: {},
              upserts: remoteUpserts,
              deletes: [],
            })
            this.recordApplyOutcomes(remoteUpserts, applyResult)
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
          }
          if (attempt === 1) round.rerun = 'write'
      }
    }
    return null
  }

  /** Looks at what a refused upload met. True means the upload is worth one more try. */
  private async settleUploadMismatch(
    round: SyncRound,
    item: UploadItem,
    wireItemId: string,
    currentEtag: string | null | undefined,
  ): Promise<boolean> {
    const { domain, entry } = item
    const latest = await this.fetchRemote(domain, wireItemId)
    if (latest === null) {
      entry.etag = null
      delete entry.remoteItemId
      return true
    }
    if (latest === 'blob_missing') {
      if (currentEtag && currentEtag !== entry.etag) {
        // The cloud lost what it lists, so the content here takes its place.
        entry.etag = currentEtag
        entry.remoteItemId = wireItemId
        return true
      }
      this.addIssue(round, domain, item.itemId, 'blob_missing')
      return false
    }
    if (!latest.deleted) {
      const remote = this.decryptRemote<unknown>(round, domain, wireItemId, latest)
      if (remote === null) {
        this.noteRemoteIssue(round, { domain, itemId: wireItemId }, item.itemId, 'undecryptable')
        return false
      }
      if (item.isSame(remote)) {
        // An earlier try of this very write went through, or both sides hold the same content.
        entry.etag = latest.etag
        entry.revision = latest.revision
        entry.remoteItemId = wireItemId
        delete entry.pendingUpload
        item.landed()
        this.clearRemoteIssue(round.state, domain, wireItemId)
        return false
      }
      // A newly discovered conflict can meet a legacy rewrite before this sender
      // has seen the slot. The source is its only writer, and still uses If-Match.
      const notice = isConflictNoticeGroup(domain, item.itemId)
      if (notice && !isEmptyNoticeGroup(item.itemId, remote as SyncedSettingsGroupPayload)) {
        this.noteRemoteIssue(round, { domain, itemId: wireItemId }, item.itemId, 'invalid')
        return false
      }
      if (notice || (latest.revision === entry.revision && entry.etag !== null)) {
        entry.etag = latest.etag
        entry.remoteItemId = wireItemId
        return true
      }
    }
    this.rerunFrom(round, latest.revision)
    return false
  }

  /**
   * An upload met the item's deletion in the cloud, which counts like one that was pulled: an item
   * changed here is kept and reported, an unchanged one is deleted here too. Returns null when the
   * upload goes ahead, such as for an item created again after that deletion was applied here.
   */
  private async meetRemoteDeletion(
    key: string,
    entry: PersistedItemState,
    deletion: { revision: number; updatedAt: number },
    now: number,
  ): Promise<
    | { status: 'conflict'; conflict: SyncConflictCopy }
    | { status: 'skipped'; backupCreated?: SyncBackupSnapshot | null }
    | null
  > {
    const { domain, itemId } = entry.record
    if (domain === 'settings') return null
    if (deletion.revision > 0 && entry.revision >= deletion.revision) return null
    if (
      domain === 'optional' &&
      isSelfOwnedSingleHostBot(entry.record.value, this.localBotOwner())
    ) {
      // As in a pull, another host cannot delete a Bot whose home is this one.
      return null
    }
    const lamport = Math.max(this.state.lamport, entry.record.lamport) + 1
    const rawBefore = await this.options.adapter.readLocalInput()
    const merged = this.mergeRemoteDeletion(
      entry.record,
      createTombstoneRecord({
        domain,
        itemId,
        lamport,
        deletedAt: deletion.updatedAt || now,
        deviceId: 'remote',
        baseChecksum: entry.record.baseChecksum,
      }),
      this.unsyncedKeyOwners(rawBefore, this.state).has(key),
      now,
    )
    if (merged.conflict) {
      this.state.lamport = lamport
      this.state.items[key] = {
        etag: null,
        revision: deletion.revision,
        conflictHold: true,
        record: merged.record,
      }
      this.state.conflicts.push(merged.conflict)
      return { status: 'conflict', conflict: merged.conflict }
    }
    if (merged.winner !== 'remote') return null

    let backupCreated: SyncBackupSnapshot | null = null
    if (this.disposed) return { status: 'skipped' }
    if (domain !== 'secrets') {
      const snapshotBefore = exportPortableWorkspace(rawBefore, {
        ...this.providerOptions,
        enabledDomains: [...new Set([...this.enabledDomains, domain])].filter(
          (d) => d !== 'secrets',
        ),
      })
      backupCreated = await this.backupStore.createBackup({
        reason: 'pre-sync-apply',
        domains: [domain],
        optionalDomains: { ...this.optionalDomains },
        itemCount: 1,
        state: this.sanitizeBackupState(snapshotBefore),
        now,
      })
      if (this.disposed) return { status: 'skipped' }
    }
    this.state.lamport = lamport
    this.state.items[key] = {
      etag: null,
      revision: deletion.revision,
      remoteItemId: encodeSyncItemId(itemId),
      pendingDeleteApply: 'failed',
      pendingLocalChecksum: entry.record.checksum,
      record: merged.record,
    }
    await this.gate.remove(domain, itemId)
    delete this.state.stagedExecutables[`${domain}:${itemId}`]
    const deletes: SyncApplyBatch['deletes'] = [{ domain, itemId }]
    const applyResult = await this.options.adapter.applyRemoteChanges({
      settings: {},
      upserts: [],
      deletes,
    })
    this.recordDeleteOutcomes(deletes, applyResult, this.state, new Map([[key, entry]]))
    return { status: 'skipped', backupCreated }
  }

  /**
   * Lists Bot personas cached in the local sync state that belong to another Home Host
   * (or were deferred in backup-only mode) and have not been instantiated on this computer.
   */
  async listRemoteBotBackups(): Promise<SyncedRemoteBotBackup[]> {
    await this.ensureLoaded()
    const out: SyncedRemoteBotBackup[] = []
    for (const entry of Object.values(this.state.items)) {
      if (entry.record.domain !== 'optional' || entry.record.deleted) continue
      if (entry.pendingApply !== 'deferred') continue
      const val = entry.record.value as Partial<PortableBotPersonaItem> | null
      if (!val || val.kind !== 'bot_persona' || typeof val.id !== 'string') continue
      if (typeof val.name !== 'string' || typeof val.handle !== 'string') continue
      if (!val.avatar || (val.avatar as { kind?: unknown }).kind === 'image') continue
      out.push({
        id: val.id,
        name: val.name,
        handle: val.handle,
        description: typeof val.description === 'string' ? val.description : '',
        avatar: structuredClone(val.avatar),
        agentId: val.agentId!,
        model: typeof val.model === 'string' ? val.model : null,
        effort: typeof val.effort === 'string' ? val.effort : null,
        syncMode: isBotSyncMode(val.syncMode) ? val.syncMode : 'single_host',
        homeHostId: typeof val.homeHostId === 'string' ? val.homeHostId : null,
        homeHostName: typeof val.homeHostName === 'string' ? val.homeHostName : null,
        homeDeviceId: typeof val.homeDeviceId === 'string' ? val.homeDeviceId : null,
        ...(typeof val.homeClaimedAt === 'number' && Number.isFinite(val.homeClaimedAt)
          ? { homeClaimedAt: val.homeClaimedAt }
          : {}),
        updatedAt: entry.record.updatedAt,
      })
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Re-enables auto-apply retry for Bots previously deferred solely by backup-only mode. */
  async retryBackupOnlyBots(): Promise<void> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      let changed = false
      for (const entry of Object.values(this.state.items)) {
        if (entry.pendingApply === 'deferred' && entry.pendingApplyReason === 'backup_only') {
          delete entry.pendingApplyReason
          changed = true
        }
      }
      if (changed) await this.saveState()
    })
  }

  /**
   * Explicitly takes over a single-host (or backup-only) Bot onto the current host:
   * instantiates the Bot locally from the synced backup (or offline fallback), replays all
   * deferred Bot memory entries, and claims ownership (`homeHostId` + monotonic `homeClaimedAt`)
   * so the next sync updates the cloud vault and pauses any old copy once the former host returns.
   */
  async takeoverBotPersona(
    botId: string,
    owner: LocalBotOwnerIdentity,
    fallback?: ConfigSyncBotTakeoverFallback,
  ): Promise<{ botId: string }> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const itemId = `bot-persona:${botId}`
      const key = itemKey('optional', itemId)
      const existing = this.state.items[key]
      const existingVal =
        existing && !existing.record.deleted
          ? (existing.record.value as Partial<PortableBotPersonaItem> | null)
          : null

      let basePersona: PortableBotPersonaItem | null = null
      if (existingVal && existingVal.kind === 'bot_persona' && existingVal.id === botId) {
        basePersona = structuredClone(existingVal as PortableBotPersonaItem)
      } else if (fallback) {
        basePersona = {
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
        }
      }
      if (!basePersona) {
        throw new Error(`No synced backup found for Bot "${botId}"`)
      }

      const now = this.now()
      const prevClaimed =
        typeof basePersona.homeClaimedAt === 'number' && Number.isFinite(basePersona.homeClaimedAt)
          ? basePersona.homeClaimedAt
          : 0
      const claimedAt = Math.max(now, prevClaimed + 1)
      const claimedPersona: PortableBotPersonaItem = {
        ...basePersona,
        syncMode: 'single_host',
        homeHostId: owner.hostId,
        homeHostName: owner.hostName,
        homeDeviceId: owner.deviceId,
        homeClaimedAt: claimedAt,
      }

      const memoryPrefix = `bot:${botId}:`
      const memoryUpserts: SyncApplyBatch['upserts'] = []
      for (const entry of Object.values(this.state.items)) {
        if (
          entry.record.domain !== 'memory' ||
          entry.record.deleted ||
          entry.record.value === null
        ) {
          continue
        }
        if (!entry.record.itemId.startsWith(memoryPrefix)) continue
        memoryUpserts.push({
          domain: 'memory',
          itemId: entry.record.itemId,
          value: structuredClone(entry.record.value),
        })
      }

      const batchUpserts: SyncApplyBatch['upserts'] = [
        {
          domain: 'optional',
          itemId,
          value: { ...structuredClone(claimedPersona), forceInstantiate: true },
        },
        ...memoryUpserts,
      ]
      const applyResult = await this.applyLocally({
        settings: {},
        upserts: batchUpserts,
        deletes: [],
      })
      const personaOutcome = applyResult?.upserts?.find(
        (u) => u.domain === 'optional' && u.itemId === itemId,
      )
      if (personaOutcome && personaOutcome.status === 'failed') {
        throw new Error(personaOutcome.reason || `Failed to take over Bot "${botId}"`)
      }

      this.state.lamport += 1
      this.state.items[key] = {
        etag: existing?.etag ?? null,
        revision: existing?.revision ?? 0,
        ...(existing?.remoteItemId ? { remoteItemId: existing.remoteItemId } : {}),
        pendingUpload: true,
        record: createActiveRecord({
          domain: 'optional',
          itemId,
          value: claimedPersona,
          lamport: this.state.lamport,
          updatedAt: now,
          deviceId: this.options.deviceId,
          baseChecksum: existing?.record.baseChecksum ?? null,
        }),
      }
      if (memoryUpserts.length > 0) {
        this.recordApplyOutcomes(memoryUpserts, applyResult)
      }
      await this.saveState()
      return { botId }
    })
  }

  /**
   * Updates `pendingApply` on tracked items based on adapter apply outcomes and returns
   * the set of item keys that were confirmed applied.
   */
  private recordApplyOutcomes(
    upserts: SyncApplyBatch['upserts'],
    result: SyncApplyResult | void,
    state: PersistedSyncState = this.state,
  ): Set<string> {
    const outcomeByKey = new Map<string, SyncApplyItemOutcome>()
    for (const outcome of result?.upserts ?? []) {
      outcomeByKey.set(itemKey(outcome.domain, outcome.itemId), outcome)
    }
    const appliedKeys = new Set<string>()
    for (const upsert of upserts) {
      const key = itemKey(upsert.domain, upsert.itemId)
      const entry = state.items[key]
      const outcome = outcomeByKey.get(key)
      if (outcome && (outcome.status === 'deferred' || outcome.status === 'failed')) {
        if (entry && !entry.record.deleted && !entry.gated) {
          entry.pendingApply = outcome.status
          if (outcome.reason) entry.pendingApplyReason = outcome.reason
          else delete entry.pendingApplyReason
        }
      } else {
        appliedKeys.add(key)
        if (entry) clearPendingApply(entry)
        if (entry?.encryptedValue) {
          delete entry.encryptedValue
        }
      }
    }
    return appliedKeys
  }
}
