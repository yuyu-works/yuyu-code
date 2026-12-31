// Keeps the remote host holding fresh tokens of the account this computer is signed in to, while
// it may use the relay: the access token, which the push gateway takes, and, once the main relay
// takes them, a relay token for the relays in its place. Both are refreshed before they stop
// being used and gone once signed out. The renderer never sees either.

import { SPONSOR_NODES } from '@shared/yuyu/features'
import { isRelaySignInError } from '@shared/account-api'
import { ordinaryNodes } from '@shared/remote/relay-nodes'
import { RelayRefusals } from '@shared/remote/relay-refusals'
import {
  RELAY_TOKENS_FEATURE,
  parseAccountRelayGroups,
  parseRelayInfo,
  relayInfoPath,
  relayTokenGroups,
  type NodeTokens,
  type RelayGroup,
} from '@shared/remote/relay'
import {
  relayDeadline,
  relayRemaining,
  relayValidRemaining,
  timedNodeTokens,
  type RelayGrant,
  type RelayDeadline,
} from '@shared/remote/relay-time'

/** Tried again this soon after a token could not be had, as without the network. */
const RETRY_MS = 60_000
const HOUR = 3_600_000
const ORDINARY_REFRESH = 4 * HOUR
const PROBE_INTERVAL = 6 * HOUR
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

function signInEnded(error: unknown): boolean {
  return isRelaySignInError(error) || (error instanceof Error && error.name === 'NotSignedIn')
}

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
  validUntil?: number
  /** Optional cloud relay groups carried alongside a relay-only token response. */
  relayGroups?: RelayGroup[]
  /** What each listed relay node gets instead, carried alongside a relay token. */
  nodeTokens?: NodeTokens
}

interface TimedRelay extends RelayGrant {
  relayGroups?: RelayGroup[]
}

// Both Node processes share the same monotonic clock even across IPC restarts.
const relayTick = (): number => Number(process.hrtime.bigint()) / 1e6

function timedRelay(fetched: Expiring, now: number): TimedRelay {
  const tick = relayTick()
  const deadline = relayDeadline(fetched.expiresAt, now, fetched.validUntil, tick)
  const relay: TimedRelay = { token: fetched.token, relayGroups: fetched.relayGroups, deadline }
  if (fetched.nodeTokens) relay.nodeTokens = timedNodeTokens(fetched.nodeTokens, now, tick)
  return relay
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
  exchange?(
    accessToken: string,
    isCurrent: () => boolean,
    invalidate: (recovering?: boolean, access?: string) => void,
  ): Promise<Expiring | null>
  ordinary?: RelayTokenOptions['exchange']
  /** The active account id, or a boolean for callers that always sign out between accounts. */
  signedIn(): string | null | boolean
  /** Whether anything uses the relay now: remote access, or a host reached through it. */
  needed(): boolean
  /** The tokens to hand on: both null once signed out; `relay` null where the relays take none. */
  send(
    token: string | null,
    relay: string | null,
    nodes?: NodeTokens,
    deadline?: RelayDeadline,
    accessRefused?: boolean,
    ordinary?: RelayGrant,
    suspended?: boolean,
  ): void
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

  exchanges(account: {
    relayToken(
      invalidate: (recovering?: boolean, access?: string) => void,
      rd: boolean,
    ): Promise<Expiring>
  }): Pick<RelayTokenOptions, 'exchange' | 'ordinary'> {
    const request =
      (rd: boolean): NonNullable<RelayTokenOptions['exchange']> =>
      async (_, isCurrent, invalidate) =>
        (await this.has(RELAY_TOKENS_FEATURE)) && isCurrent()
          ? account.relayToken(invalidate, rd)
          : null
    return {
      exchange: request(SPONSOR_NODES),
      ...(SPONSOR_NODES ? { ordinary: request(false) } : {}),
    }
  }
}

