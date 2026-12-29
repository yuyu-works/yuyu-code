// What a notification says about a session: what a waiting request asks for, and what a finished
// turn's reply says and changed.

import { template, type MessageTemplate } from '@shared/message-templates'
import path from 'node:path'
import { displayExplicitToolTitle, displayToolTitle } from '@shared/yuyu/tool-labels'
import { isFullAccessMode } from '@shared/agents'
import { commandOf, filesOf, howShown } from '@shared/asked-text'
import { commandFields, isCommandDirectory } from '@shared/command-input'
import { maskCommand } from '@shared/command-preview'
import { requestFacts } from './plugin-runtime/hooks'
import type { SessionEvents } from './sessions/deps'
import { MAX_BODY } from '@shared/attention'
import { markHidden } from '@shared/hidden-text'
import { clippedParts, type RequestParts } from '@shared/attention-parts'
import { diffHunkStats } from '@shared/diff-hunks'
import { isExternalStarter } from '@shared/external-mcp'
import type { AttentionRequest } from '@shared/host-control'
import { mcpCallOf } from '@shared/mcp-call'
import type { NotificationSoundScenario } from '@shared/notification-sounds'
import { plainLine } from '@shared/plain-line'
import { isSessionGrantOption } from '@shared/permission-modes'
import { isPluginStarter } from '@shared/plugins'
import { splitRecommended } from '@shared/recommended'
import type { LiveQuickOptions } from '@shared/remote/push'
import type { HostSettings } from '@shared/settings'
import { cutText } from '@shared/whole-text'
import {
  askedAccessOf,
  previewsCommand,
  type BotWorkRequestEntry,
  type PendingPermission,
  type PendingQuestion,
  type SessionView,
  type StopReason,
  type ThreadEntry,
  type ThreadState,
  type ToolEntry,
} from '@shared/thread'
import { withoutReplyCards } from '@shared/reply-cards'
import { currentLocale, t } from './i18n'
import { TOOL_PATH_INPUT_KEYS } from './tool-path-fields'
import type { SessionManager } from './sessions'

/** A path inside the project as relative to it; one elsewhere as it is. */
function shown(file: string, projectPath: string): string {
  if (!projectPath) return file
  const relative = path.relative(projectPath, file)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file
}

/** The longest command kept before the words that say how many lines follow it. */
const MAX_FIRST_LINE = 240
const MAX_AGENT_WORDS = 200

/** What a request asks for, and whether the line made of it is all the request would do. */
interface Asked {
  parts: RequestParts
  whole: boolean
}

/** A redacted alternative for devices that rebuild a widget from a live request. */
export function commandPreview(tool: ToolEntry | undefined): string | undefined {
  if (!tool || (tool.toolKind !== 'execute' && !tool.commandInput)) return undefined
  const raw = tool.rawInput ?? tool.title
  const masked = maskCommand(raw, tool.commandInput)
  if (
    masked === raw &&
    maskCommand(tool.title, tool.commandInput) === tool.title &&
    (!tool.commandInput || maskCommand(tool.commandInput) === tool.commandInput)
  )
    return undefined
  return cutText(masked.trim().split(/\r\n?|\n/, 1)[0] || '<redacted>', MAX_FIRST_LINE)
}

function askedCommand(tool: ToolEntry): Asked {
  const command = commandOf(tool.rawInput)
  if (command === null) {
    // The title is the agent's own words, which may be anything but the command.
    const agentWords = cutText(
      maskCommand(displayExplicitToolTitle(tool.title, currentLocale()), tool.commandInput)
        .replace(/\s+/g, ' ')
        .trim(),
      MAX_AGENT_WORDS,
    )
    return { parts: { kind: 'run', ...(agentWords ? { agentWords } : {}) }, whole: false }
  }
  const masked = maskCommand(command, tool.commandInput)
  const lines = masked.split(/\r\n?|\n/).filter((line) => line.trim() !== '')
  const first = lines[0]!.trim()
  const moreLines = lines.length - 1
  return {
    parts:
      moreLines > 0
        ? { kind: 'run', command: cutText(first, MAX_FIRST_LINE), moreLines }
        : { kind: 'run', command: first },
    whole: masked === command && howShown(command, !previewsCommand(command)) === 'whole',
  }
}

