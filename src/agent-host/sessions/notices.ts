// The errors and notices a session shows, and telling an agent's errors apart.

import { template, type NoticeTemplates } from '@shared/message-templates'
import type { AgentStatus, LastTurn, LastTurnLimit, PlanLimit } from '@shared/agent-host'
import {
  chooseAtLimitWait,
  isProvisionalLimitWait,
  isQuotaLimitLastTurn,
  resolveAtLimitRule,
} from '@shared/at-limit'
import {
  isLimitExhausted,
  isNonLimitTurnError,
  limitsHoldingModel,
  resetTimeText,
} from '@shared/plan-limits'
import { sessionModel } from '@shared/session-groups'
import { sanitizeRetryAt } from '@shared/session-failure'
import type { HostSettings } from '@shared/settings'
import {
  selectLimitBackupAccount,
  type SelectedLimitBackupAccount,
} from '@shared/limit-account-fallback'
import {
  CONTINUE_AFTER_RESET_MS,
  CONTINUE_AFTER_START_MS,
  CONTINUE_RETRIES,
  CONTINUE_RETRY_MS,
  CONTINUE_STAGGER_MS,
} from './constants'
import type { SessionManagerDeps } from './deps'
import type { Failure, Live, Turn } from './live'
import {
  canUpgradeTurnLimit,
  lastTurnLimit,
  limitActivityOwner,
  limitWindowOf,
  markPause,
  retryTargets,
  sameLimitWindow,
} from './limit-windows'
import type { SessionImportItemErrorCode } from '@shared/session-import'
import type { ThreadNoticeCopy } from '@shared/yuyu/thread-notices'
import {
  harnessOf,
  lastVisibleEntry,
  type AgentId,
  type ConfigOption,
  type SessionStatus,
  type StopReason,
} from '@shared/thread'
import type { HarnessId } from '@shared/agents'
import { isAgyExplicitAuthRejection, isAgyTransientNetworkError } from '../antigravity-token'
import { isTransientOrProxyNetworkError } from '../proxy-health'
import { AgentRequestError } from '../connection'
import { exitReason, type AgentExitDetail } from '../exit-reason'
import { HostError, isHostError } from '../errors'
import { t } from '../i18n'
import type { StepLimit } from '../workflow/engine'
import type { CancelledLimitWindow, SessionRecord } from '../storage'
import { modelOf } from './usage-values'

/** JSON-RPC's code for a session the agent does not have. */
const RESOURCE_NOT_FOUND = -32002

/** The agent does not have the session it was asked to resume. */
export function unknownSession(error: AgentRequestError): boolean {
  return error.code === RESOURCE_NOT_FOUND
}

/** What stands for the agent's answer when the user chose to go on without its session. */
export function startedOver(sessionId: string): AgentRequestError {
  return new AgentRequestError(
    'agent_error',
    t('agentRun.noSession', { id: sessionId }),
    RESOURCE_NOT_FOUND,
  )
}

export function historyUnavailableNotice(agent: string) {
  return {
    kind: 'notice',
    severity: 'info',
    titleTemplate: template('notice.historyUnavailable.title'),
    title: t('notice.historyUnavailable.title'),
    descriptionTemplate: template('notice.historyUnavailable.description', { agent }),
    description: t('notice.historyUnavailable.description', { agent }),
    noticeCopy: { kind: 'history_unavailable', agent },
  } as const
}

/** The agent no longer had the session, so the thread goes on in a new one of it. */
export function sessionGoneNotice(agent: string): {
  severity: 'info'
  title: string
  description: string
} {
  return {
    severity: 'info',
    title: t('notice.sessionGone.title', { agent }),
    description: t('notice.sessionGone.description', { agent }),
  }
}

/** Agents that take a session up with its first message, so attaching does not show they have it. */
export const RESUMES_AT_PROMPT: ReadonlySet<HarnessId> = new Set(['claude-code', 'zcode'])

/** Pi exited before completing its RPC startup handshake while resuming an existing session. */
export function isPiResumeStartExit(error: unknown): boolean {
  if (!(error instanceof AgentRequestError)) return false
  const data = error.data as { piResumeExited?: unknown } | null | undefined
  return data?.piResumeExited === true
}

/**
 * 判断跨目录 `session/list`（省略 `cwd`）失败是否适合降级回当前项目目录：
 * 排除未登录（`auth_required`）与连接关闭（`closed` / `agent_unavailable`），其余参数或请求拒绝均允许回退验证。
 */
export function isListAllFallbackError(error: unknown): boolean {
  if (error instanceof AgentRequestError) {
    return error.kind !== 'auth_required' && error.kind !== 'closed'
  }
  if (error instanceof HostError) {
    return error.code !== 'auth_required' && error.code !== 'agent_unavailable'
  }
  return true
}

