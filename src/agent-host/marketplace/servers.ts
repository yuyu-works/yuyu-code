// The servers the Marketplace installed, as a session's agent gets them: those meant for its agent,
// each under its own name. Kettu runs and forwards them, so an agent gets the server's path on
// Kettu's loopback service with its session's token, or a bridge command when it speaks only stdio,
// and never a key; a command set to run by each agent goes to it as before, its inputs filled from
// the key store. The key store's values reach the host in memory from main.

import {
  runOf,
  serverFor,
  specInputs,
  type HeldMarketKeys,
  type MarketKeyState,
  type MarketServer,
  type McpSpec,
  type McpValue,
} from '@shared/marketplace'
import { proferServerName, proferServerProblem, type ProferProblem } from '../acp/profer'
import { harnessOf } from '@shared/agents'
import { mcpFingerprint, type McpEndpoint } from '@shared/mcp-fingerprint'
import { carriesTool, type BotCarry } from '@shared/bot-tools'
import { ownMcpOf, type OwnMcp } from '@shared/own-mcp'
import type { NodeRuntime } from '@shared/host-control'
import { createRedactor } from '@shared/log/redact'
import type { McpCheck } from '@shared/mcp-discovery'
import type { Platform } from '@shared/platform'
import type { AgentId } from '@shared/thread'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours
import { RENAMED_SERVER_SUFFIX } from '@shared/yuyu/renamed-server'
import {
  givenKeys,
  heldKeys,
  keyTargetList,
  mcpTargetOf,
  shownTarget,
  shownTargets,
  waitingKeys,
  type GivenKey,
} from '@shared/yuyu/mcp-key-targets'
import { argKeys, isKeyValue, isUnnamedKey, keyForms, urlParts } from '@shared/yuyu/mcp-keys'
import type { AgentInit, McpServer } from '../connection'
import { serverPath, type ServerCommand } from '../mcp-router/router'
import type { Access } from './connections'
import { getEnv, type Env } from '../find-command'
import { literalPercents } from '../windows-batch'
import { fillPluginSecrets, pluginSecretRef, serverSecretKeys } from '@shared/plugin-secret-refs'
import { missingSecrets, waitingText } from './plugin-keys'
import { isBridgeSpec } from './mcp-terminal-files'

/** The values of one server's inputs, by name. */
export type ServerKeys = ReadonlyMap<string, GivenKey>

/** The values of each server's inputs, by server id. */
export type MarketKeys = ReadonlyMap<string, ServerKeys>

/** The MCP transports an agent speaks. */
export type McpTransports = Pick<AgentInit['capabilities'], 'mcpHttp' | 'mcpSse' | 'mcpStdio'>

export const ALL_TRANSPORTS: McpTransports = { mcpHttp: true, mcpSse: true, mcpStdio: true }

// Bounds on what main sends, which it already checks; a message past them is dropped whole.
const MAX_SERVERS = 1_000
const MAX_INPUTS = 64
const MAX_NAME_CHARS = 256
const MAX_VALUE_CHARS = 16_384

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Values by name for each id, or null when they are not that. */
export function parseSecretValues(value: unknown): Map<string, Map<string, string>> | null {
  if (!isRecord(value)) return null
  const servers = Object.entries(value)
  if (servers.length > MAX_SERVERS) return null
  const keys = new Map<string, Map<string, string>>()
  for (const [id, inputs] of servers) {
    if (id.length === 0 || id.length > MAX_NAME_CHARS || !isRecord(inputs)) return null
    const entries = Object.entries(inputs)
    if (entries.length > MAX_INPUTS) return null
    const values = new Map<string, string>()
    for (const [name, text] of entries) {
      if (name.length === 0 || name.length > MAX_NAME_CHARS) return null
      if (typeof text !== 'string' || text.length > MAX_VALUE_CHARS) return null
      if (text !== '') values.set(name, text)
    }
    keys.set(id, values)
  }
  return keys
}

