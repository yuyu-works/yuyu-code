// A device's side of the relay: asks each of a host's relays in turn to join it to the host, the
// next one starting when the one before has not joined in a moment, and keeps the first that
// does. It asks each to say when its region drains, which it may later do on the joined socket.
// Runs on the standard WebSocket API alone, so the desktop app and the web client share it.

import {
  CONNECT_TIMEOUT_MS,
  connectMessage,
  connectSocketPath,
  isDrain,
  isJoined,
  relayRefusal,
  relaySocketUrl,
  type RelayRefusal,
} from './relay'

/** How long a relay has to join before the next one is asked too (auto mode). */
export const RELAY_STAGGER_MS = 2000

/** How long a priority tier waits on blackhole silence before advancing to the next tier. */
export const PRIORITY_TIER_STAGGER_MS = 1800

/**
 * How much later a sponsor node starts than the others of its tier: joining takes some four round
 * trips, so this stands for the 30 ms one has to be faster by.
 */
export const SPONSOR_START_DELAY_MS = 120

export type RelayDialResult =
  | { kind: 'joined'; socket: WebSocket; relay: string }
  /** Every relay that answered said the host is not signed in to it. */
  | { kind: 'offline' }
  /** A relay refused this device's account: it is not the host's, or the sign-in is not valid. */
  | { kind: 'forbidden' }
  /** A relay refused for another reason, such as too many connections. */
  | { kind: 'refused'; reason: RelayRefusal }
  /** No relay answered. */
  | { kind: 'unreachable' }
  | { kind: 'aborted' }

/** A relay to try: its origin, and the pin of its certificate when it is at an IP address. */
export interface RelayEndpoint {
  id?: string
  url: string
  pin?: string
  /** Overrides `options.token` for this endpoint (e.g. `null` for an own relay). */
  token?: string | null
  /** Explicit self-hosted relay flag: guarantees `token: null` is always sent. */
  own?: boolean
  /** Priority tier index (0 = highest) used when `mode === 'priority'`. */
  tier?: number
  /**
   * A node beside the main relay, which takes a token of its own: one it does not take is one to
   * replace, and says nothing of whose account the host is.
   */
  node?: boolean
  /** A node someone shares, which starts a little after the others of its tier. */
  sponsor?: boolean
  /** The relay picked by hand: unless it is cooling down, it is tried before the rest of its tier. */
  picked?: boolean
  /** True when this endpoint is currently cooling down after recent failures. */
  coolingDown?: boolean
}

/** How one relay's try ended, for the day's report. */
export type RelayAttempt = 'joined' | 'unreachable' | 'answered'

export interface RelayDialOptions {
  /** The relays, in the order to try them. */
  relays: (string | RelayEndpoint)[]
  /** The host's relay id. */
  id: string
  /**
   * This device's relay token, or its access token where the relays take no other; null for a
   * relay the host's owner runs, which takes none.
   */
  token: string | null
  /** Recheck after a stagger or socket handshake. A withdrawn credential cancels this attempt. */
  tokenFor?(relay: string): string | null
  peer?: RelayPeer
  openSocket(url: string, pin?: string): WebSocket
  /** A relay's try ended: it joined, it could not be reached, or it answered without joining. */
  attempted?(relay: string, outcome: RelayAttempt): void
  /** A relay did not take the token given to it. */
  refused?(relay: string, token?: string): void
  /** The relay that joined says its region drains; the session should move. */
  drained?(relay: string): void
  /** Dialing strategy: `'priority'` dials tier-by-tier; `'auto'` (default) staggers across all relays. */
  mode?: 'priority' | 'auto'
  /** Optional predicate identifying endpoints currently cooling down (deferred in `'priority'` mode). */
  isCoolingDown?(url: string): boolean
  /** How long the whole try has. */
  timeoutMs: number
  staggerMs?: number
  /** Blackhole stagger delay between priority tiers (defaults to `staggerMs` or 1800ms). */
  tierStaggerMs?: number
  signal?: AbortSignal
}

export type RelayPeer = (url: string) => { login: number; id?: string; pin?: string }