export class RelayToken {
  private timer: ReturnType<typeof setTimeout> | null = null
  private reading: Promise<void> | null = null
  /** Goes up when none are handed on any more, so a read from before hands on nothing. */
  private epoch = 0
  private stopped = false
  private suspended = false
  private account: string | null | boolean = null
  private relay: TimedRelay | null = null
  private ordinary: TimedRelay | null = null
  private ordinaryDue: RelayDeadline | null = null
  private unsupported = false
  private access: string | null = null
  /** An in-flight renewal may return the very same credential a relay just refused. */
  private refusedAccess: string | undefined
  private deniedAccess: string | undefined
  private readonly refused = new RelayRefusals()
  private renewAt: RelayDeadline | null = null
  /** Refused credential carried by the pending timer, if any. */
  private scheduledRefused: string | undefined = undefined
  /** Monotonic time of the last refresh triggered by a relay 4401 refusal or missing node. */
  private lastUnauthorizedAt = -Infinity
  private lastReconnectAt = -Infinity
  private pendingReconnect = false
  private pendingRefused?: string
  /** A clock correction must neither skip nor extend a server-requested wait. */
  private rateLimitedUntil = 0
  private ordinaryLimited = false
  /** Consecutive 429 responses from the account service. */
  private rateLimitStreak = 0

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
    const account = this.options.signedIn()
    const active = account && this.options.needed()
    if (!active || (this.account && account !== this.account))
      this.reset(Boolean(account && account === this.account))
    if (!active) return
    this.account = account
    if (!this.timer && !this.reading) void this.read()
  }

  private reset(sameLogin = false): void {
    this.clear()
    this.epoch++
    this.reading = null
    if (!sameLogin) {
      this.account = null
      this.refused.clear()
      this.unsupported = false
    }
    this.suspended = false
    if (!this.unsupported) this.ordinaryDue = null
    this.ordinary = null
    this.relay = null
    this.access = null
    this.refusedAccess = undefined
    this.deniedAccess = undefined
    this.clearRefusalRetry()
    this.rateLimitedUntil = 0
    this.ordinaryLimited = false
    this.rateLimitStreak = 0
    if (!this.stopped) this.send(null)
  }

  private active(): boolean {
    if (this.stopped) return false
    if (this.account && this.account === this.options.signedIn() && this.options.needed())
      return true
    this.update()
    return false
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
    if (!this.active()) return
    const now = this.now()
    if (this.prune(now)) this.send(this.access)
    if (this.reading) {
      // If the old route fails, retry only a refusal still pending once the read settles.
      if (reason !== 'clock') this.pendingReconnect = true
      return
    }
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
    if (!this.active()) return
    if (this.prune(this.now())) this.send(this.access)
    const refused = refusedToken ?? this.ordinary?.token ?? this.relay?.token ?? this.access
    if (!refused || this.refused.rejected('', refused)) return
    this.refused.add('', refused)
    const ordinary = this.ordinary?.token === refused
    const short = this.relay?.token === refused
    if (!ordinary && !short && refused !== this.access) return
    if (ordinary && this.ordinary) {
      this.ordinary.token = null
      if (!this.unsupported) this.ordinaryDue = null
    }
    if (short && this.relay) this.relay.token = null
    if (this.access === refused) this.refusedAccess = refused
    this.send(this.access)
    if (this.reading) {
      this.pendingRefused = refused
      return
    }
    const now = performance.now()
    if (now < this.rateLimitedUntil) return this.retryRefusalAt(this.rateLimitedUntil, refused)
    const elapsed = now - this.lastUnauthorizedAt
    // yuyu: keep 0.2.17's fixed 60-second wait for refusals, independent of server rate limits.
    if (elapsed >= 0 && elapsed < UNAUTHORIZED_COOLDOWN_MS) {
      return this.retryRefusalAt(this.lastUnauthorizedAt + UNAUTHORIZED_COOLDOWN_MS, refused)
    }
    this.lastUnauthorizedAt = now
    void this.read(refused)
  }

  /**
   * A listed node has no token here, or did not take it: reads new ones, with the same wait
   * between two as after a refusal. The relay token in use stays good until they come.
   */
  nodeTokensMissing(refused?: { id: string; token: string }): void {
    if (!this.active()) return
    let renewShort = true
    if (refused !== undefined) {
      if (typeof refused?.id !== 'string' || typeof refused.token !== 'string') return
      const { id, token } = refused
      this.refused.add(id, token)
      renewShort = this.relay?.nodeTokens?.[id]?.token === token
      const ordinary = this.ordinary?.nodeTokens?.[id]?.token === token
      if (!renewShort && !ordinary) return
      if (ordinary && !this.unsupported) this.ordinaryDue = null
      this.prune(this.now())
      this.send(this.access)
    } else if (!this.relay && !this.ordinary) return
    if (this.reading) return
    const now = performance.now()
    if (now < this.rateLimitedUntil) return
    const elapsed = now - this.lastUnauthorizedAt
    if (elapsed >= 0 && elapsed < UNAUTHORIZED_COOLDOWN_MS) {
      const wait = UNAUTHORIZED_COOLDOWN_MS - elapsed
      if (!renewShort && (!this.renewAt || this.renewAt.monotonicUntil > now + wait))
        this.schedule(wait, this.scheduledRefused)
      return
    }
    this.lastUnauthorizedAt = now
    void this.read(this.scheduledRefused, renewShort)
  }

  /** A final account refusal also invalidates any pending exchange for this login. */
  rejectAccess(token: string): void {
    if (!this.active()) return
    this.epoch++
    this.reading = null
    this.deny(token)
    this.schedule(Math.max(RETRY_MS, this.rateLimitedUntil - performance.now()))
  }

  private clearRefusalRetry(): void {
    this.pendingRefused = undefined
    this.scheduledRefused = undefined
    this.lastUnauthorizedAt = -Infinity
    this.lastReconnectAt = -Infinity
    this.pendingReconnect = false
  }

  private deny(token?: string): void {
    this.clear()
    this.clearRefusalRetry()
    this.deniedAccess = token ?? this.access ?? this.refusedAccess
    this.refusedAccess = this.deniedAccess
    this.suspended = false
    this.relay = this.ordinary = null
    if (!this.unsupported) this.ordinaryDue = null
    this.send(null)
  }

  stop(): void {
    this.stopped = true
    this.reset()
  }

  /** Drop credentials independently. A node can outlast the main relay and vice versa. */
  private prune(now: number): boolean {
    const rdChanged = this.pruneGrant(this.relay, now)
    const changed = this.pruneGrant(this.ordinary, now)
    return rdChanged || changed
  }

  private pruneGrant(relay: TimedRelay | null, now: number): boolean {
    if (!relay) return false
    const tick = relayTick()
    let changed = false
    if (
      relay.token &&
      (this.refused.rejected('', relay.token) ||
        relayValidRemaining(relay.deadline, now, tick) <= 0)
    ) {
      relay.token = null
      changed = true
    }
    if (relay.nodeTokens) {
      const entries = Object.entries(relay.nodeTokens)
      const usable = entries.filter(
        ([id, node]) =>
          !this.refused.rejected(id, node.token) && relayValidRemaining(node, now, tick) > 0,
      )
      if (usable.length !== entries.length) {
        relay.nodeTokens = Object.fromEntries(usable)
        changed = true
      }
    }
    if (!relay.token && !Object.keys(relay.nodeTokens ?? {}).length) {
      if (relay === this.relay) this.relay = null
      if (relay === this.ordinary) this.ordinary = null
    }
    return changed
  }

  private read(refused?: string, renew = false): Promise<void> {
    this.clear()
    if (refused !== undefined) this.lastUnauthorizedAt = performance.now()
    const epoch = this.epoch
    const isCurrent = (): boolean => epoch === this.epoch && this.active()
    this.reading = (async () => {
      let rejected = false
      let access = await this.options.current(this.refusedAccess).catch((error: unknown) => {
        rejected = signInEnded(error)
        return null
      })
      if (!isCurrent()) return
      if (access && access.token === this.deniedAccess) access = null
      let failed = false
      let ordinaryFailed = false
      const invalidate = (recovering = false, attempted = access?.token) => {
        if (!isCurrent() || rejected) return
        // A recoverable access challenge does not revoke the independent grant.
        this.suspended = recovering
        this.refusedAccess = attempted
        rejected = !recovering
        if (recovering) {
          this.access = null
          this.options.send(null, null, undefined, undefined, false, undefined, true)
        } else this.deny(attempted)
      }
      const recovered = async (): Promise<void> => {
        access = await this.options.current()
        if (isCurrent() && access && access.token !== this.refusedAccess) this.suspended = false
      }
      const existingFresh =
        !renew &&
        // Retry a rate-limited node renewal even if the main token is still fresh.
        (this.rateLimitedUntil === 0 || this.ordinaryLimited) &&
        !this.suspended &&
        this.relay?.token &&
        relayRemaining(this.relay.deadline, this.now(), relayTick()) > RELAY_TOKEN_RENEW_MS
      if (access && this.options.exchange && !existingFresh) {
        if (performance.now() < this.rateLimitedUntil) {
          failed = true
        } else {
          if (this.pendingRefused !== undefined) this.lastUnauthorizedAt = performance.now()
          try {
            const fetched = await this.options.exchange(access.token, isCurrent, invalidate)
            if (!isCurrent()) return
            if (this.suspended && fetched) {
              await recovered()
              if (!isCurrent()) return
            }
            if (!fetched) {
              this.relay = this.ordinary = null
              if (!this.unsupported) this.ordinaryDue = null
            } else {
              const now = this.now()
              const fresh = timedRelay(fetched, now)
              const tick = relayTick()
              const expired = relayValidRemaining(fresh.deadline, now, tick) <= 0
              const replay = this.refused.rejected('', fetched.token)
              failed = expired || replay
              if (replay && this.relay?.token) {
                fresh.token = this.relay.token
                fresh.deadline = this.relay.deadline
              }
              if (fresh.nodeTokens && Object.keys(fresh.nodeTokens).length) {
                fresh.nodeTokens = ordinaryNodes(
                  this.relay?.nodeTokens,
                  fresh.nodeTokens,
                  now,
                  tick,
                  (id, token) => this.refused.rejected(id, token),
                )
              }
              if (
                !expired ||
                Object.values(fresh.nodeTokens ?? {}).some(
                  (node) => relayValidRemaining(node, now, tick) > 0,
                )
              )
                this.relay = fresh
            }
            this.rateLimitStreak = 0
            this.rateLimitedUntil = 0
          } catch (error) {
            if (!isCurrent()) return
            rejected ||= signInEnded(error)
            failed = true
            const delayMs = rateLimitDelayMs(error, this.rateLimitStreak + 1)
            if (delayMs !== null) {
              this.ordinaryLimited = false
              this.rateLimitStreak++
              this.rateLimitedUntil = performance.now() + delayMs
            }
          }
        }
      }
      const missing =
        !existingFresh &&
        Object.keys(this.relay?.nodeTokens ?? {}).some((id) => !this.ordinary?.nodeTokens?.[id])
      // A reconnect can bring a refused ordinary grant forward while the short one is fresh.
      const retryOrdinary = refused !== undefined && !this.ordinary?.token
      const due = this.ordinaryDue ? relayRemaining(this.ordinaryDue, this.now()) : 0
      if (
        access &&
        this.options.ordinary &&
        !rejected &&
        !this.suspended &&
        performance.now() >= this.rateLimitedUntil &&
        (this.relay || failed) &&
        (due <= 0 || ((renew || missing || retryOrdinary) && !this.unsupported))
      ) {
        // Give a short grant to Remote Desktop without waiting for the ordinary exchange.
        this.prune(this.now())
        this.send(access.token)
        // A failed capability probe must not turn into a one-minute renewal loop.
        if (this.unsupported) {
          const now = this.now()
          this.ordinaryDue = relayDeadline(now + PROBE_INTERVAL, now)
        }
        try {
          const grant = await this.options.ordinary(access.token, isCurrent, invalidate)
          if (!isCurrent()) return
          if (this.suspended && grant) {
            await recovered()
            if (!isCurrent()) return
          }
          const now = this.now()
          this.ordinaryLimited = false
          this.rateLimitedUntil = 0
          this.rateLimitStreak = 0
          const extended = grant && (grant.validUntil ?? 0) > grant.expiresAt
          this.unsupported = !extended
          let wait = PROBE_INTERVAL
          const nodes = grant?.nodeTokens
          if (!extended && nodes && Object.keys(nodes).length && this.ordinary?.nodeTokens) {
            this.ordinary.nodeTokens = Object.fromEntries(
              Object.entries(this.ordinary.nodeTokens).filter(([id]) => Object.hasOwn(nodes, id)),
            )
          }
          if (grant && extended) {
            const fresh = timedRelay(grant, now)
            const tick = relayTick()
            const replay = this.refused.rejected('', grant.token)
            ordinaryFailed = replay
            if (replay && this.ordinary?.token) {
              fresh.token = this.ordinary.token
              fresh.deadline = this.ordinary.deadline
            }
            fresh.nodeTokens = ordinaryNodes(
              this.ordinary?.nodeTokens,
              fresh.nodeTokens ?? {},
              now,
              tick,
              (id, token) => this.refused.rejected(id, token),
            )
            this.ordinary = fresh
            const extendedNodes = Object.values(fresh.nodeTokens).filter(
              (entry) => (entry.validUntil ?? 0) > entry.expiresAt,
            )
            const remaining = Math.min(
              ...[fresh.deadline, ...extendedNodes].map((entry) =>
                relayValidRemaining(entry, now, tick),
              ),
            )
            wait =
              replay || remaining <= PROBE_INTERVAL
                ? RETRY_MS
                : Math.min(ORDINARY_REFRESH, remaining - PROBE_INTERVAL + 1)
          }
          this.ordinaryDue = relayDeadline(now + wait, now)
        } catch (error) {
          if (!isCurrent()) return
          rejected ||= signInEnded(error)
          ordinaryFailed = true
          const delay = rateLimitDelayMs(error, this.rateLimitStreak + 1)
          if (delay !== null) {
            this.ordinaryLimited = true
            this.rateLimitStreak++
            this.rateLimitedUntil = performance.now() + delay
          }
          const now = this.now()
          const probeWait =
            this.unsupported && this.ordinaryDue ? relayRemaining(this.ordinaryDue, now) : 0
          this.ordinaryDue = relayDeadline(now + Math.max(probeWait, delay ?? RETRY_MS), now)
        }
      }
      this.reading = null
      const retryRefused = this.pendingRefused ?? refused
      const reconnect = this.pendingReconnect
      this.pendingRefused = undefined
      this.pendingReconnect = false
      if (rejected) {
        if (!this.deniedAccess || this.access || this.suspended)
          this.deny(this.suspended ? this.refusedAccess : access?.token)
        return this.schedule(Math.max(RETRY_MS, this.rateLimitedUntil - performance.now()))
      }
      const now = this.now()
      if (this.suspended) return this.schedule(RETRY_MS)
      const changed = this.prune(now)
      if (!access) {
        // A temporary access failure leaves unexpired relay credentials usable.
        if (changed) this.send(this.access)
        this.schedule(RETRY_MS, retryRefused)
        if (reconnect && retryRefused !== undefined) this.reconnect()
        return
      }
      this.deniedAccess = undefined
      if (this.refusedAccess !== access.token) this.refusedAccess = undefined
      const refusedFallback = !this.relay?.token && this.refused.rejected('', access.token)
      if (refusedFallback) failed = true
      // A refused standalone access token was already withdrawn when the refusal arrived.
      if (!refusedFallback || this.access || this.relay || this.ordinary) this.send(access.token)
      const deadline = this.relay?.token ? this.relay.deadline : null
      const tick = relayTick()
      const remaining = deadline ? relayRemaining(deadline, now, tick) : Infinity
      const wait = Math.min(access.expiresAt - now, remaining - RELAY_TOKEN_RENEW_MS)
      const rateWait = this.rateLimitedUntil - performance.now()
      // A long relay cooldown must not delay the push gateway's access renewal.
      const baseRetryWait =
        rateWait > 0 ? Math.min(rateWait, Math.max(MIN_WAIT_MS, access.expiresAt - now)) : RETRY_MS
      const usable = deadline ? relayValidRemaining(deadline, now, tick) : Infinity
      const retryWait = Math.min(baseRetryWait, Math.max(1, usable))
      const ordinaryWait =
        !failed && this.relay && this.ordinaryDue
          ? Math.max(MIN_WAIT_MS, relayRemaining(this.ordinaryDue, now))
          : Infinity
      this.schedule(
        Math.min(ordinaryWait, failed ? retryWait : Math.max(MIN_WAIT_MS, wait)),
        failed || ordinaryFailed ? retryRefused : undefined,
      )
      if (reconnect && this.scheduledRefused !== undefined) this.reconnect()
    })()
    return this.reading
  }

  private send(access: string | null): void {
    if (this.suspended || (access && access === this.deniedAccess)) return
    const relay = this.relay
    // A refused access token still identifies the account for other nodes and push.
    const standalone =
      !this.ordinary && !relay?.token && !Object.keys(relay?.nodeTokens ?? {}).length
    if (access && this.refused.rejected('', access)) this.refusedAccess = access
    this.access = standalone && access === this.refusedAccess ? null : access
    if (!this.access) return this.options.send(null, null)
    const args: Parameters<RelayTokenOptions['send']> = [
      this.access,
      relay?.token ?? null,
      relay?.nodeTokens,
      relay?.token ? relay.deadline : undefined,
    ]
    if (this.ordinary) args.push(this.access === this.refusedAccess, this.ordinary)
    else if (this.access === this.refusedAccess) args.push(true)
    this.options.send(...args)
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
