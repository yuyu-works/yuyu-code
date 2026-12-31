import type { McpInstallEntry } from '@shared/mcp-discovery'
// `market-keys.json`: what the user filled in for the inputs of the servers the Marketplace
// installed, API tokens among them, and each OAuth server's sign-in, by server id. Kept apart from
// the settings, encrypted by the system in the desktop app, and in a file only the user can read
// either way; the daemon, which has no such encryption, keeps them in that file alone. Both go to
// the agent host only: a client learns which inputs are set, never what they hold, and nothing of
// a sign-in.

import { randomBytes, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isLocalBundleId } from '@shared/market-server-id'
import { stamped } from '@shared/file-stamp'
import { BOT_CHANNEL_CONNECTION_ID } from '@shared/plugin-bot-channels'
import { PLUGIN_ID } from '@shared/plugins'
import { PROVIDER_ID_RE, PROVIDER_MAX_COUNT } from '@shared/providers'
import { isHeldProviderQueries, type HeldProviderQueries } from '@shared/yuyu/key-origins'
import {
  confirmedTargets,
  fixedKeysOf,
  givenKeys,
  heldKeys,
  isListOfKey,
  keyTargetList,
  listOfInput,
  mcpTargetOf,
  plainInput,
  shownTarget,
  syncedTargets,
  targetsForKeyAlone,
  withKeyTarget,
  withoutTargets,
  type KeyTargets,
} from '@shared/yuyu/mcp-key-targets'
import {
  specInputs,
  type MarketKeyState,
  type MarketServer,
  type McpSpec,
} from '@shared/marketplace'
import { t, tEnglish } from './i18n'
import { earlyNames, fitEarly, withoutEarly } from './early-keys'
import { MarketKeyVersions } from './market-key-version'
import { MarketReplacementKeys, type DeviceEdit } from './market-replacement-keys'
import { quarantineFile, readJsonFile, writeFileAtomic } from './json-file'
import type { Logger } from './log'
import {
  acceptPluginClears,
  isAwaited,
  removeEmptiedFile,
  reservePluginClearRevision,
} from './sync/synced-files'
import { noteUnread } from './unread-files'
import type { IdentityCipher } from './remote-identity'
import { canProtectSecrets, openSecretJson } from './secret-storage'
import { MAX_MARKET_SERVERS } from './settings-schema'

/** The values of each server's inputs, by server id and input name, for the agent host alone. */
export type MarketKeyValues = Record<string, Record<string, string>>

export type PluginVersionCheck = (pluginId: string) => boolean

/** The whole store as `host:market-keys` carries it: input values, and OAuth sign-ins by server id. */
export interface MarketKeysPush {
  values: MarketKeyValues
  /** What each value was given for; a store with values but without these predates them. */
  keyTargets?: Record<string, KeyTargets>
  oauth: Record<string, string>
  agentEnv: Record<string, Record<string, string>>
  /** The secrets the plugins declare, by plugin id then key; only that plugin's script reads one. */
  pluginSecrets: Record<string, Record<string, string>>
  /** The secrets of Bots' webhook entries, by entry id, left out with none; they check calls alone. */
  botWebhookSecrets?: Record<string, string>
  /** Each Bot channel connection's credentials, by connection id, left out with none. */
  botChannelSecrets?: Record<string, Record<string, string>>
  /** The key that seals the backups of agents' MCP files, once one was asked for. */
  backupKey?: string
  /** Model provider API keys by provider id, left out with none; agent host memory only. */
  providerKeys?: Record<string, string>
  /** Held credentials stay local, separate from the API keys eligible for sync. */
  providerQueries?: Record<string, HeldProviderQueries>
  /** The addresses each provider key was entered for; one without an entry predates them. */
  providerKeyAddresses?: Record<string, string[]>
  /** True when provider keys are stored in an unencrypted owner-only file (e.g. daemon). */
  providerKeysPlainText?: boolean
}

// Version 1 held only the input values.
const VERSION = 3
const FILE_MODE = 0o600
/** The most a value may hold, in UTF-8 bytes. */
export const MAX_KEY_BYTES = 8192
const MAX_SERVER_ID = 200
const MAX_INPUT_NAME = 128
const MAX_INPUTS = 64
// Settings allow 200 servers, but Undo and sync can temporarily add more until recovery prunes them.
const MAX_STORED_MCP_SERVERS = 1000
/** The most plugins that may keep secrets. */
const MAX_SECRET_PLUGINS = 1000
/** The most webhook entries whose secrets may be kept. */
const MAX_WEBHOOK_SECRETS = 2000
const WEBHOOK_ID = /^[A-Za-z0-9_-]{16,64}$/
/** The most Bot channel connections whose credentials may be kept. */
const MAX_CHANNEL_CONNECTIONS = 1000
/** The most credentials one connection keeps. */
const MAX_CHANNEL_FIELDS = 16
/** The most addresses one model provider key is kept for. */
const MAX_KEY_ADDRESSES = 64
const MAX_SEALED_CHARS = 64 * 1024 * 1024
/** The most a server's OAuth sign-in may hold, in UTF-8 bytes. */
export const MAX_OAUTH_BYTES = 64 * 1024

export function marketKeysFile(dataPath: string): string {
  return join(dataPath, 'market-keys.json')
}

/** A call refused, with the code a device is answered: bad input, or a store that cannot keep keys. */
export class MarketKeysError extends Error {
  constructor(
    readonly code: 'invalid_params' | 'unavailable',
    message: string,
  ) {
    super(message)
    this.name = 'MarketKeysError'
  }
}

const invalid = (message: string): MarketKeysError => new MarketKeysError('invalid_params', message)

type Keys = Map<string, Map<string, string>>

/** What each value was given for, with a list for every one of them; see `givenKeys` for others. */
type Targets = Map<string, Map<string, string[]>>

