// An MCP server's keys are for the address its user gave them for, or for the command they were
// given to. A sync, an edit, an update or a rollback can change either, so each key keeps what it
// was given for and goes nowhere else until its user confirms it.

import {
  isLeftOutValue,
  isSensitiveProviderHeader,
  LEFT_OUT,
  looksLikeSecretValue,
  sanitizeStdioArgs,
} from '../left-out-values'
import { specInputs, type MarketServer, type McpSpec, type McpValue } from '../marketplace'
import { NPX_PACKAGE } from '../mcp-fingerprint'
import {
  addressIn,
  argKeys,
  argValues,
  canAddToLine,
  headerKeys,
  isAddressName,
  isKeyName,
  isKeyValue,
  isReference,
  keysIn,
  toldArg,
  toldText,
  urlKeys,
  type FixedKey,
} from './mcp-keys'

/** What each key was given for, by the name of its input or of where else its server holds it. */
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
 * Stands in the list of a value that was a key when it was given. It stays one, whatever its server
 * calls the input later.
 */
const AS_KEY = 'key'
/** The same for any other header. It waits like a key, and its user may read it. */
const AS_HEADER = 'header'
const isTarget = (each: string): boolean => each !== AS_KEY && each !== AS_HEADER
const markOf = (list: readonly string[]): string[] =>
  [AS_KEY, AS_HEADER].filter((mark) => list.includes(mark)).slice(0, 1)
const asKey = (list: readonly string[]): string[] => [AS_KEY, ...list.filter(isTarget)]
/** Whether a list is of a value that was a key when it was given. */
export const isListOfKey = (list: readonly string[]): boolean => list.includes(AS_KEY)

// What is no version after the `@` can be a file or a folder.
const PYTHON_PACKAGE =
  /^([a-z0-9][a-z0-9._-]*(?:\[[a-z0-9._,-]+\])?)(?:==|@)(?:latest|\d+(?:\.\d+)*(?:\.?(?:a|b|rc|post|dev)\d+){0,3})$/i
// A shell could read more than a version out of other characters.
const VERSION = /^@[\w.+^~-]+$/
const DOCKER_FLAGS: ReadonlySet<string> = new Set(['-i', '-t', '-it', '--rm', '--init'])
// Kettu keeps each version of an installed bundle in a folder of its own.
const BUNDLE_VERSION =
  /([\\/]marketplace[\\/]mcpb[\\/][^\\/]+)[\\/]\d+\.\d+\.\d+[\w.+-]*(?=[\\/]|$)/g
// A variable of this computer or, for `op run`, an item of 1Password.
const REFERENCE = /\$\{[a-zA-Z_][a-zA-Z_0-9]*\}|\bop:\/\/[^"']+/
const REFERENCES = new RegExp(REFERENCE, 'g')
// What a client takes or is, and its key. None of these names an address, and a newer version of a
// listing can bring one.
const STANDARD_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-charset',
  'accept-encoding',
  'accept-language',
  'authorization',
  'cache-control',
  'content-type',
  'mcp-protocol-version',
  'pragma',
  'user-agent',
])

/** A list as stored or sent. What it cannot tell is left out, which leaves its key to be asked for. */
export function keyTargetList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const texts = raw.filter((each): each is string => typeof each === 'string' && each !== '')
  return [...markOf(texts), ...[...new Set(texts)].filter(isTarget).slice(-MAX_KEY_TARGETS)]
}

/** The list of a synced value, which comes with one if it is a key; see `targetsOfKeys`. */
export function syncedTargets(raw: unknown): string[] {
  if (raw === undefined) return []
  const list = keyTargetList(raw)
  return list[0] === AS_HEADER ? list : asKey(list)
}

/** The parts of a command line, as a spec or a target has them. An address has none. */
function lineOf(from: McpSpec | string): string[] {
  if (typeof from !== 'string') return from.type === 'stdio' ? [from.command, ...from.args] : []
  if (!from.startsWith('[')) return []
  try {
    return (JSON.parse(from) as [string[], unknown, ...string[]]).slice(2).map(String)
  } catch {
    return []
  }
}

/**
 * The list of a synced value without the commands that it can add more than a key to, so that it is
 * asked for there. `spec` is its server as it is here.
 */
export function targetsForKeyAlone(
  list: readonly string[],
  name: string,
  value: string,
  spec: McpSpec | undefined,
): string[] {
  const here = spec && mcpTargetOf(spec)
  return list.filter((each) => {
    const line = [...lineOf(each), ...(spec && each === here ? lineOf(spec) : [])]
    return !canAddToLine(line, name, value)
  })
}

