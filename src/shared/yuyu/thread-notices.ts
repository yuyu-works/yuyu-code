// Structured metadata attached to persisted host thread notices so the desktop UI can re-localize
// them immediately when the interface language changes, while keeping `title` and `description`
// populated for older desktop clients and mobile apps.

export const PROVIDER_FAILURE_KINDS = [
  'balance',
  'quota',
  'key',
  'denied',
  'missing',
  'noRoute',
  'rateLimited',
  'offline',
  'server',
] as const

export type ProviderFailureKind = (typeof PROVIDER_FAILURE_KINDS)[number]

export const PROTOCOL_BRIDGE_REASONS = [
  'network',
  'integrity',
  'untrusted',
  'not_found',
  'invalid',
  'io',
  'unknown',
] as const

export type ProtocolBridgeReasonCode = (typeof PROTOCOL_BRIDGE_REASONS)[number]

export const UPDATE_RESUME_BLOCKED_REASONS = [
  'archived',
  'projectArchived',
  'awaitingUser',
  'projectMissing',
  'worktreeMissing',
  'agentDisabled',
  'agentUnavailable',
  'agentSignIn',
  'heldOutside',
  'failed',
] as const

export type UpdateResumeBlockedReason = (typeof UPDATE_RESUME_BLOCKED_REASONS)[number]

export type ThreadNoticeExitDetail =
  | { kind: 'signal'; signal: string; detail?: string; diskFull?: boolean }
  | { kind: 'code'; code: number; detail?: string; diskFull?: boolean }
  | { kind: 'closed'; detail?: string; diskFull?: boolean }
  | { kind: 'detail'; detail: string; diskFull?: boolean }
  | { kind: 'disk_full' }

export type ThreadNoticeLostValue =
  | { type: 'select'; option: string; wanted: string; actual: string | null }
  | { type: 'boolean'; option: string; wanted: boolean; actual: boolean | null }

export type ThreadNoticeAddedTool = {
  kind: 'skill' | 'mcp'
  name: string
}

export type ThreadNoticeWorkItem =
  | { kind: 'text'; text: string }
  | { kind: 'untitled' }
  | { kind: 'scheduled'; count: number }
  | { kind: 'background' }

export type ThreadNoticeCopy =
  | {
      kind: 'provider_failure'
      failure: ProviderFailureKind
      provider: string
      model: string
      link?: string
      hasRoutes?: boolean
      detail?: string
    }
  | { kind: 'turn_failed' }
  | { kind: 'agent_stopped'; agent: string; exit?: ThreadNoticeExitDetail }
  | { kind: 'out_of_credit'; agent: string; model?: string }
  | {
      kind: 'context_overflow'
      variant: 'default' | 'no_compact' | 'compact_failed' | 'compacting'
      agent?: string
      detail?: string
    }
  | {
      kind: 'protocol_conversion_failed'
      stage: 'download' | 'upstream' | 'conversion'
      statusCode?: number | null
      bridgeReason?: ProtocolBridgeReasonCode
      detail?: string
    }
  | { kind: 'reports_paused'; scope: 'session' | 'bot'; count: number }
  | { kind: 'bot_report_stalled'; agent: string }
  | { kind: 'sign_in_needed'; agent: string }
  | { kind: 'signed_in'; agent: string }
  | { kind: 'closed_before_sent' }
  | { kind: 'computer_stopped' }
  | { kind: 'disk_full' }
  | { kind: 'fork_carried' }
  | { kind: 'full_access_not_carried'; mode: string }
  | { kind: 'claude_unc_instructions_skipped' }
  | { kind: 'history_unavailable'; agent: string }
  | { kind: 'pending_model_switch_failed'; detail: string }
  | { kind: 'continue_cold_cache_paused'; tokens: string }
  | { kind: 'cancel_unconfirmed'; agent: string; seconds: string }
  | { kind: 'archived_by_agent'; agent: string }
  | {
      kind: 'not_archived_by_agent'
      agent: string
      reason: 'disabled' | 'busy'
      work?: readonly ThreadNoticeWorkItem[]
    }
  | {
      kind: 'lost_values'
      subject: 'fork' | 'session' | 'start'
      held: boolean
      items: readonly ThreadNoticeLostValue[]
    }
  | { kind: 'antigravity_full_access_failed'; full: boolean }
  | { kind: 'codex_config_warning' }
  | { kind: 'codex_rerouted'; from: string; to: string }
  | {
      kind: 'model_retry'
      style: 'with_max' | 'attempt_only'
      attempt: number
      max?: number | string
    }
  | { kind: 'pi_extension_error' }
  | { kind: 'command_added'; command: string; items: readonly ThreadNoticeAddedTool[] }
  | { kind: 'role_started'; role: string; items?: readonly ThreadNoticeAddedTool[] }
  | { kind: 'update_resumed' }
  | {
      kind: 'update_resume_blocked'
      reason: UpdateResumeBlockedReason
      path?: string
      agent?: string
      detail?: string
    }

