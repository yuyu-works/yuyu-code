// An MCP server's keys are for the address its user gave them for, or for the command they were
// given to. A sync, an edit, an update or a rollback can change either, so each key keeps what it
// was given for and goes nowhere else until its user confirms it.

import {
  argSecrets,
  isLeftOutValue,
  isSensitiveFieldName,
  isSensitiveProviderHeader,
  LEFT_OUT,
  looksLikeSecretValue,
  sanitizeStdioArgs,
  sanitizeUrlSecrets,
} from '../left-out-values'
import { specInputs, type MarketServer, type McpSpec, type McpValue } from '../marketplace'
import { NPX_PACKAGE } from '../mcp-fingerprint'

/** What each key was given for, by the name of its input, header, variable or argument. */
export type KeyTargets = Record<string, string[]>

/** The value of an input, and what its user gave it for. */
export interface GivenKey {
  value: string
  targets: readonly string[]
}

/**
 * The values of a server's inputs with their lists. A key written in the command itself has no
 * value there; its list, under its own text, tells what it may go to beside those inputs.
 */
export function givenKeys(
  values: ReadonlyMap<string, string> | undefined,
  lists: ReadonlyMap<string, readonly string[]> | undefined,
): Map<string, GivenKey> {
  const names = new Set([...(values?.keys() ?? []), ...(lists?.keys() ?? [])])
  return new Map(
    [...names].map((name) => [
      name,
      { value: values?.get(name) ?? '', targets: lists?.get(name) ?? [] },
    ]),
  )
}

/** The most one key is kept for. */
const MAX_KEY_TARGETS = 16

/**
 * Stands in the list of a value that was a key when it was given. The change that sends the keys
 * of a server elsewhere can also call its input none, which does not let the value go there.
 */
const AS_KEY = 'key'
const isTarget = (each: string): boolean => each !== AS_KEY
const asKey = (list: readonly string[]): string[] => [AS_KEY, ...list.filter(isTarget)]
/** Whether a list is of a value that was a key when it was given. */
export const isListOfKey = (list: readonly string[]): boolean => list.includes(AS_KEY)

// What is no version after the `@` can be a file or a folder.
const PYTHON_PACKAGE =
  /^([a-z0-9][a-z0-9._-]*(?:\[[a-z0-9._,-]+\])?)(?:==|@)(?:latest|\d+(?:\.\d+)*(?:\.?(?:a|b|rc|post|dev)\d+){0,3})$/i
const DOCKER_FLAGS: ReadonlySet<string> = new Set(['-i', '-t', '-it', '--rm', '--init'])
// Kettu keeps each version of an installed bundle in a folder of its own.
const BUNDLE_VERSION =
  /([\\/]marketplace[\\/]mcpb[\\/][^\\/]+)[\\/]\d+\.\d+\.\d+[\w.+-]*(?=[\\/]|$)/g
const REFERENCE = /\$\{[a-zA-Z_][a-zA-Z_0-9]*\}/
const REFERENCES = new RegExp(REFERENCE, 'g')
const ADDRESS_NAME =
  /[_-](?:url|uri|host|hostname|server|endpoint|domain|origin|addr|address|proxy)$/i

/** A list as stored or sent. What it cannot tell is left out, which leaves its key to be asked for. */
export function keyTargetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const texts = raw.filter((each): each is string => typeof each === 'string' && each !== '')
  const targets = [...new Set(texts)].filter(isTarget).slice(-MAX_KEY_TARGETS)
  return texts.includes(AS_KEY) ? asKey(targets) : targets
}

/** The list of a synced value, which comes with one if it is a key; see `targetsOfKeys`. */
export function syncedTargets(raw: unknown): string[] {
  return raw === undefined ? [] : asKey(keyTargetList(raw))
}

/** The list of a value that is asked for again. */
export function withoutTargets(list: readonly string[]): string[] {
  return list.filter((each) => !isTarget(each))
}

const withoutBundleVersion = (text: string): string => text.replace(BUNDLE_VERSION, '$1')