/** The `host:market-keys` values with what each was given for, or null when they are no values. */
export function parseMarketKeys(value: unknown, targets: unknown): MarketKeys | null {
  const values = parseSecretValues(value)
  if (!values) return null
  const byId = isRecord(targets) ? targets : {}
  return new Map(
    [...new Set([...values.keys(), ...Object.keys(byId)])].map((id) => {
      const lists = Object.entries(isRecord(byId[id]) ? byId[id] : {})
      const own = new Map(lists.map(([name, list]) => [name, keyTargetList(list)]))
      return [id, givenKeys(values.get(id), own)]
    }),
  )
}

/** Values that were given for the server as it is, such as those typed to add it. */
export function keysFor(
  server: Pick<MarketServer, 'id' | 'spec'>,
  values: Readonly<Record<string, string>>,
): ServerKeys {
  const targets = [mcpTargetOf(server)]
  return new Map(Object.entries(values).map(([name, value]) => [name, { value, targets }]))
}

/** What a check finds while a server has held keys, before anything is sent; else null. */
export function heldCheck(server: MarketServer, keys: ServerKeys | undefined): McpCheck | null {
  const [name] = heldKeys(server, keys)
  return name === undefined
    ? null
    : { state: 'error', reason: 'missing-variable', detail: name, held: true }
}

/** Which of each kept server's inputs have a value it is sent, by server id; never the values. */
export function keyState(servers: readonly MarketServer[], keys: MarketKeys): MarketKeyState {
  return Object.fromEntries(
    servers.map((server) => {
      const own = keys.get(server.id)
      const held = heldKeys(server, own)
      return [
        server.id,
        specInputs(server.spec)
          .filter(({ name }) => own?.has(name) === true && !held.includes(name))
          .map((input) => input.name),
      ]
    }),
  )
}

/**
 * The servers whose keys wait for their user, with where they were given and where they would go.
 * `isHere` is for the window of this computer, whose user reads the other inputs too.
 */
export function heldKeyState(
  servers: readonly MarketServer[],
  keys: MarketKeys,
  isHere = false,
  confirmPlugins = false,
): Record<string, HeldMarketKeys> {
  return Object.fromEntries(
    servers.flatMap((server) => {
      const own = keys.get(server.id)
      const waiting = waitingKeys(server, own)
      if (waiting.length === 0) return []
      const held: HeldMarketKeys = {
        ...(confirmPlugins && server.source === 'plugin' ? { confirmOnHost: true } : {}),
        names: waiting.map(({ name }) => name),
        now: shownTarget(server, isHere ? own : undefined),
        given: shownTargets(waiting.map(({ targets }) => targets)),
      }
      return [[server.id, held] as const]
    }),
  )
}

const reference = /\$\{([a-zA-Z_][a-zA-Z_0-9]*)\}/g
export function resolveMcpReference(
  value: string,
  env: Env,
  platform: Platform,
): { value: string; missing?: string } {
  let missing: string | undefined
  const resolved = value.replace(reference, (_, name: string) => {
    const found = getEnv(env, name, platform)
    if (found === undefined) missing ??= name
    return found ?? ''
  })
  return { value: resolved, missing }
}

/** Why nothing goes to a server, as its agents and its log read it; null when its keys may. */
function heldBack(server: MarketServer, keys: ServerKeys | undefined): string | null {
  return heldKeys(server, keys).length > 0
    ? `${server.name} waits until its saved keys are confirmed in ${PRODUCT_NAME} for the address, headers or command it has now`
    : null
}

/**
 * A fixed value as a server gets it, with the user's variables and, for a plugin's server, the
 * plugin's own secrets put in. Without `shell` the variables stay as they are written.
 */
