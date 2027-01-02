// Merges synced content and keeps the local snapshots a user can go back to:
// - preferences merge per field, the last write by Lamport clock, time and device ID winning;
// - items merge by their stable ID, deletions never expire and concurrent edits keep both copies;
// - a snapshot of this computer is written before incoming changes are applied.

import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  SYNC_DELETION_BACKUP_TTL_MS,
  SYNC_MAX_ALL_BACKUPS,
  SYNC_MAX_BACKUPS,
  SYNC_TOMBSTONE_TTL_MS,
  type ConfigSyncDomain,
  type SyncBackupSnapshot,
  type SyncConflictCopy,
  type SyncOptionalDomains,
} from '@shared/config-sync'
import { SyncBackendError, syncErrorKind } from './cloud-backend'
import { SnapshotUnreadableError, type SealedState, type SnapshotSeal } from './snapshot-seal'
import { differingHostKeys } from './ssh-bookmarks'
import { writeForSync } from './synced-files'

const BACKUP_FILE_MODE = 0o600
const BACKUP_INDEX_VERSION = 1
const SNAPSHOT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** 对任意 JSON 可序列化值生成确定性的规范化字符串（键按字典序稳定排序），用于校验和比对。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

/** 计算任意同步条目载荷的 SHA-256 十六进制内容校验和。 */
export function computeSyncChecksum(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

type SyncedItem = Record<string, unknown>

/** Marks single models of a provider, so beside the item it is the list of their IDs. */
const PRICE_CLEARED = 'priceCleared'

/**
 * Fields that earlier versions drop from an item before they send it back, by the version that
 * added them, the latest first. Whatever an item gains after a release is listed here.
 */
const LATER_FIELDS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  model_provider: [
    ['modelEdits'],
    [PRICE_CLEARED],
    ['modelsPicked'],
    ['endpointsModified', 'routeId'],
  ],
  provider_key: [['addresses']],
  plugin_secret: [['sourceId']],
  routine: [['hold'], ['keepAllRunSessions']],
  bot_persona: [['work'], ['ownTools', 'installedTools']],
  plugin: [['agreedAccess']],
}

export const LATER_FIELD_NAMES: readonly string[] = Object.values(LATER_FIELDS).flat(2)

/** Those that the versions knew which kept no note of it. */
const NAMES_WITHOUT_NOTE: readonly string[] = [
  'endpointsModified',
  'routeId',
  'modelsPicked',
  'addresses',
  'keepAllRunSessions',
]

/** What the fields above say until somebody uses them. */
const UNUSED: Readonly<Record<string, unknown>> = {
  modelEdits: [],
  hold: null,
  keepAllRunSessions: false,
  ownTools: [],
  installedTools: true,
  work: null,
}

/**
 * The kinds whose fields above the user sets like any other field. Those of a provider only tell
 * where the rest of it comes from.
 */
const CHOSEN_KINDS: ReadonlySet<unknown> = new Set(['routine', 'bot_persona'])

/** Only a plugin says no kind of its own. */
function kindOf(value: unknown): string {
  const item = value as { kind?: string; hasScript?: boolean } | null | undefined
  return item?.kind ?? (typeof item?.hasScript === 'boolean' ? 'plugin' : '')
}

function laterFieldsOf(value: unknown): readonly (readonly string[])[] {
  return typeof value === 'object' ? (LATER_FIELDS[kindOf(value)] ?? []) : []
}

/** Whether a model of a provider has the mark, whatever it says. */
function hasPriceMark(model: unknown): model is SyncedItem {
  return typeof model === 'object' && model !== null && PRICE_CLEARED in model
}

function takeOut(item: SyncedItem, name: string): SyncedItem {
  return Object.fromEntries(Object.entries(item).filter(([key]) => key !== name))
}

/** An item without one of the fields above, and what the field said. */
function takeField(item: SyncedItem, name: string): { rest: SyncedItem; taken?: unknown } {
  if (name !== PRICE_CLEARED) {
    return name in item ? { rest: takeOut(item, name), taken: item[name] } : { rest: item }
  }
  const models: unknown[] = Array.isArray(item.models) ? item.models : []
  const marked = models.filter(hasPriceMark)
  if (marked.length === 0) return { rest: item }
  const rest = models.map((model) => (hasPriceMark(model) ? takeOut(model, PRICE_CLEARED) : model))
  const ids = marked.filter((model) => model[PRICE_CLEARED] === true).map(({ id }) => id)
  return { rest: { ...item, models: rest }, taken: ids }
}