const FILE_CHANGE_KINDS = new Set<ToolEntry['toolKind']>(['edit', 'delete', 'move'])

function askedFiles(tool: ToolEntry, kind: 'edit' | 'delete' | 'move', projectPath: string): Asked {
  const files = filesOf(tool)
  const [first] = files
  if (first === undefined) {
    return {
      parts: { kind, agentWords: displayExplicitToolTitle(tool.title, currentLocale()) },
      whole: false,
    }
  }
  const file = shown(first, projectPath)
  const moreFiles = files.length - 1
  return {
    parts: { kind, file, ...(moreFiles > 0 ? { moreFiles } : {}) },
    whole: false,
  }
}

function askedOf(tool: ToolEntry | undefined, projectPath: string): Asked {
  if (!tool) return { parts: { kind: 'permission' }, whole: false }
  if (tool.question !== undefined) {
    return { parts: { kind: 'ask', question: tool.question }, whole: false }
  }
  switch (tool.toolKind) {
    case 'execute':
      // An MCP tool runs no command: its name says what it is, with input or without.
      if (mcpCallOf(tool.title)) break
      return askedCommand(tool)
    case 'edit':
    case 'delete':
    case 'move':
      return askedFiles(tool, tool.toolKind, projectPath)
  }
  return {
    parts: { kind: 'use', tool: maskCommand(displayToolTitle(tool.title, currentLocale(), tool)) },
    whole: false,
  }
}

/** Message template mirroring `wordsOf`, for localized clients using `NotificationTemplates`. */
function messageOf(parts: RequestParts): MessageTemplate {
  switch (parts.kind) {
    case 'run': {
      const { command, moreLines, agentWords } = parts
      if (command === undefined) {
        return agentWords
          ? template('attention.wantsToRunUnsaid', { title: agentWords })
          : template('attention.wantsToRunUnknown')
      }
      return template('attention.wantsToRun', {
        command: moreLines
          ? template('attention.moreLines', { line: command, count: moreLines })
          : command,
      })
    }
    case 'edit':
    case 'delete':
    case 'move': {
      const { file, moreFiles, agentWords } = parts
      return template(FILES_KEY[parts.kind], {
        target:
          file !== undefined && moreFiles
            ? template('attention.moreFiles', { file, count: moreFiles })
            : (file ?? agentWords ?? ''),
      })
    }
    case 'use':
      return template('attention.wantsToUse', { tool: parts.tool })
    case 'ask':
      return template('attention.asks', { question: parts.question })
    case 'permission':
      return template('attention.permission')
  }
}

export function requestMessage(tool: ToolEntry | undefined, projectPath: string): MessageTemplate {
  return messageOf(askedOf(tool, projectPath).parts)
}

const FILES_KEY = {
  edit: 'attention.wantsToEdit',
  delete: 'attention.wantsToDelete',
  move: 'attention.wantsToMove',
} as const

/** The line in this computer's language, made of the very parts a device is sent. */
function wordsOf(parts: RequestParts): string {
  switch (parts.kind) {
    case 'run': {
      const { command, moreLines, agentWords } = parts
      if (command === undefined) {
        return agentWords
          ? t('attention.wantsToRunUnsaid', { title: agentWords })
          : t('attention.wantsToRunUnknown')
      }
      return t('attention.wantsToRun', {
        command: moreLines
          ? t('attention.moreLines', { line: command, count: moreLines })
          : command,
      })
    }
    case 'edit':
    case 'delete':
    case 'move': {
      const { file, moreFiles, agentWords } = parts
      return t(FILES_KEY[parts.kind], {
        target:
          file !== undefined && moreFiles
            ? t('attention.moreFiles', { file, count: moreFiles })
            : (file ?? agentWords ?? ''),
      })
    }
    case 'use':
      return t('attention.wantsToUse', { tool: parts.tool })
    case 'ask':
      return t('attention.asks', { question: parts.question })
    case 'permission':
      return t('attention.permission')
  }
}

