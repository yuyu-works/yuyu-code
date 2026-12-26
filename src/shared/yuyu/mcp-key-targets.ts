// An MCP server's keys are for the address its user gave them for, or for the command they were
// given to. A sync, an edit, an update or a rollback can change either, so each key keeps what it
// was given for and goes nowhere else until its user confirms it.

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import {
  isLeftOutValue,
  isSensitiveProviderHeader,
  LEFT_OUT,
  looksLikeSecretValue,
  sanitizeStdioArgs,
} from '../left-out-values'
import { specInputs, type MarketServer, type McpSpec, type McpValue } from '../marketplace'
import { pluginVariables } from '../plugin-secret-refs'
import { NPX_PACKAGE } from '../mcp-fingerprint'
import {
  addressIn,
  argKeys,
  argValues,
  canAddToLine,
  headerKeys,
  innerHosts,
  isAddressName,
  isKeyName,
  isKeyValue,
  isMoreThanWord,
  isReference,
  isUnnamedKey,
  keysIn,
  namedAddress,
  toldArg,
  toldText,
  urlKeys,
  type FixedKey,
  type Mark,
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

/** A server as far as its target goes. */
type TargetServer = Pick<MarketServer, 'id' | 'spec'> & Partial<Pick<MarketServer, 'source'>>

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
 * asked for there. `server` is its server as it is here.
 */
export function targetsForKeyAlone(
  list: readonly string[],
  name: string,
  value: string,
  server: TargetServer | undefined,
): string[] {
  const here = server && mcpTargetOf(server)
  return list.filter((each) => {
    if (server && each === here) return !canAddToLine(lineOf(server.spec), name, value)
    // The name can be in what a target leaves untold.
    if (each.search(DIGEST) >= 0 && isMoreThanWord(value)) return false
    return !canAddToLine(lineOf(each), name, value)
  })
}

/** The list of a value that is asked for again. */
export function withoutTargets(list: readonly string[]): string[] {
  return list.filter((each) => !isTarget(each))
}

const withoutBundleVersion = (text: string): string => text.replace(BUNDLE_VERSION, '$1')

/** How what can be more than a key is told at each place of a server. */
type Marks = (place: string) => Mark

/** For the user of the server as it is now, who reads such a part as it is. */
const asItIs: Marks = () => (_, part) => part

const DIGEST = new RegExp(`${LEFT_OUT}#[\\da-f]{64}`, 'g')

/**
 * For a target, which is stored and sent: that such a part is another one now, and not what it was.
 * The server and the place count too, so nobody can tell that two of them have the same password.
 */
const digestsOf =
  (id: string): Marks =>
  (place) => {
    let nth = 0
    return (name, part, address) => {
      if (part === LEFT_OUT) return part
      const about = JSON.stringify([id, place, name, nth++, withoutBundleVersion(part)])
      const digest = `${LEFT_OUT}#${bytesToHex(sha256(utf8ToBytes(about)))}`
      return address === null ? digest : `${address} ${digest}`
    }
  }

const plainText = (text: string, mark: Mark): string => withoutBundleVersion(toldText(text, mark))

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
const keyLine = (
  type: SpecType,
  { name, prefix = '' }: { name: string; prefix?: string },
  mark: Mark,
): string => itemOf(type, name, plainText(prefix, mark) + LEFT_OUT)

/** A fixed header or variable as a target holds it, which is told like one in an argument. */
function toldItem(type: SpecType, item: { name: string; value: string }, mark: Mark): string {
  const { name, value } = item
  const isNamed = isKeyValue(item)
  // Of what sync leaves out of an upload, a target tells no more than an address. What a reference
  // names, `shownTarget` tells.
  if (isNamed && (isLeftOutValue(item) || isReference(value) || value === '')) {
    const address = namedAddress(name, value)
    if (address === null && addressIn(name, value) === null) return keyLine(type, item, mark)
    return itemOf(type, name, address ?? mark(name, value, null))
  }
  const kind = type === 'http' ? 'header' : 'variable'
  const lead = itemOf(type, name, '')
  const isKey = isNamed || isUnnamedKey(item)
  const read = { kind, name, flag: '', lead, value, isKey, isPlaced: !isNamed } as const
  return withoutBundleVersion(toldArg(read, mark))
}

/**
 * The value of an input as a target would hold it, after the input's prefix, or null for a key and
 * for a header that every client sends. One that looks like a key where none or an address belongs
 * counts too.
 */
export function plainInput(type: SpecType, input: NamedInput, value: string): string | null {
  const { name, secret, prefix = '' } = input
  if (isStandard(type, name)) return null
  const mark = asItIs(name)
  const text = prefix + value
  const isKey = secret || isKeyValue({ name, value: text })
  const told = isKey ? addressIn(name, text) : plainText(text, mark)
  if (told !== null && !looksLikeSecretValue(value)) return itemOf(type, name, told)
  return isForKey(input) && !isAddressName(name) ? null : keyLine(type, input, mark)
}

/**
 * The headers or variables of a server, with only the names of those that are keys. Without
 * `given`, of an input that is for none only the start is known, which can name an address as well.
 */
function valuesOf(spec: McpSpec, marks: Marks, given?: ReadonlyMap<string, GivenKey>): string[] {
  const { type } = spec
  const lines = (spec.type === 'http' ? spec.headers : spec.env).flatMap((item) => {
    if (isStandard(type, item.name)) return []
    const mark = marks(item.name)
    if (!('input' in item)) return toldItem(type, item, mark)
    const key = given?.get(item.name)
    // Of a key that the spec calls none by now, its user reads only that it is there.
    const secret = item.secret || isListOfKey(key?.targets ?? [])
    if (key) return plainInput(type, { ...item, secret }, key.value) ?? keyLine(type, item, mark)
    if (isForKey(item)) return keyLine(type, item, mark)
    return item.prefix ? itemOf(type, item.name, `${plainText(item.prefix, mark)}…`) : []
  })
  return lines.sort()
}

/** The arguments of a command, with a mark or only the address in place of each key. */
function plainArgs(command: string, args: readonly string[], marks: Marks): string[] {
  // Another computer has only a mark for what sync leaves out, so nothing more is told of it.
  const sent = sanitizeStdioArgs(args).args
  return argValues(args, command).map((arg, at) =>
    sent[at] === args[at] ? withoutBundleVersion(toldArg(arg, marks(`args[${at}]`))) : sent[at]!,
  )
}

function targetOf(spec: McpSpec, marks: Marks, given?: ReadonlyMap<string, GivenKey>): string {
  const values = valuesOf(spec, marks, given)
  if (spec.type === 'http') {
    const { url } = spec
    return [URL.parse(url)?.origin ?? url, ...innerHosts(url), ...values].join('\n')
  }
  const { command, runtime = null } = spec
  const args = withoutVersion(command, plainArgs(command, spec.args, marks))
  return JSON.stringify([values, runtime, plainText(command, marks('command')), ...args])
}

/**
 * Where a server's keys go: the origin of its address, and of each address in its path and its
 * parameters, with its headers, or what it runs with its variables, since those can name an address
 * that it connects to. Another key in one changes nothing.
 */
export function mcpTargetOf({ id, source, spec }: TargetServer): string {
  // Each installation has its own package directory. Compare the paths inside it.
  if (source === 'plugin' && spec.type === 'stdio') {
    const root = spec.env.find((item) => item.name === 'PLUGIN_ROOT')
    if (root && 'value' in root && root.value) {
      const portable = (text: string) => text.replaceAll(root.value, '${PLUGIN_ROOT}')
      return targetOf(
        {
          ...spec,
          command: portable(spec.command),
          args: spec.args.map(portable),
          env: spec.env.map((item) =>
            'value' in item ? { ...item, value: portable(item.value) } : item,
          ),
        },
        digestsOf(id),
      )
    }
  }
  return targetOf(spec, digestsOf(id))
}

/** Whether the command line of a server tells its user all that is new in where its keys go. */
export function isShownByCommand(
  { id, spec }: TargetServer,
  before: TargetServer | undefined,
): boolean {
  if (spec.type === 'http') return false
  const variables = valuesOf(spec, digestsOf(id))
  if (before) {
    const had = before.spec.type === 'http' ? [] : valuesOf(before.spec, digestsOf(before.id))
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
    const lines = target.replace(DIGEST, LEFT_OUT).split('\n')
    const [origin = '', ...headers] = lines.map(seenText)
    return headers.length > 0 ? `${origin} (${headers.join(', ')})` : origin
  }
  try {
    const [env, , ...run] = JSON.parse(target) as [string[], unknown, ...string[]]
    return seenText([...env, ...run].join(' ').replace(DIGEST, LEFT_OUT))
  } catch {
    return seenText(target)
  }
}

/** What keys were given for, by their lists, as their user reads it. */
export function shownTargets(lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat().filter(isTarget).map(mcpTargetText))]
}

