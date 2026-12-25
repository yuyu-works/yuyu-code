// Resolves what a waiting Bot chat card displays: the earliest pending question's first sentence
// or the operation awaiting approval, plus how many more items wait behind it.

import type { Locale } from './locale'
import type { MessageTemplate } from './message-templates'
import { templateText } from './template-text'
import type { PendingPermission, ThreadEntry, ToolKind } from './thread'
import type { WorkflowSuggestion } from './workflow'
import { displayToolTitle } from './yuyu/tool-labels'

export interface ChatWaitingDisplay {
  /** Card primary title: earliest pending question's first sentence or approval action, or fallbackTitle. */
  title: string
  /** Full hover text so truncated or multi-sentence prompts stay readable on hover. */
  tooltip: string
  /** True when a concrete waiting entry supplied the title; false when falling back to chat title. */
  hasContent: boolean
  /** Additional waiting items beyond the earliest shown item (0 when only one waits or unavailable). */
  moreCount: number
}

export interface ResolveChatWaitingInput {
  entries: readonly ThreadEntry[] | null | undefined
  suggestions?: readonly WorkflowSuggestion[] | null | undefined
  askedAt?: Readonly<Record<string, number>>
  excludeEntryIds?: ReadonlySet<string>
  fallbackTitle: string
  waitingCount?: number
  projectPath?: string
  locale?: Locale
}

interface EntryText {
  title: string
  tooltip: string
}

const CLOSING_PUNCT = new Set(['"', "'", ')', ']', '”', '’', '」', '』', '）', '】'])
const CJK_SENTENCE_END = new Set(['。', '？', '！'])
const ASCII_SENTENCE_END = new Set(['.', '?', '!'])
const LIST_MARKER_PREFIX = /^(?:\d+[.)]|[-*+])\s+/
const HOST_PATH_PREFIX = /^host:[^:]+:/

/** Whether a thread entry is actively waiting for a user response inside a Bot chat card. */
export function isWaitingChatEntry(entry: ThreadEntry): boolean {
  switch (entry.kind) {
    case 'tool':
    case 'bot_work_request':
      return entry.permission !== null
    case 'browser_origin':
    case 'device_access':
    case 'surface_access':
    case 'computer_app':
    case 'project_hooks':
      return entry.decision === null
    case 'project_mcp':
      return !entry.notice && entry.decision === null
    case 'computer_setup':
    case 'control_ask':
    case 'problem_report':
    case 'market_publish':
    case 'settings_change':
    case 'routine_change':
    case 'mcp_change':
    case 'extension_change':
    case 'bot_change':
    case 'bot_target_access':
    case 'bot_ssh_access':
    case 'ssh_access':
      return entry.outcome === null
    case 'ssh_exec':
      return (
        entry.outcome === null &&
        (entry.phase === 'pending_exec' || entry.phase === 'pending_rollout')
      )
    case 'memory':
      return entry.status === 'proposed'
    case 'genui':
    case 'decision':
      return entry.status === 'waiting'
    case 'file_access':
      return entry.source === 'tool' && entry.outcome === null
    default:
      return false
  }
}

function firstNonEmptyLine(text: string): string {
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const clean = raw.replace(/\s+/g, ' ').trim()
    if (clean) return clean
  }
  return ''
}

function stripListMarker(line: string): string {
  const stripped = line.replace(LIST_MARKER_PREFIX, '').trim()
  return stripped || line
}

/**
 * Extracts the first sentence of the first non-empty line, removing leading list markers
 * (`1.`, `1)`, `-`, `*`) while keeping version numbers, filenames, URLs, and decimals intact.
 */
function firstSentence(text: string): string {
  const rawLine = firstNonEmptyLine(text)
  if (!rawLine) return ''
  const line = stripListMarker(rawLine)
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i)
    if (CJK_SENTENCE_END.has(ch)) {
      let end = i + 1
      while (
        end < line.length &&
        (CJK_SENTENCE_END.has(line.charAt(end)) || CLOSING_PUNCT.has(line.charAt(end)))
      ) {
        end++
      }
      return line.slice(0, end)
    }
    if (ASCII_SENTENCE_END.has(ch)) {
      let end = i + 1
      while (
        end < line.length &&
        (ASCII_SENTENCE_END.has(line.charAt(end)) || CLOSING_PUNCT.has(line.charAt(end)))
      ) {
        end++
      }
      if (end === line.length || /\s/.test(line.charAt(end))) {
        return line.slice(0, end)
      }
    }
  }
  return line
}

function stripHostPrefix(path: string): string {
  return path.replace(HOST_PATH_PREFIX, '')
}