/** A request's line under the session's title: what it asks, or what the agent wants to do. */
export function requestText(
  tool: ToolEntry | undefined,
  projectPath: string,
  questions?: readonly PendingQuestion[],
): string {
  return questions?.[0]?.question || wordsOf(askedOf(tool, projectPath).parts)
}

/** What `requestText` is made of; null when it is the agent's question alone, in no language of ours. */
export function requestParts(
  tool: ToolEntry | undefined,
  projectPath: string,
  questions?: readonly PendingQuestion[],
): RequestParts | null {
  return questions?.[0]?.question ? null : clippedParts(askedOf(tool, projectPath).parts)
}

const EDIT_PATH_FIELDS = new Set([
  ...TOOL_PATH_INPUT_KEYS.map((key) => key.toLowerCase()),
  'old_path',
  'oldpath',
  'new_path',
  'newpath',
  'paths',
  'files',
])

/** Non-content metadata/description keys that do not carry actual edit changes. */
const EDIT_NON_CONTENT_FIELDS = new Set([
  'description',
  'explanation',
  'instruction',
  'instructions',
  'toolsummary',
  'tool_summary',
  'kind',
  'command',
  'replace_all',
  'replaceall',
  'overwrite',
  'start_line',
  'startline',
  'end_line',
  'endline',
  'summary',
  'reason',
  'message',
  'comment',
  'note',
  'notes',
  'rationale',
  'purpose',
  'title',
  'label',
  'hint',
  'encoding',
  'mode',
  'edit_mode',
  'editmode',
  'cell_id',
  'cellid',
  'cell_type',
  'celltype',
  'language',
  'codemarks',
  'codemarkdownlanguage',
  'code_markdown_language',
  'format',
  'eol',
  'line_ending',
  'lineending',
  'cwd',
  'workdir',
  'working_directory',
  'workingdirectory',
])

function hasSubstantiveEditValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'boolean' || typeof value === 'number') return true
  if (typeof value === 'string') return value !== ''
  if (Array.isArray(value)) return value.some(hasSubstantiveEditValue)
  if (typeof value === 'object') return hasObjectEditChanges(value as Record<string, unknown>)
  return false
}

function hasObjectEditChanges(obj: Record<string, unknown>): boolean {
  return Object.entries(obj).some(([key, value]) => {
    const lower = key.toLowerCase()
    if (EDIT_NON_CONTENT_FIELDS.has(lower)) return false
    if (EDIT_PATH_FIELDS.has(lower) && typeof value === 'string') return false
    if ((lower === 'paths' || lower === 'files') && Array.isArray(value)) {
      return value.some((entry) => typeof entry !== 'string' && hasSubstantiveEditValue(entry))
    }
    return hasSubstantiveEditValue(value)
  })
}

/**
 * Whether an `edit` request carries actual change content (structured diff items or non-path,
 * non-metadata change data in `rawInput`) rather than only paths, empty strings, edit options,
 * or descriptive text.
 */
export function hasEditChanges(tool: ToolEntry, projectPath: string): boolean {
  if (tool.content.some((item) => item.type === 'diff')) return true
  const raw = tool.rawInput?.trim()
  if (!raw || raw === '{}' || raw === '[]') return false
  const namedPaths = new Set<string>()
  for (const file of filesOf(tool)) {
    namedPaths.add(file)
    namedPaths.add(shown(file, projectPath))
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return hasObjectEditChanges(parsed as Record<string, unknown>)
    }
    if (typeof parsed === 'string') {
      const text = parsed.trim()
      return text !== '' && !namedPaths.has(text)
    }
    return false
  } catch {
    return !namedPaths.has(raw)
  }
}

