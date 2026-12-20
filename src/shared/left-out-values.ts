// What sync leaves out of an item before it uploads it, keys above all, and how a computer keeps
// its own when the item comes back without them.

import { harnessOf, isDefaultAgent, isHarnessId, type AgentId } from './agents'
import type { BotAvatar } from './bots'
import { specInputs, type MarketServer, type McpSpec, type McpValue } from './marketplace'

/** Stands for a key left out of a command's arguments; never written into a configuration. */
export const LEFT_OUT = '<REDACTED>'

const SENSITIVE_NAME_RE =
  /(?:^|[_-])(?:api[_-]?key|apikey|token|secret|password|passwd|passphrase|credential|private[_-]?key|auth|authorization|bearer|cookie|session[_-]?key|gateway[_-]?key|access[_-]?key|client[_-]?secret|pat|jwt)(?:$|[_-])/i

const SENSITIVE_QUERY_KEYS = new Set([
  'api_key',
  'apikey',
  'key',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'client_secret',
  'password',
  'auth',
  'authorization',
  'bearer',
  'subscription-key',
  'subscription_key',
  'sig',
  'signature',
  'code',
])

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /^Bearer\s+\S{8,}/i,
  /^Basic\s+[A-Za-z0-9+/=]{8,}/i,
  /^sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^github_pat_[A-Za-z0-9_]{20,}/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}/,
  /^AIza[0-9A-Za-z_-]{20,}/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]

const SENSITIVE_CLI_FLAG_RE =
  /^--?(?:api[-_]?key|token|access[-_]?token|secret|password|passwd|auth[-_]?token|bearer|client[-_]?secret)(?:=(.*))?$/i

/** Whether the name of a variable, header or setting says that it holds a key. */
export function isSensitiveFieldName(name: string): boolean {
  return SENSITIVE_NAME_RE.test(name.trim())
}

/** Whether a value looks like a private key, a sign-in header or a known kind of API key. */
export function looksLikeSecretValue(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length > 0 && SECRET_VALUE_PATTERNS.some((re) => re.test(trimmed))
}

const PUBLIC_PROVIDER_HEADERS = new Set([
  'content-type',
  'accept',
  'user-agent',
  'anthropic-version',
  'anthropic-beta',
  'openai-beta',
])

/** A public header can contain a credential after a product name or another parameter. */
export function providerHeaderTokens(value: string): string[] {
  const tokens = value
    .split(/[^\w.-]+/)
    .filter(
      (part) =>
        looksLikeSecretValue(part) ||
        /^(?:gsk_|xai-|hf_|sk-(?:proj|ant|live|test)-)/i.test(part) ||
        /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(part),
    )
  for (const match of value.matchAll(/\b(?:basic|bearer)\s+([^\s,;]+)/gi)) tokens.push(match[1]!)
  return tokens
}

/** Provider headers stay on the host unless both the name and the value can be shared. */
export function isSensitiveProviderHeader(name: string, value: string): boolean {
  return (
    !PUBLIC_PROVIDER_HEADERS.has(name.toLowerCase()) ||
    value.trim() === LEFT_OUT ||
    looksLikeSecretValue(value) ||
    providerHeaderTokens(value).length > 0
  )
}

const isSensitiveParam = (name: string, value: string): boolean =>
  SENSITIVE_QUERY_KEYS.has(name.toLowerCase()) ||
  isSensitiveFieldName(name) ||
  looksLikeSecretValue(value)

/** Only the origin and nonempty query credentials, without the old path or other URL fields. */
export function providerQueryCredentials(url: URL): string | undefined {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const query = new URLSearchParams()
  url.searchParams.forEach((value, name) => {
    if (value && isSensitiveParam(name, value)) query.append(name, value)
  })
  const params = query.toString()
  return params ? url.origin + '/?' + params : undefined
}

/** Collect both wire and decoded forms: an error can echo just a path or an escaped URL. */
export function providerUrlSecrets(raw: string, includeUsername = false): string[] {
  const parsed = URL.parse(raw)
  if (!parsed) return []
  const secrets = new Set<string>()
  if (parsed.username) {
    secrets.add(parsed.password ? parsed.username + ':' + parsed.password : parsed.username)
  }
  for (const part of [parsed.password, includeUsername ? parsed.username : '']) {
    if (!part) continue
    secrets.add(part)
    try {
      secrets.add(decodeURIComponent(part))
    } catch {
      // A literal percent sign is valid in URL userinfo.
    }
  }
  for (const field of [parsed.search, parsed.hash]) {
    for (const pair of field.slice(1).split('&')) {
      const separator = pair.indexOf('=')
      if (separator < 0) continue
      new URLSearchParams(pair).forEach((value, name) => {
        if (!value || !isSensitiveParam(name, value)) return
        secrets.add(value)
        secrets.add(pair.slice(separator + 1))
      })
    }
  }
  return [...secrets]
}

