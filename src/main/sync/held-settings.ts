import type { LocalSyncAdapter } from './manager'
import { computeSyncChecksum as checksumOf } from './merge'
import { isClearedSetting } from './provider'
import type { SettingFields } from './settings-merge'
import { runningSendFields } from './split-settings'

/** Before the key of a client preference in `held`, which differs from the setting of that key. */
export const HELD_PREF = 'prefs:'

/** What earlier versions had for settings that are in px now, which `held` may still note. */
const EARLIER_VALUES: Readonly<Record<string, readonly unknown[]>> = {
  'appearance.textSize': ['small', 'default', 'large'],
  'appearance.codeSize': ['small', 'default', 'large'],
}

/**
 * Whether `known`, what the cloud has for a setting, reads here as `value`. An earlier version
 * may have written the same choice differently, and converting it is no change of the user's.
 */
export function isSameHere(
  adapter: LocalSyncAdapter,
  name: string,
  known: unknown,
  value: unknown,
): boolean {
  if (known === undefined || value === undefined) return false
  const own = checksumOf(value)
  if (checksumOf(known) === own) return true
  const here = adapter.settingHere?.(name, known)
  return here !== undefined && checksumOf(here) === own
}

export function isHeld(
  adapter: LocalSyncAdapter,
  state: {
    held?: Record<string, string | null>
    settingsGroups: Record<string, { fields: SettingFields }>
  },
  name: string,
  value: unknown,
): boolean {
  const held = state.held?.[name]
  if (held === undefined) return false
  if (held === (value === undefined ? null : checksumOf(value))) return true
  // Older clients exported only the parent. Its unchanged value is not a new choice.
  if (held === null && name === 'general.runningSend.choice') {
    const fields = state.settingsGroups.general?.fields
    return (
      fields?.['general.runningSend']?.value === value &&
      runningSendFields(fields)[name]?.value === 'quickReply'
    )
  }
  // Noted by a version that did not export a missing value as a cleared one.
  if (held === null) return isClearedSetting(name, value)
  // Noted by a version that wrote the same choice differently.
  const key = name.startsWith(HELD_PREF) ? name.slice(HELD_PREF.length) : name
  return (EARLIER_VALUES[key] ?? []).some(
    (earlier) => held === checksumOf(earlier) && isSameHere(adapter, key, earlier, value),
  )
}