// The command is in the body and its directory in the title. Other execution
// arguments still need the full card.
function onlyCommandDirectory(tool: ToolEntry): boolean {
  if (tool.toolKind !== 'execute' || tool.commandInput?.endsWith('\n…')) return false
  const fields = commandFields(tool.commandInput)
  if (!fields || typeof fields.command !== 'string' || Object.keys(fields).length !== 2)
    return false
  // Codex shows just the script of a single shell invocation.
  if (fields.command !== tool.rawInput) {
    const shell = /^(?:\/bin\/)?(?:bash|zsh|sh) -l?c '([^'\r\n]+)'$/.exec(fields.command)
    if (!shell || shell[1] !== tool.rawInput) return false
  }
  return Object.entries(fields).some(
    ([key, value]) =>
      isCommandDirectory(key, value) &&
      !/[\r\n]/.test(value) &&
      howShown(value, true) === 'whole' &&
      maskCommand(value) === value,
  )
}

/**
 * The option a notification's Allow once gives: a request's one-time allowing, only where the
 * notification's line (`requestText`) says all it allows. A question, a command of several steps,
 * too long for the line, with hidden characters, in need of more access or not known, several
 * files, and a plan, mode or other request want the session's card. Even when a Bot work
 * request includes the changes, the notification cannot show them and must not allow them.
 */
export function allowOnceOption(
  tool: ToolEntry | undefined,
  options: PendingPermission['options'],
  projectPath: string,
  rules?: { requireEditChanges?: boolean },
): string | null {
  if (
    !tool ||
    tool.question !== undefined ||
    (tool.commandInput != null && !onlyCommandDirectory(tool)) ||
    tool.permission?.commandPreview !== undefined
  )
    return null
  if (askedAccessOf({ permission: { options }, content: tool.content }) !== null) return null
  const asks = tool.permission
  if (asks?.plan || asks?.questions || asks?.elicitation) return null
  if (rules?.requireEditChanges && tool.toolKind === 'edit' && !hasEditChanges(tool, projectPath)) {
    return null
  }
  if (asks?.risk === 'destructive') return null
  if (FILE_CHANGE_KINDS.has(tool.toolKind) || tool.content.some((item) => item.type === 'diff')) {
    return null
  }
  const asked = askedOf(tool, projectPath)
  // Marks and joined emoji take few cells but many characters, which a notification cuts.
  if (!asked.whole || wordsOf(asked.parts).length > MAX_BODY) return null
  return options.find((option) => option.kind === 'allow_once')?.id ?? null
}

export function permissionNotice(
  tool: ToolEntry | undefined,
  request: Pick<PendingPermission, 'requestId' | 'options' | 'questions' | 'risky'>,
  folder: string,
): [
  string,
  AttentionRequest,
  ReturnType<typeof requestFacts>,
  Parameters<SessionEvents['attention']>[6],
] {
  const { requestId, options, risky = false } = request
  const optionId = allowOnceOption(tool, options, folder)
  const allow = options.find((option) => option.id === optionId)
  const deny = options.find((option) => option.kind === 'reject_once')
  const quick = liveQuickOptions(tool, options, request.questions, risky, folder)
  const diff = permissionDiffCounts(tool)
  const parts = requestParts(tool, folder, request.questions)
  const body =
    request.questions && request.questions.length > 0 && request.questions[0]!.question
      ? request.questions[0]!.question
      : requestMessage(tool, folder)
  const bodyText = typeof body === 'string' ? body : requestText(tool, folder, request.questions)
  const meta =
    parts || typeof body !== 'string'
      ? {
          ...(parts ? { parts } : {}),
          ...(typeof body !== 'string' ? { bodyTemplate: body } : {}),
        }
      : undefined
  const facts = requestFacts(
    tool && (tool.toolKind === 'execute' || tool.commandInput)
      ? {
          ...tool,
          title: maskCommand(tool.title, tool.commandInput),
          rawInput: maskCommand(tool.rawInput ?? tool.title, tool.commandInput),
        }
      : tool,
  )
  return [
    bodyText,
    {
      id: requestId,
      ...(allow ? { allow: { optionId: allow.id, name: allow.name } } : {}),
      ...(allow && deny ? { deny: { optionId: deny.id, name: deny.name } } : {}),
      ...(quick.actionKind ? { actionKind: quick.actionKind } : {}),
      ...(quick.quickOptions ? { quickOptions: quick.quickOptions } : {}),
      ...(diff.diffAdded !== undefined ? { diffAdded: diff.diffAdded } : {}),
      ...(diff.diffRemoved !== undefined ? { diffRemoved: diff.diffRemoved } : {}),
    },
    facts,
    meta,
  ]
}

