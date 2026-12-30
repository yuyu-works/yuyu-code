// Prepares text sent to external chat apps: internal links (`kettu://` and the app's own scheme)
// cannot be opened there, so Markdown links keep only their title and bare legacy links use the
// app's own scheme. External links (`http`, `https`, `mailto`), fenced code blocks and inline code
// stay untouched.

import { withoutReplyCards } from '@shared/reply-cards'
import { URL_SCHEME } from '@shared/yuyu/brand'

const LEGACY_SCHEME = 'kettu://'
const APP_SCHEME = `${URL_SCHEME}://`
const INTERNAL_SCHEMES: readonly string[] =
  URL_SCHEME === 'kettu' ? [LEGACY_SCHEME] : [LEGACY_SCHEME, APP_SCHEME]

const PRESERVED_URL_RE = /^(?:https?:\/\/|mailto:)[^\s<>()[\]"']+/i
const PRESERVED_DEST_RE = /^(?:https?:\/\/|mailto:)/i

function isSchemeChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    ch === '+' ||
    ch === '.' ||
    ch === '-'
  )
}

function isInternalDestination(dest: string): boolean {
  const lower = dest.toLowerCase()
  return INTERNAL_SCHEMES.some((prefix) => lower.startsWith(prefix))
}

function matchFenceOpen(
  text: string,
  lineStart: number,
): { char: '`' | '~'; count: number; nextLine: number } | null {
  let i = lineStart
  let spaces = 0
  while (i < text.length && text[i] === ' ' && spaces < 3) {
    i++
    spaces++
  }
  const ch = text[i]
  if (ch !== '`' && ch !== '~') return null
  let count = 0
  while (i < text.length && text[i] === ch) {
    i++
    count++
  }
  if (count < 3) return null
  let end = text.indexOf('\n', i)
  if (end === -1) end = text.length
  const info = text.slice(i, end)
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (ch === '`' && info.includes('`')) return null
  return { char: ch, count, nextLine: end < text.length ? end + 1 : end }
}

function findFenceEnd(text: string, from: number, char: '`' | '~', count: number): number {
  let lineStart = from
  while (lineStart < text.length) {
    let end = text.indexOf('\n', lineStart)
    const hasNewline = end !== -1
    if (!hasNewline) end = text.length
    const line = text.slice(lineStart, end).replace(/\r$/, '')
    let i = 0
    while (i < line.length && line[i] === ' ' && i < 3) i++
    let run = 0
    while (i < line.length && line[i] === char) {
      i++
      run++
    }
    if (run >= count) {
      while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
      if (i === line.length) return hasNewline ? end + 1 : end
    }
    lineStart = hasNewline ? end + 1 : end
  }
  return text.length
}

function findInlineCodeEnd(text: string, start: number): number {
  let ticks = 0
  while (start + ticks < text.length && text[start + ticks] === '`') ticks++
  let i = start + ticks
  while (i < text.length) {
    if (text[i] === '`') {
      let run = 0
      while (i + run < text.length && text[i + run] === '`') run++
      if (run === ticks) return i + run
      i += run
    } else {
      i++
    }
  }
  return -1
}

interface ParsedMarkdownLink {
  label: string
  destination: string
  end: number
}

function parseMarkdownLink(text: string, start: number): ParsedMarkdownLink | null {
  let i = start + 1
  let bracketDepth = 0
  let labelEnd = -1
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\' && i + 1 < text.length) {
      i += 2
      continue
    }
    if (ch === '`') {
      const codeEnd = findInlineCodeEnd(text, i)
      if (codeEnd !== -1) {
        i = codeEnd
        continue
      }
      while (i < text.length && text[i] === '`') i++
      continue
    }
    if (ch === '\n' && text[i + 1] === '\n') return null
    if (ch === '[') {
      bracketDepth++
      i++
      continue
    }
    if (ch === ']') {
      if (bracketDepth === 0) {
        labelEnd = i
        break
      }
      bracketDepth--
      i++
      continue
    }
    i++
  }
  if (labelEnd === -1 || text[labelEnd + 1] !== '(') return null

  const label = text.slice(start + 1, labelEnd)
  let pos = labelEnd + 2
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++
  if (pos >= text.length) return null

  let destination: string
  if (text[pos] === '<') {
    pos++
    const destStart = pos
    while (pos < text.length && text[pos] !== '>' && text[pos] !== '\n' && text[pos] !== '<') {
      if (text[pos] === '\\' && pos + 1 < text.length) pos += 2
      else pos++
    }
    if (text[pos] !== '>') return null
    destination = text.slice(destStart, pos)
    pos++
  } else {
    const destStart = pos
    let parenDepth = 0
    while (pos < text.length) {
      const ch = text[pos]!
      if (ch === '\\' && pos + 1 < text.length) {
        pos += 2
        continue
      }
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break
      if (ch === '(') {
        parenDepth++
        pos++
        continue
      }
      if (ch === ')') {
        if (parenDepth === 0) break
        parenDepth--
        pos++
        continue
      }
      pos++
    }
    destination = text.slice(destStart, pos)
  }

  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++
  if (pos < text.length && text[pos] !== ')') {
    const quote = text[pos]!
    if (quote === '"' || quote === "'" || quote === '(') {
      const close = quote === '(' ? ')' : quote
      pos++
      while (pos < text.length && text[pos] !== close) {
        if (text[pos] === '\\' && pos + 1 < text.length) pos += 2
        else if (text[pos] === '\n' && text[pos + 1] === '\n') return null
        else pos++
      }
      if (text[pos] !== close) return null
      pos++
      while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++
    }
  }
  if (text[pos] !== ')') return null
  return { label, destination, end: pos + 1 }
}