const PROVIDER_FAILURE_SET: ReadonlySet<string> = new Set(PROVIDER_FAILURE_KINDS)
const PROTOCOL_BRIDGE_REASON_SET: ReadonlySet<string> = new Set(PROTOCOL_BRIDGE_REASONS)
const UPDATE_RESUME_BLOCKED_REASON_SET: ReadonlySet<string> = new Set(UPDATE_RESUME_BLOCKED_REASONS)

export const MAX_THREAD_NOTICE_ITEMS = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isExitDetail(value: unknown): value is ThreadNoticeExitDetail {
  if (!isRecord(value) || typeof value.kind !== 'string') return false
  switch (value.kind) {
    case 'signal':
      return (
        typeof value.signal === 'string' &&
        isOptionalString(value.detail) &&
        isOptionalBoolean(value.diskFull)
      )
    case 'code':
      return (
        isFiniteNumber(value.code) &&
        isOptionalString(value.detail) &&
        isOptionalBoolean(value.diskFull)
      )
    case 'closed':
      return isOptionalString(value.detail) && isOptionalBoolean(value.diskFull)
    case 'detail':
      return typeof value.detail === 'string' && isOptionalBoolean(value.diskFull)
    case 'disk_full':
      return true
    default:
      return false
  }
}

function isLostValue(value: unknown): value is ThreadNoticeLostValue {
  if (!isRecord(value) || typeof value.option !== 'string') return false
  if (value.type === 'select') {
    return (
      typeof value.wanted === 'string' &&
      (value.actual === null || typeof value.actual === 'string')
    )
  }
  if (value.type === 'boolean') {
    return (
      typeof value.wanted === 'boolean' &&
      (value.actual === null || typeof value.actual === 'boolean')
    )
  }
  return false
}

function isAddedTool(value: unknown): value is ThreadNoticeAddedTool {
  return (
    isRecord(value) &&
    (value.kind === 'skill' || value.kind === 'mcp') &&
    typeof value.name === 'string'
  )
}

function isWorkItem(value: unknown): value is ThreadNoticeWorkItem {
  if (!isRecord(value) || typeof value.kind !== 'string') return false
  switch (value.kind) {
    case 'text':
      return typeof value.text === 'string'
    case 'untitled':
    case 'background':
      return true
    case 'scheduled':
      return isFiniteNumber(value.count) && value.count >= 0
    default:
      return false
  }
}

function isBoundedList<T>(value: unknown, check: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.length <= MAX_THREAD_NOTICE_ITEMS && value.every(check)
}