/** Each referenced variable has its own approval, including in ordinary arguments and values. */
export function pluginReferences(server: Pick<MarketServer, 'source' | 'spec'>): string[] {
  return server.source === 'plugin'
    ? pluginVariables(server.spec).map((name) => '${' + name + '}')
    : []
}

/**
 * Where a server's keys go, line by line as the user who confirms them reads it: with the inputs
 * that are no keys, such as a host's name, and with the variables of this computer that its keys
 * name.
 */
export function shownTarget(
  server: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): string[] {
  const { spec } = server
  const variables = fixedKeysOf(spec).flatMap(({ name, value }) =>
    (value.match(REFERENCES) ?? []).map((variable) => seenText(`${name}: ${variable}`)),
  )
  const target = targetOf(spec, asItIs, given)
  const lines = spec.type === 'http' ? target.split('\n').map(seenText) : [mcpTargetText(target)]
  return [...new Set([...lines, ...variables, ...pluginReferences(server)])]
}

/** The keys a spec itself holds, such as a header typed with its token or one in its address. */
export function fixedKeysOf(spec: McpSpec): FixedKey[] {
  const items = spec.type === 'http' ? spec.headers : spec.env
  const own = items.flatMap((item) => {
    if ('input' in item) return []
    const { name, value } = item
    const isHeader =
      spec.type === 'http' && (REFERENCE.test(value) || isSensitiveProviderHeader(name, value))
    const isKey = isKeyValue(item) || isUnnamedKey(item)
    const keys = isHeader
      ? headerKeys(value, isKey)
      : keysIn(value, isKey && spec.type !== 'http').map((key) => ({ value: key }))
    return keys.map((key, at) => ({ name: at === 0 ? name : `${name} ${at + 1}`, ...key }))
  })
  return [...own, ...(spec.type === 'http' ? urlKeys(spec.url) : argKeys(spec.args, spec.command))]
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
  // The plugin service supplies the package approval. Runtime additions have no such approval.
  if (next.source === 'plugin') {
    const names = pluginReferences(next)
    if (!names.length) return undefined
    return Object.fromEntries(
      names.map((name) => [name, next.keyTargets?.[name] ?? previous?.keyTargets?.[name] ?? []]),
    )
  }
  const here = mcpTargetOf(next)
  const before = previous && mcpTargetOf(previous)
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
  const keyTargets =
    server.source === 'plugin' ? carriedKeyTargets(undefined, server, false) : server.keyTargets
  if (!keyTargets) return server
  return { ...server, keyTargets: confirmedTargets(keyTargets, mcpTargetOf(server), from) }
}