export function resolveMcpValue(
  server: MarketServer,
  value: string,
  keys: ServerKeys | undefined,
  shell?: { env: Env; platform: Platform },
): { value: string; missing?: string; missingSecret?: string } {
  if (server.source !== 'plugin') {
    return shell ? resolveMcpReference(value, shell.env, shell.platform) : { value }
  }
  let missing: string | undefined
  let missingSecret: string | undefined
  const resolved = fillPluginSecrets(
    value,
    (key) => {
      const found = keys?.get(pluginSecretRef(key))?.value
      if (found === undefined) missingSecret ??= key
      return found ?? ''
    },
    (name, whole) => {
      if (!shell) return whole
      const found = getEnv(shell.env, name, shell.platform)
      if (found === undefined) missing ??= name
      return found ?? ''
    },
  )
  return { value: resolved, missing, missingSecret }
}

/**
 * A server's headers or environment with the inputs filled; null when a required one is empty or
 * a key was given for something else than what the server is now.
 */
function filled(
  server: MarketServer,
  keys: ServerKeys | undefined,
  shell?: { env: Env; platform: Platform },
  missing?: (name: string) => never,
): { values: { name: string; value: string }[]; secret: boolean } | null {
  if (heldBack(server, keys)) return null
  const { spec } = server
  const values: readonly McpValue[] = spec.type === 'http' ? spec.headers : spec.env
  const out: { name: string; value: string }[] = []
  let secret = false
  for (const item of values) {
    if (!('input' in item)) {
      const resolved = resolveMcpValue(server, item.value, keys, shell)
      const absent = resolved.missing ?? resolved.missingSecret
      if (absent) return missing?.(absent) ?? null
      out.push({ name: item.name, value: resolved.value })
      if (resolved.value !== item.value) secret = true
      continue
    }
    const value = keys?.get(item.name)?.value
    if (value === undefined) {
      if (item.required) return missing?.(item.name) ?? null
      continue
    }
    out.push({ name: item.name, value: `${item.prefix ?? ''}${value}` })
    secret = true
  }
  return { values: out, secret }
}

/**
 * `npx` is a `.cmd` script on Windows, which an agent cannot start as a program, so it runs
 * through `cmd /c` there. The agent quotes the words itself, which leaves cmd.exe expanding
 * `%NAME%` in them.
 */
function program(command: string, args: string[], platform: Platform): [string, string[]] {
  if (platform === 'win32' && command.toLowerCase() === 'npx') {
    return ['cmd', ['/c', command, ...args.map(literalPercents)]]
  }
  return [command, args]
}

/** Where each OAuth server stands with its sign-in. */
export interface OAuthAccess {
  access(server: MarketServer): Access
}

/** How a session reaches the router: its origin and token, and the servers it is handed. */
export interface RouterAccess {
  origin: string
  token: string
  /** The servers handed to the session, which its token may then reach. */
  allow(serverIds: readonly string[]): void
  /**
   * Servers the session reaches only through Kettu's tool gateway, for an agent that drops
   * tools.
   */
  gate?(serverIds: readonly string[]): void
}

/**
 * For an agent that drops MCP tools past a budget of its own: a server whose tools Kettu knows to
 * be small is declared, up to a total, and every other one goes behind Kettu's tool gateway.
 */
export const GATED_SERVER_BYTES = 6_000
export const DECLARED_LIBRARY_BYTES = 12_000

/** The environment variables the bridge reads where to connect from. */
export const BRIDGE_ENV = { url: 'KETTU_MCP_URL', token: 'KETTU_MCP_TOKEN' } as const

/**
 * What an agent that speaks only stdio starts to reach a server of the host's: the bridge to
 * `server`, with the session's token in its environment and nowhere else.
 */
export function bridgeEntry(
  handed: Handed,
  server: string,
  agentId: AgentId,
  access: Pick<RouterAccess, 'origin' | 'token'>,
  options: { bridge: string; platform: Platform; env?: Env },
): McpServer {
  // Some agents start a server with these variables alone, and without this one Windows opens no
  // socket.
  const root =
    options.platform === 'win32' && options.env
      ? getEnv(options.env, 'SystemRoot', options.platform)
      : undefined
  return {
    type: 'stdio',
    ...handed,
    command: options.bridge,
    args: ['mcp', 'connect', server, '--agent', agentId],
    env: [
      { name: BRIDGE_ENV.url, value: access.origin },
      { name: BRIDGE_ENV.token, value: access.token },
      ...(root ? [{ name: 'SystemRoot', value: root }] : []),
    ],
    secret: true,
  }
}

