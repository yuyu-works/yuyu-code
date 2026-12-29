// Permissions that a Bot's work asks for.

import { ALREADY_ANSWERED } from '@shared/agent-host'
import { harnessOf } from '@shared/agents'
import { BOT_TERMINAL_STATUSES, type BotRequest, type BotWorkPermissionAnswer } from '@shared/bots'
import { resolveBotMcpToolTarget } from '@shared/bot-mcp-grants'
import { KETTU_SERVER } from '@shared/mcp-call'
import { template } from '@shared/message-templates'
import { cutText } from '@shared/whole-text'
import {
  askedAccessOf,
  type FromDevice,
  type FromYuyuEvent,
  type FromWorkAsk,
  type ToolContent,
  type ToolEntry,
  FROM_EVENT_LABEL_CHARS,
} from '@shared/thread'
import { normalizeBuiltInToolTitle } from '@shared/yuyu/tool-labels'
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

export interface HeldWorkAnswer {
  tracked: TrackedWorkPermission
  answer: BotWorkPermissionAnswer
  device?: FromDevice
}

export class HeldWorkAnswers extends Map<string, Map<string, HeldWorkAnswer>> {
  hold(tracked: TrackedWorkPermission, answer: BotWorkPermissionAnswer, device?: FromDevice): void {
    const answers = this.get(tracked.botRequestId) ?? new Map<string, HeldWorkAnswer>()
    answers.set(tracked.snapshot.requestId, { tracked, answer, device })
    this.set(tracked.botRequestId, answers)
  }

  find(requestId: string): HeldWorkAnswer | undefined {
    for (const answers of this.values()) {
      const held = answers.get(requestId)
      if (held) return held
    }
    return undefined
  }

  forget(tracked: TrackedWorkPermission): void {
    const held = this.get(tracked.botRequestId)
    const { requestId } = tracked.snapshot
    if (held?.get(requestId)?.tracked !== tracked) return
    held.delete(requestId)
    if (!held.size) this.delete(tracked.botRequestId)
  }

  /** A previous answer can settle other cards or replace the job while forwarding. */
  async deliver(
    request: BotRequest,
    held: Map<string, HeldWorkAnswer>,
    permissions: ReadonlyMap<string, TrackedWorkPermission>,
    current: () => boolean,
    forward: (id: string, held: HeldWorkAnswer) => Promise<void>,
    reopen: (tracked: TrackedWorkPermission) => Promise<void>,
  ): Promise<void> {
    for (const [id, entry] of held) {
      if (this.get(request.id) !== held || !current()) return
      const { tracked } = entry
      const stillWaiting = () =>
        request.archivedAt === null &&
        !BOT_TERMINAL_STATUSES.has(request.status) &&
        request.sessionId === tracked.workSessionId &&
        request.targetHostId === tracked.targetHostId &&
        permissions.get(workPermissionKey(tracked.workSessionId, id)) === tracked &&
        tracked.state === 'escalated'
      if (!stillWaiting()) continue
      try {
        await forward(id, entry)
      } catch {
        // The work host may have settled this card before the reply was lost. Only
        // reopen a still-pending card, and let the other answers go through either way.
        if (this.get(request.id) !== held || !current()) return
        if (held.get(id) !== entry || !stillWaiting()) continue
        this.forget(tracked)
        await reopen(tracked)
      }
    }
    if (this.get(request.id) === held) this.delete(request.id)
  }
}

export const SETTLED_WORK_PERMISSIONS_KEPT = 512

/** Keep display arguments alongside the original command through both snapshot and card copies. */
export function workRequestInput(
  tool:
    | (Pick<ToolEntry, 'locations' | 'rawInput' | 'commandInput'> & { projectPath?: string })
    | undefined,
) {
  return {
    ...(tool?.projectPath ? { workProjectPath: tool.projectPath } : {}),
    locations: tool?.locations ?? [],
    ...(tool?.rawInput !== undefined ? { rawInput: tool.rawInput } : {}),
    ...(tool?.commandInput ? { commandInput: tool.commandInput } : {}),
  }
}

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
  if (permission.elicitation && permission.elicitation.server !== KETTU_SERVER) {
    const server = permission.elicitation.server
    return {
      title: cut(`${server} · ${toolTitle}`),
      titleTemplate:
        toolTitleTemplate && template('joined.dot', { first: server, rest: toolTitleTemplate }),
    }
  }
  const rawTitle = permission.elicitation
    ? toolTitle
    : normalizeBuiltInToolTitle(toolTitle, {
        toolKind: snapshot.toolKind,
        rawInput: snapshot.rawInput,
      })
  const title = cut(rawTitle)
  return title ? { title, titleTemplate: toolTitleTemplate } : { title: cut(fallbackTitle) }
}

/** What a work session's request asks, drawn as an event line in the chat it wakes. */
export function workAskEvent(snapshot: BotWorkPermissionSnapshot): FromYuyuEvent {
  const { permission } = snapshot
  let ask: FromWorkAsk = 'permission'
  let label = normalizeBuiltInToolTitle(snapshot.toolTitle, {
    toolKind: snapshot.toolKind,
    rawInput: snapshot.rawInput,
  })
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

/** Maximum combined UTF-8 byte size of diffs carried onto an escalated `bot_work_request` card. */
export const WORK_REQUEST_DIFF_MAX_BYTES = 256 * 1024

function diffPayloadBytes(diff: Extract<ToolContent, { type: 'diff' }>): number {
  let total = 0
  if (diff.oldText !== null) total += Buffer.byteLength(diff.oldText, 'utf8')
  total += Buffer.byteLength(diff.newText, 'utf8')
  if (diff.hunks) {
    for (const hunk of diff.hunks) {
      total += Buffer.byteLength(hunk.oldText, 'utf8')
      total += Buffer.byteLength(hunk.newText, 'utf8')
    }
  }
  return total
}

/**
 * Content carried onto an escalated `bot_work_request` card: asked access lists plus file diffs
 * when their combined UTF-8 payload fits within `WORK_REQUEST_DIFF_MAX_BYTES`; otherwise diffs are
 * omitted so the user opens the work session for the full edit.
 */
export function workRequestContent(
  permission: NonNullable<ToolEntry['permission']>,
  content: readonly ToolContent[] | undefined,
): ToolContent[] {
  const access = askedAccessOf({ permission, content }) ?? []
  const diffs = (content ?? []).filter(
    (item): item is Extract<ToolContent, { type: 'diff' }> => item.type === 'diff',
  )
  let totalBytes = 0
  for (const diff of diffs) {
    totalBytes += diffPayloadBytes(diff)
    if (totalBytes > WORK_REQUEST_DIFF_MAX_BYTES) return [...access]
  }
  return [...access, ...diffs]
}