/** The plan limit that stopped a session's last turn, and when it carries on; null for none. */
export function stepLimit(record: { lastTurn?: LastTurn | null }): StepLimit | null {
  const turn = record.lastTurn
  if (!isQuotaLimitLastTurn(turn)) return null
  return {
    continuesAt: turn.continuesAt ?? null,
    ...(turn.continuePaused ? { continuePaused: { ...turn.continuePaused } } : {}),
    ...(turn.continuePaused && typeof turn.limit?.resetsAt === 'number'
      ? { limitResetsAt: turn.limit.resetsAt }
      : {}),
  }
}

export function turnEndText(stopReason: StopReason): string {
  return t(`attention.turnEnd.${stopReason}`)
}

export function formatSessionError(
  error: { message?: string; detail?: string } | null | undefined,
): string | null {
  if (!error) return null
  const message = typeof error.message === 'string' ? error.message.trim() : ''
  const detail = typeof error.detail === 'string' ? error.detail.trim() : ''
  if (message && detail && !message.includes(detail)) return `${message}: ${detail}`
  return message || detail || null
}

export function restrictedSession(
  reason:
    | 'session.projectArchived'
    | 'session.worktreeGone'
    | 'session.botWork.readOnly'
    | 'session.subagent.noPrompt',
): HostError {
  return new HostError(
    'restricted',
    t(reason),
    reason === 'session.worktreeGone' ? { reason, worktreeGone: true } : { reason },
  )
}

export function busyError(status: SessionStatus, detail?: string | null): HostError {
  const base = t('session.busy', { status: t(`session.status.${status}`) })
  const trimmed = detail?.trim()
  const data = { status, reason: 'session.busy', params: { status } }
  if (trimmed) {
    return new HostError('busy', `${base}: ${trimmed}`, { ...data, error: trimmed })
  }
  return new HostError('busy', base, data)
}

// Something for the user to do rather than a fault, so a warning; the composer offers Retry.
export function outOfCreditNotice(
  agent: string,
  config: readonly ConfigOption[],
  message: string,
): NoticeTemplates & {
  severity: 'warning'
  title: string
  description: string
  cause: 'out_of_credit'
  model?: string
  noticeCopy: Extract<ThreadNoticeCopy, { kind: 'out_of_credit' }>
} {
  const model = modelOf(config)
  const option = config.find((o) => o.category === 'model')
  const name = model && (option?.choices?.find((c) => c.value === model)?.name ?? model)
  const shortModel = name ? name.slice(name.lastIndexOf('/') + 1) : undefined
  return {
    severity: 'warning',
    titleTemplate: shortModel
      ? template('notice.outOfCredit.title', { model: shortModel })
      : template('notice.outOfCredit.titleNoModel', { agent }),
    title: shortModel
      ? t('notice.outOfCredit.title', { model: shortModel })
      : t('notice.outOfCredit.titleNoModel', { agent }),
    description: message,
    cause: 'out_of_credit',
    ...(model ? { model } : {}),
    noticeCopy: {
      kind: 'out_of_credit',
      agent,
      ...(shortModel ? { model: shortModel } : {}),
    },
  }
}

/** A model gateway refused the request: its key is what to check, not the agent's sign-in. */
export function providerKeyNotice(
  record: Pick<SessionRecord, 'provider'>,
  message: string,
): { title: string; description: string; providerKey: { providerId: string | null } } {
  return {
    title: t('notice.providerKey'),
    description: message,
    providerKey: { providerId: record.provider?.providerId ?? null },
  }
}

export function contextOverflowNotice(
  agent: string,
  options: {
    compactSupported: boolean
    compactFailed: boolean
    detail?: string | null
    retryable?: boolean
  },
): NoticeTemplates & {
  title: string
  description: string
  cause?: 'turn_failed'
  noticeCopy: Extract<ThreadNoticeCopy, { kind: 'context_overflow' }>
} {
  const variant = options.compactFailed
    ? 'compact_failed'
    : options.compactSupported
      ? 'default'
      : 'no_compact'
  const guidance =
    variant === 'compact_failed'
      ? t('notice.contextOverflow.descriptionCompactFailed')
      : variant === 'default'
        ? t('notice.contextOverflow.description')
        : t('notice.contextOverflow.descriptionNoCompact', { agent })
  const detail = options.detail?.trim() ?? ''
  const extraDetail = detail && detail !== guidance ? detail : undefined
  const description = extraDetail
    ? t('notice.contextOverflow.descriptionWithDetail', { guidance, detail: extraDetail })
    : guidance
  return {
    descriptionTemplate: options.compactFailed
      ? template('notice.contextOverflow.descriptionCompactFailed')
      : options.compactSupported
        ? template('notice.contextOverflow.description')
        : template('notice.contextOverflow.descriptionNoCompact', { agent }),
    ...(detail && detail !== guidance ? { detail } : {}),
    titleTemplate: template('notice.contextOverflow.title'),
    title: t('notice.contextOverflow.title'),
    description,
    ...(options.retryable ? { cause: 'turn_failed' as const } : {}),
    noticeCopy: {
      kind: 'context_overflow',
      variant,
      ...(variant === 'no_compact' ? { agent } : {}),
      ...(extraDetail ? { detail: extraDetail } : {}),
    },
  }
}