export function commandRequestTitle(
  tool: Pick<ToolEntry, 'toolKind' | 'commandInput'> | undefined,
  project: string,
  title: string,
): string {
  if (tool?.toolKind !== 'execute') return title
  const fields = commandFields(tool.commandInput)
  const cwd = fields && Object.entries(fields).find(([key, v]) => isCommandDirectory(key, v))?.[1]
  const folder = typeof cwd === 'string' ? cwd : project
  return folder ? `${markHidden(maskCommand(folder))} · ${title}` : title
}

/** Put the actual destination first, before the system truncates the chat title. */
export function workRequestTitle(
  draft: Omit<BotWorkRequestEntry, 'id' | 'after'>,
  projectPath: string,
  title: string,
): string {
  const host = draft.workHostName || draft.workHostId
  const folder = draft.workProjectPath || (draft.workHostId ? '' : projectPath)
  const target = folder || t('attention.projectUnknown')
  const name = commandRequestTitle(draft, target, title)
  return [host, draft.toolKind === 'execute' ? name : target + ' · ' + title]
    .filter((part): part is string => Boolean(part))
    .map(markHidden)
    .join(' · ')
}

/** What a Bot's chat notifies of a request of its work session, and the answers it may give. */
export function workRequestNotice(
  draft: Omit<BotWorkRequestEntry, 'id' | 'after'>,
  permission: PendingPermission,
  projectPath: string,
): { body: string; request: AttentionRequest; parts: RequestParts | null } {
  const tool: ToolEntry = {
    kind: 'tool',
    id: permission.requestId,
    title: draft.toolTitle,
    toolKind: draft.toolKind,
    status: 'pending',
    locations: draft.locations,
    content: draft.content ?? [],
    ...(draft.rawInput !== undefined ? { rawInput: draft.rawInput } : {}),
    ...(draft.commandInput !== undefined ? { commandInput: draft.commandInput } : {}),
    permission,
    permissionResult: null,
  }
  const acts =
    !permission.plan &&
    !permission.elicitation &&
    (permission.commandPreview !== undefined ||
      ['execute', 'edit', 'delete', 'move'].includes(draft.toolKind))
  const allowId = allowOnceOption(tool, permission.options, projectPath, {
    requireEditChanges: true,
  })
  const allow = permission.options.find((option) => option.id === allowId)
  const deny = permission.options.find((option) => option.kind === 'reject_once')
  return {
    body: acts
      ? requestText(tool, projectPath, permission.questions)
      : permission.questions?.[0]?.question ||
        permission.commandPreview ||
        maskCommand(displayToolTitle(draft.toolTitle, currentLocale(), draft)) ||
        draft.workSessionTitle,
    parts: acts ? requestParts(tool, projectPath, permission.questions) : null,
    request: {
      id: permission.requestId,
      ...(allow ? { allow: { optionId: allow.id, name: allow.name } } : {}),
      ...(allow && deny ? { deny: { optionId: deny.id, name: deny.name } } : {}),
    },
  }
}

