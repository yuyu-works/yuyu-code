import type { PlanEntry, ThreadState } from '@shared/thread'
import type { EarlierHistory } from './thread-earlier'

export type HistoryGapDirection = 'after' | 'before'

/**
 * An unloaded span of history between a jumped-to earlier window and the live tail of a thread.
 * `beforeEntryId` is the first entry of the live tail right after the gap; entries loaded on
 * demand insert immediately before it until `from` reaches `before` and the gap closes.
 */
export interface HistoryGap {
  /** Inclusive cursor for the next unloaded entry after the jumped window. */
  from: number
  /** Exclusive cursor for the first entry of the live tail after the gap. */
  before: number
  /** Entry ID of the first entry in the live tail immediately after the gap. */
  beforeEntryId: string
  loading: boolean
  failure: {
    message: string
    direction: HistoryGapDirection
    count: number
    retryAt: number
  } | null
}

export interface JumpLoadResult {
  ok: boolean
  /** Present when loading failed with a host/network error; omitted when superseded or absent. */
  error?: string
}

export interface Replica {
  state: ThreadState | null // null until the first snapshot arrives
  seq: number
  /** The start of the host that counts `seq`; absent from older hosts. */
  epoch?: string
  status: 'loading' | 'ready' | 'error'
  error: string | null
  /** The cursor for the page before the loaded ones, or null once the thread's start is loaded. */
  older: number | null
  loadingOlder: boolean
  /**
   * The last older page's failure, until a page arrives: its error, how many failed in a row, and
   * when scrolling may ask again (`performance.now()` time).
   */
  olderFailure: { message: string; count: number; retryAt: number } | null
  /** Unloaded middle history between an earlier jumped window and the live tail, or null. */
  gap: HistoryGap | null
  /** The latest plan when it lies before the loaded pages. */
  plan: PlanEntry | null
  /** List metadata from released pages. No message bodies or diff contents. */
  earlier?: EarlierHistory
  /**
   * True when the active streaming reply has gone silent without new prose (>= 6 s) or was
   * interleaved by a `plan` update, so the UI smoothly yields the turn mark to `TurnStatus`.
   */
  writingStalled: boolean
  /** Milliseconds to add to the host's times to read them on this computer's clock. */
  clockOffset?: number
  /**
   * The state is what this computer kept of the thread, shown until a snapshot takes its place: no
   * patch follows on it and no page joins it.
   */
  kept?: true
  /**
   * Set after a reconnect or dropped-patch resync until a fresh snapshot replaces the state, so
   * summary views do not re-inject pre-reconnect waiting cards.
   */
  stale?: true
  /** Waiting ids kept from an earlier page until `sessions.entry` or a patch confirms them. */
  unverifiedWaiting?: ReadonlySet<string>
}