/**
 * The list of a value for a server as it is now, which can be the first to call it a key. Until
 * then one that a command takes goes along with it, while each header waits like a key: it is one
 * as far as anybody but its server can tell.
 */
export function listOfInput(
  server: TargetServer | undefined,
  name: string,
  key: GivenKey,
): string[] {
  const { value, targets } = key
  const input = server && specInputs(server.spec).find((each) => each.name === name)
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
  if (server.spec.type === 'http' || targets.includes(AS_HEADER)) {
    return [AS_HEADER, ...targets.filter(isTarget)]
  }
  return [mcpTargetOf(server)]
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

const changedLists = (
  lists: KeyTargets,
  change: (list: readonly string[]) => string[],
): KeyTargets =>
  Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, change(list)]))

/** In the place of a digest: that something else stood there, and not what. */
const UNTOLD = `${LEFT_OUT}#${'0'.repeat(64)}`

/**
 * A server as a paired device gets it. The device has what it is now anyway, while of what it was
 * its lists tell no digest. They stay in place, so that a key waits there as it does here, and goes
 * on waiting when the device brings back a server that it removed.
 */
export function withoutOldDigests(server: MarketServer): MarketServer {
  const { keyTargets } = server
  if (!keyTargets) return server
  const here = mcpTargetOf(server)
  const told = (each: string): string => (each === here ? each : each.replace(DIGEST, UNTOLD))
  return { ...server, keyTargets: changedLists(keyTargets, (list) => list.map(told)) }
}

/**
 * The lists as other computers get them, without what has a digest: there the key is asked for
 * once, while the computer that it was given on goes by its own list.
 */
export const withoutDigests = (lists: KeyTargets): KeyTargets =>
  changedLists(lists, (list) => list.filter((each) => each.search(DIGEST) < 0))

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
  server: MarketServer,
  given: ReadonlyMap<string, GivenKey> | undefined,
): { name: string; targets: readonly string[] }[] {
  const { spec, keyTargets } = server
  const here = mcpTargetOf(server)
  const known = isAhead(spec, here, given) ? [] : undefined
  const waiting = (name: string, targets: readonly string[] | undefined = known) =>
    targets && (known || !targets.includes(here))
      ? { name, targets: targets.filter((each) => each !== here) }
      : null
  const inputs = specInputs(spec).map(({ name }) => {
    const key = given?.get(name)
    const list = key && listOfInput(server, name, key)
    return list && markOf(list).length > 0 ? waiting(name, list) : null
  })
  const own = fixedKeysOf(spec).map(
    ({ name, value }) =>
      waiting(name, given?.get(value)?.targets) ?? waiting(name, keyTargets?.[name]),
  )
  const variables = pluginReferences(server).map((name) => waiting(name, keyTargets?.[name] ?? []))
  return [...inputs, ...own, ...variables].filter((key) => key !== null)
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
