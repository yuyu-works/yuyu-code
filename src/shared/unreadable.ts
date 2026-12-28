/** What a copy that was kept of damaged data held. */
export type UnreadableKind = 'sessions' | 'botRequests' | 'botHandoffs' | 'botRecords' | 'providers'

/** A file of the host that did not read whole, for the user to be told of once. */
export interface UnreadableNotice {
  id: string
  kind: UnreadableKind
  /** How many entries did not read; null when nothing of the file did. */
  entries: number | null
  /** Up to three affected sessions, with their identifiers when available. */
  sessionNames?: string[]
  /** The full path of the copy of the original, on the host's computer. */
  copy: string
  /** True when the original file itself could not be read and was left untouched. */
  untouched?: true
}

const CLEANUP_HOLDING_KINDS: ReadonlySet<UnreadableKind> = new Set([
  'botRequests',
  'botHandoffs',
  'botRecords',
])

/** Whether a kept copy of this kind pauses automatic cleanup of old worktrees and sessions until removed and the host restarts. */
export function unreadableKindHoldsCleanup(kind: UnreadableKind): boolean {
  return CLEANUP_HOLDING_KINDS.has(kind)
}

export const MAX_UNREADABLE_SEEN = 100
export const MAX_UNREADABLE_ID_CHARS = 300