function putField(item: SyncedItem, name: string, taken: unknown): SyncedItem {
  if (name !== PRICE_CLEARED) return { ...item, [name]: taken }
  if (!Array.isArray(taken) || !Array.isArray(item.models)) return item
  const models: unknown[] = item.models
  return {
    ...item,
    models: models.map((model) =>
      typeof model === 'object' && model !== null && taken.includes((model as SyncedItem).id)
        ? { ...model, [PRICE_CLEARED]: true }
        : model,
    ),
  }
}

function splitLaterFields(value: unknown): { rest: unknown; later: SyncedItem } {
  let rest = value as SyncedItem
  const later: SyncedItem = {}
  for (const name of laterFieldsOf(value).flat()) {
    const split = takeField(rest, name)
    if (split.rest === rest) continue
    rest = split.rest
    later[name] = split.taken
  }
  return { rest, later }
}

function without(item: SyncedItem, names: readonly string[]): SyncedItem {
  return names.reduce((rest, name) => takeField(rest, name).rest, item)
}

function isUnused(item: SyncedItem, names: readonly string[]): boolean {
  return names.every((name) => {
    const { rest, taken } = takeField(item, name)
    return rest === item || (name in UNUSED && isDeepStrictEqual(taken, UNUSED[name]))
  })
}

/**
 * The item as each earlier version that knows less of it keeps it, the earliest version last. What
 * the user chose in the fields above is a change, so there is none without it.
 */
export function earlierForms(value: unknown, includeChosen = false): unknown[] {
  const forms: unknown[] = []
  let form = value as SyncedItem
  for (const names of laterFieldsOf(value)) {
    if (!includeChosen && CHOSEN_KINDS.has(kindOf(value)) && !isUnused(form, names)) break
    const before = without(form, names)
    if (before !== form) forms.push(before)
    form = before
  }
  return forms
}

/** The item as an earlier version keeps it, so what it only left out is no change of the user's. */
export function withoutLaterFields(value: unknown): unknown {
  return splitLaterFields(value).rest
}

/**
 * An item here without the fields above that nobody used and that `known`, its last synced copy,
 * lacks. An update fills them in, and sent along they would clear what was set on a computer that
 * knew them earlier.
 */
export function withoutUnusedFields(value: unknown, known: unknown): unknown {
  if (typeof known !== 'object' || known === null) return value
  return laterFieldsOf(value).reduce((item, names) => {
    const isKnown = without(known as SyncedItem, names) !== known
    return isKnown || !isUnused(item, names) ? item : without(item, names)
  }, value as SyncedItem)
}

/** The item with what its user chose, whichever version wrote it down. */
export function chosenFieldsOf(value: unknown): unknown {
  return CHOSEN_KINDS.has(kindOf(value))
    ? withoutUnusedFields(value, {})
    : withoutLaterFields(value)
}

/** Whether two versions of an item say different things in the fields above. */
export function hasOtherLaterFields(a: unknown, b: unknown): boolean {
  const [mine, theirs] = [a, b].map((value) => computeSyncChecksum(splitLaterFields(value).later))
  return mine !== theirs
}

/** Whether the user has to choose between the fields above of two versions that both have them. */
export function hasRivalFields(a: unknown, b: unknown): boolean {
  if (!CHOSEN_KINDS.has(kindOf(a)) || kindOf(a) !== kindOf(b)) return false
  const [mine, theirs] = [a, b].map((value) => splitLaterFields(value).later)
  return Object.keys(mine!).some(
    (name) => name in theirs! && !isDeepStrictEqual(mine![name], theirs![name]),
  )
}

/** Whether an item here has fields above that `known` lacks, as a copy of an earlier version does. */
export function hasMoreLaterFields(value: unknown, known: unknown): boolean {
  const { later } = splitLaterFields(known)
  return Object.keys(splitLaterFields(value).later).some((name) => !(name in later))
}

