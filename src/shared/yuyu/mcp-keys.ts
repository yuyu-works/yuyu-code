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

/**
 * Whether a fixed header or variable is a key, by its name or by what it looks like. `op run` puts
 * one in the place of `op://`.
 */
export const isKeyValue = ({ name, value }: { name: string; value: string }): boolean =>
  isKeyName(name) || looksLikeSecretValue(value) || value === LEFT_OUT || value.startsWith('op://')

const URL_TEXT = /[a-z][a-z\d+.-]{0,30}:\/\/[^\s"'`<>\\]+/gi
const URL_USER = /^([^/]*\/\/)([^/?#]*)@/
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
 * connection string, or what an address has before its path.
 */
export function addressIn(name: string, value: string): string | null {
  const text = value.trim()
  if (text === '' || text === LEFT_OUT || looksLikeSecretValue(text)) return null
  // A database takes one from the parameters of its URL as well, before the host of the URL.
  const named = [
    ...urlsIn(text).map(urlHost),
    ...Array.from(text.matchAll(CONNECTION)).flatMap(([, part, gap, value = '']) => {
      // `server:word` can be a user with a password.
      const host = gap === ':' && !HOST.test(value) ? null : bareAddress(value)
      return host === null ? [] : [`${part}=${host}`]
    }),
    ...Array.from(text.matchAll(DIALED), ([, host]) => host!),
  ]
  if (named.length > 0) return named.join(' ')
  if (isAddressName(name)) return bareAddress(text)
  // A password can be two words with a dot between them.
  if (KEY_ENDING.test(name) || /^-k$|auth(?:orization)?$/i.test(name)) return null
  return hostsIn(text) ?? (hostsOfUsers(text).join(' ') || null)
}

/** The hosts in a text that has nothing else but settings: `one.example:6379,password=a`. */
function hostsIn(text: string): string | null {
  const parts = text.split(/[\s,;]+/)
  const hosts = parts.flatMap((part) => HOST.exec(part)?.[1] ?? [])
  const isAll = parts.every((part) => HOST.test(part) || /^\w+=/.test(part))
  return isAll && hosts.length > 0 ? hosts.join(' ') : null
}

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

// A shell or a script can read more than a word out of these, such as a command that it runs.
const ACTIVE = /[\s\p{Cc}$`\\^;,&|<>(){}[\]*?"'#%]|!.*!/u

/** Whether a key stays one word, whatever reads it. */
const isInert = (key: string): boolean => !ACTIVE.test(key)

/** Whether a word can be a switch, if it starts where an argument does. */
const isSwitch = (word: string): boolean => word.startsWith('-')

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

/** What comes before the script of a shell. */
const TAKES_SCRIPT = /^(?:-\w*c|\/[ck]|-command)$/i

/**
 * Whether the value of a variable can add more than a key to a command line: a shell can make
 * several words of it there, a switch or another command. It has the name in a script, or as
 * `%NAME%` or `!NAME!` in any argument.
 */
export function canAddToLine(line: readonly string[], name: string, value: string): boolean {
  if (isInert(value) && !isSwitch(value)) return false
  return line.some((text, at) => {
    const isScript = /\s/.test(text) || TAKES_SCRIPT.test(line[at - 1] ?? '')
    const names = text.toLowerCase().match(isScript ? /\w+/g : /(?<=[%!])\w+/g)
    return names?.includes(name.toLowerCase())
  })
}

// A name with its value or a flag with its own, in a shell's script or an object of settings. What
// follows the name is only looked at, since it can be another name.
const NAMED =
  /(?<![\w.-])([\w.-]+)\\*["']?(\s*[:=]\s*)(?!\/\/)(?=(\\{0,9}(["']))(.*?)\\{0,9}\4|((?:(?:bearer|basic|token)[ \t]+)?[^\s"',;&|(){}\\]+))/gi
const FLAGGED = /(?<!\S)(--?[a-z][\w-]*)(\s+)(?=(\\{0,9}(["']))(.*?)\\{0,9}\4|([^\s"'-][^\s"']*))/gi

interface NamedKey {
  key: string
  at: number
  /** Whether it can be nothing but the key of its name. */
  isSure: boolean
}

/** The keys that a longer text names, and where each starts. */
function namedKeys(text: string): NamedKey[] {
  // A word alone, such as an image with its tag, names nothing.
  if (!/[\s"'`{;&?#]/.test(text)) return []
  const found = [NAMED, FLAGGED].flatMap((re) =>
    Array.from(text.matchAll(re)).flatMap((match): NamedKey[] => {
      const [before, name = '', gap = '', open = '', , quoted, word = ''] = match
      const key = quoted ?? word
      if (!(re === NAMED ? isKeyName : isKeyFlag)(name) || key === '' || key === LEFT_OUT) return []
      if (withoutScheme(key).startsWith('$')) return []
      const address = addressIn(name, key)
      // An address alone is no key, but there can be one before its `@`.
      if (address !== null && !key.includes('@')) return []
      const own = key.replace(SCHEME, '')
      const isPlain = quoted === undefined
      // A shell runs what follows in `KEY= notes`, in `KEY=token notes` and on the next line. In
      // another script a word without quotes is the name of something.
      const isApart =
        /^=\s|[\r\n]/.test(gap) || (isPlain && gap.includes('=') && /\s/.test(gap + word))
      const isLikely = isLikelyKey(own) || !(name === '-k' || (isPlain && re === NAMED))
      const isWord = isInert(own) && !isSwitch(own) && !isKeyPlace(own)
      const isSure = !isApart && isLikely && isWord && (address ?? hostsIn(own)) === null
      return [{ key, at: match.index + before.length + open.length, isSure }]
    }),
  )
  return found.sort((a, b) => a.at - b.at)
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

/** A URL without its user, its password and its parameters for keys. */
function withoutUrlKeys(url: string): string {
  const { url: kept, stripped } = sanitizeUrlSecrets(url)
  return stripped ? kept + URL.parse(url)!.hash : url.replace(URL_USER, '$1')
}

/** Whether a parameter of a URL is a key: one that sync leaves out, or that is called like one. */
const isKeyParam = (name: string, pair: string): boolean =>
  isKeyName(name) || sanitizeUrlSecrets(`https://one.example/?${pair}`).stripped

/**
 * A URL for the user who confirms where keys go: as it is, except for its user and its keys. Not
 * every program takes the same `@` for the end of the user, so one in those stays too.
 */
function toldUrl(url: string): string {
  const isHidden = (part: string): boolean =>
    isInert(part.replace(/%[\da-f]{2}/gi, '')) && !part.includes('@')
  return url
    .replace(URL_USER, (all, start: string, user: string) => (isHidden(user) ? start : all))
    .replace(/([?&][^=&#]*=)([^&#]+)/g, (all, start: string, value: string) => {
      const pair = start.slice(1) + value
      const [[name, decoded] = ['', '']] = new URLSearchParams(pair)
      const isAddress = (addressIn(name, decoded) ?? hostsIn(decoded)) !== null
      return isKeyParam(name, pair) && isHidden(value) && !isAddress ? start + LEFT_OUT : all
    })
}

/** A text with a mark in place of each of some keys in it. */
function withMarks(text: string, keys: readonly NamedKey[]): string {
  let out = ''
  let end = 0
  for (const { key, at } of keys) {
    if (at < end) continue
    out += text.slice(end, at) + LEFT_OUT
    end = at + key.length
  }
  return out + text.slice(end)
}

/** A text without the keys in its URLs, and with a mark in place of each other key in it. */
export function withoutKeysIn(text: string): string {
  const clean = changeUrls(text, withoutUrlKeys)
  return withMarks(clean, namedKeys(clean))
}

/**
 * The same for the user who confirms where keys go. A key that a shell or a script could read more
 * from stays, since what it runs counts as well.
 */
export function toldText(text: string): string {
  const clean = changeUrls(text, toldUrl)
  return withMarks(
    clean,
    namedKeys(clean).filter(({ isSure }) => isSure),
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

// A header's key stands after the name of its scheme, whichever it is.
const HEADER_SCHEME = /^[a-z][a-z-]*[ \t]+/i

/** An argument for the user who confirms where keys go: of a key, only the address that it names. */
export function toldArg({ kind, name, lead, value, isKey }: ArgValue): string {
  const key = value.replace(kind === 'header' ? HEADER_SCHEME : SCHEME, '')
  const address = addressIn(name, value) ?? hostsIn(key)
  // `ssh` joins its arguments and has them read once more, so a switch can follow any space.
  const isWord = isInert(key) && !isKeyPlace(key) && !/(?:^|\s)-/.test(lead.slice(-1) + value)
  const isLikely = (key !== '' && name !== '-k') || (address === null && isLikelyKey(key))
  return lead + (isKey && isWord && isLikely ? (address ?? LEFT_OUT) : toldText(value))
}