/** A text without the keys in the address it is, or in the one after a flag's `=`. */
function withoutUrlKeys(text: string): string {
  const [, flag = '', value = text] = text.match(/^(--?[\w-]+=)(.+)$/) ?? []
  const url = URL.parse(value)
  if (!url?.host) return text
  const { url: clean, stripped } = sanitizeUrlSecrets(value)
  return stripped ? flag + clean + url.hash : text
}

const plainText = (text: string): string => withoutBundleVersion(withoutUrlKeys(text))

/** The arguments of a package runner without the package's version, so an update changes nothing. */
function withoutVersion(command: string, args: readonly string[]): string[] {
  const out = [...args]
  if (command === 'npx' && (args[0] === '-y' || args[0] === '--yes')) {
    const name = args[1]?.match(NPX_PACKAGE)?.[1]
    if (name) out[1] = name
  } else if (command === 'uvx') {
    const at = args[0] === '--from' ? 1 : 0
    const name = args[at]?.match(PYTHON_PACKAGE)?.[1]
    if (name) out[at] = name
  } else if (command === 'docker' && args[0] === 'run') {
    let at = 1
    while (at < args.length) {
      if (DOCKER_FLAGS.has(args[at]!)) at += 1
      else if (args[at] === '-e' && /^\w+$/.test(args[at + 1] ?? '')) at += 2
      else break
    }
    const image = args[at]
    if (image && !image.startsWith('-')) {
      out[at] = image.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[\w.-]+$/, '')
    }
  }
  return out
}

type McpInput = Extract<McpValue, { input: true }>
type NamedInput = Pick<McpInput, 'name' | 'secret' | 'prefix'>

/** Whether an input is for a key, whatever its value looks like. */
const isForKey = ({ name, secret }: NamedInput): boolean => secret || isSensitiveFieldName(name)

/** A key among the variables of a command, as a target holds it: its name and what precedes it. */
const keyVariable = ({ name, prefix = '' }: { name: string; prefix?: string }): string =>
  `${name}=${plainText(prefix)}${LEFT_OUT}`

/**
 * A variable of a command as a target holds it, or null for a key, which `isSecret` says of an
 * input. An address can be kept like a key too, such as `AUTH_URL`; of that one only the host is
 * told.
 */
function plainVariable(name: string, value: string, isSecret = false): string | null {
  if (!isSecret && !isLeftOutValue({ name, value })) return `${name}=${plainText(value)}`
  if (looksLikeSecretValue(value)) return null
  const url = URL.parse(value)
  if (url?.host) return `${name}=${url.protocol}//${url.host}`
  return ADDRESS_NAME.test(name) ? `${name}=${value}` : null
}

/**
 * The same of an input with a value, which its command gets after the input's prefix. One that
 * looks like a key where none or an address belongs counts too.
 */
export function plainInput(input: NamedInput, value: string): string | null {
  const { name, secret, prefix = '' } = input
  const text = looksLikeSecretValue(value) ? null : plainVariable(name, prefix + value, secret)
  return text ?? (isForKey(input) && !ADDRESS_NAME.test(name) ? null : keyVariable(input))
}

/**
 * The variables of a command, with only the names of those that are keys. Without `given`, of an
 * input that is for none only the start is known, which can name an address as well.
 */
function variablesOf(spec: McpSpec, given?: ReadonlyMap<string, GivenKey>): string[] {
  if (spec.type === 'http') return []
  const env = spec.env.flatMap((item) => {
    if (!('input' in item)) return plainVariable(item.name, item.value) ?? keyVariable(item)
    const key = given?.get(item.name)
    // Of a key that the spec calls none by now, its user reads only that it is there.
    const secret = item.secret || isListOfKey(key?.targets ?? [])
    if (key) return plainInput({ ...item, secret }, key.value) ?? keyVariable(item)
    if (isForKey(item)) return keyVariable(item)
    return item.prefix ? `${item.name}=${plainText(item.prefix)}…` : []
  })
  return env.sort()
}

