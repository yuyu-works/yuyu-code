// A device's connection to a host, which the web client and the other clients share: the encrypted
// channel over what the caller dials (a WebSocket to the host's direct port, or the relay), then
// hello and welcome, then the host protocol as a window's port carries it, with binary values going
// as byte streams both ways. It reconnects with backoff while the client is visible, and stops for
// good once the host says this device may not connect.
// A host of version 2 keeps the session through a drop for a while: the link acknowledges what it
// receives, resumes with the welcome's token, and sends again the requests the host did not read.
// Given several routes, as a relay's regions, it races them to a finished handshake, says hello on
// the winner alone, and later moves the session to a route clearly faster than the one it is on.

import type { PortError, PortErrorCode } from '../port-rpc'
import { BEFORE_FIRST_CONNECTION, HeldInput, terminalInput } from '../terminal-input'
import { Acknowledger } from './acks'
import { readJson, type ChannelMessage } from './channel'
import { HandshakeDropped, startDeviceChannel, type DeviceChannel } from './device-channel'
import { isHostAdminEvent, type HostAdminEvent } from './host-admin'
import {
  DEVICE_KEEPALIVE,
  DEVICE_RELAY_KEEPALIVE,
  Keepalive,
  KEEPALIVE_VERSION,
  keepaliveMessage,
  type KeepaliveTimings,
  type Ping,
  type Pong,
} from './keepalive'
import type { KeyPair } from './noise'
import {
  isP2pMessage,
  P2P_DATA_FEATURE,
  P2P_DATA_LABEL,
  P2P_FEATURE,
  P2pBackoff,
  P2pPunchError,
  parseP2p,
  PeerOffer,
  type P2pFailureReason,
  type PeerSystem,
} from './p2p'
import {
  AWAY_COMPARE_MS,
  CompareTimer,
  PathPings,
  PathTimes,
  PROBE_TIMEOUT_MS,
  rankPaths,
  shouldCarry,
  shouldMove,
  type PathRef,
} from './paths'
import { bytesOf, findPlaces, isBinary } from './places'
import {
  COMMAND_REFS_FEATURE,
  DEVICE_LIST_WATCH_FEATURE,
  IMAGE_REFS_FEATURE,
  PATCH_IMAGE_REFS_FEATURE,
  PLUGIN_AGENTS_FEATURE,
  PLUGIN_PAGES_FEATURE,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  RESPONSE_STREAM_FEATURE,
  RESUME_MS,
  RESUME_VERSION,
  STRUCTURED_DIFF_FEATURE,
  TOOL_DIGESTS_FEATURE,
  TOOL_OUTPUT_APPEND_FEATURE,
  parseClosing,
  parseWelcome,
  type ClosingReason,
  type Hello,
  type Pace,
  type Welcome,
} from './protocol'
import { AsideConnection } from './standby'
import type { Transport } from './transport'
import { PATH_TRIAL_FEATURE, PathTrial, timePaths, tryPaths } from './trial'
import { pinged, takePong } from './connection-pings'
import { UploadQueue } from './upload-queue'
import {
  aborted,
  DIAL_TIMEOUT_MS,
  retryDelay,
  type Dial,
  type LinkRoute,
  type Opened,
} from './link-dial'
export {
  CHANNEL_PATH,
  DIAL_TIMEOUT_MS,
  channelUrl,
  dialWebSocket,
  openChannel,
  type Opened,
  retryDelay,
  type Dial,
  type DialWebSocketOptions,
  type LinkRoute,
} from './link-dial'

/** How long racing a relay route dial + handshake may take (matches relay dial timeout). */
const RELAY_DIAL_TIMEOUT_MS = 15_000

/** How long an in-flight connect attempt runs before `wake()`/`recheckRoutes()` may supersede it. */
const STALE_CONNECT_MS = 2_000

/** How long a known host has from the handshake to its welcome. */
const WELCOME_TIMEOUT_MS = 15_000

/** How long a connection kept aside has to answer its promotion with a welcome. */
const PROMOTE_TIMEOUT_MS = 5_000

/** How many routes a comparison finds out at most how much they carry. */
const MAX_TRIALS = 2

/** Deeper than any request or result nests, so nothing below it is looked at. */
const MAX_DEPTH = 64
const STOPPED_MESSAGE = 'This browser no longer connects to the host'

/**
 * Handshakes the host dropped in a row before this browser counts as unknown there, as after it
 * was removed while away; one alone can be a host busy with other handshakes.
 */
const DROPS_UNKNOWN = 2

/** `other_account`: the host is signed in to another Kettu account than the one the hello named. */
export type LinkStop = 'removed' | 'update_client' | 'update_host' | 'other_account'

/** Whether a host's closing reason stops the link for good. */
function stops(reason: ClosingReason | null): reason is LinkStop {
  return (
    reason === 'removed' ||
    reason === 'update_client' ||
    reason === 'update_host' ||
    reason === 'other_account'
  )
}

export type LinkState =
  | { kind: 'connecting' }
  | { kind: 'connected'; welcome: Welcome }
  /**
   * Connected before; `reason` is what the host said as it ended, if it said anything. `kept`
   * while the host keeps the session for the link to resume, so nothing in flight is lost yet.
   */
  | { kind: 'reconnecting'; reason: ClosingReason | null; kept: boolean }
  | { kind: 'stopped'; reason: LinkStop }

/** A request's failure as the renderer reads a port's: a plain object with the code. */
export interface LinkError extends PortError {
  name: 'PortRequestError'
}

function linkError(code: PortErrorCode, message: string, data?: unknown): LinkError {
  return { name: 'PortRequestError', code, message, ...(data === undefined ? {} : { data }) }
}

interface Pending {
  resolve(value: unknown): void
  // An AbortError once its caller gave it up.
  reject(error: LinkError | DOMException): void
}

/** A request not answered yet; its id once its message went, on the session it went on. */
interface Outgoing {
  method: string
  params: unknown
  pending: Pending
  /** When it was made. */
  at: number
  id: number | null
  /** A replay can clear the current id after a request has already gone out. */
  sent?: boolean
  progress?: () => void
  /** Session currently posting or uploading this request, preventing duplicate sends. */
  posting: Session | null
  /** Its caller gave it up: what its answer brings is cancelled, not read. */
  aborted: boolean
  /** The byte streams its answer brings, while they come. */
  streams: number[]
}

interface Download {
  chunks: Uint8Array[]
  size: number
  resolve(bytes: ArrayBuffer): void
  reject(error: LinkError): void
}

/** One welcomed connection. */
interface Session {
  uploads: UploadQueue
  channel: DeviceChannel
  transport: Transport
  route: LinkRoute
  welcome: Welcome
  closing: ClosingReason | null
  /** From version 3, notices a host that stopped answering on an open connection. */
  keepalive: Keepalive | null
  /** Its pings, which time the route. */
  pings: PathPings | null
}

/** A connection kept aside of the session, and how it reaches the host. */
type Aside = AsideConnection<{ route: LinkRoute; transport: Transport }>

/** What came after the welcome before its taker listened, JSON and stream bytes in order. */
export type Later = ChannelMessage

/**
 * The host's answer to the hello: the welcome, or why it closed the connection. Ends the
 * connection itself when the welcome does not come within `timeoutMs`; null waits as long as the
 * owner takes to decide on a pairing.
 */
export function awaitWelcome(
  opened: Opened,
  timeoutMs: number | null,
  signal?: AbortSignal,
): Promise<Answer> {
  return new Promise((resolve) => {
    let closing: ClosingReason | null = null
    let done = false
    const later: Later[] = []
    const onAbort = (): void => {
      opened.channel.close()
      settle({ closing })
    }
    const timer = timeoutMs === null ? null : setTimeout(() => opened.channel.close(), timeoutMs)
    const settle = (value: Answer): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    opened.channel.onMessage((value) => {
      // What follows the welcome before its taker listens, for the taker.
      if (done) return void later.push({ kind: 'json', value })
      takePong(opened.channel, value)
      const welcome = parseWelcome(value)
      if (welcome) return settle({ welcome, later })
      closing = parseClosing(value)?.reason ?? closing
    })
    opened.channel.onBytes((stream, data) => {
      if (done) later.push({ kind: 'bytes', stream, data: data.slice() })
    })
    void opened.channel.closed.then(() => settle({ closing }))
  })
}

