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
const AUTH_FLAG = /-auth(?:orization)?(?:-headers?)?$/i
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

/**
 * Whether a fixed header or variable is a key, by its name or by what it looks like. `op run` puts
 * one in the place of `op://`.
 */
export const isKeyValue = ({ name, value }: { name: string; value: string }): boolean =>
  isKeyName(name) || looksLikeSecretValue(value) || value === LEFT_OUT || value.startsWith('op://')

const URL_TEXT = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"'`<>\\]+/gi
// A web address can have one slash after its scheme or none, and a backslash for each.
const URL_USER = /^([^:\\/?#]*:[\\/]*)([^/?#]*)@/
const URL_START = /^[^:\\/?#]*:[\\/]*[^\\/?#]*/
const URL_PARAM = /[?&]([^=&#?]*=([^&#]+))/g
const WEB_URL = /^(?:https?|wss?):/i
// Another one in its path or its parameters. A proxy can take two slashes there as one.
const INNER_HOST = /(?<![a-z\d+.-])(?:[a-z\d+.-]+:\/{2,}|(?:https?|wss?):[\\/]+)[^\s\\/?#&"'<>]+/gi
// A name or a number, with a port.
const HOST_TEXT = String.raw`(?:(?:[\p{L}\d_-]+\.)+(?:\p{L}{2,24}|xn--[a-z\d-]+)\.?|localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:.]+\])(?::\d+)?`
const HOST = new RegExp(`^(?:[^@/]*@)?(${HOST_TEXT})(?:[/?#]|$)`, 'iu')
const HOST_OF_USER = new RegExp(`@/{0,2}(${HOST_TEXT})(?![\\p{L}\\d_-])`, 'giu')
// All that a host with its port can have.
const ADDRESS = /^[\p{L}\d_.:[\]-]+$/u
// A setting that is called an address, in a connection string or in an object.
const CONNECTION =
  /(?:^|[\s;{(,"'?&])([\w.-]*(?:host(?:addr|name)?|server(?:name)?|addr(?:ess)?|endpoint|proxy|domain|origin|ur[il])|data ?source)\\*["']?\s*([:=]\s*\\*["']?)([^\s;,"'}()&\\]+)/gi
// As MySQL's driver for Go takes it: `me:key@tcp(one.example:3306)/notes`.
const DIALED = /@\w*\(([\w.:[\]/-]+)\)\//g

/** A text with each URL in it changed, which can be all of the text. */
function changeUrls(text: string, change: (url: string, at: number) => string): string {
  const whole = text.trim()
  const isUrl = !/\s/.test(whole) && URL.parse(whole)?.host
  return text.replace(isUrl ? whole : URL_TEXT, (url: string, at: number) => change(url, at))
}

function urlsIn(text: string): { url: string; at: number }[] {
  const urls: { url: string; at: number }[] = []
  changeUrls(text, (url, at) => {
    urls.push({ url, at })
    return url
  })
  return urls
}

/** A part of a URL without its escapes. */
const unescaped = (part: string): string =>
  part.replace(/(?:%[\da-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes)
    } catch {
      return escapes.replace(/%([2-7][\da-f])/gi, (_, code: string) =>
        String.fromCharCode(parseInt(code, 16)),
      )
    }
  })

/** The same for one that is escaped more than once, as an address in another one can be. */
function bare(part: string): string {
  let text = part
  for (let next = unescaped(text); next !== text; next = unescaped(text)) text = next
  return text
}

/** The scheme and the host of a URL. Each other part of it can hold a key. */
export function urlHost(text: string): string {
  const url = URL.parse(text)
  // One with several hosts, as of a database, does not parse.
  const start = url?.host ? `${url.protocol}//${url.host}` : text.replace(URL_USER, '$1')
  return start.replace(/^([^/]*\/\/[^/?#;]*)[\s\S]*$/, '$1')
}

/** The scheme and the host of each URL in the path and the parameters of another one. */
export function innerHosts(text: string): string[] {
  const { pathname = '', search = '' } = URL.parse(text) ?? {}
  return Array.from(bare(pathname + search).matchAll(INNER_HOST), ([url]) => urlHost(url))
}

/** The URL in a part of another one, up to the end of that part. */
function innerUrl(part: string): string | null {
  const text = bare(part)
  const at = text.search(INNER_HOST)
  return at < 0 ? null : text.slice(at)
}

const hostsOfUsers = (text: string): string[] =>
  Array.from(text.matchAll(HOST_OF_USER), ([, host]) => host!)

/** A word of an address without what follows its `:`, unless that is a port or a host. */
const withoutPassword = (word: string): string =>
  word.replace(
    /^(?!(?:tcp|np|lpc|admin|unix):)([^:]*):([^:]*)$/i,
    (all, user: string, rest: string) => (/^\d+$/.test(rest) || HOST.test(rest) ? all : user),
  )

/** The hosts of an address without its user, its path and its settings, which can be keys. */
function bareAddress(text: string): string | null {
  if (URL.parse(text)?.host) return urlHost(text)
  const start = /^(?:[^/?#]*@)?([^/?#]*)/.exec(text)?.[1] ?? ''
  const words = start.split(/[\s,;]+/).map(withoutPassword)
  const hosts = new Set([...words, ...hostsOfUsers(text)])
  return [...hosts].filter((host) => ADDRESS.test(host)).join(' ') || null
}

/** A text with only the scheme and the host of each URL in it. */
export const withUrlHosts = (text: string): string => changeUrls(text, urlHost)

/** Whether a part of a URL can be a key. A path has words too, and a key is seldom without a digit. */
const isLong = (part: string): boolean => part.length >= 12 && /\d/.test(part)

/** The parts of the URLs in a text that a server's output may repeat and that can be a key. */
export function urlParts(text: string): string[] {
  return urlsIn(text).flatMap(({ url }) => [
    ...providerUrlSecrets(url, true),
    ...urlKeys(url).map(({ value }) => value),
    ...urlPieces(url).flatMap(({ raw, value }) => [raw, value].filter(isLong)),
  ])
}

/**
 * The address that a key called `name` says it has: the host of a URL or of a connection string, or
 * what an address has before its path.
 */
export function namedAddress(name: string, value: string): string | null {
  const text = value.trim()
  if (text === '' || text === LEFT_OUT || looksLikeSecretValue(text)) return null
  // A database takes one from the parameters of its URL as well, before the host of the URL.
  const named = [
    ...urlsIn(text).flatMap(({ url }) => [urlHost(url), ...innerHosts(url)]),
    ...Array.from(text.matchAll(CONNECTION)).flatMap(([, part, gap, value = '']) => {
      // `server:word` can be a user with a password.
      const host = gap === ':' && !HOST.test(value) ? null : bareAddress(value)
      return host === null ? [] : [`${part}=${host}`]
    }),
    ...Array.from(text.matchAll(DIALED), ([, host]) => host!),
  ]
  if (named.length > 0) return named.join(' ')
  return isAddressName(name) ? bareAddress(text) : null
}

/** The same, or else what looks like one. Such a text can be a key as well. */
export function addressIn(name: string, value: string): string | null {
  const text = value.trim()
  const address = namedAddress(name, text)
  if (address !== null || isAddressName(name) || looksLikeSecretValue(text)) return address
  // A password can be two words with a dot between them.
  if (KEY_ENDING.test(name) || /auth(?:orization)?$/i.test(name)) return null
  return hostsIn(text) ?? (hostsOfUsers(text).join(' ') || null)
}

/** The hosts in a text that has nothing else but settings: `one.example:6379,password=a`. */
function hostsIn(text: string): string | null {
  const parts = text.split(/[\s,;]+/)
  const hosts = parts.flatMap((part) => HOST.exec(part)?.[1] ?? [])
  const isAll = parts.every((part) => HOST.test(part) || /^\w+=/.test(part))
  return isAll && hosts.length > 0 ? hosts.join(' ') : null
}

const hasHost = (text: string): boolean => hostsIn(text) !== null || hostsOfUsers(text).length > 0

const REFERENCES = /\$\{[a-zA-Z_][a-zA-Z_0-9]*\}/g
const SCHEME = /^(?:bearer|basic|token)[ \t]+/i

/** A key without the word that a header has before it, which is no part of it. */
const withoutScheme = (value: string): string => value.trim().replace(SCHEME, '')

/** Whether a value only names variables, which the command fills in by itself. */
export const isReference = (value: string): boolean =>
  value.includes('${') && `${value.replace(REFERENCES, '')} `.replace(SCHEME, '').trim() === ''

/** A key that a server holds itself. */
export interface FixedKey {
  /** The header, variable, argument or parameter that holds it. */
  name: string
  value: string
  /** Whether its user may read it, since only its being a header tells that it can be a key. */
  isPlain?: boolean
}

const USER_PIECE = 'user:password'

/** A part of a URL beside its host. */
interface UrlPiece {
  /** That of its user, its place in the path, such as `path[2]`, or its parameter: `?key`. */
  name: string
  at: number
  /** As the URL has it, and without its escapes. */
  raw: string
  value: string
  /** Whether it is a key by its place or by its name. */
  isNamed: boolean
}

/** Whether a parameter of a URL is a key: one that sync leaves out, or that is called like one. */
const isKeyParam = (name: string, pair: string): boolean =>
  isKeyName(name) || sanitizeUrlSecrets(`https://one.example/?${pair}`).stripped

function urlPieces(url: string): UrlPiece[] {
  const pieces: UrlPiece[] = []
  const add = (name: string, at: number, raw: string, value: string, isNamed: boolean): void => {
    if (value !== '') pieces.push({ name, at, raw, value, isNamed })
  }
  // Without a password, only a long name can be a token.
  const addUser = (name: string, at: number, user: string): void =>
    add(name, at, user, user, user.includes(':') || user.length > 15)
  const [, start = '', user = ''] = URL_USER.exec(url) ?? []
  addUser(USER_PIECE, start.length, user)
  let at = URL_START.exec(url)?.[0].length ?? 0
  const folders = /^[^?#]*/.exec(url.slice(at))![0].split('/')
  folders.forEach((folder, n) => {
    // The path of a proxy can go on with the host of another URL, after `https:` and its slashes.
    const isHost = n > 1 && /^[a-z\d+.-]+:$/i.test(folders[n - 1] || folders[n - 2]!)
    if (isHost) addUser(`path[${n}]`, at, folder.slice(0, Math.max(folder.lastIndexOf('@'), 0)))
    else add(`path[${n}]`, at, folder, unescaped(folder), false)
    at += folder.length + 1
  })
  for (const { 0: all, 1: pair = '', 2: raw = '', index } of url.matchAll(URL_PARAM)) {
    const [[name, value] = ['', '']] = new URLSearchParams(pair)
    add(`?${name}`, index + all.length - raw.length, raw, value, isKeyParam(name, pair))
  }
  return pieces
}

/** The keys in a part of `url`: all of it, or those of the URL that it is itself. */
function keysOfPiece({ name, value, isNamed }: UrlPiece, url: string): FixedKey[] {
  if (value.includes('${')) return []
  const inner = isNamed ? null : innerUrl(value)
  if (inner) return urlKeys(inner).map((key) => ({ ...key, name: `${name} ${key.name}` }))
  return isNamed || (WEB_URL.test(url) && isLong(value)) ? [{ name, value }] : []
}

/** What a URL holds of keys: its user with the password, parameters, and long parts of its path. */
export const urlKeys = (url: string): FixedKey[] =>
  urlPieces(url).flatMap((piece) => keysOfPiece(piece, url))

// A shell or a script can read more than a word out of these, such as a command that it runs.
const ACTIVE = /[\s\p{Cc}$`\\^;,&|<>(){}[\]*?"'#%]|!.*!/u

/** Whether a key stays one word, whatever reads it. */
const isInert = (key: string): boolean => !ACTIVE.test(key)

/** Whether a word can be a switch, if it starts where an argument does. */
const isSwitch = (word: string): boolean => word.startsWith('-')

/** Whether a command line can read more out of a value than one plain word. */
export const isMoreThanWord = (value: string): boolean => !isInert(value) || isSwitch(value)

// Where a program finds a key: a file, as in `~/key.pem` or `@/run/key`, or as `env:NAME` tells it.
const KEY_PLACE =
  /^(?:[@~]|\.{0,2}[\\/]|[a-z]:[\\/]|(?:cmd|env|exec|file|keychain|keyring|op|vault):)|^(?!.*:\/\/).*\.(?:asc|cer|cfg|conf|crt|der|env|gpg|ini|jks|json|key|p12|p8|pem|pfx|pub|toml|txt|ya?ml)$/i

/** Whether a value tells where a key is, which can be any other key as well. */
const isKeyPlace = (value: string): boolean => KEY_PLACE.test(value)

// What a script calls a value that it has, such as `process.env.NAME`. `eyJ` starts a token.
const DOTTED_NAME = /^(?!eyJ)[a-z_]\w*(?:\.[a-z_]\w*)+$/i

/** Whether a word looks like a key where another one can stand, as after `-k`. */
const isLikelyKey = (word: string): boolean =>
  word.length >= 12 && /\d/.test(word) && !DOTTED_NAME.test(word)

// No name and no word has so many letters and digits in a row.
const MIXED = /(?<![a-z\d])(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{16}/i
// A flag, a URL and a file, which can have such a row too.
const NO_KEY = /^-|:\/\/|\.[a-z]\w{0,4}$/i

/**
 * Whether a value looks like a key although nothing calls it one, as in `notes start KEY`. It can be
 * something else as well.
 */
export const isUnnamedKey = ({ name, value }: { name: string; value: string }): boolean =>
  MIXED.test(value) &&
  /^[\w.:/+=~,-]+$/.test(value) &&
  !NO_KEY.test(value) &&
  !isKeyPlace(value) &&
  !hasHost(value) &&
  !isAddressName(name) &&
  !/id$/i.test(name)

/** What comes before the script of a shell. */
const TAKES_SCRIPT = /^(?:-\w*c|\/[ck]|-command)$/i

/**
 * Whether the value of a variable can add more than a key to a command line: a shell can make
 * several words of it there, a switch or another command. It has the name in a script, or as
 * `%NAME%` or `!NAME!` in any argument.
 */
export function canAddToLine(line: readonly string[], name: string, value: string): boolean {
  if (!isMoreThanWord(value)) return false
  return line.some((text, at) => {
    const isScript = /\s/.test(text) || TAKES_SCRIPT.test(line[at - 1] ?? '')
    const names = text.toLowerCase().match(isScript ? /\w+/g : /(?<=[%!])\w+/g)
    return names?.includes(name.toLowerCase())
  })
}

// What runs an image. After `-e` it takes only the name of a variable, and the image can come next.
const CONTAINER =
  /(?:^|[\s\\/;&|(])(?:docker|podman|nerdctl|finch|container)(?:-compose|-remote)?(?:\.exe)?(?=\s|$)/i
const TAKES_LOGIN = /^(?:-[uU]|--(?:[a-z]+-)*user)$/
// The key of a header stands after the name of its scheme, whichever it is.
const HEADER_SCHEME = /^[a-z][a-z-]*[ \t]+/i

/** A key that only its place calls one, and whether that place takes nothing else. */
interface PlacedKey {
  key: string
  at: number
  isSure: boolean
}

/** Whether a word can be an address, a path, an image or a port as well as a key. */
const isLikePlace = (word: string): boolean => /[/:]/.test(word) || /^\d{1,5}$/.test(word)

/** The key in the `name:key` that `-u` takes. Of a container, that can be a user with a group. */
function loginIn(text: string, isInContainer: boolean): PlacedKey | null {
  const [, name = '', key = ''] = /^([^:]*):(?!\/\/)([\s\S]*)$/.exec(text) ?? []
  if (/^\d+:\d+$/.test(text)) return null
  // Some take the key for the name, with any password or none.
  if (isLikelyKey(name)) return { key: key === '' ? name : text, at: 0, isSure: false }
  if (key === '' || (isInContainer && !isLikelyKey(key))) return null
  // Of `env:NAME`, all of it tells which login goes there.
  if (isKeyPlace(text)) return { key: text, at: 0, isSure: false }
  return { key, at: name.length + 1, isSure: !isInContainer && !isLikePlace(key) }
}

/** The value of a header in a text, up to the end of its quotes or else of its line. */
function headerIn(text: string, nameAt: number, at: number): string | null {
  const quote = /\\{0,9}["']$/.exec(text.slice(0, nameAt))?.[0]
  const rest = text.slice(at)
  const end = quote ? rest.indexOf(quote) : -1
  if (end >= 0) return rest.slice(0, end)
  return /\s/.test(text[at - 1]!) ? /^[^"'\r\n]*/.exec(rest)![0].trimEnd() : null
}

// A name with its value, a flag with its own, or a flag with a name and a value, in a shell's script
// or an object of settings. What follows is only looked at, since it can be another name. The value
// of a name is read apart, once the name is one for a key or a login: a text can be all names.
const NAMED = /(?<![\w.-])([\w.-]+)\\*["']?(\s*[:=]\s*)(?!\/\/)/gi
const NAMED_VALUE =
  /(\\{0,9}(["']))(.*?)\\{0,9}\2|((?:(?:bearer|basic|token)[ \t]+)?[^\s"',;&|(){}\\]+)/iy
const FLAGGED = /(?<!\S)(--?[a-z][\w-]*)(\s+)(?=(\\{0,9}(["']))(.*?)\\{0,9}\4|([^\s"'-][^\s"']*))/gi
const PAIRED =
  /(?<!\S)(?:-H|--headers?|-e|--env)\s+([A-Za-z_][\w-]*)(\s+)(?=(\\{0,9}(["']))(.*?)\\{0,9}\4|([^\s"'-][^\s"']*))/g

// The headers whose key can be more than one word.
const MANY_WORDS = /(?:authorization|cookie)\s*:\s*$/i

/** A part of a text that can be a key. */
interface Hidden {
  name: string
  /** As the text has it. */
  part: string
  at: number
  /** The address in it. */
  address: string | null
  /** What is told of it if it can be nothing but a key, or null. */
  told: string | null
}

interface NamedKey extends Hidden {
  key: string
}

/** The keys that a longer text names, and where each starts. */
function namedKeys(text: string): NamedKey[] {
  // A word alone, such as an image with its tag, names nothing.
  if (!/[\s"'`{,;&?#]/.test(text)) return []
  const found = [NAMED, FLAGGED, PAIRED].flatMap((re) =>
    Array.from(text.matchAll(re)).flatMap((match): NamedKey[] => {
      const { 0: before, 1: name = '', 2: gap = '' } = match
      const isLogin = TAKES_LOGIN.test(name)
      const isNamed = re === FLAGGED ? isKeyFlag(name) : isKeyName(name)
      if (!isLogin && !isNamed) return []
      NAMED_VALUE.lastIndex = match.index + before.length
      const read = re === NAMED ? NAMED_VALUE.exec(text) : match.slice(2)
      if (!read) return []
      const [, open = '', , quoted, word = ''] = read
      const start = match.index + before.length + open.length
      const isPair = re === PAIRED
      const isInContainer = (isPair || isLogin) && CONTAINER.test(text.slice(0, match.index))
      if (isPair && isInContainer && /^-?-e/.test(before)) return []
      const isHeader = quoted === undefined && MANY_WORDS.test(before)
      const value = quoted ?? ((isHeader ? headerIn(text, match.index, start) : null) || word)
      const login = isLogin ? loginIn(value, isInContainer) : null
      const { key: part, at } = login ?? { key: value, at: 0 }
      if ((login === null && !isNamed) || part === '' || part === LEFT_OUT) return []
      const scheme = isHeader ? HEADER_SCHEME : SCHEME
      const key = part.trim().replace(scheme, '')
      if (key.startsWith('$')) return []
      const address = namedAddress(name, part)
      // An address alone is no key, but there can be one before its `@`.
      const isAddress = address !== null && !(isHeader && /\s/.test(key))
      if (isAddress && !changeUrls(part, withoutUser).includes('@')) return []
      const own = part.replace(scheme, '')
      const isPlain = quoted === undefined
      // A shell runs what follows in `KEY= notes`, in `KEY=token notes` and on the next line. In
      // another script a word without quotes is the name of something.
      const isApart =
        /^=\s|[\r\n]/.test(gap) || (isPlain && gap.includes('=') && /\s/.test(gap + word))
      const isLikely = isLikelyKey(own) || !(isPair || (isPlain && re === NAMED))
      const isPlaced = name === '-k' || (isPair && isLikePlace(own)) || login?.isSure === false
      const isWord = isInert(own) && !isSwitch(own) && !isKeyPlace(own)
      const isSure =
        !isApart && isLikely && !isPlaced && isWord && address === null && !hasHost(own)
      const told = isSure ? LEFT_OUT : null
      return [{ name, part, key, at: start + at, address, told }]
    }),
  )
  return found.sort((a, b) => a.at - b.at)
}

/** The keys in a value: those in its URLs, or else all of it if `isKey` and those of its script. */
export function keysIn(value: string, isKey: boolean): string[] {
  if (value === '' || value === LEFT_OUT) return []
  if (isKey && value.includes('${')) return [value]
  const inUrls = urlsIn(value).flatMap(({ url }) => urlKeys(url).map((key) => key.value))
  if (isKey) return inUrls.length > 0 ? inUrls : [withoutScheme(value)]
  return [...new Set([...inUrls, ...namedKeys(value).map(({ key }) => key)])]
}

/** The keys in a header, which counts as one under any name but a public one. */
export function headerKeys(value: string, isKey: boolean): Omit<FixedKey, 'name'>[] {
  const isPlain = !value.includes('${') && keysIn(value, isKey).length === 0
  return keysIn(value, true).map((key) => ({ value: key, ...(isPlain ? { isPlain } : {}) }))
}

const withoutUser = (url: string): string => url.replace(URL_USER, '$1')

/** A URL without its user, its password and its parameters for keys. */
function withoutUrlKeys(url: string): string {
  const { url: kept, stripped } = sanitizeUrlSecrets(url)
  return stripped ? kept + URL.parse(url)!.hash : withoutUser(url)
}

/**
 * What is told of a part of a text that can be a key and something else as well, with the address
 * in it.
 */
export type Mark = (name: string, part: string, address: string | null) => string

/** A text with what is told of some parts in their place. Of two in one place the first counts. */
function withParts(text: string, parts: readonly Hidden[], mark: Mark): string {
  let out = ''
  let end = 0
  for (const { name, part, at, address, told } of parts) {
    if (at < end) continue
    out += text.slice(end, at) + (told ?? mark(name, part, address))
    end = at + part.length
  }
  return out + text.slice(end)
}

/** A text without the keys in its URLs, and with a mark in place of each other key in it. */
export function withoutKeysIn(text: string): string {
  const clean = changeUrls(text, withoutUrlKeys)
  return withParts(clean, namedKeys(clean), () => LEFT_OUT)
}

/**
 * The parts of a URL that are not told: its user and its keys. Not every program takes the same `@`
 * for the end of the user, so one in those can be more.
 */
function hiddenInUrl(url: string, start: number): Hidden[] {
  return urlPieces(url).flatMap((piece): Hidden[] => {
    const { name, at, raw, value, isNamed } = piece
    const isUser = name === USER_PIECE
    if (!isUser && keysOfPiece(piece, url).length === 0) return []
    const address = isUser ? null : namedAddress(name, value)
    const isWord = isInert(raw.replace(/%[\da-f]{2}/gi, '')) && !raw.includes('@')
    const isSure = isWord && (isUser || (isNamed && address === null && !hasHost(value)))
    const part = isUser && isSure ? `${raw}@` : raw
    return [{ name, part, at: start + at, address, told: isSure ? (isUser ? '' : LEFT_OUT) : null }]
  })
}

/**
 * A text for the user who confirms where keys go: without its keys, and with what `mark` tells of
 * each that a shell or a script could read more from, or that may be none.
 */
export function toldText(text: string, mark: Mark): string {
  const inUrls = urlsIn(text).flatMap(({ url, at }) => hiddenInUrl(url, at))
  const parts = [...inUrls, ...namedKeys(text)]
  return withParts(
    text,
    parts.sort((a, b) => a.at - b.at || b.part.length - a.part.length),
    mark,
  )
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
  /** Whether such a key can be something else as well, since only its place or its looks tell. */
  isPlaced: boolean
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

function argValue(
  kind: ArgValue['kind'],
  name: string,
  flag: string,
  lead: string,
  value: string,
): ArgValue {
  const isNamed = kind === 'flag' ? isKeyFlag(name) : isKeyName(name)
  const isKey = !isReference(value) && (isNamed || isKeyValue({ name: '', value }))
  const isPlaced = !isKey && isUnnamedKey({ name, value })
  return { kind, name, flag, lead, value, isKey: isKey || isPlaced, isPlaced }
}

/** Whether what stands where the name of a header or a variable does is a key. */
const isKeyItself = (name: string): boolean =>
  looksLikeSecretValue(name) || isUnnamedKey({ name: '', value: name })

function readValue(flag: string, lead: string, text: string, isInContainer = false): ArgValue {
  const login = TAKES_LOGIN.test(flag) ? loginIn(text, isInContainer) : null
  if (login) {
    const read = argValue('flag', flag, flag, lead + text.slice(0, login.at), login.key)
    return { ...read, isKey: !isReference(login.key), isPlaced: !login.isSure }
  }
  const [takesHeader, takesVariable] = [TAKES_HEADER, TAKES_VARIABLE].map((re) => re.test(flag))
  const named = (re: RegExp): readonly string[] => {
    const match = re.exec(text) ?? []
    return isKeyItself(match[1] ?? '') ? [] : match
  }
  const [, header = '', colon = '', headerValue = ''] = named(HEADER)
  // What follows `--auth-header` is a key itself, unless it has the name of its header.
  const isAny = takesHeader && !isKeyFlag(flag)
  const isOwn = (takesHeader || !isKeyFlag(flag)) && isKeyName(header) && isWord(headerValue)
  if (header && (isAny ? !text.includes('\n') : isOwn)) {
    return argValue('header', header, flag, lead + header + colon, headerValue)
  }
  if (isAny) return argValue('header', '', flag, lead, text)
  const [, variable, value = ''] = isKeyFlag(flag) ? [] : named(VARIABLE)
  if (variable && (takesVariable ? !SCRIPT.test(value) : isWord(value))) {
    return argValue('variable', variable, flag, `${lead}${variable}=`, value)
  }
  if (variable && takesVariable) return argValue('variable', '', flag, lead, text)
  const read = argValue(flag ? 'flag' : 'word', flag, flag, lead, text)
  // An image can have such a tag.
  if (isInContainer && read.isPlaced) return { ...read, isKey: false, isPlaced: false }
  if (flag !== '-k') return read
  return { ...read, isKey: read.isKey && urlsIn(text).length === 0, isPlaced: true }
}

/** An argument by itself if it can be a flag, or else as what the flag before it takes. */
function readArg(flag: string, arg: string, isInContainer: boolean): ArgValue {
  const [, joined, rest] = JOINED.exec(arg) ?? []
  if (joined) return readValue(joined, joined, rest!)
  const [, name, own] = FLAG.exec(arg) ?? []
  if (name && (PLAIN_FLAG.test(arg) || isKeyFlag(name) || !isKeyFlag(flag))) {
    if (own === undefined) return readValue('', '', arg)
    return readValue(name, `${name}=`, own, isInContainer)
  }
  return readValue(flag, '', arg, isInContainer)
}

/** What `name` is after a flag that takes a header or a variable as two arguments, if it can be. */
function pairOf(flag: string, name: string, isInContainer: boolean): 'header' | 'variable' | null {
  if (!/^[a-z_][\w-]*$/i.test(name) || isKeyItself(name)) return null
  if (/^(?:-H|--headers?)$/.test(flag)) return 'header'
  return /^(?:-e|--env)$/.test(flag) && !isInContainer ? 'variable' : null
}

/** Each argument of a command, read as a flag, a header, a variable or a word. */
export function argValues(args: readonly string[], command = ''): ArgValue[] {
  let before = ''
  let pair: { kind: 'header' | 'variable'; name: string; flag: string } | null = null
  let isInContainer = CONTAINER.test(command)
  return args.map((arg, at) => {
    const flag = before
    const named = pair
    before = ''
    pair = null
    isInContainer ||= CONTAINER.test(arg)
    if (named) {
      const read = argValue(named.kind, named.name, named.flag, '', arg)
      return { ...read, isPlaced: read.isPlaced || !isLikelyKey(arg) || isLikePlace(arg) }
    }
    const kind = args[at + 1]?.startsWith('-') === false && pairOf(flag, arg, isInContainer)
    if (kind) {
      pair = { kind, name: arg, flag }
      return argValue('word', '', '', '', arg)
    }
    const read = readArg(flag, arg, isInContainer)
    if (read.flag === '' && FLAG.test(arg)) before = arg
    // All that sync leaves out is a key, whatever it looks like, unless it holds one by itself.
    return isSyncFlag(flag) && !(read.isKey && read.value) ? readValue(flag, '', arg) : read
  })
}

/**
 * The keys among a command's arguments, each by the flag, header or variable it belongs to or else
 * by its place. As for a remote server, a header counts under any name but a public one.
 */
export function argKeys(args: readonly string[], command = ''): FixedKey[] {
  const names = new Set<string>()
  return argValues(args, command).flatMap(({ kind, name, flag, value, isKey }, index) => {
    const isHeader = kind === 'header' && name !== '' && isSensitiveProviderHeader(name, value)
    const takes = TAKES_HEADER.test(flag) || TAKES_VARIABLE.test(flag)
    const at = `args[${index}]`
    const isOwn = kind === 'flag' && (isKeyFlag(name) || TAKES_LOGIN.test(name))
    const own = isOwn ? name : takes && name ? `${flag} ${name}` : at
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

/** What a server can print of a key: all of it, or it without its scheme or without its name. */
export const keyForms = (key: string): string[] => [
  key,
  key.replace(HEADER_SCHEME, ''),
  ...key.split(':').filter(isLong),
]

/**
 * An argument for the user who confirms where keys go: of a key, only the address that it names.
 * `mark` tells the rest, as in `toldText`.
 */
export function toldArg(
  { kind, name, lead, value, isKey, isPlaced }: ArgValue,
  mark: Mark,
): string {
  const key = value.replace(kind === 'header' ? HEADER_SCHEME : SCHEME, '')
  if (key === '' || !isKey) return lead + toldText(value, mark)
  const address = namedAddress(name, value)
  // `ssh` joins its arguments and has them read once more, so a switch can follow any space.
  const isWord = isInert(key) && !isKeyPlace(key) && !/(?:^|\s)-/.test(lead.slice(-1) + value)
  const isSure = !isPlaced && isWord && (address !== null || !hasHost(key))
  return lead + (isSure ? (address ?? LEFT_OUT) : mark(name, value, address))
}