/** What the store holds: input values, and the agent host's opaque OAuth sign-in per server. */
interface Contents {
  early?: Record<string, string[]>
  keys: Keys
  targets: Targets
  oauth: Map<string, string>
  agentEnv: Map<string, Map<string, string>>
  pluginSecrets: Keys
  botWebhookSecrets: Map<string, string>
  botChannelSecrets: Keys
  backupKey: string | null
  providerKeys: Map<string, string>
  providerQueries: Map<string, HeldProviderQueries>
  providerKeyAddresses: Map<string, string[]>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type ValueProblem = 'empty' | 'tooLarge' | 'nul' | 'lineBreak'

/** A value an input may hold; a header's must stay on one line, which would else start another. */
function valueProblem(value: string, header: boolean): ValueProblem | null {
  if (value.length === 0) return 'empty'
  if (Buffer.byteLength(value, 'utf8') > MAX_KEY_BYTES) return 'tooLarge'
  if (value.includes('\0')) return 'nul'
  if (header && /[\r\n]/.test(value)) return 'lineBreak'
  return null
}

function profileField(name: string, value: string) {
  const match = /^(:v2:[0-9a-f]{64}:)([0-9]{16})-[0-9a-f-]{36}$/.exec(name)
  if (!match || typeof value !== 'string' || !value.trim() || valueProblem(value, true)) return
  const version = Number(match[2])
  if (!Number.isSafeInteger(version) || version <= 0 || version >= Number.MAX_SAFE_INTEGER) return
  return { prefix: match[1]!, name, version, value }
}

function profileFields(values: Record<string, string>) {
  const fields = new Map<string, NonNullable<ReturnType<typeof profileField>>>()
  for (const [name, value] of Object.entries(values)) {
    if (!name.startsWith(':v2:')) continue
    const field = profileField(name, value)
    if (!field || fields.has(field.prefix)) throw new Error(t('marketKeys.pluginConflict'))
    fields.set(field.prefix, field)
  }
  return fields
}

// The choice selects legacy keys and overlapping fields. Independent fields
// travel with the snapshot, but only local profile receipts grant read access.
export function resolveProfileFields(
  local: Record<string, string>,
  remote: Record<string, string>,
  choice: 'local' | 'remote',
) {
  const chosen = { ...(choice === 'local' ? local : remote) }
  const selected = profileFields(chosen)
  for (const peer of profileFields(choice === 'local' ? remote : local).values()) {
    const current = selected.get(peer.prefix)
    if (!current) {
      chosen[peer.name] = peer.value
      continue
    }
    // Reissue only an explicit local edit. The vault checks remote versions
    // against the live snapshot in its write queue.
    if (
      choice === 'remote' ||
      current.version > peer.version ||
      (current.name === peer.name && current.value === peer.value)
    )
      continue
    const version = Math.max(Date.now(), peer.version + 1)
    if (version >= Number.MAX_SAFE_INTEGER) throw new Error(t('marketKeys.pluginConflict'))
    delete chosen[current.name]
    chosen[current.prefix + String(version).padStart(16, '0') + '-' + randomUUID()] = current.value
  }
  return chosen
}

// Persist each accepted version in the encrypted vault as soon as it arrives.
// A script may not read the field before the next snapshot or restart.
function mergeProfileSecrets(
  previous: Map<string, string> | undefined,
  incoming: Record<string, string>,
): Record<string, string> {
  const fields = new Map<string, { name: string; version: number; value: string }>()
  const ordinary: [string, string][] = []
  const accept = (name: string, value: string) => {
    const field = profileField(name, value)
    if (!field) return
    const current = fields.get(field.prefix)
    if (!current || field.version > current.version) fields.set(field.prefix, field)
  }
  for (const [name, value] of previous ?? []) if (name.startsWith(':v2:')) accept(name, value)
  for (const [name, value] of Object.entries(incoming)) {
    if (name.startsWith(':v2:')) accept(name, value)
    else ordinary.push([name, value])
  }
  if (fields.size + ordinary.length > MAX_INPUTS && fields.size)
    return Object.fromEntries(previous ?? [])
  const merged = Object.fromEntries(ordinary)
  for (const { name, value } of fields.values()) merged[name] = value
  return merged
}

/** A value's problem as the error says it, for the input it was meant for. */
function valueProblemText(problem: ValueProblem, name: string): string {
  switch (problem) {
    case 'empty':
      return t('marketKeys.valueEmpty', { name })
    case 'tooLarge':
      return t('marketKeys.valueTooLarge', { name, bytes: MAX_KEY_BYTES })
    case 'nul':
      return t('marketKeys.valueNul', { name })
    case 'lineBreak':
      return t('marketKeys.valueLineBreak', { name })
  }
}

/** Why a keys file is read but never written this run. */
type ReadOnly = 'unreadable' | 'newer' | 'undecryptable'

function readOnlyText(reason: ReadOnly, say: typeof t = t): string {
  switch (reason) {
    case 'unreadable':
      return say('marketKeys.unreadable')
    case 'newer':
      return say('marketKeys.newer')
    case 'undecryptable':
      return say('marketKeys.undecryptable')
  }
}

/** The inputs of a spec by name, with whether each is a header. */
function inputsOf(spec: McpSpec): Map<string, boolean> {
  return new Map(specInputs(spec).map((input) => [input.name, spec.type === 'http']))
}

function parseValues(raw: unknown, limit?: number): Keys | null {
  if (!isRecord(raw)) return null
  const entries = Object.entries(raw)
  if (limit && entries.length > limit) return null
  const keys: Keys = new Map()
  for (const [id, inputs] of entries) {
    if (id.length === 0 || id.length > MAX_SERVER_ID || !isRecord(inputs)) return null
    const values = Object.entries(inputs)
    if (limit && values.length > MAX_INPUTS) return null
    const kept = new Map<string, string>()
    for (const [name, value] of values) {
      if (name.length === 0 || name.length > MAX_INPUT_NAME || typeof value !== 'string') {
        return null
      }
      if (value.length === 0 || Buffer.byteLength(value, 'utf8') > MAX_KEY_BYTES) return null
      kept.set(name, value)
    }
    if (kept.size > 0) keys.set(id, kept)
  }
  return keys
}

function parseTargets(raw: unknown, keys: Keys): Targets {
  const byId = isRecord(raw) ? raw : {}
  return new Map(
    [...new Set([...keys.keys(), ...Object.keys(byId)])].map((id) => {
      const lists = isRecord(byId[id]) ? byId[id] : {}
      const names = new Set([...(keys.get(id)?.keys() ?? []), ...Object.keys(lists)])
      return [id, new Map([...names].map((name) => [name, keyTargetList(lists[name])]))]
    }),
  )
}

/** The lists of `inputs` for their server as it is now, each with what `given` says of it. */
function inputTargets(
  server: MarketServer | undefined,
  inputs: ReadonlyMap<string, string>,
  given: (name: string, value: string) => string[],
): Map<string, string[]> {
  return new Map(
    [...inputs].map(([name, value]) => [
      name,
      listOfInput(server, name, { value, targets: given(name, value) }),
    ]),
  )
}

/**
 * For a store from before these: each value is for its server as the settings have known it. One
 * that its server has no input for is for nothing, so it goes without a question.
 */
function firstTargets(keys: Keys, servers: readonly MarketServer[]): Targets {
  return new Map(
    [...keys].map(([id, inputs]) => {
      const server = servers.find((each) => each.id === id)
      const declared = server && inputsOf(server.spec)
      const here = server ? [mcpTargetOf(server)] : []
      const given = (name: string): string[] =>
        server?.keyTargets?.[name] ?? (declared?.has(name) ? here : [])
      return [id, inputTargets(server, inputs, given)]
    }),
  )
}

/**
 * The inputs that are no keys, or name an address, where a server gets something else than before:
 * it was `previous`, or nobody here knows what it was, and `inputs` replace the values in `before`.
 */
function movedInputs(
  { spec }: MarketServer,
  previous: McpSpec | undefined,
  before: Pick<HeldServer, 'keys' | 'targets'>,
  inputs: ReadonlyMap<string, string>,
): string[] {
  const { keys, targets } = before
  const declared = new Map(specInputs(spec).map((input) => [input.name, input]))
  const had = previous && inputsOf(previous)
  return [...new Set([...(keys?.keys() ?? []), ...inputs.keys()])].filter((name) => {
    const input = declared.get(name)
    const told = (value: string | undefined, secret: boolean): string | null =>
      value === undefined ? null : plainInput(spec.type, { ...input, name, secret }, value)
    const list = targets?.get(name) ?? []
    // A value gets its list from the first server here that takes it.
    const isNew = had ? !had.has(name) : list.length === 0
    // One that was no key counts as such until now, also when its server just began to call it one.
    const wasKey = input?.secret !== false && isListOfKey(list)
    const was = isNew ? null : told(keys?.get(name), wasKey)
    return was !== (input ? told(inputs.get(name), input.secret) : null)
  })
}

/**
 * What the keys of a server were given for after such a change. One that stays keeps its list. A
 * server can take its address from another input, so the keys beside one that moved are asked for
 * again.
 */
function nextTargets(
  server: MarketServer | undefined,
  previous: McpSpec | undefined,
  before: Pick<HeldServer, 'keys' | 'targets'>,
  inputs: ReadonlyMap<string, string>,
  given: (name: string, kept: string[] | undefined) => string[],
): Map<string, string[]> {
  const { keys, targets } = before
  const moved = server ? movedInputs(server, previous, before, inputs) : []
  const next = inputTargets(server, inputs, (name, value) => {
    const list = targets?.get(name) ?? []
    const changed = moved.some((each) => each !== name)
    const kept = changed && server && inputsOf(server.spec).has(name) ? withoutTargets(list) : list
    return given(name, keys?.get(name) === value ? kept : undefined)
  })
  for (const { value } of server ? fixedKeysOf(server.spec) : []) {
    const list = moved.length > 0 ? [] : targets?.get(value)
    if (list && !next.has(value)) next.set(value, list)
  }
  return next
}

/**
 * The list a value came with. While the server here has no input for one that came along, they are
 * for a server that is still to come, so none of them is let go to the one that is here.
 */
function listsFrom(
  server: MarketServer | undefined,
  names: Iterable<string>,
  lists: (name: string) => string[] | undefined,
): (name: string) => string[] | undefined {
  const declared = server && inputsOf(server.spec)
  if (!declared || [...names].every((name) => declared.has(name))) return lists
  return (name) => (declared.has(name) ? withoutTargets(lists(name) ?? []) : lists(name))
}

/** The entry of `id`, which is left out with nothing in it. */
function put<T>(map: Map<string, Map<string, T>>, id: string, entry: Map<string, T>): void {
  if (entry.size > 0) map.set(id, entry)
  else map.delete(id)
}

/** An OAuth sign-in as the agent host gives it: JSON text, and not too large. */
function isOAuthState(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  if (Buffer.byteLength(value, 'utf8') > MAX_OAUTH_BYTES) return false
  try {
    JSON.parse(value)
    return true
  } catch {
    return false
  }
}

function parseWebhookSecrets(raw: unknown): Map<string, string> | null {
  if (!isRecord(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length > MAX_WEBHOOK_SECRETS) return null
  const secrets = new Map<string, string>()
  for (const [id, secret] of entries) {
    if (!WEBHOOK_ID.test(id) || typeof secret !== 'string') return null
    if (secret.length === 0 || Buffer.byteLength(secret, 'utf8') > MAX_KEY_BYTES) return null
    secrets.set(id, secret)
  }
  return secrets
}

function parseProviderKeys(raw: unknown): Map<string, string> | null {
  if (!isRecord(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length > PROVIDER_MAX_COUNT) return null
  const secrets = new Map<string, string>()
  for (const [id, secret] of entries) {
    if (!PROVIDER_ID_RE.test(id) || typeof secret !== 'string') return null
    if (secret.length === 0 || Buffer.byteLength(secret, 'utf8') > MAX_KEY_BYTES) return null
    if (/[\r\n\0]/.test(secret)) return null
    secrets.set(id, secret)
  }
  return secrets
}

function parseProviderQueries(raw: unknown): Map<string, HeldProviderQueries> | null {
  if (!isRecord(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length > PROVIDER_MAX_COUNT) return null
  const queries = new Map<string, HeldProviderQueries>()
  for (const [id, held] of entries) {
    if (!PROVIDER_ID_RE.test(id) || !isHeldProviderQueries(held)) return null
    if (Object.values(held).some((value) => valueProblem(value, true))) return null
    queries.set(id, { ...held })
  }
  return queries
}

/** A valid list of addresses, or an empty one, which leaves the key to be confirmed. */
function keyAddresses(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MAX_KEY_ADDRESSES) return []
  const texts = raw.filter((each): each is string => typeof each === 'string' && each.length > 0)
  if (texts.length !== raw.length || texts.some((each) => each.length > MAX_KEY_BYTES)) return []
  return [...new Set(texts)].sort()
}

function parseKeyAddresses(
  raw: unknown,
  providerKeys: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const addresses = new Map<string, string[]>()
  if (!isRecord(raw)) return addresses
  for (const [id, list] of Object.entries(raw)) {
    if (providerKeys.has(id)) addresses.set(id, keyAddresses(list))
  }
  return addresses
}

function parseChannelSecrets(raw: unknown): Keys | null {
  const secrets = parseValues(raw, MAX_CHANNEL_CONNECTIONS)
  if (!secrets) return null
  for (const [id, values] of secrets) {
    if (!BOT_CHANNEL_CONNECTION_ID.test(id) || values.size > MAX_CHANNEL_FIELDS) return null
  }
  return secrets
}

function parseOAuth(raw: unknown): Map<string, string> | null {
  if (!isRecord(raw)) return null
  const entries = Object.entries(raw)
  const oauth = new Map<string, string>()
  for (const [id, state] of entries) {
    if (id.length === 0 || id.length > MAX_SERVER_ID || !isOAuthState(state)) return null
    oauth.set(id, state)
  }
  return oauth
}

/** What a file of `version` holds: version 1 kept the input values alone. */
function parseContents(
  raw: unknown,
  version: 1 | 2 | 3,
  servers: readonly MarketServer[] | null,
  empty: Contents,
): Contents | null {
  // Without the servers nothing tells what a value from before the lists was for, so it gets none.
  const first = (keys: Keys): Targets => (servers ? firstTargets(keys, servers) : new Map())
  if (version === 1) {
    const keys = parseValues(raw)
    return keys && { ...empty, keys, targets: first(keys) }
  }
  if (!isRecord(raw)) return null
  const keys = parseValues(raw.values)
  const oauth = parseOAuth(raw.oauth)
  const agentEnv = version === 3 ? parseValues(raw.agentEnv, MAX_MARKET_SERVERS) : new Map()
  // Added within version 3: a file without it holds none.
  const pluginSecrets =
    raw.pluginSecrets === undefined ? new Map() : parseValues(raw.pluginSecrets, MAX_SECRET_PLUGINS)
  const botWebhookSecrets =
    raw.botWebhookSecrets === undefined ? new Map() : parseWebhookSecrets(raw.botWebhookSecrets)
  const botChannelSecrets =
    raw.botChannelSecrets === undefined ? new Map() : parseChannelSecrets(raw.botChannelSecrets)
  // Added within version 3 as well: 32 bytes in base64.
  const backupKey = raw.backupKey === undefined ? null : raw.backupKey
  if (backupKey !== null && !isBackupKey(backupKey)) return null
  const providerKeys =
    raw.providerKeys === undefined ? new Map() : parseProviderKeys(raw.providerKeys)
  const providerQueries =
    raw.providerQueries === undefined ? new Map() : parseProviderQueries(raw.providerQueries)
  return (
    keys &&
    oauth &&
    agentEnv &&
    pluginSecrets &&
    botWebhookSecrets &&
    botChannelSecrets &&
    providerKeys &&
    providerQueries && {
      keys,
      targets: raw.keyTargets === undefined ? first(keys) : parseTargets(raw.keyTargets, keys),
      oauth,
      agentEnv,
      pluginSecrets,
      botWebhookSecrets,
      botChannelSecrets,
      backupKey,
      providerKeys,
      providerQueries,
      providerKeyAddresses: parseKeyAddresses(raw.providerKeyAddresses, providerKeys),
    }
  )
}

function isBackupKey(value: unknown): value is string {
  return (
    typeof value === 'string' && Buffer.from(value, 'base64').length === 32 && value.length === 44
  )
}

function contentsObject({
  early,
  keys,
  targets,
  oauth,
  agentEnv,
  pluginSecrets,
  botWebhookSecrets,
  botChannelSecrets,
  backupKey,
  providerKeys,
  providerQueries,
  providerKeyAddresses,
}: Contents): MarketKeysPush {
  const keyTargets = toObject(targets)
  for (const [id, names] of Object.entries(early ?? {}))
    for (const name of names) if (keyTargets[id]?.[name]?.length === 0) delete keyTargets[id]![name]
  return {
    values: toObject(keys),
    ...(targets.size > 0 ? { keyTargets } : {}),
    oauth: Object.fromEntries(oauth),
    agentEnv: toObject(agentEnv),
    pluginSecrets: toObject(pluginSecrets),
    ...(botWebhookSecrets.size > 0
      ? { botWebhookSecrets: Object.fromEntries(botWebhookSecrets) }
      : {}),
    ...(botChannelSecrets.size > 0 ? { botChannelSecrets: toObject(botChannelSecrets) } : {}),
    ...(backupKey ? { backupKey } : {}),
    ...(providerKeys.size > 0 ? { providerKeys: Object.fromEntries(providerKeys) } : {}),
    ...(providerQueries.size > 0
      ? {
          providerQueries: Object.fromEntries(
            [...providerQueries].map(([id, held]) => [id, { ...held }]),
          ),
        }
      : {}),
    ...(providerKeyAddresses.size > 0
      ? { providerKeyAddresses: Object.fromEntries(providerKeyAddresses) }
      : {}),
  }
}

/** Whether a server signs in with OAuth, so the store may keep a sign-in for it. */
function signsIn(server: MarketServer): boolean {
  return server.spec.type === 'http' && server.spec.oauth !== undefined
}

function toObject<T>(byServer: Map<string, Map<string, T>>): Record<string, Record<string, T>> {
  return Object.fromEntries(
    [...byServer].map(([id, inputs]) => [id, Object.fromEntries(inputs)] as const),
  )
}

/**
 * The contents without the keys of servers and inputs the settings no longer have, nor the sign-in
 * of a server that is gone or no longer signs in with OAuth. `known` are the specs of the servers
 * that the contents were last made for.
 */
function pruned(
  store: Contents,
  servers: readonly MarketServer[],
  known: ReadonlyMap<string, string> | null,
): Contents {
  const { keys, targets, oauth } = store
  const early = earlyNames(store, servers, store.early ?? {})
  const next: Contents = { ...store, early, keys: new Map(), targets: new Map(), oauth: new Map() }
  for (const server of servers) {
    const before = { keys: keys.get(server.id), targets: targets.get(server.id) }
    const declared = inputsOf(server.spec)
    const waiting = early[server.id] ?? []
    const keep = (name: string) => declared.has(name) || waiting.includes(name)
    const kept = new Map([...(before.keys ?? [])].filter(([name]) => keep(name)))
    const previous = knownSpec(known, server.id)
    // What was here before its server came all at once, so each list holds beside the others.
    const isFirst = known !== null && !previous
    const own = listsFrom(server, before.keys?.keys() ?? [], (name) => before.targets?.get(name))
    const given = (name: string, list: string[] = []): string[] =>
      isFirst ? (own(name) ?? []) : list
    put(next.keys, server.id, kept)
    put(next.targets, server.id, nextTargets(server, previous, before, kept, given))
    const state = oauth.get(server.id)
    if (state !== undefined && (signsIn(server) || waiting.includes('')))
      next.oauth.set(server.id, state)
  }
  for (const id of Object.keys(early)) {
    if (servers.some((server) => server.id === id)) continue
    if (known?.has(id)) {
      delete early[id]
      continue
    }
    if (keys.has(id)) next.keys.set(id, keys.get(id)!)
    if (targets.has(id)) next.targets.set(id, targets.get(id)!)
    if (oauth.has(id)) next.oauth.set(id, oauth.get(id)!)
  }
  fitEarly(next, early, MAX_MARKET_SERVERS, MAX_INPUTS)
  return next
}

function sameContents(a: Contents, b: Contents): boolean {
  if (!isDeepStrictEqual(a.early ?? {}, b.early ?? {})) return false
  return JSON.stringify(contentsObject(a)) === JSON.stringify(contentsObject(b))
}

/** A patch's shape, before it is checked against the server it names. */
function parsePatch(raw: unknown): {
  serverId: string
  values: [string, string | null][]
  target?: string
  typedAt?: number
} {
  if (!isRecord(raw)) throw invalid('The keys must be an object')
  const allowed = ['serverId', 'values', 'target', 'typedAt']
  const extra = Object.keys(raw).find((key) => !allowed.includes(key))
  if (extra) throw invalid(`Unknown field "${extra}"`)
  const { serverId, values, target, typedAt } = raw
  if (typeof serverId !== 'string' || serverId.length === 0 || serverId.length > MAX_SERVER_ID) {
    throw invalid('"serverId" must name a server')
  }
  if (target !== undefined && typeof target !== 'string') throw invalid('"target" must be a string')
  if (typedAt !== undefined && typeof typedAt !== 'number') {
    throw invalid('"typedAt" must be a time')
  }
  if (!isRecord(values)) throw invalid('"values" must be an object')
  const entries = Object.entries(values)
  if (entries.length > MAX_INPUTS) throw invalid(`"values" may set at most ${MAX_INPUTS} inputs`)
  for (const [name, value] of entries) {
    if (value !== null && typeof value !== 'string') {
      throw invalid(`"values.${name}" must be a string, or null to clear it`)
    }
  }
  return {
    serverId,
    values: entries as [string, string | null][],
    ...(target === undefined ? {} : { target }),
    ...(typedAt === undefined ? {} : { typedAt }),
  }
}

/**
 * How long the keys and sign-in of an uninstalled server are held, in memory only, so Undo of the
 * uninstall brings the server back as it was.
 */
export const UNINSTALL_HOLD_MS = 10 * 60_000

/** The keys and sign-in of an uninstalled server, held for Undo. */
interface HeldServer {
  /** The server's spec as it was, so only that same server takes them back. */
  spec: string
  keys: Map<string, string> | undefined
  targets: Map<string, string[]> | undefined
  oauth: string | undefined
  at: number
}

function specOf(server: MarketServer): string {
  return JSON.stringify(server.spec)
}

function knownSpec(known: ReadonlyMap<string, string> | null, id: string): McpSpec | undefined {
  const spec = known?.get(id)
  return spec === undefined ? undefined : (JSON.parse(spec) as McpSpec)
}

/** How long a device may not know yet that a server sends its keys elsewhere. */
export const MOVE_NOTICE_MS = 10 * 60_000

/** When a server last began to send its keys elsewhere, and the devices that know. */
interface Move {
  at: number
  /** The last time that was by an input, which the target of a typed key does not tell. */
  inputAt: number
  told: Set<string>
}

export interface MarketKeysOptions {
  file: string
  cipher: IdentityCipher
  /** Keeps keys in the file alone where the system cannot encrypt them: the daemon's way. */
  plainTextAllowed: boolean
  /** The servers the settings keep now; null while the settings could not be read. */
  servers(): readonly MarketServer[] | null
  /** The contents changed, for the agent host, which is sent them whole. */
  changed(contents: MarketKeysPush): void
  log: Logger
  now?: () => number
  /** Tests can exercise the sealed file limit with a small vault. */
  maxSealedChars?: number
}

function changedInputs(
  server: MarketServer,
  before: ReadonlyMap<string, string> | undefined,
  values: readonly [string, string | null][],
): Map<string, string> {
  const declared = inputsOf(server.spec)
  const inputs = new Map(before)
  for (const [name, value] of values) {
    const header = declared.get(name)
    if (header === undefined) throw invalid(`"${server.name}" has no input "${name}"`)
    if (value === null) {
      inputs.delete(name)
      continue
    }
    const problem = valueProblem(value, header)
    if (problem) throw invalid(valueProblemText(problem, name))
    if (!inputs.has(name) && inputs.size >= MAX_INPUTS) {
      const extra = [...inputs.keys()].find((key) => !declared.has(key))
      if (extra) inputs.delete(extra)
      else throw invalid(`"values" may keep at most ${MAX_INPUTS} inputs`)
    }
    inputs.set(name, value)
  }
  return inputs
}

/** Owns `market-keys.json`. Every change runs in turn, so none is lost to another. */
export class MarketKeys {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly pendingProviderRemovals = new Set<string>()
  private readonly previewVersions = new Map<string, string>()
  private writingPlugin: string | undefined
  private readonly pendingPluginRemovals = new Set<string>()
  // Local to the vault. A missing, unreadable or quarantined file proves no deletion.
  private clearedPlugins = new Set<string>()
  private clearRevision?: string
  /** The servers the settings kept at the last prune, by id, with their specs; null before one. */
  private known: Map<string, string> | null = null
  readonly versions = new MarketKeyVersions()
  /** The servers that lately began to send their keys elsewhere, by id. */
  private readonly moves = new Map<string, Move>()
  /** The device whose change of the settings is being made. */
  private editor: DeviceEdit | undefined
  private readonly replacements = new MarketReplacementKeys(this.versions)
  /** The keys and sign-in of servers uninstalled lately, by id. */
  private readonly held = new Map<string, HeldServer>()

  private constructor(
    private readonly options: MarketKeysOptions,
    private contents: Contents,
    /** Why the file is not written this run, as when this system cannot decrypt it now. */
    private readOnly: ReadOnly | null,
    private storedPlainText: boolean,
    /** The settings that had the servers were lost, so a key without its server is kept. */
    private awaitsServers: boolean,
  ) {}

  static async load(options: MarketKeysOptions): Promise<MarketKeys> {
    const { file, cipher, log, maxSealedChars = MAX_SEALED_CHARS } = options
    const read = await readJsonFile(file)
    let contents: Contents = {
      keys: new Map(),
      targets: new Map(),
      oauth: new Map(),
      agentEnv: new Map(),
      pluginSecrets: new Map(),
      botWebhookSecrets: new Map(),
      botChannelSecrets: new Map(),
      backupKey: null,
      providerKeys: new Map(),
      providerQueries: new Map(),
      providerKeyAddresses: new Map(),
    }
    let storedPlainText = false
    let readOnly: ReadOnly | null = null
    let resave = false
    let storedClears: unknown
    const parse = (raw: unknown, version: 1 | 2 | 3) => {
      const servers = options.servers()
      const parsed = parseContents(raw, version, servers, contents)
      if (parsed) {
        const saved = version !== 1 && isRecord(raw) ? raw.early : undefined
        parsed.early = earlyNames(parsed, servers, saved)
        if (!fitEarly(parsed, parsed.early, MAX_STORED_MCP_SERVERS, MAX_INPUTS)) return null
        resave = !isDeepStrictEqual(saved ?? {}, parsed.early)
      }
      if (parsed && version === VERSION && isRecord(raw)) {
        storedClears = raw.clearedPlugins
        // Written down at once: a later start would take a changed address for the one they had.
        resave ||= parsed.targets.size > 0 && raw.keyTargets === undefined
      }
      return parsed
    }
    const quarantine = async (reason: string): Promise<void> => {
      log.warn(`${file} is invalid: ${reason}`)
      try {
        log.warn(`Moved the invalid file to ${await quarantineFile(file)}`)
      } catch (error) {
        log.error(`Could not move the invalid ${file} aside`, error)
        readOnly = 'unreadable'
      }
    }
    // The parser's message quotes the text, which holds keys.
    if (read.kind === 'unreadable') {
      await quarantine('not JSON')
    } else if (read.kind === 'failed') {
      log.error(`Could not read ${file}: ${read.reason}; it stays as it is, its keys not used`)
      readOnly = 'unreadable'
    } else if (read.kind === 'ok') {
      const raw = read.value
      const version = isRecord(raw) ? raw.version : undefined
      // Version 1 kept its contents under `values`.
      const stored = isRecord(raw) ? (version === 1 ? raw.values : raw.contents) : undefined
      if (typeof version === 'number' && version > VERSION) {
        log.warn(`${file} comes from a newer version of Kettu; its keys are not used`)
        readOnly = 'newer'
      } else if (
        !isRecord(raw) ||
        (version !== 1 && version !== 2 && version !== VERSION) ||
        typeof raw.encrypted !== 'boolean'
      ) {
        await quarantine('not a keys file')
      } else if (!raw.encrypted) {
        const parsed = parse(stored, version)
        if (parsed) {
          contents = parsed
          storedPlainText = true
        } else await quarantine('the values are not valid')
        // Encrypted from now on where the system can.
        resave ||= parsed !== null && (version !== VERSION || !options.plainTextAllowed)
      } else {
        const opened = await openSecretJson(cipher, stored, maxSealedChars)
        if (opened.kind === 'unavailable') {
          log.warn('System keyring unavailable. Keeping market-keys.json read-only.')
          readOnly = 'undecryptable'
        } else {
          const parsed = opened.kind === 'ok' ? parse(opened.value, version) : null
          if (opened.kind === 'ok' && parsed) {
            contents = parsed
            resave ||= opened.shouldReEncrypt || version !== VERSION
          } else await quarantine('the values are not valid')
        }
      }
    }
    const store = new MarketKeys(
      options,
      contents,
      readOnly,
      storedPlainText,
      await isAwaited(dirname(file), 'settings.json'),
    )
    const clears =
      isRecord(storedClears) &&
      storedClears.source === 'user' &&
      typeof storedClears.revision === 'string' &&
      Array.isArray(storedClears.plugins) &&
      storedClears.plugins.length <= MAX_SECRET_PLUGINS
        ? { revision: storedClears.revision, plugins: storedClears.plugins }
        : undefined
    if (!readOnly) {
      const accepted = await acceptPluginClears(dirname(file), clears?.revision).catch(() => false)
      if (accepted && clears) {
        store.clearRevision = clears.revision
        for (const id of clears.plugins) {
          if (typeof id === 'string' && PLUGIN_ID.test(id) && !contents.pluginSecrets.has(id)) {
            store.clearedPlugins.add(id)
          }
        }
      }
    }
    if (resave && !readOnly) {
      void store
        .run(() => store.save(store.contents))
        .catch((error: unknown) => {
          log.error(`Could not write ${file}`, error)
        })
    }
    if (read.kind === 'failed') noteUnread(file, () => store.retry())
    store.prune()
    return store
  }

  /** Reads the file again after it could not be read, and uses its keys once it does. */
  private async retry(): Promise<boolean> {
    const read = await MarketKeys.load(this.options)
    if (read.readOnly === 'unreadable') return false
    // What that store writes by itself must land before this one writes, not over it.
    await read.flush()
    await this.run(async () => {
      this.contents = read.contents
      this.readOnly = read.readOnly
      this.storedPlainText = read.storedPlainText
      this.clearedPlugins = read.clearedPlugins
      this.clearRevision = read.clearRevision
      // As after a start, nothing tells yet what the servers were when the keys were saved.
      this.known = null
      this.options.changed(this.contentsForHost())
    })
    this.prune()
    return true
  }

  /** Which inputs of each server have a value it is sent; never the values. */
  state(): MarketKeyState {
    const servers = this.options.servers()
    return Object.fromEntries(
      [...this.contents.keys].map(([id, inputs]) => {
        const server = servers?.find((each) => each.id === id)
        const held = server
          ? heldKeys(server, givenKeys(inputs, this.contents.targets.get(id)))
          : []
        const hidden = new Set(servers ? [...held, ...(this.contents.early?.[id] ?? [])] : [])
        return [id, [...inputs.keys()].filter((name) => !hidden.has(name))]
      }),
    )
  }

  /** The values themselves, for the agent host alone. */
  values(): MarketKeyValues {
    return toObject(this.contents.keys)
  }

  agentEnvState(): Record<string, string[]> {
    return Object.fromEntries(
      [...this.contents.agentEnv].map(([id, vars]) => [id, [...vars.keys()]]),
    )
  }

  async setAgentEnv(agentId: string, variable: string, value: string | null): Promise<void> {
    if (
      typeof agentId !== 'string' ||
      !agentId ||
      agentId.length > MAX_SERVER_ID ||
      typeof variable !== 'string' ||
      !variable ||
      variable.length > MAX_INPUT_NAME
    ) {
      throw invalid('The agent and environment variable must be named')
    }
    if (value !== null && typeof value !== 'string') {
      throw invalid('An environment variable value is a text')
    }
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const vars = new Map(this.contents.agentEnv.get(agentId))
      if (value === null) vars.delete(variable)
      else {
        const problem = valueProblem(value, false)
        if (problem) throw invalid(valueProblemText(problem, variable))
        if (!vars.has(variable) && vars.size >= MAX_INPUTS) {
          throw invalid(`An agent may keep at most ${MAX_INPUTS} environment variables`)
        }
        vars.set(variable, value)
      }
      const agentEnv = new Map(this.contents.agentEnv)
      if (vars.size > 0) {
        if (!agentEnv.has(agentId) && agentEnv.size >= MAX_MARKET_SERVERS) {
          throw invalid(`At most ${MAX_MARKET_SERVERS} agents may keep environment variables`)
        }
        agentEnv.set(agentId, vars)
      } else agentEnv.delete(agentId)
      await this.commit({ ...this.contents, agentEnv }, true)
    })
  }

  /**
   * Keeps or, with a null value, clears a secret a plugin declares; with a null key, clears every
   * secret of the plugin, as when it is removed. Settles once the file holds the change. Which keys
   * a plugin declares is the agent host's to check, since the store knows no plugins.
   */
  async setPluginSecret(
    pluginId: unknown,
    key: unknown,
    value: unknown,
    current?: () => boolean,
    source: 'user' | 'cleanup' = 'user',
  ): Promise<void> {
    if (typeof pluginId !== 'string' || !PLUGIN_ID.test(pluginId)) throw invalid('Not a plugin')
    if (
      key !== null &&
      (typeof key !== 'string' || key.length === 0 || key.length > MAX_INPUT_NAME)
    ) {
      throw invalid('Not a secret of a plugin')
    }
    if (value !== null && typeof value !== 'string') throw invalid('A secret is a text')
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      if (current && !current()) throw invalid('Outdated plugin credential')
      const secrets = new Map(this.contents.pluginSecrets.get(pluginId))
      if (key === null) secrets.clear()
      else if (value === null) secrets.delete(key)
      else {
        const problem = valueProblem(value, false)
        if (problem) throw invalid(valueProblemText(problem, key))
        // The policy version is part of the name so the entire 8192 bytes belong to the value.
        const prefix = /^:v2:[a-f0-9]{64}:/.exec(key)?.[0]
        if (prefix) {
          for (const name of secrets.keys()) {
            if (!name.startsWith(prefix)) continue
            if (name >= key) throw invalid('Outdated plugin credential')
            secrets.delete(name)
          }
        }
        if (!secrets.has(key) && secrets.size >= MAX_INPUTS) {
          throw invalid(`A plugin may keep at most ${MAX_INPUTS} secrets`)
        }
        secrets.set(key, value)
      }
      const pluginSecrets = new Map(this.contents.pluginSecrets)
      if (secrets.size > 0) {
        if (!pluginSecrets.has(pluginId) && pluginSecrets.size >= MAX_SECRET_PLUGINS) {
          throw invalid('Too many plugins keep secrets')
        }
        pluginSecrets.set(pluginId, secrets)
      } else {
        const removed = pluginSecrets.delete(pluginId)
        if (removed && source === 'user') this.pendingPluginRemovals.add(pluginId)
      }
      // A local cleanup can revoke use of a key, but only a user clear can delete it elsewhere.
      const clear = !secrets.size && source === 'user' && this.pendingPluginRemovals.has(pluginId)
      const removing = value === null || key === null
      if (removing) this.writingPlugin = pluginId
      try {
        await this.commit(
          { ...this.contents, pluginSecrets },
          !removing,
          clear ? pluginId : undefined,
        )
        this.pendingPluginRemovals.delete(pluginId)
      } finally {
        this.writingPlugin = undefined
        this.previewVersions.delete(pluginId)
      }
    })
  }

  /**
   * Keeps or, with a null value, clears the secret of a Bot's webhook entry. Settles once the file
   * holds the change; a clearing is used at once.
   */
  async setBotWebhookSecret(entryId: unknown, value: unknown): Promise<void> {
    if (typeof entryId !== 'string' || !WEBHOOK_ID.test(entryId)) {
      throw invalid('Not a webhook entry')
    }
    if (value !== null && typeof value !== 'string') throw invalid('A secret is a text')
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const botWebhookSecrets = new Map(this.contents.botWebhookSecrets)
      if (value === null) {
        if (!botWebhookSecrets.delete(entryId)) return
      } else {
        const problem = valueProblem(value, false)
        if (problem) throw invalid(valueProblemText(problem, entryId))
        if (!botWebhookSecrets.has(entryId) && botWebhookSecrets.size >= MAX_WEBHOOK_SECRETS) {
          throw invalid('Too many webhook entries keep secrets')
        }
        botWebhookSecrets.set(entryId, value)
      }
      await this.commit({ ...this.contents, botWebhookSecrets }, value !== null)
    })
  }

  /**
   * Keeps a Bot channel connection's credentials, replacing those before, or clears them with null.
   * Settles once the file holds the change; a clearing is used at once.
   */
  async setBotChannelSecrets(connectionId: unknown, values: unknown): Promise<void> {
    if (typeof connectionId !== 'string' || !BOT_CHANNEL_CONNECTION_ID.test(connectionId)) {
      throw invalid('Not a Bot channel connection')
    }
    let kept: Map<string, string> | null = null
    if (values !== null) {
      if (!isRecord(values)) throw invalid('Credentials are texts by name')
      const entries = Object.entries(values)
      if (entries.length > MAX_CHANNEL_FIELDS) throw invalid('Too many credentials')
      kept = new Map()
      for (const [name, value] of entries) {
        if (name.length === 0 || name.length > MAX_INPUT_NAME || typeof value !== 'string') {
          throw invalid('Credentials are texts by name')
        }
        if (value === '') continue
        const problem = valueProblem(value, false)
        if (problem) throw invalid(valueProblemText(problem, name))
        kept.set(name, value)
      }
    }
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const botChannelSecrets = new Map(this.contents.botChannelSecrets)
      if (kept === null || kept.size === 0) {
        if (!botChannelSecrets.delete(connectionId)) return
      } else {
        if (
          !botChannelSecrets.has(connectionId) &&
          botChannelSecrets.size >= MAX_CHANNEL_CONNECTIONS
        ) {
          throw invalid('Too many Bot channel connections keep credentials')
        }
        botChannelSecrets.set(connectionId, kept)
      }
      await this.commit({ ...this.contents, botChannelSecrets }, kept !== null && kept.size > 0)
    })
  }

  /**
   * A provider's API key and its held query credentials change independently.
   * A null key clears the API key and the addresses it was entered for only. Removing the
   * provider clears both in one write.
   */
  async setProviderKey(providerId: unknown, value: unknown, addresses?: unknown): Promise<void> {
    if (typeof providerId !== 'string' || !PROVIDER_ID_RE.test(providerId)) {
      throw invalid('Not a model provider')
    }
    if (isRecord(value) && Object.hasOwn(value, 'heldQueries')) {
      const held = parseProviderQueries({ [providerId]: value.heldQueries })?.get(providerId)
      if (!held) throw invalid('Invalid provider query credentials')
      return this.run(async () => {
        if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
        const providerQueries = new Map(this.contents.providerQueries)
        if (Object.keys(held).length === 0) {
          if (!providerQueries.delete(providerId)) return
        } else {
          if (!providerQueries.has(providerId) && providerQueries.size >= PROVIDER_MAX_COUNT) {
            throw invalid('Too many model providers keep query credentials')
          }
          providerQueries.set(providerId, held)
        }
        await this.commit({ ...this.contents, providerQueries }, true)
      })
    }
    const removing = isRecord(value) && value.removeProvider === true
    const key = removing ? null : value
    if (key !== null && typeof key !== 'string') throw invalid('An API key is a text')
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const providerKeys = new Map(this.contents.providerKeys)
      const providerKeyAddresses = new Map(this.contents.providerKeyAddresses)
      if (key === null) {
        const providerQueries = new Map(this.contents.providerQueries)
        const cleared = removing && providerQueries.delete(providerId)
        if (!providerKeys.delete(providerId) && !cleared) {
          // The host already dropped these credentials, but the last write may have failed.
          if (this.pendingProviderRemovals.has(providerId)) await this.save(this.contents)
          return
        }
        providerKeyAddresses.delete(providerId)
        this.pendingProviderRemovals.add(providerId)
        return this.commit(
          { ...this.contents, providerKeys, providerKeyAddresses, providerQueries },
          false,
        )
      }
      const trimmed = key.trim()
      const problem = valueProblem(trimmed, true)
      if (problem) throw invalid(valueProblemText(problem, providerId))
      if (!providerKeys.has(providerId) && providerKeys.size >= PROVIDER_MAX_COUNT) {
        throw invalid('Too many model providers keep keys')
      }
      providerKeys.set(providerId, trimmed)
      providerKeyAddresses.set(providerId, keyAddresses(addresses))
      await this.commit({ ...this.contents, providerKeys, providerKeyAddresses }, true)
    })
  }

  // Each write replaces the affected plugin's map. Capture its identity before
  // the conflict ID can be looked up, without copying or exposing credentials.
  capturePluginVersions(): PluginVersionCheck {
    const versions = this.contents.pluginSecrets
    return (id) =>
      !this.readOnly &&
      this.writingPlugin !== id &&
      versions.get(id) === this.contents.pluginSecrets.get(id)
  }

  pluginSecretsForSync(): MarketKeyValues {
    return toObject(this.contents.pluginSecrets)
  }

  pluginClearState(id: string) {
    if (this.writingPlugin === id) return 'writing'
    if (this.pendingPluginRemovals.has(id)) return 'failed'
    if (!this.readOnly && this.clearedPlugins.has(id)) return 'cleared'
    return undefined
  }

  /** Local only. The service masks the fields and sends just an opaque version with the choice. */
  pluginConflictPreview(id: string) {
    const version = this.previewVersions.get(id) ?? randomUUID()
    this.previewVersions.set(id, version)
    const values = this.contents.pluginSecrets.get(id)
    return {
      version,
      values: !this.readOnly && values ? Object.fromEntries(values) : undefined,
      deleted: this.pluginClearState(id) === 'cleared',
    }
  }

  /** Readable v2 secrets travel only in replies to an active script's checked request. */
  contentsForHost(): MarketKeysPush {
    const out = contentsObject(this.contents)
    for (const [id, values] of Object.entries(out.pluginSecrets)) {
      for (const key of Object.keys(values)) if (key.startsWith(':v2:')) delete values[key]
      if (Object.keys(values).length === 0) delete out.pluginSecrets[id]
    }
    if (this.contents.providerKeys.size > 0 && this.storedPlainText) {
      out.providerKeysPlainText = true
    }
    return out
  }

  /**
   * Fills or clears inputs of a server the settings keep, from an untrusted patch; each name must
   * be one the server's spec declares. `from` is the device that sent it, if one did. Settles once
   * the file holds the change.
   */
  async set(raw: unknown, from?: string, expectedTargetVersion?: unknown): Promise<MarketKeyState> {
    const patch = parsePatch(raw)
    return this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const servers = this.options.servers()
      const server = servers?.find((each) => each.id === patch.serverId)
      if (!servers || !server) throw invalid(t('marketKeys.noServer'))
      if (
        expectedTargetVersion !== undefined &&
        expectedTargetVersion !== this.versions.target(server)
      ) {
        throw invalid(t('marketKeys.serverChanged'))
      }
      const { spec } = server
      const inputs = changedInputs(server, this.contents.keys.get(server.id), patch.values)
      const move = this.moves.get(server.id)
      if (
        expectedTargetVersion === undefined &&
        from !== undefined &&
        patch.target === undefined &&
        move &&
        !move.told.has(from)
      ) {
        // Older devices can only be warned once after a move.
        const isFresh = (this.options.now ?? Date.now)() - move.at < MOVE_NOTICE_MS
        if (isFresh && patch.values.some(([, value]) => value !== null)) {
          move.told.add(from)
          throw invalid(t('marketKeys.serverChanged'))
        }
      }
      const keys: Keys = new Map(this.contents.keys)
      const targets: Targets = new Map(this.contents.targets)
      const before = { keys: keys.get(server.id), targets: targets.get(server.id) }
      // Its user did not see another input change below the key, so that one is confirmed first.
      const isBefore = patch.typedAt !== undefined && move && move.inputAt > patch.typedAt
      const typed = new Set(isBefore ? [] : patch.values.map(([name]) => name))
      const here = patch.target ?? mcpTargetOf(server)
      const lists = nextTargets(server, spec, before, inputs, (name, kept = []) =>
        typed.has(name) ? withKeyTarget(kept, here) : kept,
      )
      put(keys, server.id, inputs)
      put(targets, server.id, lists)
      const next = { ...this.contents, keys, targets }
      await this.commit(this.awaitsServers ? next : pruned(next, servers, this.known), true)
      this.replacements.forget(server.id)
      if (movedInputs(server, spec, before, inputs).length > 0) this.move(server.id, true, from)
      return this.state()
    })
  }

  /** Makes a change of the settings for the device `from`, which knows of it then. */
  editedBy<T>(from: string, edit: () => T): T {
    this.editor = { device: from, before: this.options.servers() }
    try {
      return edit()
    } finally {
      this.editor = undefined
    }
  }

  restoreTargets(servers: MarketServer[], conditionalId?: string): void {
    if (!this.editor || !this.replacements.restoreTargets(this.editor, servers, conditionalId)) {
      throw invalid(t('settings.mcpRestoreChanged'))
    }
  }

  queueRestore<T>(update: () => Promise<T>): Promise<T> {
    return this.run(update)
  }

  private move(serverId: string, isInput: boolean, by?: string): void {
    const at = (this.options.now ?? Date.now)()
    if (isInput) this.versions.moved(serverId)
    const inputAt = isInput ? at : (this.moves.get(serverId)?.inputAt ?? 0)
    this.moves.set(serverId, { at, inputAt, told: new Set(by === undefined ? [] : [by]) })
  }

  /**
   * The user of this computer lets the keys of a server go to what it is now, `now` as they were
   * shown it. `confirmOwn` does the same for those in its settings. Settles once the file holds it.
   */
  async confirm(
    serverId: string,
    now: readonly string[],
    confirmOwn: (target: string) => void,
  ): Promise<void> {
    await this.run(async () => {
      const server = this.options.servers()?.find((each) => each.id === serverId)
      if (!server) throw invalid(t('marketKeys.noServer'))
      const { keys, targets } = this.contents
      const shown = shownTarget(server, givenKeys(keys.get(serverId), targets.get(serverId)))
      if (shown.join('\n') !== now.join('\n')) throw invalid(t('marketKeys.serverChanged'))
      const target = mcpTargetOf(server)
      confirmOwn(target)
      await this.giveFor(serverId, target)
    })
  }

  /** The user of this computer approved that a server which was `from` is `target` now. */
  async approve(serverId: string, from: string, target: string): Promise<void> {
    await this.run(() => this.giveFor(serverId, target, from))
  }

  private async giveFor(serverId: string, target: string, from?: string): Promise<void> {
    const lists = this.contents.targets.get(serverId)
    if (!lists) return
    if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
    const server = this.options.servers()?.find((each) => each.id === serverId)
    const declared = server ? inputsOf(server.spec) : new Map<string, boolean>()
    const values = this.contents.keys.get(serverId)
    // Its user read nothing of a value that the server has no input for yet.
    const shown = [...lists].filter(([name]) => declared.has(name) || !values?.has(name))
    const given = confirmedTargets(Object.fromEntries(shown), target, from)
    const targets: Targets = new Map(this.contents.targets)
    targets.set(serverId, new Map([...lists, ...Object.entries(given)]))
    const next = { ...this.contents, targets }
    if (!sameContents(next, this.contents)) {
      await this.commit(next, true)
      this.replacements.forget(serverId)
    }
  }

  /**
   * Write keys before publishing the library records. After a crash, startup pruning removes
   * keys for records that were never published.
   */
  async install(entries: readonly McpInstallEntry[], publish: () => void): Promise<void> {
    await this.run(async () => {
      const keys: Keys = new Map(this.contents.keys)
      const targets: Targets = new Map(this.contents.targets)
      let addedKeys = false
      for (const { server, secrets } of entries) {
        if (Object.keys(secrets).length === 0) continue
        if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
        const patch = parsePatch({ serverId: server.id, values: secrets })
        const inputs = changedInputs(server, undefined, patch.values)
        keys.set(server.id, inputs)
        const here = [mcpTargetOf(server)]
        targets.set(
          server.id,
          inputTargets(server, inputs, () => here),
        )
        addedKeys = true
      }
      const next = { ...this.contents, keys, targets }
      if (addedKeys) await this.save(next)
      try {
        publish()
      } catch (error) {
        if (addedKeys) await this.save(this.contents)
        throw error
      }
      for (const { server } of entries) this.replacements.forget(server.id)
      if (addedKeys) {
        this.contents = next
        this.options.changed(this.contentsForHost())
      }
    })
  }

  /**
   * Keeps or, with null, clears a server's OAuth sign-in, as the agent host asks after connecting,
   * renewing or disconnecting it: only for a server the settings keep that signs in with OAuth. A
   * sign-in is used once written, a clearing at once. Either way the agent host is sent what the
   * store then holds, so it learns when a sign-in was refused; false then.
   */
  async setOAuth(serverId: unknown, state: unknown): Promise<boolean> {
    const { log } = this.options
    return this.run(async () => {
      const refused = (reason: string): boolean => {
        log.warn(`Did not keep an OAuth sign-in: ${reason}`)
        this.options.changed(this.contentsForHost())
        return false
      }
      if (typeof serverId !== 'string' || (state !== null && !isOAuthState(state))) {
        return refused('the message is not one')
      }
      const server = this.options.servers()?.find((each) => each.id === serverId)
      if (!server || !signsIn(server)) {
        return refused(`"${serverId}" is no server that signs in with OAuth`)
      }
      if (state !== null && this.readOnly) return refused(readOnlyText(this.readOnly, tEnglish))
      const oauth = new Map(this.contents.oauth)
      if (state === null) oauth.delete(serverId)
      else oauth.set(serverId, state)
      const next = { ...this.contents, oauth }
      if (sameContents(next, this.contents)) {
        this.options.changed(this.contentsForHost())
        return true
      }
      try {
        await this.commit(next, state !== null)
        this.replacements.forget(serverId)
      } catch (error) {
        log.error(`Could not write ${this.options.file}`, error)
        // A clearing is in use already; a sign-in that could not be written is not.
        return state === null || refused('it could not be written')
      }
      return true
    })
  }

  /**
   * Makes the key that seals the backups of agents' MCP files, if there is none; kept like every
   * key here, and never cleared, since the backups it sealed would be lost with it.
   */
  async ensureBackupKey(): Promise<void> {
    await this.run(async () => {
      if (this.contents.backupKey) return
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      await this.commit({ ...this.contents, backupKey: randomBytes(32).toString('base64') }, true)
    })
  }

  /** True when the store could not be decrypted or loaded writable; sync must skip deletions. */
  isReadOnly(): boolean {
    return this.readOnly !== null
  }

  /** Applies E2EE synced secrets (upserts & deletes) atomically without ever touching `backupKey`. */
  async applySyncSecrets(
    patch: {
      providerKeys?: Record<string, string | null>
      /** The addresses the synced keys were entered for, left out for one that came without them. */
      providerKeyAddresses?: Record<string, string[]>
      mcpValues?: Record<string, Record<string, string> | null>
      /** What the synced values were given for, left out for those that came without it. */
      mcpTargets?: Record<string, KeyTargets>
      mcpOauth?: Record<string, string | null>
      agentEnv?: Record<string, Record<string, string> | null>
      pluginSecrets?: Record<string, Record<string, string> | null>
      botWebhookSecrets?: Record<string, string | null>
      botChannelSecrets?: Record<string, Record<string, string> | null>
    },
    snapshots?: {
      expected?: MarketKeyValues
      isCurrent?: PluginVersionCheck
      conflicts: Set<string>
    },
  ): Promise<void> {
    await this.run(async () => {
      if (this.readOnly) throw new MarketKeysError('unavailable', readOnlyText(this.readOnly))
      const copy = (all: Keys): Keys => new Map(Array.from(all, ([k, v]) => [k, new Map(v)]))
      const keys = copy(this.contents.keys)
      const oauth = new Map(this.contents.oauth)
      const agentEnv = copy(this.contents.agentEnv)
      // applyNested replaces whole entries. Keep other plugins' versions stable.
      const pluginSecrets: Keys = new Map(this.contents.pluginSecrets)
      const botWebhookSecrets = new Map(this.contents.botWebhookSecrets)
      const botChannelSecrets = copy(this.contents.botChannelSecrets)
      const providerKeys = new Map(this.contents.providerKeys)

      const applyFlat = (
        label: string,
        target: Map<string, string>,
        raw: Record<string, string | null> | undefined,
        isValidId: (id: string) => boolean,
        isValidValue: (value: string) => boolean,
        maxEntries: number,
        clearOnEmpty: boolean,
      ): void => {
        if (!raw) return
        const entries = Object.entries(raw)
        for (const [id, value] of entries) {
          if (!isValidId(id)) continue
          if (value === null || (clearOnEmpty && value === '')) target.delete(id)
        }
        let skipped = 0
        for (const [id, value] of entries) {
          if (!isValidId(id)) continue
          if (value === null || (clearOnEmpty && value === '')) continue
          if (typeof value !== 'string' || !isValidValue(value)) continue
          if (!target.has(id) && target.size >= maxEntries) {
            skipped += 1
            continue
          }
          target.set(id, value)
        }
        if (skipped > 0) {
          this.options.log.warn(
            `Skipped ${skipped} synced ${label} entries exceeding limit (${maxEntries})`,
          )
        }
      }

      const applyNested = (
        label: string,
        target: Keys,
        raw: Record<string, Record<string, string> | null> | undefined,
        isValidId: (id: string) => boolean,
        maxOuter: number,
        maxInner: number,
      ): void => {
        if (!raw) return
        const entries = Object.entries(raw)
        for (const [id, vals] of entries) {
          if (!isValidId(id)) continue
          if (vals === null || (isRecord(vals) && Object.keys(vals).length === 0)) {
            target.delete(id)
          }
        }
        let skippedOuter = 0
        let truncatedInner = 0
        for (const [id, vals] of entries) {
          if (!isValidId(id)) continue
          if (vals === null || !isRecord(vals) || Object.keys(vals).length === 0) continue
          const map = new Map<string, string>()
          for (const [k, v] of Object.entries(vals)) {
            if (
              k &&
              k.length <= MAX_INPUT_NAME &&
              typeof v === 'string' &&
              v.length > 0 &&
              Buffer.byteLength(v, 'utf8') <= MAX_KEY_BYTES
            ) {
              if (!map.has(k) && map.size >= maxInner) {
                truncatedInner += 1
                continue
              }
              map.set(k, v)
            }
          }
          if (map.size > 0) {
            if (!target.has(id) && target.size >= maxOuter) {
              skippedOuter += 1
              continue
            }
            target.set(id, map)
          } else {
            target.delete(id)
          }
        }
        if (skippedOuter > 0 || truncatedInner > 0) {
          this.options.log.warn(
            `Capped synced ${label} entries to store limits (outer=${maxOuter}, inner=${maxInner})`,
          )
        }
      }

      const providerKeyAddresses = new Map(this.contents.providerKeyAddresses)

      const validId = (id: string): boolean => id.length > 0 && id.length <= MAX_SERVER_ID
      const isServerId = (id: string): boolean => validId(id) && !isLocalBundleId(id)
      applyFlat(
        'providerKeys',
        providerKeys,
        patch.providerKeys,
        (id) => PROVIDER_ID_RE.test(id),
        (value) =>
          value.length > 0 &&
          Buffer.byteLength(value, 'utf8') <= MAX_KEY_BYTES &&
          !/[\r\n\0]/.test(value),
        PROVIDER_MAX_COUNT,
        true,
      )
      for (const id of Object.keys(patch.providerKeys ?? {})) {
        const key = providerKeys.get(id)
        const synced = patch.providerKeyAddresses?.[id]
        if (key === undefined) {
          providerKeyAddresses.delete(id)
        } else if (key !== this.contents.providerKeys.get(id)) {
          providerKeyAddresses.set(id, keyAddresses(synced))
        } else if (synced && providerKeyAddresses.has(id)) {
          const both = new Set([...providerKeyAddresses.get(id)!, ...keyAddresses(synced)])
          providerKeyAddresses.set(id, [...both].sort().slice(0, MAX_KEY_ADDRESSES))
        }
      }
      applyNested('mcpValues', keys, patch.mcpValues, isServerId, MAX_MARKET_SERVERS, MAX_INPUTS)
      const targets: Targets = new Map(this.contents.targets)
      const moved: string[] = []
      for (const id of Object.keys(patch.mcpValues ?? {})) {
        if (!isServerId(id)) continue
        const before = { keys: this.contents.keys.get(id), targets: targets.get(id) }
        const synced = patch.mcpTargets?.[id]
        const server = this.options.servers()?.find((each) => each.id === id)
        const names = Object.keys(patch.mcpValues?.[id] ?? {})
        const inputs = keys.get(id) ?? new Map<string, string>()
        const lists = listsFrom(server, names, (name) =>
          targetsForKeyAlone(syncedTargets(synced?.[name]), name, inputs.get(name) ?? '', server),
        )
        // One that is in use here already stays under the control of this computer.
        const given = (name: string, kept: string[] | undefined): string[] =>
          (server && kept) ?? lists(name) ?? []
        put(targets, id, nextTargets(server, server?.spec, before, inputs, given))
        if (server && movedInputs(server, server.spec, before, inputs).length > 0) moved.push(id)
      }
      applyFlat(
        'mcpOauth',
        oauth,
        patch.mcpOauth,
        isServerId,
        (state) => isOAuthState(state),
        MAX_MARKET_SERVERS,
        false,
      )
      applyNested('agentEnv', agentEnv, patch.agentEnv, validId, MAX_MARKET_SERVERS, MAX_INPUTS)
      const incomingPlugins = Object.fromEntries(
        Object.entries(patch.pluginSecrets ?? {}).map(([id, values]) => [
          id,
          values === null ? null : mergeProfileSecrets(pluginSecrets.get(id), values),
        ]),
      )
      applyNested(
        'pluginSecrets',
        pluginSecrets,
        incomingPlugins,
        (id) => PLUGIN_ID.test(id),
        MAX_SECRET_PLUGINS,
        MAX_INPUTS,
      )
      // Sync acknowledges one snapshot per plugin. Validate the whole candidate
      // inside the write queue before publishing any of that plugin's fields.
      if (snapshots) {
        const { expected, conflicts } = snapshots
        for (const [id, values] of Object.entries(patch.pluginSecrets ?? {})) {
          const before = this.contents.pluginSecrets.get(id)
          const matches =
            values === null
              ? !pluginSecrets.has(id)
              : isDeepStrictEqual(Object.fromEntries(pluginSecrets.get(id) ?? []), values)
          const snapshot = expected?.[id]
          if (
            matches &&
            (!snapshots.isCurrent || snapshots.isCurrent(id)) &&
            (!snapshot || isDeepStrictEqual(Object.fromEntries(before ?? []), snapshot))
          )
            continue
          conflicts.add(id)
          if (before) pluginSecrets.set(id, before)
          else pluginSecrets.delete(id)
        }
      }
      applyFlat(
        'botWebhookSecrets',
        botWebhookSecrets,
        patch.botWebhookSecrets,
        (id) => WEBHOOK_ID.test(id),
        (value) => value.length > 0 && Buffer.byteLength(value, 'utf8') <= MAX_KEY_BYTES,
        MAX_WEBHOOK_SECRETS,
        true,
      )
      applyNested(
        'botChannelSecrets',
        botChannelSecrets,
        patch.botChannelSecrets,
        (id) => BOT_CHANNEL_CONNECTION_ID.test(id),
        MAX_CHANNEL_CONNECTIONS,
        MAX_CHANNEL_FIELDS,
      )

      const next: Contents = {
        keys,
        targets,
        oauth,
        agentEnv,
        pluginSecrets,
        botWebhookSecrets,
        botChannelSecrets,
        backupKey: this.contents.backupKey,
        providerKeys,
        providerQueries: this.contents.providerQueries,
        providerKeyAddresses,
      }
      const arrival = this.awaitsServers ? undefined : patch
      next.early = earlyNames(next, this.options.servers(), this.contents.early ?? {}, arrival)
      if (!sameContents(next, this.contents)) {
        await this.commit(next, true)
      }
      for (const id of Object.keys(patch.mcpValues ?? {})) this.replacements.forget(id)
      for (const id of Object.keys(patch.mcpOauth ?? {})) this.replacements.forget(id)
      for (const id of moved) this.move(id, true)
    })
  }

  /**
   * Drops the keys of servers and inputs the settings no longer have, as after an uninstall. Those
   * of a server that is gone are held for a while, and come back if the same server does.
   */
  prune(uninstalled: readonly MarketServer[] = []): void {
    // Capture each edit in order, even if a reinstall arrives before the queued removal runs.
    const recovering = this.awaitsServers ? this.options.servers() : undefined
    if (recovering === null) return
    const edit = this.editor
    const published = this.options.servers()
    void this.run(async () => {
      if (recovering) {
        const next = this.pruneDuringRecovery(recovering, uninstalled)
        if (next !== this.contents && !sameContents(next, this.contents)) {
          await this.commit(next, false)
        }
        return
      }
      const servers = this.options.servers()
      if (!servers) return
      const stored = this.contents
      // From before the lists, and read while the settings could not tell what each value was for.
      if (stored.keys.size > 0 && stored.targets.size === 0) {
        this.contents = { ...stored, targets: firstTargets(stored.keys, servers) }
      }
      this.noteMoves(servers, edit?.device)
      const next = pruned(this.withHeld(servers), servers, this.known)
      if (published) this.replacements.prune(edit, published, servers, this.contents, next)
      this.hold(servers)
      if (!sameContents(next, stored)) await this.commit(next, false)
    }).catch((error: unknown) => {
      this.options.log.error(`Could not write ${this.options.file}`, error)
    })
  }

  /** Other absent servers may still come back from sync, so leave their entries untouched. */
  private pruneDuringRecovery(
    servers: readonly MarketServer[],
    uninstalled: readonly MarketServer[],
  ): Contents {
    const restored = this.withHeld(servers)
    const keys = new Map(restored.keys)
    const targets = new Map(restored.targets)
    const oauth = new Map(restored.oauth)
    const now = (this.options.now ?? Date.now)()
    for (const server of uninstalled) {
      const { id } = server
      this.holdServer(id, specOf(server), now)
      keys.delete(id)
      targets.delete(id)
      oauth.delete(id)
    }
    const next = { ...restored, keys, targets, oauth }
    next.early = earlyNames(next, servers, restored.early ?? {})
    return next
  }

  /** Notes which servers the change of the settings before this prune sent elsewhere. */
  private noteMoves(servers: readonly MarketServer[], by: string | undefined): void {
    for (const server of servers) {
      const { id, spec } = server
      const before = { keys: this.contents.keys.get(id), targets: this.contents.targets.get(id) }
      const previous = knownSpec(this.known, id)
      if (previous) {
        const kept = [...(before.keys ?? [])].filter(([name]) => inputsOf(spec).has(name))
        const isInput = movedInputs(server, previous, before, new Map(kept)).length > 0
        const isMoved = isInput || mcpTargetOf({ id, spec: previous }) !== mcpTargetOf(server)
        if (isMoved) this.move(id, isInput, by)
      } else if (
        !this.known &&
        heldKeys(server, givenKeys(before.keys, before.targets)).length > 0
      ) {
        // It can have moved just before this start.
        this.move(id, false)
      }
    }
    for (const id of this.moves.keys()) {
      if (!servers.some((server) => server.id === id)) this.moves.delete(id)
    }
  }

  /** The servers that a lost settings file held are back, as far as sync has them. */
  serversReturned(): void {
    if (!this.awaitsServers) return
    this.awaitsServers = false
    this.prune()
  }

  /** The contents with the held keys of the servers that came back as they were. */
  private withHeld(servers: readonly MarketServer[]): Contents {
    const now = (this.options.now ?? Date.now)()
    let keys: Keys | null = null
    let targets: Targets = this.contents.targets
    let oauth: Map<string, string> | null = null
    for (const server of servers) {
      const held = this.held.get(server.id)
      if (!held) continue
      this.held.delete(server.id)
      if (now - held.at >= UNINSTALL_HOLD_MS || held.spec !== specOf(server)) continue
      if (held.targets) {
        // Values that sync brought meanwhile are newer, and so is what they were given for.
        const synced = this.contents.keys.get(server.id)
        const own = synced && this.contents.targets.get(server.id)
        const lists = listsFrom(server, synced?.keys() ?? [], (name) => own?.get(name))
        const inputs = synced ?? held.keys ?? new Map<string, string>()
        const given = (name: string, kept: string[] = []): string[] => lists(name) ?? kept
        keys ??= new Map(this.contents.keys)
        targets = new Map(targets)
        put(keys, server.id, inputs)
        put(targets, server.id, nextTargets(server, server.spec, held, inputs, given))
      }
      if (held.oauth !== undefined && !this.contents.oauth.has(server.id)) {
        oauth ??= new Map(this.contents.oauth)
        oauth.set(server.id, held.oauth)
      }
    }
    if (!keys && !oauth) return this.contents
    return {
      ...this.contents,
      keys: keys ?? this.contents.keys,
      targets,
      oauth: oauth ?? this.contents.oauth,
    }
  }

  private holdServer(id: string, spec: string, now: number): void {
    this.versions.moved(id)
    this.replacements.forget(id)
    const keys = this.contents.keys.get(id)
    const targets = this.contents.targets.get(id)
    const oauth = this.contents.oauth.get(id)
    if (targets === undefined && oauth === undefined) return
    const entry: HeldServer = { spec, keys, targets, oauth, at: now }
    this.held.set(id, entry)
    // Lets go of the values once Undo can no longer take them, prune or not.
    setTimeout(() => {
      if (this.held.get(id) === entry) this.held.delete(id)
    }, UNINSTALL_HOLD_MS).unref?.()
  }

  /** Holds the keys and sign-in of the servers that left the settings since the last prune. */
  private hold(servers: readonly MarketServer[]): void {
    const now = (this.options.now ?? Date.now)()
    const ids = new Set(servers.map((server) => server.id))
    for (const [id, spec] of this.known ?? []) {
      if (!ids.has(id)) this.holdServer(id, spec, now)
    }
    for (const [id, held] of this.held) {
      if (now - held.at >= UNINSTALL_HOLD_MS) this.held.delete(id)
    }
    this.known = new Map(servers.map((server) => [server.id, specOf(server)]))
  }

  /** Resolves once every change asked for so far is written. */
  async flush(): Promise<void> {
    await this.queue
  }

  /**
   * Takes `next`. A change the user made is kept only once written; a removal is used at once, so
   * the agent host never keeps the keys of a server that is gone.
   */
  private async commit(next: Contents, writeFirst: boolean, clearedPlugin?: string): Promise<void> {
    if (writeFirst) await this.save(next)
    if (this.contents.pluginSecrets !== next.pluginSecrets) {
      for (const id of this.previewVersions.keys()) {
        if (this.contents.pluginSecrets.get(id) !== next.pluginSecrets.get(id)) {
          this.previewVersions.delete(id)
        }
      }
      for (const id of next.pluginSecrets.keys()) this.pendingPluginRemovals.delete(id)
    }
    this.contents = next
    this.options.changed(this.contentsForHost())
    if (!writeFirst && !this.readOnly) await this.save(next, clearedPlugin)
  }

  private async save(contents: Contents, clearedPlugin?: string): Promise<void> {
    const { file, cipher, plainTextAllowed, maxSealedChars = MAX_SEALED_CHARS } = this.options
    const encrypted = await canProtectSecrets(cipher)
    if (!encrypted && !plainTextAllowed) {
      throw new MarketKeysError('unavailable', t('marketKeys.cannotEncrypt'))
    }
    // Keep the clear in the same atomic write as the removal. Any new local or
    // synced value invalidates it. An unrelated save cannot confirm a failed clear.
    const cleared = new Set(this.clearedPlugins)
    for (const id of contents.pluginSecrets.keys()) cleared.delete(id)
    // A restored copy must never authorize a later deletion. Rotate the external revision
    // before publishing a proof or writing a replacement key, even without another sync.
    let revision = this.clearRevision
    if (clearedPlugin || cleared.size !== this.clearedPlugins.size) {
      if (clearedPlugin) {
        if (cleared.size >= MAX_SECRET_PLUGINS) cleared.delete(cleared.values().next().value!)
        cleared.add(clearedPlugin)
      }
      revision = cleared.size ? randomUUID() : undefined
      if (!(await reservePluginClearRevision(dirname(file), revision))) {
        cleared.clear()
        revision = undefined
      }
    }
    if (
      cleared.size === 0 &&
      contents.keys.size === 0 &&
      contents.targets.size === 0 &&
      contents.oauth.size === 0 &&
      contents.agentEnv.size === 0 &&
      contents.pluginSecrets.size === 0 &&
      contents.botWebhookSecrets.size === 0 &&
      contents.botChannelSecrets.size === 0 &&
      contents.backupKey === null &&
      contents.providerKeys.size === 0 &&
      contents.providerQueries.size === 0
    ) {
      await removeEmptiedFile(dirname(file), 'market-keys.json')
      this.clearedPlugins = cleared
      this.clearRevision = revision
      this.pendingProviderRemovals.clear()
      return
    }
    const plain = (value: Contents) => ({
      ...contentsObject(value),
      early: value.early ?? {},
      ...(cleared.size
        ? { clearedPlugins: { source: 'user', revision, plugins: [...cleared] } }
        : {}),
    })
    const seal = async (value: Contents) =>
      (await cipher.encrypt(JSON.stringify(plain(value)))).toString('base64')
    let saved = contents
    let encoded = encrypted ? await seal(contents) : plain(contents)
    if (typeof encoded === 'string' && encoded.length > maxSealedChars) {
      if (this.options.servers() !== null) {
        saved = withoutEarly(contents)
        encoded = await seal(saved)
      }
      if (encoded.length > maxSealedChars)
        throw new MarketKeysError('unavailable', 'The encrypted key store is too large')
    }
    const stored = { version: VERSION, encrypted, contents: encoded }
    await writeFileAtomic(file, `${JSON.stringify(stamped(file, stored), null, 2)}\n`, FILE_MODE)
    this.clearedPlugins = cleared
    this.clearRevision = revision
    // Every successful write includes all pending removals in the serialized queue.
    this.pendingProviderRemovals.clear()
    this.storedPlainText = !encrypted
    if (saved === contents) return
    Object.assign(contents, saved)
    if (contents === this.contents) this.options.changed(this.contentsForHost())
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task)
    this.queue = next.catch(() => {})
    return next
  }
}
