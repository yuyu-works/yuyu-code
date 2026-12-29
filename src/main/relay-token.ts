// Keeps the remote host holding fresh tokens of the account this computer is signed in to, while
// it may use the relay: the access token, which the push gateway takes, and, once the main relay
// takes them, a relay token for the relays in its place, which can do nothing else and lapses
// within the hour. Both are refreshed before they stop being used and gone once signed out. The
// renderer never sees either.

import {
  parseAccountRelayGroups,
  parseRelayInfo,
  relayInfoPath,
  relayTokenGroups,
  type NodeTokens,
  type RelayGroup,
} from '@shared/remote/relay'
import { relayDeadline, relayRemaining, type RelayDeadline } from '@shared/remote/relay-time'

/** Tried again this soon after a token could not be had, as without the network. */
const RETRY_MS = 60_000
/** Maximum local backoff after repeated rate limits (429), before applying Retry-After. */
export const MAX_BACKOFF_MS = 15 * 60_000
/** Never sooner than this between two reads, whatever the expiry says. */
const MIN_WAIT_MS = 30_000
/** A relay token is renewed once less than this is left of it. */
export const RELAY_TOKEN_RENEW_MS = 10 * 60_000
/** Minimum gap between forced refreshes triggered by relay 4401 refusals. */
export const UNAUTHORIZED_COOLDOWN_MS = RETRY_MS
/** Node.js timers cap delays at 2^31 - 1 ms (~24.8 days). */
const MAX_TIMER_MS = 2 ** 31 - 1

function rateLimitDelayMs(error: unknown, streak: number): number | null {
  if (!error || typeof error !== 'object') return null
  const record = error as { status?: unknown; code?: unknown; retryAfter?: unknown }
  const retryAfterSec =
    typeof record.retryAfter === 'number' &&
    Number.isFinite(record.retryAfter) &&
    record.retryAfter > 0
      ? record.retryAfter
      : null
  const isRateLimited =
    record.status === 429 || record.code === 'rate_limited' || retryAfterSec !== null
  if (!isRateLimited) return null
  const backoff = Math.min(MAX_BACKOFF_MS, RETRY_MS * 2 ** Math.min(Math.max(0, streak - 1), 4))
  return Math.max(backoff, retryAfterSec !== null ? Math.ceil(retryAfterSec * 1000) : 0)
}

export interface Expiring {
  token: string
  expiresAt: number
  /** Optional cloud relay groups carried alongside a relay-only token response. */
  relayGroups?: RelayGroup[]
  /** What each listed relay node gets instead, carried alongside a relay token. */
  nodeTokens?: NodeTokens
}

function timedRelay(fetched: Expiring, now: number): Expiring & RelayDeadline {
  const deadline = relayDeadline(fetched.expiresAt, now)
  if (!fetched.nodeTokens) return { ...fetched, ...deadline }
  // The remote host has its own performance.now() origin. Both Node processes
  // share the system's monotonic hrtime clock, even across IPC restarts.
  const tick = Number(process.hrtime.bigint()) / 1e6
  const nodeTokens = Object.fromEntries(
    Object.entries(fetched.nodeTokens).map(([id, node]) => {
      const remaining = (node.localExpiresAt ?? node.expiresAt) - now
      return [id, { ...node, monotonicUntil: tick + remaining }]
    }),
  )
  return { ...fetched, ...deadline, nodeTokens }
}

export interface RelayTokenOptions {
  /**
   * A fresh access token and when to stop using it; null while signed out or when none can be had.
   * When `refused` matches the cached access token, refreshes it even if it has not expired yet.
   */
  current(refused?: string | null): Promise<Expiring | null>
  /**
   * A relay token for the access token, when the main relay takes them; null when it does not,
   * so the relays get the access token as before. Rejects when one cannot be had now.
   */
  exchange?(accessToken: string): Promise<Expiring | null>
  /** Whether this computer is signed in now. */
  signedIn(): boolean
  /** Whether anything uses the relay now: remote access, or a host reached through it. */
  needed(): boolean
  /** The tokens to hand on: both null once signed out; `relay` null where the relays take none. */
  send(token: string | null, relay: string | null, nodes?: NodeTokens): void
  now?: () => number
}

/** How long reading what the main relay offers may take. */
const FEATURES_TIMEOUT_MS = 15_000

