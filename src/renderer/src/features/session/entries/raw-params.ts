// Shared rule for when a permission card must display full rawInput parameters.

import { commandOf, filesOf } from '@shared/asked-text'
import { parseHookFailureEntry } from '@shared/hook-failure'
import { isMcpToolDisplay, parseJsonToolInput } from '@shared/mcp-call'
import { parseApprovalPatch } from '@shared/patch-text'
import type { ToolContent, ToolKind } from '@shared/thread'
import { hostPath } from '@renderer/lib/host-paths'

const FILE_TOOL_KINDS = new Set<ToolKind>(['read', 'search', 'edit', 'delete', 'move'])
const FILE_CHANGE_KINDS = new Set<ToolKind>(['edit', 'delete', 'move'])

// Must stay aligned with iOS AskedSubject.hasUnlistedFilePaths / hasUnshownInput.
const FILE_PATH_ONLY_KEYS = new Set([
  'file_path',
  'path',
  'notebook_path',
  'filepath',
  'notebookpath',
  'absolute_path',
  'absolutepath',
  'target_file',
  'targetfile',
  'target_path',
  'targetpath',
  'filename',
  'file_name',
])

const FILE_PATH_LIST_KEYS = new Set(['paths', 'files', 'file_paths', 'filepaths'])

const BODY_FIELD =
  /^(?:(?:old|new)_?(?:str(?:ing)?|source|text|content)|(?:target|replacement|code)_?content|file_?text|text|content)$/i
const DESCRIPTION_FIELD = /^(?:description|instruction|explanation|reason|title|summary|message)$/i
const PATH_FIELD =
  /path|file|dir|folder|target|dest|source|src|uri|url|root|cwd|location|^(?:from|to)$/i

/** Whether `filePath` lies inside `projectPath` (false for scratch sessions or outside paths). */
export function isPathInsideProject(
  filePath: string,
  projectPath: string,
  scratch: boolean,
): boolean {
  if (scratch) return false
  const root = hostPath(projectPath).replace(/[\\/]+$/, '')
  if (!root) return false
  const norm = hostPath(filePath)
  if (norm === root) return true
  if (!norm.startsWith(`${root}/`) && !norm.startsWith(`${root}\\`)) return false
  const rel = norm.slice(root.length + 1)
  return !rel.split(/[\\/]/).includes('..')
}

