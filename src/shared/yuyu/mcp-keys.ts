// Which headers, variables and arguments of an MCP server hold a key: for where a key may go, and
// for what a log or a report shows. Sync leaves keys out of an upload by a rule of its own, in
// `left-out-values.ts`. Older versions read its marks, so it stays as it is when this one learns
// another name.

import {
  isSensitiveFieldName,
  isSensitiveProviderHeader,
  LEFT_OUT,
  looksLikeSecretValue,
  providerUrlSecrets,
  sanitizeStdioArgs,
  sanitizeUrlSecrets,
} from '../left-out-values'

// `NOTES_PAT`, `apiKey` and `--db-password` alike, but not `--compat`. `MAX_TOKENS` is a number.
const KEY_ENDING =
  /(?:(?:key|secret|password|credential|cookie)s?|token|(?:^|[^m])pat|passwd|passphrase|bearer|jwt|[_-](?:pass|pwd))$/i
const AUTH_FLAG = /-auth(?:orization)?$/i
// These take no value, so what follows is an argument of its own.
const SWITCH = /^--?(?:no|not|skip|disable|without|with|use|allow|enable|require)-/i
const ADDRESS_NAME = /(?:url|uri|host|hostname|server|endpoint|domain|origin|addr|address|proxy)$/i

/** Whether a header or a variable is called like a key. */
export const isKeyName = (name: string): boolean =>
  isSensitiveFieldName(name) || KEY_ENDING.test(name)

/** Whether one is called like an address: `HOST`, `PGHOST` and `NOTES_BASE_URL` alike. */
export const isAddressName = (name: string): boolean => ADDRESS_NAME.test(name)

/** Whether a flag takes a key, which its end tells: `--token-file` takes a path. */
const isKeyFlag = (flag: string): boolean =>
  flag === '-k' || (!SWITCH.test(flag) && (KEY_ENDING.test(flag) || AUTH_FLAG.test(flag)))

/** Whether sync takes all that follows a flag for a key. */
const isSyncFlag = (flag: string): boolean => sanitizeStdioArgs([flag, '-']).args[1] === LEFT_OUT

/** Whether a fixed header or variable is a key, by its name or by what it looks like. */
export const isKeyValue = ({ name, value }: { name: string; value: string }): boolean =>
  isKeyName(name) || looksLikeSecretValue(value) || value === LEFT_OUT

