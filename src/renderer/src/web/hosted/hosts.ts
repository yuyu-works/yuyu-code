// The hosts the hosted web client paired with, kept for each Kettu account apart, so another account
// signed in on the same browser never lists them; and how it reaches one, through the relays it
// signs in to. The account's tokens go only to the project's relays.

import type { Platform } from '@shared/platform'
import type { RelayProblem } from '@shared/remote/hosts'
import { trustedRelay, type HostRelay } from '@shared/remote/relay'
import {
  dialRelay,
  RELAY_STAGGER_MS,
  type RelayAttempt,
  type RelayDialResult,
  type RelayEndpoint,
  type RelayPeer,
} from '@shared/remote/relay-device'
import type { Transport } from '@shared/remote/transport'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import type { Dial } from '@shared/remote/link'
import { HOSTED_STORE, run } from '../storage'
import { openIfLocked, sealIfLocked } from '../lock-session'
import { relayUrl } from './config'

export interface HostedHost {
  /** The host's X25519 public key, which every handshake is encrypted to. */
  hostKey: Uint8Array
  relay: HostRelay
  /** The host's name and this browser's name there, as the last welcome said. */
  name: string
  deviceName: string
  /** The Kettu account the last welcome named, null for none; absent before accounts were kept. */
  account?: string | null
  /** The host turned this browser away as another account's, until its next welcome. */
  otherAccount?: true
  /** The name this browser shows for the host in place of its own. */
  displayName?: string
  /** As the last welcome said, and when; shown while the host is not connected. */
  platform?: Platform
  version?: string
  lastOnlineAt?: number
}

/** Whether a host is folded away as another account's than the one signed in to now. */
export function foldedHosted(host: HostedHost, accountId: string): boolean {
  if (host.otherAccount) return true
  return host.account !== undefined && host.account !== null && host.account !== accountId
}

export interface AccountHosts {
  hosts: HostedHost[]
  /** The relay id of the home, the host the page opens with. */
  current: string | null
}

/** How long the relays have to join a host. */
const RELAY_TIMEOUT_MS = 15_000

const recordOf = (accountId: string): string => `hosts:${accountId}`

function isHostedHost(value: unknown): value is HostedHost {
  const host = value as Partial<HostedHost> | null
  return (
    host?.hostKey instanceof Uint8Array &&
    typeof host.relay?.id === 'string' &&
    Array.isArray(host.relay.urls) &&
    typeof host.name === 'string' &&
    typeof host.deviceName === 'string'
  )
}

export async function loadHosts(accountId: string): Promise<AccountHosts> {
  const raw = await run('readonly', (store) => store.get(recordOf(accountId)), HOSTED_STORE)
  const value = (await openIfLocked(raw)) as Partial<AccountHosts> | undefined
  const hosts = Array.isArray(value?.hosts) ? value.hosts.filter(isHostedHost) : []
  const current = typeof value?.current === 'string' ? value.current : null
  return { hosts, current: hosts.some((h) => h.relay.id === current) ? current : null }
}

export async function saveHosts(accountId: string, hosts: AccountHosts): Promise<void> {
  const stored = await sealIfLocked(hosts)
  await run('readwrite', (store) => store.put(stored, recordOf(accountId)), HOSTED_STORE)
}

let updating: Promise<unknown> = Promise.resolve()

/**
 * Changes what is kept now, one change after another, so a page never puts back what another tab
 * added or removed since it read the list.
 */
export function updateHosts(
  accountId: string,
  change: (hosts: AccountHosts) => AccountHosts,
): Promise<void> {
  const updated = updating.then(async () =>
    saveHosts(accountId, change(await loadHosts(accountId))),
  )
  updating = updated.catch(() => {})
  return updated
}

/** Whether both are the same computer, whatever its relay or name became. */
export function sameHost(a: HostedHost, b: HostedHost): boolean {
  return (
    a.hostKey.length === b.hostKey.length && a.hostKey.every((byte, i) => byte === b.hostKey[i])
  )
}

/** The hosts with `host` added, or put in place of the same one; the page's home stays. */
export function withHost(hosts: AccountHosts, host: HostedHost): AccountHosts {
  const others = hosts.hosts.filter((h) => h.relay.id !== host.relay.id && !sameHost(h, host))
  const home = currentHost(hosts)
  return { hosts: [...others, host], current: home?.relay.id ?? host.relay.id }
}

/** The hosts with what is known of `host` in its place. */
export function replacedHost(hosts: AccountHosts, host: HostedHost): AccountHosts {
  const was = hosts.hosts.find((h) => sameHost(h, host))
  return {
    hosts: hosts.hosts.map((h) => (h === was ? host : h)),
    current: was && hosts.current === was.relay.id ? host.relay.id : hosts.current,
  }
}

/** The hosts without `host`; the first of the rest is the home when it was. */
export function withoutHost(hosts: AccountHosts, host: HostedHost): AccountHosts {
  const rest = hosts.hosts.filter((h) => !sameHost(h, host))
  const current = rest.some((h) => h.relay.id === hosts.current) ? hosts.current : null
  return { hosts: rest, current: current ?? rest[0]?.relay.id ?? null }
}