// The exit event and the failed prompt race, so both say the same thing. The notice ends the cut
// turn, where the renderer offers to resume it.
export function stoppedNotice(
  name: string,
  detail?: AgentExitDetail,
): NoticeTemplates & {
  title: string
  description?: string
  cause: 'agent_stopped'
  noticeCopy: Extract<ThreadNoticeCopy, { kind: 'agent_stopped' }>
} {
  const reason = detail ? exitReason(detail) : undefined
  return {
    descriptionTemplate: reason?.descriptionTemplate,
    titleTemplate: template('notice.stopped.title', { agent: name }),
    title: t('notice.stopped.title', { agent: name }),
    ...(reason?.text ? { description: reason.text } : {}),
    cause: 'agent_stopped',
    noticeCopy: {
      kind: 'agent_stopped',
      agent: name,
      ...(reason?.exit ? { exit: reason.exit } : {}),
    },
  }
}

/**
 * Defense-in-depth guard ensuring transient network or proxy disconnects across any agent never
 * trip `auth_required` or flip global sign-in state, while preserving explicit auth rejections
 * when the proxy is reachable.
 */
export function normalizeTransientAuthError(
  agentId: AgentId,
  raw: unknown,
  mapped: HostError,
  proxyUnreachable = false,
): HostError {
  if (mapped.code !== 'auth_required') return mapped
  if (proxyUnreachable) {
    return new HostError('agent_error', mapped.message, mapped.data)
  }
  if (isTransientOrProxyNetworkError(raw) || isTransientOrProxyNetworkError(mapped.message)) {
    return new HostError('agent_error', mapped.message, mapped.data)
  }
  if (harnessOf(agentId) === 'antigravity') {
    const rawMessage = raw instanceof Error ? raw.message : ''
    if (
      isAgyExplicitAuthRejection(mapped.message) ||
      (rawMessage !== '' && isAgyExplicitAuthRejection(rawMessage))
    ) {
      return mapped
    }
    if (
      isAgyTransientNetworkError(mapped.message) ||
      (rawMessage !== '' && isAgyTransientNetworkError(rawMessage))
    ) {
      return new HostError('agent_error', mapped.message, mapped.data)
    }
  }
  return mapped
}

/** Detects whether an `auth_required` error explicitly reports HTTP 401 or expired credentials. */
export function isCredentialExpiredError(raw: unknown, mapped: HostError): boolean {
  const has401Data = (value: unknown): boolean => {
    if (typeof value !== 'object' || value === null) return false
    const record = value as Record<string, unknown>
    return record.statusCode === 401 || record.httpStatusCode === 401 || record.status === 401
  }
  if (raw instanceof AgentRequestError && has401Data(raw.data)) return true
  if (has401Data(mapped.data)) return true
  const text = `${raw instanceof Error ? raw.message : ''} ${mapped.message}`
  return /\b401\b|token\s+expired|credentials?\s+(?:expired|invalid)|invalid\s+token|unauthorized/i.test(
    text,
  )
}

/** Classifies an error thrown during `sessions.importBatch` into a structured per-item result error. */
export function classifyImportBatchError(error: unknown): {
  code: SessionImportItemErrorCode
  message: string
  needsOverrideCwd?: boolean
  missingCwd?: string
} {
  const message = error instanceof Error ? error.message : String(error)
  if (isHostError(error)) {
    const data =
      typeof error.data === 'object' && error.data !== null && !Array.isArray(error.data)
        ? (error.data as Record<string, unknown>)
        : null
    const importCode = typeof data?.importCode === 'string' ? data.importCode : null
    if (importCode === 'cwd_missing') {
      return {
        code: 'cwd_missing',
        message,
        needsOverrideCwd: true,
        ...(typeof data?.missingCwd === 'string' ? { missingCwd: data.missingCwd } : {}),
      }
    }
    if (importCode === 'held_outside') return { code: 'held_outside', message }
    if (importCode === 'unregistered_config_dir') {
      return { code: 'unregistered_config_dir', message }
    }
    if (error.code === 'not_found') return { code: 'not_found', message }
    if (error.code === 'busy') return { code: 'busy', message }
    if (error.code === 'agent_unavailable') return { code: 'agent_unavailable', message }
    if (error.code === 'invalid_params') return { code: 'invalid_params', message }
  }
  return { code: 'internal', message }
}

export function atLimitSettingsChanged(previous: HostSettings, next: HostSettings): boolean {
  return (
    previous.continueAfterLimit !== next.continueAfterLimit ||
    JSON.stringify(previous.atLimit ?? {}) !== JSON.stringify(next.atLimit ?? {})
  )
}