/** Validates untrusted structured thread-notice metadata before storing or displaying it. */
export function isThreadNoticeCopy(value: unknown): value is ThreadNoticeCopy {
  if (!isRecord(value) || typeof value.kind !== 'string') return false
  switch (value.kind) {
    case 'provider_failure':
      return (
        typeof value.failure === 'string' &&
        PROVIDER_FAILURE_SET.has(value.failure) &&
        typeof value.provider === 'string' &&
        typeof value.model === 'string' &&
        isOptionalString(value.link) &&
        isOptionalBoolean(value.hasRoutes) &&
        isOptionalString(value.detail)
      )
    case 'turn_failed':
    case 'closed_before_sent':
    case 'computer_stopped':
    case 'disk_full':
    case 'fork_carried':
    case 'codex_config_warning':
    case 'pi_extension_error':
    case 'update_resumed':
    case 'claude_unc_instructions_skipped':
      return true
    case 'agent_stopped':
      return (
        typeof value.agent === 'string' && (value.exit === undefined || isExitDetail(value.exit))
      )
    case 'out_of_credit':
      return typeof value.agent === 'string' && isOptionalString(value.model)
    case 'context_overflow':
      return (
        (value.variant === 'default' ||
          value.variant === 'no_compact' ||
          value.variant === 'compact_failed' ||
          value.variant === 'compacting') &&
        isOptionalString(value.agent) &&
        isOptionalString(value.detail)
      )
    case 'protocol_conversion_failed':
      return (
        (value.stage === 'download' ||
          value.stage === 'upstream' ||
          value.stage === 'conversion') &&
        (value.statusCode === undefined ||
          value.statusCode === null ||
          isFiniteNumber(value.statusCode)) &&
        (value.bridgeReason === undefined ||
          (typeof value.bridgeReason === 'string' &&
            PROTOCOL_BRIDGE_REASON_SET.has(value.bridgeReason))) &&
        isOptionalString(value.detail)
      )
    case 'reports_paused':
      return (
        (value.scope === 'session' || value.scope === 'bot') &&
        isFiniteNumber(value.count) &&
        value.count >= 0
      )
    case 'bot_report_stalled':
    case 'sign_in_needed':
    case 'signed_in':
    case 'history_unavailable':
    case 'archived_by_agent':
      return typeof value.agent === 'string'
    case 'full_access_not_carried':
      return typeof value.mode === 'string'
    case 'pending_model_switch_failed':
      return typeof value.detail === 'string'
    case 'continue_cold_cache_paused':
      return typeof value.tokens === 'string'
    case 'cancel_unconfirmed':
      return typeof value.agent === 'string' && typeof value.seconds === 'string'
    case 'not_archived_by_agent':
      return (
        typeof value.agent === 'string' &&
        (value.reason === 'disabled' || value.reason === 'busy') &&
        (value.work === undefined || isBoundedList(value.work, isWorkItem))
      )
    case 'lost_values':
      return (
        (value.subject === 'fork' || value.subject === 'session' || value.subject === 'start') &&
        typeof value.held === 'boolean' &&
        isBoundedList(value.items, isLostValue)
      )
    case 'antigravity_full_access_failed':
      return typeof value.full === 'boolean'
    case 'codex_rerouted':
      return typeof value.from === 'string' && typeof value.to === 'string'
    case 'model_retry':
      return (
        (value.style === 'with_max' || value.style === 'attempt_only') &&
        isFiniteNumber(value.attempt) &&
        (value.max === undefined || isFiniteNumber(value.max) || typeof value.max === 'string')
      )
    case 'command_added':
      return typeof value.command === 'string' && isBoundedList(value.items, isAddedTool)
    case 'role_started':
      return (
        typeof value.role === 'string' &&
        (value.items === undefined || isBoundedList(value.items, isAddedTool))
      )
    case 'update_resume_blocked':
      return (
        typeof value.reason === 'string' &&
        UPDATE_RESUME_BLOCKED_REASON_SET.has(value.reason) &&
        isOptionalString(value.path) &&
        isOptionalString(value.agent) &&
        isOptionalString(value.detail)
      )
    default:
      return false
  }
}
