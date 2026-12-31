// Queued prompts and what they hold.

import { createHash, randomUUID } from 'node:crypto'
import {
  formatAgentInboxAnswerNote,
  withAgentInboxAnswerNote,
  type AgentInboxCardRef,
} from '@shared/agent-inbox'
import { retryTurnId, type RetryTarget } from '@shared/continue-turn'
import type { CommentBatchMessage } from '@shared/artifact-comments'
import { NOT_QUEUED } from '@shared/agent-host'
import { findSkillTokens, leadingCommands } from '@shared/slash'
import {
  isSkillCommand,
  isStackableCommand,
  sessionReportFrom,
  retryableTurn,
  trailingRetryableNotice,
  type EndedTurn,
  type FromChannel,
  type FromSession,
  type ThreadState,
  type ThreadEntry,
  type InterSessionKind,
  type SlashCommand,
  type QueuedPrompt,
  type UserContent,
} from '@shared/thread'
import type { HeldUnqueuedPrompt, Live } from './live'
import type { PromptBlock, RequeuedMessage } from '../connection'
import { HostError } from '../errors'
import { t } from '../i18n'
import { combineReportTexts } from '../session-tools/reports'
import type { CommentDelivery } from '../sends'
import type { TurnSource } from '../turn-origin'
import type { SessionRecord } from '../storage'
import { canSend } from './agent-tasks'
import { mayShareTurn } from './outside-turns'

/** Keep the session attached while preparing a prompt, following any command-driven restart. */
export function promptHold(
  initial: Live,
  sessions: ReadonlyMap<string, Live>,
  refresh: (live: Live) => void,
) {
  let held: Live | undefined
  const move = (next?: Live) => {
    if (held === next) return
    if (held) {
      if (held.promptSubmitHolds > 0) held.promptSubmitHolds -= 1
      if (sessions.get(held.id) === held) refresh(held)
    }
    held = next
    if (held) held.promptSubmitHolds += 1
  }
  move(initial)
  return move
}

export interface QueueOptions {
  kettu?: true
  from?: FromSession
  language?: string
  channel?: FromChannel
  requestId?: string
  source?: TurnSource
  madeAt?: number
  commentBatch?: CommentBatchMessage
  unarchive?: boolean
  commentDelivery?: CommentDelivery
}

/** The error for a queued message that was sent or taken out already. */
export function notQueued(): HostError {
  return new HostError('not_found', t('session.noQueued'), { reason: NOT_QUEUED })
}

/** Attachments referenced by one queued prompt. */
export function promptAttachmentIds(item: Pick<QueuedPrompt, 'content'>): string[] {
  return item.content.flatMap((c) =>
    c.type === 'ref' && c.ref.kind === 'attachment' ? [c.ref.attachment.id] : [],
  )
}

export function steerRequeueContent(
  content: readonly UserContent[],
  wire?: readonly PromptBlock[],
): readonly UserContent[] | undefined {
  // Keep host instructions and tool reminders out of a withdrawn message.
  if (wire && wire.length !== content.length) return content
  return content.some((part, index) => {
    if (part.type !== 'text' || part.command !== undefined) return true
    const block = wire?.[index]
    return block && (block.type !== 'text' || block.text !== part.text)
  })
    ? content
    : undefined
}

/** Restore the original content when present, including already stored attachments. */
export function returnedPrompts(
  unsent: readonly RequeuedMessage[],
  blobs: Live['blobs'],
  at: number,
): { queued: QueuedPrompt[]; addedBlob: boolean } {
  let addedBlob = false
  const queued: QueuedPrompt[] = unsent.map((entry) => {
    if (typeof entry === 'string') {
      return { id: randomUUID(), content: [{ type: 'text', text: entry }], at }
    }
    if (entry.queued) return { ...entry.queued, id: randomUUID() }
    if (entry.content && entry.content.length > 0) {
      return { id: randomUUID(), content: [...entry.content], at }
    }
    const content: UserContent[] = []
    if (entry.text !== '') content.push({ type: 'text', text: entry.text })
    for (const image of entry.images ?? []) {
      const bytes = Buffer.from(image.data, 'base64')
      const hash = createHash('sha256').update(bytes).digest('hex')
      if (!blobs.has(hash)) {
        blobs.set(hash, { hash, mime: image.mimeType, data: new Uint8Array(bytes) })
        addedBlob = true
      }
      content.push({ type: 'ref', ref: { kind: 'image', mimeType: image.mimeType, blob: hash } })
    }
    if (content.length === 0) content.push({ type: 'text', text: '' })
    return { id: randomUUID(), content, at }
  })
  return { queued, addedBlob }
}