export function workRequestAttention(
  draft: BotWorkRequestEntry,
  title: string,
): [string, string, AttentionRequest, undefined, Parameters<SessionEvents['attention']>[6]] {
  const permission = draft.permission!
  const project = draft.workProjectPath || ''
  const notice = workRequestNotice(draft, permission, project)
  const localized =
    !notice.parts && !permission.questions?.length && draft.toolTitle
      ? displayToolTitle(draft.toolTitle, currentLocale(), draft) || draft.workSessionTitle
      : notice.body
  const meta =
    notice.parts || (draft.toolTitleTemplate && !permission.questions?.length)
      ? {
          ...(notice.parts ? { parts: notice.parts } : {}),
          ...(draft.toolTitleTemplate && !notice.parts && !permission.questions?.length
            ? { bodyTemplate: draft.toolTitleTemplate }
            : {}),
        }
      : undefined
  return [workRequestTitle(draft, project, title), localized, notice.request, undefined, meta]
}

/** Computes added/removed line counts from a tool's diff content for mobile approval cards. */
export function permissionDiffCounts(tool: ToolEntry | undefined): {
  diffAdded?: number
  diffRemoved?: number
} {
  if (!tool) return {}
  let added = 0
  let removed = 0
  let hasDiff = false
  for (const item of tool.content) {
    if (item.type === 'diff') {
      // 结构化 Diff（含多 Hunk 外层空串形态）走 O(H) 精确统计，避免误算出 0 行。
      const structured = diffHunkStats(item)
      if (structured) {
        added += structured.additions
        removed += structured.deletions
      } else {
        const oldLines = item.oldText === null ? 0 : item.oldText.split('\n').length
        const newLines = item.newText.split('\n').length
        if (newLines >= oldLines) added += newLines - oldLines
        else removed += oldLines - newLines
      }
      hasDiff = true
    }
  }
  return hasDiff ? { diffAdded: added, diffRemoved: removed } : {}
}

/** Extracts an integer exit code from a failure message when present (e.g. "exit code 1"). */
export function extractExitCode(message: string | undefined): number | undefined {
  if (!message) return undefined
  const match = /\b(?:exited with(?: code)?|exit code|status)\s+(-?\d{1,4})\b/i.exec(message)
  if (!match) return undefined
  const code = Number.parseInt(match[1]!, 10)
  return Number.isSafeInteger(code) ? code : undefined
}

/** Semantic action kind shown on mobile Live Activity permission headers. */
export function permissionActionKind(
  tool: ToolEntry | undefined,
): 'execute' | 'edit' | 'review' | 'question' {
  if (!tool) return 'review'
  if (tool.question !== undefined) return 'question'
  switch (tool.toolKind) {
    case 'execute':
      return 'execute'
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit'
    default:
      return 'review'
  }
}

/**
 * Builds mobile Live Activity v2 quick options:
 * - Single-select question with 2-3 options: show all options for direct tap;
 * - Single-select question with 4+ options: show 1 recommended/first option plus `total` link;
 * - Multi-question, multi-select, or secret prompts: empty `items` so the client opens the app;
 * - Safe permission with `allow_always`: offer a 3-way layout (Allow once / Deny / Always allow).
 */
