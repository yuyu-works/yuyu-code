// How far an agent's sessions may go starting sessions of their own through Kettu's session tools:
// a host's optional guardrails, unlimited by default and configurable in Settings › Agents.

/**
 * Optional per-starter session limits; null means unlimited.
 * - `working`: concurrent working child sessions (local + remote combined).
 * - `reports`: completion reports allowed to wake a session since the user last wrote there.
 * - `unarchived`: unarchived child sessions kept open per parent session.
 */
export interface StartedSessionLimits {
  working: number | null
  reports: number | null
  unarchived: number | null
}

/** Maximum character lengths for session titles and prompts in session tools and plugin calls. */
export const SESSION_TITLE_CHARS = 120
export const SESSION_TEXT_CHARS = 100_000

export const STARTED_LIMIT_KEYS = ['working', 'reports', 'unarchived'] as const
export type StartedLimitKey = (typeof STARTED_LIMIT_KEYS)[number]

export const DEFAULT_STARTED_LIMITS: Readonly<StartedSessionLimits> = {
  working: null,
  reports: null,
  unarchived: null,
}

/** The host's settings for the sessions agents start: the limits, and where new ones show. */
export interface StartedSessionSettings extends StartedSessionLimits {
  /** New ones show at the top level of the list instead of under the session that started them. */
  topLevel: boolean
}

export const DEFAULT_STARTED_SESSIONS: Readonly<StartedSessionSettings> = {
  ...DEFAULT_STARTED_LIMITS,
  topLevel: false,
}

/** Legacy default limits used for one-time migration of existing settings.json files to unlimited. */
export const LEGACY_DEFAULT_STARTED_LIMITS = {
  working: 3,
  reports: 10,
} as const

export const STARTED_LIMIT_MIN = 1
/** Keeps a typo from lifting a limit for good. */
export const STARTED_LIMIT_MAX = 100

export function isStartedLimit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= STARTED_LIMIT_MIN &&
    value <= STARTED_LIMIT_MAX
  )
}

export function isStartedLimitOrNull(value: unknown): value is number | null {
  return value === null || isStartedLimit(value)
}