interface AtLimitHost {
  deps: SessionManagerDeps
  records: ReadonlyMap<string, SessionRecord>
  live: ReadonlyMap<string, Live>
  nonLimitFailedTurns: ReadonlySet<string>
  now(): number
  isArchived(record: SessionRecord): boolean
  assertRegistered(sessionId: string): void
  continueSession(sessionId: string): Promise<void>
  persist(live: Live): void
  saveIndex(sessionId?: string): void
  touch(sessionId: string): void
  tellStepLimit(record: SessionRecord): void
  titleOf(record: SessionRecord): string
}

/** Formats an agent name for zh-CN copy where ASCII word endings take a trailing space. */
export function spacedName(name: string, locale: string | undefined): string {
  if ((locale ?? 'en').startsWith('zh') && /[\w]$/.test(name)) return `${name} `
  return name
}

// A quota notice and its continuation always refer to the session's own agent.
export class AtLimitController {
  private readonly continues = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly continueDue = new Map<string, number>()
  private readonly continueRetries = new Map<string, number>()
  private readonly retryTold = new Set<string>()
  private stopped = false

  constructor(private readonly host: AtLimitHost) {}

  shutdown(): void {
    this.stopped = true
    for (const timer of this.continues.values()) clearTimeout(timer)
    this.continues.clear()
    this.continueDue.clear()
    this.continueRetries.clear()
    this.retryTold.clear()
  }

  clearSession(sessionId: string): void {
    this.clearTimer(sessionId)
    this.continueRetries.delete(sessionId)
    this.retryTold.delete(sessionId)
  }

  /** An explicit Retry may use a newly selected account, agent or model. */
  manualRetry(record: SessionRecord): void {
    delete record.cancelledLimit
    delete record.limitRetryTarget
    if (isQuotaLimitLastTurn(record.lastTurn)) {
      this.clearSession(record.id)
      this.dropContinue(record.id)
    }
  }

  startTurn(live: Live, turn: Turn): void {
    const record = live.record
    const previous = record.lastTurn
    if (turn.source === 'resume' && isProvisionalLimitWait(previous)) {
      turn.provisionalRetry = true
      const last = lastVisibleEntry(live.thread)
      if (last?.kind === 'notice' && last.cause === 'turn_failed') turn.retryNoticeId = last.id
    }
    if (turn.source === 'resume' && record.limitRetryTarget) {
      turn.limitRetryTarget = record.limitRetryTarget
    }
    delete record.lastTurn
    delete record.limitRetryTarget
    delete record.limitUnsentEntryId
    if (live.userTurn && !turn.byAgent && !turn.provisionalRetry) {
      delete record.cancelledLimit
      delete record.manualContinue
      this.clearSession(live.id)
    } else if (
      turn.byAgent &&
      !record.cancelledLimit &&
      previous?.reason === 'limit' &&
      previous.continuesAt === null
    ) {
      // Older sessions only kept a null schedule after the user cancelled a continuation.
      const legacy = limitWindowOf(previous)
      if (legacy) record.cancelledLimit = legacy
    }
  }

  /** Closing the session drops live.failure. Never guess from the last visible user message. */
  unsentPrompt(live: Live): Extract<Failure, { action: 'prompt' }> | null {
    if (live.thread.session.status === 'failed' && live.failure?.action === 'prompt') {
      return live.failure
    }
    const entryId = live.record.limitUnsentEntryId
    if (!entryId) return null
    const entry = live.thread.byId[entryId]
    if (entry?.kind !== 'user' || entry.from || entry.kettu || entry.approval) return null
    return { action: 'prompt', entryId, content: entry.content }
  }

  private ruleFor(record: SessionRecord, settings = this.host.deps.settings()) {
    return resolveAtLimitRule({
      agentId: record.agentId,
      atLimit: settings.atLimit,
      continueAfterLimit: settings.continueAfterLimit,
    })
  }

  shouldWait(record: SessionRecord): boolean {
    return record.manualContinue || this.ruleFor(record).mode === 'wait'
  }

  checkRetryTarget(record: SessionRecord, status: AgentStatus): boolean {
    if (
      !record.limitRetryTarget ||
      retryTargets(record, status).includes(record.limitRetryTarget)
    ) {
      return true
    }
    this.dropContinue(record.id)
    return false
  }

  /** Connecting may apply a different sign-in or replace a model that no longer exists. */
  canDispatch(record: SessionRecord, turn: Turn): boolean {
    const target = turn.limitRetryTarget
    if (!target) return true
    const agents = this.host.deps.agents
    return (
      agents.has(record.agentId) &&
      retryTargets(record, agents.status(record.agentId)).includes(target)
    )
  }