function basenameOf(path: string): string {
  const clean = path.replace(/[\\/]+$/, '')
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

function relativeToProject(path: string, projectPath: string | undefined): string {
  const cleanPath = stripHostPrefix(path)
  if (!projectPath) return cleanPath
  const root = stripHostPrefix(projectPath).replace(/[\\/]+$/, '')
  if (!root) return cleanPath
  if (cleanPath === root) return basenameOf(cleanPath)
  if (cleanPath.startsWith(`${root}/`) || cleanPath.startsWith(`${root}\\`)) {
    return cleanPath.slice(root.length + 1)
  }
  return cleanPath
}

function cleanPlanLine(raw: string): string {
  return raw
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractPlanText(markdown: string): EntryText | null {
  const paragraph: string[] = []
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) {
      if (paragraph.length > 0) break
      continue
    }
    const cleaned = cleanPlanLine(raw)
    if (cleaned) paragraph.push(cleaned)
  }
  if (paragraph.length === 0) return null
  const title = firstSentence(paragraph[0]!)
  if (!title) return null
  return { title, tooltip: paragraph.join('\n') }
}

function formatToolTitle(
  title: string,
  titleTemplate: MessageTemplate | null | undefined,
  locale: Locale,
): string {
  const localized = templateText(titleTemplate, locale) ?? displayToolTitle(title, locale)
  return localized.trim()
}

function describeToolApproval(
  tool: {
    toolKind: ToolKind
    title: string
    titleTemplate?: MessageTemplate | null
    locations: readonly { path: string }[]
    rawInput?: string
    question?: string
  },
  permission: PendingPermission,
  projectPath: string | undefined,
  locale: Locale,
): EntryText | null {
  if (permission.questions || tool.question !== undefined) {
    const fromQuestions = permission.questions
      ?.map((item) => item.question.trim())
      .find((item) => item.length > 0)
    const fromLegacy = tool.question?.trim()
    const fromHeader = permission.questions
      ?.map((item) => item.header.trim())
      .find((item) => item.length > 0)
    const raw = fromQuestions || fromLegacy || fromHeader || ''
    if (raw) {
      return { title: firstSentence(raw), tooltip: raw }
    }
  }

  if (permission.elicitation) {
    const message = permission.elicitation.message.trim()
    if (message) {
      return { title: firstSentence(message), tooltip: message }
    }
    const server = permission.elicitation.server.trim()
    if (server) return { title: server, tooltip: server }
  }

  if (permission.plan) {
    const planText = extractPlanText(permission.plan.markdown)
    if (planText) return planText
  }

  const resolvedTitle = formatToolTitle(tool.title, tool.titleTemplate, locale)

  if (tool.toolKind === 'execute') {
    const raw = tool.rawInput?.trim()
    if (raw) return { title: firstNonEmptyLine(raw), tooltip: raw }
    if (resolvedTitle) return { title: firstNonEmptyLine(resolvedTitle), tooltip: resolvedTitle }
    return null
  }

  if (
    tool.toolKind === 'edit' ||
    tool.toolKind === 'read' ||
    tool.toolKind === 'delete' ||
    tool.toolKind === 'move'
  ) {
    const location = tool.locations[0]?.path
    if (location) {
      const rel = relativeToProject(location, projectPath)
      const base = basenameOf(rel)
      if (resolvedTitle) {
        const titleLine = firstNonEmptyLine(resolvedTitle)
        const alreadyNamed =
          titleLine.includes(rel) || (base.length > 0 && titleLine.includes(base))
        const combined = alreadyNamed ? titleLine : `${titleLine} ${rel}`
        return { title: combined, tooltip: combined }
      }
      if (rel) return { title: rel, tooltip: rel }
    }
    if (tool.toolKind === 'delete') {
      const raw = tool.rawInput?.trim()
      if (raw) return { title: firstNonEmptyLine(raw), tooltip: raw }
    }
  }

  if (resolvedTitle) {
    return { title: firstNonEmptyLine(resolvedTitle), tooltip: resolvedTitle }
  }
  return null
}

