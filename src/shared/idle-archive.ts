/** How long a session may sit without activity before Kettu archives it, in days. */
export const IDLE_ARCHIVE_DAYS = [7, 14, 30, 90] as const
export type IdleArchiveDays = (typeof IDLE_ARCHIVE_DAYS)[number]

export function isIdleArchiveDays(value: unknown): value is IdleArchiveDays {
  return (IDLE_ARCHIVE_DAYS as readonly unknown[]).includes(value)
}

/**
 * The days a host archives by; null while it archives nothing. The choice syncs between computers,
 * but each archives only once its own user saw how many sessions go: `confirmed` is the shortest
 * time agreed to there, so a shorter one from elsewhere waits for a new answer.
 */
export function effectiveIdleArchiveDays(
  days: number | null | undefined,
  confirmed: number | null | undefined,
): IdleArchiveDays | null {
  if (!isIdleArchiveDays(days) || !isIdleArchiveDays(confirmed)) return null
  return days >= confirmed ? days : null
}

/**
 * Whether the user has to see how many sessions go before a choice applies: turning it on here, or
 * a shorter time than the one in effect.
 */
export function asksBeforeIdleArchive(
  current: { days: number | null | undefined; confirmed: number | null | undefined },
  choice: IdleArchiveDays,
): 'always' | 'if-any' | 'no' {
  const effective = effectiveIdleArchiveDays(current.days, current.confirmed)
  if (effective === null) return 'always'
  return choice < effective ? 'if-any' : 'no'
}

/** yuyu: Unreadable records or backup copies currently pausing auto-archive on a host. */
export interface IdleArchivePause {
  /** Paths of the files on that host; empty when auto-archive is not paused. */
  files: string[]
}

export type IdleArchiveRowNote =
  | { kind: 'waiting'; days: IdleArchiveDays }
  | { kind: 'paused'; files: readonly string[] }
  | { kind: 'default' }

/** yuyu: Which description the auto-archive row shows for a host's settings and pause state. */
export function idleArchiveRowNote(state: {
  days: IdleArchiveDays | null
  confirmed: IdleArchiveDays | null
  pause?: IdleArchivePause | null
}): IdleArchiveRowNote {
  if (state.days !== null && effectiveIdleArchiveDays(state.days, state.confirmed) === null) {
    return { kind: 'waiting', days: state.days }
  }
  const files = state.pause?.files ?? []
  if (effectiveIdleArchiveDays(state.days, state.confirmed) !== null && files.length > 0) {
    return { kind: 'paused', files }
  }
  return { kind: 'default' }
}

export type IdleArchiveDialogMode =
  { kind: 'paused'; files: readonly string[] } | { kind: 'count'; count: number } | { kind: 'none' }

/** yuyu: Which body the confirmation dialog shows from `sessions.countInactive`'s answer. */
export function idleArchiveDialogMode(result: {
  count: number
  paused?: IdleArchivePause | null
}): IdleArchiveDialogMode {
  const files = result.paused?.files ?? []
  if (files.length > 0) return { kind: 'paused', files }
  return result.count > 0 ? { kind: 'count', count: result.count } : { kind: 'none' }
}

/** yuyu: Whether shortening an active idle-archive window can apply without asking first. */
export function skipsIdleArchiveConfirm(
  asks: 'always' | 'if-any' | 'no',
  result: { count: number; paused?: IdleArchivePause | null },
): boolean {
  return asks === 'if-any' && result.count === 0 && (result.paused?.files.length ?? 0) === 0
}

/** yuyu: Whether every path pausing auto-archive is a `.corrupt-` backup copy. */
export function areIdleArchiveBackupFiles(files: readonly string[]): boolean {
  return files.length > 0 && files.every((file) => /\.corrupt-[^/\\]+$/.test(file))
}