export function liveQuickOptions(
  tool: ToolEntry | undefined,
  options: PendingPermission['options'],
  questions: readonly PendingQuestion[] | undefined,
  risky: boolean,
  projectPath: string,
): { actionKind?: 'execute' | 'edit' | 'review' | 'question'; quickOptions?: LiveQuickOptions } {
  if (questions && questions.length > 0) {
    const first = questions[0]!
    const total = first.options.length
    if (questions.length > 1 || first.multiSelect || first.secret || total === 0) {
      return {
        actionKind: 'question',
        quickOptions: {
          target: 'question',
          total,
          questionCount: questions.length,
          multiSelect: first.multiSelect,
          items: [],
        },
      }
    }
    const parsed = first.options.map((opt, idx) => ({
      index: idx,
      ...splitRecommended(opt.label),
    }))
    const chosen =
      parsed.length <= 3 ? parsed : [parsed.find((item) => item.recommended) ?? parsed[0]!]
    return {
      actionKind: 'question',
      quickOptions: {
        target: 'question',
        total,
        questionCount: 1,
        multiSelect: false,
        items: chosen.map((item) => ({
          id: String(item.index),
          label: cutText(item.label, 64),
          style: item.recommended ? 'recommended' : 'normal',
        })),
      },
    }
  }

  const actionKind = permissionActionKind(tool)
  // Safe permission approval: when allowOnceOption approves and allow_always exists, offer 3-way options.
  const allowOnceId = allowOnceOption(tool, options, projectPath)
  if (!risky && allowOnceId) {
    const allowOnce = options.find((o) => o.id === allowOnceId)
    const allowAlways = options.find(
      (o) => o.kind === 'allow_always' && !isSessionGrantOption(o.id) && !isFullAccessMode(o.id),
    )
    const deny =
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always')
    if (allowOnce && allowAlways && deny) {
      return {
        actionKind,
        quickOptions: {
          target: 'permission',
          total: 3,
          questionCount: 1,
          multiSelect: false,
          items: [
            { id: allowOnce.id, label: cutText(allowOnce.name, 48), style: 'allow' },
            { id: deny.id, label: cutText(deny.name, 48), style: 'deny' },
            { id: allowAlways.id, label: cutText(allowAlways.name, 64), style: 'recommended' },
          ],
        },
      }
    }
  }
  return { actionKind }
}

/**
 * The finished turn's entries, newest first: back to its message, or to the end of the turn before
 * for a turn the agent started with no message. Its own end comes first.
 */
function* finishedTurn(thread: ThreadState): Generator<ThreadEntry> {
  let ended = false
  for (let i = thread.order.length - 1; i >= 0; i--) {
    const entry = thread.byId[thread.order[i]!]
    if (!entry) continue
    if (entry.kind === 'user') return
    if (entry.kind === 'turn_end') {
      if (ended) return
      ended = true
      continue
    }
    yield entry
  }
}

/**
 * The finished turn's reply in a line or two, as plain text: its first paragraph past a heading,
 * without the Markdown around words. Null when the turn ended without one.
 */