function describeWaitingEntry(
  entry: ThreadEntry,
  projectPath: string | undefined,
  locale: Locale,
): EntryText | null {
  switch (entry.kind) {
    case 'tool':
      return entry.permission
        ? describeToolApproval(entry, entry.permission, projectPath, locale)
        : null
    case 'bot_work_request':
      return entry.permission
        ? describeToolApproval(
            {
              toolKind: entry.toolKind,
              title: entry.toolTitle,
              titleTemplate: entry.toolTitleTemplate,
              locations: entry.locations,
              rawInput: entry.rawInput,
            },
            entry.permission,
            projectPath,
            locale,
          )
        : null
    case 'decision':
    case 'genui':
    case 'problem_report': {
      const raw = entry.title.trim()
      return raw ? { title: firstSentence(raw), tooltip: raw } : null
    }
    case 'browser_origin': {
      const raw = entry.origin.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'computer_app': {
      const raw = entry.appName.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'file_access': {
      const first = entry.paths[0]?.trim()
      if (!first) return null
      const rel = relativeToProject(first, projectPath)
      return { title: rel, tooltip: first }
    }
    case 'control_ask': {
      const raw = entry.target?.trim() || entry.reason.trim()
      return raw ? { title: firstSentence(raw), tooltip: raw } : null
    }
    case 'device_access': {
      const raw = entry.deviceName.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'surface_access': {
      const raw = entry.targetName.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'project_mcp': {
      const raw = entry.servers
        .map((server) => server.name.trim())
        .filter(Boolean)
        .join(', ')
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'memory': {
      const raw = entry.title.trim()
      return raw ? { title: firstSentence(raw), tooltip: raw } : null
    }
    case 'market_publish': {
      const raw = entry.item.name.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'settings_change': {
      const raw = entry.items
        .map((item) => item.name.trim())
        .filter(Boolean)
        .join(', ')
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'routine_change': {
      const raw = entry.routine.name.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'mcp_change': {
      const raw = entry.server?.name.trim() ?? ''
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'extension_change': {
      const raw =
        entry.install?.title.trim() ||
        entry.items
          .map((item) => item.title.trim())
          .filter(Boolean)
          .join(', ')
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'bot_change': {
      const raw = entry.bot.name.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'bot_target_access': {
      const raw = entry.requestedProjectName?.trim() || entry.hostName.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'bot_ssh_access': {
      const raw = entry.alias.trim() || entry.endpoint.trim()
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'ssh_access': {
      const raw =
        entry.groupLabel?.trim() ||
        entry.targets
          .map((target) => target.alias.trim() || target.endpoint.trim())
          .filter(Boolean)
          .join(', ')
      return raw ? { title: raw, tooltip: raw } : null
    }
    case 'ssh_exec': {
      const raw = entry.command.trim()
      return raw ? { title: firstNonEmptyLine(raw), tooltip: raw } : null
    }
    default:
      return null
  }
}

function describeWaitingSuggestion(
  suggestion: WorkflowSuggestion,
  locale: Locale,
): EntryText | null {
  const raw = (suggestion.workflow.locales?.[locale]?.name ?? suggestion.workflow.name).trim()
  return raw ? { title: raw, tooltip: raw } : null
}

/**
 * Picks the display text for a Bot chat waiting card: the earliest waiting question's first
 * sentence, workflow suggestion name, or the operation awaiting approval, plus how many more items
 * wait behind it. Falls back to `fallbackTitle` when waiting entries are unavailable or carry no
 * readable summary.
 */
export function resolveChatWaitingDisplay(input: ResolveChatWaitingInput): ChatWaitingDisplay {
  const {
    entries,
    suggestions,
    askedAt,
    excludeEntryIds,
    fallbackTitle,
    waitingCount,
    projectPath,
    locale = 'en',
  } = input

  const fallback: ChatWaitingDisplay = {
    title: fallbackTitle,
    tooltip: fallbackTitle,
    hasContent: false,
    moreCount: 0,
  }

  const waiting: { index: number; at: number | undefined; describe: () => EntryText | null }[] = []
  let index = 0

  if (entries) {
    for (const entry of entries) {
      const currentIndex = index++
      if (excludeEntryIds?.has(entry.id) || !isWaitingChatEntry(entry)) continue
      waiting.push({
        index: currentIndex,
        at: askedAt?.[entry.id] ?? (entry.kind === 'decision' ? entry.at : undefined),
        describe: () => describeWaitingEntry(entry, projectPath, locale),
      })
    }
  }

  if (suggestions) {
    for (const suggestion of suggestions) {
      const currentIndex = index++
      if (suggestion.answer.kind !== 'waiting') continue
      waiting.push({
        index: currentIndex,
        at: typeof suggestion.createdAt === 'number' ? suggestion.createdAt : undefined,
        describe: () => describeWaitingSuggestion(suggestion, locale),
      })
    }
  }

  if (waiting.length === 0) return fallback

  waiting.sort((a, b) => {
    const aAt = a.at ?? Number.POSITIVE_INFINITY
    const bAt = b.at ?? Number.POSITIVE_INFINITY
    if (aAt !== bAt) return aAt - bAt
    return a.index - b.index
  })

  let chosen: EntryText | null = null
  for (const item of waiting) {
    chosen = item.describe()
    if (chosen) break
  }

  if (!chosen) return fallback

  const totalWaiting = Math.max(waiting.length, waitingCount ?? waiting.length)
  return {
    title: chosen.title,
    tooltip: chosen.tooltip,
    hasContent: true,
    moreCount: Math.max(0, totalWaiting - 1),
  }
}
