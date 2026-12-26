import { markHidden } from '@shared/hidden-text'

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