/**
 * Whether the fields above are news for the cloud, which has the item as `known`. What this
 * computer sent before it knew them goes out once more, and so does what the user chose in them
 * once an earlier version has left it out.
 */
export function hasLaterNews(value: unknown, known: unknown, isOwn: boolean): boolean {
  return (isOwn || CHOSEN_KINDS.has(kindOf(value))) && hasOtherLaterFields(value, known)
}

/**
 * Whether the cloud may have more of an item than the version that took it, which knew only the
 * fields above in `known`.
 */
export function mayLackLaterFields(value: unknown, known = NAMES_WITHOUT_NOTE): boolean {
  return laterFieldsOf(value)
    .flat()
    .some((name) => !known.includes(name))
}

/** yuyu: An item on its way, with the fields above beside it. */
export interface SentItem {
  value: unknown
  laterFields?: Record<string, unknown>
}

/**
 * yuyu: An item as it goes out. With the fields above in it, an earlier version would take what it
 * leaves out for a change, and send the item back without them.
 */
export function sentItem(value: unknown): SentItem {
  const { rest, later } = splitLaterFields(value)
  const sent = withKeyTime(rest)
  return rest === value ? { value: sent } : { value: sent, laterFields: later }
}

/**
 * yuyu: An SSH bookmark with a time in its host key. An earlier version keeps the key as it comes
 * and hands it to phones, and the iPhone app shows no servers at all when one key has no time.
 */
function withKeyTime(value: unknown): unknown {
  if (kindOf(value) !== 'ssh_bookmark') return value
  const { hostKey } = value as { hostKey?: object }
  return hostKey ? { ...(value as object), hostKey: { ...hostKey, verifiedAt: 0 } } : value
}

/** yuyu: The item that came in, whole again. */
export function receivedItem({ value, laterFields }: SentItem): unknown {
  if (!laterFields || typeof laterFields !== 'object') return value
  return laterFieldsOf(value)
    .flat()
    .filter((name) => Object.hasOwn(laterFields, name))
    .reduce((item, name) => putField(item, name, laterFields[name]), value as SyncedItem)
}

/** 单个标量偏好字段的 LWW 版本记录。 */
export interface ScalarFieldRecord {
  value: unknown
  lamport: number
  updatedAt: number
  deviceId: string
  deleted?: boolean
  /** Set where a setting is merged by entry. An earlier version replaces it whole, without this. */
  merges?: true
}

export type ScalarFieldMap = Record<string, ScalarFieldRecord>

/**
 * 比较两个 LWW 版本时钟，返回正数表示 a 更新、负数表示 b 更新、0 表示完全一致。
 * 优先级：Lamport 逻辑时钟 > 更新时间戳 > 设备 ID 字典序（保证全端收敛确定性）。
 */
export function compareLwwClock(
  a: Pick<ScalarFieldRecord, 'lamport' | 'updatedAt' | 'deviceId'>,
  b: Pick<ScalarFieldRecord, 'lamport' | 'updatedAt' | 'deviceId'>,
): number {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt
  return a.deviceId.localeCompare(b.deviceId)
}

export interface MergeScalarFieldsResult {
  merged: ScalarFieldMap
  changedKeys: string[]
  nextLamport: number
}

/** 对标量设置字段映射执行逐字段确定性 LWW 合并。 */
export function mergeScalarFields(
  local: ScalarFieldMap,
  remote: ScalarFieldMap,
  currentLamport = 0,
): MergeScalarFieldsResult {
  const merged: ScalarFieldMap = {}
  const changedKeys: string[] = []
  let maxLamport = currentLamport

  const allKeys = new Set([...Object.keys(local), ...Object.keys(remote)])
  for (const key of allKeys) {
    const l = local[key]
    const r = remote[key]
    if (l) maxLamport = Math.max(maxLamport, l.lamport)
    if (r) maxLamport = Math.max(maxLamport, r.lamport)

    if (l && !r) {
      merged[key] = structuredClone(l)
      continue
    }
    if (!l && r) {
      merged[key] = structuredClone(r)
      changedKeys.push(key)
      continue
    }
    if (l && r) {
      const cmp = compareLwwClock(r, l)
      if (cmp > 0) {
        merged[key] = structuredClone(r)
        if (
          computeSyncChecksum(l.value) !== computeSyncChecksum(r.value) ||
          l.deleted !== r.deleted
        ) {
          changedKeys.push(key)
        }
      } else {
        merged[key] = structuredClone(l)
      }
    }
  }

  return {
    merged,
    changedKeys,
    nextLamport: maxLamport,
  }
}

