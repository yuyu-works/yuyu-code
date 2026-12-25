// Masks secrets in text bound for a log file: values Kettu knows, common secret shapes, and the
// home folder, so a log can be shared without leaking keys or the user's name.

export const REDACTED = '<redacted>'

// The shortest value masked by value; anything shorter would mask ordinary words.
const MIN_SECRET_LENGTH = 8
// The end of a text that was cut may hold the start of a secret, which no rule here knows any more.
export const CUT_SECRET_CHARS = 1024

const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g
const AUTH_HEADER =
  /\b((?:(?:proxy-)?authorization|x-goog-api-key|x-api-key|yuyu-session-proof)\b(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?(?:(?:Bearer|Basic)[ \t]+)?)[^\s"'\\,;]+/gi
const HTTP_URL = /\bhttps?:\/\/[^\s"\\<>]+/gi
const SIGNATURE_PARAM =
  /[?&](?:sig|sign|signature|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|x-oss-signature|x-cos-signature|ossaccesskeyid|auth_key)=/i
const PARAM_WITH_PROSE = /^[^=]+=[\x21-\x7e]+([\p{Script=Han}\u3000-\u303f\uff00-\uffef]+)$/u
const API_KEY = /\bsk-[A-Za-z0-9_-]{16,}/g
const GITHUB_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g
const YUYU_TOKEN = /\byc[ar]_[A-Za-z0-9_-]{16,}/g
const AWS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
// Tried only at the first `eyJ` in a run of such characters: where it fails, a later one does too.
const JWT =
  /\beyJ(?<!\beyJ[A-Za-z0-9_-]*?eyJ)[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
const SIGN_IN_PARAM = /([?&](?:code|state|code_challenge)=)[^&\s"'#]+/gi
// The scheme here and the name below have a length limit: without one, a long run of such
// characters is scanned again from every word in it.
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{0,64}:\/\/[^\s:/@"']+:)[^\s@/"']+@/gi
// A name like api_key, token or password, then `=` or `:`. A quoted name is matched with its closing
// quote, as in JSON; in JSON within JSON, backslashes stand before each quote.
const SECRET_NAME =
  /(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|credential|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]{0,64}(\\*["'])?\s*[:=]\s*/gi
const OPENING_QUOTE = /(\\*)(["'])/y
const NEXT_QUOTE = /(?<!\\)(\\*)(["'])/g
// A value without quotes ends before any quote. It never starts an object or array, whose own names
// are checked one by one, so masked JSON still parses.
const BARE_VALUE = /(?:[^\s"'\\&,;{}[\]]|\\+(?![\\"']))+/y
// Values that a secret-like name may carry without being a secret: counts such as inputTokens.
const PLAIN_VALUE = /^(?:\d+(?:\.\d+)?|true|false|null|undefined|none|\*+|<redacted>)$/i

function maskSignedUrl(url: string): string {
  if (!SIGNATURE_PARAM.test(url)) return url
  // Prose can follow a link with no space. Never reveal the path or earlier parameters.
  const last = url.slice(Math.max(url.lastIndexOf('?'), url.lastIndexOf('&')) + 1)
  return REDACTED + (PARAM_WITH_PROSE.exec(last)?.[1] ?? '')
}

// Reports can hold multiple JSON records. Replace a non-string header as a whole, keeping
// the surrounding delimiters and skipping brackets inside quoted strings.
function maskJsonHeaders(text: string): string {
  const header = /"(?:(?:proxy-)?authorization|x-goog-api-key|x-api-key)"\s*:\s*(?=[[{tfn\d-])/gi
  // The closing quote is optional, so that a string cut off is read once, to the end of the text.
  const token = /"(?:[^"\\]|\\.)*"?|[{}[\]]|[^\s"{}[\],]+/g
  let out = ''
  let start = 0
  while (header.exec(text)) {
    out += text.slice(start, header.lastIndex) + JSON.stringify(REDACTED)
    token.lastIndex = header.lastIndex
    let depth = 0
    do {
      const part = token.exec(text)?.[0]
      if (!part) return out
      if (part === '{' || part === '[') depth++
      if (part === '}' || part === ']') depth--
    } while (depth > 0)
    start = token.lastIndex
    header.lastIndex = start
  }
  return out + text.slice(start)
}

/**
 * How many of the `count` backslashes before a quote are its own: none for a string's own quotes, 1
 * in a string within it, then 3 and 7. The others are text, where each is written twice or more.
 */
function quoteEscapes(count: number): number {
  return ((count + 1) & -(count + 1)) - 1
}

/** Where a string that starts at `from` ends: before its closing quote or that of one around it. */
function stringEnd(text: string, from: number, quote: string, escapes: number): number {
  NEXT_QUOTE.lastIndex = from
  for (let next; (next = NEXT_QUOTE.exec(text));) {
    const before = quoteEscapes(next[1]!.length)
    const ends = next[2] === quote ? before <= escapes : quote === "'"
    if (ends) return NEXT_QUOTE.lastIndex - 1 - before
  }
  return text.length
}

/** The start and end of the value at `at`, which are the same when there is none. */
function valueAt(text: string, at: number, quotedName: boolean): [number, number] {
  OPENING_QUOTE.lastIndex = at
  const opening = OPENING_QUOTE.exec(text)
  if (!opening) {
    BARE_VALUE.lastIndex = at
    return [at, BARE_VALUE.test(text) ? BARE_VALUE.lastIndex : at]
  }
  const from = OPENING_QUOTE.lastIndex
  // After a name without quotes, this may be the end of the string the name is in.
  if (!quotedName && /^(?:[\s,;:)\]}]|$)/.test(text.charAt(from))) return [from, from]
  return [from, stringEnd(text, from, opening[2]!, quoteEscapes(opening[1]!.length))]
}

function maskNamedSecrets(text: string): string {
  let out = ''
  let start = 0
  SECRET_NAME.lastIndex = 0
  for (let name; (name = SECRET_NAME.exec(text));) {
    // A name within the last value counts when its own value is after it, as when that one was cut
    // before its closing quote.
    if (SECRET_NAME.lastIndex < start) continue
    const [from, to] = valueAt(text, SECRET_NAME.lastIndex, name[1] !== undefined)
    if (from === to || PLAIN_VALUE.test(text.slice(from, to))) continue
    // Keep the literal documentation syntax `{{secret:key}}` intact while masking real secrets.
    if (name.index >= 2 && text.slice(name.index - 2, to + 2) === '{{secret:key}}') continue
    out += text.slice(start, from) + REDACTED
    start = to
  }
  return out + text.slice(start)
}

/**
 * The secrets that are masked by value: not a blank or short one, which ordinary text holds too,
 * and without the space around one, which whoever uses it may drop.
 */
export function maskableSecrets(values: Iterable<string>): string[] {
  return [...values]
    .map((value) => value.trim())
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
}

/**
 * The secrets as text may hold them: as they are, escaped in JSON and in JSON within JSON, and
 * percent-encoded. The longest come first, so that one within another leaves nothing of it.
 */
function writtenForms(secrets: Iterable<string>): string[] {
  const forms = new Set<string>()
  const escaped = (value: string): string => JSON.stringify(value).slice(1, -1)
  for (const secret of maskableSecrets(secrets)) {
    forms.add(secret)
    if (/^[\w.~-]+$/.test(secret)) continue
    forms.add(escaped(secret)).add(escaped(escaped(secret)))
    if (secret.isWellFormed()) forms.add(encodeURIComponent(secret))
  }
  return [...forms].sort((a, b) => b.length - a.length)
}

/**
 * Masked text cut to `limit` characters. When it was made from a text already cut, `more` is true,
 * and the end, where the start of a secret may be left, is not shown.
 */
export function cutMasked(masked: string, limit: number, more: boolean): string {
  if (!more && masked.length <= limit) return masked
  const kept = more ? Math.min(limit, Math.max(0, masked.length - CUT_SECRET_CHARS)) : limit
  return `${masked.slice(0, kept)}...`
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface Redactor {
  /** Text with every secret masked and the home folder written as `~`. */
  (text: string): string
}

export interface RedactorOptions {
  /** The user's home folder, written as `~`. */
  home?: string
  platform?: NodeJS.Platform
  /** Values to mask wherever they appear, such as tokens Kettu holds. */
  secrets?: () => Iterable<string>
}

export function createRedactor(options: RedactorOptions = {}): Redactor {
  const homes = homePatterns(options.home, options.platform ?? process.platform)
  let known: string[] = []
  let forms: string[] = []
  return (text) => {
    const secrets = [...(options.secrets?.() ?? [])]
    // They seldom change between two lines, and writing out a long one takes longer than a line.
    if (secrets.length !== known.length || secrets.some((secret, i) => secret !== known[i])) {
      known = secrets
      forms = writtenForms(secrets)
    }
    let out = maskJsonHeaders(text)
    for (const form of forms) out = out.replaceAll(form, REDACTED)
    out = out
      .replace(PRIVATE_KEY, REDACTED)
      // Other parameters and the path can carry parts of the grant too.
      .replace(HTTP_URL, maskSignedUrl)
      .replace(AUTH_HEADER, (_, name: string) => `${name}${REDACTED}`)
      .replace(BEARER, (_, scheme: string) => `${scheme} ${REDACTED}`)
      .replace(API_KEY, REDACTED)
      .replace(GITHUB_TOKEN, REDACTED)
      .replace(YUYU_TOKEN, REDACTED)
      .replace(AWS_KEY, REDACTED)
      .replace(JWT, REDACTED)
      .replace(SIGN_IN_PARAM, (_, prefix: string) => `${prefix}${REDACTED}`)
      .replace(URL_PASSWORD, (_, prefix: string) => `${prefix}${REDACTED}@`)
    out = maskNamedSecrets(out)
    for (const home of homes) out = out.replace(home, '~')
    return out
  }
}

/**
 * The home folder as it appears in text: plain, with backslashes escaped as in JSON, and
 * percent-encoded as in a URL or an id built from a path.
 */
function homePatterns(home: string | undefined, platform: NodeJS.Platform): RegExp[] {
  if (!home || home.length < 2) return []
  const trimmed = home.replace(/[\\/]+$/, '')
  const forms = new Set([trimmed, trimmed.replace(/\\/g, '\\\\')])
  if (platform === 'win32') forms.add(trimmed.replace(/\\/g, '/'))
  const flags = platform === 'win32' ? 'gi' : 'g'
  // Only a whole path segment: /Users/ann must not match /Users/anna.
  const plain = [...forms].map(
    (form) => new RegExp(`${escapeRegExp(form)}(?=$|[\\\\/"'\\s:;,)\\]}])`, flags),
  )
  const encoded = new Set([encodeURIComponent(trimmed), encodeURI(trimmed)])
  if (platform === 'win32') encoded.add(encodeURI(trimmed.replace(/\\/g, '/')))
  // A whole segment here ends where an encoded or a plain separator follows.
  const percent = [...encoded]
    .filter((form) => form.includes('%'))
    .map(
      (form) => new RegExp(`${anyHexCase(form)}(?=$|%2[Ff]|%5[Cc]|[\\\\/"'\\s:;,)\\]}&#?])`, flags),
    )
  return [...plain, ...percent]
}

/** A percent-encoded text as a pattern whose escapes match in either case, as `%2f` and `%2F`. */
function anyHexCase(form: string): string {
  return escapeRegExp(form).replace(/%([0-9A-F]{2})/g, (_, hex: string) => {
    const digits = [...hex].map((digit) =>
      /[A-F]/.test(digit) ? `[${digit}${digit.toLowerCase()}]` : digit,
    )
    return `%${digits.join('')}`
  })
}