  /** A suggestion for the manual retry button on a Bot work session. */
  selectBackup(
    record: SessionRecord,
    config: readonly ConfigOption[] | undefined,
    excludeAgentIds: ReadonlySet<AgentId>,
  ): SelectedLimitBackupAccount | null {
    const taskHooks = record.origin === 'task' ? this.host.deps.task?.current : null
    const checkTaskPool = taskHooks?.allowsAutoFallback
      ? (agentId: AgentId, model: string) =>
          taskHooks.allowsAutoFallback!(record.id, agentId, model)
      : null
    const candidates = this.host.deps.agents.statuses().map((status) => {
      const opts = this.host.deps.options?.get(status.id)
      const filteredConfig =
        checkTaskPool && opts?.config
          ? opts.config.map((option) => {
              if (option.category !== 'model' || option.type !== 'select') return option
              if (option.choices && option.choices.length > 0) {
                const choices = option.choices.filter((choice) =>
                  checkTaskPool(status.id, choice.value),
                )
                const value =
                  typeof option.value === 'string' && checkTaskPool(status.id, option.value)
                    ? option.value
                    : ''
                return { ...option, choices, value }
              }
              if (typeof option.value === 'string' && !checkTaskPool(status.id, option.value)) {
                return { ...option, value: '' }
              }
              return option
            })
          : opts?.config
      return {
        id: status.id,
        name: status.name,
        state: status.state,
        registered: status.registered,
        disabled: status.disabled,
        officialDisabled: status.officialDisabled,
        hidden: status.hidden,
        uninstalled: status.uninstalled,
        signIn: status.signIn,
        credentialExpired: status.credentialExpired,
        subscription: status.subscription,
        startable:
          status.cli?.installed?.problem?.kind !== 'too-old' &&
          (record.origin !== 'bot_work' ||
            !this.host.deps.agentProviders?.isOfficialDisabled(status.id)),
        config: filteredConfig,
        levels: opts?.levels,
        limits: status.limits,
      }
    })
    const selected = selectLimitBackupAccount({
      currentAgentId: record.agentId,
      sourceConfig: config,
      summaryModel: record.model,
      candidates,
      now: this.host.now(),
      excludeAgentIds,
    })
    if (selected && checkTaskPool && !checkTaskPool(selected.agentId, selected.modelValue)) {
      return null
    }
    return selected
  }

  /** A window can gain a reset without a new "reached" notice, even after the merge delay. */
  updateLimitResets(status: AgentStatus): void {
    if (!this.continueDue.size || status.officialDisabled) return
    const now = this.host.now()
    const exhausted = (limit: PlanLimit) =>
      sanitizeRetryAt(limit.resetsAt, now) !== undefined && isLimitExhausted(limit, now)
    if (!status.limits.some(exhausted)) return
    const options = this.host.deps.options?.get(status.id) ?? undefined
    // Replacing a timer reinserts its key, so iterate over a snapshot.
    for (const id of [...this.continueDue.keys()]) {
      const record = this.host.records.get(id)
      if (!record || record.agentId !== status.id) continue
      const turn = record.lastTurn
      if (!turn || !isProvisionalLimitWait(turn)) continue
      const owner = limitActivityOwner(this.host.deps.limitAccount?.(), id, turn.endedAt)
      if (record.limitActivityOwner !== owner) continue
      const model = sessionModel(options, record.model ?? null)
      const window = turn.limit?.window
      const held = limitsHoldingModel(status.limits, model).filter(
        (item) => item.observedAt >= turn.endedAt && exhausted(item),
      )
      const limit =
        held.find((item) => item.window === window) ??
        ((!window || window === 'quota') && held.length === 1 ? held[0] : undefined)
      if (limit) this.turnLimited(id, status, limit, false)
    }
  }

  /**
   * Upgrades a `failed` turn, or enriches a `limit` turn that lacked a reset time, once a live
   * quota reading confirms exhaustion. Returns true when the controller handled the notice.
   */
  turnLimited(sessionId: string, status: AgentStatus, limit: PlanLimit, notify = true): boolean {
    const live = this.host.live.get(sessionId)
    const record = live?.record ?? this.host.records.get(sessionId)
    const last = record?.lastTurn
    if (
      !record ||
      record.provider ||
      !last ||
      live?.thread.session.status === 'auth_required' ||
      (!canUpgradeTurnLimit(last, limit) &&
        !(last.reason === 'limit' && last.limit?.resetsAt == null && limit.resetsAt !== null)) ||
      last.rateLimited ||
      this.host.nonLimitFailedTurns.has(sessionId) ||
      isNonLimitTurnError(last.error) ||
      live?.turn
    ) {
      return false
    }
    const retryAt = sanitizeRetryAt(limit.resetsAt, this.host.now())
    if (last.reason === 'failed') markPause(record, this.host.deps.limitAccount?.(), last.endedAt)
    // A late reading names the same window the user already cancelled without a reset time.
    if (
      isQuotaLimitLastTurn(last) &&
      last.continuesAt === null &&
      record.cancelledLimit &&
      last.limit?.resetsAt == null &&
      limit.resetsAt !== null
    ) {
      record.cancelledLimit = { window: limit.window, resetsAt: limit.resetsAt }
    }
    record.lastTurn = {
      ...last,
      reason: 'limit',
      limit: lastTurnLimit(status, limit),
      failureReason: 'usage_limit',
      ...(retryAt !== undefined ? { retryAt } : {}),
    }
    const outcome = this.planContinue(record, { notify })
    if (live) this.host.persist(live)
    else this.host.saveIndex(sessionId)
    this.host.touch(sessionId)
    this.host.tellStepLimit(record)
    return outcome !== 'none'
  }

