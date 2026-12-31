// Pure helpers for automatic Inbox failure messages (`failed` on turn failure for unattended work).

import {
  AGENT_INBOX_LIMITS,
  resolveAgentInboxSender,
  type AgentInboxFact,
  type AgentInboxOption,
  type AgentInboxSender,
} from '@shared/agent-inbox'
import type { AgentId } from '@shared/thread'
import { cutText } from '@shared/whole-text'
import { extractExitCode } from '../attention'
import { tYuyu } from '../i18n'
import type { SessionRecord } from '../storage'
import type { CreateAgentInboxItemInput } from './store'

export type AutoInboxPolicy = 'never' | 'failed-only'

export interface InboxSessionMeta {
  sessionId: string
  taskId?: string
  projectPath?: string
  agentId?: AgentId
  agentName?: string
  harness?: string
  botId?: string
  routineId?: string
  taskTitle: string
  turnId?: string
  sender?: AgentInboxSender
}

export interface AutoInboxSessionLike {
  origin: SessionRecord['origin']
  startedBy?: string | null
  remoteStartedBy?: unknown
  side?: unknown
  prepared?: boolean
  routine?: { routineId?: string; runId?: string } | null
  task?: { taskId?: string } | null
  bot?: { botId?: string; role?: 'main' | 'work'; requestId?: string } | null
}

export type UnattendedInboxSessionLike = AutoInboxSessionLike

export interface AutoTurnFailureInput {
  meta: InboxSessionMeta
  title: string
  description?: string
  error: string
  retryable: boolean
  branch: string | null
  unread: boolean
}

function clamp(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${cutText(trimmed, Math.max(1, max - 1)).trimEnd()}…`
}

/**
 * Resolves the canonical Inbox sender for a session record, matching `resolveAgentInboxSender`.
 */
export function senderOfSessionRecord(
  session: Pick<SessionRecord, 'id' | 'routine' | 'task' | 'bot'>,
): AgentInboxSender {
  return resolveAgentInboxSender({
    sessionId: session.id,
    ...(session.routine?.routineId ? { routineId: session.routine.routineId } : {}),
    ...(session.task?.taskId ? { taskId: session.task.taskId } : {}),
    ...(session.bot?.botId ? { botId: session.bot.botId } : {}),
  })
}

/**
 * Whether turns on `session` post automatic `failed` Inbox messages (finished turns never post
 * automatic `report` items for any session kind):
 * - `'never'` for ordinary user sessions, subagents, sub-sessions started by another session,
 *   side chats, prepared/hidden sessions, and Bot work sessions;
 * - `'failed-only'` for routine runs, workflow steps, and a Bot's own chat.
 */
export function autoInboxPolicy(session: AutoInboxSessionLike): AutoInboxPolicy {
  if (session.prepared === true) return 'never'
  if (session.side != null) return 'never'
  if (session.origin === 'subagent') return 'never'
  if (typeof session.startedBy === 'string' && session.startedBy.trim() !== '') return 'never'
  if (session.remoteStartedBy != null) return 'never'
  if (session.origin === 'routine' || session.routine?.routineId) return 'failed-only'
  if (session.origin === 'task' || session.task?.taskId) return 'failed-only'
  if (session.origin === 'bot_work' || session.bot?.role === 'work') return 'never'
  if (session.origin === 'bot_main') return 'failed-only'
  return 'never'
}

/**
 * Whether a session belongs to an unattended automated run (Routine run, Workflow step, or Bot
 * work session) whose turn failures should automatically surface as `failed` items in Overview.
 * Interactive user sessions, Bot main chats, subagents, and agent-delegated sub-sessions return
 * `false` so their errors stay inside the session and sidebar.
 */
export function isUnattendedInboxSession(session: UnattendedInboxSessionLike): boolean {
  if (session.origin === 'subagent') return false
  if (typeof session.startedBy === 'string' && session.startedBy.trim() !== '') return false
  if (session.origin === 'routine' || session.routine != null) return true
  if (session.origin === 'task' || session.task != null) return true
  if (
    session.origin === 'bot_work' ||
    session.bot?.role === 'work' ||
    (typeof session.bot?.requestId === 'string' && session.bot.requestId.trim() !== '')
  ) {
    return true
  }
  return false
}

/** Builds an automatic `failed` Inbox item when an unattended turn ends in failure. */
export function buildAutoTurnFailure(input: AutoTurnFailureInput): CreateAgentInboxItemInput {
  const title = clamp(input.title || tYuyu('turnFailure.generic'), AGENT_INBOX_LIMITS.maxTitleChars)
  const rawContext = input.description?.trim() || input.error.trim()
  const context = rawContext ? clamp(rawContext, 2_000) : undefined
  const sender = resolveAgentInboxSender(input.meta)
  const facts: AgentInboxFact[] = []
  if (input.error.trim() !== '') {
    facts.push({
      label: tYuyu('turnFailure.inbox.errorLabel'),
      value: clamp(input.error.trim(), AGENT_INBOX_LIMITS.maxFactValueChars),
      mono: true,
    })
  }
  const exitCode = extractExitCode(input.error) ?? extractExitCode(input.description)
  if (exitCode !== undefined) {
    facts.push({
      label: tYuyu('turnFailure.inbox.exitCodeLabel'),
      value: String(exitCode),
      mono: true,
    })
  }
  if (input.branch && input.branch.trim() !== '') {
    facts.push({
      label: tYuyu('turnFailure.inbox.branchLabel'),
      value: clamp(input.branch, AGENT_INBOX_LIMITS.maxFactValueChars),
      mono: true,
    })
  }

  const options: AgentInboxOption[] | undefined = input.retryable
    ? [
        {
          id: 'retry',
          title: tYuyu('turnFailure.inbox.retryTitle'),
          summary: tYuyu('turnFailure.inbox.retrySummary'),
          recommended: true,
        },
      ]
    : undefined

  return {
    ...input.meta,
    sender,
    kind: 'failed',
    renderKind: options ? 'decision' : 'question',
    title,
    ...(context !== undefined ? { context } : {}),
    unread: input.unread,
    ...(options ? { options } : {}),
    ...(facts.length > 0 ? { facts: facts.slice(0, AGENT_INBOX_LIMITS.maxFacts) } : {}),
    autoGenerated: true,
  }
}