function targetOf(spec: McpSpec, given?: ReadonlyMap<string, GivenKey>): string {
  if (spec.type === 'http') {
    const origin = URL.parse(spec.url)?.origin ?? spec.url
    // Some clients connect by the name in this header.
    const host = spec.headers.find(({ name }) => name.toLowerCase() === 'host')
    return host ? `${origin} (Host: ${'input' in host ? LEFT_OUT : host.value})` : origin
  }
  const args = withoutVersion(spec.command, sanitizeStdioArgs(spec.args).args)
  const run = [spec.command, ...args].map(plainText)
  return JSON.stringify([variablesOf(spec, given), spec.runtime ?? null, ...run])
}

/**
 * Where a server's keys go: the origin of its address, or what it runs with its variables, since
 * those can name the address a command connects to. Another key in one changes nothing.
 */
export function mcpTargetOf(spec: McpSpec): string {
  return targetOf(spec)
}

/** Whether the command line of a server tells its user all that is new in where its keys go. */
export function isShownByCommand(spec: McpSpec, before: McpSpec | undefined): boolean {
  if (spec.type === 'http') return false
  const variables = variablesOf(spec)
  if (before) return variablesOf(before).join('\n') === variables.join('\n')
  // Nothing went to a server that is new, so what its keys are called is no news.
  return variables.every((variable) => variable.endsWith(`=${LEFT_OUT}`))
}

/** A target as its user reads it. */
export function mcpTargetText(target: string): string {
  if (!target.startsWith('[')) return target
  try {
    const [env, , ...run] = JSON.parse(target) as [string[], unknown, ...string[]]
    return [...env, ...run].join(' ')
  } catch {
    return target
  }
}

/** What keys were given for, by their lists, as their user reads it. */
export function shownTargets(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat().filter(isTarget))].map(mcpTargetText)
}

/**
 * Where a server's keys go, line by line as the user who confirms them reads it: with the inputs
 * of a command that are no keys, such as a host's name, and with the variables of this computer
 * that its keys name.
 */
export function shownTarget(
  { spec }: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): string[] {
  const variables = fixedKeysOf(spec).flatMap(({ name, value }) =>
    (value.match(REFERENCES) ?? []).map((variable) => `${name}: ${variable}`),
  )
  return [mcpTargetText(targetOf(spec, given)), ...variables]
}

/** The keys a spec itself holds, such as a header typed with its token. */
export function fixedKeysOf(spec: McpSpec): { name: string; value: string }[] {
  if (spec.type === 'http') {
    return spec.headers.flatMap((item) =>
      !('input' in item) &&
      item.value !== '' &&
      (REFERENCE.test(item.value) || isSensitiveProviderHeader(item.name, item.value))
        ? [item]
        : [],
    )
  }
  const env = spec.env.flatMap((item) =>
    !('input' in item) && item.value !== '' && isLeftOutValue(item) ? [item] : [],
  )
  return [...env, ...argSecrets(spec.args)]
}

/**
 * What the keys of `next` were given for when it takes the place of `previous`. A key that was
 * there keeps its list. Any other is for the server as it is now, except for a reference to this
 * computer's environment that came through sync or with a listing: nobody here gave that one yet.
 * Only what differs from the present target is listed. The inputs, whose values are in the key
 * store, are listed too, for a store that has no lists of its own yet.
 */
export function carriedKeyTargets(
  previous: MarketServer | undefined,
  next: MarketServer,
  isTyped: boolean,
): KeyTargets | undefined {
  // An update that changes a plugin's servers is approved as a whole.
  if (next.source === 'plugin') return undefined
  const here = mcpTargetOf(next.spec)
  const before = previous && mcpTargetOf(previous.spec)
  const given = new Map<string, string[]>()
  for (const { name, value } of previous ? fixedKeysOf(previous.spec) : []) {
    const targets = previous!.keyTargets?.[name] ?? [before!]
    const same = given.get(value)
    given.set(value, same ? same.filter((target) => targets.includes(target)) : targets)
  }
  const targets: KeyTargets = {}
  const note = (name: string, list: readonly string[]): void => {
    if (list.length !== 1 || list[0] !== here) targets[name] = [...list]
  }
  const isOwn = isTyped && next.source === 'manual'
  for (const { name, value } of fixedKeysOf(next.spec)) {
    note(name, given.get(value) ?? (isOwn || !REFERENCE.test(value) ? [here] : []))
  }
  for (const { name } of specInputs(next.spec)) {
    if (previous) note(name, previous.keyTargets?.[name] ?? [before!])
  }
  return Object.keys(targets).length > 0 ? targets : undefined
}