export type Answer = { welcome: Welcome; later: Later[] } | { closing: ClosingReason | null }

const found = new Set<string>()

/** Adds what a client found out about where it runs to every hello it says from now on. */
export function claimFeature(feature: string): void {
  found.add(feature)
}

/** `account`: the Kettu account the device is signed in to, which the host checks against its own. */
export function hello(
  client: Hello['client'],
  device?: Hello['device'],
  account?: string | null,
): Hello {
  return {
    type: 'hello',
    protocol: { min: MIN_PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    client,
    ...(device ? { device } : {}),
    // The web client loads stored images by hash, expands digested tool calls on demand,
    // applies incremental tool outputs, renders structured diff hunks natively, watches the
    // device list only while a device list view is visible, takes long answers as streams, draws the
    // pages of plugins and takes the agents they add.
    features: [
      IMAGE_REFS_FEATURE,
      COMMAND_REFS_FEATURE,
      PATCH_IMAGE_REFS_FEATURE,
      TOOL_DIGESTS_FEATURE,
      TOOL_OUTPUT_APPEND_FEATURE,
      STRUCTURED_DIFF_FEATURE,
      DEVICE_LIST_WATCH_FEATURE,
      RESPONSE_STREAM_FEATURE,
      PLUGIN_PAGES_FEATURE,
      PLUGIN_AGENTS_FEATURE,
      ...found,
    ],
    ...(account ? { account } : {}),
  }
}

export interface HostLinkOptions {
  dial: Dial
  /** The routes to race and move between, read at each try; `dial` alone, without a relay, when absent. */
  routes?: () => LinkRoute[]
  /** Where pairing actually connected, independent of the current route rankings. */
  pairedRoute?(transport: Transport): LinkRoute | undefined
  /**
   * Key of the user-selected relay route when manual relay preference is active, or null in
   * automatic mode. When set, background comparisons stay on the preferred relay (while direct
   * routes still win over relays) and move directly to it when on a different relay.
   */
  preferredRelay?: () => string | null
  /** Called whenever the active session's route changes (welcomed on a route or disconnected). */
  onRoute?: (route: LinkRoute | null) => void
  /** Called whenever a route drops unexpectedly, drains, or fails to take over. */
  onRouteFailed?: (route: LinkRoute) => void
  hostKey: Uint8Array
  key: KeyPair
  hello: Hello
  /** A connection pairing left open and welcomed, which the link takes as its first. */
  adopt?: { opened: Opened; welcome: Welcome; later: Later[]; route?: LinkRoute }
  /** Whether the page is in front; a link in the back waits to reconnect until it is. */
  visible?: () => boolean
  retryDelay?: (failures: number) => number
  /** When a quiet host is pinged and given up, DEVICE_KEEPALIVE unless a test shortens it. */
  keepalive?: KeepaliveTimings
  /** When routes left in doubt are tried again, COMPARE_AGAIN_MS unless a test shortens it. */
  compareAgainMs?: number
  /** Per-route dial + handshake timeout in ms during connect races. */
  dialTimeoutMs?: number
  /** Per-route dial + handshake timeout in ms during route comparison probes. */
  probeTimeoutMs?: number
  /** Minimum ms an in-flight connect attempt runs before wake/recheckRoutes may supersede it. */
  staleConnectMs?: number
  /** WebRTC peer-to-peer backend for direct NAT traversal; null/absent disables P2P. */
  peers?: PeerSystem | null
  /** Reports anonymous aggregate P2P punch outcomes for the daily relay report. */
  punched?: (opened: boolean, reason?: P2pFailureReason) => void
}

/** The host protocol over the channel, kept connected. */
export class HostLink {
  private session: Session | null = null
  private current: LinkState = { kind: 'connecting' }
  private connecting = false
  private connectingSince = 0
  private attemptController: AbortController | null = null
  private stopped = false
  private generation = 0
  private readonly stopController = new AbortController()
  private readonly pendingClose = new Set<() => void>()
  private readonly abortCleanups = new Set<() => void>()
  private replaying = false
  private failures = 0
  private drops = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  // Rising in the order the requests go, so the host's last one read says which went before it.
  private nextId = 1
  // Odd and rising, as the host takes a device's stream ids.
  private nextUpload = 1
  /** Every request not answered yet, in the order it was made. */
  private readonly outgoing = new Set<Outgoing>()
  /** The typing in terminals that waits for a session. */
  private readonly held = new HeldInput<Outgoing>((outgoing) => {
    this.settle(outgoing).reject(linkError('unavailable', 'The host was not connected'))
  })
  private readonly inFlight = new Map<number, Outgoing>()
  private readonly downloads = new Map<number, Download>()
  /** The token of the last welcome, while the host keeps the session for the link to resume. */
  private resumeToken: string | null = null
  /** What the host sent on the session, which a host of version 2 hears of. */
  private readonly acks = new Acknowledger((ack) => this.send({ ...ack }))
  /** Gives up a session the host keeps once it would no longer, while the link cannot reach it. */
  private keptTimer: ReturnType<typeof setTimeout> | null = null
  private keptUntil = 0
  private paceMs = 0
  private readonly hostListeners = new Set<(event: unknown) => void>()
  private readonly terminalListeners = new Set<(event: unknown) => void>()
  private readonly deviceListeners = new Set<(event: unknown) => void>()
  private readonly remoteDesktopListeners = new Set<(event: unknown) => void>()
  private readonly adminListeners = new Set<(event: HostAdminEvent) => void>()
  private readonly stateListeners = new Set<(state: LinkState) => void>()
  private readonly messageListeners = new Set<(message: Record<string, unknown>) => void>()
  /** Each route's round trips and failures, which moving to the fastest goes by. */
  private readonly times = new PathTimes()
  /** Moving the session to another route, or taking it over on a connection kept aside. */
  private taking = false
  private comparing: Promise<boolean> | null = null
  private readonly trial = new PathTrial()
  /** Somebody picked a relay here, and no comparison has looked at it yet. */
  private asked = false
  private readonly compares = new CompareTimer((again) => {
    // A relay picked meanwhile makes it a comparison like any other.
    void this.compare(false, undefined, again && !this.asked)
  })
  /** The connection a move left, until its move is welcomed or it takes the session back. */
  private aside: Aside | null = null
  /** Active outbound P2P offers keyed by attempt id. */
  private readonly p2pOffers = new Map<string, PeerOffer>()
  /** Reusable established RTCPeerConnection for single-PC dual-channel sharing. */
  private activePeer: PeerOffer | null = null
  /** Exponential backoff after failed P2P punches. */
  private readonly p2pBackoff = new P2pBackoff()

  constructor(private readonly options: HostLinkOptions) {}

  private routes(): LinkRoute[] {
    return this.options.routes?.() ?? [{ key: 'host', relay: false, dial: this.options.dial }]
  }

  get state(): LinkState {
    return this.current
  }

  /** The route carrying the active session, or null while disconnected. */
  get currentRoute(): LinkRoute | null {
    return this.session?.route ?? null
  }

  /** Features advertised in the host's latest welcome (empty while disconnected). */
  get welcomeFeatures(): readonly string[] {
    return this.session?.welcome.features ?? []
  }

  /** Credentials needed to open a companion `role: 'data'` channel to the same host. */
  get dataCredentials(): {
    hostKey: Uint8Array
    key: KeyPair
    hello: Hello
  } {
    return {
      hostKey: this.options.hostKey,
      key: this.options.key,
      hello: { ...this.options.hello, role: 'data' },
    }
  }

  /**
   * Opens a WebRTC `kettu-data` DataChannel transport over this active Control Lane session.
   * Reuses an already-open `RTCPeerConnection` when possible (single-PC dual-channel) and reports
   * anonymous punch outcomes via `options.punched`.
   */
  async openP2pDataTransport(
    signal?: AbortSignal,
    options?: { bypassBackoff?: boolean },
  ): Promise<Transport> {
    const session = this.session
    if (this.stopped || !session) {
      throw new P2pPunchError('closed', 'Host session is offline')
    }
    const features = session.welcome.features
    if (!features.includes(P2P_DATA_FEATURE) && !features.includes(P2P_FEATURE)) {
      throw new P2pPunchError('unsupported', 'Host does not support WebRTC P2P')
    }
    const system = this.options.peers ?? null
    if (!system) {
      throw new P2pPunchError('unsupported', 'Browser WebRTC is unavailable')
    }
    if (signal?.aborted) throw aborted()

    if (this.activePeer?.isReusable) {
      try {
        const transport = await this.activePeer.openChannel(P2P_DATA_LABEL)
        if (this.stopped) {
          transport.close()
          throw new P2pPunchError('closed', 'Host session is offline')
        }
        if (signal?.aborted) {
          transport.close()
          throw aborted()
        }
        this.p2pBackoff.recordSuccess()
        this.options.punched?.(true)
        return transport
      } catch (error) {
        if (this.stopped || signal?.aborted) throw error
        this.activePeer = null
      }
    }

    if (options?.bypassBackoff) {
      this.p2pBackoff.reset()
    } else if (!this.p2pBackoff.canAttempt()) {
      const waitMs = this.p2pBackoff.retryAfterMs()
      const err = new P2pPunchError('rate_limited', `P2P punch cooling down (${waitMs}ms)`)
      throw Object.assign(err, { retryAfterMs: waitMs })
    }

    const offer = new PeerOffer({
      system,
      label: P2P_DATA_LABEL,
      send: (message) => {
        if (this.session === session) this.send({ ...message })
      },
    })
    this.p2pOffers.set(offer.id, offer)
    const onAbort = (): void => offer.close()
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const transport = await offer.opened
      if (this.stopped) {
        transport.close()
        throw new P2pPunchError('closed', 'Host session is offline')
      }
      if (signal?.aborted) {
        transport.close()
        throw aborted()
      }
      this.activePeer = offer
      this.p2pBackoff.recordSuccess()
      this.options.punched?.(true)
      return transport
    } catch (error) {
      if (signal?.aborted) throw aborted()
      if (this.stopped) throw new P2pPunchError('closed', 'Host session is offline')
      const reason: P2pFailureReason = error instanceof P2pPunchError ? error.reason : 'ice_failed'
      this.p2pBackoff.recordFailure(reason)
      this.options.punched?.(false, reason)
      throw error instanceof P2pPunchError ? error : new P2pPunchError(reason)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      this.p2pOffers.delete(offer.id)
    }
  }

  private closeP2pOffers(): void {
    for (const offer of [...this.p2pOffers.values()]) offer.close()
    this.p2pOffers.clear()
    this.activePeer = null
  }

  /** Triggers an immediate route comparison (or reconnect try) after a relay preference change. */
  recheckRoutes(): void {
    if (this.stopped) return
    this.asked = true
    // The welcome looks at it.
    if (this.taking) return
    if (this.connecting) {
      if ((!this.options.visible || this.options.visible()) && this.isConnectingStale()) {
        this.supersedeConnect()
      }
      return
    }
    if (this.session) {
      this.trial.giveUp()
      this.compareSoon(0)
      return
    }
    if (this.timer && (!this.options.visible || this.options.visible())) {
      clearTimeout(this.timer)
      this.timer = null
      void this.connect()
    }
  }

  private isConnectingStale(): boolean {
    if (!this.connecting) return false
    const threshold = this.options.staleConnectMs ?? STALE_CONNECT_MS
    return Date.now() - this.connectingSince >= threshold
  }

  private supersedeConnect(): void {
    this.generation++
    this.connecting = false
    this.connectingSince = 0
    const prev = this.attemptController
    this.attemptController = null
    prev?.abort()
    this.closePendingAttempts()
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    void this.connect()
  }

  private routeDialTimeoutMs(route: LinkRoute): number {
    if (this.options.dialTimeoutMs !== undefined) return this.options.dialTimeoutMs
    return route.relay ? RELAY_DIAL_TIMEOUT_MS : DIAL_TIMEOUT_MS
  }

  private isStale(gen: number): boolean {
    return this.stopped || this.generation !== gen
  }

  private trackPending(close: () => void): () => void {
    this.pendingClose.add(close)
    return () => {
      this.pendingClose.delete(close)
    }
  }

  private closePendingAttempts(): void {
    for (const close of [...this.pendingClose]) {
      this.pendingClose.delete(close)
      try {
        close()
      } catch {
        // Already closed.
      }
    }
  }

  start(): void {
    if (this.stopped) {
      this.options.adopt?.opened.channel.close()
      return
    }
    const adopted = this.options.adopt
    if (adopted) {
      const route =
        adopted.route ?? this.options.pairedRoute?.(adopted.opened.transport) ?? this.routes()[0]!
      this.times.sample(route.key, adopted.opened.channel.handshakeMs)
      this.welcomed(adopted.opened, adopted.welcome, adopted.later, false, route)
    } else void this.connect()
  }

  /**
   * Tries at once, as when the page comes to the front or the network changed; connected, it
   * pings the host, so a connection that went is noticed soon, and compares the routes again.
   */
  wake(networkChanged = false): void {
    if (networkChanged) {
      this.times.networkChanged()
      this.trial.giveUp()
    }
    this.p2pBackoff.reset()
    if (this.stopped || this.taking) return
    if (this.connecting) {
      if (networkChanged && this.isConnectingStale()) this.supersedeConnect()
      return
    }
    const session = this.session
    if (session) {
      session.keepalive?.pingNow()
      return this.compareSoon(0)
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.connect()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.generation++
    this.connecting = false
    this.connectingSince = 0
    const prev = this.attemptController
    this.attemptController = null
    prev?.abort()
    if (!this.stopController.signal.aborted) {
      this.stopController.abort()
    }
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.compares.stop()
    this.trial.over()
    this.acks.pause()
    if (this.keptTimer) {
      clearTimeout(this.keptTimer)
      this.keptTimer = null
    }
    this.closePendingAttempts()
    this.session?.uploads.close()
    this.session?.keepalive?.stop()
    this.session?.pings?.stop()
    this.session?.channel.close()
    const hadSession = this.session !== null
    this.session = null
    this.aside?.close()
    this.aside = null
    this.resumeToken = null
    this.rejectOnStop('The connection to the host was closed')
    this.clearListeners()
    if (hadSession) this.options.onRoute?.(null)
  }

  private rejectOnStop(message: string): void {
    const error = linkError('host_restarted', message)
    this.lose(error)
    this.held.clear()
    for (const outgoing of [...this.outgoing]) {
      this.settle(outgoing).reject(outgoing.sent ? error : { ...error, data: 'not_sent' })
    }

    for (const cleanup of [...this.abortCleanups]) cleanup()
    this.abortCleanups.clear()
  }

  private clearListeners(): void {
    this.hostListeners.clear()
    this.terminalListeners.clear()
    this.deviceListeners.clear()
    this.remoteDesktopListeners.clear()
    this.adminListeners.clear()
    this.stateListeners.clear()
    this.messageListeners.clear()
  }

  /** How often the host may send patches, in milliseconds; 0 as they come. */
  setPace(ms: number): void {
    if (ms === this.paceMs) return
    this.paceMs = ms
    const session = this.session
    if (session && resumable(session)) this.send({ type: 'pace', ms } satisfies Pace)
  }

  onState(listener: (state: LinkState) => void): () => void {
    if (!this.stopped) this.stateListeners.add(listener)
    listener(this.current)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  /** The agent host's events. */
  onHostEvent(listener: (event: unknown) => void): () => void {
    if (this.stopped) return () => {}
    this.hostListeners.add(listener)
    return () => {
      this.hostListeners.delete(listener)
    }
  }

  /** The host's own events for its owner, such as its settings changing; kept from the others. */
  onAdminEvent(listener: (event: HostAdminEvent) => void): () => void {
    if (this.stopped) return () => {}
    this.adminListeners.add(listener)
    return () => {
      this.adminListeners.delete(listener)
    }
  }

  /** The terminal host's events, which share the channel. */
  /** The device host's events, frames with their data in base64 as the host sends them. */
  onDeviceEvent(listener: (event: unknown) => void): () => void {
    if (this.stopped) return () => {}
    this.deviceListeners.add(listener)
    return () => {
      this.deviceListeners.delete(listener)
    }
  }

  /** Remote desktop events pushed from the host, with frame bytes base64-encoded on JSON links. */
  onRemoteDesktopEvent(listener: (event: unknown) => void): () => void {
    if (this.stopped) return () => {}
    this.remoteDesktopListeners.add(listener)
    return () => {
      this.remoteDesktopListeners.delete(listener)
    }
  }

  onTerminalEvent(listener: (event: unknown) => void): () => void {
    if (this.stopped) return () => {}
    this.terminalListeners.add(listener)
    return () => {
      this.terminalListeners.delete(listener)
    }
  }

  /** The channel's own messages around the host protocol, such as `renamed` and `terminal`. */
  onMessage(listener: (message: Record<string, unknown>) => void): () => void {
    if (this.stopped) return () => {}
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  /** Sends one of the channel's own messages, such as `rename`; dropped while disconnected. */
  send(message: Record<string, unknown>): void {
    void this.session?.channel.send(message).catch(() => {})
  }

  /**
   * A request to the host. Once `signal` aborts, it fails at once: a request not sent yet is not
   * sent, and the byte streams of its answer, whether coming or still to come, are cancelled.
   */
  request(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    progress?: () => void,
  ): Promise<unknown> {
    if (this.stopped) {
      return Promise.reject(linkError('host_restarted', STOPPED_MESSAGE, 'not_sent'))
    }
    if (signal?.aborted) return Promise.reject(aborted())
    return new Promise((resolve, reject) => {
      let cleanup: (() => void) | null = null
      const detach = (): void => {
        if (!cleanup) return
        const fn = cleanup
        cleanup = null
        fn()
      }
      const outgoing: Outgoing = {
        method,
        params,
        pending: {
          resolve: (value) => {
            detach()
            resolve(value)
          },
          reject: (error) => {
            detach()
            reject(error)
          },
        },
        at: this.current.kind === 'connecting' ? BEFORE_FIRST_CONNECTION : Date.now(),
        id: null,
        posting: null,
        progress,
        aborted: false,
        streams: [],
      }
      if (signal) {
        const onAbort = (): void => this.abort(outgoing)
        const fn = (): void => {
          signal.removeEventListener('abort', onAbort)
          this.abortCleanups.delete(fn)
        }
        cleanup = fn
        this.abortCleanups.add(fn)
        signal.addEventListener('abort', onAbort, { once: true })
      }
      this.outgoing.add(outgoing)
      this.syncKeepaliveWaiting()
      if (this.session && !this.replaying) this.post(this.session, outgoing)
      else this.hold(outgoing)
    })
  }

  /** Typing in a terminal waits only for a moment; anything else until there is a session. */
  private hold(outgoing: Outgoing): void {
    const input = terminalInput(outgoing.method, outgoing.params)
    if (input) this.held.hold(outgoing, input, outgoing.at)
  }

  private syncKeepaliveWaiting(session: Session | null = this.session): void {
    session?.keepalive?.setWaiting(this.outgoing.size > 0 || this.downloads.size > 0)
  }

  private abort(outgoing: Outgoing): void {
    if (outgoing.aborted || this.stopped) return
    outgoing.aborted = true
    if (outgoing.id === null) {
      if (this.session) this.cancelUpload(this.session, outgoing)
    }
    const { reject } = outgoing.pending
    outgoing.pending = { resolve: () => {}, reject: () => {} }
    reject(aborted())
    // Not sent, or sent and not answered yet: nothing more goes, and the answer finds it aborted.
    if (outgoing.id === null) this.settle(outgoing)
    for (const stream of outgoing.streams) this.cancelDownload(stream)
  }

  private cancelUpload(session: Session, outgoing: Outgoing): void {
    session.uploads.cancel(outgoing, (stream) => this.send({ type: 'stream.cancel', stream }))
  }

  /** Gives up a download the page no longer wants, so the host stops sending it. */
  private cancelDownload(stream: number): void {
    const download = this.downloads.get(stream)
    if (!download) return
    this.downloads.delete(stream)
    this.syncKeepaliveWaiting()
    download.reject(linkError('internal', 'The download was cancelled'))
    this.send({ type: 'stream.cancel', stream })
  }

  private setState(state: LinkState): void {
    this.current = state
    for (const listener of this.stateListeners) {
      try {
        listener(state)
      } catch (error) {
        console.error('A connection listener failed', error)
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.session || this.connecting || this.taking) return
    const gen = this.generation
    this.connecting = true
    this.connectingSince = Date.now()
    const attempt = new AbortController()
    this.attemptController = attempt
    const onStop = (): void => attempt.abort()
    this.stopController.signal.addEventListener('abort', onStop, { once: true })
    const finishAttempt = (): void => {
      this.stopController.signal.removeEventListener('abort', onStop)
      if (this.attemptController === attempt) this.attemptController = null
      if (!this.isStale(gen)) {
        this.connecting = false
        this.connectingSince = 0
      }
    }
    let opened: Opened
    let route: LinkRoute
    const resume = this.resumeToken
      ? { token: this.resumeToken, received: this.acks.received }
      : null
    try {
      const routes = this.routes()
      const preferred = this.options.preferredRelay?.() ?? null
      const preferredHealthy = preferred !== null && !this.times.isCoolingDown(preferred)
      const healthy = routes.filter((entry) => !this.times.isCoolingDown(entry.key))
      const primary = preferredHealthy
        ? routes.filter((entry) => !entry.relay || entry.key === preferred)
        : healthy.length > 0
          ? healthy
          : routes
      const primaryKeys = new Set(primary.map((entry) => entry.key))
      const fallback = routes.filter((entry) => !primaryKeys.has(entry.key))
      try {
        ;({ opened, route } = await this.race(
          primary.length > 0 ? primary : routes,
          gen,
          attempt.signal,
          routes.length === 1 && this.options.dialTimeoutMs === undefined,
          fallback.length > 0,
        ))
      } catch (primaryError) {
        if (
          this.isStale(gen) ||
          fallback.length === 0 ||
          primaryError instanceof HandshakeDropped
        ) {
          throw primaryError
        }
        ;({ opened, route } = await this.race(fallback, gen, attempt.signal))
      }
      if (this.isStale(gen)) {
        opened.channel.close()
        opened.transport.close()
        finishAttempt()
        return
      }
      // Said on the winner alone, so a losing route never spends the token.
      void opened.channel
        .send(resume ? { ...this.options.hello, resume } : this.options.hello)
        .catch(() => opened.channel.close())
    } catch (error) {
      finishAttempt()
      if (this.isStale(gen)) return
      // The host took the WebSocket and dropped the handshake: it may not know this key now.
      if (error instanceof HandshakeDropped && ++this.drops >= DROPS_UNKNOWN) {
        return this.end('removed')
      }
      this.expireKept()
      return this.retry()
    }
    this.drops = 0
    this.times.sample(route.key, opened.channel.handshakeMs)
    const untrackOpened = this.trackPending(() => {
      opened.channel.close()
      opened.transport.close()
    })
    let answer: Answer
    try {
      answer = await awaitWelcome(opened, WELCOME_TIMEOUT_MS, attempt.signal)
    } finally {
      untrackOpened()
      finishAttempt()
    }
    if (this.isStale(gen)) {
      opened.channel.close()
      opened.transport.close()
      return
    }
    if ('welcome' in answer) {
      return this.welcomed(opened, answer.welcome, answer.later, resume !== null, route)
    }
    const reason = answer.closing
    if (stops(reason)) {
      return this.end(reason)
    }
    this.expireKept()
    this.retry(reason)
  }

  private retry(reason: ClosingReason | null = null): void {
    if (this.stopped) return
    if (this.current.kind === 'connected' || this.current.kind === 'reconnecting') {
      this.setState({ kind: 'reconnecting', reason, kept: this.resumeToken !== null })
    }
    if (this.options.visible && !this.options.visible()) return
    const delay = (this.options.retryDelay ?? retryDelay)(++this.failures)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.connect()
    }, delay)
  }

  private end(reason: LinkStop): void {
    if (this.stopped) return
    this.stopped = true
    this.generation++
    this.connecting = false
    this.connectingSince = 0
    const prev = this.attemptController
    this.attemptController = null
    prev?.abort()
    if (!this.stopController.signal.aborted) {
      this.stopController.abort()
    }
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.compares.stop()
    this.trial.over()
    this.acks.pause()
    if (this.keptTimer) {
      clearTimeout(this.keptTimer)
      this.keptTimer = null
    }
    this.closePendingAttempts()
    this.aside?.close()
    this.aside = null
    this.resumeToken = null
    this.rejectOnStop(STOPPED_MESSAGE)
    this.setState({ kind: 'stopped', reason })
    this.clearListeners()
  }

  /** `askedResume`: the hello named the last session, which the host may have kept. */
  private welcomed(
    opened: Opened,
    welcome: Welcome,
    later: Later[],
    askedResume: boolean,
    route: LinkRoute,
  ): void {
    if (this.stopped) {
      opened.channel.close()
      opened.transport.close()
      return
    }
    const session: Session = {
      ...opened,
      route,
      welcome,
      closing: null,
      keepalive: null,
      pings: null,
      uploads: new UploadQueue({
        routeKind: route.relay ? route.routeKind : 'direct',
        protocol: welcome.protocol,
        ping: () => session.pings!.untimed(),
      }),
    }
    if (welcome.protocol >= KEEPALIVE_VERSION) {
      const timings =
        this.options.keepalive ?? (route.relay ? DEVICE_RELAY_KEEPALIVE : DEVICE_KEEPALIVE)
      const ping = (): void => {
        pinged(session.channel, session.pings, session.uploads)
        void session.channel.send({ type: 'ping' } satisfies Ping).catch(() => {})
      }
      // Another route may do better now.
      const slow = (since: number, risen: boolean): void => {
        if (this.session !== session || this.stopped) return
        if (risen) this.compares.worse(since)
        else this.compares.slow(since)
      }
      const backlog = (): void => {
        if (this.session === session && !this.stopped) this.compares.backlog()
      }
      const heldUp = (since: number): void => {
        if (this.session !== session || this.stopped || !this.mayTry) return
        if (this.times.question(route.key)) this.compares.worse(since)
      }
      const pings = new PathPings(this.times, route.key, ping, slow, {
        relay: route.relay,
        received: () => session.channel.received,
        backlog,
        heldUp,
      })
      session.pings = pings
      session.keepalive = new Keepalive({
        ...timings,
        ping: () => pings.ping(),
        beat: () => pings.beat(),
        earlyCompare: () => {
          if (this.session === session && !this.stopped) void this.compareEarly(session)
        },
        // Ended now as if the network went, so the link reconnects and resumes the session: a
        // stopped host never finishes the close.
        silent: () => {
          session.channel.close()
          this.ended(session)
        },
      })
      pings.begin()
    }
    const resumed = askedResume && welcome.resumed !== undefined
    if (this.keptTimer) clearTimeout(this.keptTimer)
    this.keptTimer = null
    // A move's welcome: the connection it left goes, the host having dropped it too.
    this.aside?.close()
    this.aside = null
    if (!resumed) {
      // The host has none of the last session, so what was in flight on it is lost.
      this.lose(linkError('host_restarted', 'The connection to the host ended'))
      this.nextId = 1
      if (this.current.kind === 'reconnecting' && this.current.kept) {
        this.setState({ ...this.current, kept: false })
      } else if (this.current.kind === 'connected') {
        // A route move or standby promotion received a fresh session instead of resuming:
        // notify upper layers that the prior session was not kept so lists and watches re-sync.
        this.setState({ kind: 'reconnecting', reason: null, kept: false })
      }
      if (this.stopped) {
        opened.channel.close()
        opened.transport.close()
        return
      }
    }
    this.resumeToken = welcome.resume ?? null
    this.session = session
    this.failures = 0
    this.syncKeepaliveWaiting(session)
    this.replaying = true
    try {
      for (const message of later.splice(0)) {
        if (this.session !== session || this.stopped) return
        if (message.kind === 'json') this.receive(session, message.value)
        else this.receiveBytes(session, message.stream, message.data)
      }
    } finally {
      this.replaying = false
    }
    if (this.session !== session || this.stopped) return
    opened.channel.onMessage((value) => this.receive(session, value))
    opened.channel.onBytes((stream, data) => this.receiveBytes(session, stream, data))
    opened.channel.onPart((long) => {
      session.keepalive?.coming()
      if (long) session.pings?.hold()
    })
    void opened.channel.closed.then(() => this.ended(session))
    if (resumable(session) && this.paceMs !== 0) {
      this.send({ type: 'pace', ms: this.paceMs } satisfies Pace)
    }
    // Replay backlogged requests in FIFO order before broadcasting connected so listener
    // requests go after the backlog and are never sent twice.
    this.replayOutgoing(session, resumed ? welcome.resumed!.request : 0)
    if (this.session !== session || this.stopped) return
    this.options.onRoute?.(route)
    if (this.session !== session || this.stopped) return
    this.setState({ kind: 'connected', welcome })
    if (this.asked) this.compareSoon(0)
  }

  private replayOutgoing(session: Session, read: number): void {
    // What went and was not read is as old as what never went.
    for (const outgoing of [...this.outgoing]) {
      if (outgoing.id !== null && outgoing.id > read) this.hold(outgoing)
    }
    this.held.release()
    const pending = [...this.outgoing]
    for (let i = 0; i < pending.length; i++) {
      const outgoing = pending[i]!
      if (!this.outgoing.has(outgoing)) continue
      // Given up while the host was away: its answer is not wanted.
      if (outgoing.aborted) {
        this.settle(outgoing)
        continue
      }
      if (outgoing.id !== null && outgoing.id <= read) continue
      if (this.session !== session || this.stopped) {
        for (let j = i; j < pending.length; j++) {
          const left = pending[j]!
          if (!this.outgoing.has(left) || left.aborted) continue
          if (left.id !== null && left.id <= read) continue
          if (left.id !== null) {
            this.inFlight.delete(left.id)
            left.id = null
          }
          if (!this.stopped) this.hold(left)
        }
        break
      }
      if (outgoing.id !== null) this.inFlight.delete(outgoing.id)
      outgoing.id = null
      this.post(session, outgoing)
    }
  }

  private ended(session: Session): void {
    session.uploads.close()
    session.keepalive?.stop()
    session.pings?.stop()
    if (this.session !== session) return
    this.trial.over()
    this.session = null
    this.options.onRoute?.(null)
    this.acks.pause()
    const reason = session.closing
    if (stops(reason)) {
      return this.end(reason)
    }
    if (reason === null) {
      this.times.failed(session.route.key)
      this.options.onRouteFailed?.(session.route)
    }
    this.dropped(reason, resumable(session))
  }

  /** The session's connection went: it is resumed when the host keeps it, or begun anew. */
  private dropped(reason: ClosingReason | null, resumes: boolean): void {
    // A host that says why ends the session; one that just went keeps it for a while.
    if (reason !== null || !resumes) this.resumeToken = null
    if (this.resumeToken === null) {
      this.lose(linkError('host_restarted', 'The connection to the host ended'))
    } else if (!this.keptTimer) {
      this.keptUntil = Date.now() + RESUME_MS
      this.keptTimer = setTimeout(() => {
        this.keptTimer = null
        this.expireKept()
      }, RESUME_MS)
    }
    this.retry(reason)
  }

  /** Whether the routes may be tried: the host answers that, and the user has not picked one. */
  private get mayTry(): boolean {
    const helps = this.session?.welcome.features.includes(PATH_TRIAL_FEATURE) === true
    return helps && (this.options.preferredRelay?.() ?? null) === null
  }

  /** Compares the routes after `delay`, once, however often it is asked meanwhile, the soonest. */
  private compareSoon(delay: number): void {
    if (this.stopped) return
    if (delay === 0) this.trial.end()
    this.compares.soon(delay)
  }

  /**
   * One comparison at a time: one asked while another runs gets false, but for one that leaves a
   * failing route, which follows the other's handshakes and waits for no trial.
   */
  private async compare(failing = false, earlySession?: Session, again = false): Promise<boolean> {
    const suspect = failing || earlySession !== undefined
    if (suspect && this.comparing && this.trial.skip()) await this.comparing
    if (this.comparing || (earlySession && this.session !== earlySession)) return false
    this.trial.begin(suspect)
    const comparing = this.compareNow(failing, suspect, again).finally(() => {
      this.comparing = null
      // A relay picked meanwhile; without a session the next welcome looks at it.
      if (this.asked && this.session) this.compareSoon(0)
      const on = this.session?.route.key
      if (on && this.times.awayFrom(on)) this.compareSoon(AWAY_COMPARE_MS)
    })
    this.comparing = comparing
    return comparing
  }

  private compareEarly(session: Session): Promise<boolean> {
    return this.compare(false, session)
  }

  /**
   * Opens the other routes to a finished handshake each, for their round trips, and moves the
   * session to the best when it is clearly better by composite score, or while more waits than the
   * current route carries, to one that carries clearly more. Respects a manually selected relay
   * route while keeping direct routes preferred over any relay. With `again`, opens only the routes
   * left in doubt.
   */
  private async compareNow(failing: boolean, suspect: boolean, again: boolean): Promise<boolean> {
    if (!suspect) await this.session?.pings?.checked()
    const session = this.session
    if (this.stopped || this.connecting || this.taking || !session) return false
    // One off a failing route takes the best there is, whatever was picked.
    if (!suspect) this.asked = false
    if (!resumable(session) || this.resumeToken === null) return false
    const preferred = this.options.preferredRelay?.() ?? null
    let backlogMs = suspect || again || preferred !== null ? 0 : (session.pings?.backlogMs ?? 0)
    const allOthers = this.routes().filter(
      ({ key }) => key !== session.route.key && (!again || this.times.inDoubt(key)),
    )
    const others =
      !suspect && preferred !== null
        ? !session.route.relay || session.route.key === preferred
          ? allOthers.filter((route) => !route.relay)
          : allOthers.filter((route) => !route.relay || route.key === preferred)
        : allOthers
    if (others.length === 0) return false
    const times = this.mayTry && !suspect && backlogMs === 0
    const same = times && this.times.inQuestion(session.route.key) ? session.route : null
    this.compares.started()
    const opening = Promise.all((same ? [...others, same] : others).map((one) => this.probe(one)))
    const probed = await this.trial.handshakes(opening, (late) => {
      for (const { opened } of late) opened?.channel.close()
    })
    if (!probed) return false
    const beside = same ? probed.pop()!.opened?.channel : undefined
    const opened = probed.flatMap(({ opened, ...route }) => (opened ? [{ ...route, opened }] : []))
    for (const path of probed) {
      if (path.opened) this.times.sample(path.key, path.opened.channel.handshakeMs)
      else this.times.failed(path.key)
    }
    const current: PathRef = {
      key: session.route.key,
      relay: session.route.relay,
      ...(session.route.penaltyMs !== undefined ? { penaltyMs: session.route.penaltyMs } : {}),
    }
    const paths = opened.map((path) => ({ ...path, channel: path.opened.channel }))
    const own = beside ? { channel: beside, burst: session.pings?.countMore() } : null
    let tried = true
    // Without a trial it goes by the round trips alone, whatever waits at the host.
    if (this.trial.skipped) backlogMs = 0
    else if (this.mayTry && backlogMs > 0) {
      const untried = paths.filter(({ key }) => this.times.mayTry(key))
      const best = rankPaths(untried, this.times).slice(0, MAX_TRIALS)
      tried = await this.trial.run((cut) => tryPaths(this.times, best, cut))
    } else if (times) {
      tried = await this.trial.run((cut) => timePaths(this.times, current, paths, own, cut))
    }
    beside?.close()
    const effectiveFailing =
      failing || (this.trial.skipped && session.keepalive?.pingPending === true)
    const moving = tried && this.session === session && !this.taking && !this.stopped
    let target: (LinkRoute & { opened: Opened }) | null = null
    if (moving) {
      if (!effectiveFailing && preferred !== null) {
        const directOpened = opened.filter((path) => !path.relay)
        if (directOpened.length > 0) {
          const rankedDirect: PathRef[] = rankPaths([current, ...directOpened], this.times)
          const bestDirect = directOpened.find((path) => path === rankedDirect[0])
          if (bestDirect && shouldMove(current, bestDirect, this.times, false)) {
            target = bestDirect
          }
        }
        if (!target && session.route.relay && session.route.key !== preferred) {
          // Manual switch to a different reachable relay bypasses MOVE_RATIO so selection applies immediately.
          target = opened.find((path) => path.key === preferred) ?? null
        }
      } else if (backlogMs > 0) {
        target = shouldCarry(current, opened, this.times, backlogMs)
      } else {
        const ranked: PathRef[] = rankPaths([current, ...opened], this.times)
        // Off a failing or unresponsive route, the best of the others will do.
        const best = opened.find(
          (path) => path === (effectiveFailing ? ranked.find((r) => r !== current) : ranked[0]),
        )
        target = best && shouldMove(current, best, this.times, effectiveFailing) ? best : null
      }
    }
    for (const path of opened) {
      if (path === target) continue
      path.opened.channel.close()
      if (moving && !again && backlogMs === 0 && this.times.doubt(path, target ?? current)) {
        this.compares.again(this.options.compareAgainMs)
      }
    }
    if (!target) {
      if (moving) this.times.settled(current.key)
      return false
    }
    if (!effectiveFailing && preferred === null) {
      this.times.moved(current.key, target.key, backlogMs > 0)
    }
    await this.move(target.opened, target)
    return true
  }

  /**
   * The relay region the route `key` goes through drains: a session on it moves to another route,
   * or leaves it and resumes elsewhere when none opens; any other connection through it leaves.
   */
  drained(key: string, leave: () => void): void {
    const session = this.session
    if (!session || session.route.key !== key || this.taking) return leave()
    this.times.failed(key)
    void (async () => {
      // A comparison under way may move the session already; a failing one follows it.
      while (this.comparing) {
        this.trial.skip()
        await this.comparing
      }
      const moved = this.session === session && (await this.compare(true))
      if (!moved && this.session === session) leave()
    })()
  }

  /** A route's connection past its handshake, without a hello, or null within the probe's time. */
  private probe(route: LinkRoute): Promise<LinkRoute & { opened: Opened | null }> {
    const gen = this.generation
    if (this.isStale(gen)) return Promise.resolve({ ...route, opened: null })
    const timeoutMs = this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS
    return new Promise((resolve) => {
      const controller = new AbortController()
      let transport: Transport | null = null
      let untrackTransport: (() => void) | null = null
      let settled = false
      const settle = (opened: Opened | null): void => {
        if (settled) {
          opened?.channel.close()
          opened?.transport.close()
          return
        }
        settled = true
        clearTimeout(timer)
        this.stopController.signal.removeEventListener('abort', onCancel)
        untrackTransport?.()
        untrackTransport = null
        resolve({ ...route, opened })
      }
      const onCancel = (): void => {
        controller.abort()
        transport?.close()
        settle(null)
      }
      this.stopController.signal.addEventListener('abort', onCancel, { once: true })
      const timer = setTimeout(onCancel, timeoutMs)

      void (async () => {
        try {
          const dialed = await route.dial(controller.signal)
          if (settled || this.isStale(gen)) {
            dialed.close()
            settle(null)
            return
          }
          transport = dialed
          untrackTransport = this.trackPending(() => dialed.close())
          const { opened } = await startDeviceChannel({
            transport: dialed,
            hostKey: this.options.hostKey,
            key: this.options.key,
            hello: null,
          })
          if (settled || this.isStale(gen)) {
            dialed.close()
            void opened.then(
              (lateChannel) => lateChannel.close(),
              () => {},
            )
            settle(null)
            return
          }
          const channel = await opened
          if (settled || this.isStale(gen)) {
            channel.close()
            dialed.close()
            settle(null)
            return
          }
          settle({ channel, transport: dialed })
        } catch {
          transport?.close()
          settle(null)
        }
      })()
    })
  }

  /** Every route at once; the first to finish its handshake wins and the others are closed. */
  private race(
    routes: LinkRoute[],
    gen: number,
    signal: AbortSignal,
    lone = false,
    hasFallback = false,
  ): Promise<{ opened: Opened; route: LinkRoute }> {
    return new Promise((resolve, reject) => {
      if (this.isStale(gen) || signal.aborted) return reject(aborted())
      if (routes.length === 0) return reject(new Error('No route to the host'))
      let failed = 0
      let dropped = false
      let done = false
      const cancelOthers = new Set<() => void>()
      const finish = (winner?: () => void): void => {
        signal.removeEventListener('abort', onStop)
        for (const cancel of [...cancelOthers]) {
          cancelOthers.delete(cancel)
          if (cancel !== winner) cancel()
        }
      }
      const onStop = (): void => {
        if (done) return
        done = true
        finish()
        reject(aborted())
      }
      signal.addEventListener('abort', onStop, { once: true })
      for (const route of routes) {
        const controller = new AbortController()
        let routeSettled = false
        let transport: Transport | null = null
        let untrackTransport: (() => void) | null = null
        let routeTimer: ReturnType<typeof setTimeout> | null = null
        const cleanupRoute = (): void => {
          if (routeTimer !== null) {
            clearTimeout(routeTimer)
            routeTimer = null
          }
          untrackTransport?.()
          untrackTransport = null
          cancelOthers.delete(cancelRoute)
        }
        const cancelRoute = (): void => {
          routeSettled = true
          cleanupRoute()
          controller.abort()
          transport?.close()
        }
        cancelOthers.add(cancelRoute)
        const failRoute = (error: unknown): void => {
          if (routeSettled) return
          routeSettled = true
          cleanupRoute()
          controller.abort()
          transport?.close()
          if (error instanceof HandshakeDropped) dropped = true
          if (++failed === routes.length && !done) {
            done = true
            finish()
            reject(dropped ? new HandshakeDropped() : error)
          }
        }
        // A lone relay gets time for both the ticket and the join. Give a slow path
        // longer on retries, but keep a hung dial or handshake cancellable and bounded.
        const soloMs = lone ? 30_000 * 2 ** Math.min(2, this.failures) : undefined
        const armTimeout = (timeoutMs: number): void => {
          if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return
          if (routeTimer !== null) clearTimeout(routeTimer)
          routeTimer = setTimeout(() => {
            routeTimer = null
            failRoute(new Error(`Route dial timed out (${route.key})`))
          }, timeoutMs)
        }
        armTimeout(soloMs ?? this.routeDialTimeoutMs(route))
        void (async () => {
          try {
            const dialed = await route.dial(controller.signal, soloMs)
            if (done || routeSettled || this.isStale(gen) || signal.aborted) {
              dialed.close()
              return
            }
            // Keep the first switch fast. After all routes failed, allow a full handshake
            // even if an unusable standby is still listed.
            if ((!hasFallback || this.failures > 0) && this.options.dialTimeoutMs === undefined) {
              armTimeout(soloMs ?? this.routeDialTimeoutMs(route))
            }
            transport = dialed
            untrackTransport = this.trackPending(() => dialed.close())
            const { opened } = await startDeviceChannel({
              transport: dialed,
              hostKey: this.options.hostKey,
              key: this.options.key,
              hello: null,
            })
            if (done || routeSettled || this.isStale(gen) || signal.aborted) {
              dialed.close()
              void opened.then(
                (lateChannel) => lateChannel.close(),
                () => {},
              )
              return
            }
            const channel = await opened
            if (done || routeSettled || this.isStale(gen) || signal.aborted) {
              channel.close()
              dialed.close()
              return
            }
            routeSettled = true
            cleanupRoute()
            done = true
            finish(cancelRoute)
            resolve({ opened: { channel, transport: dialed }, route })
          } catch (error) {
            failRoute(error)
          }
        })()
      }
    })
  }

  /**
   * Moves the session to a connection past its handshake. From the hello on, the old connection
   * carries nothing of the session: the host sends again on the new one what came after what was
   * counted here, and says which requests it read. A move that fails takes the session back on
   * the old connection.
   */
  private async move(opened: Opened, route: LinkRoute): Promise<void> {
    const gen = this.generation
    const from = this.session
    const token = this.resumeToken
    if (this.isStale(gen) || !from || token === null) {
      opened.channel.close()
      opened.transport.close()
      return
    }
    this.taking = true
    from.uploads.close()
    from.keepalive?.stop()
    from.pings?.stop()
    this.session = null
    this.acks.pause()
    this.aside = new AsideConnection(
      from.channel,
      { route: from.route, transport: from.transport },
      { ...(this.options.keepalive ? { timings: this.options.keepalive } : {}) },
    )
    void opened.channel
      .send({ ...this.options.hello, resume: { token, received: this.acks.received } })
      .catch(() => opened.channel.close())
    const untrackOpened = this.trackPending(() => {
      opened.channel.close()
      opened.transport.close()
    })
    let answer: Answer
    try {
      answer = await awaitWelcome(opened, WELCOME_TIMEOUT_MS, this.stopController.signal)
    } finally {
      untrackOpened()
    }
    this.taking = false
    if (this.isStale(gen)) {
      opened.channel.close()
      opened.transport.close()
      return
    }
    if ('welcome' in answer) return this.welcomed(opened, answer.welcome, answer.later, true, route)
    this.times.failed(route.key)
    if (answer.closing === null) this.options.onRouteFailed?.(route)
    this.fallBack(answer.closing)
  }

  /** A try to take the session over failed: the connection a move left takes it back, if open. */
  private fallBack(reason: ClosingReason | null): void {
    const aside = this.aside
    this.aside = null
    if (reason === null && aside?.open && this.resumeToken !== null) return void this.promote(aside)
    aside?.close()
    if (stops(reason)) {
      return this.end(reason)
    }
    this.dropped(reason, true)
  }

  /** Takes the session over on a connection kept aside; nothing shows a drop meanwhile. */
  private async promote(aside: Aside): Promise<void> {
    const gen = this.generation
    if (this.isStale(gen)) return aside.close()
    this.taking = true
    const opened: Opened = {
      channel: aside.promote(this.acks.received),
      transport: aside.via.transport,
    }
    const untrackOpened = this.trackPending(() => {
      opened.channel.close()
      opened.transport.close()
    })
    let answer: Answer
    try {
      answer = await awaitWelcome(opened, PROMOTE_TIMEOUT_MS, this.stopController.signal)
    } finally {
      untrackOpened()
    }
    this.taking = false
    if (this.isStale(gen)) {
      opened.channel.close()
      opened.transport.close()
      return
    }
    if ('welcome' in answer) {
      return this.welcomed(opened, answer.welcome, answer.later, true, aside.via.route)
    }
    this.fallBack(answer.closing)
  }

  /**
   * Gives up the session the host kept once it would keep it no longer, unless a try that names
   * it is under way, whose welcome says.
   */
  private expireKept(): void {
    if (this.resumeToken === null || this.session || this.connecting) return
    if (Date.now() < this.keptUntil) return
    this.resumeToken = null
    this.lose(linkError('host_restarted', 'The connection to the host ended'))
    if (this.current.kind === 'reconnecting') this.setState({ ...this.current, kept: false })
  }

  /**
   * The session is gone: the requests that went on it fail, as do the downloads; the ones that
   * never went wait for the next.
   */
  private lose(error: LinkError): void {
    this.closeP2pOffers()
    this.acks.reset()
    for (const outgoing of [...this.outgoing]) {
      if (outgoing.id !== null) this.settle(outgoing).reject(error)
    }
    const downloads = [...this.downloads.values()]
    this.downloads.clear()
    this.syncKeepaliveWaiting()
    for (const { reject } of downloads) reject(error)
  }

  /** Forgets an answered or failed request, for its caller to hear. */
  private settle(outgoing: Outgoing): Pending {
    this.outgoing.delete(outgoing)
    if (outgoing.id !== null) this.inFlight.delete(outgoing.id)
    this.syncKeepaliveWaiting()
    return outgoing.pending
  }

  private post(session: Session, outgoing: Outgoing): void {
    if (this.session !== session || !this.outgoing.has(outgoing)) return
    if (outgoing.posting === session) return
    outgoing.posting = session
    const count = findPlaces({ params: outgoing.params }, 'params', isBinary).length
    if (count)
      return session.uploads.run(outgoing, {
        count,
        send: () => this.sendRequest(session, outgoing, true),
        progress: outgoing.progress,
        refused: (error) => {
          const reason = error as Partial<PortError> | undefined
          this.cancelUpload(session, outgoing)
          this.settle(outgoing).reject(
            linkError(
              typeof reason?.code === 'string' ? reason.code : 'internal',
              typeof reason?.message === 'string' ? reason.message : 'The host gave up an upload',
              reason?.data,
            ),
          )
        },
      })
    void this.sendRequest(session, outgoing, false)
  }

  private async sendRequest(session: Session, outgoing: Outgoing, binary: boolean): Promise<void> {
    try {
      const params = binary
        ? await this.withUploads(session, outgoing, outgoing.params, 0)
        : outgoing.params
      // The connection went while uploading: the request goes again on the next one.
      if (this.session !== session || !this.outgoing.has(outgoing)) return
      const id = this.nextId++
      outgoing.id = id
      outgoing.sent = true
      this.inFlight.set(id, outgoing)
      if (binary) session.uploads.posted(outgoing)
      await session.channel.send({ type: 'request', id, method: outgoing.method, params })
    } catch (error) {
      if (this.session !== session || !this.outgoing.has(outgoing)) return
      if (binary) this.cancelUpload(session, outgoing)
      this.settle(outgoing).reject(
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as LinkError)
          : linkError('internal', (error as Error).message),
      )
    } finally {
      if (outgoing.posting === session) outgoing.posting = null
    }
  }

  /** A copy of `value` with each binary value sent ahead as an upload and named in its place. */
  private async withUploads(
    session: Session,
    outgoing: Outgoing,
    value: unknown,
    depth: number,
  ): Promise<unknown> {
    if (isBinary(value)) return { $stream: await this.upload(session, outgoing, bytesOf(value)) }
    if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) return value
    if (Array.isArray(value)) {
      const copy: unknown[] = []
      for (const item of value) {
        copy.push(await this.withUploads(session, outgoing, item, depth + 1))
      }
      return copy
    }
    const copy: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      copy[key] = await this.withUploads(session, outgoing, item, depth + 1)
    }
    return copy
  }

  private async upload(session: Session, outgoing: Outgoing, bytes: Uint8Array): Promise<number> {
    const stillActive = (): boolean =>
      !this.stopped && this.session === session && this.outgoing.has(outgoing) && !outgoing.aborted
    if (!stillActive()) throw linkError('host_restarted', 'The connection ended')
    const stream = this.nextUpload
    this.nextUpload += 2
    const { channel } = session
    await session.uploads.upload(outgoing, stream, bytes, channel, (value) => channel.send(value))
    return stream
  }

  private receive(session: Session, value: unknown): void {
    if (this.session !== session || typeof value !== 'object' || value === null) return
    if (session.keepalive) {
      session.keepalive.heard()
      const own = keepaliveMessage(value)
      if (own === 'ping') {
        void session.channel.send({ type: 'pong' } satisfies Pong).catch(() => {})
        session.pings?.hold()
      }
      if (own === 'pong') takePong(session.channel, value, session.pings)
      if (own) return
    }
    const message = value as Record<string, unknown>
    if (message.type !== 'closing' && resumable(session)) this.acks.counted()
    if (isP2pMessage(message)) {
      const signal = parseP2p(message)
      if (signal) this.p2pOffers.get(signal.id)?.signal(signal)
      return
    }
    switch (message.type) {
      case 'response':
      case 'response.stream': {
        const outgoing = this.takeOutgoing(message.id)
        if (!outgoing) return
        // Registered now, before the bytes that follow the result on the channel.
        const done =
          message.type === 'response'
            ? this.withDownloads(message.result, 0, outgoing.streams)
            : this.streamedResult(message, outgoing.streams)
        if (outgoing.aborted) {
          for (const stream of outgoing.streams) this.cancelDownload(stream)
          done.catch(() => {})
          return
        }
        void done.then(
          (result) => outgoing.pending.resolve(result),
          (error: LinkError) => outgoing.pending.reject(error),
        )
        return
      }
      case 'error': {
        const pending = this.takeOutgoing(message.id)?.pending
        if (!pending) return
        const error = message.error as Partial<PortError> | undefined
        pending.reject(
          typeof error?.code === 'string' && typeof error.message === 'string'
            ? linkError(error.code, error.message, error.data)
            : linkError('internal', 'The host sent a malformed error'),
        )
        return
      }
      case 'event': {
        const event = message.event as { type?: unknown } | undefined
        if (typeof event?.type !== 'string') return
        if (isHostAdminEvent(event)) return emit(this.adminListeners, event)
        if (event.type.startsWith('device.') || event.type.startsWith('devices.')) {
          return emit(this.deviceListeners, event)
        }
        if (event.type.startsWith('remoteDesktop.')) {
          return emit(this.remoteDesktopListeners, event)
        }
        const terminal = event.type.startsWith('terminal.')
        return emit(terminal ? this.terminalListeners : this.hostListeners, event)
      }
      case 'stream.end': {
        const stream = message.stream as number
        const download = this.downloads.get(stream)
        if (!download) return
        this.downloads.delete(stream)
        this.syncKeepaliveWaiting()
        download.resolve(joined(download.chunks, download.size))
        return
      }
      case 'stream.cancel': {
        const stream = message.stream as number
        if (session.uploads.refused(stream, message.error)) return
        const download = this.downloads.get(stream)
        if (!download) return
        this.downloads.delete(stream)
        this.syncKeepaliveWaiting()
        const error = message.error as Partial<PortError> | undefined
        download.reject(
          linkError(
            typeof error?.code === 'string' ? error.code : 'internal',
            typeof error?.message === 'string' ? error.message : 'The host gave up a download',
          ),
        )
        return
      }
      case 'closing': {
        session.closing = parseClosing(message)?.reason ?? session.closing
        return
      }
    }
    for (const listener of this.messageListeners) {
      try {
        listener(message)
      } catch (error) {
        console.error('A channel message listener failed', error)
      }
    }
  }

  private receiveBytes(session: Session, stream: number, data: Uint8Array): void {
    if (this.session !== session) return
    session.keepalive?.heard()
    session.pings?.hold()
    if (resumable(session)) this.acks.counted(data.length)
    const download = this.downloads.get(stream)
    if (!download) return
    download.chunks.push(data.slice())
    download.size += data.length
  }

  private takeOutgoing(id: unknown): Outgoing | null {
    if (typeof id !== 'number') return null
    const outgoing = this.inFlight.get(id)
    if (!outgoing) return null
    this.session?.uploads.answered(outgoing)
    this.settle(outgoing)
    return outgoing
  }

  /** A long answer, whose JSON comes as the stream that `header` names. */
  private async streamedResult(
    header: Record<string, unknown>,
    streams: number[],
  ): Promise<unknown> {
    const ref = { $stream: header.stream, size: header.size }
    const { encoding } = header
    const malformed = linkError('internal', 'The host sent a malformed answer')
    if (!isStreamRef(ref) || (encoding !== undefined && encoding !== 'deflate')) throw malformed
    const body = new Uint8Array((await this.withDownloads(ref, 0, streams)) as ArrayBuffer)
    if (body.length !== ref.size) throw malformed
    return readJson(body, encoding === 'deflate').catch(() => {
      throw malformed
    })
  }

  /**
   * `value` with each stream it names replaced by that stream's bytes, once they all came; the
   * streams' ids go into `streams`.
   */
  private withDownloads(value: unknown, depth: number, streams: number[]): Promise<unknown> {
    if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) {
      return Promise.resolve(value)
    }
    if (isStreamRef(value)) {
      streams.push(value.$stream)
      return new Promise((resolve, reject) => {
        this.downloads.set(value.$stream, { chunks: [], size: 0, resolve, reject })
        this.syncKeepaliveWaiting()
      })
    }
    const entries = Array.isArray(value)
      ? value.map((item, i) => [i, item] as const)
      : Object.entries(value)
    const resolved = entries.map(([key, item]) =>
      this.withDownloads(item, depth + 1, streams).then((done) => [key, done] as const),
    )
    return Promise.all(resolved).then((done) => {
      if (Array.isArray(value)) return done.map(([, item]) => item)
      return Object.fromEntries(done)
    })
  }
}

/** Whether the host keeps this session through a drop and hears acknowledgements. */
function resumable(session: Session): boolean {
  return session.welcome.protocol >= RESUME_VERSION
}

function emit<T>(listeners: ReadonlySet<(event: T) => void>, event: T): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      console.error('A host event listener failed', error)
    }
  }
}

/** A stream named in a result: `$stream`, with its size or alone. */
function isStreamRef(value: object): value is { $stream: number; size?: number } {
  const keys = Object.keys(value)
  const { $stream, size } = value as Record<string, unknown>
  return (
    typeof $stream === 'number' &&
    keys.every((key) => key === '$stream' || key === 'size') &&
    (size === undefined || typeof size === 'number')
  )
}

function joined(chunks: Uint8Array[], size: number): ArrayBuffer {
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out.buffer
}