  planContinue(
    record: SessionRecord,
    options?: { forceWait?: boolean; notify?: boolean },
  ): 'waiting' | 'stopped' | 'none' {
    const turn = record.lastTurn
    if (!isQuotaLimitLastTurn(turn)) return 'none'
    const now = this.host.now()

    const realWindow: CancelledLimitWindow | null =
      turn.limit?.resetsAt != null
        ? { window: turn.limit.window, resetsAt: turn.limit.resetsAt }
        : null
    const currentWindow: CancelledLimitWindow = realWindow ?? {
      window: 'usage_limit',
      resetsAt: turn.retryAt ?? turn.endedAt,
    }

    if (options?.forceWait) {
      delete record.cancelledLimit
      record.manualContinue = true
    } else if (record.cancelledLimit) {
      if (
        sameLimitWindow(record.cancelledLimit, currentWindow) ||
        (!realWindow && record.cancelledLimit.resetsAt > now)
      ) {
        if (record.origin !== 'subagent' && !this.host.isArchived(record)) {
          turn.continuesAt = null
          delete turn.continuePaused
        }
        this.clearTimer(record.id)
        this.continueRetries.delete(record.id)
        return 'none'
      }
      if (realWindow || record.cancelledLimit.resetsAt <= now) {
        delete record.cancelledLimit
      }
    }

    if (
      record.origin === 'subagent' ||
      this.host.isArchived(record) ||
      (record.origin === 'bot_work' && this.host.deps.botWorkSuperseded?.(record.id))
    ) {
      if (record.origin === 'bot_work') {
        turn.continuesAt = null
        delete turn.continuePaused
        this.clearTimer(record.id)
        this.continueRetries.delete(record.id)
      }
      return 'none'
    }

    delete turn.continuePaused
    this.continueRetries.delete(record.id)
    const wait = chooseAtLimitWait({
      currentAgentId: record.agentId,
      rule: this.ruleFor(record),
      forceWait: record.manualContinue,
      currentLimitResetsAt: turn.limit?.resetsAt,
      currentRetryAt: turn.retryAt,
      plannedAt: turn.continuesAt,
      now,
    })
    if (!wait) {
      turn.continuesAt = null
      this.clearTimer(record.id)
      if (options?.notify) this.notifyStopped(record)
      return 'stopped'
    }
    const at = wait.resetsAt
    const known = wait.source === 'limit' || wait.source === 'retry_at'
    if (!known && !record.limitRetryTarget && this.host.deps.agents.has(record.agentId)) {
      const status = this.host.deps.agents.status(record.agentId)
      record.limitRetryTarget = retryTargets(record, status)[0]
    }
    turn.continuesAt = at
    this.scheduleContinue(record.id, known ? at + CONTINUE_AFTER_RESET_MS : at)
    if (options?.notify && !this.retryTold.has(record.id)) this.notifyWaiting(record, at)
    if (known) this.retryTold.delete(record.id)
    else this.retryTold.add(record.id)
    return 'waiting'
  }

  restoreOnLoad(): void {
    for (const record of this.host.records.values()) {
      const turn = record.lastTurn
      if (!isQuotaLimitLastTurn(turn) || typeof turn.continuesAt !== 'number') continue
      if (
        record.origin === 'subagent' ||
        this.host.isArchived(record) ||
        (record.origin === 'bot_work' && this.host.deps.botWorkSuperseded?.(record.id)) ||
        !this.shouldWait(record)
      ) {
        this.dropContinue(record.id)
        continue
      }
      // A provisional retry is already due at the saved time. It has no reset grace period.
      const provisional = isProvisionalLimitWait(turn)
      if (provisional) this.retryTold.add(record.id)
      const at = turn.continuesAt + (provisional ? 0 : CONTINUE_AFTER_RESET_MS)
      this.scheduleContinue(record.id, Math.max(at, this.host.now() + CONTINUE_AFTER_START_MS))
    }
  }

  scheduleContinue(sessionId: string, at: number): void {
    this.clearTimer(sessionId)
    if (this.stopped) return
    const record = this.host.records.get(sessionId)
    const scheduledAt = record ? this.staggerContinueAt(sessionId, record.agentId, at) : at
    const delay = Math.min(Math.max(scheduledAt - this.host.now(), 0), 2 ** 31 - 1)
    const timer = setTimeout(() => {
      this.continues.delete(sessionId)
      this.continueDue.delete(sessionId)
      void this.host.continueSession(sessionId)
    }, delay)
    timer.unref?.()
    this.continues.set(sessionId, timer)
    this.continueDue.set(sessionId, scheduledAt)
  }