/**
 * What may be a key of a server as it is written or handed to an agent: every fixed header or
 * environment value, which one added by hand may hold a key in, and the keys among its arguments
 * and in its address.
 */
export function writtenKeys(
  spec: McpSpec | McpServer,
  shell?: { env: Env; platform: Platform },
): string[] {
  const values: string[] = []
  for (const item of spec.type === 'stdio' ? spec.env : spec.headers) {
    if ('input' in item) continue
    const own = [item.value]
    // A reference reaches the process as what it names, which is masked as well.
    if (shell) own.push(resolveMcpReference(item.value, shell.env, shell.platform).value)
    values.push(...(isKeyValue(item) || isUnnamedKey(item) ? own.flatMap(keyForms) : own))
  }
  if (spec.type === 'stdio') {
    values.push(...argKeys(spec.args, spec.command).flatMap(({ value }) => keyForms(value)))
  }
  values.push(...(spec.type === 'stdio' ? spec.args : [spec.url]).flatMap(urlParts))
  return values
}

/**
 * Masks what a server's process may print of its keys: the values of its inputs and what may be a
 * key in the server itself, then `then`.
 */
export function serverMasker(
  server: MarketServer | undefined,
  keys: MarketKeys,
  then: (text: string) => string = (text) => text,
  shell?: { env: Env; platform: Platform },
): (text: string) => string {
  const ownKeys = server ? keys.get(server.id) : undefined
  const values = [...(ownKeys?.values() ?? [])].map((key) => key.value)
  if (server) {
    values.push(...writtenKeys(server.spec, shell))
    if (server.source === 'plugin') {
      for (const item of server.spec.type === 'stdio' ? server.spec.env : server.spec.headers) {
        if ('input' in item) continue
        const resolved = resolveMcpValue(server, item.value, ownKeys, shell).value
        if (resolved !== item.value) values.push(resolved)
      }
    }
  }
  // The longest first, so a value that holds another is masked whole.
  values.sort((a, b) => b.length - a.length)
  const own = createRedactor({ secrets: () => values })
  return (text) => then(own(text))
}

/**
 * A server's fixed headers and filled inputs, as its requests carry them, or why none may go.
 * Throws while a secret of its plugin is not set, rather than ask the server without it.
 */
export function serverHeaders(
  server: MarketServer,
  keys: MarketKeys,
  shell?: { env: Env; platform: Platform },
  missing?: (name: string, source?: 'plugin') => never,
): Record<string, string> | string {
  if (server.spec.type !== 'http') return {}
  const own = keys.get(server.id)
  const held = heldBack(server, own)
  if (held) return held
  const waits = missingSecrets(server, own)
  if (waits.length > 0) {
    missing?.(waits.join(', '), 'plugin')
    throw new Error(waitingText(server, waits))
  }
  const values = filled(server, own, shell, missing)
  if (!values) return `${server.name} is missing a required value`
  return Object.fromEntries(values.values.map((value) => [value.name, value.value]))
}

/**
 * What a command server runs for the router: the program, its arguments and its environment, the
 * login shell's with the runtime's and the filled inputs over it; or why it cannot run.
 */
export function serverCommand(
  server: MarketServer,
  keys: MarketKeys,
  env: Readonly<Env>,
  node: NodeRuntime | undefined,
  platform: Platform = process.platform as Platform,
): ServerCommand | string {
  const { spec } = server
  if (spec.type !== 'stdio') return `${server.name} is not a command`
  if (spec.runtime === 'node' && !node) return `${server.name} needs ${PRODUCT_NAME}'s Node.js`
  const own = keys.get(server.id)
  const held = heldBack(server, own)
  if (held) return held
  const waits = missingSecrets(server, own)
  if (waits.length > 0) return waitingText(server, waits)
  const values = filled(server, own, { env, platform })
  if (!values) return `${server.name} is missing a required value`
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) if (value !== undefined) out[name] = value
  const runtime = spec.runtime === 'node' ? node : undefined
  Object.assign(out, runtime?.env ?? {})
  for (const value of values.values) out[value.name] = value.value
  return runtime
    ? { command: runtime.command, args: [...spec.args], env: out }
    : { command: spec.command, args: [...spec.args], env: out }
}