/** The URL without userinfo, the fragment or parameters that hold keys. */
export function sanitizeUrlSecrets(rawUrl: string): { url: string; stripped: boolean } {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return { url: rawUrl, stripped: false }
  return stripUrlSecrets(parsed)
}

/** Imported provider addresses may be malformed. Never share an unparseable address verbatim. */
export function sanitizeProviderUrl(raw: string): { url: string; stripped: boolean } | null {
  const parsed = URL.parse(raw)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null
  return stripUrlSecrets(parsed)
}

function stripUrlSecrets(parsed: URL): { url: string; stripped: boolean } {
  let stripped = parsed.href.includes('#')
  if (stripped) parsed.hash = ''
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    stripped = true
  }
  const left: string[] = []
  parsed.searchParams.forEach((value, name) => {
    if (isSensitiveParam(name, value)) left.push(name)
  })
  for (const name of left) {
    parsed.searchParams.delete(name)
    stripped = true
  }
  return { url: parsed.toString(), stripped }
}

/**
 * A synced URL with the keys the local one holds. They go to the same host only, and never from
 * https to http, so a changed address cannot send them elsewhere.
 */
export function keepUrlSecrets(incoming: string, local: string | undefined): string {
  if (local === undefined) return incoming
  const clean = sanitizeUrlSecrets(local)
  if (clean.url === incoming) return local
  const next = URL.parse(incoming)
  const own = URL.parse(local)
  if (!clean.stripped || !next || !own || next.hostname !== own.hostname) return incoming
  if (own.protocol === 'https:' && next.protocol !== 'https:') return incoming
  next.username = own.username
  next.password = own.password
  if (!next.hash && next.origin === own.origin) next.hash = own.hash
  const explicit = new Set([...next.searchParams.keys()].map((name) => name.toLowerCase()))
  own.searchParams.forEach((value, name) => {
    if (isSensitiveParam(name, value) && !explicit.has(name.toLowerCase())) {
      next.searchParams.append(name, value)
    }
  })
  return next.toString()
}

interface Argument {
  text: string
  /** Set for an argument that is left out: what stands before it, the same on every computer. */
  key?: string
  bare?: boolean
  value?: string
}

/** `emptyToo`: an empty argument is one whose key is missing here, so it stays left out. */
function splitArgs(args: readonly string[], emptyToo: boolean): Argument[] {
  const out: Argument[] = []
  const leave = (before: string, prefix: string, value: string, bare = false): void => {
    out.push({
      text: `${prefix}${LEFT_OUT}`,
      key: before,
      bare,
      value: value === LEFT_OUT ? '' : value,
    })
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const flag = SENSITIVE_CLI_FLAG_RE.exec(arg)
    if (flag && flag[1] !== undefined) {
      const prefix = arg.slice(0, arg.indexOf('=') + 1)
      leave(prefix, prefix, flag[1])
    } else if (flag) {
      out.push({ text: arg })
      if (i + 1 < args.length) leave(arg, '', args[++i]!)
    } else if (looksLikeSecretValue(arg) || arg === LEFT_OUT || (emptyToo && arg === '')) {
      leave(`after ${out.at(-1)?.text ?? ''}`, '', arg, true)
    } else {
      out.push({ text: arg })
    }
  }
  return out
}

/** A command's arguments with a mark in place of each key. */
export function sanitizeStdioArgs(
  args: readonly string[],
  emptyToo = false,
): { args: string[]; stripped: boolean } {
  const split = splitArgs(args, emptyToo)
  return {
    args: split.map(({ text }) => text),
    stripped: split.some(({ key }) => key !== undefined),
  }
}

/** Synced arguments with the local keys in place of the marks; one not known here is left empty. */
function keepArgSecrets(
  incoming: readonly string[],
  local: readonly string[],
): { args: string[]; missing: boolean } {
  const next = splitArgs(incoming, false)
  const own = splitArgs(local, false).filter(({ key }) => key !== undefined)
  const ownBare = own.filter(({ bare }) => bare)
  const sameBare = next.filter(({ bare }) => bare).length === ownBare.length
  const used = new Set<Argument>()
  let bareIndex = 0
  let missing = false
  const args = next.map((arg) => {
    if (arg.key === undefined) return arg.text
    const nth = arg.bare ? bareIndex++ : -1
    const match =
      arg.bare && sameBare
        ? ownBare[nth]
        : own.find((entry) => !used.has(entry) && entry.key === arg.key && entry.bare === arg.bare)
    if (match) used.add(match)
    const value = match?.value ?? ''
    if (!value) missing = true
    return arg.text.slice(0, -LEFT_OUT.length) + value
  })
  return { args, missing }
}