/** 单个集合条目的本地/远端同步状态记录（含公共祖先基线与 90 天删除墓碑）。 */
export interface CollectionItemRecord<T = unknown> {
  domain: ConfigSyncDomain
  itemId: string
  value: T | null
  checksum: string | null
  /** 上次成功对齐的公共祖先校验和，用于精确识别三方并发编辑冲突。 */
  baseChecksum: string | null
  lamport: number
  updatedAt: number
  deviceId: string
  deleted: boolean
  deletedAt: number | null
  tombstoneExpiresAt: number | null
}

/** 构造处于活跃状态的集合条目记录。 */
export function createActiveRecord<T>(params: {
  domain: ConfigSyncDomain
  itemId: string
  value: T
  lamport: number
  updatedAt: number
  deviceId: string
  baseChecksum?: string | null
}): CollectionItemRecord<T> {
  const checksum = computeSyncChecksum(params.value)
  return {
    domain: params.domain,
    itemId: params.itemId,
    value: structuredClone(params.value),
    checksum,
    baseChecksum: params.baseChecksum !== undefined ? params.baseChecksum : checksum,
    lamport: params.lamport,
    updatedAt: params.updatedAt,
    deviceId: params.deviceId,
    deleted: false,
    deletedAt: null,
    tombstoneExpiresAt: null,
  }
}

/** 构造带 90 天 TTL 的删除墓碑记录，阻止长期离线设备上线后复活已删除条目。 */
export function createTombstoneRecord<T = unknown>(params: {
  domain: ConfigSyncDomain
  itemId: string
  lamport: number
  deletedAt: number
  deviceId: string
  baseChecksum?: string | null
  ttlMs?: number
}): CollectionItemRecord<T> {
  const ttlMs = params.ttlMs ?? SYNC_TOMBSTONE_TTL_MS
  return {
    domain: params.domain,
    itemId: params.itemId,
    value: null,
    checksum: null,
    baseChecksum: params.baseChecksum ?? null,
    lamport: params.lamport,
    updatedAt: params.deletedAt,
    deviceId: params.deviceId,
    deleted: true,
    deletedAt: params.deletedAt,
    tombstoneExpiresAt: params.deletedAt + ttlMs,
  }
}

/**
 * Whether an item is as it was at `base`, a checksum both sides agreed on. An update may have added
 * fields to it since, which are no change of the user's; a base noted with them has them too.
 */
function isUnchangedSince({ value, checksum }: CollectionItemRecord, base: string | null): boolean {
  if (base === null) return false
  return checksum === base || earlierForms(value).some((form) => computeSyncChecksum(form) === base)
}

/** 判断墓碑在 `now` 时刻是否仍处于有效期内。 */
export function isActiveTombstone(record: CollectionItemRecord, now: number): boolean {
  if (!record.deleted) return false
  if (record.tombstoneExpiresAt === null) return true
  return now <= record.tombstoneExpiresAt
}

export interface MergeCollectionItemResult<T = unknown> {
  winner: 'local' | 'remote' | 'conflict'
  record: CollectionItemRecord<T>
  conflict: SyncConflictCopy | null
  /** 若产生冲突，可按需保留一条可读的远端冲突副本供用户并排查看。 */
  conflictCopyItemId?: string
}

/**
 * Merges one item:
 * 1. Equal content merges without a conflict;
 * 2. A side unchanged since both last agreed takes the other one;
 * 3. A deletion, however old, beats the very content it deleted, so nothing deleted comes back;
 * 4. Changes on both sides, or a change against a deletion, keep the copy here and leave the
 *    choice to the user as a `SyncConflictCopy`.
 */
