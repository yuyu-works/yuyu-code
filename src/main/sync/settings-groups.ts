// yuyu: How the engine merges a group of settings with the cloud's. Settings that hold several
// entries, and free text, are merged against what the cloud last had here, so that neither side
// takes along what it did not know of. What both sides changed waits for the user as a conflict,
// but of two modes an agent may start in the stricter one is for both, and one that a side cleared
// comes back only where the other side made it stricter, or chose another of the strictest.

import { randomUUID } from 'node:crypto'
import type { HarnessId } from '@shared/agents'
import type { ConfigSyncConflictStrategy, SyncConflictCopy } from '@shared/config-sync'
import { isRankedHarness, permissionModeRank } from '@shared/permission-modes'
import { MAX_SESSION_TITLE_CONSTRAINTS_CHARS } from '@shared/settings'
import { computeSyncChecksum, mergeScalarFields, type MergeScalarFieldsResult } from './merge'
import { isClearedSetting, PORTABLE_SETTINGS_SECTIONS } from './provider'
import {
  entryAt,
  extendHistory,
  joiningFields,
  joinTexts,
  mergeSettings,
  sameValue,
  settingDefaults,
  withEntry,
  type EntryPath,
  type HeldEntries,
  type SettingConflict,
  type SettingFields,
  type SettingRecord,
  type SettleEntry,
} from './settings-merge'
import { noteSendChange, splitSetting } from './split-settings'

/**
 * The mode each agent starts sessions with, which says what it may do without asking. The one
 * setting applied entry by entry: leaving one out keeps it and only `null` clears it.
 */
export const START_MODES = 'startModes'

/** How far apart the clocks of two computers may be before one change counts as the earlier. */
const CLOCK_SLACK_MS = 5 * 60 * 1000

/** A setting, or one entry of it, that waits for the user, as this computer keeps it. */
export interface HeldSetting extends SyncConflictCopy {
  /** Set when it was found as this computer joined, with a value from before. */
  joined?: true
}

/** What a group keeps of the cloud to merge with. */
export interface CloudBase {
  /** The fields the cloud had when this computer last saw them, which both sides started from. */
  base?: { etag: string; fields: SettingFields }
  /** Earlier values in the cloud of settings merged by entry, newest first. */
  history?: Record<string, SettingRecord[]>
}

/** A group of settings as this computer keeps it. */
export interface PersistedSettingsGroupState extends CloudBase {
  etag: string | null
  revision: number
  /** The key the cloud has it under, which earlier versions did not encode. */
  remoteItemId?: string
  /** True while local field changes have not yet been confirmed by a successful remote PUT. */
  pendingUpload?: boolean
  /** The checksums of what left as a new group without an answer, see the items' own. */
  unanswered?: string[]
  fields: SettingFields
}

/** Settings are grouped by the area they belong to, so that changes of two areas do not collide. */
export function settingsGroupOf(fieldKey: string): string {
  // A part that travels under a key of its own stays with its setting.
  const path = splitSetting(fieldKey)?.parent ?? fieldKey
  const dot = path.indexOf('.')
  if (dot < 0) return 'agent-defaults'
  return path.slice(0, dot)
}

/** Whether the cloud cannot have had anything of a settings group from here. */
export function isUnsyncedGroup(group: PersistedSettingsGroupState): boolean {
  return group.etag === null && group.revision === 0 && !group.unanswered
}

/**
 * The fields the cloud had when this computer last saw them. A group from before they were kept has
 * them itself while nothing waits to be uploaded. An etag of another write means that an earlier
 * version ran since.
 */
export function cloudFieldsOf(
  group: PersistedSettingsGroupState | undefined,
): SettingFields | undefined {
  if (!group || group.etag === null) return undefined
  if (group.base?.etag === group.etag) return group.base.fields
  return group.pendingUpload ? undefined : group.fields
}

/** Keeps what the cloud has before a change made here takes its place in a group without it. */
export function keepCloudFields(group: PersistedSettingsGroupState): void {
  const fields = cloudFieldsOf(group)
  if (!fields || group.etag === null || group.base?.etag === group.etag) return
  group.base = { etag: group.etag, fields: structuredClone(fields) }
  delete group.history
}