/**
 * Picks where an unqueued prompt returns inside the live queue: before its former successor if
 * still queued, else right after its former predecessor, else clamped to its original index.
 */
export interface QueueAnchor {
  index: number
  beforeId: string | null
  afterId: string | null
}

export function restoreQueueIndex(
  queue: readonly Pick<QueuedPrompt, 'id'>[],
  anchor: QueueAnchor,
): number {
  if (anchor.beforeId !== null) {
    const beforeIndex = queue.findIndex((item) => item.id === anchor.beforeId)
    if (beforeIndex !== -1) return beforeIndex
  }
  if (anchor.afterId !== null) {
    const afterIndex = queue.findIndex((item) => item.id === anchor.afterId)
    if (afterIndex !== -1) return afterIndex + 1
  }
  return Math.max(0, Math.min(anchor.index, queue.length))
}

/** Safety ceiling for an unqueued prompt held for undo if the renderer closes before discarding it. */
export const HELD_UNQUEUED_TTL_MS = 5 * 60_000

/** The attachments that sessions' queued prompts hold, which go with the sessions. */
export function queuedAttachments(records: readonly SessionRecord[]): string[] {
  return records.flatMap((record) => (record.queue ?? []).flatMap(promptAttachmentIds))
}

/** Whether a prompt starts with `/` so nothing may be prepended ahead of it. */
export function opensWithSlash(wire: readonly PromptBlock[]): boolean {
  const first = wire[0]
  return first?.type === 'text' && first.text.startsWith('/')
}

/**
 * Built-in agent control commands (across Claude Code, Codex, DeepSeek Harness, Pi, OpenCode,
 * Cline, and ACP agents) that configure or control the session rather than sending a task prompt.
 * `session.beforeSend` skips these whether invoked bare or with arguments.
 */
const AGENT_CONTROL_COMMANDS: ReadonlySet<string> = new Set([
  'clear',
  'compact',
  'login',
  'logout',
  'model',
  'permission',
  'permissions',
  'cost',
  'status',
  'exit',
  'quit',
  'help',
  'config',
  'doctor',
  'context',
  'memory',
  'usage',
  'mcp',
  'skills',
  'rename',
  'fast',
  'ultrafast',
  'effort',
  'export',
  'theme',
  'vim',
  'todos',
  'keybindings-help',
  'release-notes',
  'resume',
  'rewind',
  'version',
  'upgrade',
  'stats',
  'copy',
  'sandbox',
  // Pi RPC control commands (src/agent-host/pi/commands.ts)
  'autocompact',
  'session',
  'name',
  'steering',
  'follow-up',
  'changelog',
  // DeepSeek Harness Chinese aliases for compact and permission (src/agent-host/dsh/commands.ts)
  '\u538b\u7f29',
  '\u6743\u9650',
])

/**
 * Whether a prompt opens with an agent control command that `session.beforeSend` hooks should
 * skip. Registered skills (`kind === 'skill'`) and slash invocations carrying a task body still
 * run hooks, while bare slash commands and known control commands (even with arguments) skip them.
 */
