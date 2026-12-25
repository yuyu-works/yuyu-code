// Permissions that a Bot's work asks for.

import { ALREADY_ANSWERED } from '@shared/agent-host'
import { harnessOf } from '@shared/agents'
import { resolveBotMcpToolTarget } from '@shared/bot-mcp-grants'
import { template } from '@shared/message-templates'
import { cutText } from '@shared/whole-text'
import {
  type FromYuyuEvent,
  type FromWorkAsk,
  type ToolEntry,
  FROM_EVENT_LABEL_CHARS,
} from '@shared/thread'
import { titled } from '../i18n'
import type { BotWorkPermissionSnapshot } from '../sessions/deps'
import type { WaitingTitle } from './manager-state'

export interface TrackedWorkPermission {
  remoteAnswer?: Promise<NonNullable<ToolEntry['permissionResult']>>
  remoteAnswerFailed?: boolean
  botId: string
  botRequestId: string
  workSessionId: string
  workSessionTitle: string
  targetHostId: string | null
  targetHostName: string
  projectPath: string
  projectName: string
  snapshot: BotWorkPermissionSnapshot
  state: 'handling' | 'escalated'
  /** The chat that handed the work out, which is woken for it and shows its card. */
  chatSessionId: string | null
  /** Where the card was added, which can be the main chat after its own chat was archived. */
  escalatedSessionId: string | null
  escalatedEntryId: string | null
  waiting: WaitingTitle | null
  wakeDispatched: boolean
}

export const SETTLED_WORK_PERMISSIONS_KEPT = 512

export function workPermissionKey(workSessionId: string, requestId: string): string {
  return `${workSessionId}:${requestId}`
}

export function isWorkPermissionAlreadySettledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; data?: { reason?: unknown } }
  return candidate.code === 'not_found' || candidate.data?.reason === ALREADY_ANSWERED
}

export function workWaitingTitle(
  snapshot: BotWorkPermissionSnapshot,
  fallbackTitle: string,
): WaitingTitle {
  const { permission, toolTitle, toolTitleTemplate } = snapshot
  const cut = (text = '') => cutText(text.trim(), 120)
  const question = permission.questions?.[0]
  const asked = cut(question?.header) || cut(question?.question)
  if (asked) return { title: asked }
  if (permission.plan !== undefined) {
    return titled('bot.work.reviewPlan', { title: cut(fallbackTitle) })
  }
  if (permission.elicitation) {
    const { server } = permission.elicitation
    return {
      title: cut(`${server} · ${toolTitle}`),
      titleTemplate:
        toolTitleTemplate && template('joined.dot', { first: server, rest: toolTitleTemplate }),
    }
  }
  const title = cut(toolTitle)
  return title ? { title, titleTemplate: toolTitleTemplate } : { title: cut(fallbackTitle) }
}

/** What a work session's request asks, drawn as an event line in the chat it wakes. */
export function workAskEvent(snapshot: BotWorkPermissionSnapshot): FromYuyuEvent {
  const { permission } = snapshot
  let ask: FromWorkAsk = 'permission'
  let label = snapshot.toolTitle
  if (permission.questions && permission.questions.length > 0) {
    ask = 'question'
    label = permission.questions[0]!.question
  } else if (permission.plan !== undefined) {
    ask = 'plan'
    label = ''
  } else if (permission.elicitation) {
    ask = 'elicitation'
    label = permission.elicitation.message
  }
  return { kind: 'work_asks', ask, label: cutText(label.trim(), FROM_EVENT_LABEL_CHARS) }
}

export function formatWorkPermissionWakeup(tracked: TrackedWorkPermission): string {
  const { snapshot } = tracked
  const { permission } = snapshot
  const lines: string[] = [
    `[Work session request] "${tracked.workSessionTitle}" (sessionId=${tracked.workSessionId}, project=${tracked.projectName}, requestId=${snapshot.requestId}) paused and needs a decision.`,
    `Kind: ${snapshot.reason} | Tool: ${snapshot.toolTitle} (${snapshot.toolKind})`,
  ]
  if (snapshot.locations.length > 0) {
    lines.push(`Locations: ${snapshot.locations.map((loc) => loc.path).join(', ')}`)
  }
  if (permission.questions && permission.questions.length > 0) {
    lines.push('Questions:')
    permission.questions.forEach((q, idx) => {
      const opts = q.options.map((o, i) => `[${i}] ${o.label}`).join(', ')
      lines.push(`  Q${idx} (${q.header}): ${q.question}${opts ? ` — options: ${opts}` : ''}`)
    })
  } else if (permission.plan !== undefined) {
    const preview = cutText(permission.plan.markdown, 1200)
    lines.push(`Plan:\n${preview}${permission.plan.markdown.length > 1200 ? '\n…' : ''}`)
  } else if (permission.elicitation) {
    lines.push(
      `MCP elicitation from ${permission.elicitation.server} (${permission.elicitation.kind}): ${permission.elicitation.message}`,
    )
  }
  if (permission.options.length > 0) {
    const opts = permission.options.map((o) => `${o.id} (${o.kind}: ${o.name})`).join(', ')
    lines.push(`Options: ${opts}`)
  }
  lines.push(
    'If you can answer confidently based on the goal and your role, call answer_work_request(sessionId, requestId, ...). ' +
      'Otherwise write one brief sentence explaining why it needs the user and call escalate_work_request(sessionId, requestId, title).',
  )
  return lines.join('\n')
}

/**
 * The MCP tool a snapshot without one names in its title. Antigravity's host resolves the server
 * itself, so none there means no single server, which the title must not stand in for.
 */
export function titleMcpToolTarget(
  snapshot: BotWorkPermissionSnapshot,
): { server: string; tool: string } | null {
  if (harnessOf(snapshot.agentId) === 'antigravity') return null
  return resolveBotMcpToolTarget({
    title: snapshot.toolTitle,
    toolKind: snapshot.toolKind,
    rawInput: snapshot.rawInput,
  })
}