/** What a group keeps once the cloud has `fields`. */
export function nextCloudBase(
  previous: CloudBase | undefined,
  etag: string,
  fields: SettingFields,
): CloudBase {
  return {
    base: { etag, fields: structuredClone(fields) },
    history: extendHistory(previous?.history, previous?.base?.fields, fields),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The agents with a start mode among the fields of a settings group. */
export function modesIn(fields: SettingFields | undefined): string[] {
  const record = fields?.[START_MODES]
  return record && !record.deleted && isRecord(record.value) ? Object.keys(record.value) : []
}

function openConflictsOf(conflicts: readonly HeldSetting[], key: string): HeldSetting[] {
  return conflicts.filter(
    ({ domain, itemId, resolved }) => domain === 'settings' && !resolved && itemId === key,
  )
}

/** The settings, or entries of them, that wait for the user to choose a side. */
function heldEntries(conflicts: readonly SyncConflictCopy[]): HeldEntries {
  const held = new Map<string, EntryPath[]>()
  for (const { domain, itemId, resolved, entry } of conflicts) {
    if (domain !== 'settings' || resolved) continue
    held.set(itemId, [...(held.get(itemId) ?? []), entry ?? []])
  }
  return held
}

/** A record as it goes out: what waits for the user keeps the cloud's value there. */
function outgoingRecord(
  record: SettingRecord,
  held: readonly SyncConflictCopy[],
  inCloud: SettingRecord | undefined,
): SettingRecord {
  if (held.length === 0) return record
  const theirs = inCloud?.deleted ? undefined : inCloud?.value
  const value = held.reduce<unknown>((shared, { entry = [], remoteValue }) => {
    // Left out, it would be deleted on the computer that has it.
    const kept = theirs === undefined ? (remoteValue ?? undefined) : entryAt(theirs, entry)
    return withEntry(shared, entry, kept)
  }, record.value)
  return inCloud && sameValue(value, theirs) ? inCloud : { ...record, value }
}

/** The fields of a group as they go out. */
export function outgoingFields(
  group: PersistedSettingsGroupState,
  conflicts: readonly SyncConflictCopy[],
): SettingFields {
  const cloud = cloudFieldsOf(group)
  return Object.fromEntries(
    Object.entries(group.fields).map(([key, record]) => [
      key,
      outgoingRecord(record, openConflictsOf(conflicts, key), cloud?.[key]),
    ]),
  )
}

/** Whether the cloud lacks anything a group has for it. */
export function hasNews(
  group: PersistedSettingsGroupState,
  conflicts: readonly SyncConflictCopy[],
): boolean {
  const cloud = cloudFieldsOf(group)
  return (
    !cloud || computeSyncChecksum(outgoingFields(group, conflicts)) !== computeSyncChecksum(cloud)
  )
}

/** A value both sides started from, which counts as seen whatever the clocks say. */
function startOf(value: unknown): SettingRecord {
  return { value, lamport: -1, updatedAt: 0, deviceId: '', merges: true }
}

/**
 * The start modes both sides started from. A mode the cloud had, or may have had, was taken back
 * where it is gone now, so the one here counts as known there and does not return. What it was is
 * not known then, so two that differ count as changed on both sides.
 */
function startOfModes(
  base: SettingRecord | undefined,
  mine: SettingRecord | undefined,
  synced: ReadonlySet<string> | null,
): SettingRecord {
  const here = isRecord(mine?.value) ? Object.entries(mine.value) : []
  const known = here.flatMap(([id]) => ((synced?.has(id) ?? true) ? [[id, null] as const] : []))
  return startOf({ ...Object.fromEntries(known), ...(isRecord(base?.value) ? base.value : {}) })
}

/**
 * Leaves out what the cloud got after a change that an earlier version made, as while it was
 * offline. It writes over what it has not seen, so what is missing there was not removed by its
 * user.
 */
function dropUnseen(
  theirs: SettingFields,
  start: SettingFields,
  history: Record<string, SettingRecord[]>,
): void {
  for (const [key, change] of Object.entries(theirs)) {
    const last = start[key]
    if (change.merges || !last) continue
    const [seen, ...earlier] = [last, ...(history[key] ?? [])].filter(
      ({ updatedAt }) => updatedAt <= change.updatedAt + CLOCK_SLACK_MS,
    )
    if (seen) start[key] = seen
    else delete start[key]
    history[key] = earlier
  }
}

/**
 * The modes taken back on one side, which the other may have changed: access never comes back. One
 * the other side made stricter meanwhile stays, and so does another of the strictest, since nothing
 * is stricter than that. It is compared with what both started from, since an agent without a mode
 * follows its own settings, and how strict those are is not known.
 */
function modesTakenBack(
  input: GroupMergeInput,
  start: SettingRecord | undefined,
  mine: SettingRecord,
  theirs: SettingRecord,
): string[] {
  const before = isRecord(start?.value) ? start.value : {}
  const sides = [mine.value, theirs.value].filter(isRecord)
  return Object.keys(before).filter((id) => {
    const left = sides.filter((modes) => Object.hasOwn(modes, id))
    if (left.length === sides.length) return false
    const [other] = left
    if (!other || !outlastsClear(id, other[id], before[id])) return true
    return other === mine.value && isJoinedMode(input, [id])
  })
}

/** Whether a mode changed from `before` stays though the other side cleared it. */
function outlastsClear(agentId: string, mode: unknown, before: unknown): boolean {
  if (isStricter(agentId, mode, before)) return true
  return mode !== before && rankOf(agentId, mode) === 1 && rankOf(agentId, before) === 1
}

/** How much an agent may do without asking in `mode`, 1 for the least, null when not known. */
function rankOf(agentId: string, mode: unknown): number | null {
  const harness = agentId as HarnessId
  if (!isRankedHarness(harness) || typeof mode !== 'string') return null
  return permissionModeRank(harness, mode)
}

/** Whether `mode` lets the agent do less without asking than `other`, as far as that is known. */
function isStricter(agentId: string, mode: unknown, other: unknown): boolean {
  const rank = rankOf(agentId, mode)
  const than = rankOf(agentId, other)
  return rank !== null && than !== null && rank < than
}

/** The side whose start mode is the stricter one, null when that is not known. */
function stricterSide(agentId: string, here: unknown, inCloud: unknown): 'here' | 'cloud' | null {
  if (isStricter(agentId, here, inCloud)) return 'here'
  return isStricter(agentId, inCloud, here) ? 'cloud' : null
}

/** Whether the start mode here is one this computer joined with, which its user has yet to settle. */
function isJoinedMode({ open, hasSynced }: GroupMergeInput, entry: EntryPath): boolean {
  const asked = askedAbout(open, entry)
  return asked ? asked.joined === true : !hasSynced
}

/** What the user is asked about a start mode. */
function askedAbout(open: readonly HeldSetting[], entry: EntryPath): HeldSetting | undefined {
  return openConflictsOf(open, START_MODES).find((conflict) => sameValue(conflict.entry, entry))
}

/**
 * Settles a start mode both sides changed: the stricter one is for both. Two that are alike, or
 * that nothing ranks, wait for the user. So does a stricter one on a computer that joined with it,
 * since a new computer must not narrow all the others.
 */
function modeSettler(input: GroupMergeInput): SettleEntry {
  const { open, base } = input
  return (key, entry, here, inCloud) => {
    const [agentId] = entry
    if (key !== START_MODES || agentId === undefined) return undefined
    // Nothing new came, so what differs is what the user chose here while being asked.
    if (askedAbout(open, entry) && sameValue(inCloud, entryAt(base?.[key]?.value, entry))) {
      return undefined
    }
    const side = stricterSide(agentId, here, inCloud)
    if (side === 'cloud') return inCloud
    return side === 'here' && !isJoinedMode(input, entry) ? here : undefined
  }
}

/**
 * Whether the user took a start mode back, or narrowed it, where they are asked about it. That is
 * an answer, and one that has to reach the other computers.
 */
function isNarrowedHere({ itemId, entry, localValue, remoteValue, joined }: HeldSetting): boolean {
  const [agentId] = entry ?? []
  if (itemId !== START_MODES || agentId === undefined) return false
  return (
    localValue === null || (!joined && stricterSide(agentId, localValue, remoteValue) === 'here')
  )
}

interface GroupMerge extends MergeScalarFieldsResult {
  merged: SettingFields
  /** What only the user can settle; it keeps the value here. */
  conflicts: SettingConflict[]
}

interface GroupMergeInput {
  local: SettingFields
  remote: SettingFields
  base: SettingFields | undefined
  history?: Record<string, SettingRecord[]>
  /** The settings chosen here, also those that never synced. */
  chosen: Record<string, unknown>
  /** Whether the settings synced here before, so that one that did not is a new choice. */
  hasSynced: boolean
  /** The agents whose start mode the cloud had, or null when nothing tells. */
  syncedModes: ReadonlySet<string> | null
  /** The conflicts kept here. Those a change opens are added. */
  open: HeldSetting[]
  /** Whether a setting is merged by entry rather than as one value. */
  isMerged: (key: string) => boolean
  lamport: number
  now: number
  deviceId: string
}

/**
 * The fields here with what was chosen here and never synced, which would else give way to the
 * cloud's as a whole. A computer that joins adds only what its user filled in.
 */
function withChosen(
  { chosen, hasSynced, lamport, now, deviceId }: GroupMergeInput,
  mine: SettingFields,
  theirs: SettingFields,
): SettingFields {
  if (!hasSynced) return joiningFields(chosen, mine, theirs)
  const defaults = settingDefaults()
  const added = Object.keys(theirs).filter(
    (key) => !mine[key] && Object.hasOwn(chosen, key) && !sameValue(chosen[key], defaults[key]),
  )
  const records = added.map((key): [string, SettingRecord] => {
    const value = structuredClone(chosen[key])
    return [key, { value, lamport: lamport + 1, updatedAt: now, deviceId, merges: true }]
  })
  return { ...mine, ...Object.fromEntries(records) }
}

/** Merges the fields here with the cloud's. A setting that is one value is the newer one's. */
function mergeGroup(input: GroupMergeInput): GroupMerge {
  const { remote, isMerged, now, deviceId } = input
  const parts = (fields: SettingFields): SettingFields =>
    Object.fromEntries(Object.entries(fields).filter(([key]) => isMerged(key)))
  const single = mergeScalarFields(input.local, remote, input.lamport)
  noteSendChange(input.local, single)
  const theirs = parts(remote)
  const mine = withChosen(input, parts(input.local), theirs)
  const start: SettingFields = { ...input.base }
  const history = { ...input.history }
  dropUnseen(theirs, start, history)
  if (theirs[START_MODES]) {
    const { [START_MODES]: known } = start
    start[START_MODES] = startOfModes(known, mine[START_MODES], input.syncedModes)
    // An earlier version may have left out a mode it did not know, or its user took it back.
    delete history[START_MODES]
  }
  const entries = mergeSettings({
    local: mine,
    remote: theirs,
    base: start,
    history,
    held: heldEntries(input.open),
    settle: modeSettler(input),
    lamport: single.nextLamport,
    now,
    deviceId,
  })
  const result: GroupMerge = {
    merged: { ...single.merged, ...entries.merged },
    changedKeys: [...single.changedKeys.filter((key) => !isMerged(key)), ...entries.changedKeys],
    conflicts: entries.conflicts,
    nextLamport: entries.lamport,
  }
  dropModesTakenBack(input, result, start, mine, theirs)
  return result
}

function dropModesTakenBack(
  input: GroupMergeInput,
  result: GroupMerge,
  start: SettingFields,
  mine: SettingFields,
  theirs: SettingFields,
): void {
  const { now, deviceId } = input
  const record = result.merged[START_MODES]
  if (!mine[START_MODES] || !theirs[START_MODES] || !isRecord(record?.value)) return
  const gone = modesTakenBack(input, start[START_MODES], mine[START_MODES], theirs[START_MODES])
  const kept = Object.entries(record.value).filter(([id]) => !gone.includes(id))
  if (kept.length === Object.keys(record.value).length) return
  const value = Object.fromEntries(kept)
  result.nextLamport += 1
  result.merged[START_MODES] = sameValue(value, theirs[START_MODES].value)
    ? structuredClone(theirs[START_MODES])
    : { value, lamport: result.nextLamport, updatedAt: now, deviceId, merges: true }
  result.changedKeys = result.changedKeys.filter((key) => key !== START_MODES)
  if (!sameValue(value, mine[START_MODES].value)) result.changedKeys.push(START_MODES)
}

/**
 * The fields here for a merge with the cloud's. A value of a group that never synced outranks the
 * mark of a cleared setting, so a clear takes nothing along that the cloud did not have.
 */
function withUnsyncedKept(
  group: PersistedSettingsGroupState | undefined,
  remote: SettingFields,
  lamport: number,
): SettingFields {
  const fields = { ...group?.fields }
  if (!group || !isUnsyncedGroup(group)) return fields
  for (const [key, theirs] of Object.entries(remote)) {
    const own = fields[key]
    if (!isClearedSetting(key, theirs.value)) continue
    if (!own || own.deleted || isClearedSetting(key, own.value)) continue
    fields[key] = { ...own, lamport: Math.max(lamport, theirs.lamport) + 1 }
  }
  return fields
}

/**
 * The newer of two versions of a section wins, but a field only the other one has was written by
 * a version that knows it, so it stays.
 */
function keepOtherFields(
  result: GroupMerge,
  key: string,
  sides: (SettingRecord | undefined)[],
  { now, deviceId }: { now: number; deviceId: string },
): void {
  const winner = result.merged[key]
  const values = sides.flatMap((side) =>
    side && !side.deleted && isRecord(side.value) ? [side.value] : [],
  )
  if (values.length < 2 || !winner || !isRecord(winner.value)) return
  const value = structuredClone(Object.assign({}, ...values, winner.value)) as unknown
  if (computeSyncChecksum(value) === computeSyncChecksum(winner.value)) return
  result.nextLamport += 1
  result.merged[key] = {
    value,
    lamport: result.nextLamport,
    updatedAt: now,
    deviceId,
    merges: true,
  }
  if (!result.changedKeys.includes(key)) result.changedKeys.push(key)
}

/** What a group comes to with a change, and what the change asks the user. */
export interface GroupChange {
  /** The settings whose value here is another one now. */
  changedKeys: string[]
  /** The conflicts that are new. */
  opened: HeldSetting[]
  nextLamport: number
}

/**
 * Whether a group is one this computer has synced before, rather than one it joins. A group the
 * cloud did not have in the last round is new to both sides, which is no joining.
 */
export function hasSyncedGroup(
  previous: PersistedSettingsGroupState | undefined,
  /** Whether the settings were part of the last round. */
  hadSettings: boolean,
): boolean {
  return (previous !== undefined && !isUnsyncedGroup(previous)) || hadSettings
}

/** Takes the cloud's version of a group in. */
export function takeCloudGroup(
  groupId: string,
  previous: PersistedSettingsGroupState | undefined,
  cloud: { etag: string; revision: number; remoteItemId: string; fields: SettingFields },
  {
    hadSettings,
    ...input
  }: Omit<GroupMergeInput, 'local' | 'remote' | 'base' | 'history' | 'hasSynced'> & {
    /** Whether the settings were part of the last round. */
    hadSettings: boolean
  },
): GroupChange & { group: PersistedSettingsGroupState } {
  const { fields: remote, ...version } = cloud
  const { open, now } = input
  const hasSynced = hasSyncedGroup(previous, hadSettings)
  const result = mergeGroup({
    ...input,
    local: withUnsyncedKept(previous, remote, input.lamport),
    remote,
    base: cloudFieldsOf(previous),
    history: previous?.history,
    hasSynced,
  })
  // An empty cloud map means following each agent's own settings. Their permissions are
  // unknown, so keep each joining mode here and the cloud empty until the user chooses.
  const modes = remote[START_MODES]
  if (modes && !modes.deleted && isRecord(modes.value)) {
    const joiningEmpty = !hasSynced && Object.keys(modes.value).length === 0
    for (const id of modesIn(result.merged)) {
      if (Object.hasOwn(modes.value, id)) continue
      const entry = [id]
      const asked = askedAbout(open, entry)
      if (joiningEmpty || (asked?.joined && asked.remoteValue === null)) {
        result.conflicts.push({ key: START_MODES, entry })
      }
    }
  }
  for (const key of PORTABLE_SETTINGS_SECTIONS) {
    keepOtherFields(result, key, [previous?.fields[key], remote[key]], input)
  }
  const group: PersistedSettingsGroupState = {
    ...version,
    ...nextCloudBase(previous, cloud.etag, remote),
    fields: result.merged,
  }
  const isInScope = (key: string): boolean => settingsGroupOf(key) === groupId
  const opened = trackSettingConflicts(open, group, isInScope, result.conflicts, now)
  if (!hasSynced) for (const conflict of opened) conflict.joined = true
  if (hasNews(group, open)) group.pendingUpload = true
  return { group, changedKeys: result.changedKeys, opened, nextLamport: result.nextLamport }
}

/** Merges what the user changed here while a round ran into the value the round came to. */
export function takeLateChange(
  group: PersistedSettingsGroupState,
  key: string,
  {
    before,
    current,
    ...rest
  }: {
    /** The value here that the round merged. */
    before: unknown
    current: unknown
  } & Pick<GroupMergeInput, 'open' | 'hasSynced' | 'lamport' | 'now' | 'deviceId'>,
): GroupChange {
  const merged = group.fields[key]
  const { open, hasSynced, now, deviceId } = rest
  const lamport = Math.max(rest.lamport, merged?.lamport ?? 0) + 1
  const result = mergeGroup({
    ...rest,
    local: { [key]: { value: current, lamport, updatedAt: now, deviceId, merges: true } },
    remote: merged ? { [key]: merged } : {},
    base: { [key]: startOf(before) },
    chosen: {},
    syncedModes: new Set(),
    isMerged: () => true,
    lamport,
  })
  group.fields[key] = result.merged[key]!
  const isInScope = (name: string): boolean => name === key
  const opened = trackSettingConflicts(open, group, isInScope, result.conflicts, now)
  if (!hasSynced) for (const conflict of opened) conflict.joined = true
  if (hasNews(group, open)) group.pendingUpload = true
  return { changedKeys: result.changedKeys, opened, nextLamport: result.nextLamport }
}

/**
 * Brings the open conflicts that `isInScope` names up to date with both sides, and settles those
 * where they agree by now, or where the user narrowed the start mode asked about. After a merge,
 * `found` are all that conflict there: others are settled and new ones opened. Returns the new ones.
 */
export function trackSettingConflicts(
  conflicts: HeldSetting[],
  group: PersistedSettingsGroupState,
  isInScope: (key: string) => boolean,
  found: readonly SettingConflict[] | null,
  now: number,
): HeldSetting[] {
  const nameOf = (key: string, entry: EntryPath) => JSON.stringify([key, ...entry])
  const names = found && new Set(found.map(({ key, entry }) => nameOf(key, entry)))
  const cloud = cloudFieldsOf(group)
  const open = new Set<string>()
  for (const conflict of conflicts) {
    if (conflict.domain !== 'settings' || conflict.resolved || !isInScope(conflict.itemId)) continue
    const local = group.fields[conflict.itemId]
    const remote = cloud?.[conflict.itemId]
    if (local) setConflictSide(conflict, 'local', local)
    if (remote) setConflictSide(conflict, 'remote', remote)
    const name = nameOf(conflict.itemId, conflict.entry ?? [])
    const isMerged = names !== null && !names.has(name)
    if (isMerged || conflict.localChecksum === conflict.remoteChecksum) conflict.resolved = true
    else if (isNarrowedHere(conflict)) {
      conflict.resolved = true
      group.pendingUpload = true
    } else open.add(name)
  }
  const opened = (found ?? []).flatMap(({ key, entry }): HeldSetting[] => {
    const local = group.fields[key]
    const remote = cloud?.[key]
    if (open.has(nameOf(key, entry)) || !local || !remote) return []
    const conflict: HeldSetting = {
      id: `conflict_${randomUUID()}`,
      domain: 'settings',
      itemId: key,
      ...(entry.length > 0 ? { entry: [...entry] } : {}),
      detectedAt: now,
      localUpdatedAt: now,
      remoteUpdatedAt: now,
      localDeviceId: null,
      remoteDeviceId: null,
      localValue: null,
      remoteValue: null,
      localChecksum: '',
      remoteChecksum: '',
      resolved: false,
    }
    setConflictSide(conflict, 'local', local)
    setConflictSide(conflict, 'remote', remote)
    return [conflict]
  })
  conflicts.push(...opened)
  return opened
}

function setConflictSide(
  conflict: SyncConflictCopy,
  side: 'local' | 'remote',
  record: SettingRecord,
): void {
  const value = entryAt(record.value, conflict.entry ?? []) ?? null
  conflict[`${side}Value`] = structuredClone(value)
  conflict[`${side}Checksum`] = computeSyncChecksum(value)
  conflict[`${side}UpdatedAt`] = record.updatedAt
  conflict[`${side}DeviceId`] = record.deviceId || null
}

/** Both texts of a conflicted setting in one, or null when they do not fit or are no texts. */
export function joinedTexts({
  domain,
  entry,
  localValue,
  remoteValue,
}: Pick<SyncConflictCopy, 'domain' | 'entry' | 'localValue' | 'remoteValue'>): string | null {
  if (domain !== 'settings' || entry?.length) return null
  return joinTexts(localValue, remoteValue, MAX_SESSION_TITLE_CONSTRAINTS_CHARS)
}

/**
 * The whole of a conflicted setting once the user chose a side, from what it is here. The conflict
 * may be about one entry of it.
 */
export function chosenSetting(
  conflict: SyncConflictCopy,
  whole: unknown,
  strategy: ConfigSyncConflictStrategy | 'custom',
  customValue: unknown,
): unknown {
  const { entry = [], remoteValue } = conflict
  // Without the rest of the setting, an entry of it would take the place of all.
  if (whole === undefined) throw new Error('This item cannot be read on this computer right now')
  // The conflict shows what was here when it was last looked at; the user may have changed it.
  const current = entryAt(whole, entry) ?? (entry.length === 0 ? conflict.localValue : undefined)
  const chosen =
    strategy === 'local'
      ? current
      : strategy === 'remote'
        ? remoteValue
        : strategy === 'both'
          ? joinedTexts({ ...conflict, localValue: current })
          : customValue
  if (strategy === 'both' && chosen === null) throw new Error('This item cannot be kept twice')
  if (entry.length === 0 && (chosen === null || chosen === undefined)) {
    throw new Error('This item cannot be read on this computer right now')
  }
  return withEntry(whole, entry, chosen ?? undefined)
}

/**
 * Takes the value the user chose for a conflicted setting into its group, which goes out when the
 * cloud has another one. The conflict has to be settled by then.
 */
export function settleSetting(
  group: PersistedSettingsGroupState,
  key: string,
  record: SettingRecord,
  conflicts: readonly SyncConflictCopy[],
): void {
  const inCloud = cloudFieldsOf(group)?.[key]
  const held = openConflictsOf(conflicts, key)
  if (inCloud && !inCloud.deleted) {
    const sent = outgoingRecord(record, held, inCloud)
    if (sameValue(sent.value, inCloud.value)) {
      group.fields[key] = { ...structuredClone(inCloud), value: record.value }
      return
    }
  }
  group.fields[key] = record
  group.pendingUpload = true
}