const isInput = (value: McpValue): value is Extract<McpValue, { input: true }> => 'input' in value

/** Whether sync leaves this fixed value out and asks for it instead. */
export const isLeftOutValue = (value: McpValue): boolean =>
  !isInput(value) && (isSensitiveFieldName(value.name) || looksLikeSecretValue(value.value))

function keepValueSecrets(incoming: readonly McpValue[], local: readonly McpValue[]): McpValue[] {
  return incoming.map((value) => {
    if (!isInput(value) || !value.secret) return value
    const own = local.find((entry) => entry.name.toLowerCase() === value.name.toLowerCase())
    if (!own) return value
    if (isInput(own)) {
      return own.secret && own.default !== undefined ? { ...value, default: own.default } : value
    }
    return isLeftOutValue(own) ? { ...own, name: value.name } : value
  })
}

/**
 * A synced server's spec with the keys of the local one. `missing` says that its address or
 * arguments still lack a key, which `leftOut` tells for an address.
 */
export function keepSpecSecrets(
  incoming: McpSpec,
  local: McpSpec | undefined,
  leftOut: boolean,
): { spec: McpSpec; missing: boolean } {
  if (incoming.type === 'http') {
    const own = local?.type === 'http' ? local : undefined
    const url = keepUrlSecrets(incoming.url, own?.url)
    return {
      spec: { ...incoming, url, headers: keepValueSecrets(incoming.headers, own?.headers ?? []) },
      missing: leftOut && !sanitizeUrlSecrets(url).stripped,
    }
  }
  const own = local?.type === 'stdio' ? local : undefined
  const { args, missing } = keepArgSecrets(incoming.args, own?.args ?? [])
  return {
    spec: { ...incoming, args, env: keepValueSecrets(incoming.env, own?.env ?? []) },
    missing,
  }
}

/** Whether a synced server still lacks the key its address or arguments hold elsewhere. */
export function lacksSpecKey(server: Pick<MarketServer, 'spec' | 'keyLeftOut'>): boolean {
  if (!server.keyLeftOut) return false
  return server.spec.type === 'http'
    ? !sanitizeUrlSecrets(server.spec.url).stripped
    : splitArgs(server.spec.args, true).some(({ value }) => value === '')
}

/**
 * What a required input with no value on this computer asks for: such a server goes to no agent.
 * `filled` names the inputs that have a value, undefined before they are read.
 */
export function unsetInput(
  spec: McpSpec,
  filled: readonly string[] | undefined,
): 'key' | 'value' | null {
  if (!filled) return null
  const unset = specInputs(spec).filter((input) => input.required && !filled.includes(input.name))
  if (unset.length === 0) return null
  return unset.some((input) => input.secret) ? 'key' : 'value'
}

/** Uploaded in place of an image, which stays on the computer that has it. */
export const IMAGE_AVATAR_STAND_IN = { kind: 'preset', preset: 'fox', palette: 'fox' } as const

/**
 * A synced avatar, or the local image it stands for. Only the bare stand-in keeps the image: an app
 * that draws sets sends a set and an outfit with every character picked, the default fox included.
 */
export function keepOwnAvatar(incoming: BotAvatar, local: BotAvatar): BotAvatar {
  const standsIn =
    incoming.kind === 'preset' &&
    incoming.preset === IMAGE_AVATAR_STAND_IN.preset &&
    incoming.palette === IMAGE_AVATAR_STAND_IN.palette &&
    incoming.set === undefined &&
    incoming.outfit === undefined
  return local.kind === 'image' && standsIn ? local : incoming
}

/** Accounts of an agent are this computer's own and never upload. */
export const isPortableAgent = (id: AgentId): boolean => isDefaultAgent(id) && isHarnessId(id)

/** A synced list of agents with the accounts the local list names. */
export function keepOwnAgents(
  incoming: 'all' | readonly AgentId[],
  local: 'all' | readonly AgentId[] | undefined,
): 'all' | AgentId[] {
  if (incoming === 'all') return 'all'
  const own = Array.isArray(local) ? (local as AgentId[]).filter((id) => !isPortableAgent(id)) : []
  return [...new Set([...incoming, ...own])]
}

/** A synced agent, or the account of it that this computer already uses. */
export function keepOwnAgent(incoming: AgentId, local: AgentId | undefined): AgentId {
  return local !== undefined && harnessOf(local) === incoming ? local : incoming
}