function looksLikeFile(value: string): boolean {
  return /[/\\]/.test(value) || /[^\s.]\.[^\s.]+$/.test(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unprivate(path: string): string {
  return path.startsWith('/private/') ? path.slice(8) : path
}

function isWindowsPath(path: string): boolean {
  const trimmed = hostPath(path).trim()
  if (/^[a-zA-Z]:(?:$|[/\\])/.test(trimmed)) return true
  return trimmed.startsWith('\\\\') || trimmed.includes('\\')
}

function normalizePath(path: string, windows = false, preserveCase = false): string {
  let value = unprivate(hostPath(path).trim())
  if (windows) value = value.replace(/\\/g, '/')
  while (value.startsWith('./')) value = value.slice(2)
  while (value.length > 1 && value.endsWith('/')) {
    if (windows && value.length === 3 && value[1] === ':') break
    value = value.slice(0, -1)
  }
  return windows && !preserveCase ? value.toLowerCase() : value
}

function relativeToFolder(
  path: string,
  folder: string | undefined,
  windows = false,
  preserveCase = false,
): string | null {
  const normFolder = folder ? normalizePath(folder, windows, preserveCase) : ''
  if (!normFolder) return null
  const prefix = normFolder.endsWith('/') ? normFolder : `${normFolder}/`
  const normFile = normalizePath(path, windows, preserveCase)
  return normFile.startsWith(prefix) ? normFile.slice(prefix.length) : null
}

function matchesSingleKnownFilePath(
  candidate: string,
  knownPaths: readonly string[],
  projectPath?: string,
  preserveCase = false,
): boolean {
  const windows =
    (projectPath ? isWindowsPath(projectPath) : false) ||
    knownPaths.some((path) => isWindowsPath(path))
  const known = new Set<string>()
  for (const path of knownPaths) {
    if (!path) continue
    known.add(normalizePath(path, windows, preserveCase))
    const rel = relativeToFolder(path, projectPath, windows, preserveCase)
    if (rel) known.add(rel)
  }
  const normalizedCandidate = normalizePath(candidate, windows, preserveCase)
  if (known.has(normalizedCandidate)) return true
  const relCandidate = relativeToFolder(candidate, projectPath, windows, preserveCase)
  if (relCandidate && known.has(relCandidate)) return true
  return false
}

/**
 * Whether `rawInput` says anything the card's listed file paths do not: another path, or any field
 * that is not a path at all (booleans, numbers, empty strings included; `null` excluded).
 */
export function hasUnshownInput(
  rawInput: string | null | undefined,
  knownPaths: readonly string[],
  projectPath?: string,
  preserveCase = false,
): boolean {
  const trimmed = rawInput?.trim()
  if (!trimmed) return false
  const listed = (path: string) =>
    matchesSingleKnownFilePath(path, knownPaths, projectPath, preserveCase)
  let decoded: unknown
  try {
    decoded = JSON.parse(trimmed)
  } catch {
    return !listed(trimmed)
  }
  if (typeof decoded === 'string') return !listed(decoded)
  if (!isPlainObject(decoded)) return true
  const entries = Object.entries(decoded)
  if (entries.length === 0) return true
  return entries.some(([key, value]) => {
    if (value === null) return false
    const lower = key.toLowerCase()
    if (
      typeof value === 'string' &&
      (FILE_PATH_ONLY_KEYS.has(lower) || FILE_PATH_LIST_KEYS.has(lower))
    ) {
      return !listed(value)
    }
    if (Array.isArray(value) && FILE_PATH_LIST_KEYS.has(lower)) {
      return value.length === 0 || value.some((item) => typeof item !== 'string' || !listed(item))
    }
    return true
  })
}

/** Whether `rawInput` names, at any depth, a file path not already listed on the card. */
export function hasUnlistedFilePaths(
  rawInput: string | null | undefined,
  knownPaths: readonly string[],
  projectPath?: string,
  preserveCase = false,
  content: readonly ToolContent[] = [],
): boolean {
  const trimmed = rawInput?.trim()
  if (!trimmed) return false
  const listed = (path: string) =>
    matchesSingleKnownFilePath(path, knownPaths, projectPath, preserveCase)
  const shownBody = (value: string) => {
    const text = value.replace(/\r\n?/g, '\n')
    return content.some(
      (part) =>
        part.type === 'diff' &&
        (part.hunks ?? [part]).some(
          (hunk) => hunk.oldText?.includes(text) || hunk.newText.includes(text),
        ),
    )
  }
  const unseen = (value: string, field: string): boolean => {
    const text = value.trim()
    if (!text) return false
    if (FILE_PATH_ONLY_KEYS.has(field) || FILE_PATH_LIST_KEYS.has(field)) {
      return text.split(/[\r\n]+/).some((line) => line.trim() !== '' && !listed(line))
    }
    if (listed(text)) return false
    const patch = parseApprovalPatch(value)
    if (patch) {
      return patch.status !== 'paths' || patch.paths.some((path) => !listed(path))
    }
    if (BODY_FIELD.test(field)) return !shownBody(value)
    if (DESCRIPTION_FIELD.test(field)) return false
    return field === '' || (!/[\r\n]/.test(text) && (PATH_FIELD.test(field) || looksLikeFile(text)))
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(trimmed)
  } catch {
    return unseen(trimmed, '')
  }
  // Visit JSON iteratively so deeply nested edits cannot exhaust the call stack.
  const pending = [{ value: decoded, field: '' }]
  const visited = new Set<object>()
  while (pending.length) {
    const { value, field } = pending.pop()!
    if (typeof value === 'string') {
      if (unseen(value, field)) return true
      continue
    }
    if (!value || typeof value !== 'object' || visited.has(value)) continue
    visited.add(value)
    if (Array.isArray(value)) {
      // A changes map has filenames as keys. Its array form holds paths or records.
      for (const item of value)
        pending.push({ value: item, field: field === 'changes' ? '' : field })
    } else {
      // Antigravity pairs Target and Replacement as text inside the file named Path.
      const replacement =
        'Path' in value &&
        typeof value.Path === 'string' &&
        'Target' in value &&
        'Replacement' in value
      for (const [key, item] of Object.entries(value)) {
        if ((looksLikeFile(key) || field === 'changes') && !listed(key)) return true
        const body = replacement && (key === 'Target' || key === 'Replacement')
        pending.push({ value: item, field: body ? 'content' : key.toLowerCase() })
      }
    }
  }
  return false
}

/** True when an execute request carries a plain shell command rather than MCP or JSON arguments. */
export function isRealCommandInput(request: {
  toolKind: ToolKind
  title: string
  rawInput?: string | null
  content?: readonly ToolContent[]
}): boolean {
  if (request.toolKind !== 'execute') return false
  const raw = commandOf(request.rawInput)
  if (raw === null) return false
  if (isMcpToolDisplay({ title: request.title, rawInput: raw })) return false
  if (parseJsonToolInput(raw) !== null) return false
  return (
    parseHookFailureEntry({
      toolKind: request.toolKind,
      title: request.title,
      rawInput: raw,
      ...(request.content ? { content: [...request.content] } : {}),
    }) === null
  )
}

export interface RawParamsRequest {
  toolKind: ToolKind
  title: string
  rawInput?: string | null
  locations?: readonly { path: string; line?: number }[]
  content?: readonly ToolContent[]
  projectPath?: string
  /** True when the card already renders `rawInput` in full as a command. */
  commandShown?: boolean
}

/** Returns `rawInput` when the card must render it in full before allowing; otherwise null. */
export function unshownRawParams(request: RawParamsRequest): string | null {
  const raw = commandOf(request.rawInput)
  if (raw === null) return null

  const mcp = isMcpToolDisplay({ title: request.title, rawInput: raw })
  const isRealCommand = isRealCommandInput(request)

  if (request.commandShown && isRealCommand) return null
  if (raw.endsWith('\n\u2026')) return raw
  if (mcp || request.toolKind === 'fetch' || request.toolKind === 'other') return raw
  if (request.toolKind === 'execute') return raw

  if (FILE_TOOL_KINDS.has(request.toolKind)) {
    const listed = filesOf({
      locations: [...(request.locations ?? [])],
      content: request.content ? [...request.content] : [],
    })
    if (listed.length === 0) return raw
    if (FILE_CHANGE_KINDS.has(request.toolKind)) {
      const hasDiff = (request.content ?? []).some((part) => part.type === 'diff')
      const distinctRawListed = new Set(listed.map((path) => path.trim()).filter(Boolean))
      const isMove = request.toolKind === 'move'
      if (isMove && distinctRawListed.size > 1) return raw
      if (
        hasDiff
          ? hasUnlistedFilePaths(raw, listed, request.projectPath, true, request.content)
          : hasUnshownInput(raw, listed, request.projectPath, isMove)
      ) {
        return raw
      }
      return null
    }
    if (hasUnlistedFilePaths(raw, listed, request.projectPath)) return raw
    return null
  }

  return raw
}