/** Capture before a stagger, including an absent certificate pin or an unlisted origin. */
export function relayGuard(endpoint: RelayEndpoint, read?: RelayPeer): () => boolean {
  if (!read || endpoint.own || endpoint.token === null) return () => true
  const { url, pin } = endpoint
  const original = read(url)
  const id = endpoint.id ?? original.id
  const login = original.login
  const matches = original.id === id && original.pin === pin
  return () => {
    const current = read(url)
    return matches && current.login === login && current.id === id && current.pin === pin
  }
}

/** Joins the host through the first relay that can, or says why none did. */
export function dialRelay(options: RelayDialOptions): Promise<RelayDialResult> {
  const { id, token, openSocket, timeoutMs, signal } = options
  const relays: RelayEndpoint[] = options.relays.map((relay) =>
    typeof relay === 'string' ? { url: relay } : { ...relay },
  )
  const guards = new Map(relays.map((endpoint) => [endpoint, relayGuard(endpoint, options.peer)]))
  const mode = options.mode ?? 'auto'
  const stagger = options.staggerMs ?? RELAY_STAGGER_MS
  const tierStagger = options.tierStaggerMs ?? options.staggerMs ?? PRIORITY_TIER_STAGGER_MS
  return new Promise((resolve) => {
    const sockets = new Set<WebSocket>()
    const refusals: RelayRefusal[] = []
    let unsettled = relays.length
    let done = false
    let staggerTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (result: RelayDialResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (staggerTimer) clearTimeout(staggerTimer)
      signal?.removeEventListener('abort', abort)
      for (const socket of sockets) {
        if (result.kind !== 'joined' || socket !== result.socket) close(socket)
      }
      sockets.clear()
      resolve(result)
    }
    const verdict = (): RelayDialResult => {
      if (refusals.includes('forbidden')) return { kind: 'forbidden' }
      if (refusals.length === 0) return { kind: 'unreachable' }
      if (refusals.every((reason) => reason === 'offline')) return { kind: 'offline' }
      return { kind: 'refused', reason: refusals.find((reason) => reason !== 'offline')! }
    }
    const abort = (): void => finish({ kind: 'aborted' })
    const timer = setTimeout(() => finish(verdict()), timeoutMs)

    if (signal?.aborted) return finish({ kind: 'aborted' })
    signal?.addEventListener('abort', abort, { once: true })
    if (relays.length === 0) return finish({ kind: 'unreachable' })

    const attempt = (endpoint: RelayEndpoint, onSettled: () => void): void => {
      const relay = endpoint.url
      let socket: WebSocket
      try {
        socket = openSocket(relaySocketUrl(relay, connectSocketPath(id)), endpoint.pin)
      } catch {
        options.attempted?.(relay, 'unreachable')
        unsettled--
        if (!done) {
          if (unsettled === 0) return finish(verdict())
          onSettled()
        }
        return
      }
      sockets.add(socket)
      let opened = false
      let withdrawn = false
      let sent: string | undefined
      const connectTimer = setTimeout(() => close(socket), CONNECT_TIMEOUT_MS + timeoutMs)
      const onMessage = (event: MessageEvent): void => {
        if (done || !isJoined(event.data)) return
        cleanup()
        options.attempted?.(relay, 'joined')
        // Once joined, a forbidden close revokes the device's own grant. A revoked host
        // appears offline. Only report the actual grant for this connection.
        if (sent && options.tokenFor && options.refused) {
          socket.addEventListener(
            'close',
            (event) => {
              const reason = relayRefusal(event.code)
              if (reason === 'unauthorized' || reason === 'forbidden')
                options.refused?.(relay, sent)
            },
            { once: true },
          )
        }
        const { drained } = options
        if (drained) {
          const onDrain = (later: MessageEvent): void => {
            if (!isDrain(later.data)) return
            socket.removeEventListener('message', onDrain)
            drained(relay)
          }
          socket.addEventListener('message', onDrain)
        }
        finish({ kind: 'joined', socket, relay })
      }
      const onOpen = (): void => {
        if (done) return close(socket)
        // Enforce zero token leakage: self-hosted endpoints NEVER receive Kettu tokens.
        const own = endpoint.own === true || endpoint.token === null
        if (!own && !guards.get(endpoint)?.()) {
          withdrawn = true
          return close(socket)
        }
        const endpointToken = own
          ? null
          : options.tokenFor
            ? options.tokenFor(relay)
            : (endpoint.token ?? token)
        if (!own && options.tokenFor && !endpointToken) {
          withdrawn = true
          return close(socket)
        }
        if (socket.readyState !== socket.OPEN) return close(socket)
        try {
          socket.send(JSON.stringify(connectMessage(endpointToken)))
          sent = endpointToken ?? undefined
          opened = true
        } catch {
          close(socket)
        }
      }
      const onClose = (event: CloseEvent): void => {
        cleanup()
        sockets.delete(socket)
        if (opened) {
          const given = relayRefusal(event.code)
          const reason = endpoint.node && given === 'forbidden' ? 'unauthorized' : given
          if (reason === 'unauthorized') {
            if (options.tokenFor) options.refused?.(relay, sent)
            else options.refused?.(relay)
          }
          // A relay that closed without a reason answered, but said nothing of the host.
          refusals.push(reason ?? 'offline')
        }
        if (!done && !withdrawn) options.attempted?.(relay, opened ? 'answered' : 'unreachable')
        unsettled--
        if (done) return
        if (unsettled === 0) return finish(verdict())
        onSettled()
      }
      const cleanup = (): void => {
        clearTimeout(connectTimer)
        socket.removeEventListener('open', onOpen)
        socket.removeEventListener('message', onMessage)
        socket.removeEventListener('close', onClose)
      }
      socket.addEventListener('open', onOpen)
      socket.addEventListener('message', onMessage)
      socket.addEventListener('close', onClose)
    }

    if (mode === 'priority') {
      // Group endpoints by tier; defer any cooling-down endpoint behind all healthy tiers
      // so healthy lower-priority tiers advance at 0ms without blocking on a known-broken node.
      const healthyByTier = new Map<number, RelayEndpoint[]>()
      const coolingByTier = new Map<number, RelayEndpoint[]>()
      relays.forEach((endpoint, index) => {
        const cooling =
          endpoint.coolingDown === true || options.isCoolingDown?.(endpoint.url) === true
        const tierKey = (endpoint.tier ?? index) - (endpoint.picked && !cooling ? 0.5 : 0)
        const bucket = cooling ? coolingByTier : healthyByTier
        const list = bucket.get(tierKey)
        if (list) list.push(endpoint)
        else bucket.set(tierKey, [endpoint])
      })
      const tiers: RelayEndpoint[][] = [
        ...[...healthyByTier.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list),
        ...[...coolingByTier.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list),
      ]
      const tierPending = tiers.map((list) => list.length)
      let currentTier = -1

      const startTier = (index: number): void => {
        if (staggerTimer) clearTimeout(staggerTimer)
        staggerTimer = null
        if (done || index >= tiers.length || index <= currentTier) return
        currentTier = index
        const group = tiers[index]!
        // Arm blackhole stagger timer before launching attempts so synchronous failures can clear it.
        if (index + 1 < tiers.length) {
          staggerTimer = setTimeout(() => startTier(index + 1), tierStagger)
        }
        const start = (endpoint: RelayEndpoint): void => {
          if (done) return
          attempt(endpoint, () => {
            tierPending[index] = (tierPending[index] ?? 1) - 1
            // When every endpoint in the current frontier tier explicitly fails/refuses,
            // advance immediately (0ms) to the next tier!
            if (tierPending[index] === 0 && index === currentTier && index + 1 < tiers.length) {
              startTier(index + 1)
            }
          })
        }
        const mixed = group.some((endpoint) => !endpoint.sponsor)
        for (const endpoint of group) {
          if (done) return
          if (endpoint.sponsor && mixed) setTimeout(() => start(endpoint), SPONSOR_START_DELAY_MS)
          else start(endpoint)
        }
      }

      startTier(0)
      return
    }

    let next = 0
    const startNext = (): void => {
      if (staggerTimer) clearTimeout(staggerTimer)
      staggerTimer = null
      if (done || next >= relays.length) return
      attempt(relays[next++]!, () => startNext())
      if (next < relays.length) staggerTimer = setTimeout(startNext, stagger)
    }
    startNext()
  })
}

function close(socket: WebSocket): void {
  try {
    socket.close(1000)
  } catch {
    // Already closing.
  }
}
