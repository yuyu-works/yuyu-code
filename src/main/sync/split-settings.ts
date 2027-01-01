import { isAtLimitMode, type AtLimitMode } from '@shared/at-limit'
import { isPortableAgent } from '@shared/config-sync-bridge'
import { canonicalJson, compareLwwClock, type MergeScalarFieldsResult } from './merge'
import { PLUGIN_PARTS } from './plugin-parts'
import type { SettingFields, SettingRecord } from './settings-merge'

/**
 * Parts of synced settings that travel under a key of their own. A released version refuses a field
 * or list entry it does not know, and all the settings that came with it, but it skips a key it
 * does not know. So whatever a synced setting gains after a release is listed here.
 */
export interface SplitSetting {
  /** The setting the part belongs to. */
  parent: string
  /** Set when the part names other items of its setting, so how it reads depends on those. */
  dependsOnRest?: true
  /** The part, or undefined when the value does not say. */
  read(value: unknown): unknown
  /**
   * The value without the part, as released versions take it. Undefined when nothing is left that
   * they take: the setting then stays out of the upload, and they keep what they have.
   */
  without(value: unknown): unknown
  /** The value with the part set. */
  with(value: unknown, part: unknown): unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A field of a setting that is a record. */
function field(parent: string, name: string): SplitSetting {
  return {
    parent,
    read: (value) => (isRecord(value) && Object.hasOwn(value, name) ? value[name] : undefined),
    without: (value) =>
      isRecord(value)
        ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== name))
        : value,
    with: (value, part) => (isRecord(value) ? { ...value, [name]: part } : value),
  }
}

/** An entry of a setting that is a list, synced as whether the list has it. */
function entry(parent: string, name: string): SplitSetting {
  const without = (value: unknown): unknown =>
    Array.isArray(value) ? value.filter((item) => item !== name) : value
  return {
    parent,
    read: (value) => (Array.isArray(value) ? value.includes(name) : undefined),
    without,
    with: (value, part) => {
      if (!Array.isArray(value)) return value
      return part === true ? [...(without(value) as unknown[]), name] : without(value)
    },
  }
}

/**
 * A setting that is one choice, of which released versions refuse `later`. The choice travels whole
 * under its own key, and under the setting's key only when released versions take it.
 */
function choice(parent: string, later: readonly string[]): SplitSetting {
  return {
    parent,
    read: (value) => value,
    without: (value) => (later.includes(value as string) ? undefined : value),
    with: (_, part) => part,
  }
}

const SEND = 'general.runningSend'
const SEND_CHOICE = 'general.runningSend.choice'

export const SPLIT_SETTINGS = {
  [SEND_CHOICE]: choice(SEND, ['quickReply']),
  'idleSessions.compact': field('idleSessions', 'compact'),
  'idleSessions.compactMinPercent': field('idleSessions', 'compactMinPercent'),
  'idleSessions.compactLeadMinutes': field('idleSessions', 'compactLeadMinutes'),
  'idleSessions.compactShortCache': field('idleSessions', 'compactShortCache'),
  'idleSessions.compactBotMain': field('idleSessions', 'compactBotMain'),
  'usage.indicators.cacheHit': entry('usage.indicators', 'cacheHit'),
  'remoteDesktop.shortcuts.mac': field('remoteDesktop.shortcuts', 'mac'),
  'remoteDesktop.shortcuts.windows': field('remoteDesktop.shortcuts', 'windows'),
  ...PLUGIN_PARTS,
} as const satisfies Record<string, SplitSetting>

/**
 * Older clients only change the parent. Compare local edits against the winning choice on both
 * keys, without rewriting either cloud record just because the other one won.
 */
export function runningSendFields(fields: SettingFields | undefined): SettingFields {
  const parent = fields?.[SEND]
  const part = fields?.[SEND_CHOICE]
  if (!parent || !part || parent.deleted || part.deleted) return {}
  if (parent.value !== 'queue' && parent.value !== 'steer') return {}
  if (part.value !== 'queue' && part.value !== 'steer' && part.value !== 'quickReply') return {}
  const latest = compareLwwClock(parent, part) > 0 ? parent : part
  return { [SEND]: latest, [SEND_CHOICE]: latest }
}