/** The list of a key once its user gave it for `target` as well. */
export function withKeyTarget(targets: readonly string[], target: string): string[] {
  return keyTargetList([...targets.filter((each) => each !== target), target])
}

/** `known` with what `own` adds, or null when nothing of it is new or fits. */
export function joinedKeyTargets(known: KeyTargets, own: KeyTargets): KeyTargets | null {
  let hasMore = false
  const joined = Object.keys({ ...known, ...own }).map((name) => {
    const before = known[name] ?? []
    // Cut at the end, unlike above, so that two computers with different lists come to rest.
    const list = [...new Set([...before, ...(own[name] ?? [])])].slice(0, MAX_KEY_TARGETS)
    hasMore ||= list.length > before.length
    return [name, list] as const
  })
  return hasMore ? Object.fromEntries(joined) : null
}

/**
 * The lists of a server's keys once its user lets them go to `target` as well. An approval of its
 * new command names `from`, the one before: a key that waited there already goes on waiting, since
 * the approval did not tell why.
 */
export function confirmedTargets(targets: KeyTargets, target: string, from?: string): KeyTargets {
  return Object.fromEntries(
    Object.entries(targets).map(([name, list]) => [
      name,
      from === undefined || list.includes(from) ? withKeyTarget(list, target) : list,
    ]),
  )
}

/** The server with its own keys confirmed for what it is now, as `confirmedTargets` does it. */
export function withConfirmedKeys(server: MarketServer, from?: string): MarketServer {
  const { spec, keyTargets } = server
  if (!keyTargets) return server
  return { ...server, keyTargets: confirmedTargets(keyTargets, mcpTargetOf(spec), from) }
}

/**
 * Whether the value of an input is a key. A command takes others too, such as the name of a host,
 * while each header is one as far as anybody but its server can tell.
 */
function isKeyInput(
  spec: McpSpec,
  { name, secret, prefix = '' }: McpInput,
  { value, targets }: GivenKey,
): boolean {
  if (spec.type === 'http' || secret || isListOfKey(targets)) return true
  return looksLikeSecretValue(value) || isLeftOutValue({ name, value: prefix + value })
}

/**
 * The list of a value for a server as it is now, which can be the first to call it a key. Until
 * then it goes along with its command.
 */
export function listOfInput(spec: McpSpec | undefined, name: string, key: GivenKey): string[] {
  const input = spec && specInputs(spec).find((each) => each.name === name)
  if (!input) return [...key.targets]
  return isKeyInput(spec, input, key) ? asKey(key.targets) : [mcpTargetOf(spec)]
}

/** The lists of the values that are keys, as other computers get them. */
export function targetsOfKeys(
  values: Readonly<Record<string, string>>,
  targets: KeyTargets,
): KeyTargets {
  return Object.fromEntries(
    Object.entries(targets).flatMap(([name, list]) =>
      Object.hasOwn(values, name) && isListOfKey(list) ? [[name, list.filter(isTarget)]] : [],
    ),
  )
}

/** The keys that wait, each with the list that keeps it from what its server is now. */
export function waitingKeys(
  { spec, keyTargets }: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): { name: string; targets: readonly string[] }[] {
  const here = mcpTargetOf(spec)
  const waiting = (name: string, targets: readonly string[] | undefined) =>
    targets && !targets.includes(here) ? { name, targets } : null
  const inputs = specInputs(spec).map((input) => {
    const key = given?.get(input.name)
    return key && isKeyInput(spec, input, key) ? waiting(input.name, key.targets) : null
  })
  const own = fixedKeysOf(spec).map(
    ({ name, value }) =>
      waiting(name, given?.get(value)?.targets) ?? waiting(name, keyTargets?.[name]),
  )
  return [...inputs, ...own].filter((key) => key !== null)
}

/**
 * All keys of a server that were given for something else than what it is now, its inputs first.
 * As long as there is one, nothing of the server runs: its user confirms them or types them again.
 */
export function heldKeys(
  server: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): string[] {
  return waitingKeys(server, given).map(({ name }) => name)
}
