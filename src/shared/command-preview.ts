/** Collapses line breaks and repeated whitespace into a clean single-line preview. */
export function singleLineCommandPreview(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Whether a command string contains non-whitespace text worth showing in a full command block. */
export function hasCommandText(command: string | null | undefined): boolean {
  return typeof command === 'string' && command.trim().length > 0
}

/**
 * Whether a settled `ssh_exec` row can expand: allowed whenever command text exists (even with
 * zero node outcomes, such as denied, timed out, cancelled, or empty-output runs) or when node
 * outcomes are present.
 */
export function canExpandSshExecSettled(
  command: string | null | undefined,
  nodeCount: number,
): boolean {
  return hasCommandText(command) || nodeCount > 0
}

// Keep the original input on the approval. Only previews outside the app use this rendering.
const VISIBLE =
  /^(?:PATH|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w*|NODE_OPTIONS|NODE_ENV|PYTHONPATH|HOME|SHELL|LANG|LC_\w*|TERM|TZ|CI|DEBUG)$/
const KEY =
  /(?:sk-|gh[pousr]_|github_pat_|yc[ar]_)[\w-]{12}|(?:AKIA|ASIA)[\dA-Z]{16}|eyJ[\w-]+\.eyJ/i
const KEY_WORD = new RegExp('\\b(?:' + KEY.source + ')', 'i')
const SECRET =
  /(?:Bearer|Basic|--token|--password)\s+|-----BEGIN .*PRIVATE KEY|:\/\/[^/ ]+:[^/ ]+@|[?&](?:sig|sign|signature|code|state|code_challenge|x-(?:amz|goog|oss|cos)-signature|auth_key)=/i
const SENSITIVE =
  /api[_-]?key|secret|token|passw(?:or)?d|pwd|credential|private[_-]?key|access[_-]?key|authorization|cookie|yuyu-session-proof/i
// Match complete parts of option and header names, not prefixes such as "secretariat".
const SENSITIVE_NAME = new RegExp('(?:^|[-_])(?:' + SENSITIVE.source + ')(?=$|[-_])', 'i')
const MASK = '<redacted>'

function visible(name: string, value: string): boolean {
  return (
    VISIBLE.test(name) &&
    !SENSITIVE.test(name) &&
    !SECRET.test(value) &&
    !KEY.test(value) &&
    !(/[:=]/.test(value) && SENSITIVE.test(value))
  )
}

// A quoted or escaped space belongs to the value. An unfinished quote consumes the rest,
// including any line breaks, so clipping the preview cannot expose the start of a secret.
function wordEnd(text: string, start: number): number {
  let quote = ''
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\\' && quote !== "'") i++
    else if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === "'" || ch === '"' || ch === '\u0060') quote = ch
    else if (/[\s;|&]/.test(ch)) return i
  }
  return text.length
}

// JSON, joined argv and nested scripts can lose the boundary after a quoted value.
function hasCredential(text: string): boolean {
  if (
    KEY_WORD.test(text) ||
    /\bcurl\b[^;|&\n]*\s-u\s/.test(text) ||
    /--user(?:=|\s)[^;|&]*:/.test(text)
  )
    return true
  for (const [, option, header] of text.matchAll(/--([\w-]+)|(?:^|[^\w-])(?:-H)?([\w-]+)\s*:/g)) {
    if (SENSITIVE_NAME.test(option ?? header!)) return true
  }
  return false
}

export function maskCommand(text: string, commandInput?: string | null): string {
  if (!/[=:]/.test(text) && !text.includes('--') && !KEY_WORD.test(text)) return text
  if (
    /^\s*\{/.test(text) &&
    (/"env(?:ironment)?(?:[_-]?(?:vars|variables))?"\s*:/i.test(text) ||
      (/"command"\s*:/.test(text) && (/[=@]/.test(text) || hasCredential(text))))
  ) {
    // An expanded approval can be JSON, not shell text. Never treat that environment as argv.
    return MASK
  }
  // A joined argv loses the boundary after a value that contains spaces. Do not expose
  // its trailing words by guessing where a token or assignment ends.
  if (
    commandInput &&
    /"command"\s*:\s*(?:\[|\{\s*"lengths")/.test(commandInput) &&
    (/(?:^|\s)[A-Za-z_]\w*=|:\/\/[^/]*@/i.test(text) || hasCredential(text))
  )
    return MASK
  text = text.replace(/\\\r?\n/g, '')
  let result = ''
  let hideNext = false
  let curl = false
  for (let i = 0; i < text.length;) {
    const end = wordEnd(text, i)
    if (end === i) {
      if (/[\n;|&]/.test(text[i]!)) curl = false
      result += text[i++]
      continue
    }
    const word = text.slice(i, end)
    i = end
    const plain = word.replace(/^['"]|['"]$/g, '')
    const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(plain)
    if (/^(?:.*\/)?curl$/.test(plain)) curl = true
    const flag = /^(--[\w-]+)(=|$)/.exec(plain)
    const header = /(?:^|[^\w-])(?:-H)?([\w-]+)\s*(:|$)/.exec(plain)
    if (hideNext) {
      result += MASK
      hideNext = false
    } else if (assignment && !visible(assignment[1]!, assignment[2]!)) {
      result += assignment[1] + '=' + MASK
    } else if (
      (curl && plain === '-u') ||
      (plain === '--user' && (curl || /^\s+\S*:/.test(text.slice(i))))
    ) {
      hideNext = true
      result += word
    } else if (flag && (SENSITIVE_NAME.test(flag[1]!) || /^--user=.*:/s.test(plain))) {
      hideNext = !flag[2]
      result += flag[1] + (hideNext ? '' : '=' + MASK)
    } else if (
      header &&
      SENSITIVE_NAME.test(header[1]!) &&
      (header[2] || /^\s*:/.test(text.slice(i)))
    ) {
      // Headers may contain multiple words, even without quotes.
      return result + header[1] + ': ' + MASK
    } else if (KEY_WORD.test(plain)) {
      result += MASK
    } else if (/:\/\/[^/:]*:[^/]*@/.test(plain)) {
      result += word.replace(/(:\/\/)[^/:]*:[^/]*@/g, '$1' + MASK + '@')
    } else if (!assignment && (/(?:^|[\s;'"(])[A-Za-z_]\w*=/.test(plain) || hasCredential(plain))) {
      // Do not try to interpret a nested shell script in an argument.
      result += MASK
    } else {
      result += word
    }
  }
  return result
}