/** The list of a value that is asked for again. */
export function withoutTargets(list: readonly string[]): string[] {
  return list.filter((each) => !isTarget(each))
}

const withoutBundleVersion = (text: string): string => text.replace(BUNDLE_VERSION, '$1')

const plainText = (text: string): string => withoutBundleVersion(toldText(text))

/** The arguments of a package runner without the package's version, so an update changes nothing. */
function withoutVersion(command: string, args: readonly string[]): string[] {
  const out = [...args]
  if (command === 'npx' && (args[0] === '-y' || args[0] === '--yes')) {
    const name = args[1]?.match(NPX_PACKAGE)?.[1]
    if (name && VERSION.test(args[1]!.slice(name.length))) out[1] = name
  } else if (command === 'uvx') {
    const at = args[0] === '--from' ? 1 : 0
    const name = args[at]?.match(PYTHON_PACKAGE)?.[1]
    if (name) out[at] = name
  } else if (command === 'docker' && args[0] === 'run') {
    let at = 1
    while (at < args.length) {
      if (DOCKER_FLAGS.has(args[at]!) || /^(?:-e|--env=)\w+(?:=|$)/.test(args[at]!)) at += 1
      else if (/^(?:-e|--env)$/.test(args[at]!) && /^\w+(?:=|$)/.test(args[at + 1] ?? '')) at += 2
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
type SpecType = McpSpec['type']

/** Whether an input is for a key, whatever its value looks like. */
const isForKey = ({ name, secret }: NamedInput): boolean => secret || isKeyName(name)

const isStandard = (type: SpecType, name: string): boolean =>
  type === 'http' && STANDARD_HEADERS.has(name.toLowerCase())

/** A header or a variable as a target holds it. */
const itemOf = (type: SpecType, name: string, text: string): string =>
  type === 'http' ? `${name}: ${text}` : `${name}=${text}`

/** One that is a key: its name and what precedes it. */
const keyLine = (type: SpecType, { name, prefix = '' }: { name: string; prefix?: string }) =>
  itemOf(type, name, plainText(prefix) + LEFT_OUT)

/** What a target tells of a value: all but its keys, and of a key the address that it names. */
const toldValue = (name: string, value: string, isKey: boolean): string | null =>
  isKey ? addressIn(name, value) : plainText(value)

/** A fixed header or variable as a target holds it, which is told like one in an argument. */
function toldItem(type: SpecType, item: { name: string; value: string }): string {
  const { name, value } = item
  const isKey = isKeyValue(item)
  // Of what sync leaves out of an upload, a target tells no more than an address. What a reference
  // names, `shownTarget` tells.
  if (isLeftOutValue(item) || isReference(value) || value === '') {
    const told = toldValue(name, value, isKey)
    return told === null ? keyLine(type, item) : itemOf(type, name, told)
  }
  const kind = type === 'http' ? 'header' : 'variable'
  const lead = itemOf(type, name, '')
  return withoutBundleVersion(toldArg({ kind, name, flag: '', lead, value, isKey }))
}

/**
 * The value of an input as a target would hold it, after the input's prefix, or null for a key and
 * for a header that every client sends. One that looks like a key where none or an address belongs
 * counts too.
 */
export function plainInput(type: SpecType, input: NamedInput, value: string): string | null {
  const { name, secret, prefix = '' } = input
  if (isStandard(type, name)) return null
  const text = prefix + value
  const told = looksLikeSecretValue(value)
    ? null
    : toldValue(name, text, secret || isKeyValue({ name, value: text }))
  if (told !== null) return itemOf(type, name, told)
  return isForKey(input) && !isAddressName(name) ? null : keyLine(type, input)
}

/**
 * The headers or variables of a server, with only the names of those that are keys. Without
 * `given`, of an input that is for none only the start is known, which can name an address as well.
 */
function valuesOf(spec: McpSpec, given?: ReadonlyMap<string, GivenKey>): string[] {
  const { type } = spec
  const lines = (spec.type === 'http' ? spec.headers : spec.env).flatMap((item) => {
    if (isStandard(type, item.name)) return []
    if (!('input' in item)) return toldItem(type, item)
    const key = given?.get(item.name)
    // Of a key that the spec calls none by now, its user reads only that it is there.
    const secret = item.secret || isListOfKey(key?.targets ?? [])
    if (key) return plainInput(type, { ...item, secret }, key.value) ?? keyLine(type, item)
    if (isForKey(item)) return keyLine(type, item)
    return item.prefix ? itemOf(type, item.name, `${plainText(item.prefix)}…`) : []
  })
  return lines.sort()
}

/** The arguments of a command, with a mark or only the address in place of each key. */
const plainArgs = (args: readonly string[]): string[] =>
  argValues(sanitizeStdioArgs(args).args).map((arg) => withoutBundleVersion(toldArg(arg)))

function targetOf(spec: McpSpec, given?: ReadonlyMap<string, GivenKey>): string {
  if (spec.type === 'http') {
    return [URL.parse(spec.url)?.origin ?? spec.url, ...valuesOf(spec, given)].join('\n')
  }
  const args = withoutVersion(spec.command, plainArgs(spec.args))
  return JSON.stringify([
    valuesOf(spec, given),
    spec.runtime ?? null,
    plainText(spec.command),
    ...args,
  ])
}

/**
 * Where a server's keys go: the origin of its address with its headers, or what it runs with its
 * variables, since those can name an address that it connects to. Another key in one changes
 * nothing.
 */
export function mcpTargetOf(spec: McpSpec): string {
  return targetOf(spec)
}

/** Whether the command line of a server tells its user all that is new in where its keys go. */
export function isShownByCommand(spec: McpSpec, before: McpSpec | undefined): boolean {
  if (spec.type === 'http') return false
  const variables = valuesOf(spec)
  if (before) {
    const had = before.type === 'http' ? [] : valuesOf(before)
    return had.join('\n') === variables.join('\n')
  }
  // Nothing went to a server that is new, so what its keys are called is no news.
  return variables.every((variable) => variable.replace(/^[^=]*=/, '') === LEFT_OUT)
}

// These change how a text looks instead of showing in it.
const UNSEEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/** A text with all that is in it to be seen by the user who confirms it. */
const seenText = (text: string): string =>
  text.replace(UNSEEN, (char) =>
    char === '\n' ? '\\n' : `\\u{${char.codePointAt(0)!.toString(16)}}`,
  )

/** A target as its user reads it. */
export function mcpTargetText(target: string): string {
  if (!target.startsWith('[')) {
    const [origin = '', ...headers] = target.split('\n').map(seenText)
    return headers.length > 0 ? `${origin} (${headers.join(', ')})` : origin
  }
  try {
    const [env, , ...run] = JSON.parse(target) as [string[], unknown, ...string[]]
    return seenText([...env, ...run].join(' '))
  } catch {
    return seenText(target)
  }
}

/** What keys were given for, by their lists, as their user reads it. */
export function shownTargets(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat().filter(isTarget))].map(mcpTargetText)
}

/**
 * Where a server's keys go, line by line as the user who confirms them reads it: with the inputs
 * that are no keys, such as a host's name, and with the variables of this computer that its keys
 * name.
 */
export function shownTarget(
  { spec }: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): string[] {
  const variables = fixedKeysOf(spec).flatMap(({ name, value }) =>
    (value.match(REFERENCES) ?? []).map((variable) => seenText(`${name}: ${variable}`)),
  )
  const target = targetOf(spec, given)
  const lines = spec.type === 'http' ? target.split('\n').map(seenText) : [mcpTargetText(target)]
  return [...new Set([...lines, ...variables])]
}

/** The keys a spec itself holds, such as a header typed with its token or one in its address. */
export function fixedKeysOf(spec: McpSpec): FixedKey[] {
  const items = spec.type === 'http' ? spec.headers : spec.env
  const own = items.flatMap((item) => {
    if ('input' in item) return []
    const { name, value } = item
    const isHeader =
      spec.type === 'http' && (REFERENCE.test(value) || isSensitiveProviderHeader(name, value))
    const isKey = isKeyValue(item)
    const keys = isHeader
      ? headerKeys(value, isKey)
      : keysIn(value, isKey && spec.type !== 'http').map((key) => ({ value: key }))
    return keys.map((key, at) => ({ name: at === 0 ? name : `${name} ${at + 1}`, ...key }))
  })
  return [...own, ...(spec.type === 'http' ? urlKeys(spec.url) : argKeys(spec.args))]
}

/**
 * What the keys of `next` were given for when it takes the place of `previous`. A key that was
 * there keeps its list. Any other that its user typed is for the server as it is now, and one that
 * sync brought is for where the key went that it replaces. Nobody here gave any other key yet, nor
 * a reference to this computer's environment that came through sync or with a listing. Whether the
 * replaced one waited, `stored` tells too, the values of the server in the key store. Only what
 * differs from the present target is listed. The inputs, whose values are in that store, are
 * listed too, for a store that has no lists of its own yet.
 */
export function carriedKeyTargets(
  previous: MarketServer | undefined,
  next: MarketServer,
  isTyped: boolean,
  stored?: ReadonlyMap<string, GivenKey>,
): KeyTargets | undefined {
  // An update that changes a plugin's servers is approved as a whole.
  if (next.source === 'plugin') return undefined
  const here = mcpTargetOf(next.spec)
  const before = previous && mcpTargetOf(previous.spec)
  const given = new Map<string, readonly string[]>()
  const replaced = new Set<string>()
  const held = previous ? heldKeys(previous, stored) : []
  for (const { name, value } of previous ? fixedKeysOf(previous.spec) : []) {
    const targets = previous!.keyTargets?.[name] ?? [before!]
    const same = given.get(value)
    given.set(value, same ? same.filter((target) => targets.includes(target)) : targets)
    if (!held.includes(name)) replaced.add(name)
  }
  const targets: KeyTargets = {}
  const note = (name: string, list: readonly string[]): void => {
    if (list.length !== 1 || list[0] !== here) targets[name] = [...list]
  }
  for (const { name, value, isPlain = false } of fixedKeysOf(next.spec)) {
    const isText = !REFERENCE.test(value)
    const isOwn = isTyped ? isText || next.source === 'manual' : isPlain
    const isAlone = !canAddToLine(lineOf(next.spec), name, value)
    const inPlace = isText && isAlone && replaced.has(name) ? [before!] : []
    note(name, given.get(value) ?? (isOwn ? [here] : inPlace))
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
  const joined = Object.keys({ ...known, ...own }).map((name): [string, string[]] => {
    const both = [known[name], own[name]].filter((list) => list !== undefined)
    const before = (known[name] ?? []).filter(isTarget)
    // Cut at the end, unlike above, so that two computers with different lists come to rest.
    const list = [...new Set([...before, ...(own[name] ?? []).filter(isTarget)])]
    hasMore ||= Math.min(list.length, MAX_KEY_TARGETS) > before.length
    const mark = both.every((each) => each.includes(AS_HEADER)) ? [AS_HEADER] : []
    return [name, [...mark, ...list.slice(0, MAX_KEY_TARGETS)]]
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
 * The list of a value for a server as it is now, which can be the first to call it a key. Until
 * then one that a command takes goes along with it, while each header waits like a key: it is one
 * as far as anybody but its server can tell.
 */
export function listOfInput(spec: McpSpec | undefined, name: string, key: GivenKey): string[] {
  const { value, targets } = key
  const input = spec && specInputs(spec).find((each) => each.name === name)
  if (!input) return [...targets]
  const { secret, prefix = '' } = input
  if (
    secret ||
    isListOfKey(targets) ||
    looksLikeSecretValue(value) ||
    isKeyValue({ name, value: prefix + value })
  ) {
    return asKey(targets)
  }
  if (spec.type === 'http' || targets.includes(AS_HEADER)) {
    return [AS_HEADER, ...targets.filter(isTarget)]
  }
  return [mcpTargetOf(spec)]
}

/** The lists of the values that wait like keys, as other computers get them. */
export function targetsOfKeys(
  values: Readonly<Record<string, string>>,
  targets: KeyTargets,
): KeyTargets {
  return Object.fromEntries(
    Object.entries(targets).flatMap(([name, list]) =>
      Object.hasOwn(values, name) && markOf(list).length > 0
        ? [[name, list.filter((each) => each !== AS_KEY)]]
        : [],
    ),
  )
}

/**
 * Whether the key store has yet to see how a server changed. A value that is no key can name the
 * address that the keys beside it go to: one is for what its server is now, and one that its
 * server no longer takes is let go of.
 */
function isAhead(
  spec: McpSpec,
  here: string,
  given: ReadonlyMap<string, GivenKey> | undefined,
): boolean {
  const names = new Set(specInputs(spec).map(({ name }) => name))
  return [...(given ?? [])].some(([name, { value, targets }]) => {
    if (value === '' || isListOfKey(targets)) return false
    if (!names.has(name)) return targets.some(isTarget)
    return markOf(targets).length === 0 && !targets.includes(here)
  })
}

/** The keys that wait, each with the list that keeps it from what its server is now. */
export function waitingKeys(
  { spec, keyTargets }: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): { name: string; targets: readonly string[] }[] {
  const here = mcpTargetOf(spec)
  const known = isAhead(spec, here, given) ? [] : undefined
  const waiting = (name: string, targets: readonly string[] | undefined = known) =>
    targets && (known || !targets.includes(here))
      ? { name, targets: targets.filter((each) => each !== here) }
      : null
  const inputs = specInputs(spec).map(({ name }) => {
    const key = given?.get(name)
    const list = key && listOfInput(spec, name, key)
    return list && markOf(list).length > 0 ? waiting(name, list) : null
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