  /**
   * Staggers continuation wake-ups for sessions sharing the same `agentId` so multiple waiting
   * sessions never cold-start simultaneously at the exact quota reset second.
   */
  private staggerContinueAt(sessionId: string, agentId: AgentId, baseAt: number): number {
    const existing: number[] = []
    for (const [otherId, dueAt] of this.continueDue) {
      if (otherId === sessionId) continue
      if (this.host.records.get(otherId)?.agentId === agentId) existing.push(dueAt)
    }
    if (existing.length === 0) return baseAt
    existing.sort((a, b) => a - b)
    let candidate = Math.max(baseAt, this.host.now())
    for (const otherDue of existing) {
      if (
        candidate >= otherDue - CONTINUE_STAGGER_MS &&
        candidate < otherDue + CONTINUE_STAGGER_MS
      ) {
        candidate = otherDue + CONTINUE_STAGGER_MS
      }
    }
    return candidate
  }

  clearTimer(sessionId: string): void {
    const timer = this.continues.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.continues.delete(sessionId)
    }
    this.continueDue.delete(sessionId)
  }

  stillHeld(record: SessionRecord, limit: LastTurnLimit): void {
    const sessionId = record.id
    if (limit.resetsAt !== null && limit.resetsAt > this.host.now()) {
      this.setContinue(sessionId, limit.resetsAt, { limit })
      return
    }
    const tried = (this.continueRetries.get(sessionId) ?? 0) + 1
    if (!isProvisionalLimitWait(record.lastTurn) && tried <= CONTINUE_RETRIES) {
      this.continueRetries.set(sessionId, tried)
      this.scheduleContinue(sessionId, this.host.now() + CONTINUE_RETRY_MS)
      return
    }
    // Still used up with no reset to go by: fall back to another try in 30 minutes.
    const turn = record.lastTurn
    if (isQuotaLimitLastTurn(turn)) {
      turn.limit = { ...limit, resetsAt: null }
      if (turn.retryAt !== undefined && turn.retryAt <= this.host.now()) delete turn.retryAt
    }
    this.replanOrDrop(record)
  }

  private replanOrDrop(record: SessionRecord): void {
    const live = this.host.live.get(record.id)
    const outcome = this.planContinue(record)
    if (outcome === 'none') {
      this.dropContinue(record.id)
      return
    }
    if (live) this.host.persist(live)
    else this.host.saveIndex(record.id)
    this.host.touch(record.id)
    this.host.tellStepLimit(record)
  }

  private setContinue(
    sessionId: string,
    resetsAt: number,
    options: { limit?: LastTurnLimit } = {},
  ): void {
    const live = this.host.live.get(sessionId)
    const record = live?.record ?? this.host.records.get(sessionId)
    if (!record?.lastTurn || !isQuotaLimitLastTurn(record.lastTurn)) return
    const nextLimit =
      options.limit ?? (record.lastTurn.limit ? { ...record.lastTurn.limit, resetsAt } : undefined)
    const nextLastTurn: LastTurn = {
      ...record.lastTurn,
      ...(nextLimit ? { limit: nextLimit } : {}),
      continuesAt: resetsAt,
    }
    delete nextLastTurn.continuePaused
    record.lastTurn = nextLastTurn
    if (live) this.host.persist(live)
    else this.host.saveIndex(sessionId)
    this.host.touch(sessionId)
    this.continueRetries.delete(sessionId)
    this.retryTold.delete(sessionId)
    this.scheduleContinue(sessionId, resetsAt + CONTINUE_AFTER_RESET_MS)
    this.host.tellStepLimit(record)
  }

  dropContinue(sessionId: string): void {
    this.clearTimer(sessionId)
    this.continueRetries.delete(sessionId)
    const live = this.host.live.get(sessionId)
    const record = live?.record ?? this.host.records.get(sessionId)
    if (!record?.lastTurn || record.lastTurn.continuesAt == null) return
    const nextLastTurn: LastTurn = {
      ...record.lastTurn,
      continuesAt: null,
    }
    delete nextLastTurn.continuePaused
    record.lastTurn = nextLastTurn
    delete record.manualContinue
    if (live) this.host.persist(live)
    else this.host.saveIndex(sessionId)
    this.host.touch(sessionId)
    this.host.tellStepLimit(record)
  }

  /** Drops the continuation planned for a single session without changing any setting. */
  async cancelContinue(sessionId: string): Promise<void> {
    this.host.assertRegistered(sessionId)
    const live = this.host.live.get(sessionId)
    const record = live?.record ?? this.host.records.get(sessionId)
    if (record) {
      const cancelled =
        limitWindowOf(record.lastTurn) ??
        (live?.turn?.byAgent && typeof live.turn.priorLimit?.resetsAt === 'number'
          ? {
              window: live.turn.priorLimit.window,
              resetsAt: live.turn.priorLimit.resetsAt,
            }
          : isQuotaLimitLastTurn(record.lastTurn)
            ? {
                window: 'usage_limit',
                resetsAt:
                  record.lastTurn.retryAt ??
                  (typeof record.lastTurn.continuesAt === 'number'
                    ? record.lastTurn.continuesAt
                    : record.lastTurn.endedAt),
              }
            : null)
      const needsRecord =
        cancelled !== null &&
        (!record.cancelledLimit || !sameLimitWindow(record.cancelledLimit, cancelled))
      if (needsRecord) record.cancelledLimit = cancelled
      delete record.manualContinue
      const hadPlanned = record.lastTurn?.continuesAt != null
      this.dropContinue(sessionId)
      if (needsRecord && !hadPlanned) {
        if (live) this.host.persist(live)
        else this.host.saveIndex(sessionId)
      }
      return
    }
    this.dropContinue(sessionId)
  }

  /** Reverse of `cancelContinue`: arms continuation at reset for one stopped session, changing no setting. */
  async resumeContinue(sessionId: string): Promise<void> {
    this.host.assertRegistered(sessionId)
    const live = this.host.live.get(sessionId)
    const record = live?.record ?? this.host.records.get(sessionId)
    if (!record || !isQuotaLimitLastTurn(record.lastTurn)) return
    const outcome = this.planContinue(record, { forceWait: true })
    if (outcome === 'none') return
    if (live) this.host.persist(live)
    else this.host.saveIndex(sessionId)
    this.host.touch(sessionId)
    this.host.tellStepLimit(record)
  }

  /** Reconciles waiting/stopped sessions after per-agent `atLimit` or legacy settings change. */
  settingChanged(previous?: HostSettings): void {
    let indexDirty = false
    for (const record of this.host.records.values()) {
      const turn = record.lastTurn
      if (!isQuotaLimitLastTurn(turn)) continue
      if (record.manualContinue) continue
      if (previous && this.ruleFor(record, previous).mode === this.ruleFor(record).mode) continue
      if (record.origin === 'subagent' || this.host.isArchived(record)) continue
      if (record.origin === 'bot_work' && this.host.deps.botWorkSuperseded?.(record.id)) continue

      // Only a quota still used up is planned for. Without this, choosing to go on would start every
      // session that ever stopped at a limit.
      const until = turn.limit?.resetsAt ?? turn.retryAt ?? null
      if (turn.continuesAt == null && (until === null || until <= this.host.now())) continue

      const live = this.host.live.get(record.id)
      const before = turn.continuesAt
      if (!this.shouldWait(record)) {
        if (before == null) continue
        record.lastTurn = { ...turn, continuesAt: null }
        delete record.lastTurn.continuePaused
        this.clearSession(record.id)
      } else if (before != null || this.planContinue(record) !== 'waiting') {
        continue
      }
      if (live) this.host.persist(live)
      else indexDirty = true
      this.host.touch(record.id)
      this.host.tellStepLimit(record)
    }
    if (indexDirty) this.host.saveIndex()
  }

  private notifyWaiting(record: SessionRecord, resetsAt: number): void {
    const locale = this.host.deps.settings().locale ?? 'en'
    const session = this.host.titleOf(record)
    const time = resetTimeText(resetsAt, this.host.now(), locale)
    const from = spacedName(this.host.deps.agents.name(record.agentId), locale)
    this.host.deps.events.planLimitNotice?.({
      sessionId: record.id,
      agentId: record.agentId,
      level: 'reached',
      key: `at-limit:${record.id}:wait`,
      title: t('notice.atLimit.waitTitle', { time }),
      body: t('notice.atLimit.waitOwnBody', { session, from }),
    })
  }

  private notifyStopped(record: SessionRecord): void {
    const locale = this.host.deps.settings().locale ?? 'en'
    const session = this.host.titleOf(record)
    const fromName = spacedName(this.host.deps.agents.name(record.agentId), locale)
    this.host.deps.events.planLimitNotice?.({
      sessionId: record.id,
      agentId: record.agentId,
      level: 'reached',
      key: `at-limit:${record.id}:stop`,
      title: t('notice.atLimit.stopTitle'),
      body: t('notice.atLimit.stopBody', { session, from: fromName }),
    })
  }

  notifyResumed(live: Live): void {
    // A try without a known reset cannot say that the quota is back.
    if (this.retryTold.has(live.id)) return
    const locale = this.host.deps.settings().locale ?? 'en'
    const session = this.host.titleOf(live.record)
    const agent = spacedName(this.host.deps.agents.name(live.record.agentId), locale)
    this.host.deps.events.planLimitNotice?.({
      sessionId: live.id,
      agentId: live.record.agentId,
      level: 'reset',
      key: `at-limit:${live.id}:resumed`,
      title: t('notice.atLimit.resumedTitle', { agent }),
      body: t('notice.atLimit.resumedBody', { session }),
    })
  }
}