/** The home: the one chosen last, else the first. */
export function currentHost(hosts: AccountHosts): HostedHost | null {
  return hosts.hosts.find((h) => h.relay.id === hosts.current) ?? hosts.hosts[0] ?? null
}

/** Why the relay did not join a host, which the dial rejects with. */
export class RelayMiss extends Error {
  constructor(readonly problem: RelayProblem) {
    super(`The relay did not reach the host: ${problem}`)
    this.name = 'RelayMiss'
  }
}

/** The relay regions as a dial uses them: ranked, and told how each try went. */
export interface DialRegions {
  credentials?(token: () => string | null): {
    current?(): boolean
    login?: AbortSignal
    directory?(named: string[]): {
      ready: Promise<void>
      tokenFor(url: string): string | null
    } | null
    renewal?(): Promise<string | null> | null
    peer?: RelayPeer
    tokenFor(url: string): string | null
    refused(url: string, sent?: string): void
  }
  /** The relays to try, in order, of those the host named. */
  endpoints(hostId: string, named: string[]): RelayEndpoint[]
  dialed(url: string, outcome: RelayAttempt): void
  track?(url: string, transport: Transport): void
  /** The region a connection joined through drains; `leave` closes that connection. */
  drained(url: string, leave: () => void): void
}

/** The project's relays among those a host named, the main one included. */
export function namedRelays(relay: HostRelay): string[] {
  return [...new Set([...relay.urls, relayUrl])].filter((url) => trustedRelay(url, relayUrl))
}

/**
 * Wraps `regions` so endpoints explicitly confirmed to host the target (such as live `/v1/hosts`
 * discovery results or a fresh pairing code) are dialed before speculative cold-start regions,
 * while preserving relative ordering within each group and keeping all fallback endpoints.
 */
export function prioritizeRelays(regions: DialRegions, confirmed: readonly string[]): DialRegions {
  if (confirmed.length === 0) return regions
  const known = new Set(confirmed)
  return {
    credentials: regions.credentials?.bind(regions),
    endpoints: (hostId, named) => {
      const all = regions.endpoints(hostId, named)
      const primary = all.filter((endpoint) => known.has(endpoint.url))
      if (primary.length === 0 || primary.length === all.length) return all
      const fallback = all.filter((endpoint) => !known.has(endpoint.url))
      return [...primary, ...fallback]
    },
    dialed: (url, outcome) => regions.dialed(url, outcome),
    track: (url, transport) => regions.track?.(url, transport),
    drained: (url, leave) => regions.drained(url, leave),
  }
}

/** Stop waiting for this dial without cancelling the shared operation. */
async function waitForDial<T>(
  pending: Promise<T>,
  deadline: number,
  signal?: AbortSignal,
  login?: AbortSignal,
): Promise<T | undefined> {
  const abort = () => new DOMException('The request was aborted', 'AbortError')
  if (signal?.aborted || login?.aborted) throw abort()
  const remaining = deadline - performance.now()
  if (remaining <= 0) return undefined
  const wait = Promise.withResolvers<T | undefined>()
  const cancel = () => wait.reject(abort())
  const timer = setTimeout(() => wait.resolve(undefined), Math.ceil(remaining))
  const page = typeof window === 'undefined' ? null : window
  page?.addEventListener('pagehide', cancel)
  signal?.addEventListener('abort', cancel)
  login?.addEventListener('abort', cancel)
  try {
    void pending.then(wait.resolve, wait.reject)
    return await wait.promise
  } finally {
    clearTimeout(timer)
    page?.removeEventListener('pagehide', cancel)
    signal?.removeEventListener('abort', cancel)
    login?.removeEventListener('abort', cancel)
  }
}

/** Give a newly verified route the same stagger and deadline as the original batch. */
async function staggeredDial(
  first: (signal: AbortSignal) => Promise<RelayDialResult>,
  ready: Promise<void>,
  extra: (signal: AbortSignal) => Promise<RelayDialResult> | null,
  deadline: number,
  signal?: AbortSignal,
  login?: AbortSignal,
): Promise<RelayDialResult> {
  const round = new AbortController()
  const stop = () => round.abort()
  const page = typeof window === 'undefined' ? null : window
  if (signal?.aborted || login?.aborted) return { kind: 'aborted' }
  signal?.addEventListener('abort', stop)
  login?.addEventListener('abort', stop)
  page?.addEventListener('pagehide', stop)
  const stagger = Promise.withResolvers<void>()
  const timer = setTimeout(stagger.resolve, RELAY_STAGGER_MS)

  const accept = (result: RelayDialResult): RelayDialResult => {
    if (result.kind !== 'joined') return result
    // Both sockets may have joined and detached their abort handlers in the same turn.
    if (round.signal.aborted) {
      result.socket.close(1000)
      return { kind: 'aborted' }
    }
    stop()
    return result
  }
  try {
    const initial = first(round.signal).then(accept)
    const gate = Promise.all([ready, Promise.race([initial, stagger.promise])])
    try {
      await waitForDial(gate, deadline, round.signal)
    } catch (error) {
      if (!round.signal.aborted) throw error
    }
    const next = !round.signal.aborted && performance.now() < deadline ? extra(round.signal) : null
    const [primary, fallback] = await Promise.all([initial, next?.then(accept)])
    if (primary.kind === 'joined') return primary
    if (fallback?.kind === 'joined') return fallback
    if (round.signal.aborted) return { kind: 'aborted' }
    if (!fallback || primary.kind === 'forbidden') return primary
    if (fallback.kind === 'forbidden') return fallback
    return primary.kind === 'offline' ? primary : fallback
  } finally {
    clearTimeout(timer)
    stop()
    signal?.removeEventListener('abort', stop)
    login?.removeEventListener('abort', stop)
    page?.removeEventListener('pagehide', stop)
  }
}

