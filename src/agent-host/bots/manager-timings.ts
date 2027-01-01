// How long the Bot manager waits and how much it keeps.

/** How long a grant card waits for the owner's own work, and for work from someone else. */
export const OWNER_ACCESS_WAIT_MS = 10 * 60_000

/** How far back a Bot's view lists hand-offs that ended. */
export const BOT_HANDOFF_VIEW_DAYS = 7

/** The most hand-offs a Bot's view lists. */
export const BOT_HANDOFF_VIEW_MAX = 100

export const EXTERNAL_ACCESS_WAIT_MS = 24 * 60 * 60_000

/** Debounce window (ms) for coalescing concurrent work reports into one main wakeup. */
export const REPORT_DEBOUNCE_MS = 1_500

/** How long state changes gather before the runtime file is written once. */
export const RUNTIME_SAVE_MS = 200

/** How often delivered work is checked for a merged change whose worktree can go. */
export const DELIVERY_SWEEP_EVERY_MS = 15 * 60_000

/** Backoff steps after a delivery check sees the change is still kept with no state change. */
export const DELIVERY_KEPT_BACKOFF_MS = [
  15 * 60_000,
  60 * 60_000,
  4 * 60 * 60_000,
  24 * 60 * 60_000,
] as const

/** Backoff steps when the work's peer computer is offline; never stops permanently. */
export const DELIVERY_OFFLINE_BACKOFF_MS = [
  5 * 60_000,
  15 * 60_000,
  60 * 60_000,
  4 * 60 * 60_000,
] as const

/** Backoff steps when the peer reports the work session is missing. */
export const DELIVERY_NOT_FOUND_BACKOFF_MS = [
  60 * 60_000,
  4 * 60 * 60_000,
  24 * 60 * 60_000,
] as const

/** Minimum interval between turn-end sibling rechecks for the same project and host. */
export const DELIVERY_PROJECT_RECHECK_COOLDOWN_MS = 5 * 60_000

/** How many overdue/untracked deliveries may be checked immediately on startup before staggering. */
export const DELIVERY_RESTART_STAGGER_BATCH = 5

/** Upper bound on startup stagger delay so overdue work is still checked well within a day. */
export const DELIVERY_RESTART_STAGGER_MAX_MS = 6 * 60 * 60_000

/** How often a cleanup something held up is checked for the end of that. */
export const HELD_CLEANUP_CHECK_MS = 5_000

/** The longest wait between two tries that had to look at the worktree. */
export const HELD_CLEANUP_MAX_MS = 15 * 60_000

/** How long after it ended work is still checked for a merge, or for a cleanup held up. */
export const DELIVERY_WATCH_MS = 7 * 24 * 60 * 60_000

/** How long work with nothing to deliver is left alone before the checks take its worktree too. */
export const UNDELIVERED_KEEP_MS = 24 * 60 * 60_000

/** How long after a start finished work is looked at for sessions to archive. */
export const FINISHED_WORK_DELAY_MS = 60_000

/** How long until ended work that could not be cleaned up or archived is tried again. */
export const LEFT_WORK_RETRY_MS = 24 * 60 * 60_000

/** Default inactivity window (ms) after a final reply or report_delivery before sending a non-destructive stall notice. */
export const DEFAULT_WORK_STALL_NOTICE_MS = 5 * 60_000

/**
 * Multiplier for stall notices when a Bot work turn has already finished (`ready`) and only
 * non-daemon background commands keep the work open. Longer than the running-turn window because
 * background builds and test suites routinely run past five minutes.
 */
export const WORK_STALL_IDLE_BACKGROUND_MULTIPLIER = 3

/** Default wait (ms) before reminding about a finished Bot work session held only by background commands. */
export const DEFAULT_WORK_STALL_IDLE_BACKGROUND_NOTICE_MS =
  DEFAULT_WORK_STALL_NOTICE_MS * WORK_STALL_IDLE_BACKGROUND_MULTIPLIER

/** The most characters of what someone outside asked that a notice keeps. */
export const ASKED_CHARS = 280

/** How long work waits for its computer to come online before it expires. */
export const WAIT_HOST_MS = 24 * 60 * 60_000

/** The first and the longest wait before work whose session could not be looked at is again. */
export const WAITING_LOOK_MS = 15_000
export const WAITING_LOOK_MAX_MS = 15 * 60_000

/** How long the end of the app waits for a message that is just being handed over. */
export const HANDOVER_END_MS = 300

/** How often the Bots' temporary folders are swept. */
export const TEMP_SWEEP_EVERY_MS = 6 * 60 * 60_000

/** A turn failing this soon after its computer came back failed because of the cut. */
export const CUT_GRACE_MS = 2 * 60_000

/** A webhook call is answered by then, before the connector's 10 seconds run out. */
export const WEBHOOK_ANSWER_MS = 7_000

/** How long a timestamped webhook signature (Kettu/Gitee) is remembered for replay dedup. */
export const WEBHOOK_SEEN_MS = 10 * 60_000

/** How long an untimestamped GitHub webhook signature is remembered to prevent replay. */
export const GITHUB_WEBHOOK_SEEN_MS = 30 * 24 * 60 * 60_000

/** Waits before each further try of a callback; there are as many tries as waits plus one. */
export const WEBHOOK_CALLBACK_RETRY_MS = [2_000, 10_000]

/** The most of a final reply a callback carries. */
export const WEBHOOK_RESULT_CHARS = 100_000

/** How long remote host target discovery results stay warm for Bot main-session preambles. */
export const REMOTE_TARGETS_TTL_MS = 30_000

/** Interval (ms) to reconcile persisted `waiting_host` work against already-online remote hosts. */
export const WAITING_HOST_RECONCILE_MS = 15_000

/** Give short-lived remote requests time to settle before posting a card or waking the Bot. */
export const REMOTE_PERMISSION_RECHECK_MS = 2_000
export const REMOTE_PERMISSION_RETRY_MS = [1_000, 3_000, 6_000]

/** Cap on remote host discovery during Bot main-session startup so slow peers cannot stall the first turn. */
export const PREAMBLE_REMOTE_TARGETS_TIMEOUT_MS = 3_000