export function opensWithCommand(
  wire: readonly PromptBlock[],
  commands: readonly SlashCommand[] = [],
): boolean {
  const first = wire[0]
  if (first?.type !== 'text') return false
  const trimmed = first.text.trimStart()
  if (!trimmed.startsWith('/')) return false
  const match = /^\/(\S+)([\s\S]*)$/.exec(trimmed)
  if (!match) return false
  const name = match[1]!
  // Paths like `/Users/me/file.ts` or `// comment` are plain text, not slash commands.
  if (name.includes('/')) return false
  const lower = name.toLowerCase()
  if (commands.length > 0) {
    const matched =
      commands.find((command) => command.name === name) ??
      commands.find((command) => command.name.toLowerCase() === lower)
    if (matched) {
      if (isSkillCommand(matched)) return false
    } else {
      // Handle registered skills followed immediately by punctuation or non-ASCII text without
      // whitespace, such as `/dsh-team` followed directly by CJK text.
      const exclusive = new Set<string>()
      const skillNames: string[] = []
      for (const command of commands) {
        if (isSkillCommand(command)) {
          if (!exclusive.has(command.name)) skillNames.push(command.name)
        } else {
          exclusive.add(command.name)
        }
      }
      if (
        skillNames.length > 0 &&
        findSkillTokens(trimmed, skillNames).some((token) => token.from === 0)
      ) {
        return false
      }
    }
  }
  if (AGENT_CONTROL_COMMANDS.has(lower)) return true
  const hasTrailingContent = wire
    .slice(1)
    .some((block) => block.type !== 'text' || block.text.trim().length > 0)
  // Only commands stacked on each other carry no task, like one alone.
  const stackable = commands.filter(isStackableCommand).map((command) => command.name)
  const stacked = leadingCommands(trimmed, stackable, stackable)
  if (stacked.length > 1) {
    return !hasTrailingContent && trimmed.slice(stacked.at(-1)!.to).trim() === ''
  }
  const restText = match[2]!.trim()
  if ((lower === 'plan' || lower === '\u8ba1\u5212') && !hasTrailingContent) {
    const restLower = restText.toLowerCase()
    if (restLower === '' || restLower === 'on' || restLower === 'off') return true
  }
  const hasBody = restText.length > 0 || hasTrailingContent
  return !hasBody
}

/**
 * Classifies a stored user entry for retry replay:
 * - `'notification'` for passive completion reports, handoff reports, and session-attributed events
 * - `'directive'` for inter-session follow-up instructions (e.g. `send_message`) after round 1
 * - `false` for human prompts, Kettu event markers without a sender session, and a child's initial prompt
 */
export function interSessionKindOfEntry(
  thread: ThreadState,
  entry: ThreadEntry,
): false | InterSessionKind {
  if (entry.kind !== 'user' || !entry.from) return false
  if (entry.from.ended !== undefined || entry.from.handoff !== undefined) return 'notification'
  if (entry.from.event !== undefined) {
    // Kettu-authored event markers (resumes, retries, decisions) carry no sender session.
    return entry.from.sessionId === '' ? false : 'notification'
  }
  if (sessionReportFrom(entry) !== null) return 'notification'
  const firstUserId = thread.order.find((id) => thread.byId[id]?.kind === 'user')
  return entry.id === firstUserId ? false : 'directive'
}

/** Resolves explicit or inferred inter-session delivery semantics for a queued item. */
export function interSessionKindOfItem(item: QueuedPrompt): InterSessionKind {
  if (item.interSessionKind) return item.interSessionKind
  if (
    item.from?.ended !== undefined ||
    item.from?.handoff !== undefined ||
    item.from?.event !== undefined ||
    sessionReportFrom(item) !== null
  ) {
    return 'notification'
  }
  return 'directive'
}

/** Resolves inter-session delivery semantics for a coalesced batch. */
export function interSessionKindOfBatch(batch: readonly QueuedPrompt[]): InterSessionKind {
  return batch.some((item) => interSessionKindOfItem(item) === 'notification')
    ? 'notification'
    : 'directive'
}

/**
 * Takes the next batch from `pendingInterSession`: consecutive child-session completion reports
 * (`from.ended`) are coalesced into one batch so N parallel children wake the caller in a single
 * model turn/steer, while explicit `send_message` prompts are delivered individually in FIFO order.
 */