/** What the main relay at `origin` offers, as its `GET /v1` says; rejects when it cannot say. */
export async function readRelayFeatures(
  origin: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const response = await fetcher(`${origin}${relayInfoPath()}`, {
    signal: AbortSignal.timeout(FEATURES_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`it answered ${response.status}`)
  const info = parseRelayInfo(await response.json())
  if (!info) throw new Error('it is not a Yuyu Code relay of this protocol')
  return info.features
}

/** How long what the main relay offers is taken as read. */
const FEATURES_MS = 10 * 60_000

/**
 * Whether the main relay offers a feature, read again at most every 10 minutes; while it cannot
 * be read, the last answer, none at first.
 */
export class RelayFeatures {
  private features: string[] = []
  private readAt = -Infinity
  private reading: Promise<void> | null = null

  constructor(
    private readonly read: () => Promise<string[]>,
    private readonly now: () => number = Date.now,
  ) {}

  async has(feature: string): Promise<boolean> {
    if (this.now() - this.readAt >= FEATURES_MS) {
      this.reading ??= this.read()
        .then((features) => {
          this.features = features
          this.readAt = this.now()
        })
        .catch(() => {})
        .finally(() => {
          this.reading = null
        })
      await this.reading
    }
    return this.features.includes(feature)
  }
}

export class RelayToken {
  private timer: ReturnType<typeof setTimeout> | null = null
  private reading: Promise<void> | null = null
  /** Goes up when none are handed on any more, so a read from before hands on nothing. */
  private epoch = 0
  private stopped = false
  /** The relay token sent last. */
  private relay: (Expiring & RelayDeadline) | null = null
  /** The credential last handed to the remote host for relay sign-ins. */
  private sentCredential: { token: string; kind: 'access' | 'relay' } | null = null
  private renewAt: RelayDeadline | null = null
  /** Refused credential carried by the pending timer, if any. */
  private scheduledRefused: string | undefined = undefined
  /** Monotonic time of the last refresh triggered by a relay 4401 refusal or missing node. */
  private lastUnauthorizedAt = -Infinity
  /** Consecutive 4401 refusals without a clean renewal in between, for escalating cooldowns. */
  private unauthorizedStreak = 0
  private lastReconnectAt = -Infinity
  private pendingReconnect = false
  /** A clock correction must neither skip nor extend a server-requested wait. */
  private rateLimitedUntil = 0
  /** Consecutive 429 responses from the account service. */
  private rateLimitStreak = 0
  /** Refusal reported while a read was already in flight, re-checked once that read settles. */
  private pendingRefused: string | null = null

  constructor(private readonly options: RelayTokenOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** Cloud relay groups reported by the latest relay token, or null when unknown/signed out. */
  relayGroups(): RelayGroup[] | null {
    if (!this.relay) return null
    return parseAccountRelayGroups(this.relay.relayGroups) ?? relayTokenGroups(this.relay.token)
  }

  /** The sign-in or what uses the relay changed: reads tokens now, or hands on none. */
  update(): void {
    if (this.stopped) return
    if (!this.options.signedIn() || !this.options.needed()) {
      this.clear()
      this.epoch++
      this.reading = null
      this.relay = null
      this.pendingRefused = null
      this.lastUnauthorizedAt = -Infinity
      this.lastReconnectAt = -Infinity
      this.pendingReconnect = false
      this.unauthorizedStreak = 0
      this.rateLimitedUntil = 0
      this.rateLimitStreak = 0
      this.send(null, null)
      return
    }
    if (!this.timer && !this.reading) void this.read()
  }

  /** Like `update`, resolving once the tokens were handed on, or none can be had now. */
  ready(): Promise<void> {
    this.update()
    return this.reading ?? Promise.resolve()
  }

  reconnect(): void {
    this.resumeFrom('reconnect')
  }

  resume(wokeFromSleep = false): void {
    this.resumeFrom(wokeFromSleep ? 'wake' : 'clock')
  }

  /** A wake or reconnect can shorten a local refusal wait. A clock correction alone cannot. */
  private resumeFrom(reason: 'wake' | 'reconnect' | 'clock'): void {
    if (this.stopped || !this.options.signedIn() || !this.options.needed()) return
    if (this.reading) {
      // If the old route fails, retry only a refusal still pending once the read settles.
      if (reason !== 'clock') this.pendingReconnect = true
      return
    }
    const now = this.now()
    if (this.relay) relayRemaining(this.relay, now)
    const refused = this.scheduledRefused
    const tick = performance.now()
    if (reason !== 'clock' && refused !== undefined && tick >= this.rateLimitedUntil) {
      // A wake can also cause several interface changes. Share one retry across that burst.
      const repeated = tick - this.lastReconnectAt < UNAUTHORIZED_COOLDOWN_MS
      this.lastReconnectAt = tick
      const earliest = this.lastUnauthorizedAt + MIN_WAIT_MS
      if (reason === 'reconnect' && repeated && tick < earliest) {
        return this.retryRefusalAt(earliest, refused)
      }
      void this.read(refused)
      return
    }
    const wait = !this.renewAt
      ? 0
      : refused !== undefined
        ? this.renewAt.monotonicUntil - performance.now()
        : relayRemaining(this.renewAt, now)
    if (wait <= 0) {
      void this.read(refused)
      return
    }
    this.schedule(wait, refused)
  }

  /**
   * An official relay refused the active credential (4401): refresh immediately when the refused
   * credential is still current and outside the cooldown window, or wait out the cooldown so a
   * persistent refusal never spin-loops the account service.
   */
  unauthorized(refusedToken?: string): void {
    if (this.stopped || !this.options.signedIn() || !this.options.needed()) return
    const active = this.sentCredential
    if (refusedToken !== undefined && active !== null && refusedToken !== active.token) return
    const refused = refusedToken ?? active?.token
    if (this.reading) {
      this.pendingRefused = refused ?? null
      return
    }
    const now = performance.now()
    if (now < this.rateLimitedUntil) return this.retryRefusalAt(this.rateLimitedUntil, refused)
    const elapsed = now - this.lastUnauthorizedAt
    if (elapsed >= MAX_BACKOFF_MS) this.unauthorizedStreak = 0
    // yuyu: 0.2.17 waited 60 seconds. Double once to keep recovery within two minutes.
    const cooldown = UNAUTHORIZED_COOLDOWN_MS * (this.unauthorizedStreak > 1 ? 2 : 1)
    if (elapsed >= 0 && elapsed < cooldown) {
      return this.retryRefusalAt(this.lastUnauthorizedAt + cooldown, refused)
    }
    this.lastUnauthorizedAt = now
    void this.read(refused)
  }

  /**
   * A listed node has no token here, or did not take it: reads new ones, with the same wait
   * between two as after a refusal. The relay token in use stays good until they come.
   */
  nodeTokensMissing(): void {
    if (this.stopped || this.reading || !this.relay) return
    if (!this.options.signedIn() || !this.options.needed()) return
    const now = performance.now()
    if (now < this.rateLimitedUntil) return
    const elapsed = now - this.lastUnauthorizedAt
    if (elapsed >= 0 && elapsed < UNAUTHORIZED_COOLDOWN_MS) return
    this.lastUnauthorizedAt = now
    // Take the matching main refusal before read() clears its retry timer.
    const refused = this.scheduledRefused === this.relay.token ? this.scheduledRefused : undefined
    void this.read(refused, true)
  }

  stop(): void {
    this.stopped = true
    this.clear()
  }

  private read(refused?: string, renew = false): Promise<void> {
    this.clear()
    if (refused !== undefined) {
      this.lastUnauthorizedAt = performance.now()
      this.unauthorizedStreak++
    }
    // A refusal can arrive during either the access read or the relay exchange.
    const rejected = (token: string) => token === refused || token === this.pendingRefused
    const refusedAccess =
      refused !== undefined &&
      this.sentCredential?.kind === 'access' &&
      this.sentCredential.token === refused
        ? refused
        : undefined
    const epoch = this.epoch
    this.reading = (async () => {
      const access = await this.options.current(refusedAccess).catch(() => null)
      let relay: (Expiring & RelayDeadline) | null = null
      let failed = false
      if (epoch !== this.epoch) return
      if (access && this.options.exchange) {
        const existingFresh =
          !renew &&
          // yuyu: retry a rate-limited node renewal even if the main token is still fresh.
          this.rateLimitedUntil === 0 &&
          this.relay !== null &&
          !rejected(this.relay.token) &&
          relayRemaining(this.relay, this.now()) > RELAY_TOKEN_RENEW_MS
        if (existingFresh) {
          relay = this.relay
        } else if (performance.now() < this.rateLimitedUntil) {
          failed = true
        } else {
          try {
            const fetched = await this.options.exchange(access.token)
            if (epoch !== this.epoch) return
            if (fetched) {
              const now = this.now()
              if (fetched.expiresAt <= now) failed = true
              else relay = timedRelay(fetched, now)
            }
            this.rateLimitStreak = 0
            this.rateLimitedUntil = 0
            if (refused === undefined) this.unauthorizedStreak = 0
          } catch (error) {
            if (epoch !== this.epoch) return
            failed = true
            const delayMs = rateLimitDelayMs(error, this.rateLimitStreak + 1)
            if (delayMs !== null) {
              this.rateLimitStreak++
              this.rateLimitedUntil = performance.now() + delayMs
            }
            relay = null
          }
        }
      }
      if (epoch !== this.epoch) return
      this.reading = null
      const reconnect = this.pendingReconnect
      this.pendingReconnect = false
      if (this.stopped) return
      if (!this.options.signedIn() || !this.options.needed()) {
        this.relay = null
        this.pendingRefused = null
        this.send(null, null)
        return
      }
      const now = this.now()
      const retryRefused = this.pendingRefused ?? refused
      if (!access) {
        if (this.relay && (rejected(this.relay.token) || relayRemaining(this.relay, now) <= 0)) {
          this.relay = null
        }
        this.pendingRefused = null
        // Service could not be reached: keep `sentCredential` and any non-expired relay token
        // so a later retry or 4401 once the network returns still recovers cleanly.
        this.schedule(RETRY_MS, retryRefused)
        if (reconnect && retryRefused !== undefined) this.reconnect()
        return
      }
      // Without a new relay token, keep the one sent before until it actually expires unless it
      // was just refused; else fall back to the access token, which the main relay alone takes.
      if (
        failed &&
        this.relay &&
        !rejected(this.relay.token) &&
        relayRemaining(this.relay, now) > 0
      ) {
        relay = this.relay
      }
      // The exchange itself can return the very credential the relay refused.
      if (relay && rejected(relay.token)) {
        relay = null
        failed = true
      }
      this.relay = relay
      if (!relay && rejected(access.token)) failed = true
      else this.send(access.token, relay?.token ?? null, relay?.nodeTokens)
      const remaining = relay ? relayRemaining(relay, now) : Infinity
      const wait = Math.min(access.expiresAt - now, remaining - RELAY_TOKEN_RENEW_MS)
      const rateWait = this.rateLimitedUntil - performance.now()
      // yuyu: a long relay cooldown must not delay the push gateway's access renewal.
      const baseRetryWait =
        rateWait > 0 ? Math.min(rateWait, Math.max(MIN_WAIT_MS, access.expiresAt - now)) : RETRY_MS
      const retryWait = Math.min(baseRetryWait, Math.max(1, remaining))
      // Keep a failed exchange eligible for one retry on the new connection, even
      // while the remote host uses the access token as a fallback.
      this.pendingRefused = null
      this.schedule(
        failed ? retryWait : Math.max(MIN_WAIT_MS, wait),
        failed ? retryRefused : undefined,
      )
      if (reconnect && this.scheduledRefused !== undefined) this.reconnect()
    })()
    return this.reading
  }

  private send(token: string | null, relay: string | null, nodes?: NodeTokens): void {
    this.sentCredential =
      token === null
        ? null
        : relay !== null
          ? { token: relay, kind: 'relay' }
          : { token, kind: 'access' }
    this.options.send(token, relay, nodes)
  }

  /** Keep an earlier access renewal, but never let it reuse the refused credential. */
  private retryRefusalAt(at: number, refused?: string): void {
    if (!this.renewAt || at < this.renewAt.monotonicUntil) {
      this.schedule(at - performance.now(), refused)
    } else {
      this.scheduledRefused = refused
    }
  }

  private schedule(ms: number, refused?: string): void {
    this.clear()
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, Math.ceil(ms)))
    const now = this.now()
    this.renewAt = relayDeadline(now + delay, now)
    this.scheduledRefused = refused
    this.timer = setTimeout(() => {
      this.timer = null
      this.renewAt = null
      const pending = this.scheduledRefused
      this.scheduledRefused = undefined
      void this.read(pending)
    }, delay)
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.renewAt = null
    this.scheduledRefused = undefined
  }
}