export function mergeCollectionItem<T = unknown>(
  local: CollectionItemRecord<T> | null,
  remote: CollectionItemRecord<T> | null,
  options: { now?: number; tombstoneTtlMs?: number } = {},
): MergeCollectionItemResult<T> {
  const now = options.now ?? Date.now()
  const ttlMs = options.tombstoneTtlMs ?? SYNC_TOMBSTONE_TTL_MS

  if (!local && !remote) {
    throw new Error('Cannot merge when both local and remote records are null')
  }
  if (!local && remote) {
    return {
      winner: 'remote',
      record: {
        ...structuredClone(remote),
        baseChecksum: remote.checksum,
        tombstoneExpiresAt: remote.deleted
          ? (remote.tombstoneExpiresAt ?? (remote.deletedAt ?? remote.updatedAt) + ttlMs)
          : null,
      },
      conflict: null,
    }
  }
  if (local && !remote) {
    return {
      winner: 'local',
      record: structuredClone(local),
      conflict: null,
    }
  }

  const l = local!
  const r = remote!

  // 双方均已删除：保留较新的墓碑
  if (l.deleted && r.deleted) {
    const newer = compareLwwClock(r, l) > 0 ? r : l
    return {
      winner: newer === r ? 'remote' : 'local',
      record: {
        ...structuredClone(newer),
        baseChecksum: null,
        tombstoneExpiresAt:
          newer.tombstoneExpiresAt ?? (newer.deletedAt ?? newer.updatedAt) + ttlMs,
      },
      conflict: null,
    }
  }

  // 一端为删除墓碑、另一端为存活记录
  if (l.deleted !== r.deleted) {
    const tomb = l.deleted ? l : r
    const live = l.deleted ? r : l
    // A deletion counts however old it is, but only for the very content it deleted. Anything else
    // was never part of it, whatever the clocks say, and then the user decides; so it is when the
    // deletion does not tell what it deleted.
    if (isUnchangedSince(live, tomb.baseChecksum)) {
      return {
        winner: tomb === r ? 'remote' : 'local',
        record: {
          ...structuredClone(tomb),
          baseChecksum: null,
          tombstoneExpiresAt: tomb.tombstoneExpiresAt ?? (tomb.deletedAt ?? tomb.updatedAt) + ttlMs,
        },
        conflict: null,
      }
    }

    const conflict: SyncConflictCopy = {
      id: `conflict_${randomUUID()}`,
      domain: l.domain,
      itemId: l.itemId,
      detectedAt: now,
      localUpdatedAt: l.updatedAt,
      remoteUpdatedAt: r.updatedAt,
      localDeviceId: l.deviceId,
      remoteDeviceId: r.deviceId,
      localValue: structuredClone(l.value),
      remoteValue: structuredClone(r.value),
      localChecksum: l.checksum ?? 'deleted',
      remoteChecksum: r.checksum ?? 'deleted',
      resolved: false,
    }
    return {
      winner: 'conflict',
      record: {
        ...structuredClone(live),
        lamport: Math.max(l.lamport, r.lamport) + 1,
      },
      conflict,
    }
  }

  // 双方均存活且内容哈希完全一致 -> 无冲突收敛
  if (l.checksum !== null && l.checksum === r.checksum) {
    const newer = compareLwwClock(r, l) > 0 ? r : l
    return {
      winner: newer === r ? 'remote' : 'local',
      record: {
        ...structuredClone(newer),
        baseChecksum: l.checksum,
      },
      conflict: null,
    }
  }

  // 三方基线快进：本地未修改，远端已修改 -> 采纳远端
  const localModified = !isUnchangedSince(l, l.baseChecksum)
  const remoteModified = !isUnchangedSince(r, l.baseChecksum)

  // Only the user can tell which of two host keys is the right one.
  const hostKeysDiffer = remoteModified && differingHostKeys(l.value, r.value) !== null

  if (!localModified && remoteModified && !hostKeysDiffer) {
    return {
      winner: 'remote',
      record: {
        ...structuredClone(r),
        baseChecksum: r.checksum,
      },
      conflict: null,
    }
  }

  // 远端未相对本地基线修改，本地已修改 -> 保留本地
  // Fields that an update added here go out as well, while the cloud's copy has none to compare.
  if (!remoteModified && (localModified || r.checksum === l.baseChecksum)) {
    return {
      winner: 'local',
      record: structuredClone(l),
      conflict: null,
    }
  }

  // One side is an earlier-version form of the other (it only omits fields added later):
  // keep whichever side carries the newer fields, and fall through to conflict handling
  // when both sides hold distinct edits to newer fields.
  if (l.value !== null && r.value !== null) {
    const localChecksum = l.checksum ?? computeSyncChecksum(l.value)
    const remoteChecksum = r.checksum ?? computeSyncChecksum(r.value)
    const remoteIsEarlierForm = earlierForms(l.value, true).some(
      (form) => computeSyncChecksum(form) === remoteChecksum,
    )
    const localIsEarlierForm = earlierForms(r.value, true).some(
      (form) => computeSyncChecksum(form) === localChecksum,
    )
    if (remoteIsEarlierForm && !localIsEarlierForm) {
      return {
        winner: 'local',
        record: {
          ...structuredClone(l),
          lamport: Math.max(l.lamport, r.lamport) + 1,
        },
        conflict: null,
      }
    }
    if (localIsEarlierForm && !remoteIsEarlierForm) {
      return {
        winner: 'remote',
        record: { ...structuredClone(r), baseChecksum: r.checksum },
        conflict: null,
      }
    }
  }

  // 双方均并发修改且内容不同：保留本地现状，同时完整产出冲突记录（双副本不丢数据）
  const conflict: SyncConflictCopy = {
    id: `conflict_${randomUUID()}`,
    domain: l.domain,
    itemId: l.itemId,
    detectedAt: now,
    localUpdatedAt: l.updatedAt,
    remoteUpdatedAt: r.updatedAt,
    localDeviceId: l.deviceId,
    remoteDeviceId: r.deviceId,
    localValue: structuredClone(l.value),
    remoteValue: structuredClone(r.value),
    localChecksum: l.checksum ?? '',
    remoteChecksum: r.checksum ?? '',
    resolved: false,
  }
  return {
    winner: 'conflict',
    record: {
      ...structuredClone(l),
      lamport: Math.max(l.lamport, r.lamport) + 1,
    },
    conflict,
    conflictCopyItemId: `${l.itemId}.conflict-${r.deviceId.slice(0, 8)}-${r.updatedAt}`,
  }
}