/**
 * Dials the host through its relays, the project's main one included, with the token `token`
 * gives; `missed` hears why a try did not join. `regions` says which relays that token may go to,
 * the host's regions first in the order of the whole path.
 */
export function relayDial(
  relay: HostRelay,
  token: () => Promise<string | null>,
  missed: (problem: RelayProblem | null) => void,
  regions: DialRegions,
  pairingSignal?: AbortSignal,
  additional?: Promise<unknown>,
): Dial {
  const named = namedRelays(relay)
  return async (attemptSignal) => {
    const signal = pairingSignal ?? attemptSignal
    if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError')
    let access: string | null = null
    const credentials = regions.credentials?.(() => access)
    access = await token()
    if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError')
    const deadline = performance.now() + RELAY_TIMEOUT_MS
    // Asked after the token, which says which relays may get it.
    // A node grant may outlive the main grant. Own relays always dial without either one.
    const candidates = () =>
      regions
        .endpoints(relay.id, named)
        .filter(
          ({ url, token }) => token === null || (credentials ? credentials.tokenFor(url) : access),
        )
    let usable = candidates()
    const pending = usable.length === 0 && credentials?.renewal?.()
    if (pending) {
      access = (await waitForDial(pending, deadline, signal, credentials?.login)) ?? null
      if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError')
      if (performance.now() < deadline) usable = candidates()
    }
    if (!access && usable.length === 0) {
      missed('signed_out')
      throw new RelayMiss('signed_out')
    }
    const late = credentials?.directory?.(
      named.filter((url) => !usable.some((endpoint) => endpoint.url === url)),
    )
    let joined: Transport | null = null
    const tried = additional && new Set<string>()
    const attempt = (
      relays: RelayEndpoint[],
      signal?: AbortSignal,
      tokenFor = credentials?.tokenFor,
    ) => {
      if (tried) for (const { url } of relays) tried.add(url)
      return dialRelay({
        relays,
        id: relay.id,
        token: access,
        ...credentials,
        tokenFor,
        openSocket: (url) => new WebSocket(url),
        timeoutMs: deadline - performance.now(),
        attempted: (url, outcome) => {
          if (!late || outcome !== 'joined') regions.dialed(url, outcome)
        },
        drained: (url) => regions.drained(url, () => joined?.close()),
        ...(signal ? { signal } : {}),
      })
    }
    let result = late
      ? await staggeredDial(
          (round) => attempt(usable, round),
          late.ready,
          (round) => {
            const extra = candidates().filter(({ url, node }) => node && late.tokenFor(url))
            return extra.length ? attempt(extra, round, late.tokenFor) : null
          },
          deadline,
          signal,
          credentials?.login,
        )
      : await attempt(usable, signal)
    const busy =
      result.kind === 'refused' && (result.reason === 'too_many' || result.reason === 'timeout')
    if (
      additional &&
      tried &&
      access &&
      (busy || result.kind === 'unreachable' || result.kind === 'offline')
    ) {
      // A pairing refresh can add routes beyond the late named nodes. Share the original budget.
      await waitForDial(additional, deadline, signal, credentials?.login)
      if (performance.now() < deadline && credentials?.current?.() !== false) {
        access = (await waitForDial(token(), deadline, signal, credentials?.login)) ?? null
        if (access && performance.now() < deadline && credentials?.current?.() !== false) {
          const more = candidates().filter(({ url }) => !tried.has(url))
          if (more.length) {
            const next = await attempt(more, signal)
            if (next.kind !== 'unreachable') result = next
          }
        }
      }
    }
    if (result.kind === 'aborted') {
      throw new DOMException('The request was aborted', 'AbortError')
    }
    if (result.kind === 'joined') {
      if (late) regions.dialed(result.relay, 'joined')
      missed(null)
      joined = await webSocketTransport(result.socket, true)
      regions.track?.(result.relay, joined)
      return joined
    }
    const problem: RelayProblem =
      result.kind === 'offline'
        ? 'host_offline'
        : result.kind === 'forbidden'
          ? 'wrong_account'
          : 'unreachable'
    missed(problem)
    throw new RelayMiss(problem)
  }
}