const URL_TEXT = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"'`<>\\]+/gi
const URL_USER = /^([^/]*\/\/)([^/?#]*)@/
const HOST =
  /^(?:[^@/]*@)?((?:(?:[a-z\d-]+\.)+[a-z]{2,24}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?)(?:[/?#]|$)/
const CONNECTION =
  /(?:^|[\s;{,"'])(host|hostaddr|hostname|server|data source|address|endpoint)["']?\s*[:=]\s*["']?([^\s;,"'}]+)/gi

/** A text with each URL in it changed, which can be all of the text. */
function changeUrls(text: string, change: (url: string) => string): string {
  const whole = text.trim()
  const isUrl = !/\s/.test(whole) && URL.parse(whole)?.host
  return text.replace(isUrl ? whole : URL_TEXT, (url) => change(url))
}

function urlsIn(text: string): string[] {
  const urls: string[] = []
  changeUrls(text, (url) => {
    urls.push(url)
    return url
  })
  return urls
}

/** The scheme and the host of a URL. Each other part of it can hold a key. */
export function urlHost(text: string): string {
  const url = URL.parse(text)
  // One with several hosts, as of a database, does not parse.
  const start = url?.host ? `${url.protocol}//${url.host}` : text.replace(URL_USER, '$1')
  return start.replace(/^([^/]*\/\/[^/?#;]*)[\s\S]*$/, '$1')
}

/** A text with only the scheme and the host of each URL in it. */
export const withUrlHosts = (text: string): string => changeUrls(text, urlHost)

/** The parts of the URLs in a text that a server's output may repeat and that can be a key. */
export function urlParts(text: string): string[] {
  return urlsIn(text).flatMap((each) => {
    const url = URL.parse(each)
    if (!url) return []
    const rest = url.pathname.split('/')
    url.searchParams.forEach((value) => rest.push(value))
    return [
      ...providerUrlSecrets(each, true),
      // A path has words too, and a key is seldom without a digit.
      ...rest.filter((part) => part.length >= 12 && /\d/.test(part)),
    ]
  })
}

/**
 * What may be told of a key called `name`: the host in its value, such as that of a URL or of a
 * connection string, or all of a value that is called an address.
 */
export function addressIn(name: string, value: string): string | null {
  const text = value.trim()
  if (text === '' || text === LEFT_OUT || looksLikeSecretValue(text)) return null
  const urls = urlsIn(text).map(urlHost)
  if (urls.length > 0) return urls.join(' ')
  const named = Array.from(text.matchAll(CONNECTION), ([, part, host]) => `${part}=${host}`)
  if (named.length > 0) return named.join(' ')
  if (isAddressName(name)) return text.replace(/^[^@/]*@/, '')
  // A password can be two words with a dot between them.
  if (KEY_ENDING.test(name) || /^-k$|auth(?:orization)?$/i.test(name)) return null
  const hosts = text.split(/[\s,;]+/).map((each) => HOST.exec(each)?.[1])
  return hosts.every((host) => host !== undefined) ? hosts.join(' ') : null
}

const REFERENCES = /\$\{[a-zA-Z_][a-zA-Z_0-9]*\}/g
const SCHEME = /^(?:bearer|basic|token)\s+/i

/** A key without the word that a header has before it, which is no part of it. */
const withoutScheme = (value: string): string => value.trim().replace(SCHEME, '')

/** Whether a value only names variables, which the command fills in by itself. */
const isReference = (value: string): boolean =>
  value.includes('${') && `${value.replace(REFERENCES, '')} `.replace(SCHEME, '').trim() === ''

/** A key that a server holds itself. */
export interface FixedKey {
  /** The header, variable, argument or parameter that holds it. */
  name: string
  value: string
  /** Whether its user may read it, since only its being a header tells that it can be a key. */
  isPlain?: boolean
}

/** What a URL holds of keys: its user with the password, and its parameters for keys. */
export function urlKeys(text: string): FixedKey[] {
  const user = URL_USER.exec(text)?.[2] ?? ''
  // Without a password, only a long name can be a token.
  const isUserKey = user.includes(':') || user.length > 15
  const keys = isUserKey ? [{ name: 'user:password', value: user }] : []
  const kept = URL.parse(sanitizeUrlSecrets(text).url)?.searchParams
  URL.parse(text)?.searchParams.forEach((value, name) => {
    const isKey = !kept?.has(name) || isKeyName(name)
    if (isKey && value !== '') keys.push({ name: `?${name}`, value })
  })
  return keys.filter(({ value }) => !value.includes('${'))
}

// A name with its value or a flag with its own, in a shell's script or an object of settings. What
// follows the name is only looked at, since it can be another name.
const NAMED =
  /(?<![\w.-])([\w.-]+)\\*["']?\s*[:=]\s*(?!\/\/)(?=(\\{0,9}(["']))(.*?)\\{0,9}\3|((?:(?:bearer|basic|token)\s+)?[^\s"',;&|(){}\\]+))/gi
const FLAGGED = /(?<!\S)(--?[a-z][\w-]*)\s+(?=(\\{0,9}(["']))(.*?)\\{0,9}\3|([^\s"'-][^\s"']*))/gi

/** The keys that a longer text names, and where each starts. */
function namedKeys(text: string): { key: string; at: number }[] {
  // A word alone, such as an image with its tag, names nothing.
  if (!/[\s"'`{;&?#]/.test(text)) return []
  const found = [NAMED, FLAGGED].flatMap((re) =>
    Array.from(text.matchAll(re), (match) => {
      const [before, name = '', open = '', , quoted, word = ''] = match
      const at = match.index + before.length + open.length
      return { name, isKey: (re === NAMED ? isKeyName : isKeyFlag)(name), key: quoted ?? word, at }
    }),
  )
  return found
    .filter(({ isKey, key }) => isKey && key !== '' && key !== LEFT_OUT)
    .filter(({ name, key }) => !withoutScheme(key).startsWith('$') && !addressIn(name, key))
    .sort((a, b) => a.at - b.at)
}

/** The keys in a value: those in its URLs, or else all of it if `isKey` and those of its script. */
export function keysIn(value: string, isKey: boolean): string[] {
  if (value === '' || value === LEFT_OUT) return []
  if (isKey && value.includes('${')) return [value]
  const inUrls = urlsIn(value).flatMap((url) => urlKeys(url).map((key) => key.value))
  if (isKey) return inUrls.length > 0 ? inUrls : [withoutScheme(value)]
  return [...new Set([...inUrls, ...namedKeys(value).map(({ key }) => withoutScheme(key))])]
}

/** The keys in a header, which counts as one under any name but a public one. */
export function headerKeys(value: string, isKey: boolean): Omit<FixedKey, 'name'>[] {
  const isPlain = !value.includes('${') && keysIn(value, isKey).length === 0
  return keysIn(value, true).map((key) => ({ value: key, ...(isPlain ? { isPlain } : {}) }))
}

/** A text without the keys in its URLs, and with a mark in place of each other key in it. */
export function withoutKeysIn(text: string): string {
  const clean = changeUrls(text, (url) => {
    const { url: kept, stripped } = sanitizeUrlSecrets(url)
    return stripped ? kept + URL.parse(url)!.hash : url.replace(URL_USER, '$1')
  })
  let out = ''
  let end = 0
  for (const { key, at } of namedKeys(clean)) {
    if (at < end) continue
    out += clean.slice(end, at) + LEFT_OUT
    end = at + key.length
  }
  return out + clean.slice(end)
}

/** A value among a command's arguments, such as that of `--url=` or of the header after `-H`. */
export interface ArgValue {
  kind: 'header' | 'variable' | 'flag' | 'word'
  /** The header, variable or flag it is for, and the flag before a header or variable. */
  name: string
  flag: string
  /** What stands before it in its argument. */
  lead: string
  value: string
  /** Whether all of it is a key. */
  isKey: boolean
}

const FLAG = /^(--?[a-zA-Z][\w.-]*)(?:=([\s\S]*))?$/
// A key can start with a dash too, and end with one or two `=`.
const PLAIN_FLAG = /^(?:-[a-zA-Z]|--[a-z][a-z\d]*(?:-[a-z\d]+)*)(?:=[\s\S]*)?$/
const JOINED = /^(-H(?=[^\s:=]+:)|-e(?=\w+=(?!=?$)))([\s\S]+)$/
const TAKES_HEADER = /^(?:-H|--(?:[a-z]+-)*headers?)$/
const TAKES_VARIABLE = /^(?:-e|--(?:[a-z]+-)*env)$/
// Neither a URL nor a host with its port.
const HEADER = /^([!#$%&'*+.^_`|~\w-]+)(\s*:\s*)(?!\/\/|\d{1,5}(?:\/|$))([\s\S]*)$/
const VARIABLE = /^([\w.-]+)=([\s\S]*)$/
const SCRIPT = /["'`;\n]/

/** Whether a value is a word alone. A script or a list of settings goes on after its first one. */
const isWord = (value: string): boolean => !/[\s"'`;&|]/.test(withoutScheme(value))

function readValue(flag: string, lead: string, text: string): ArgValue {
  const as = (kind: ArgValue['kind'], name: string, before: string, value: string): ArgValue => {
    const isNamed = kind === 'flag' ? isKeyFlag(name) : isKeyName(name)
    const isKey = !isReference(value) && (isNamed || isKeyValue({ name: '', value }))
    return { kind, name, flag, lead: before, value, isKey }
  }
  const [takesHeader, takesVariable] = [TAKES_HEADER, TAKES_VARIABLE].map((re) => re.test(flag))
  const named = (re: RegExp): readonly string[] => {
    const match = re.exec(text) ?? []
    return looksLikeSecretValue(match[1] ?? '') ? [] : match
  }
  const [, header = '', colon = '', headerValue = ''] = named(HEADER)
  const isOwn = !isKeyFlag(flag) && isKeyName(header) && isWord(headerValue)
  if (header && (takesHeader ? !text.includes('\n') : isOwn)) {
    return as('header', header, lead + header + colon, headerValue)
  }
  if (takesHeader) return as('header', '', lead, text)
  const [, variable, value = ''] = isKeyFlag(flag) ? [] : named(VARIABLE)
  if (variable && (takesVariable ? !SCRIPT.test(value) : isWord(value))) {
    return as('variable', variable, `${lead}${variable}=`, value)
  }
  if (variable && takesVariable) return as('variable', '', lead, text)
  return as(flag ? 'flag' : 'word', flag, lead, text)
}

/** An argument by itself if it can be a flag, or else as what the flag before it takes. */
function readArg(flag: string, arg: string): ArgValue {
  const [, joined, rest] = JOINED.exec(arg) ?? []
  if (joined) return readValue(joined, joined, rest!)
  const [, name, own] = FLAG.exec(arg) ?? []
  if (name && (PLAIN_FLAG.test(arg) || isKeyFlag(name) || !isKeyFlag(flag))) {
    return own === undefined ? readValue('', '', arg) : readValue(name, `${name}=`, own)
  }
  return readValue(flag, '', arg)
}

/** Each argument of a command, read as a flag, a header, a variable or a word. */
export function argValues(args: readonly string[]): ArgValue[] {
  let before = ''
  return args.map((arg) => {
    const flag = before
    before = ''
    const read = readArg(flag, arg)
    if (read.flag === '' && FLAG.test(arg)) before = arg
    // All that sync leaves out is a key, whatever it looks like, unless it holds one by itself.
    return isSyncFlag(flag) && !(read.isKey && read.value) ? readValue(flag, '', arg) : read
  })
}

/**
 * The keys among a command's arguments, each by the flag, header or variable it belongs to or else
 * by its place. As for a remote server, a header counts under any name but a public one.
 */
export function argKeys(args: readonly string[]): FixedKey[] {
  const names = new Set<string>()
  return argValues(args).flatMap(({ kind, name, flag, value, isKey }, index) => {
    const isHeader = kind === 'header' && name !== '' && isSensitiveProviderHeader(name, value)
    const takes = TAKES_HEADER.test(flag) || TAKES_VARIABLE.test(flag)
    const at = `args[${index}]`
    const own = kind === 'flag' && isKeyFlag(name) ? name : takes && name ? `${flag} ${name}` : at
    const keys =
      isHeader && !isReference(value)
        ? headerKeys(value, isKey)
        : keysIn(value, isKey).map((key) => ({ value: key }))
    return keys.map((key) => {
      let unique = names.has(own) ? at : own
      for (let n = 2; names.has(unique); n++) unique = `${at} ${n}`
      names.add(unique)
      return { name: unique, ...key }
    })
  })
}