export function replySummary(thread: ThreadState): string | null {
  for (const entry of finishedTurn(thread)) {
    if (entry.kind !== 'agent' || !entry.markdown.trim()) continue
    const paragraphs = withoutReplyCards(entry.markdown)
      .replace(/```[\s\S]*?(```|$)/g, '')
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .filter((part) => part !== '')
    // A heading names the reply; the paragraph under it says what happened.
    const paragraph =
      paragraphs.find((part) => !/^(?:#{1,6}\s|\|)/.test(part)) ?? paragraphs[0] ?? ''
    const text = plainLine(paragraph)
    return text || null
  }
  return null
}

/** How many files the turn's finished edits changed, each counted once. */
export function changedFiles(thread: ThreadState): number {
  const paths = new Set<string>()
  for (const entry of finishedTurn(thread)) {
    if (entry.kind !== 'tool' || entry.status !== 'completed') continue
    for (const item of entry.content) if (item.type === 'diff') paths.add(item.path)
  }
  return paths.size
}

/** A turn's end as its notification has it: the title here, and what a device writes its own of. */
export function turnEndedNotice(
  session: string,
  stopReason: StopReason,
  reply: string | null,
  {
    changed,
    backgroundTasks,
    soundScenario,
  }: {
    changed: number
    backgroundTasks: number
    soundScenario: NotificationSoundScenario | undefined
  },
) {
  // With work left in the background the session is not done, and every surface shows this title.
  const done = stopReason === 'end_turn' && backgroundTasks === 0
  const counts = {
    ...(changed > 0 ? { changedFiles: changed } : {}),
    ...(backgroundTasks > 0 ? { backgroundTasks } : {}),
  }
  const bodyTemplate =
    changed > 0
      ? template('attention.withChanges', {
          text: reply ?? template(`attention.turnEnd.${stopReason}`),
          count: changed,
        })
      : reply == null
        ? template(`attention.turnEnd.${stopReason}`)
        : undefined
  return {
    title: done ? t('attention.done', { title: session }) : session,
    meta: {
      ...counts,
      ...(soundScenario ? { soundScenario } : {}),
      ...(done ? { titleTemplate: template('attention.done', { title: session }) } : {}),
      ...(bodyTemplate ? { bodyTemplate } : {}),
      parts: clippedParts({
        kind: 'turn-ended',
        session,
        ...(done ? { done } : {}),
        ...(reply === null ? { reason: stopReason } : { reply }),
        ...counts,
      }),
    },
  }
}

/** Resolves the notification sound scenario override for a finished turn, if any. */
export function turnEndedSoundScenario(
  origin: SessionView['origin'],
  startedBy?: string,
): NotificationSoundScenario | undefined {
  if (origin === 'bot_main') return 'bot'
  if (
    origin === 'bot_work' ||
    origin === 'subagent' ||
    origin === 'task' ||
    startedBy !== undefined
  ) {
    return 'subtask'
  }
  return undefined
}

/**
 * Whether a session attention event should be suppressed before emitting `host:attention`.
 * Bot work sessions (`bot_work`) stay silent on `turn-ended` and `error` by default because
 * approvals and final summaries surface in the Bot's main conversation; users can opt in via
 * `notifications.botWork`.
 */
export function shouldSuppressBotWorkAttention(
  kind: 'permission' | 'turn-ended' | 'error',
  isBotWork: boolean,
  notifyBotWork: boolean,
): boolean {
  return isBotWork && (kind === 'turn-ended' || kind === 'error') && !notifyBotWork
}

/**
 * Whether how a session's turn ended stays with the session whose agent started it, which gets
 * the report and answers the user, unless they opted in via `notifications.subSessions`. Requests
 * always notify, as only the user can answer them. A sub-session the user opened is their own, and
 * one a plugin, the CLI or an external MCP client started has no session here to report to.
 */
export function shouldSuppressSubSessionAttention(
  kind: 'permission' | 'turn-ended' | 'error',
  origin: SessionView['origin'] | null,
  startedBy: string | null,
  notifySubSessions: boolean,
): boolean {
  if (kind === 'permission' || notifySubSessions) return false
  if (origin === 'subagent') return true
  return (
    origin === 'user' &&
    startedBy !== null &&
    !isPluginStarter(startedBy) &&
    !isExternalStarter(startedBy)
  )
}

/** Whether the user's settings or active viewing keep this session attention event quiet. */
export function endStaysQuiet(
  kind: 'permission' | 'turn-ended' | 'error',
  sessions: Pick<SessionManager, 'isBotWork' | 'botRefOf' | 'sessionOrigin' | 'sessionInfo'> & {
    showingFocused?: (sessionId: string) => boolean
  },
  sessionId: string,
  settings: Pick<HostSettings, 'botWorkNotifications' | 'subSessionNotifications'>,
  focused?: boolean,
): boolean {
  const info = sessions.sessionInfo(sessionId)
  // Suppress side-chat notifications while the user is actively viewing that side chat.
  if (info?.sideOf && (focused ?? sessions.showingFocused?.(sessionId) === true)) return true
  const isBotWork = sessions.isBotWork(sessionId) || sessions.botRefOf(sessionId)?.role === 'work'
  return (
    shouldSuppressBotWorkAttention(kind, isBotWork, settings.botWorkNotifications === true) ||
    shouldSuppressSubSessionAttention(
      kind,
      sessions.sessionOrigin(sessionId),
      info?.startedBy ?? null,
      settings.subSessionNotifications === true,
    )
  )
}
