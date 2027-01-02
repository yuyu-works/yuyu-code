// Field validators and migration for the `idleSessions` settings section.

import {
  IDLE_COMPACT_LEAD_MINUTES,
  IDLE_COMPACT_MIN_PERCENTS,
  IDLE_LIMITS,
  IDLE_RELEASE_MODES,
  IN_VIEW_MINUTES,
  OUT_OF_VIEW_MINUTES,
} from '@shared/idle-release'

type Check = (value: unknown, path: string) => string | null

const oneOf =
  (...values: readonly unknown[]): Check =>
  (value, path) =>
    values.includes(value)
      ? null
      : `"${path}" must be one of ${values.map((v) => JSON.stringify(v)).join(', ')}`

const isBoolean: Check = (value, path) =>
  typeof value === 'boolean' ? null : `"${path}" must be a boolean`

export const IDLE_SESSIONS_FIELDS: Record<string, Check> = {
  release: oneOf(...IDLE_RELEASE_MODES),
  outOfView: oneOf(...OUT_OF_VIEW_MINUTES),
  inView: oneOf(...IN_VIEW_MINUTES),
  limit: oneOf(...IDLE_LIMITS),
  compact: isBoolean,
  compactBotMain: isBoolean,
  compactMinPercent: oneOf(...IDLE_COMPACT_MIN_PERCENTS),
  compactLeadMinutes: oneOf(...IDLE_COMPACT_LEAD_MINUTES),
  compactShortCache: isBoolean,
}

export function restoreIdleCompaction(
  value: Record<string, unknown>,
  target: Record<string, unknown>,
  version: unknown,
): void {
  // Older desktops compacted short caches whenever idle compaction was enabled.
  if (value.compact === true && !('compactShortCache' in value)) {
    target.compactShortCache = version === undefined
  }
}