export function interSessionBatch(
  record: SessionRecord,
  pending: readonly QueuedPrompt[],
  eligible?: (item: QueuedPrompt) => boolean,
): QueuedPrompt[] {
  if (pending.length === 0) return []
  const first = pending[0]!
  if (!first.from?.ended) return [first]
  const batch: QueuedPrompt[] = []
  for (const item of pending) {
    if (!item.from?.ended || !mayShareTurn(record, first, item) || eligible?.(item) === false) break
    batch.push(item)
  }
  return batch
}

/** Builds the wire prompt sent to the agent for an inter-session batch. */
export function interSessionWireContent(
  batch: readonly Pick<QueuedPrompt, 'content'>[],
): UserContent[] {
  if (batch.length === 1) return batch[0]!.content
  const texts = batch.map((item) =>
    item.content
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .trim(),
  )
  return [{ type: 'text', text: combineReportTexts(texts) }]
}

export function queueAnchor(queue: readonly QueuedPrompt[], index: number): QueueAnchor {
  return { index, beforeId: queue[index + 1]?.id ?? null, afterId: queue[index - 1]?.id ?? null }
}

/** Include the Undo slot when comparing orders, without publishing or persisting the held prompt. */
export function queueWithUndo(
  queue: readonly QueuedPrompt[],
  held: HeldUnqueuedPrompt | undefined,
): readonly QueuedPrompt[] {
  if (!held) return queue
  const order = [...queue]
  order.splice(restoreQueueIndex(queue, held), 0, held.item)
  return order
}

export function rollbackQueueMove(
  original: readonly QueuedPrompt[],
  queue: readonly QueuedPrompt[],
  held: HeldUnqueuedPrompt | undefined,
): QueuedPrompt[] {
  // Undo may have replaced an object or changed which ID is held during the write.
  // Reorder surviving IDs only, keeping new arrivals in their current slots.
  const current = queueWithUndo(queue, held)
  const byId = new Map(current.map((item) => [item.id, item]))
  const surviving = original.filter((item) => byId.has(item.id))
  const originalIds = new Set(surviving.map((item) => item.id))
  let index = 0
  const restored = current.map((item) =>
    originalIds.has(item.id) ? byId.get(surviving[index++]!.id)! : item,
  )
  if (held) {
    const slot = restored.indexOf(held.item)
    Object.assign(held, queueAnchor(restored, slot))
    restored.splice(slot, 1)
  }
  return restored
}

type Prompt = EndedTurn['prompt']

export function reportBatchAt(
  batch: readonly QueuedPrompt[],
  index: number,
): Prompt['reportBatch'] {
  if (batch[index]?.from?.ended) return { id: batch[0]!.id, index, size: batch.length }
}

/**
 * Takeovers, Git updates and results of workflows never start work. Only a targeted retry can cross
 * a plan.
 */
export function retryTail(thread: ThreadState, targeted: boolean) {
  return thread.order.findLast((id) => {
    const kind = thread.byId[id]?.kind
    if (kind === 'takeover' || kind === 'git' || kind === 'task_delivery') return false
    return !targeted || kind !== 'plan'
  })
}

/** Older hosts stored each report separately, even when several shared a turn. */
function legacyReportBoundary(thread: ThreadState, prompt: Prompt): 'single' | 'ambiguous' | null {
  for (let i = thread.order.indexOf(prompt.id) - 1; i >= 0; i--) {
    const entry = thread.byId[thread.order[i]!]
    if (entry?.kind === 'turn_end') return 'single'
    if (entry?.kind === 'user') return 'ambiguous'
  }
  return null
}

/** Do not infer a batch from adjacent reports or matching timestamps. */
function reportPrompts(
  thread: ThreadState,
  record: SessionRecord,
  prompt: Prompt,
): Prompt[] | null {
  const batch = prompt.reportBatch
  if (!batch) {
    if (prompt.from?.ended && legacyReportBoundary(thread, prompt) !== 'single') return null
    return [prompt]
  }
  const end = thread.order.indexOf(prompt.id)
  if (batch.size < 1 || batch.size > end + 1 || batch.index !== batch.size - 1) return null
  const entries: Prompt[] = []
  for (let i = end - batch.index; i <= end; i++) {
    const entry = thread.byId[thread.order[i]!]
    if (
      entry?.kind !== 'user' ||
      !entry.from?.ended ||
      entry.approval ||
      entry.steered ||
      entry.shown ||
      !mayShareTurn(record, prompt, entry) ||
      entry.reportBatch?.id !== batch.id ||
      entry.reportBatch.size !== batch.size ||
      entry.reportBatch.index !== entries.length
    )
      return null
    entries.push(entry)
  }
  return entries
}

