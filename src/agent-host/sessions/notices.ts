// The errors and notices a session shows, and telling an agent's errors apart.

import { template, type NoticeTemplates } from '@shared/message-templates'
import type { SessionImportItemErrorCode } from '@shared/session-import'
import type { ThreadNoticeCopy } from '@shared/yuyu/thread-notices'
import {
  harnessOf,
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
import type { SessionRecord } from '../storage'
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
export function stepLimit(record: SessionRecord): StepLimit | null {
  const turn = record.lastTurn
  if (turn?.reason !== 'limit') return null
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