// A newer clock alone can switch which value wins, even if neither scalar changed its value.
export function noteSendChange(local: SettingFields, result: MergeScalarFieldsResult): void {
  const before = runningSendFields(local)[SEND]
  const after = runningSendFields(result.merged)[SEND]
  if (!before || !after || before.value === after.value) return
  const key = after === result.merged[SEND] ? SEND : SEND_CHOICE
  if (!result.changedKeys.includes(key)) result.changedKeys.push(key)
}

/** Discard a stale part even when both keys arrived together or only the loser changed. */
export function takeLatestSend(
  fields: SettingFields | undefined,
  incoming: Record<string, unknown>,
): void {
  for (const [key, record] of Object.entries(runningSendFields(fields))) {
    if (record !== fields?.[key]) delete incoming[key]
  }
}

const SPLIT: ReadonlyMap<string, SplitSetting> = new Map(Object.entries(SPLIT_SETTINGS))

export function splitSetting(key: string): SplitSetting | undefined {
  return SPLIT.get(key)
}

/** A setting's value as it is uploaded, without the parts that have a key of their own. */
export function withoutSplitParts(key: string, value: unknown): unknown {
  let rest = value
  for (const split of SPLIT.values()) if (split.parent === key) rest = split.without(rest)
  return rest
}

/** A value from another device with the parts it leaves out as `current` has them. */
export function keepSplitParts(key: string, value: unknown, current: unknown): unknown {
  let kept = value
  for (const split of SPLIT.values()) {
    if (split.parent !== key || saysPart(split, value)) continue
    const part = split.read(current)
    if (part !== undefined) kept = split.with(kept, part)
  }
  return kept
}

/** Whether a value has the part inside. A list without the entry may just not know of it. */
function saysPart(split: SplitSetting, value: unknown): boolean {
  const part = split.read(value)
  return part !== undefined && !(Array.isArray(value) && isNoPart(split, part))
}

/** Whether a part is what a list has that says nothing of it. */
export function isNoPart(split: SplitSetting, part: unknown): boolean {
  const none = split.read([])
  return none !== undefined && JSON.stringify(part) === JSON.stringify(none)
}

/**
 * The records of a group from the cloud with every part under its own key. Development builds
 * uploaded some inside their setting. Returns the same object when there are none.
 */
export function splitRecords(fields: SettingFields): SettingFields {
  let result = fields
  for (const [key, split] of SPLIT) {
    const record = Object.hasOwn(result, split.parent) ? result[split.parent] : undefined
    if (!record || record.deleted) continue
    const rest = split.without(record.value)
    if (rest === undefined || canonicalJson(rest) === canonicalJson(record.value)) continue
    const { lamport, updatedAt, deviceId } = record
    const part: SettingRecord = { value: split.read(record.value), lamport, updatedAt, deviceId }
    result = {
      [key]: part,
      ...result,
      [split.parent]: { ...record, value: rest },
    }
  }
  return result
}

function modeHere(value: unknown): AtLimitMode | undefined {
  if (!value || typeof value !== 'object' || !('mode' in value)) return undefined
  if (value.mode === 'swap') return 'wait'
  return isAtLimitMode(value.mode) ? value.mode : undefined
}

/** Only a local choice can change a cloud rule. Keep the fields this client cannot edit. */
export function portableAtLimit(
  rules: Record<string, unknown>,
  known: Record<string, unknown> = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [id, value] of Object.entries(rules)) {
    if (!isPortableAgent(id)) continue
    const mode = modeHere(value)
    if (!mode) continue
    const previous = known[id]
    if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
      out[id] = structuredClone(modeHere(previous) === mode ? previous : { ...previous, mode })
    } else {
      out[id] = { mode }
    }
  }
  return out
}

/** A missing entry stays put. Only an explicit null clears an agent's own choice. */
export function withPortableAtLimit(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const out = structuredClone(current)
  for (const [id, value] of Object.entries(incoming)) {
    if (!isPortableAgent(id)) continue
    const mode = modeHere(value)
    if (mode) out[id] = { mode }
    else if (value === null) out[id] = null
  }
  return out
}