export function retryNeedsEarlierEntries(thread: ThreadState, targeted: boolean): boolean {
  const prompt = retryableTurn(thread)?.prompt
  if (!prompt) return targeted && trailingRetryableNotice(thread) !== null
  if (!prompt.reportBatch) {
    return !!prompt.from?.ended && legacyReportBoundary(thread, prompt) === null
  }
  return targeted && thread.order.indexOf(prompt.id) < prompt.reportBatch.index
}

/** Resolve a notice before entering either the resend or account handoff path. */
export function retrySource(
  thread: ThreadState,
  record: SessionRecord,
  target: RetryTarget | undefined,
  botWork = false,
) {
  const ready = canSend(thread.session.status)
  const failed = ready ? retryableTurn(thread, botWork) : null
  const trailing = ready && !failed ? trailingRetryableNotice(thread, botWork) : null
  if (
    target &&
    (!failed ||
      failed.notice.id !== target.noticeId ||
      retryTurnId(failed.notice, record.lastTurn) !== target.turnId)
  )
    return null
  // The shared lookup already rejects new work. Legacy clients also stop at a later plan.
  const notice = failed?.notice ?? trailing
  const acceptsPlan = (state: ThreadState) =>
    !!target ||
    !notice ||
    state.order.findLast((id) => id === notice.id || state.byId[id]?.kind === 'plan') === notice.id
  if (!acceptsPlan(thread)) return null
  if (!failed) return { failed: null, trailing }
  const entries = reportPrompts(thread, record, failed.prompt)
  if (!entries) return null
  // A completed handoff adds a takeover marker after the notice. Its caller checks the tail.
  const unchanged = (state: ThreadState) =>
    state.byId[failed.notice.id] === failed.notice &&
    (failed.prompt.reportBatch ||
      !failed.prompt.from?.ended ||
      legacyReportBoundary(state, failed.prompt) === 'single') &&
    entries.every((entry) => state.byId[entry.id] === entry)
  return {
    failed: {
      ...failed,
      content: interSessionWireContent(entries),
      unchanged,
      current(state: ThreadState) {
        if (!acceptsPlan(state)) return false
        const latest = retryableTurn(state, botWork)
        return (
          latest?.notice === failed.notice && latest.prompt === failed.prompt && unchanged(state)
        )
      },
    },
    trailing: null,
  }
}

/** The handoff history must stop before the entire prompt being resent. */
export function promptStart(thread: ThreadState, entryId: string): number {
  const at = thread.order.indexOf(entryId)
  const entry = thread.byId[entryId]
  return entry?.kind === 'user' && entry.reportBatch ? at - entry.reportBatch.index : at
}

export function applyAnswerNote<
  T extends { content: UserContent[]; from?: QueuedPrompt['from']; at?: number },
>(item: T, deliveredAt: number, newer: (since: number) => readonly AgentInboxCardRef[]): T {
  const event = item.from?.event
  if (!item.from || event?.kind !== 'inbox_answer') return item
  const answeredAt = event.answeredAt ?? item.at
  if (answeredAt === undefined) return item
  const note = formatAgentInboxAnswerNote({
    answeredAt,
    deliveredAt,
    newer: newer(answeredAt),
  })
  // In the answer's own text part: agents join the text parts of a message when they replay it, and
  // its origin is found again only by the same text.
  const last = item.content.at(-1)
  const content: UserContent[] =
    last?.type === 'text'
      ? [
          ...item.content.slice(0, -1),
          { type: 'text', text: withAgentInboxAnswerNote(last.text, note) },
        ]
      : [...item.content, { type: 'text', text: note }]
  return {
    ...item,
    content,
    from: { ...item.from, event: { ...event, answeredAt } },
  }
}
