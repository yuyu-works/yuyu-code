import { markHidden } from '@shared/hidden-text'
import type { ToolContent, ToolEntry } from '@shared/thread'

const HOST_RAW_INPUT_LIMIT = 64 * 1024
const HOST_CUT_INPUT_SUFFIX = '\n\u2026'

/** True when the host clipped card text with a trailing ellipsis line regardless of item length. */
export function isHostClippedText(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.endsWith(HOST_CUT_INPUT_SUFFIX)
}

/** True when the host truncated a tool's rawInput at its 64 KiB cap with a trailing ellipsis line. */
export function isHostTruncatedInput(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.length > HOST_RAW_INPUT_LIMIT && isHostClippedText(text)
}

// A natural ellipsis is indistinguishable from a legacy cut only at the host's limit.
function legacyCut(text: string | null | undefined): boolean {
  return (
    text?.length === HOST_RAW_INPUT_LIMIT + HOST_CUT_INPUT_SUFFIX.length && isHostClippedText(text)
  )
}

export function clippedApprovalDetails(entry: ToolEntry): boolean {
  const marked = entry.permission?.clippedDetails
  if (marked !== undefined) return marked.length > 0
  return (
    entry.content.some(clippedApprovalContent) || entry.locations.some((loc) => legacyCut(loc.path))
  )
}

// Plain Markdown can carry a script, a patch, or an older host's access list.
// Only explicitly descriptive fields are safe to treat as notes.
function clippedApprovalContent(item: ToolContent): boolean {
  switch (item.type) {
    case 'markdown':
      return (
        legacyCut(item.markdown) ||
        Boolean(
          item.permissionLines?.some((line) =>
            Object.values(line.params ?? {}).some(
              (value) => typeof value === 'string' && legacyCut(value),
            ),
          ),
        )
      )
    case 'diff':
      return (
        legacyCut(item.path) ||
        legacyCut(item.oldText) ||
        legacyCut(item.newText) ||
        Boolean(item.hunks?.some((hunk) => legacyCut(hunk.oldText) || legacyCut(hunk.newText)))
      )
    case 'ref':
      return item.ref.kind === 'link' && legacyCut(item.ref.uri)
  }
}

const MAX_PLAIN_INDENT = 80

function markHiddenMultilineLine(line: string): string {
  const indent = /^[ \t]+/.exec(line)?.[0]
  if (indent && indent.length <= MAX_PLAIN_INDENT) {
    return `${indent}${markHidden(line.slice(indent.length))}`
  }
  return markHidden(line)
}

/**
 * Marks hidden, lone CR, bidi-reordering, and hiding blank runs on every line while preserving
 * ordinary LF/CRLF line breaks and normal leading indentation (up to 80 ASCII spaces/tabs).
 */
export function markHiddenLines(text: string): string {
  return text.replace(/\r\n/g, '\n').split('\n').map(markHiddenMultilineLine).join('\n')
}

/** True when any single-line value contains hidden, line-break, bidi, or long-blank characters. */
export function hasMarkedHidden(...values: readonly (string | null | undefined)[]): boolean {
  return values.some((value) => typeof value === 'string' && markHidden(value) !== value)
}

/** True when any multiline value contains hidden, lone CR, bidi, or hiding blank characters. */
export function hasMarkedHiddenLines(...values: readonly (string | null | undefined)[]): boolean {
  return values.some((value) => {
    if (typeof value !== 'string') return false
    const normalized = value.replace(/\r\n/g, '\n')
    return markHiddenLines(normalized) !== normalized
  })
}