/** The name a server is handed under, and the agent's own servers it stands in for. */
interface Handed {
  name: string
  replaces?: string[]
}

/** A command as the agent runs it, for a server handed straight to it. */
function direct(
  server: MarketServer,
  handed: Handed,
  keys: MarketKeys,
  platform: Platform,
  node: NodeRuntime | undefined,
  env: Env | undefined,
): McpServer | null {
  const { spec } = server
  if (spec.type !== 'stdio') return null
  const values = filled(server, keys.get(server.id), env && { env, platform })
  if (!values) return null
  const runtime = spec.runtime === 'node' ? node : undefined
  const [command, args] = runtime
    ? [runtime.command, spec.args]
    : program(spec.command, spec.args, platform)
  const runtimeEnv = Object.entries(runtime?.env ?? {}).map(([key, value]) => ({
    name: key,
    value,
  }))
  return {
    type: 'stdio',
    ...handed,
    command,
    args,
    env: [...runtimeEnv, ...values.values],
    ...(values.secret ? { secret: true } : {}),
  }
}

/** Why a server is not handed to a session: a value of it is not set, or it is not signed in to. */
export type McpSkip = 'key' | 'sign-in'

/** What an agent's tool names tell apart of a server's name: neither its case nor `-` from `_`. */
function sameToolPrefix(name: string): string {
  return name.replace(/-/g, '_').toLowerCase()
}

/** A server's name without an `mcp_` of its own. */
function bareName(name: string): string {
  return name.replace(/^(?:mcp[-_]+)+(?=[A-Za-z0-9])/i, '')
}

/** A server the agent's own configuration sets up, by where it connects or what it starts. */
export interface OwnServer {
  name: string
  endpoint: McpEndpoint
  /** Its headers or environment. */
  values?: Readonly<Record<string, string>>
}

/** Whether the agent's own entry has each header or variable the library's server has. */
function carries(item: OwnServer, server: MarketServer, keys: ServerKeys | undefined): boolean {
  const { spec } = server
  const values: readonly McpValue[] = spec.type === 'http' ? spec.headers : spec.env
  const headers = spec.type === 'http'
  const own = new Map(
    Object.entries(item.values ?? {}).map(([name, value]) => [
      headers ? name.toLowerCase() : name,
      value,
    ]),
  )
  return values.every((value) => {
    const has = own.get(headers ? value.name.toLowerCase() : value.name)
    if (!('input' in value)) return has === value.value
    const input = keys?.get(value.name)?.value
    return input === undefined ? !value.required : has === `${value.prefix ?? ''}${input}`
  })
}

/** The library server a bridge entry connects to, or null for any other entry. */
function bridgeTarget(endpoint: McpEndpoint): string | null {
  if (endpoint.type !== 'stdio' || !isBridgeSpec(endpoint)) return null
  return endpoint.args[2] ?? null
}

/** Where a library server connects or what it starts, as its fingerprint compares it. */
export function endpointOf(spec: McpSpec): McpEndpoint {
  return spec.type === 'stdio'
    ? { type: 'stdio', command: spec.command, args: spec.args }
    : { type: spec.transport === 'sse' ? 'sse' : 'http', url: spec.url }
}

