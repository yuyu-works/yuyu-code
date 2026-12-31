// 配置同步负责密钥、加密、白名单、合并与备份、可执行资产确认、存储和在线通知。
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DEFAULT_BOT_LIMITS, isBotSyncMode } from '@shared/bots'
import { customSkillFilesDigest, type SyncUnavailableScope } from '@shared/config-sync-bridge'
import {
  CONFIG_SYNC_COLLECTION_DOMAINS,
  CONFIG_SYNC_DOMAINS,
  CONFIG_SYNC_OPTIONAL_KEYS,
  CONFIG_SYNC_SCHEMA_VERSION,
  decodeSyncItemId,
  DEFAULT_SYNC_OPTIONAL_DOMAINS,
  encodeSyncItemId,
  isConflictNoticeGroup,
  PLUGIN_DEFERRALS,
  pluginIssue,
  SYNC_MAX_BACKUPS,
  type ConfigSyncBotTakeoverFallback,
  type ConfigSyncConflictStrategy,
  type ConfigSyncDomain,
  type PendingExecutableApproval,
  type SyncBackupSnapshot,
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
import type { ProviderEndpoints } from '@shared/providers'
import type { RoutineSource } from '@shared/routines'
import { isGivenFor, keyOriginsOf } from '@shared/yuyu/key-origins'
import { joinedKeyTargets, withoutDigests, type KeyTargets } from '@shared/yuyu/mcp-key-targets'
import { providerNameMask } from '@shared/yuyu/provider-secrets'
import {
  editsIn,
  hasNewEdits,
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
import { keepSkillChoiceOpen, refreshSkillChoice, settleSkillChange } from './skill-writes'
import { readJsonFile, UnreadFileError } from '../json-file'
import type { CommandAdditions, CommandUndo } from './command-rollback'
import { t } from '../i18n'
import {
  folderScope,
  isUntouchedItem,
  optionalDomainKeyOf,
  scopeOfItem,
  SINGLETON_ITEM_IDS,
  SyncGaps,
} from './availability'
import {
  isPaused,
  noteAnswer,
  noteUploaded,
  pausedKeys,
  pauseIfRestless,
  resumeAll,
  tidyExchanges,
  type Exchanges,
} from './back-and-forth'
import { SyncBackendError, type SyncBackendErrorCode } from './cloud-backend'
import { canCopyConflictValue, skillChoiceId, syncedCopyIds } from './conflict-copy'
import {
  decodeKeyHandoff,
  decodeRecoveryCode,
  decryptSyncJson,
  encodeKeyHandoff,
  encodeRecoveryCode,
  encryptSyncJson,
  generateMasterKey,
  masterKeyFingerprint,
  syncKeyId,
  type SyncKeyStore,
} from './crypto'
import { isSameRevision, lostPlugins, mayStillExist, unreadGaps, wasUninstalled } from './deletions'
import { isLocalBundleItem } from './local-bundles'
import * as projectDeletes from './project-deletions'
import { RemoteReads } from './remote-reads'
import {
  clearPendingApply,
  notePendingApply,
  waitingForDownload,
  type PendingApply,
} from './pending-apply'
import * as pluginIds from './plugin-ids'
import { HELD_PREF, isHeld, isSameHere } from './held-settings'
import type { GateEvaluationOptions } from './gate'
import { approvalIdFor, ExecutableApprovalGate, inspectExecutableCandidate } from './gate'
import {
  type ConflictNotice,
  type SyncedSettingsGroupPayload,
  isEmptyNoticeGroup,
  readConflictNotice,
  openConflictNotices,
} from './conflict-notices'
import * as staging from './staged-executables'
import {
  noteLocalChoices,
  settleLocalChoices,
  withoutLocalChoices,
  type LocalAgentChoices,
} from './local-agents'
import {
  chosenFieldsOf,
  computeSyncChecksum,
  createActiveRecord,
  createTombstoneRecord,
  hasLaterNews,
  hasMoreLaterFields,
  hasRivalFields,
  LATER_FIELD_NAMES,
  mayLackLaterFields,
  mergeCollectionItem,
  pruneExpiredTombstones,
  receivedItem,
  sentItem,
  SyncBackupStore,
  withoutLaterFields,
  withoutUnusedFields,
  type CollectionItemRecord,
  type ScalarFieldMap,
  type SentItem,
} from './merge'
import {
  assertNoSensitiveLeak,
  assertSafeSecretsVaultItem,
  CLEARABLE_SETTINGS_KEYS,
  CLIENT_PREFS_KEYS,
  exportPortableWorkspace,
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
  type PortableBotPersonaItem,
  type PortableClientPrefsItem,
  type PortableRoutineItem,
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
import {
  chosenSetting,
  hasNews,
  hasSyncedGroup,
  type HeldSetting,
  isUnsyncedGroup,
  joinedTexts,
  keepCloudFields,
  modesIn,
  nextCloudBase,
  outgoingFields,
  settingsGroupOf,
  settleSetting,
  START_MODES,
  takeCloudGroup,
  takeLateChange,
  trackSettingConflicts,
  type PersistedSettingsGroupState,
} from './settings-groups'
import { portableAtLimit, runningSendFields, takeLatestSend } from './split-settings'
import { losesContent, mergesSetting, sameValue, settingOf } from './settings-merge'
import {
  openConflicts,
  portableBookmark,
  settleAgreedBookmarks,
  settleBookmarkLogin,
  stagedBookmark,
  twinConflict,
  updateKeptBookmarks,
} from './ssh-bookmarks'
import { writeForSync, type FolderIssue, type SyncedFilesLoss } from './synced-files'
import { itemKey, rollbackOutcomeLookupKeys, resolveRollbackSettings } from './rollback-keys'

const STATE_FILE_VERSION = 1
const STATE_FILE_MODE = 0o600
/** How many rounds may follow each other while writes keep finding the cloud changed. */
const DEFAULT_MAX_ROUNDS = 3

type CollectionDomain = Exclude<ConfigSyncDomain, 'settings'>

/** Errors that last until the user signs in again or turns sync on anew. */
const USER_ERRORS: ReadonlySet<SyncBackendErrorCode> = new Set([
  'unauthorized',
  'vault_erased',
  'sync_disabled',
])
/** How long one snapshot stands for the same state. One of a deletion then lasts its 30 days. */
const SAME_SNAPSHOT_MS = 24 * 60 * 60 * 1000
/** What the user writes is kept to the letter, so whatever differs after a write is an edit. */
const TEXT_DOMAINS: ReadonlySet<ConfigSyncDomain> = new Set([
  'memory',
  'commands-roles',
  'workflows',
])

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
  ...PLUGIN_DEFERRALS,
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

/** 应用到本机的增量变更批次（经脱敏、合并与可执行门禁过滤）。 */
export interface SyncApplyBatch {
  commandWrites?: CommandAdditions
  undoCommands?: CommandUndo
  settings: Record<string, unknown>
  upserts: Array<{
    domain: Exclude<ConfigSyncDomain, 'settings'>
    itemId: string
    value: unknown
    /** The user of this computer has just approved it, as the approval describes it. */
    approved?: true
    /** The user chose this version over the one here, whose host key or edits then give way. */
    replaces?: boolean
    expectedSkillDigest?: string
  }>
  expectedPluginSecrets?: MarketKeyValues
  expectedMemories?: ExportedSyncItems['memory']
  expectedRunningSend?: unknown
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
  pendingLocalChecksum?: string
}

/** Per-field outcome for a setting inside `SyncApplyBatch.settings`. */
export interface SyncApplySettingOutcome {
  key: string
  status: SyncApplyItemStatus
  reason?: string
}

/** Optional per-item result returned by `LocalSyncAdapter.applyRemoteChanges`. */
export interface SyncApplyResult {
  settings?: SyncApplySettingOutcome[]
  upserts?: SyncApplyItemOutcome[]
  deletes?: SyncApplyItemOutcome[]
}

/** Operation type performed for an item during backup rollback. */
export type SyncRollbackOperation = 'upsert' | 'delete'

/** Selector identifying a specific item operation to retry during backup rollback. */
export interface SyncRollbackItemRef {
  operation: SyncRollbackOperation
  domain: ConfigSyncDomain
  itemId: string
}

/** Per-item failed or deferred outcome reported by a backup rollback. */
export interface SyncRollbackItemOutcome extends SyncRollbackItemRef {
  status: Exclude<SyncApplyItemStatus, 'applied'>
  reason?: string
}

/** Non-success completion status reported by `SyncRollbackError`. */
export type SyncRollbackFailureStatus = 'failed' | 'partial' | 'deferred'

/** Options for `ConfigSyncManager.rollback`. */
export interface SyncRollbackOptions {
  /** Retry only the specified failed or deferred items without reapplying successful items. */
  retryItems?: readonly SyncRollbackItemRef[]
}

/**
 * Error thrown when a backup rollback reports failed or deferred item outcomes.
 * Distinguishes total failure or deferral from partial completion and lists items to retry.
 */
export class SyncRollbackError extends Error {
  readonly code: 'sync_rollback_failed' | 'sync_rollback_partial' | 'sync_rollback_deferred'
  readonly status: SyncRollbackFailureStatus
  readonly snapshot?: SyncBackupSnapshot
  readonly appliedCount: number
  readonly applied: SyncRollbackItemRef[]
  readonly failed: SyncRollbackItemOutcome[]
  readonly deferred: SyncRollbackItemOutcome[]
  readonly retryItems: SyncRollbackItemOutcome[]

  constructor(params: {
    status: SyncRollbackFailureStatus
    snapshot?: SyncBackupSnapshot
    appliedCount: number
    applied: readonly SyncRollbackItemRef[]
    failed: readonly SyncRollbackItemOutcome[]
    deferred: readonly SyncRollbackItemOutcome[]
    message?: string
  }) {
    const failed = params.failed.map((item) => ({ ...item }))
    const deferred = params.deferred.map((item) => ({ ...item }))
    super(
      params.message ??
        formatSyncRollbackErrorMessage({
          status: params.status,
          appliedCount: params.appliedCount,
          failed,
          deferred,
        }),
    )
    this.name = 'SyncRollbackError'
    this.status = params.status
    this.code =
      params.status === 'partial'
        ? 'sync_rollback_partial'
        : params.status === 'deferred'
          ? 'sync_rollback_deferred'
          : 'sync_rollback_failed'
    if (params.snapshot) {
      this.snapshot = structuredClone(params.snapshot)
    }
    this.appliedCount = params.appliedCount
    this.applied = params.applied.map((item) => ({ ...item }))
    this.failed = failed
    this.deferred = deferred
    this.retryItems = [...failed, ...deferred]
  }

  withSnapshot(snapshot: SyncBackupSnapshot): SyncRollbackError {
    return new SyncRollbackError({
      status: this.status,
      snapshot,
      appliedCount: this.appliedCount,
      applied: this.applied,
      failed: this.failed,
      deferred: this.deferred,
      message: this.message,
    })
  }
}

const ROLLBACK_OUTCOME_PRIORITY: Record<SyncApplyItemStatus, number> = {
  applied: 0,
  deferred: 1,
  failed: 2,
}

function formatSyncRollbackErrorMessage(params: {
  status: SyncRollbackFailureStatus
  appliedCount: number
  failed: readonly SyncRollbackItemOutcome[]
  deferred: readonly SyncRollbackItemOutcome[]
}): string {
  const counts: string[] = []
  if (params.appliedCount > 0) counts.push(`${params.appliedCount} applied`)
  if (params.failed.length > 0) counts.push(`${params.failed.length} failed`)
  if (params.deferred.length > 0) counts.push(`${params.deferred.length} deferred`)
  const retryItems = [...params.failed, ...params.deferred]
  const preview = retryItems
    .slice(0, 5)
    .map((item) => {
      const detail = item.reason ? `${item.status}: ${item.reason}` : item.status
      return `${item.domain}/${item.itemId} (${item.operation}, ${detail})`
    })
    .join(', ')
  const suffix = retryItems.length > 5 ? `, and ${retryItems.length - 5} more` : ''
  const heading =
    params.status === 'partial'
      ? 'Sync rollback partially completed'
      : params.status === 'deferred'
        ? 'Sync rollback deferred'
        : 'Sync rollback failed'
  return `${heading} (${counts.join(', ')}): ${preview}${suffix}`
}

function resolveRollbackOperationOutcomes(
  operation: SyncRollbackOperation,
  batchItems:
    readonly { domain: Exclude<ConfigSyncDomain, 'settings'>; itemId: string }[] | undefined,
  rawOutcomes: readonly SyncApplyItemOutcome[] | undefined,
  applied: SyncRollbackItemRef[],
  failed: SyncRollbackItemOutcome[],
  deferred: SyncRollbackItemOutcome[],
): void {
  const outcomes = rawOutcomes ?? []
  const matchedIndices = new Set<number>()
  const outcomeByKey = new Map<string, { index: number; outcome: SyncApplyItemOutcome }>()

  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i]!
    for (const key of rollbackOutcomeLookupKeys(outcome.domain, outcome.itemId)) {
      const existing = outcomeByKey.get(key)
      if (
        !existing ||
        ROLLBACK_OUTCOME_PRIORITY[outcome.status] >=
          ROLLBACK_OUTCOME_PRIORITY[existing.outcome.status]
      ) {
        outcomeByKey.set(key, { index: i, outcome })
      }
    }
  }

  const pushOutcome = (
    domain: Exclude<ConfigSyncDomain, 'settings'>,
    itemId: string,
    outcome: SyncApplyItemOutcome | undefined,
  ): void => {
    if (!outcome || outcome.status === 'applied') {
      applied.push({ operation, domain, itemId })
      return
    }
    const entry: SyncRollbackItemOutcome = {
      operation,
      domain,
      itemId,
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
    }
    if (outcome.status === 'failed') failed.push(entry)
    else deferred.push(entry)
  }

  if (batchItems) {
    const matchedBatchKeys = new Set<string>()
    for (const item of batchItems) {
      let matched: { index: number; outcome: SyncApplyItemOutcome } | undefined
      const keys = rollbackOutcomeLookupKeys(item.domain, item.itemId)
      for (const key of keys) {
        matchedBatchKeys.add(key)
        if (!matched) {
          matched = outcomeByKey.get(key)
        }
      }
      if (matched) matchedIndices.add(matched.index)
      pushOutcome(item.domain, item.itemId, matched?.outcome)
    }

    // Preserve any failed/deferred outcomes returned outside batchItems so none are dropped.
    const seenExtraKeys = new Set<string>()
    for (let i = 0; i < outcomes.length; i++) {
      if (matchedIndices.has(i)) continue
      const raw = outcomes[i]!
      const keys = rollbackOutcomeLookupKeys(raw.domain, raw.itemId)
      if (keys.some((key) => matchedBatchKeys.has(key) || seenExtraKeys.has(key))) continue
      for (const key of keys) seenExtraKeys.add(key)
      const resolved = keys.map((key) => outcomeByKey.get(key)?.outcome).find(Boolean) ?? raw
      if (resolved.status === 'applied') continue
      pushOutcome(resolved.domain, resolved.itemId, resolved)
    }
  } else {
    const seenKeys = new Set<string>()
    for (const raw of outcomes) {
      const keys = rollbackOutcomeLookupKeys(raw.domain, raw.itemId)
      if (keys.some((key) => seenKeys.has(key))) continue
      for (const key of keys) seenKeys.add(key)
      const resolved = keys.map((key) => outcomeByKey.get(key)?.outcome).find(Boolean) ?? raw
      pushOutcome(resolved.domain, resolved.itemId, resolved)
    }
  }
}

/** Rejects failed or deferred settings and collection items, keeping progress for retry. */
export function assertSyncRollbackSucceeded(
  result: SyncApplyResult | void,
  context?: { batch?: SyncApplyBatch; snapshot?: SyncBackupSnapshot },
): void {
  if (!result) return
  const applied: SyncRollbackItemRef[] = []
  const failed: SyncRollbackItemOutcome[] = []
  const deferred: SyncRollbackItemOutcome[] = []

  resolveRollbackOperationOutcomes(
    'upsert',
    context?.batch?.upserts,
    result.upserts,
    applied,
    failed,
    deferred,
  )
  resolveRollbackOperationOutcomes(
    'delete',
    context?.batch?.deletes,
    result.deletes,
    applied,
    failed,
    deferred,
  )

  const appliedCount = applied.length + resolveRollbackSettings(result.settings, failed, deferred)
  if (failed.length === 0 && deferred.length === 0) return

  const status: SyncRollbackFailureStatus =
    appliedCount > 0 ? 'partial' : failed.length > 0 ? 'failed' : 'deferred'

  throw new SyncRollbackError({
    status,
    ...(context?.snapshot ? { snapshot: context.snapshot } : {}),
    appliedCount,
    applied,
    failed,
    deferred,
  })
}

/** 快照回滚上下文：显式限定参与回滚的同步域与可选扩展开关，防止误触未启用域。 */
export interface SyncRestoreContext {
  undoCommands?: CommandUndo
  domains?: readonly ConfigSyncDomain[]
  optionalDomains?: Partial<SyncOptionalDomains>
  /** Optional item allowlist for retrying failed/deferred items without reapplying applied ones. */
  retryItems?: readonly SyncRollbackItemRef[]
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
  /**
   * Gives a local model provider another id, along with its key and everything that refers to it.
   * Rejects, leaving the provider as it was, when it cannot.
   */
  moveModelProvider?(fromId: string, toId: string): Promise<void>
  /** Every time a file this adapter reads was lost, replaced by an older copy or moved aside. */
  losses?(): Promise<SyncedFilesLoss[]>
  writeConflictBothCopy?: (params: {
    domain: ConfigSyncDomain
    itemId: string
    remoteValue: unknown
    remoteDeviceLabel: string
    /** The ids the copy must not take although nothing here may have them yet, in lower case. */
    taken?: ReadonlySet<string>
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
  /** 回滚时将快照中的完整导出状态写回本机。 */
  restoreBackupState(
    snapshotState: ExportedSyncItems,
    context?: SyncRestoreContext,
  ): Promise<SyncApplyResult | void>
}

interface SyncedCollectionItemPayload extends SentItem {
  kind: 'collection_item'
  itemId: string
  lamport: number
  updatedAt: number
  deviceId: string
  baseChecksum: string | null
  /** yuyu: Of a provider or its key, see `BesideItem`. */
  keyFollows?: boolean
  keyOrigins?: string[]
  editedModels?: string[]
  presetOrigins?: string[]
  keyTargets?: KeyTargets
}

/**
 * The checksums of what left as a new item without an answer. The cloud may have any of them, so
 * none counts as never synced before a pull has shown what is there.
 */
type Unanswered = string[]

interface PersistedItemState extends BesideItem, PendingApply, projectDeletes.ProjectDeletionState {
  /** Before editing client preferences, so a retry can still tell which fields both sides changed. */
  preferenceBase?: Record<string, unknown>
  etag: string | null
  revision: number
  /** 远端实际存储使用的传输层键名（兼容 `_e1_`/`_h1_` 编码键、安全短键与历史插件后端未编码键）。 */
  remoteItemId?: string
  /** 为 true 时表示远端条目被门禁挂起/拒绝，未落盘到本机，绝不视为本机删除反向删云端。 */
  gated?: boolean
  /** Local checksum after applying a remote record that intentionally omitted local-only fields. */
  preservedLocalChecksum?: string
  /** What this computer made of the version it was given, which nobody changed here. */
  writtenChecksum?: string
  pluginValuesChecksum?: string
  pluginSourceChecksum?: string
  reread?: true // Read again when the saved record lacks fields needed for comparison.
  /** True while local record changes or deletions have not yet been confirmed by the backend. */
  pendingUpload?: boolean
  unanswered?: Unanswered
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
  pendingChoice?: staging.PendingChoice
  /**
   * AES-256-GCM ciphertext (base64) holding `{ localValue, remoteValue }` for an unresolved
   * `secrets` conflict at rest so `state.json` never persists plaintext secret payloads.
   */
  encryptedValues?: string
  /** yuyu: What stands beside the cloud's version. */
  beside?: BesideItem
  joined?: HeldSetting['joined']
}

export interface PersistedSyncState {
  /** Local receipts for commands added by a particular snapshot's sync. */
  commandAdditions?: Record<string, CommandAdditions>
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
  /**
   * The agents whose start mode the cloud last had, or may have from an upload without an answer.
   * One that a newer value leaves out was cleared there, while one that is not listed was never
   * synced. Missing when nothing tells the two apart.
   */
  syncedModes?: string[]
  items: Record<string, PersistedItemState>
  /** The cloud still holds headers 0.2.1 would delete on any replacement. Never retain their values. */
  legacyProviderHeaders?: Record<string, true | { names: string[]; seen?: boolean }>
  /** Addresses where an exact key was active here. Never read from a peer or uploaded. */
  localProviderKeys?: Record<string, { checksum: string; origins: string[] }>
  conflicts: PersistedConflictCopy[]
  /** Last remote state. Unsent notices are derived from the open conflicts. */
  noticeGroups: Record<string, UploadItem['entry'] & { notice: ConflictNotice }>
  stagedExecutables: Record<string, staging.StagedExecutableEntry>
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
  /** Uploads are noted before they leave. Earlier versions left no note of those without an answer. */
  notesUploads?: true
  /** The items that went back and forth between computers lately. */
  exchanges?: Exchanges
  /** The accounts of this computer alone that its settings name. */
  localAgents?: LocalAgentChoices
  /** The fields added to items since the first release that the version which saved this knew. */
  laterFields?: readonly string[]
  /** The cursor it left. An earlier version keeps both notes, but moves the cursor. */
  laterFieldsCursor?: number
}

interface RemoteIssue extends SyncIssue {
  remoteItemId: string
}

type SyncUpsert = SyncApplyBatch['upserts'][number]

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
  /** Nobody asked for it just now. */
  automatic: boolean
  pulled: number
  pushed: number
  deleted: number
  conflicts: SyncConflictCopy[]
  backup: SyncBackupSnapshot | null
  issues: Map<string, SyncIssue>
  /** A failed write needs a retry. A restored folder can wait for the next scheduled sync. */
  rerun: false | 'write' | 'folder'
  /** The state lost its history in this round, so nothing tells what of the content here synced. */
  hasForgotten: boolean
  reads: RemoteReads
  /** An older relay's list also supplies the cursor needed to open the vault. */
  earlyList?: { since: number; list: Awaited<ReturnType<SyncStorageBackend['list']>> }
  peerChanges: SyncPeerChangeEntry[]
  deferredSettings: Set<string>
}

/** One reading of this computer's content, with what could not be read. */
interface LocalRead {
  exported: ExportedSyncItems
  bookmarks: NonNullable<LocalSyncInput['hostsNetwork']>['sshBookmarks']
  plugins: LocalSyncInput['plugins']
  /** The settings as they are here, with what does not sync. */
  settings: Record<string, unknown>
  /** The settings whose value is a default that was never chosen or synced here. */
  unset: ReadonlySet<string>
  /** Client preferences as last synced, which stand in for those unset or held here. */
  knownPrefs: Readonly<Record<string, unknown>>
  originals: LocalOriginals
  /** What the values of each MCP server here were given for, by their item. */
  keyTargets: ReadonlyMap<string, KeyTargets>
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
  /** The agents whose start mode the cloud had before this round, or null when nothing tells. */
  syncedModes: ReadonlySet<string> | null
  /** The items here with a key the cloud does not have, which a deletion would lose for good. */
  keyOwners: ReadonlySet<string>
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
  entry: Pick<
    PersistedItemState,
    'etag' | 'revision' | 'remoteItemId' | 'pendingUpload' | 'unanswered'
  >
  payload: () => SyncedSettingsGroupPayload | SyncedCollectionItemPayload
  /** Notes that it leaves, see `noteSending`. */
  sending?: () => (() => void) | null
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
  /** The account's computers by device ID, as far as they have a name. Never rejects. */
  deviceNames?: () => Promise<ReadonlyMap<string, string>>
  onFolderRestore?: () => Promise<void>
  maxRounds?: number
  maxBackups?: number
  now?: () => number
  log?: { warn(message: string): void }
}

export interface SyncRunOptions {
  /** Nobody asked for this sync just now: its snapshots push out no other ones. */
  automatic?: boolean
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
  /** Trying again cannot help: the sign-in, the key or the cloud's copy needs the user first. */
  needsUser?: true
}

function exportedItem(
  exported: ExportedSyncItems,
  domain: CollectionDomain,
  itemId: string,
): unknown {
  if (domain === 'plugins') return pluginIds.pluginAt(exported.plugins, itemId)
  const items = exported[domain] as Record<string, unknown>
  return Object.hasOwn(items, itemId) ? items[itemId] : undefined
}

/** Whether writing an item takes the place of another content here. Backups hold no secrets. */
function replacesItem(exported: ExportedSyncItems, { domain, itemId, value }: SyncUpsert): boolean {
  if (domain === 'secrets') return false
  const here = exportedItem(exported, domain, itemId)
  return here !== undefined && checksumOf(here) !== checksumOf(value)
}

function isRoutineItem({ domain, itemId, value }: SyncUpsert): boolean {
  return domain === 'optional' && optionalDomainKeyOf(itemId, value) === 'routines'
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

/** Whether this computer has seen later revisions than the vault now has: it lost some. */
function isAheadOf(state: PersistedSyncState, cursor: number): boolean {
  return (
    state.cursor > cursor ||
    Object.values(state.noticeGroups).some((group) => group.revision > cursor) ||
    Object.values(state.settingsGroups).some((group) => group.revision > cursor) ||
    Object.values(state.items).some((item) => item.revision > cursor)
  )
}

/** Whether an item tracked here never matched the cloud's, so only this computer has it. */
function isNeverSynced(entry: PersistedItemState | undefined): boolean {
  if (!entry) return true
  const { revision, record, gated, pendingApply, conflictHold } = entry
  const isNew = revision === 0 && record.baseChecksum === null && !record.deleted
  return isNew && !gated && !pendingApply && !conflictHold
}

/**
 * What an upload of `entry` without an answer left in the cloud, as the record there shows: that
 * upload itself, or the version another computer changed. Null when it does not show one.
 */
function arrivedBase(
  entry: PersistedItemState | undefined,
  { checksum, baseChecksum }: CollectionItemRecord,
): string | null {
  const isOwn = (sum: string | null): boolean =>
    sum !== null && entry?.unanswered?.includes(sum) === true
  return isOwn(checksum) ? checksum : isOwn(baseChecksum) ? baseChecksum : null
}

/** An item as this version sends it, without the addresses of a key, so those are no change. */
function asSentHere(domain: ConfigSyncDomain, value: unknown): unknown {
  if (isFields(value) && value.kind === 'plugin_secret') return value
  return domain === 'secrets' ? withoutLaterFields(value) : value
}

/** For a version of an item that says nothing beside it, unlike the one it takes the place of. */
const NOTHING_BESIDE = {
  keyFollows: undefined,
  keyOrigins: undefined,
  editedModels: undefined,
  presetOrigins: undefined,
  keyTargets: undefined,
} satisfies Partial<PersistedItemState>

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
    notesUploads: true,
    laterFields: LATER_FIELD_NAMES,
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
  private lastErrorCode: SyncBackendErrorCode | null = null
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
  /** What a failed round left of each setting it was to replace, and the clock it had seen. */
  private readonly notWritten = new Map<string, { checksum: string | null; lamport: number }>()
  private readonly isPluginLost = lostPlugins((message) => this.options.log?.warn(message))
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

  /**
   * Loads the state for those who only look at it. One that cannot be read right now shows as an
   * error, while whatever would act on it fails.
   */
  private async whyUnread(): Promise<UnreadFileError | null> {
    try {
      await this.ensureLoaded()
      return null
    } catch (error) {
      if (error instanceof UnreadFileError) return error
      throw error
    }
  }

  private async loadInternal(): Promise<void> {
    await this.gate.load()
    this.keyInitialized = await this.options.keyStore.hasKey(this.options.accountId)
    let needsScrubSave = false
    let needsHydrate = false
    const read = await readJsonFile(this.statePath)
    // Without knowing what synced here, everything would look new.
    if (read.kind === 'failed') throw new UnreadFileError(this.statePath, read.reason)
    if (read.kind === 'ok') {
      const parsed = read.value as Partial<PersistedSyncState> | null
      if (parsed && parsed.version === STATE_FILE_VERSION) {
        this.state = {
          ...emptyPersistedState(),
          ...parsed,
        }
        if (!parsed.notesUploads) {
          // Any that still waits may have left before, which nothing here tells.
          const { items, settingsGroups } = this.state
          for (const entry of [...Object.values(items), ...Object.values(settingsGroups)]) {
            if (entry.pendingUpload) this.noteSending(this.state, entry)
          }
        }
        updateKeptBookmarks(this.state, computeSyncChecksum)
        const isNoted = parsed.laterFieldsCursor === parsed.cursor
        this.rereadLaterFields(isNoted ? parsed.laterFields : undefined)
        for (const entry of Object.values(this.state.items)) {
          const { record } = entry
          pluginIds.normalizePluginRecord(record)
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
    await staging.recover(this.state, this.gate)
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

  /**
   * An update can know more fields of an item than the version that took it from another computer
   * and left them out. They are read once more, before anything here goes out without them.
   */
  private rereadLaterFields(known: readonly string[] | undefined): void {
    const { state } = this
    for (const entry of Object.values(state.items)) {
      if (entry.etag === null || !mayLackLaterFields(entry.record.value, known)) continue
      if (entry.record.deviceId === this.options.deviceId && !entry.conflictHold) continue
      entry.reread = true
      state.cursor = Math.min(state.cursor, Math.max(0, entry.revision - 1))
    }
    state.laterFields = LATER_FIELD_NAMES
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
    delete copy.joined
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
      pluginIds.noteSecretValues(rest)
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
    persisted.laterFieldsCursor = persisted.cursor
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
        const result = await this.syncUnlocked({ automatic: true })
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
    if (isLocalBundleItem(domain, itemId, value)) return false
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
    if (await this.whyUnread()) return { objectCount: 0, syncedDomainCount: 0 }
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

  /** How many snapshots there are, or why that cannot be told. */
  private async countBackups(): Promise<{ count: number; error: SyncBackendError | null }> {
    try {
      return { count: (await this.backupStore.listBackups()).length, error: null }
    } catch (error) {
      if (error instanceof SyncBackendError) return { count: 0, error }
      throw error
    }
  }

  /** 查询同步引擎当前状态摘要。 */
  async getStatus(): Promise<SyncStatusSummary> {
    const unread = await this.whyUnread()
    const backups = await this.countBackups()
    return {
      state: unread ? 'error' : this.runState,
      backendId: this.options.backend.id,
      keyInitialized: this.keyInitialized,
      vaultGeneration: this.state.vaultGeneration,
      cursor: this.state.cursor,
      lastSyncAt: this.state.lastSyncAt,
      usedBytes: this.state.usedBytes,
      quotaBytes: this.state.quotaBytes,
      pendingApprovals: this.pendingApprovals().length,
      unresolvedConflicts: this.visibleConflicts().length,
      pausedItems: pausedKeys(this.state).flatMap((key) => {
        const { domain, itemId, value } = this.state.items[key]?.record ?? {}
        if (!domain || !itemId || !this.isItemEnabled(domain, itemId, value)) return []
        return [{ domain, itemId, value: domain === 'secrets' ? null : value }]
      }),
      backupCount: backups.count,
      enabledDomains: [...this.enabledDomains],
      optionalDomains: { ...this.optionalDomains },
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
      error: unread?.message ?? this.lastError ?? backups.error?.message ?? null,
      errorCode: this.lastErrorCode ?? backups.error?.code ?? null,
    }
  }

  private pendingApprovals(): PendingExecutableApproval[] {
    return this.gate.listPending().flatMap((item) => {
      const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
      if (!conflict) return [staging.displayed(this.state, item)]
      // A conflict supersedes a staged pull. Only show the choice the user made for this version.
      return conflict.pendingChoice ? [{ ...item, id: conflict.pendingChoice.id }] : []
    })
  }

  /** 列出全部待本机确认的可执行同步资产。 */
  async listPendingApprovals(): Promise<PendingExecutableApproval[]> {
    if (await this.whyUnread()) return []
    return this.pendingApprovals()
  }

  /** 批准指定可执行资产并立即将暂存的远端条目应用到本机（应用前自动留本地快照）。 */
  async approveExecutables(ids: readonly string[]): Promise<PendingExecutableApproval[]> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      try {
        // Settle each conflict separately. A failed copy must leave the remaining items pending.
        const settled: PendingExecutableApproval[] = []
        const pulls: string[] = []
        for (const id of staging.selectedIds(this.state, this.pendingApprovals(), ids)) {
          const item = this.gate.get(id)
          if (!item) continue
          const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
          if (!conflict) {
            pulls.push(id)
          } else if (conflict.pendingChoice) {
            const { strategy } = conflict.pendingChoice
            await this.conflictResolution(conflict.id, strategy, undefined, undefined, settled)()
          }
        }
        if (pulls.length === 0) return settled
        const rawBefore = await this.options.adapter.readLocalInput()
        const before = exportPortableWorkspace(rawBefore, this.providerOptions)
        const round = { state: this.state, now: this.now(), conflicts: [] }
        const { applied, batch } = staging.prepareApprovals(
          this.state,
          pulls,
          before,
          (entry, current) => this.keepConcurrentChange(round, entry, current),
        )
        if (batch.upserts.length > 0) {
          await this.backupStore.createBackup({
            reason: 'pre-approval-apply',
            domains: [...new Set(batch.upserts.map((u) => u.domain))].filter(
              (d) => d !== 'secrets',
            ),
            optionalDomains: { ...this.optionalDomains },
            itemCount: batch.upserts.length,
            hasReplacements: batch.upserts.some((item) => replacesItem(before, item)),
            state: this.backupStateOf(before, localOriginals(rawBefore)),
            now: this.now(),
          })
          settled.push(...(await this.gate.approve(applied.map((item) => item.approvalId))))
          const applyResult = await this.applyLocally(batch)

          staging.recordApprovals(this.state, applied, before, this.options.deviceId, this.now())
          this.recordApplyOutcomes(batch.upserts, applyResult)
        }
        await this.saveState()

        return settled
      } catch (error) {
        await staging.recover(this.state, this.gate)
        throw error
      }
    })
  }

  /** 拒绝指定可执行资产，清除其暂存待应用载荷。 */
  async rejectExecutables(ids: readonly string[]): Promise<PendingExecutableApproval[]> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const rejected = await this.gate.reject(
        staging.selectedIds(this.state, this.pendingApprovals(), ids),
      )
      for (const item of rejected) {
        const conflict = this.latestUnresolvedConflict(item.domain, item.itemId)
        if (conflict) delete conflict.pendingChoice
        staging.reject(this.state, item.id)
      }
      if (rejected.length > 0) await this.saveState()
      return rejected
    })
  }

  private visibleConflicts(): PersistedConflictCopy[] {
    // The gate is saved separately. If a write failed after approval, allow a retry here.
    return openConflicts(this.state.conflicts).filter(
      (c) =>
        !c.pendingChoice || this.gate.get(approvalIdFor(c.domain, c.itemId))?.status !== 'pending',
    )
  }

  /** 列出所有尚未解决的并发冲突副本。 */
  async listConflicts(): Promise<SyncConflictCopy[]> {
    if (await this.whyUnread()) return []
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
    if (await this.whyUnread()) return false
    return (
      this.state.conflicts.some((c) => !c.resolved && c.remoteDeviceId) ||
      Object.values(this.state.noticeGroups).some(
        ({ notice }) => notice.targetDeviceId === this.options.deviceId,
      )
    )
  }

  async listPeerConflictNotices(): Promise<{ id: string; sourceDeviceId: string; slot: string }[]> {
    if (await this.whyUnread()) return []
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
    options?: GateEvaluationOptions,
  ) {
    if (!this.requireExecutableGate || source === this.options.deviceId) return null
    const candidate = inspectExecutableCandidate(domain, itemId, value, source)
    return candidate ? this.gate.evaluate(candidate, options) : null
  }

  private supportsBoth(conflict: SyncConflictCopy): boolean {
    if (conflict.domain === 'settings') return joinedTexts(conflict) !== null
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
    // The service pins the visible pair. Direct callers pin it before entering the queue.
    choiceId = skillChoiceId(this.state.conflicts.find((c) => c.id === conflictId)),
  ): Promise<SyncConflictCopy> {
    const resolve = this.conflictResolution(conflictId, strategy, customValue, pluginChoiceCurrent)
    return this.runSerialized(async () => {
      if (!this.disposed) await this.ensureLoaded()
      const asked = this.state.conflicts.find((c) => c.id === conflictId)
      if (asked?.domain === 'skills' && choiceId && choiceId !== skillChoiceId(asked)) {
        return this.publicConflictCopy(asked)
      }
      const twin = asked && twinConflict(this.state.conflicts, asked)
      const resolved = await resolve()
      // The user sees a bookmark once. What was chosen is here now, so the other of its two
      // domains keeps it, whatever version of it the cloud has there.
      if (twin && resolved.resolved) {
        const isSame = twin.remoteChecksum === resolved.remoteChecksum
        await this.conflictResolution(twin.id, isSame ? strategy : 'local', customValue)()
      }
      return resolved
    })
  }

  /** Run in the same serialized operation as the user choice or the subsequent approval. */
  private conflictResolution(
    conflictId: string,
    strategy: ConfigSyncConflictStrategy | 'custom',
    customValue?: unknown,
    pluginChoiceCurrent:
      PluginChoiceCheck | null | undefined = this.options.adapter.capturePluginVersions?.(),
    approvals?: PendingExecutableApproval[],
  ): () => Promise<SyncConflictCopy> {
    return async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      const conflict = this.state.conflicts.find((c) => c.id === conflictId)
      if (!conflict) throw new Error(`Sync conflict not found: ${conflictId}`)
      if (conflict.resolved) throw new Error('This conflict is settled already')
      if (conflict.domain === 'settings') {
        return this.settleSettingConflict(conflict, strategy, customValue)
      }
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
      const local = await this.readLocal(this.state)
      const { domain, itemId, remoteValue, remoteDeviceId } = conflict
      const approvalId = approvalIdFor(domain, itemId)
      let approvedMcp: unknown
      if (approvals && !local.gaps.has(domain, itemId)) {
        if (domain === 'mcp') {
          approvedMcp = staging.approvalValue(
            { domain, localMcp: conflict.pendingChoice?.localMcp, value: remoteValue },
            local.exported.mcp[itemId],
          )
          if (approvedMcp === null) {
            delete conflict.pendingChoice
            await this.saveState()
            return this.publicConflictCopy(conflict)
          }
        } else approvals.push(...(await this.gate.approve([approvalId])))
      }
      if (strategy === 'both' && !this.canKeepBoth(conflict, local)) {
        // Do not recreate an original that disappeared while its copy waited for approval.
        throw new Error('This item cannot be kept twice')
      }
      for (const { domain, itemId, encryptedValues } of conflicts) {
        // Even the local choice writes the saved value back when the current one is missing.
        if (domain !== 'settings' && local.gaps.has(domain, itemId)) {
          throw new Error('This item cannot be read on this computer right now')
        }
        if (encryptedValues) throw new Error('The versions of this secret cannot be read right now')
      }
      if (pair && local.gaps.has(pair.provider.domain, pair.provider.itemId)) {
        throw new Error('This item cannot be read on this computer right now')
      }
      if (strategy === 'remote' && refreshSkillChoice(conflict, local, this.now)) {
        delete conflict.pendingChoice
        await this.saveState()
        return this.publicConflictCopy(conflict)
      }
      if (!approvedMcp && (strategy === 'remote' || strategy === 'both')) {
        const decision = await this.evaluateRemote(domain, itemId, remoteValue, remoteDeviceId, {
          reconsiderRejected: true,
        })
        if (decision && !decision.allowed) {
          // The conflict already holds the value. Do not release it for upload while waiting.
          delete this.state.stagedExecutables[approvalId]
          conflict.pendingChoice = {
            id: randomUUID(),
            strategy,
            ...(domain === 'mcp' ? { localMcp: local.exported.mcp[itemId] ?? null } : {}),
          }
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
          taken: syncedCopyIds(domain, this.state),
        })
      }

      const sides = conflicts.map((c) => {
        const current =
          c.domain !== 'settings' ? exportedItem(local.exported, c.domain, c.itemId) : undefined
        const isRemovedHere = current === undefined && c.localChecksum === 'deleted'
        // A key that is missing or not in use here is none to choose, nor a deletion to pass on.
        const isUnused =
          pair !== null &&
          c.domain === 'secrets' &&
          !isRemovedHere &&
          (current === undefined || (local.providers.get(pair.provider.itemId)?.isKeyHeld ?? true))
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
              ? (approvedMcp ?? conflict.remoteValue)
              : customValue
        let remoteBase = approvedMcp ? conflict.remoteChecksum : undefined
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
              remoteBase = conflict.remoteChecksum
              chosenValue = {
                kind: 'plugin_secret',
                pluginId,
                sourceId: (conflict.remoteValue as { sourceId?: string }).sourceId,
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
            hasReplacements: true,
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
            // yuyu: this provider was kept over the cloud's. The computer that sent that one does so
            // once more after its update, with the fields added since: no reason to ask again. Nor is
            // it that the values of an MCP server may go to its new address there.
            const isSentAgain =
              (pair && !isKeyOfProvider) || conflict.itemId.startsWith('mcp-values:')
            const declined =
              isSentAgain && conflict.remoteValue !== null ? conflict.remoteChecksum : null
            // A remote choice may still include fields that only exist here.
            const baseChecksum =
              remoteBase ??
              (choice === 'remote'
                ? chosenChecksum
                : (declined ?? prev?.record.baseChecksum ?? null))
            if (checksumOf(current) !== chosenChecksum) {
              batch.upserts.push({
                domain: conflict.domain,
                itemId: conflict.itemId,
                value: structuredClone(chosenValue),
                replaces: true,
                ...(approvals ? { approved: true } : {}),
              })
            }
            nextItemState = {
              ...(choice === 'remote' ? conflict.beside : {}),
              ...(choice === 'local' ? { keyTargets: local?.keyTargets.get(conflict.itemId) } : {}),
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
                value: chosenValue,
                lamport,
                updatedAt: now,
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
      const source = asked === 'remote' ? remoteDeviceId : this.options.deviceId
      const names = await this.namesForCopies(local, batch.upserts)
      if (approvedMcp && approvals) approvals.push(...(await this.gate.approve([approvalId])))
      const applyResult =
        batch.upserts.length > 0 || batch.deletes.length > 0 || batch.providerKeyHolds?.length
          ? await this.applyLocally({
              ...batch,
              upserts: batch.upserts.map((item) =>
                this.withLocalContext(
                  local,
                  this.withBeside(item, settled.get(itemKey(item.domain, item.itemId))),
                  source,
                  names,
                ),
              ),
            })
          : undefined
      if (
        domain === 'skills' &&
        local.exported.skills[itemId]?.kind === 'custom' &&
        (await keepSkillChoiceOpen(
          conflict,
          batch,
          applyResult,
          () => this.readLocal(this.state),
          this.now,
        ))
      ) {
        delete conflict.pendingChoice
        await this.saveState()
        return this.publicConflictCopy(conflict)
      }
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
      // What could not be deleted would come back as new content, so the choice stays open.
      if (applyResult?.deletes?.some(projectDeletes.needsRetry)) {
        throw new SyncBackendError('write_failed', 'The deletion could not be made here')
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
      const open = openConflictNotices(this.state, this.options.deviceId)
      this.state.issues = this.state.issues.filter(
        ({ domain, itemId }) => !isConflictNoticeGroup(domain, itemId) || open.has(itemId),
      )
      await this.saveState()
      return resolvedCopy
    }
  }

  /** Applies the side of a setting the user chose; the next sync sends what the cloud lacks. */
  private async settleSettingConflict(
    conflict: PersistedConflictCopy,
    strategy: ConfigSyncConflictStrategy | 'custom',
    customValue: unknown,
  ): Promise<SyncConflictCopy> {
    const key = conflict.itemId
    const local = await this.readLocal(this.state)
    const whole = local.exported.settings[key]
    const value = chosenSetting(conflict, whole, strategy, customValue)
    const now = this.now()
    if (!sameValue(value, whole)) {
      await this.backupStore.createBackup({
        reason: 'pre-conflict-apply',
        domains: ['settings'],
        optionalDomains: { ...this.optionalDomains },
        itemCount: 1,
        hasReplacements: true,
        state: this.backupStateOf(local.exported, local.originals),
        now,
      })
      const batch = { settings: { [key]: value }, upserts: [], deletes: [] }
      const settings = this.withClearedModes(local, { batch, syncedModes: null })
      await this.applyLocally({ ...batch, settings })
    }
    const group = (this.state.settingsGroups[settingsGroupOf(key)] ??= {
      etag: null,
      revision: 0,
      fields: {},
    })
    this.state.lamport += 1
    conflict.resolved = true
    const { lamport } = this.state
    const { deviceId } = this.options
    const record = { value: structuredClone(value), lamport, updatedAt: now, deviceId }
    settleSetting(group, key, { ...record, merges: true }, this.state.conflicts)
    const open = openConflictNotices(this.state, this.options.deviceId)
    this.state.issues = this.state.issues.filter(
      ({ domain, itemId }) => !isConflictNoticeGroup(domain, itemId) || open.has(itemId),
    )
    await this.saveState()
    return this.publicConflictCopy(conflict)
  }

  /** 列出本地增量回滚快照列表。 */
  async listBackups(): Promise<SyncBackupSnapshot[]> {
    return this.backupStore.listBackups()
  }

  /** Tie successful command writes to their own snapshot, including after restarting. */
  private async withCommandRollback(round: SyncRound, first: LocalRead, incoming: IncomingChanges) {
    if (!this.enabledDomains.has('commands-roles')) {
      return this.applyIncoming(round, first, incoming)
    }
    const additions: CommandAdditions = {}
    incoming.batch.commandWrites = additions
    const latest = await this.applyIncoming(round, first, incoming)
    for (const id of Object.keys(additions)) {
      if (Object.hasOwn(first.exported['commands-roles'], id)) delete additions[id]
    }
    if (round.backup?.domains.includes('commands-roles')) {
      const receipts = (round.state.commandAdditions ??= {})
      receipts[round.backup.id] = additions
      const kept = new Set((await this.backupStore.listBackups()).map(({ id }) => id))
      for (const id of Object.keys(receipts)) if (!kept.has(id)) delete receipts[id]
    }
    return latest
  }

  /** 一键回滚到指定的本地快照状态。 */
  async rollback(snapshotId: string, options?: SyncRollbackOptions): Promise<SyncBackupSnapshot> {
    return this.runSerialized(async () => {
      if (this.disposed) throw new Error('Config sync manager has been disposed')
      await this.ensureLoaded()
      return this.backupStore.rollback(snapshotId, async (snapshotState, snapshot) => {
        this.checkLive()
        try {
          const result = await this.options.adapter.restoreBackupState(snapshotState, {
            domains: snapshot.domains,
            ...(snapshot.reason === 'pre-sync-apply' && {
              undoCommands: {
                dir: join(this.options.dataDir, 'backups', snapshot.id),
                added: this.state.commandAdditions?.[snapshot.id],
                retry: options?.retryItems,
              },
            }),
            optionalDomains: snapshot.optionalDomains ?? { ...this.optionalDomains },
            ...(options?.retryItems !== undefined ? { retryItems: options.retryItems } : {}),
          })
          assertSyncRollbackSucceeded(result, { snapshot })
        } catch (error) {
          if (error instanceof SyncRollbackError && !error.snapshot) {
            throw error.withSnapshot(snapshot)
          }
          throw error
        }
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
    delete state.exchanges
    state.vaultGeneration = newGeneration
    state.noticeGroups = {}
    state.cursor = 0
    // Any mode may have synced before, so one that was cleared since does not come back.
    state.syncedModes ??= modesIn(state.settingsGroups[settingsGroupOf(START_MODES)]?.fields)
    for (const group of Object.values(state.settingsGroups)) {
      group.etag = null
      group.revision = 0
      group.remoteItemId = undefined
      delete group.unanswered
      delete group.base
      delete group.history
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
      delete item.unanswered
      delete item.keptAfterDeparture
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
      const { automatic } = options
      const { result, rerun } = await this.syncRound(count === 1 ? options : { automatic })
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
    if (!options.automatic) resumeAll(this.state)

    // Everything pulled is staged on a draft until the backup and the local writes succeed, so
    // neither a failure nor a concurrent reader sees unapplied items or an advanced cursor.
    const draft = structuredClone(this.state)
    const round = this.newRound(masterKey, draft, options.automatic === true)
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
      if (await this.forgetLostContent(round.state, first.exported)) {
        round.hasForgotten = true
        first = await this.readLocal(round.state)
      }
      // An account that only this computer had is gone, so the synced choice counts again.
      const isReset = await settleLocalChoices(round.state, first.settings, {
        settingsSync: this.enabledDomains.has('settings'),
        apply: (settings) => this.applyLocally({ settings, upserts: [], deletes: [] }),
      })
      if (isReset) first = await this.readLocal(round.state)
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
      if (!round.hasForgotten && (await this.separateProviders(round, first, list.items))) {
        first = await this.readLocal(round.state)
        this.reconcileLocal(round, first, { includeUnknown: false, relearn })
      }

      const incoming = await this.pullChanges(round, first, list.items)
      if (incoming.wrongKey) return { result: this.keyMismatch(round), rerun: false }
      this.takeUnsetSettings(round.state, first, incoming.batch)
      takeLatestSend(round.state.settingsGroups.general?.fields, incoming.batch.settings)
      this.holdConflictedPreferences(round, incoming)
      const settings = Object.keys(incoming.batch.settings)
      const latest = await this.withCommandRollback(round, first, incoming).catch(
        async (error: unknown) => {
          await this.noteNotWritten(round.state, settings).catch(() => {})
          throw error
        },
      )
      delete round.state.retaken

      // Backup and local writes succeeded: the pulled metadata and the cursor become the state.
      const nextCursor = Math.max(round.state.cursor, list.nextCursor)
      round.state.cursor = round.reads.nextCursor(nextCursor)
      for (const removal of incoming.gateRemovals) {
        await this.gate.remove(removal.domain, removal.itemId)
      }
      this.checkLive()
      this.state = round.state
      this.notWritten.clear()
      if (this.cursorResetVersion === handledCursorResetVersion) this.pendingCursorReset = false
      committed = true

      pluginIds.matchPluginIds(latest.exported, round.state.items)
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
      const { items } = this.state
      tidyExchanges(this.state, round.now, (key) => items[key]?.pendingUpload === true)
      if (this.state.issues.some((i) => i.domain === 'settings' && i.reason === 'write_failed')) {
        await this.saveState(masterKey)
        this.runState = 'error'
        this.lastErrorCode = 'write_failed'
        this.lastError = 'Synced settings could not be written'
        const result = { ...this.roundResult('error', round), error: this.lastError }
        return { result, rerun: false }
      }
      if (round.rerun !== 'write') this.state.lastSyncAt = this.now()
      this.runState = 'idle'
      await this.saveState(masterKey)
      // Keep inputs for servers waiting for content, approval or a local write.
      const waits =
        round.reads.hasPending('mcp') ||
        Object.values(this.state.items).some(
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
      const status = code === 'pro_required' ? 'pro_required' : 'error'
      this.runState = status
      const isRefused =
        error instanceof SyncBackendError && (error.status === 401 || USER_ERRORS.has(error.code))
      return {
        result: {
          ...this.roundResult(status),
          error: this.lastError,
          ...(isRefused ? { needsUser: true } : {}),
        },
        rerun: false,
      }
    } finally {
      if (this.writeAbort === writes) this.writeAbort = null
    }
  }

  private newRound(
    masterKey: Uint8Array,
    state: PersistedSyncState,
    automatic: boolean,
  ): SyncRound {
    return {
      masterKey,
      state,
      now: this.now(),
      automatic,
      pulled: 0,
      pushed: 0,
      deleted: 0,
      conflicts: [],
      backup: null,
      issues: new Map(),
      rerun: false,
      hasForgotten: false,
      reads: new RemoteReads(this.backend),
      peerChanges: [],
      deferredSettings: new Set(),
    }
  }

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
    return { ...this.roundResult('locked', round), error: this.lastError, needsUser: true }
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
      round.hasForgotten = true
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
  private async forgetLostContent(
    state: PersistedSyncState,
    local: ExportedSyncItems,
  ): Promise<boolean> {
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
      if (isUnknown || (replaced.has(file) && !(recovered && file === 'settings.json'))) {
        delete settingsGroups[groupId]
        if (groupId === settingsGroupOf(START_MODES)) delete state.syncedModes
      }
    }
    // A clear cannot be told from a setting that went with the file.
    if (!recovered && gone.has('settings.json'))
      state.retaken = [...FIRST_START_SETTINGS, ...CLEARABLE_SETTINGS_KEYS]
    state.cursor = 0
    // Only the settings are in that file.
    if (!isUnknown && [...gone, ...replaced].every((file) => file === MEMORY_SETTINGS)) return true
    const isKept = (itemId: string): boolean => {
      if (recovered) return SINGLETON_ITEM_IDS.has(itemId)
      if (isUnknown || replaced.has('settings.json')) return false
      return gone.has('settings.json') ? itemId === PREFS_ITEM : SINGLETON_ITEM_IDS.has(itemId)
    }
    for (const [key, entry] of Object.entries(state.items)) {
      // An explicit uninstall still has a baseline even when the list of installations was lost.
      if (entry.pendingMemoryDelete || entry.keptAfterDeparture) continue
      if (wasUninstalled(entry.record, local)) continue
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
    pluginIds.matchPluginIds(exported, state.items)
    const settings = (raw.settings ?? {}) as Record<string, unknown>
    const unset = new Set([...(raw.unsetSettings ?? []), ...(state.retaken ?? [])])
    // An account of this computer alone is chosen for these, which says nothing about the others.
    const free = withoutLocalChoices(settings, knownPrefs)
    const hidden = Object.keys(knownPrefs).filter((key) => !Object.hasOwn(free, key))
    this.keepKnownPrefs(state, exported, new Set([...unset, ...hidden]), knownPrefs)
    const gaps = new SyncGaps(unreadGaps(raw, exported, state.items))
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
      exported.unavailableScopes = gapScopes
    }
    return {
      exported,
      bookmarks: raw.hostsNetwork?.sshBookmarks ?? raw.optional?.sshBookmarks,
      plugins: raw.plugins,
      settings,
      unset,
      knownPrefs,
      originals: localOriginals(raw),
      keyTargets: new Map(
        Object.entries(raw.secretsVault?.mcpTargets ?? {})
          .filter(([id]) => exported.secrets[`mcp-values:${id}`])
          .map(([id, targets]) => [`mcp-values:${id}`, withoutDigests(targets)]),
      ),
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
   * one this version cannot hold or writes differently is not one the user changed.
   */
  private keepKnownPrefs(
    state: PersistedSyncState,
    exported: ExportedSyncItems,
    unset: ReadonlySet<string>,
    known: Readonly<Record<string, unknown>>,
  ): void {
    const kept = Object.entries(known).filter(([key, value]) => {
      const here = exported.settings[key]
      return (
        unset.has(key) ||
        this.isHeld(state, HELD_PREF + key, here) ||
        this.isSameHere(key, value, here)
      )
    })
    if (kept.length === 0) return
    const prefs = exported['client-prefs']
    prefs[PREFS_ITEM] = {
      kind: 'client_prefs',
      fields: { ...prefs[PREFS_ITEM]?.fields, ...Object.fromEntries(kept) },
    }
  }

  /** The client preferences as last synced, unless they still wait to be written here. */
  private knownPrefs(state: PersistedSyncState): Record<string, unknown> {
    const entry = state.items[itemKey('client-prefs', PREFS_ITEM)]
    if (!entry || entry.record.deleted || entry.pendingApply || entry.conflictHold) return {}
    return (entry.record.value as Partial<PortableClientPrefsItem> | null)?.fields ?? {}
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

  /**
   * A provider here that never synced can share its id with another one in the cloud. It moves to an
   * id of its own first, so that both stay, each with its key. One that cannot move is left for the
   * merge, which asks. Returns whether any was tried, after which this computer is read again.
   */
  private async separateProviders(
    round: SyncRound,
    local: LocalRead,
    metas: readonly SyncRemoteItemMeta[],
  ): Promise<boolean> {
    const { adapter } = this.options
    if (!adapter.moveModelProvider) return false
    const { state } = round
    let hasTried = false
    for (const meta of metas) {
      if (meta.domain !== 'optional' || meta.deleted) continue
      const pair = providerPairOf(meta.domain, decodeSyncItemId(meta.itemId) ?? '')
      if (!pair) continue
      const { provider, key } = pair
      const here = exportedItem(local.exported, provider.domain, provider.itemId)
      if (here === undefined || !this.isItemEnabled(provider.domain, provider.itemId, here))
        continue
      const isUnsynced = [provider, key].every(
        ({ domain, itemId }) =>
          !local.gaps.has(domain, itemId) &&
          !this.hasUnresolvedConflict(domain, itemId, state) &&
          isNeverSynced(state.items[itemKey(domain, itemId)]),
      )
      if (!isUnsynced || this.isKeyHeld(local, key.domain, key.itemId)) continue

      const cloud = await this.fetchCloudItem(round, {
        remoteItemId: meta.itemId,
        record: provider,
      })
      if (!cloud) continue
      // It got there from here, before its answer was lost.
      if (arrivedBase(state.items[itemKey(provider.domain, provider.itemId)], cloud.record))
        continue
      let theirs: unknown
      try {
        const { value, deviceId } = cloud.record
        theirs = this.sanitizeIncomingItem(provider.domain, value, deviceId)
      } catch {
        // The pull does not take it either.
        continue
      }
      if (theirs === null || this.isFilledInOnly(local, provider.itemId, here, theirs)) continue
      // The same place with the same key is one provider, edited on both sides.
      if (hasSameHosts(here, theirs) && !(await this.hasOtherKey(round, local, key))) continue
      this.checkLive()
      hasTried = true
      try {
        await adapter.moveModelProvider(
          pair.id,
          `${pair.id.slice(0, 50)}-${randomUUID().slice(0, 8)}`,
        )
        delete state.localProviderKeys?.[key.itemId]
      } catch {
        // It is still here under its id, so the merge finds both.
      }
    }
    return hasTried
  }

  /** Whether the cloud has another key than this computer for the same provider. */
  private async hasOtherKey(
    round: SyncRound,
    local: LocalRead,
    key: ProviderPair['key'],
  ): Promise<boolean> {
    const mine = exportedItem(local.exported, key.domain, key.itemId)
    if (mine === undefined || !this.isItemEnabled(key.domain, key.itemId)) return false
    const cloud = await this.fetchCloudItem(round, { record: key })
    return cloud !== null && cloud.record.checksum !== checksumOf(mine)
  }

  /**
   * The agents whose start mode the cloud had before this round. Null when nothing tells, such as
   * after a loss.
   */
  private syncedModes({ state, hasForgotten }: SyncRound): ReadonlySet<string> | null {
    if (state.syncedModes) return new Set(state.syncedModes)
    const group = state.settingsGroups[settingsGroupOf(START_MODES)]
    const isNew = !group || isUnsyncedGroup(group)
    return isNew && !hasForgotten ? new Set() : null
  }

  private noteSyncedModes(
    state: PersistedSyncState,
    groupId: string,
    fields: ScalarFieldMap,
  ): void {
    if (groupId !== settingsGroupOf(START_MODES)) return
    // While this version cannot hold the cloud's modes, those here are not the ones it has.
    if (state.held?.[START_MODES] !== undefined) delete state.syncedModes
    else state.syncedModes = modesIn(fields)
  }

  /**
   * Notes that the cloud may have `entry` as it is here, since the answer to an upload can get
   * lost. Returns what takes the note back once an answer tells, or null when there was nothing to
   * note.
   */
  private noteSending(
    state: PersistedSyncState,
    entry: PersistedSettingsGroupState | PersistedItemState,
  ): (() => void) | null {
    const { unanswered } = entry
    const { syncedModes } = state
    if (entry === state.settingsGroups[settingsGroupOf(START_MODES)] && 'fields' in entry) {
      const known = syncedModes ?? (isUnsyncedGroup(entry) ? [] : null)
      const added = modesIn(entry.fields).filter((id) => !known?.includes(id))
      if (known && added.length > 0) state.syncedModes = [...known, ...added]
    }
    if (entry.etag === null) {
      const sum = 'fields' in entry ? computeSyncChecksum(entry.fields) : entry.record.checksum
      if (sum && !unanswered?.includes(sum)) entry.unanswered = [...(unanswered ?? []), sum]
    }
    if (entry.unanswered === unanswered && state.syncedModes === syncedModes) return null
    return () => {
      if (unanswered) entry.unanswered = unanswered
      else delete entry.unanswered
      if (syncedModes) state.syncedModes = syncedModes
      else delete state.syncedModes
    }
  }

  /**
   * Puts on disk what may leave in this round before any of it does, as the app can quit without an
   * answer. In memory each is noted when it leaves.
   */
  private async noteUploadsOnDisk(
    { state, masterKey }: SyncRound,
    entries: readonly (PersistedSettingsGroupState | PersistedItemState)[],
  ): Promise<void> {
    const notes = entries.flatMap((entry) => this.noteSending(state, entry) ?? [])
    if (notes.length === 0) return
    try {
      await this.saveState(masterKey)
    } finally {
      for (const takeBack of notes.reverse()) takeBack()
    }
  }

  /**
   * The providers and MCP servers here with a key the cloud does not have, or that nobody can read
   * now. Deleting one would lose its key for good, since backups leave keys out.
   */
  private unsyncedKeyOwners(state: PersistedSyncState, local: LocalRead): ReadonlySet<string> {
    const owners = new Set<string>()
    const check = (domain: CollectionDomain, itemId: string, keyId: string): void => {
      const key = exportedItem(local.exported, 'secrets', keyId)
      if (key === undefined && !local.gaps.has('secrets', keyId)) return
      const entry = state.items[itemKey('secrets', keyId)]
      const isSynced =
        key !== undefined &&
        (entry?.record.baseChecksum === checksumOf(key) ||
          // A newer one from the cloud waits to replace it.
          entry?.pendingLocalChecksum === this.choiceChecksum(local, keyId, key))
      if (!isSynced) owners.add(itemKey(domain, itemId))
    }
    for (const itemId of Object.keys(local.exported.optional)) {
      const pair = providerPairOf('optional', itemId)
      if (pair) check('optional', itemId, pair.key.itemId)
    }
    for (const itemId of Object.keys(local.exported.mcp)) {
      const [kind, ...id] = itemId.split(':')
      if (kind === 'server') check('mcp', itemId, `mcp-values:${id.join(':')}`)
    }
    return owners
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
      syncedModes: this.syncedModes(round),
      keyOwners: this.unsyncedKeyOwners(state, local),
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
    }
    for (const domain of CONFIG_SYNC_COLLECTION_DOMAINS) {
      for (const logical of Object.keys(local.exported[domain])) learn(domain, logical)
    }
    for (const item of local.gaps.listItems()) learn(item.domain, item.itemId)

    let undecryptable = 0
    const handleDeparture = projectDeletes.projectDepartures(
      metas,
      (m) => wireToLogical.get(itemKey(m.domain, m.itemId)),
      (m, id) => this.hasUnresolvedConflict(m.domain, id, state),
    )
    // Deletions come last: whether one only follows a project to its new key shows in the rest.
    const ordered = [...metas.filter((meta) => !meta.deleted), ...metas.filter((m) => m.deleted)]
    for (const meta of ordered) {
      this.checkLive()
      const logical =
        wireToLogical.get(itemKey(meta.domain, meta.itemId)) ?? decodeSyncItemId(meta.itemId)
      if (logical && handleDeparture(meta, logical, state, local.ranges)) continue
      if (
        !this.isItemEnabled(
          meta.domain,
          meta.domain === 'settings' ? meta.itemId : (logical ?? meta.itemId),
        )
      )
        continue
      const outcome =
        meta.domain === 'settings'
          ? await this.pullSettingsGroup(round, local, incoming, meta, logical)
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
    // Older versions saved these errors and advanced the cursor past the notices.
    for (const { domain, remoteItemId, reason } of state.remoteIssues) {
      if (!state.keyConfirmed || reason !== 'undecryptable') continue
      if (!isConflictNoticeGroup(domain, remoteItemId)) continue
      // A retry beyond the cursor must not stall unrelated transfers.
      const result = await this.pullConflictNotice(round, remoteItemId).catch(() => 'skipped')
      if (result === 'merged') this.clearRemoteIssue(state, domain, remoteItemId)
    }
    // One broken item is an issue; a key that never opened anything is the wrong key.
    incoming.wrongKey = undecryptable > 0 && !state.keyConfirmed
    return incoming
  }

  private async pullConflictNotice(
    round: SyncRound,
    groupId: string,
    meta?: SyncRemoteItemMeta,
  ): Promise<PullOutcome> {
    const { state } = round
    const known = state.noticeGroups[groupId]
    if (meta && !meta.deleted && known && isSameRevision(known, meta)) return 'skipped'
    const item = meta?.deleted ? null : await round.reads.get('settings', groupId, meta?.revision)
    if (item === 'blob_pending') return 'skipped'
    if (!item || (item !== 'blob_missing' && item.deleted)) {
      delete state.noticeGroups[groupId]
      return 'merged'
    }

    const { etag, revision } =
      item === 'blob_missing' ? (meta ?? known ?? { etag: null, revision: 0 }) : item
    if (item !== 'blob_missing') {
      const data = this.decryptRemote<SyncedSettingsGroupPayload>(round, 'settings', groupId, item)
      // Storage plugins can represent a missing blob with unreadable ciphertext.
      if (!data && !state.keyConfirmed) return 'undecryptable'
      const notice = data && readConflictNotice(groupId, data)
      if (notice) {
        if ([notice.sourceDeviceId, notice.targetDeviceId].includes(this.options.deviceId)) {
          state.noticeGroups[groupId] = { etag, revision, notice }
        }
        return 'merged'
      }
      // A reserved ID alone never authorizes overwriting actual settings or an unknown format.
      if (data && !isEmptyNoticeGroup(groupId, data)) {
        return known?.notice.sourceDeviceId === this.options.deviceId ||
          openConflictNotices(state, this.options.deviceId).has(groupId)
          ? 'invalid'
          : 'merged'
      }
    }
    // Older clients can restore a missing blob as an empty group. Only the sender
    // repairs it. Readers retain a previous notice until a deletion confirms withdrawal.
    const own = known?.notice ?? openConflictNotices(state, this.options.deviceId).get(groupId)
    if (own?.sourceDeviceId === this.options.deviceId) {
      state.noticeGroups[groupId] = { etag, revision, notice: own, pendingUpload: true }
    }
    return 'merged'
  }

  /**
   * Whether an earlier version wrote a list that is also a client preference. It replaced the list
   * as a whole, and the preferences ask when both sides changed it.
   */
  private isWholePreference(key: string, record: { merges?: true } | undefined): boolean {
    if (record?.merges || !this.enabledDomains.has('client-prefs')) return false
    return (CLIENT_PREFS_KEYS as readonly string[]).includes(key)
  }

  /** Whether the settings were part of the last round, whose state this is until one commits. */
  private hadSettings(): boolean {
    return this.state.coverage?.includes('settings') === true
  }

  private async pullSettingsGroup(
    round: SyncRound,
    local: LocalRead,
    incoming: IncomingChanges,
    meta: SyncRemoteItemMeta,
    knownLogical: string | null,
  ): Promise<PullOutcome> {
    const { state } = round
    if (isConflictNoticeGroup('settings', meta.itemId))
      return this.pullConflictNotice(round, meta.itemId, meta)
    if (meta.deleted) return 'skipped'
    const known = state.settingsGroups[knownLogical ?? meta.itemId]
    if (known && isSameRevision(known, meta)) return 'skipped'
    const fetched = await round.reads.get('settings', meta.itemId, meta.revision)
    if (fetched === 'blob_pending') return 'skipped'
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
    const previous = state.settingsGroups[groupId]
    const chosen = Object.entries(local.exported.settings).filter(([key]) => !local.unset.has(key))
    const { etag, revision } = fetched
    const cloud = { etag, revision, remoteItemId: meta.itemId, fields: payload.fields }
    const taken = takeCloudGroup(groupId, previous, cloud, {
      // Without a state nothing tells what is new here from what was deleted elsewhere since.
      chosen: round.hasForgotten ? {} : Object.fromEntries(chosen),
      hadSettings: this.hadSettings(),
      syncedModes: incoming.syncedModes,
      open: state.conflicts,
      isMerged: (key) => mergesSetting(key) && !this.isWholePreference(key, payload.fields[key]),
      lamport: state.lamport,
      now: round.now,
      deviceId: this.options.deviceId,
    })
    state.lamport = taken.nextLamport
    state.settingsGroups[groupId] = taken.group
    round.conflicts.push(...taken.opened)
    this.noteSyncedModes(state, groupId, payload.fields)
    for (const key of taken.changedKeys) {
      const record = taken.group.fields[key]
      if (!record || record.deleted) continue
      // A clear is not about a value the cloud never had, unless that may be an old one.
      const isUnsyncedHere = !previous?.fields[key] && !round.hasForgotten
      if (isUnsyncedHere && isClearedSetting(key, record.value)) continue
      incoming.batch.settings[key] = structuredClone(record.value)
    }
    return 'merged'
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
      round.reads.holdCursor(meta.revision)
      return 'skipped'
    }
    if (knownLogical !== null) {
      const known = state.items[itemKey(domain, knownLogical)]
      // This computer's own write coming back, or one it has already taken.
      const isTaken =
        known &&
        !known.gated &&
        (!known.pendingApply || (round.automatic && waitingForDownload(known, now))) &&
        !known.reread
      if (isTaken && isSameRevision(known, meta)) {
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

    const fetched = await round.reads.get(domain, meta.itemId, meta.revision)
    if (fetched === 'blob_pending') return 'skipped'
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
    decrypted.value = receivedItem(decrypted)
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
      round.reads.holdCursor(meta.revision)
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
      value: asSentHere(domain, value),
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
    if (existing && pluginIds.keepSecretOnReread(existing, remoteRecord, localValue)) {
      Object.assign(existing, remoteMeta)
      return 'merged'
    }
    const arrived = arrivedBase(existing, remoteRecord)
    if (existing && arrived) existing.record.baseChecksum = arrived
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

    const slot = approvalIdFor(domain, itemId)
    const prior = domain === 'mcp' ? state.stagedExecutables[slot] : undefined
    if (prior && merged.winner === 'local') {
      delete state.stagedExecutables[slot]
      incoming.gateRemovals.push({ domain, itemId })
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
        ...(existing?.writtenChecksum && !needsPush
          ? { writtenChecksum: existing.writtenChecksum }
          : {}),
        ...(needsPush ? { pendingUpload: true } : {}),
        record: merged.record,
      }
      return 'merged'
    }

    const contentChanged =
      existing?.gated === true ||
      existing?.pendingApply !== undefined ||
      checksumOf(localValue) !== merged.record.checksum
    const previous = existing?.pendingApply || existing?.gated ? undefined : existing?.record.value
    const change = { previous, local: localValue, incoming: value }
    if (contentChanged) {
      const decision = await this.evaluateRemote(domain, itemId, value, decrypted.deviceId, {
        change,
      })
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
            ...(domain === 'mcp'
              ? { localMcp: prior ? prior.localMcp : (local.exported.mcp[itemId] ?? null) }
              : {}),
            value: structuredClone(value),
            record: merged.record,
          }
        }
        return 'merged'
      }
    } else if (
      domain === 'mcp' &&
      this.requireExecutableGate &&
      decrypted.deviceId !== this.options.deviceId &&
      previous
    ) {
      // A remote project reset can match this computer exactly without writing anything.
      const candidate = inspectExecutableCandidate(domain, itemId, value, decrypted.deviceId)
      if (candidate) await this.gate.carryApproval(candidate, change)
    }

    if (prior) {
      delete state.stagedExecutables[slot]
      if (!inspectExecutableCandidate(domain, itemId, value, decrypted.deviceId))
        incoming.gateRemovals.push({ domain, itemId })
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
              : (projectDeletes.baseline(state, local, existing) ??
                this.choiceChecksum(local, itemId, localValue)),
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

  // Compare a deferred edit like unsynced content. A source tag alone would otherwise
  // match the old base and queue the whole group for upload. Defaults still yield.
  private localSideOf(
    round: SyncRound,
    domain: CollectionDomain,
    itemId: string,
    existing: PersistedItemState | undefined,
    localValue: unknown,
  ): CollectionItemRecord | null {
    if (existing && !pluginIds.hasDeferredSecretEdit(existing, localValue)) {
      if (localValue === undefined && pluginIds.isSecretRetry(existing)) return null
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
    if (existing && pluginIds.isSecretRetry(existing)) return false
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
    if (domain === 'plugins' && pluginIds.keepOtherPluginEntry(itemId, state.items)) {
      delete state.items[key]
      return 'merged'
    }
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
      // One from before what this computer last had there does not tell what it deleted.
      baseChecksum:
        existing && meta.revision >= existing.revision ? existing.record.baseChecksum : null,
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

    if (localValue === undefined && projectDeletes.defer(state, local, existing, tombstone, meta)) {
      state.items[key] = { ...remoteMeta, record: tombstone, pendingMemoryDelete: true }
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
    // The key would go with it and is nowhere else, so its user decides.
    const holdsKey = incoming.keyOwners.has(key)
    const merged = mergeCollectionItem(
      holdsKey ? { ...side, baseChecksum: null } : side,
      holdsKey ? { ...tombstone, baseChecksum: null } : tombstone,
      { now },
    )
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

  /** Items taken before that could not be written here then. */
  private pendingRetries(round: SyncRound, local: LocalRead, batch: SyncApplyBatch): SyncUpsert[] {
    const inBatch = new Set(
      [...batch.upserts, ...batch.deletes].map((item) => itemKey(item.domain, item.itemId)),
    )
    const retries: SyncUpsert[] = []
    for (const [key, entry] of Object.entries(round.state.items)) {
      if (!entry.pendingApply || round.reads.isItemPending(entry)) continue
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
      if (inBatch.has(key) || (round.automatic && waitingForDownload(entry, round.now))) continue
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
   * The last snapshot of the same kind when it holds the same already, as while a change that cannot
   * be written here is tried again and again: its copies would push out all the others.
   */
  private async sameSnapshot({
    domains,
    optionalDomains,
    hasDeletions,
    hasReplacements,
    automatic,
    state,
    now,
  }: Pick<SyncBackupSnapshot, 'domains' | 'optionalDomains'> & {
    hasDeletions: boolean
    hasReplacements: boolean
    automatic: boolean
    state: ExportedSyncItems
    now: number
  }): Promise<SyncBackupSnapshot | null> {
    const last = (await this.backupStore.listBackups()).find(
      (snapshot) => Boolean(snapshot.automatic) === automatic,
    )
    if (!last || now - last.createdAt >= SAME_SNAPSHOT_MS) return null
    if (hasDeletions && !last.hasDeletions) return null
    if (hasReplacements && !last.hasReplacements) return null
    if (!domains.every((domain) => last.domains.includes(domain))) return null
    if (!isDeepStrictEqual(last.optionalDomains, optionalDomains)) return null
    const stored = await this.backupStore.readBackup(last.id).catch(() => null)
    return stored && computeSyncChecksum(stored.state) === computeSyncChecksum(state) ? last : null
  }

  // Read again after the slow snapshot to catch edits, then after the write to see what landed.
  private async applyIncoming(
    round: SyncRound,
    first: LocalRead,
    incoming: IncomingChanges,
  ): Promise<LocalRead> {
    const { state } = round
    const { batch } = incoming
    if (this.enabledDomains.has('memory')) projectDeletes.retry(state, first, incoming, round.reads)
    const retries = this.pendingRetries(round, first, batch)
    this.dropUnknownValues(state, first, batch, retries)
    await this.holdProviderPairs(round, first, incoming, retries)
    this.matchKeys(state, first, batch, retries)
    const changes = (): number =>
      Object.keys(batch.settings).length +
      batch.upserts.length +
      batch.deletes.length +
      (batch.providerKeyHolds?.length ?? 0)
    if (changes() + retries.length === 0) {
      const asksAboutMode = round.conflicts.some(
        (c) => c.domain === 'settings' && c.itemId === START_MODES && c.remoteValue === null,
      )
      return asksAboutMode ? this.readLocal(state, first.knownPrefs) : first
    }

    const backUp = async (local: LocalRead, upserts: readonly SyncUpsert[]): Promise<void> => {
      const settingsCount = Object.keys(batch.settings).length
      const items = [...upserts, ...batch.deletes].filter((item) => item.domain !== 'secrets')
      const domains = new Set<ConfigSyncDomain>(items.map((item) => item.domain))
      if (settingsCount > 0) domains.add('settings')
      if (domains.size === 0) return
      const params = {
        reason: 'pre-sync-apply',
        domains: [...domains],
        optionalDomains: { ...this.optionalDomains },
        itemCount: settingsCount + items.length,
        hasDeletions: batch.deletes.some(({ domain }) => domain !== 'secrets'),
        hasReplacements:
          upserts.some((item) => replacesItem(local.exported, item)) ||
          Object.entries(batch.settings).some(
            ([key, value]) =>
              !local.unset.has(key) && losesContent(key, local.exported.settings[key], value),
          ),
        automatic: round.automatic,
        state: this.backupStateOf(local.exported, local.originals),
        now: round.now,
      }
      const same = await this.sameSnapshot(params)
      this.checkLive()
      round.backup = same ?? (await this.backupStore.createBackup(params))
    }

    const names = await this.namesForCopies(first, [...batch.upserts, ...retries])
    // A retry alone often changes nothing, and a backup of nothing would push out a real one.
    const pulledChanges = changes()
    if (pulledChanges > 0) await backUp(first, [...batch.upserts, ...retries])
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
    batch.upserts = pluginIds.latestUpdates([...batch.upserts, ...retried], state.items)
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

    const result = await this.applyLocally({
      ...batch,
      settings: this.withClearedModes(before, incoming),
      expectedMemories: before.exported.memory,
      expectedRunningSend: before.exported.settings['general.runningSend.choice'],
      upserts: batch.upserts.map((item) => {
        const entry = state.items[itemKey(item.domain, item.itemId)]
        return this.withLocalContext(
          before,
          this.withBeside(item, entry),
          entry?.record.deviceId,
          names,
        )
      }),
    })
    const applied = this.recordApplyOutcomes(batch.upserts, result, state)
    for (const { key, status } of result?.settings ?? []) {
      if (status === 'applied') continue
      // A cleared mode needs the previous set of synced agents to be cleared again on retry.
      if (key === START_MODES) throw new SyncBackendError('write_failed', 'Cannot save start modes')
      // Retry from the cloud record while the pre-write value stays unchanged here.
      const held = (state.held ??= {})
      held[key] = checksumOf(valueHere(before, key))
      if (Object.hasOwn(this.knownPrefs(state), key)) held[HELD_PREF + key] = held[key]
      this.addIssue(round, 'settings', key, 'write_failed')
    }
    if (pulledChanges === 0) {
      const landed = retried.filter((item) => applied.has(itemKey(item.domain, item.itemId)))
      if (landed.length > 0) await backUp(before, landed)
    }
    for (const outcome of result?.deletes ?? []) {
      const key = itemKey(outcome.domain, outcome.itemId)
      const previous = incoming.touched.get(key)
      if (outcome.status === 'applied') continue
      // Keep the remote deletion for conflict resolution against the new local read.
      if (outcome.domain === 'memory' && outcome.reason === 'local_change') continue
      if (outcome.reason !== 'single_host_local_owner') {
        const isDue =
          projectDeletes.needsRetry(outcome) || outcome.reason === 'plugin_field_conflict'
        const entry = state.items[key]
        if (isDue && entry?.record.deleted) this.postpone(round, incoming, key, entry)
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
    const outcomes = [...(result?.upserts ?? []), ...(result?.deletes ?? [])]
    for (const { domain, itemId, reason } of outcomes) {
      if (domain !== 'skills' && domain !== 'mcp' && domain !== 'memory') continue
      if (reason !== 'local_change' || after.gaps.has(domain, itemId)) continue
      if (domain === 'memory') {
        const write = writes.find((item) => item.domain === domain && item.itemId === itemId)
        if (write && !this.settleOtherKey(round, after, incoming, writes, write)) continue
      }
      const entry = state.items[itemKey(domain, itemId)]
      if (!entry) continue
      const action = settleSkillChange(entry, before, after)
      if (action === 'retry') round.rerun ||= 'folder'
      if (action === 'conflict')
        this.keepConcurrentChange(round, entry, exportedItem(after.exported, domain, itemId))
    }
    this.checkLanded(round, before, after, incoming, applied)
    return after
  }

  /**
   * Clear absent entries by name. Keep start modes known only to this device. When we cannot
   * tell which those are, honor the removal so access taken back elsewhere does not return.
   */
  private withClearedModes(
    local: LocalRead,
    { batch, syncedModes }: Pick<IncomingChanges, 'batch' | 'syncedModes'>,
  ): SyncApplyBatch['settings'] {
    const settings = { ...batch.settings }
    for (const key of [START_MODES, 'atLimit']) {
      const modes = settings[key]
      const here = local.exported.settings[key]
      if (!isFields(modes) || !isFields(here)) continue
      const next = { ...modes }
      for (const id of Object.keys(here)) {
        if (key === START_MODES && syncedModes && !syncedModes.has(id)) continue
        if (!Object.hasOwn(modes, id)) next[id] = null
      }
      settings[key] = next
    }
    return settings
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

  // Keep the cloud value in the group while its scalar setting awaits a choice.
  // This lets other edits sync without feeding either copy back as a new edit.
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
      const outgoing = outgoingFields(group, round.state.conflicts)
      if (computeSyncChecksum(outgoing) === computeSyncChecksum(cloud ?? {})) {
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
      // A peer that writes only preferences leaves the group at the pre-write value.
      const retryPref =
        state.held?.[key] !== undefined && this.isHeld(state, HELD_PREF + key, record?.value)
      const value = record && !record.deleted && !retryPref ? record.value : prefs[key]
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
   * and this version cannot hold, does not know or writes differently stays in place.
   */
  private ownSetting(state: PersistedSyncState, local: LocalRead, key: string): unknown {
    const value = local.exported.settings[key]
    const field = state.settingsGroups[settingsGroupOf(key)]?.fields[key]
    const known = field && !field.deleted ? field.value : undefined
    const knownFields = isFields(known) ? known : {}
    if (known !== undefined && this.isHeld(state, key, value)) return known
    if (!PORTABLE_SETTINGS_SECTIONS.has(key)) {
      if (this.isSameHere(key, known, value)) return known
      if (key === 'atLimit' && isFields(value) && !local.unset.has(key)) {
        return portableAtLimit(value, knownFields)
      }
      return local.unset.has(key) ? undefined : value
    }
    if (!isFields(value)) return undefined
    const own = Object.entries(value).filter(([part, chosen]) => {
      const name = `${key}.${part}`
      if (local.unset.has(name)) return false
      if (!Object.hasOwn(knownFields, part)) return true
      return !this.isHeld(state, name, chosen) && !this.isSameHere(name, knownFields[part], chosen)
    })
    if (own.length === 0) return known
    return { ...knownFields, ...Object.fromEntries(own) }
  }

  private isSameHere(name: string, known: unknown, value: unknown): boolean {
    return isSameHere(this.options.adapter, name, known, value)
  }

  private isHeld(state: PersistedSyncState, name: string, value: unknown): boolean {
    return isHeld(this.options.adapter, state, name, value)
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
    if (name === START_MODES) delete state.syncedModes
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
    // A computer whose preferences wait for the user sends what else changes there as a setting.
    // One that syncs no settings counts lower, so only a value new to both is the newer one.
    const prefsClock = state.items[itemKey('client-prefs', PREFS_ITEM)]?.record.lamport ?? Infinity
    const lastPrefs = this.enabledDomains.has('settings') ? this.knownPrefs(this.state) : {}
    const isNewerSetting = (key: string): boolean => {
      const setting = state.settingsGroups[settingsGroupOf(key)]?.fields[key]
      if (!setting || setting.lamport <= prefsClock || !Object.hasOwn(lastPrefs, key)) return false
      return !sameValue(setting.value, lastPrefs[key])
    }
    for (const upsert of [...batch.upserts, ...retries]) {
      const prefs = upsert.value as Partial<PortableClientPrefsItem> | null
      if (upsert.itemId !== PREFS_ITEM || !isFields(prefs?.fields)) continue
      const taken = Object.entries(prefs.fields).filter(
        ([key, value]) =>
          !isNewerSetting(key) && this.takesSetting(state, local, `${HELD_PREF}${key}`, value),
      )
      upsert.value = { ...prefs, fields: Object.fromEntries(taken) }
    }
  }

  /** So that a setting changed after this round failed still wins over what the round had seen. */
  private async noteNotWritten(state: PersistedSyncState, keys: readonly string[]): Promise<void> {
    if (keys.length === 0 || this.isStopped()) return
    // Read again, since some of them may have been written before the round failed.
    const { exported } = await this.readLocal(state)
    for (const key of keys) {
      const checksum = checksumOf(exported.settings[key])
      this.notWritten.set(key, { checksum, lamport: state.lamport })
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
      // Choosing quick reply removes the legacy parent. That disappearance is a local edit.
      if (
        key === 'general.runningSend' &&
        before.exported.settings['general.runningSend.choice'] === 'quickReply'
      ) {
        delete batch.settings[key]
        continue
      }
      const current = this.ownSetting(state, before, key)
      if (current === undefined) continue
      delete batch.settings[key]
      const groupId = settingsGroupOf(key)
      const group = state.settingsGroups[groupId]
      if (!group) continue
      const here = before.exported.settings[key]
      if (mergesSetting(key) && !this.isHeld(state, key, here)) {
        const late = takeLateChange(group, key, {
          before: first.exported.settings[key],
          current: here,
          open: state.conflicts,
          hasSynced: hasSyncedGroup(this.state.settingsGroups[groupId], this.hadSettings()),
          lamport: state.lamport,
          now: round.now,
          deviceId: this.options.deviceId,
        })
        state.lamport = late.nextLamport
        round.conflicts.push(...late.opened)
        const value = structuredClone(group.fields[key]!.value)
        if (sameValue(value, here)) continue
        const merged = { settings: { [key]: value }, upserts: [], deletes: [] }
        this.dropUnknownValues(state, before, merged, [])
        Object.assign(batch.settings, merged.settings)
        continue
      }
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
    if (entry.record.deleted && now === null && incoming.touched.get(key)?.pendingMemoryDelete) {
      this.postpone(round, incoming, key, entry)
      return false
    }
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
    round: Pick<SyncRound, 'state' | 'now' | 'conflicts'>,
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
    round.reads.holdCursor(entry.revision)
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

  /** A provider or the values of an MCP server as they are written here, with what stands beside. */
  private withBeside(item: SyncUpsert, beside: BesideItem | undefined): SyncUpsert {
    if (item.domain === 'secrets' && item.itemId.startsWith('mcp-values:')) {
      return { ...item, value: { ...(item.value as object), targets: beside?.keyTargets } }
    }
    const { editedModels, presetOrigins } = item.domain === 'optional' ? (beside ?? {}) : {}
    if (!editedModels && !presetOrigins) return item
    return { ...item, value: { ...(item.value as object), editedModels, presetOrigins } }
  }

  /** The names of the account's computers, asked for only when a routine is new to this one. */
  private async namesForCopies(
    local: LocalRead | null,
    upserts: readonly SyncUpsert[],
  ): Promise<ReadonlyMap<string, string>> {
    const isCopy = (item: SyncUpsert): boolean =>
      isRoutineItem(item) &&
      local !== null &&
      exportedItem(local.exported, item.domain, item.itemId) === undefined
    if (!upserts.some(isCopy)) return new Map()
    return (await this.options.deviceNames?.()) ?? new Map()
  }

  /** Pulls and explicit choices must check the version seen at the start of that write. */
  private withLocalContext(
    local: LocalRead,
    item: SyncUpsert,
    deviceId: string | null | undefined,
    names: ReadonlyMap<string, string>,
  ): SyncUpsert {
    const skill = item.domain === 'skills' ? local.exported.skills[item.itemId] : undefined
    if (skill?.kind === 'custom') {
      return { ...item, expectedSkillDigest: customSkillFilesDigest(skill.files) }
    }
    if (!isRoutineItem(item) || deviceId === this.options.deviceId) return item
    const known = deviceId && deviceId !== 'remote' ? deviceId : null
    const syncedFrom: RoutineSource = { deviceId: known, name: (known && names.get(known)) || null }
    return { ...item, value: { ...(item.value as object), syncedFrom } }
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
    entry: Pick<PersistedItemState, 'remoteItemId'> & {
      record: Pick<CollectionItemRecord, 'domain' | 'itemId'>
    },
  ): Promise<(Pick<PersistedItemState, 'etag' | 'revision' | 'record'> & BesideItem) | null> {
    const { itemId } = entry.record
    const domain = entry.record.domain as CollectionDomain
    const wireItemId = entry.remoteItemId ?? encodeSyncItemId(itemId)
    const fetched = await round.reads.get(domain, wireItemId)
    if (fetched === 'blob_pending') return null
    if (fetched === null || fetched === 'blob_missing' || fetched.deleted) return null
    const payload = this.decryptRemote<SyncedCollectionItemPayload>(
      round,
      domain,
      wireItemId,
      fetched,
    )
    if (!payload || (payload.itemId && payload.itemId !== itemId)) return null
    const { lamport, updatedAt, deviceId, baseChecksum } = payload
    const value = receivedItem(payload)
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
        value: asSentHere(domain, value),
        lamport,
        updatedAt,
        deviceId,
        baseChecksum,
      }),
    }
  }

  /** Keeps `mine` here and asks the user between it and the cloud's record in `entry`. */
  private holdConflict(
    round: Pick<SyncRound, 'state' | 'now' | 'conflicts'>,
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
        round.reads.holdCursor(entry.revision)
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
        this.noteWritten(entry, landed)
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
      round.reads.holdCursor(entry.revision)
      const previous = incoming.touched.get(key)
      if (previous) state.items[key] = previous
    }
  }

  /**
   * Notes what this computer made of an item it was just given, when that reads differently. The
   * difference is not the user's, so it does not go back and make the other computer answer.
   */
  private noteWritten(entry: PersistedItemState, landed: unknown): void {
    const { domain, itemId, value, checksum, deleted } = entry.record
    delete entry.writtenChecksum
    if (deleted || entry.pendingUpload || entry.preservedLocalChecksum !== undefined) return
    // Their own rules tell what of these the user changed.
    if (domain === 'secrets' || itemId === PREFS_ITEM || itemId.startsWith('model-provider:'))
      return
    if (TEXT_DOMAINS.has(domain)) return
    const here = withoutUnusedFields(landed, value)
    // An earlier version left out what the user chose here, which the others get again.
    if (hasMoreLaterFields(here, value)) return
    const written = computeSyncChecksum(here)
    if (written !== checksum) entry.writtenChecksum = written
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
    settleAgreedBookmarks(
      state,
      ({ domain, itemId }) =>
        domain === 'settings' ? null : checksumOf(exportedItem(local.exported, domain, itemId)),
      ({ domain, itemId }) => itemKey(domain, itemId),
    )
    if (this.enabledDomains.has('settings')) {
      for (const group of Object.values(state.settingsGroups)) keepCloudFields(group)
      const modesGroup = settingsGroupOf(START_MODES)
      const known = state.settingsGroups[modesGroup]
      // From before these were kept: what is uploaded and unchanged is what the cloud has.
      if (!state.syncedModes && known && known.etag !== null && !known.pendingUpload) {
        this.noteSyncedModes(state, modesGroup, known.fields)
      }
      // The pull may settle what conflicts, and then needs to know what the user changed here.
      const heldPrefs = includeUnknown ? this.conflictedPreferences(state) : undefined
      const send = runningSendFields(
        state.held?.['general.runningSend.choice'] === null
          ? undefined
          : state.settingsGroups.general?.fields,
      )
      for (const fieldKey of Object.keys(local.exported.settings)) {
        if (heldPrefs?.has(fieldKey)) continue
        const value = this.ownSetting(state, local, fieldKey)
        if (value === undefined) continue
        const groupId = settingsGroupOf(fieldKey)
        const existing = send[fieldKey] ?? state.settingsGroups[groupId]?.fields[fieldKey]
        if (!existing && !includeUnknown) continue
        // Never set as far as sync knows, so nothing was cleared.
        if ((!existing || existing.deleted) && isClearedSetting(fieldKey, value)) continue
        if (
          existing &&
          !existing.deleted &&
          computeSyncChecksum(existing.value) === computeSyncChecksum(value)
        ) {
          continue
        }
        const group = (state.settingsGroups[groupId] ??= { etag: null, revision: 0, fields: {} })
        const noted = this.notWritten.get(fieldKey)
        if (noted && noted.checksum !== checksumOf(local.exported.settings[fieldKey])) {
          state.lamport = Math.max(state.lamport, noted.lamport)
        }
        state.lamport += 1
        group.fields[fieldKey] = {
          value: structuredClone(value),
          lamport: state.lamport,
          updatedAt: now,
          deviceId: this.options.deviceId,
          ...(mergesSetting(fieldKey) ? { merges: true as const } : {}),
        }
        // The side here of what waits for the user stays here.
        const isHeld = this.hasUnresolvedConflict('settings', fieldKey, state)
        if (!isHeld || hasNews(group, state.conflicts)) group.pendingUpload = true
      }
      for (const [groupId, group] of Object.entries(state.settingsGroups)) {
        const inScope = (key: string): boolean => settingsGroupOf(key) === groupId
        trackSettingConflicts(state.conflicts, group, inScope, null, now)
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
      const seen = new Set<string>()
      for (const [itemId, value] of Object.entries(local.exported[domain])) {
        if (!this.isItemEnabled(domain, itemId, value) || local.gaps.has(domain, itemId)) continue
        seen.add(itemId)
        this.reconcileItem(round, local, domain, itemId, value, includeUnknown)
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
        if (domain === 'plugins' && pluginIds.installedAlias(entry, local.exported)) continue
        if (stagedBookmark(entry)) clearPendingApply(entry)
        if (entry.pendingApply && !pluginIds.uninstalledAlias(entry, local.exported)) {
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
        if (!this.canUploadDeletion(domain, itemId)) {
          if (!includeUnknown) pluginIds.retrySecret(state, entry, local, this.options.adapter)
          continue
        }
        if (domain === 'optional' && isRemoteOwnedSingleHostBot(entry.record.value, local.owner)) {
          // A non-Home Host must never emit a DELETE tombstone for another host's single-host Bot.
          entry.pendingApply = 'deferred'
          entry.pendingApplyReason = 'single_host_remote_owner'
          delete entry.pendingUpload
          continue
        }
        if (entry.keptAfterDeparture && mayStillExist(entry.record, local.exported, state.items))
          continue
        const optionalKey = domain === 'optional' ? optionalDomainKeyOf(itemId) : null
        if (
          (entry.etag === null && !entry.unanswered) ||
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
        if (domain === 'plugins' && this.isPluginLost(itemId, local.exported)) continue
        this.markDeleted(round, entry)
      }
    }
    if (this.enabledDomains.has('memory')) this.deleteOtherKeys(round, local)
    local.ranges.remember((state.places ??= {}))
  }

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
    if (!isSamePlace) return 'misplaced'
    // Its file may also have been moved or lost: the host tells what was deleted, by its name now.
    const { exported } = local
    const here = { ...entry.record, itemId: home.itemId }
    return exported.deletedMemories && mayStillExist(here, exported, state.items)
      ? 'kept'
      : 'deleted'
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

  /** Delete the memory under every project key so another computer cannot restore it. */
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

  /** When project folders share a name, an item can move to a longer key without being deleted. */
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
    const stays = projectDeletes.staysElsewhere(state, local.ranges, domain, itemId, home.itemId)
    if (home.itemId === itemId) {
      if (exportedItem(local.exported, domain, itemId) === undefined) return false
      if (!stays && domain === 'memory') return false
      if (existing?.record.deleted) delete state.items[key]
      else projectDeletes.noteDroppedKey(existing, meta.revision)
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
    if (!stays && domain === 'memory') {
      // The last copy in the cloud is gone, so the content here goes, under its own key.
      this.pullDeletion(round, local, incoming, meta, home.itemId)
    }
    return true
  }

  /**
   * Whether a provider here differs from `other` only in what the app filled in, not its user. What
   * an earlier version leaves out does not count either, since it would leave it out again.
   */
  private isFilledInOnly(
    local: LocalRead,
    itemId: string,
    value: unknown,
    other: unknown,
  ): boolean {
    const { models } = local.providers.get(itemId) ?? {}
    const [own, theirs] = [value, other].map(withoutLaterFields)
    return (
      !hasRivalFields(value, other) && isSameProviderChoice(own, theirs, models, editsIn(other))
    )
  }

  /** The checksum of what is here, which stays the same until its user changes it. */
  private choiceChecksum(local: LocalRead, itemId: string, value: unknown): string | null {
    if (value === undefined) return null
    const { models } = local.providers.get(itemId) ?? {}
    return computeSyncChecksum(providerChoiceOf(chosenFieldsOf(value), models))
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
    exported: unknown,
    includeUnknown: boolean,
  ): void {
    const { state, now } = round
    const key = itemKey(domain, itemId)
    const value = withoutUnusedFields(exported, state.items[key]?.record.value)
    const pending = state.items[key]
    settleBookmarkLogin(pending, local.bookmarks, value, computeSyncChecksum)
    if (pending?.pendingMemoryDelete) {
      if (computeSyncChecksum(value) !== pending.record.baseChecksum) {
        delete pending.pendingMemoryDelete
        this.keepConcurrentChange(round, pending, value)
      }
      return
    }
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
    const keyTargets = domain === 'secrets' ? local.keyTargets.get(itemId) : undefined
    const existing = state.items[key]
    // What the app filled in is no change of its user's, so it neither uploads nor conflicts.
    let rawChecksum: string | undefined
    const currentChecksum = (): string => (rawChecksum ??= computeSyncChecksum(value))
    const isOwn = existing?.record.deviceId === this.options.deviceId
    if (domain === 'secrets' && pluginIds.keepSecretSource(existing, local, isOwn, state)) return
    const checksum =
      existing &&
      ((domain === 'themes' && isDeepStrictEqual(value, existing.record.value)) ||
        (existing.preservedLocalChecksum !== undefined &&
          currentChecksum() === existing.preservedLocalChecksum) ||
        (existing.writtenChecksum !== undefined &&
          currentChecksum() === existing.writtenChecksum) ||
        (this.isFilledInOnly(local, itemId, value, existing.record.value) &&
          !hasLaterNews(value, existing.record.value, isOwn) &&
          !hasNewEdits(value, existing.record.value)))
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
        ...(keyTargets ? { keyTargets } : {}),
        record: activeRecord(null),
      }
      return
    }

    if (existing.pendingApply) {
      const choice = this.choiceChecksum(local, itemId, value)
      if (pluginIssue(existing.pendingApplyReason)) {
        delete existing.retryPluginAt
        delete existing.pendingApplyReason
        // Installed as asked, it takes the settings in the cloud, unless its user chose some here.
        if (local.exported.untouchedPlugins?.includes(itemId))
          existing.pendingLocalChecksum = choice
      }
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

    if (existing.keptAfterDeparture && projectDeletes.unchanged(existing, value, checksum)) return
    if (existing.record.deleted || existing.record.checksum !== checksum) {
      if (domain === 'client-prefs' && itemId === PREFS_ITEM && !existing.pendingUpload) {
        existing.preferenceBase = (existing.record.value as PortableClientPrefsItem | null)?.fields
      }
      if (!isOwn) noteAnswer(state, key)
      existing.record = activeRecord(existing.record.baseChecksum)
      if (keyOrigins) existing.keyOrigins = keyOrigins
      delete existing.keyTargets
      if (keyTargets) existing.keyTargets = keyTargets
      delete existing.moved
      delete existing.keptAfterDeparture
      delete existing.encryptedValue
      delete existing.preservedLocalChecksum
      delete existing.writtenChecksum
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
    if (keyTargets) {
      // As above, what the values of an old record were for is known here only.
      const joined = joinedKeyTargets((existing.keyTargets ??= keyTargets), keyTargets)
      if (joined) {
        existing.keyTargets = joined
        existing.pendingUpload = true
      }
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
      if (entry.conflictHold || entry.pendingMemoryDelete) continue
      if (this.hasUnresolvedConflict(entry.record.domain, entry.record.itemId, state)) continue
      confirmed[key] = entry.record
    }
    for (const key of pruneExpiredTombstones(confirmed, this.now()).prunedIds) {
      delete state.items[key]
    }
  }

  private sanitizeIncomingItem(
    domain: Exclude<ConfigSyncDomain, 'settings'>,
    received: unknown,
    sourceDeviceId: string,
  ): unknown | null {
    if (!received || typeof received !== 'object') return null
    const value = portableBookmark(received)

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
    return domain === 'plugins' ? pluginIds.withSyncedSource(value) : value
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
      })
    }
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
      })
    }
    for (const { pendingApplyReason: reason, record } of Object.values(round.state.items)) {
      if (pluginIssue(reason)) this.addIssue(round, 'plugins', record.itemId, reason)
    }
    this.state.issues = [...round.issues.values()]
  }

  /** Whether an item waits to be uploaded and nothing holds it. */
  private isDue(state: PersistedSyncState, local: LocalRead, entry: PersistedItemState): boolean {
    const { domain, itemId, value } = entry.record
    if (!entry.pendingUpload || entry.conflictHold || domain === 'settings') return false
    if (entry.gated && domain === 'mcp' && state.stagedExecutables[`mcp:${itemId}`]) return false
    if (entry.pendingApply || this.hasUnresolvedConflict(domain, itemId, state)) return false
    return this.isItemEnabled(domain, itemId, value) && !local.gaps.has(domain, itemId)
  }

  /** Whether an automatic sync leaves an item out, since two computers keep changing it back. */
  private isLeftOut({ automatic, state, now }: SyncRound, key: string): boolean {
    if (!automatic) return false
    if (pauseIfRestless(state, key, now)) {
      const domain = state.items[key]?.record.domain
      this.options.log?.warn(
        `Config sync paused an item of ${domain}: it keeps changing back and forth between computers`,
      )
    }
    return isPaused(state, key)
  }

  /**
   * Names what a sync would upload from here, without asking the cloud: null when nothing would,
   * and the same name for the same changes. What waits for the user is not uploaded, so it does
   * not count.
   */
  async pendingLocalChanges(): Promise<string | null> {
    return this.runSerialized(async () => {
      if (this.isStopped()) return null
      await this.ensureLoaded()
      if (this.state.lastSyncAt === null || this.pendingCursorReset) return 'everything'
      const state = structuredClone(this.state)
      const local = await this.readLocal(state)
      noteLocalChoices(this.state, local.settings)
      const round = this.newRound(new Uint8Array(), state, true)
      this.reconcileLocal(round, local, { includeUnknown: true })
      const settings = Object.entries(state.settingsGroups)
        .filter(([, { pendingUpload }]) => pendingUpload && this.enabledDomains.has('settings'))
        .map(([id, group]) => [
          id,
          Object.entries(outgoingFields(group, state.conflicts)).map(([key, record]) => [
            key,
            record.deleted ? null : record.value,
          ]),
        ])
      const items = Object.entries(state.items)
        .filter(([key, entry]) => this.isDue(state, local, entry) && !isPaused(state, key))
        .filter(([, { record, etag }]) => !record.deleted || etag !== null)
        .map(([key, { record }]) => [key, record.checksum])
      // Both sides changed, which the user learns once a sync has looked.
      const conflicts = round.conflicts.map((c) => [c.domain, c.itemId, c.localChecksum])
      const changes = [...settings, ...items, ...conflicts]
      return changes.length > 0 ? computeSyncChecksum(changes) : null
    })
  }

  /**
   * Uploads what changed here: deletions first, since they free space, then settings and items.
   * Returns a result only when the round has to stop.
   */
  private async pushChanges(round: SyncRound, local: LocalRead): Promise<SyncRunResult | null> {
    const { state } = round
    // Let the vault confirm the key before sending our changes while its content is pending.
    if (!state.keyConfirmed && round.reads.hasPending()) return null
    const deletions: PersistedItemState[] = []
    const uploads: PersistedItemState[] = []
    for (const [key, entry] of Object.entries(state.items)) {
      if (!this.isDue(state, local, entry)) continue
      const { deleted } = entry.record
      if (deleted && entry.etag === null) {
        if (!round.reads.isItemPending(entry)) delete state.items[key]
      } else if (!this.isLeftOut(round, key)) (deleted ? deletions : uploads).push(entry)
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

    const notices = openConflictNotices(state, this.options.deviceId)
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
          domain: 'settings',
          itemId: groupId,
        })
        if (stopped) return stopped
      }
      if (!entry.etag) delete state.noticeGroups[groupId]
    }

    const groups = Object.entries(state.settingsGroups).filter(
      ([groupId, group]) =>
        group.pendingUpload &&
        this.enabledDomains.has('settings') &&
        !round.deferredSettings.has(groupId) &&
        !isConflictNoticeGroup('settings', groupId),
    )
    await this.noteUploadsOnDisk(round, [...groups.map(([, group]) => group), ...uploads])
    const limits: UploadLimits = { all: null, added: null }
    for (const [groupId, group] of groups) {
      this.checkLive()
      const fields = outgoingFields(group, state.conflicts)
      const stopped = await this.upload(round, limits, {
        domain: 'settings',
        itemId: groupId,
        entry: group,
        payload: () => ({ kind: 'settings_group', groupId, fields }),
        sending: () => this.noteSending(state, group),
        isSame: (remote) =>
          computeSyncChecksum((remote as SyncedSettingsGroupPayload).fields) ===
          computeSyncChecksum(fields),
        landed: () => {
          Object.assign(group, nextCloudBase(group, group.etag!, fields))
          this.noteSyncedModes(state, groupId, fields)
        },
      })
      if (stopped) return stopped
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
        continue
      }
      if (domain === 'secrets' && entry.record.value === null) continue
      if (this.isKeyAhead(round, local, entry)) continue
      const { models, presetOrigins } = local.providers.get(itemId) ?? {}
      const outgoing = pluginIds.forUpload(entry.record)
      this.checkLive()
      const stopped = await this.upload(round, limits, {
        domain,
        itemId,
        entry,
        payload: () => ({
          kind: 'collection_item',
          itemId,
          ...sentItem(outgoing.value),
          lamport: entry.record.lamport,
          updatedAt: entry.record.updatedAt,
          deviceId: this.options.deviceId,
          baseChecksum: entry.record.baseChecksum,
          ...(domain === 'optional' && providersWithKeys.has(itemId) ? { keyFollows: true } : {}),
          ...(entry.keyOrigins ? { keyOrigins: entry.keyOrigins } : {}),
          ...(models ? { editedModels: [...models.edited] } : {}),
          ...(presetOrigins ? { presetOrigins } : {}),
          ...(entry.keyTargets ? { keyTargets: entry.keyTargets } : {}),
        }),
        sending: () => this.noteSending(state, entry),
        isSame: (remote) =>
          computeSyncChecksum(
            portableBookmark(receivedItem(remote as SyncedCollectionItemPayload)),
          ) === outgoing.checksum &&
          (entry.keyOrigins ?? []).every((origin) =>
            besideItem(remote as object).keyOrigins?.includes(origin),
          ) &&
          !joinedKeyTargets(besideItem(remote as object).keyTargets ?? {}, entry.keyTargets ?? {}),
        landed: () => {
          entry.record.baseChecksum = entry.record.checksum
          delete entry.preferenceBase
          noteUploaded(state, itemKey(domain, itemId), round.now)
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
    if (round.reads.isPending(domain, wireItemId)) return null
    const finish = (revision: number): void => {
      if (domain === 'optional') delete state.legacyProviderHeaders?.[itemId]
      entry.etag = null
      entry.revision = revision
      delete entry.remoteItemId
      delete entry.pendingUpload
      delete entry.unanswered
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
      if (error instanceof SyncBackendError && error.code === 'blob_pending') return null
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
        const latest = await round.reads.get(domain, wireItemId)
        if (latest === 'blob_pending') return null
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
    if (round.reads.isPending(domain, wireItemId)) return null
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
      const trackedRemoteId = entry.remoteItemId ?? itemId
      const ifMatch = entry.etag !== null && trackedRemoteId === wireItemId ? entry.etag : null
      if (this.isStopped()) return this.disabledSyncResult()
      const takeBack = item.sending?.()
      let hasUnanswered = false
      let result: SyncPutResult
      try {
        result = await this.backend.put({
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
          onUnanswered: () => {
            hasUnanswered = true
          },
        })
      } catch (error) {
        if (error instanceof SyncBackendError && error.code === 'blob_pending') return null
        if (error instanceof SyncBackendError && error.code === 'aborted' && this.isStopped()) {
          return this.disabledSyncResult()
        }
        throw error
      }
      // A refusal is about this try, and one before it may have arrived.
      if (result.ok || !hasUnanswered) takeBack?.()
      if (result.ok) {
        entry.etag = result.etag
        entry.revision = result.revision
        entry.remoteItemId = wireItemId
        delete entry.pendingUpload
        delete entry.unanswered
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
    const latest = await round.reads.get(domain, wireItemId)
    if (latest === 'blob_pending') return false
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
        delete entry.unanswered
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
   * Lists Bot personas cached in the local sync state that belong to another Home Host
   * (or were deferred in backup-only mode) and have not been instantiated on this computer.
   */
  async listRemoteBotBackups(): Promise<SyncedRemoteBotBackup[]> {
    if (await this.whyUnread()) return []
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

  /** Updates `pendingApply` from adapter outcomes and returns the confirmed item keys. */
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
          notePendingApply(entry, outcome.status, outcome.reason, this.now())
          if (outcome.pendingLocalChecksum)
            entry.pendingLocalChecksum = outcome.pendingLocalChecksum
        }
      } else {
        appliedKeys.add(key)
        if (entry) clearPendingApply(entry)
        if (entry?.encryptedValue) delete entry.encryptedValue
      }
    }
    return appliedKeys
  }
}