/** Restores `\[` and `\]` inside a stripped link's title and rewrites bare legacy links outside code. */
function formatStrippedLabel(label: string): string {
  let out = ''
  let i = 0
  while (i < label.length) {
    const ch = label[i]!
    if (ch === '`') {
      const codeEnd = findInlineCodeEnd(label, i)
      if (codeEnd !== -1) {
        out += label.slice(i, codeEnd)
        i = codeEnd
        continue
      }
      let end = i
      while (end < label.length && label[end] === '`') end++
      out += label.slice(i, end)
      i = end
      continue
    }
    if (ch === '\\' && i + 1 < label.length) {
      const next = label[i + 1]!
      if (next === '[' || next === ']') {
        out += next
      } else {
        out += ch + next
      }
      i += 2
      continue
    }
    const atBoundary = i === 0 || !isSchemeChar(label[i - 1]!)
    if (atBoundary) {
      const preserved = PRESERVED_URL_RE.exec(label.slice(i))
      if (preserved) {
        out += preserved[0]
        i += preserved[0].length
        continue
      }
      if (URL_SCHEME !== 'kettu' && label.startsWith(LEGACY_SCHEME, i)) {
        out += APP_SCHEME
        i += LEGACY_SCHEME.length
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

/**
 * Strips internal Markdown links to their plain title and rewrites bare `kettu://` links to the
 * app's URL scheme, leaving external links (`http`, `https`, `mailto`), fenced code blocks and
 * inline code untouched.
 */
export function stripExternalChannelLinks(text: string): string {
  if (!text) return text
  const lower = text.toLowerCase()
  if (!INTERNAL_SCHEMES.some((prefix) => lower.includes(prefix))) return text

  let out = ''
  let i = 0
  let atLineStart = true

  while (i < text.length) {
    if (atLineStart) {
      const fence = matchFenceOpen(text, i)
      if (fence) {
        const fenceEnd = findFenceEnd(text, fence.nextLine, fence.char, fence.count)
        out += text.slice(i, fenceEnd)
        i = fenceEnd
        atLineStart = true
        continue
      }
    }

    const ch = text[i]!
    if (ch === '\n') {
      out += ch
      i++
      atLineStart = true
      continue
    }
    atLineStart = false

    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1]!
      out += ch + next
      atLineStart = next === '\n'
      i += 2
      continue
    }

    if (ch === '`') {
      const codeEnd = findInlineCodeEnd(text, i)
      if (codeEnd !== -1) {
        out += text.slice(i, codeEnd)
        i = codeEnd
        continue
      }
      let end = i
      while (end < text.length && text[end] === '`') end++
      out += text.slice(i, end)
      i = end
      continue
    }

    if (ch === '[' && !(i > 0 && text[i - 1] === '!')) {
      const parsed = parseMarkdownLink(text, i)
      if (parsed) {
        if (isInternalDestination(parsed.destination)) {
          out += formatStrippedLabel(parsed.label)
          i = parsed.end
          continue
        }
        if (PRESERVED_DEST_RE.test(parsed.destination)) {
          out += text.slice(i, parsed.end)
          i = parsed.end
          continue
        }
      }
    }

    const atBoundary = i === 0 || !isSchemeChar(text[i - 1]!)
    if (atBoundary) {
      const preserved = PRESERVED_URL_RE.exec(text.slice(i))
      if (preserved) {
        out += preserved[0]
        i += preserved[0].length
        continue
      }
      if (URL_SCHEME !== 'kettu' && text.startsWith(LEGACY_SCHEME, i)) {
        out += APP_SCHEME
        i += LEGACY_SCHEME.length
        continue
      }
    }

    out += ch
    i++
  }

  return out
}

/** Converts reply cards, strips internal links and trims, ready for channel length limits. */
export function cleanExternalChannelText(text: string): string {
  return stripExternalChannelLinks(withoutReplyCards(text)).trim()
}