/**
 * The servers among `servers` that go to `agentId`, as its sessions get them. Each goes through
 * the router: by its path to an agent that speaks HTTP, by the bridge to one that speaks only
 * stdio. A command set to run by each agent goes to it directly, as does any command when there
 * is no bridge for a stdio-only agent, which `fellBack` hears of. One that names a secret of its
 * plugin never does: several agents write what they are handed to a file, so it goes through the
 * router or not at all. A server whose required input has no value is left out, as is one whose
 * keys wait to be confirmed for its new address and one that signs in while it is not connected;
 * one whose name
 * another server already has, such as Kettu's own, gets a number after it. For an agent that
 * merges same-name servers, the agent's own copy of a server, or its server of the same name, is
 * turned off for the session instead, and Kettu's goes under a name its configuration lacks.
 */
export function libraryServers(
  servers: readonly MarketServer[],
  keys: MarketKeys,
  agentId: AgentId,
  transports: McpTransports,
  options: {
    platform: Platform
    env?: Env
    taken?: readonly string[]
    oauth?: OAuthAccess
    router?: RouterAccess | null
    /** The bridge program, when this build has one. */
    bridge?: string | null
    /** Kettu's own Node.js, for the servers that run on it. */
    node?: NodeRuntime
    /**
     * For an agent that drops tools: the tools each server listed last, null when unknown, which
     * decide what is declared and what goes behind the gateway.
     */
    gateway?: { known(server: MarketServer): readonly unknown[] | null }
    /** Servers a workflow step names, by name or id, which its session gets while they are on. */
    also?: readonly string[]
    fellBack?(server: MarketServer, why: string): void
    /** A server the session should get was left out, for what the user has yet to give it. */
    skipped?(server: MarketServer, why: McpSkip): void
    rejected?(server: MarketServer, reason: ProferProblem): void
    /**
     * The servers the agent's own configuration sets up. One that is a library server as it is
     * stays the agent's; for one Kettu asks more of, Kettu's stands in where the agent lets it.
     */
    own?: readonly OwnServer[]
    /** What the agent does with those, when it is not what its harness does by itself. */
    ownMcp?: OwnMcp | null
    /** Kettu holds back something of the server in this session, besides the tools turned off. */
    holds?(server: MarketServer): boolean
    /** The agent also runs its own copies of a server that Kettu holds something back of. */
    copies?(server: MarketServer, names: string[]): void
    /**
     * Servers declared by untrusted project files (such as `.mcp.json`): never used to rename a
     * library server, only matched by fingerprint so duplicates can be suppressed.
     */
    projectOwn?: readonly OwnServer[]
    /** All server names in the agent's configuration, those that are off or not readable too. */
    reservedNames?: readonly string[]
    /** The session's project, which a server set to some projects only goes to when it names. */
    project?: string
    /** What the session's Bot carries; null or absent for an ordinary session. */
    carry?: BotCarry | null
    /** Each server handed, under the name the agent knows it by and how it reaches it. */
    handed?(server: MarketServer, name: string, how: 'router' | 'agent' | 'gateway' | 'own'): void
  },
): McpServer[] {
  const used = new Set(options.taken ?? [])
  const out: McpServer[] = []
  const allowed: string[] = []
  const profer = harnessOf(agentId) === 'profer'
  const accept = (server: MarketServer, entry: McpServer): boolean => {
    if (!profer) return true
    const reason = proferServerProblem(entry, [...(options.taken ?? []), ...out.map((s) => s.name)])
    if (!reason) return true
    options.rejected?.(server, reason)
    return false
  }
  const own = options.own ?? []
  const projectOwn = options.projectOwn ?? []
  const ownNames = new Set(own.map((item) => item.name))
  const projectNames = new Set(projectOwn.map((item) => item.name))
  const reservedNames = new Set(options.reservedNames ?? [])
  const libraryNames = servers.map((server) => server.name)
  const traits = options.ownMcp === undefined ? ownMcpOf(harnessOf(agentId)) : options.ownMcp
  const pi = harnessOf(agentId) === 'pi'
  const key = pi ? sameToolPrefix : (name: string): string => name.replace(/\s+/g, '_')
  // An entry Kettu wrote for the agent's terminal runs the bridge to this very server.
  const isIt = (server: MarketServer, item: OwnServer): boolean =>
    mcpFingerprint(item.endpoint) === mcpFingerprint(endpointOf(server.spec)) ||
    bridgeTarget(item.endpoint) === server.name
  const restricted = (server: MarketServer): boolean =>
    (server.toolsOff?.length ?? 0) > 0 || options.holds?.(server) === true
  /** The agent's own entry that already is what Kettu would hand it, so it goes on running it. */
  const already = (server: MarketServer): OwnServer | undefined => {
    if (!traits || restricted(server) || serverSecretKeys(server).length > 0) return undefined
    if (server.spec.type === 'http' && server.spec.oauth) return undefined
    if (server.spec.type === 'stdio' && ['folder', 'all'].includes(runOf(server).mode)) return
    const same = own.filter(
      (item) =>
        isIt(server, item) &&
        bridgeTarget(item.endpoint) === null &&
        carries(item, server, keys.get(server.id)),
    )
    return same.find((item) => item.name === server.name) ?? same[0]
  }
  const nameOf = (server: MarketServer): Handed => {
    const copies = [...own, ...projectOwn].filter((item) => isIt(server, item))
    // Under the name of the agent's own copy Kettu's takes its place, unless the agent's own wins.
    const same =
      traits?.sameName === 'own'
        ? undefined
        : (own.find(
            (item) => item.name === server.name && isIt(server, item) && !used.has(item.name),
          ) ?? own.find((item) => isIt(server, item) && !used.has(item.name)))
    const others = new Set(
      [...ownNames, ...reservedNames, ...(traits?.sameName === 'own' ? projectNames : [])].map(key),
    )
    const taken = (name: string): boolean => used.has(name) || used.has(key(name))
    // Pi says `mcp__` before each server's name, so `mcp_docs` is `docs` where no other server is.
    const bare = pi ? bareName(server.name) : server.name
    const free =
      bare !== server.name &&
      !taken(bare) &&
      ![...others, ...[...projectNames, ...libraryNames].map(key)].includes(key(bare))
    let name = same?.name ?? (free ? bare : server.name)
    // Another server of that name is the agent's own, and both stay.
    if (!same && others.has(key(name))) name += RENAMED_SERVER_SUFFIX
    if (profer) {
      name = proferServerName(name, new Set([...used, ...others]))
    } else {
      const base = name
      for (let n = 2; taken(name) || (!same && others.has(key(name))); n++) name = `${base}-${n}`
    }
    used.add(name)
    used.add(key(name))
    // Copies of the same server under other names, such as an alias in the agent's configuration
    // or a project's file, are not shadowed by `name`.
    const replaces = [
      ...new Set(
        copies
          .map((item) => item.name)
          .filter((item) => item !== name && (traits?.sameName === 'own' || !used.has(item))),
      ),
    ]
    if (restricted(server) && !traits?.leavesOut) {
      const left = copies
        .filter((item) => bridgeTarget(item.endpoint) === null)
        .map((item) => item.name)
        .filter((item) => traits?.sameName !== 'kettu' || item !== name)
      if (left.length > 0) options.copies?.(server, [...new Set(left)])
    }
    return replaces.length > 0 ? { name, replaces } : { name }
  }
  const shell = { env: options.env ?? {}, platform: options.platform }
  const router = options.router ?? null
  const gated: string[] = []
  let declared = 0
  for (const server of servers) {
    const named = options.also?.includes(server.name) || options.also?.includes(server.id)
    if (
      !(server.on && named) &&
      !carriesTool('mcp', server, options.carry ?? null, agentId, options.project)
    ) {
      continue
    }
    const mine = already(server)
    if (mine) {
      options.handed?.(server, mine.name, 'own')
      continue
    }
    const { spec } = server
    if (!filled(server, keys.get(server.id), shell)) {
      options.skipped?.(server, 'key')
      continue
    }
    if (spec.type === 'stdio' && spec.runtime === 'node' && !options.node) continue
    if (spec.type === 'http' && spec.oauth && options.oauth?.access(server) === null) {
      options.skipped?.(server, 'sign-in')
      continue
    }
    const keepsSecret = serverSecretKeys(server).length > 0
    const byAgent = spec.type === 'stdio' && runOf(server).mode === 'agent' && !keepsSecret
    if (byAgent || !router) {
      if (spec.type !== 'stdio' || !transports.mcpStdio || keepsSecret) continue
      const entry = direct(
        server,
        nameOf(server),
        keys,
        options.platform,
        options.node,
        options.env,
      )
      if (profer && entry?.type === 'stdio') {
        // ACP rejects duplicate keys. Configured values override the runtime environment.
        entry.env = [...new Map(entry.env.map((pair) => [pair.name, pair])).values()]
      }
      if (entry && accept(server, entry)) {
        out.push(entry)
        options.handed?.(server, entry.name, 'agent')
      }
      continue
    }
    if (options.gateway && router.gate) {
      const known = options.gateway.known(server)
      const bytes = known === null ? Infinity : JSON.stringify(known).length
      if (bytes > GATED_SERVER_BYTES || declared + bytes > DECLARED_LIBRARY_BYTES) {
        gated.push(server.id)
        options.handed?.(server, server.name, 'gateway')
        continue
      }
      declared += bytes
    }
    if (transports.mcpHttp) {
      const entryName = nameOf(server)
      const entry: McpServer = {
        type: 'http',
        ...entryName,
        url: `${router.origin}${serverPath(server.id)}`,
        headers: [{ name: 'Authorization', value: `Bearer ${router.token}` }],
        secret: true,
      }
      if (!accept(server, entry)) continue
      options.handed?.(server, entryName.name, 'router')
      out.push(entry)
      allowed.push(server.id)
      continue
    }
    if (!transports.mcpStdio) continue
    if (!options.bridge) {
      if (keepsSecret) {
        options.fellBack?.(
          server,
          'this build has no bridge, and a server with a secret is not handed to an agent to run',
        )
      } else if (spec.type === 'stdio') {
        const entry = direct(
          server,
          nameOf(server),
          keys,
          options.platform,
          options.node,
          options.env,
        )
        if (entry) {
          out.push(entry)
          options.handed?.(server, entry.name, 'agent')
        }
        options.fellBack?.(server, 'this build has no bridge, so the agent runs it itself')
      } else {
        options.fellBack?.(
          server,
          'this build has no bridge, so a stdio-only agent cannot reach it',
        )
      }
      continue
    }
    const entryName = nameOf(server)
    options.handed?.(server, entryName.name, 'router')
    out.push(
      bridgeEntry(entryName, server.name, agentId, router, {
        bridge: options.bridge,
        platform: options.platform,
        env: options.env,
      }),
    )
    allowed.push(server.id)
  }
  if (router && allowed.length > 0) router.allow(allowed)
  if (router?.gate && gated.length > 0) router.gate(gated)
  return out
}

export function changedServers(
  servers: readonly MarketServer[],
  keys: MarketKeys,
  now: readonly MarketServer[],
  current: MarketKeys,
) {
  // A process runs with the keys and the command it started with, so a change stops it.
  const before = new Map(servers.map((server) => [server.id, server]))
  const changed = new Set(
    now
      .filter((server) => {
        const was = before.get(server.id)
        const runs = (item: MarketServer, all: MarketKeys) => {
          const own = all.get(item.id)
          const values = [...(own ?? [])].map(([name, { value }]) => [name, value])
          return JSON.stringify([item.name, item.spec, item.run, values, heldKeys(item, own)])
        }
        return !was || runs(was, keys) !== runs(server, current)
      })
      .map((server) => server.id),
  )
  return { before, changed }
}

// Projects do not change what an agent is handed in general, only which sessions get it.
export function serverProjects(list: readonly MarketServer[], agentId: AgentId): string {
  return JSON.stringify(
    list
      .filter((server) => serverFor(server, agentId))
      .map((server) => [server.projects, (server.toolsOff?.length ?? 0) > 0]),
  )
}