/** Drops expired deletion records. Pass only ones the backend has confirmed. */
export function pruneExpiredTombstones<T>(
  records: Record<string, CollectionItemRecord<T>>,
  now = Date.now(),
): { kept: Record<string, CollectionItemRecord<T>>; prunedIds: string[] } {
  const kept: Record<string, CollectionItemRecord<T>> = {}
  const prunedIds: string[] = []
  for (const [id, record] of Object.entries(records)) {
    if (record.deleted && !isActiveTombstone(record, now)) {
      prunedIds.push(id)
      continue
    }
    kept[id] = record
  }
  return { kept, prunedIds }
}

/** A snapshot as it is kept here. */
interface StoredSnapshot extends SyncBackupSnapshot {
  /** Whether what followed replaced something here, so that additions do not push it out. */
  hasReplacements?: true
}

interface BackupIndexFile {
  version: 1
  snapshots: StoredSnapshot[]
}

export interface StoredBackupPayload<TState = unknown> {
  snapshot: SyncBackupSnapshot
  state: TState
}

/** The file of a snapshot, whose state is encrypted while the rest can be listed without a key. */
interface SealedBackupFile {
  snapshot: StoredSnapshot
  sealed: SealedState
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

function unreadable(path: string, error: unknown): SyncBackendError {
  const message = `${basename(path)} could not be read: ${syncErrorKind(error)}`
  return new SyncBackendError('write_failed', message)
}

/** A file's content: undefined when it is missing, null when it is damaged. */
async function readStored(path: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return undefined
    throw unreadable(path, error)
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function snapshotOf(value: unknown): StoredSnapshot | null {
  const item = value as Partial<StoredSnapshot> | null | undefined
  const isSnapshot =
    typeof item?.id === 'string' &&
    SNAPSHOT_ID_RE.test(item.id) &&
    typeof item.createdAt === 'number' &&
    typeof item.reason === 'string' &&
    Array.isArray(item.domains) &&
    typeof item.itemCount === 'number' &&
    typeof item.sizeBytes === 'number'
  return isSnapshot ? (item as StoredSnapshot) : null
}

/**
 * 本地落盘前增量快照与一键回滚存储：
 * 每次把远端同步变更写入本机前先原子保存一份快照，按时间保留最近 `maxBackups` 份（默认 10 份）；
 * 自动同步产生的快照单独计数，不会顶掉手动同步前的快照。
 *
 * The state is encrypted, in `<id>.sealed.json`: a version that only knows `<id>.json` finds no
 * such snapshot, rather than one without content. Earlier snapshots stay readable as they are.
 */
export class SyncBackupStore<TState = Record<string, unknown>> {
  private readonly indexPath: string

  constructor(
    private readonly backupDir: string,
    private readonly seal: SnapshotSeal,
    private readonly maxBackups = SYNC_MAX_BACKUPS,
  ) {
    this.indexPath = join(backupDir, 'index.json')
  }

  private snapshotPath(snapshotId: string, ending: 'sealed.json' | 'json'): string {
    if (!SNAPSHOT_ID_RE.test(snapshotId)) {
      throw new Error(`Invalid backup snapshot id: ${snapshotId}`)
    }
    return join(this.backupDir, `${snapshotId}.${ending}`)
  }

  private async removeSnapshot(snapshotId: string): Promise<void> {
    for (const ending of ['sealed.json', 'json'] as const) {
      await rm(this.snapshotPath(snapshotId, ending), { force: true }).catch(() => undefined)
    }
  }

  private async readIndex(): Promise<StoredSnapshot[]> {
    const raw = (await readStored(this.indexPath)) as Partial<BackupIndexFile> | null
    const version: unknown = raw?.version
    if (typeof version === 'number' && version > BACKUP_INDEX_VERSION) {
      throw unreadable(this.indexPath, { code: 'later_version' })
    }
    if (version !== BACKUP_INDEX_VERSION || !Array.isArray(raw?.snapshots)) {
      return this.findSnapshots()
    }
    const snapshots = raw.snapshots.map(snapshotOf).filter((item) => item !== null)
    return snapshots.length === raw.snapshots.length ? snapshots : this.findSnapshots()
  }

  /** The snapshots there are, latest first, when their list is missing or damaged. */
  private async findSnapshots(): Promise<StoredSnapshot[]> {
    const entries = await readdir(this.backupDir, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (isMissing(error)) return []
        throw unreadable(this.backupDir, error)
      },
    )
    const found: StoredSnapshot[] = []
    for (const entry of entries) {
      const [id = '', ...rest] = entry.name.split('.')
      const ending = rest.join('.')
      if (ending !== 'json' && ending !== 'sealed.json') continue
      if (!entry.isFile() || !SNAPSHOT_ID_RE.test(id)) continue
      const stored = await readStored(this.snapshotPath(id, ending))
      const snapshot = snapshotOf((stored as { snapshot?: unknown } | null | undefined)?.snapshot)
      if (snapshot?.id === id) found.push(snapshot)
    }
    return found.sort((a, b) => b.createdAt - a.createdAt)
  }

  private async writeIndex(snapshots: StoredSnapshot[]): Promise<void> {
    const data: BackupIndexFile = { version: BACKUP_INDEX_VERSION, snapshots }
    await writeForSync(this.indexPath, `${JSON.stringify(data, null, 2)}\n`, BACKUP_FILE_MODE)
  }

  /**
   * Writes a snapshot and removes the oldest beyond the limit. Those of deletions stay 30 days, and
   * the latest where something was replaced stay however many additions follow.
   */
  async createBackup(params: {
    restoringId?: string
    reason: string
    domains: ConfigSyncDomain[]
    optionalDomains?: SyncOptionalDomains
    itemCount: number
    state: TState
    automatic?: boolean
    now?: number
    hasDeletions?: boolean
    hasReplacements?: boolean
  }): Promise<SyncBackupSnapshot> {
    // Read first: a list that cannot be told must not be replaced by one of this snapshot alone.
    const existing = await this.readIndex()
    const createdAt = params.now ?? Date.now()
    const id = `snap_${createdAt}_${randomUUID().slice(0, 8)}`
    const state = JSON.stringify(params.state)
    const snapshot: StoredSnapshot = {
      id,
      createdAt,
      reason: params.reason,
      domains: [...new Set(params.domains)],
      ...(params.optionalDomains ? { optionalDomains: { ...params.optionalDomains } } : {}),
      itemCount: params.itemCount,
      sizeBytes: Buffer.byteLength(state, 'utf8'),
      ...(params.automatic ? { automatic: true as const } : {}),
      ...(params.hasDeletions ? { hasDeletions: true } : {}),
      ...(params.hasReplacements ? { hasReplacements: true as const } : {}),
    }
    const key = await this.seal.keyForWriting()
    const file: SealedBackupFile = { snapshot, sealed: this.seal.seal(key, snapshot, state) }
    await writeForSync(
      this.snapshotPath(id, 'sealed.json'),
      `${JSON.stringify(file, null, 2)}\n`,
      BACKUP_FILE_MODE,
    )

    const updated = [snapshot, ...existing.filter((item) => item.id !== id)]
    const limit = Math.min(Math.max(1, this.maxBackups), SYNC_MAX_ALL_BACKUPS)
    const latestOf = (items: readonly StoredSnapshot[]): StoredSnapshot[] =>
      [true, false].flatMap((automatic) =>
        items.filter((item) => Boolean(item.automatic) === automatic).slice(0, limit),
      )
    const ofDeletions = updated.filter(
      (item) =>
        (item.hasDeletions || (item.reason === 'pre-rollback' && item.hasReplacements)) &&
        createdAt - item.createdAt < SYNC_DELETION_BACKUP_TTL_MS,
    )
    const ofReplacements = latestOf(updated.filter((item) => item.hasReplacements))
    // Reserve a slot only if the target would not already be kept outside its group's limit.
    const target = existing.find((item) => item.id === params.restoringId)
    const pair = target ? [snapshot, target] : []
    const reserve = target && !ofDeletions.includes(target) && !ofReplacements.includes(target)
    const ranked = reserve ? [...pair, ...existing.filter((item) => item !== target)] : updated
    const latest = [...new Set([...pair, ...latestOf(ranked)])].slice(0, SYNC_MAX_ALL_BACKUPS)
    const others = [...new Set([...ofDeletions, ...ofReplacements])].filter(
      (item) => !latest.includes(item),
    )
    const kept = new Set([
      ...latest,
      ...others.slice(0, Math.max(0, SYNC_MAX_ALL_BACKUPS - latest.length)),
    ])
    const evicted = updated.filter((item) => !kept.has(item))

    try {
      await this.writeIndex(updated.filter((item) => kept.has(item)))
    } catch (error) {
      await this.removeSnapshot(id)
      throw error
    }
    for (const old of evicted) {
      await this.removeSnapshot(old.id)
    }
    return snapshot
  }

  /** 按时间倒序列出所有可用的本地回滚快照。 */
  async listBackups(): Promise<StoredSnapshot[]> {
    return this.readIndex()
  }

  /**
   * The whole local state a snapshot holds, or null when there is none. One that is there and does
   * not open throws, as it must not look like a snapshot that is gone.
   */
  async readBackup(snapshotId: string): Promise<StoredBackupPayload<TState> | null> {
    const sealedPath = this.snapshotPath(snapshotId, 'sealed.json')
    const file = await readStored(sealedPath).catch((error: unknown) => {
      throw new SnapshotUnreadableError(error)
    })
    if (file !== undefined) {
      const { snapshot, sealed } = (file ?? {}) as Partial<SealedBackupFile>
      if (snapshotOf(snapshot)?.id !== snapshotId) throw new SnapshotUnreadableError()
      const state = await this.seal.open(snapshot!, sealed)
      return { snapshot: snapshot!, state: JSON.parse(state) as TState }
    }
    const stored = await readStored(this.snapshotPath(snapshotId, 'json'))
    const parsed = stored as StoredBackupPayload<TState> | null | undefined
    return parsed?.snapshot?.id === snapshotId ? parsed : null
  }

  /**
   * 一键回滚到指定快照：读取快照状态并交由回调写回本机存储。
   */
  async rollback(
    snapshotId: string,
    restore: (state: TState, snapshot: SyncBackupSnapshot) => Promise<void> | void,
  ): Promise<SyncBackupSnapshot> {
    const stored = await this.readBackup(snapshotId)
    if (!stored) {
      throw new Error(`Sync backup snapshot not found: ${snapshotId}`)
    }
    await restore(structuredClone(stored.state), stored.snapshot)
    return stored.snapshot
  }
}
