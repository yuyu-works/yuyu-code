// The hosted web client's relay regions. The relays get a relay token once the main relay takes
// them, else the access token, which then goes to the main relay alone. The main relay's signed
// list gives the regions, of which a browser uses only those under the main relay's domain, since
// it cannot check a certificate by a pin. This browser's leg to each is timed while the page is in
// front, each host's regions are ranked by the whole path, and the day is counted for the round
// trip report, sent once it is over.

import { AccountApi, AccountServiceError, isRelaySignInError } from '@shared/account-api'
import { SPONSOR_NODES } from '@shared/yuyu/features'
import type {
  ClientRelayNodes,
  ClientRelayOfficialNode,
  ClientRelayOwnNode,
} from '@shared/remote/hosts'
import type { DataLaneRouteKind } from '@shared/remote/relay-pace'
import type { P2pFailureReason } from '@shared/remote/p2p'
import { effectiveRtt, failurePenalty } from '@shared/remote/paths'
import {
  MAX_REGIONS,
  RELAY_TOKENS_FEATURE,
  REGIONS_FEATURE,
  REPORTS_FEATURE,
  hostOwnRelays,
  nodeOfToken,
  parseAccountRelayGroups,
  parseRelayInfo,
  regionsPath,
  relayInfoPath,
  relayTokenGroups,
  reportsPath,
  trustedRelay,
  type HostRelay,
  type NodeToken,
  type NodeTokens,
  type RelayGroup,
  type RelayPolicy,
  type RelayRegion,
} from '@shared/remote/relay'
import type { RelayAttempt, RelayEndpoint } from '@shared/remote/relay-device'
import {
  REGIONS_CHANNEL_FEATURE,
  SPONSOR_HANDICAP_MS,
  parseRelayOwn,
  parseRelayPreference,
  parseRelayRegions,
  regionGroupOf,
  serializeRelayPreference,
  sortOfficialRelayNodes,
  type ListedRegion,
  type RelayOwnEntry,
  type RelayPreferMessage,
  type RelayPreference,
  type RelayRegionsMessage,
} from '@shared/remote/relay-regions'
import { parseRelayHistory, type RelayHistory } from '@shared/remote/relay-rest'
import { NodeBindings, ordinaryNodes } from '@shared/remote/relay-nodes'
import { RelayRefusals } from '@shared/remote/relay-refusals'
import {
  relayDeadline,
  relayRemaining,
  relayValidRemaining,
  timedNodeTokens,
  type RelayDeadline,
} from '@shared/remote/relay-time'
import type { Transport } from '@shared/remote/transport'
import { RelayStats, parseRelayStats } from '@shared/remote/relay-report'
import {
  DeviceRegions,
  RegionSource,
  RegionTimes,
  SponsorSource,
} from '@shared/remote/region-source'
import type { HostLink } from '@shared/remote/link'
import { HOSTED_STORE, run } from '../storage'
import type { HostedAccount } from './account'
import type { DialRegions } from './hosts'

/** A relay token is renewed once less than this is left of it. */
const RENEW_MS = 10 * 60_000
/** Minimum pause after a non-429 relay-token fetch failure before retrying. */
const EXCHANGE_RETRY_MS = 15_000
/** Maximum backoff after repeated 429 responses on `/api/v1/relay/token`. */
const EXCHANGE_MAX_BACKOFF_MS = 15 * 60_000
/** How long what the main relay offers is taken as read. */
const FEATURES_MS = 10 * 60_000
/** How often the regions are timed again when due and a report is looked for. */
const TICK_MS = 60 * 60_000
/** How often failed relay regions are re-probed while the page stays visible and signed in. */
const FAILED_PROBE_TICK_MS = 10 * 60_000
const TIMEOUT_MS = 15_000
const STATS = 'relay-stats'
export const RELAY_REST_STORAGE_KEY = 'yuyu.relayRest'
/** Maximum cold-start community domain regions included when ranked host regions are empty. */
const COLD_START_COMMUNITY_REGIONS = 3
/** localStorage key persisting the hosted web client's preferred relay node. */
export const RELAY_PREFERENCE_STORAGE_KEY = 'kettu.relayPreference'

interface HostedOwnRelayState {
  id?: string
  name?: string
  url: string
  hostRtt: number | null
}

const visible = (): boolean =>
  typeof document === 'undefined' || document.visibilityState === 'visible'

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function loadStoredPreference(storage: Pick<Storage, 'getItem'> | null): RelayPreference {
  try {
    return parseRelayPreference(storage?.getItem(RELAY_PREFERENCE_STORAGE_KEY))
  } catch {
    return { kind: 'automatic' }
  }
}

function saveStoredPreference(
  storage: Pick<Storage, 'setItem'> | null,
  pref: RelayPreference,
): void {
  try {
    storage?.setItem(RELAY_PREFERENCE_STORAGE_KEY, serializeRelayPreference(pref))
  } catch {
    // Private browsing or a full storage quota: the preference still applies for this session.
  }
}

export class HostedRelay {
  private readonly joined = new WeakMap<Transport, string>()

  relayFor(transport: Transport): string | undefined {
    return this.joined.get(transport)
  }

  readonly source: RegionSource
  readonly sponsors: SponsorSource | null
  readonly times: RegionTimes
  readonly devices: DeviceRegions
  private stats: RelayStats | null = null
  private features: string[] | null = null
  private featuresAt = -Infinity
  private relay: (RelayDeadline & { token: string; relayGroups?: RelayGroup[] }) | null = null
  private nodes: NodeTokens | undefined
  private readonly bindings = new NodeBindings()
  private readonly refusals = new RelayRefusals()
  private needsRenewal = false
  private relayAccountId: string | null | undefined = undefined
  private poolAccountId: string | null | undefined = undefined
  private relayOnly = false
  private firstDirectory: Promise<void> | null = null
  private login = new AbortController()
  private relayEpoch = 0
  private exchanging: Promise<string | null> | null = null
  private exchangeRetryAt = 0
  private exchangeRateLimitStreak = 0
  private readonly api: AccountApi
  private readonly links = new Map<string, HostLink>()
  private readonly ownRelays = new Map<string, HostedOwnRelayState[]>()
  private readonly hostPolicies = new Map<string, RelayPolicy>()
  private readonly hostGroups = new Map<string, RelayGroup[]>()
  private readonly listeners = new Set<() => void>()
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null
  private sentPrefer = ''

  constructor(
    private readonly account: HostedAccount,
    private readonly main: string,
    accountUrl: string,
    keys: Readonly<Record<string, string>>,
    storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage(),
  ) {
    this.storage = storage
    this.poolAccountId = account.accountId
    this.api = new AccountApi(accountUrl, (url, init) => fetch(url, init))
    this.sponsors = SPONSOR_NODES ? new SponsorSource({ main, keys }) : null
    this.source = new RegionSource({
      ...(this.sponsors ? { sponsors: this.sponsors } : {}),
      main,
      keys,
      // The main relay alone hears who asks, to order the list for the account's plan.
      fetchList: async (url, etag) => {
        const accountId = this.account.accountId
        const epoch = this.relayEpoch
        const relayToken = url === `${this.main}${regionsPath()}` ? this.cachedRelayToken() : null
        const headers: Record<string, string> = {}
        if (relayToken) headers.authorization = `Bearer ${relayToken}`
        if (etag) headers['if-none-match'] = etag
        const response = await fetch(url, {
          cache: relayToken ? 'no-store' : 'no-cache',
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }).catch((error: unknown) => {
          if (relayToken) throw new Error('Could not read relay regions')
          throw error
        })
        if (response.status === 401 && relayToken && epoch === this.relayEpoch)
          this.refused(this.main, relayToken)
        return {
          status: response.status,
          etag: response.headers.get('etag'),
          body: await response.json().catch(() => null),
          personalized: () =>
            relayToken !== null &&
            relayToken === this.cachedRelayToken() &&
            accountId === this.account.accountId,
        }
      },
      changed: () => {
        this.bindNodes()
        void this.times.measure(this.measurableOfficialRegions(), true)
        this.timesChanged()
        this.notify()
      },
      log: (level, message) => console[level](message),
    })
    this.account.onRelayInvalidated?.(() => {
      const id = this.account.accountId
      this.resetAccountRelay(id, id !== null && id === this.poolAccountId)
    })
    this.account.onChanged?.((status) => {
      const nextAccountId = status.state === 'signed-in' ? status.account.id : null
      if (status.state === 'signed-out' || nextAccountId !== this.poolAccountId) {
        this.resetAccountRelay(nextAccountId)
      }
    })
    let history: RelayHistory = {}
    let writable = true
    try {
      const raw = this.storage?.getItem(RELAY_REST_STORAGE_KEY)
      if (raw) {
        const saved = JSON.parse(raw) as { version?: number } | null
        writable = (saved?.version ?? 1) <= 1
        history = parseRelayHistory(saved, Date.now())
      }
    } catch {
      // A blocked store or unreadable cache leaves all nodes available.
    }
    this.times = new RegionTimes({
      ping: async (_region, url, reachabilityOnly) => {
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
        if (!reachabilityOnly && !response.ok) throw new Error(`it answered ${response.status}`)
      },
      active: visible,
      measured: (region, rtt) => {
        if (!this.isOfficialRegion(region)) return
        if (rtt !== null) this.stats?.sample(region.id, rtt)
      },
      changed: () => {
        this.timesChanged()
        this.notify()
      },
    })
    this.devices = new DeviceRegions({
      source: this.source,
      times: this.times,
      pinned: false,
      history,
      saveHistory: (next) => {
        if (!writable) return
        try {
          this.storage?.setItem(RELAY_REST_STORAGE_KEY, JSON.stringify(next))
        } catch {
          // Keep using the in-memory history when storage is unavailable.
        }
      },
      restChanged: () => this.timesChanged(),
      preference: loadStoredPreference(this.storage),
    })
  }

  /** Reads what the main relay offers and its list, and keeps timing and counting the day. */
  async start(): Promise<void> {
    const kept = await run('readonly', (store) => store.get(STATS), HOSTED_STORE).catch(() => null)
    this.stats = new RelayStats({
      state: parseRelayStats(kept),
      save: (state) => void run('readwrite', (store) => store.put(state, STATS), HOSTED_STORE),
    })
    await this.readFeatures()
    if (this.features?.includes(RELAY_TOKENS_FEATURE)) await this.token()
    if (this.features?.includes(REGIONS_FEATURE)) this.startDirectory()
    setInterval(() => {
      void this.readFeatures()
      void this.times.measure(this.measurableTargets())
      void this.report()
    }, TICK_MS)
    setInterval(() => {
      if (!visible() || !this.account.accountId) return
      const failed = this.measurableTargets().filter((region) => this.times.failed(region))
      if (failed.length > 0) void this.times.measure(failed)
    }, FAILED_PROBE_TICK_MS)
    if (typeof window !== 'undefined') {
      let changed = false
      const networkChanged = (): void => {
        if (visible()) this.devices.resumeRetries(true)
        else changed = true
      }
      window.addEventListener('online', networkChanged)
      const connection = (navigator as Navigator & { connection?: EventTarget }).connection
      connection?.addEventListener('change', networkChanged)
      document.addEventListener('visibilitychange', () => {
        if (!visible()) return this.devices.pauseRetries()
        this.devices.resumeRetries(changed)
        changed = false
        void this.times.measure(this.measurableTargets())
      })
    }
    if (visible()) this.devices.resumeRetries()
    setTimeout(() => void this.report(), 60_000)
  }

  private startDirectory(): Promise<void> {
    this.source.start()
    return (this.firstDirectory ??= this.source.refresh())
  }

  /** Current client-side relay preference. */
  preference(): RelayPreference {
    return this.devices.getPreference()
  }

  /** Updates and persists the relay preference, pushing `relay.prefer` immediately. */
  setPreference(next: RelayPreference | string): void {
    const parsed = typeof next === 'string' ? parseRelayPreference(next) : next
    saveStoredPreference(this.storage, parsed)
    const changed = this.devices.setPreference(parsed)
    if (!changed) return
    const prefer = this.preferMessage()
    this.sentPrefer = prefer ? `${prefer.regions.join()} ${prefer.list.payload}` : ''
    for (const link of this.links.values()) this.sendPreference(link)
    this.notify()
  }

  /** Re-probes latency across all usable official regions and known non-pinned own relays. */
  async refreshSpeeds(): Promise<void> {
    if (this.features === null) await this.readFeatures()
    if (this.features?.includes(RELAY_TOKENS_FEATURE) && !this.cachedRelayToken()) {
      await this.token()
    }
    if (this.features?.includes(REGIONS_FEATURE) || this.source.list !== null) {
      if (this.firstDirectory) await this.source.refresh()
      else await this.startDirectory()
    }
    const targets = this.measurableTargets()
    const toProbe = targets.length > 0 ? targets : [{ id: 'main', url: this.main }]
    await this.times.measure(toProbe, true)
    this.notify()
  }

  /** Subscribes to preference, own-relay, list, or RTT updates. */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Client-side relay selection snapshot for Settings › Hosts in hosted web sessions. */
  snapshot(currentRelayUrl?: string | null): ClientRelayNodes {
    const official: ClientRelayOfficialNode[] = []
    const list = this.source.list
    const listedMain = list?.regions.find((region) => region.url === this.main)
    official.push({
      id: listedMain?.id ?? 'main',
      url: this.main,
      ...(listedMain?.name !== undefined ? { name: listedMain.name } : {}),
      ...(listedMain?.names ? { names: listedMain.names } : {}),
      ...(listedMain?.group ? { group: listedMain.group } : {}),
      rtt: this.times.rtt({ url: this.main }),
      inUse: currentRelayUrl === this.main,
    })
    for (const region of list?.regions ?? []) {
      if (region.state !== 'active' || region.pin || region.url === this.main) continue
      if (official.some((item) => item.url === region.url || item.id === region.id)) continue
      official.push({
        id: region.id,
        url: region.url,
        name: region.name,
        ...(region.names ? { names: region.names } : {}),
        ...(region.group ? { group: region.group } : {}),
        rtt: this.times.rtt(region),
        inUse: currentRelayUrl === region.url,
      })
    }
    const own: ClientRelayOwnNode[] = []
    const seenOwn = new Set<string>()
    for (const entries of this.ownRelays.values()) {
      for (const entry of entries) {
        if (seenOwn.has(entry.url)) continue
        seenOwn.add(entry.url)
        own.push({
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          origin: entry.url,
          rtt: this.times.rtt({ url: entry.url }),
          inUse: currentRelayUrl === entry.url,
        })
      }
    }
    return {
      preference: serializeRelayPreference(this.preference()),
      official: sortOfficialRelayNodes(official),
      own,
    }
  }

  /**
   * Key of the manually selected `LinkRoute` (`relay <url>`) for `hostId`, or null in automatic
   * mode or when the preferred node is not offered for this host.
   */
  preferredRouteKey(hostId: string, named: string[]): string | null {
    const pref = this.preference()
    if (pref.kind === 'automatic') return null
    if (pref.kind === 'own') {
      const owns = this.ownRelays.get(hostId) ?? []
      const matched = owns.find((entry) => entry.url === pref.origin)
      return matched ? `relay ${matched.url}` : null
    }
    const targetUrl = this.officialUrlForId(pref.id, hostId)
    if (!targetUrl) return null
    const all = this.endpoints(hostId, named)
    return all.some((endpoint) => endpoint.url === targetUrl && endpoint.token !== null)
      ? `relay ${targetUrl}`
      : null
  }

  /** Pro routing pool for a verified sponsor node from this account's signed view. */
  proPool(url: string): ListedRegion['proPool'] {
    return this.sponsors?.proPool(url)
  }

  /** Whether `url` is a verified sponsor node. */
  isSponsor(url: string): boolean {
    return this.source.regionByUrl(url)?.operator === 'sponsor'
  }

  private resetAccountRelay(nextAccountId: string | null | undefined, keepRefusals = false): void {
    // yuyu: a late exchange must not affect a new sign-in, even to the same account.
    this.login.abort()
    this.login = new AbortController()
    this.relayEpoch++
    this.exchanging = null
    if (!nextAccountId || nextAccountId !== this.poolAccountId) {
      this.exchangeRetryAt = 0
      this.exchangeRateLimitStreak = 0
    }
    this.poolAccountId = nextAccountId
    this.relay = null
    this.nodes = undefined
    this.bindings.update({}, [])
    if (!keepRefusals) this.refusals.clear()
    this.needsRenewal = false
    this.relayAccountId = undefined
    this.relayOnly = false
    if (this.sponsors) {
      const hadPool = this.sponsors.list?.regions.some((region) => region.proPool !== undefined)
      this.sponsors.clearPoolPreference()
      this.sponsors.needsPoolRefresh = true
      if (hadPool) this.notify()
    }
  }

  private usable(grant: RelayDeadline | NodeToken): boolean {
    const left = relayValidRemaining(grant)
    const legacy = (grant.validUntil ?? 0) <= grant.expiresAt
    return left > 0 && !(legacy && this.exchangeRetryAt > 0 && left < 30_000)
  }

  private cachedRelayToken(): string | null {
    if (this.relay && !this.usable(this.relay)) this.relay = null
    return this.relayOnly ? (this.relay?.token ?? null) : null
  }

  private bindNodes(): void {
    this.bindings.update(this.nodes ?? {}, [
      ...(this.source.list?.regions ?? []),
      ...(this.sponsors?.list?.regions ?? []),
    ])
  }

  private nodeToken(url: string): string | null {
    if (!this.nodes || !this.relayOnly) return null
    const region = this.source.regionByUrl(url)
    if (!region || region.pin || region.state !== 'active') return null
    const node = this.nodes[region.id]
    return node && this.usable(node) && this.bindings.accept(region, node) ? node.token : null
  }

  private lateNodes(named: string[], current: () => boolean) {
    if (
      !this.relayOnly ||
      !this.nodes ||
      this.relay?.validUntil !== undefined ||
      this.source.list ||
      !this.features?.includes(REGIONS_FEATURE)
    )
      return null
    const missing = named.filter(
      (url) => url !== this.main && this.isOfficialUrl(url) && !this.source.regionByUrl(url),
    )
    if (!missing.length) return null

    // Links carry origins, grants carry IDs. Only the signed list can match them.
    const ids = new Set<string>()
    for (const [id, node] of Object.entries(this.nodes)) {
      if (!node.retained && node.validUntil === undefined && this.usable(node)) ids.add(id)
    }
    if (!ids.size) return null
    return {
      ready: this.startDirectory(),
      tokenFor: (url: string) => {
        if (!current() || !missing.includes(url)) return null
        const region = this.source.list?.regions.find((entry) => entry.url === url)
        if (!region || !ids.has(region.id) || region.pin || region.state !== 'active') return null
        if (this.source.regionByUrl(url)?.id !== region.id) return null
        return this.nodeToken(url)
      },
    }
  }

  /** A delayed socket must never send the previous login or a grant for another region. */
  credentials(read: () => string | null) {
    const epoch = this.relayEpoch
    const access = () => {
      const token = read()
      return token && !this.refusals.rejected('', token) && this.account.hasAccess?.(token)
        ? token
        : null
    }
    const current = () => epoch === this.relayEpoch && this.account.accountId === this.poolAccountId
    return {
      current,
      login: this.login.signal,
      directory: (named: string[]) => (current() ? this.lateNodes(named, current) : null),
      renewal: () => (current() ? this.exchanging : null),
      peer: (url: string) => {
        const region = this.source.regionByUrl(url)
        return { login: this.relayEpoch, id: region?.id, pin: region?.pin ?? undefined }
      },
      tokenFor: (url: string) => {
        if (!current()) return null
        if (url === this.main) return this.cachedRelayToken() ?? access()
        if (this.relayOnly && this.nodes !== undefined) return this.nodeToken(url)
        if (!this.isOfficialUrl(url)) return null
        if (this.relayOnly) return this.cachedRelayToken()
        return this.allowed([url]).length ? access() : null
      },
      refused: (url: string, sent?: string) => {
        if (current() && sent) this.refused(url, sent)
      },
    }
  }

  refused(url: string, token: string): void {
    const id = url !== this.main ? nodeOfToken(token) : null
    if (id) {
      this.refusals.add(id, token)
      if (this.nodes?.[id]?.token !== token) return
      const nodes = { ...this.nodes }
      delete nodes[id]
      this.nodes = nodes
    } else if (token === this.relay?.token) {
      this.refusals.add('', token)
      this.relay = null
    } else {
      this.refusals.add('', token)
      this.account.refuseAccess?.(token)
      return
    }
    this.needsRenewal = true
    this.relayOnly = Boolean(this.relay || Object.keys(this.nodes ?? {}).length)
  }

  /** What the relays get: the relay token once the main relay takes them, else the access token. */
  async token(): Promise<string | null> {
    const accountId = this.account.accountId
    if (accountId !== this.poolAccountId || (this.relay && this.relayAccountId !== accountId)) {
      this.resetAccountRelay(accountId)
    }
    const cached = this.cachedRelayToken()
    const extended = this.hasExtendedGrant()
    if (extended && !this.due()) return cached
    if (!this.exchanging) {
      const pending = this.renew(accountId).finally(() => {
        if (this.exchanging === pending) this.exchanging = null
      })
      this.exchanging = pending
    }
    if (!extended) return this.exchanging
    // A slow access refresh, feature probe or exchange must not hold up the socket.
    void this.exchanging.catch(() => {})
    return cached
  }

  private hasExtendedGrant(): boolean {
    if (!this.relayOnly) return false
    if (
      this.relay &&
      (this.relay.validUntil ?? 0) > this.relay.expiresAt &&
      relayValidRemaining(this.relay) > 0
    )
      return true
    return Object.values(this.nodes ?? {}).some(
      (node) => (node.validUntil ?? 0) > node.expiresAt && relayValidRemaining(node) > 0,
    )
  }

  private due(): boolean {
    return (
      performance.now() >= this.exchangeRetryAt &&
      (!this.relay || this.needsRenewal || relayRemaining(this.relay) < RENEW_MS)
    )
  }

  private async renew(accountId: string | null | undefined): Promise<string | null> {
    const epoch = this.relayEpoch
    const current = () => this.relayEpoch === epoch && this.account.accountId === accountId
    const access = await this.account.accessToken()
    if (!current()) return null
    if (!access || this.refusals.rejected('', access)) {
      if (accountId === null || !this.hasExtendedGrant())
        this.resetAccountRelay(accountId, accountId !== null)
      return this.cachedRelayToken()
    }
    await this.readFeatures()
    if (!current()) return null
    if (!this.features?.includes(RELAY_TOKENS_FEATURE)) {
      this.relayOnly = false
      return access
    }
    const hadRelay = this.relay !== null
    if (this.due()) {
      try {
        const fetched = await this.api.relayToken(access)
        if (!current()) return null
        const now = Date.now()
        const tick = performance.now()
        const replay = this.refusals.rejected('', fetched.token)
        if (!replay) {
          this.relay = {
            token: fetched.token,
            relayGroups: fetched.relayGroups,
            ...relayDeadline(fetched.expiresAt, now, fetched.validUntil, tick),
          }
        }
        // Only legacy grants without a node map can be used on other trusted domains.
        const nodes = timedNodeTokens(fetched.nodeTokens ?? {}, now, tick)
        this.nodes =
          fetched.nodeTokens === undefined && fetched.validUntil === undefined
            ? undefined
            : ordinaryNodes(this.nodes, nodes, now, tick, (id, token) =>
                this.refusals.rejected(id, token),
              )
        this.needsRenewal = replay || !this.relay
        if (this.nodes && this.refusals.size) {
          const entries = Object.entries(this.nodes)
          const usable = entries.filter(([id, node]) => !this.refusals.rejected(id, node.token))
          if (usable.length !== entries.length) this.needsRenewal = true
          this.nodes = Object.fromEntries(usable)
        }
        this.bindNodes()
        this.relayAccountId = accountId
        this.poolAccountId = accountId
        this.exchangeRetryAt = this.needsRenewal ? tick + EXCHANGE_RETRY_MS : 0
        this.exchangeRateLimitStreak = 0
        if (!hadRelay && this.sponsors) this.sponsors.needsPoolRefresh = true
        const groups =
          parseAccountRelayGroups(fetched.relayGroups) ?? relayTokenGroups(fetched.token)
        if (!replay && groups) {
          await this.account.updateRelayGroups?.(groups).catch(() => undefined)
        }
      } catch (error) {
        if (!current()) return null
        const failNow = performance.now()
        if (isRelaySignInError(error)) {
          if (this.account.replacedAccess?.(access)) {
            this.needsRenewal = true
            return this.cachedRelayToken()
          }
          this.resetAccountRelay(accountId, true)
          this.account.refuseAccess?.(access)
          this.exchangeRetryAt = failNow + EXCHANGE_RETRY_MS
          return null
        }
        if (
          error instanceof AccountServiceError &&
          (error.status === 429 || error.code === 'rate_limited' || error.retryAfter !== null)
        ) {
          this.exchangeRateLimitStreak++
          const backoff = Math.min(
            EXCHANGE_MAX_BACKOFF_MS,
            60_000 * 2 ** Math.min(this.exchangeRateLimitStreak - 1, 4),
          )
          const retryAfterMs = error.retryAfter !== null ? Math.ceil(error.retryAfter * 1000) : 0
          this.exchangeRetryAt = failNow + Math.max(backoff, retryAfterMs)
        } else {
          this.exchangeRetryAt = failNow + EXCHANGE_RETRY_MS
        }
      }
    }
    if (!current()) return null
    this.cachedRelayToken()
    this.relayOnly = Boolean(this.relay || Object.keys(this.nodes ?? {}).length)
    return this.relay?.token ?? access
  }

  /**
   * The relays the token last given may go to: any with a relay token, or while the main relay
   * takes none; the main relay alone with the access token once it does, or before it said.
   */
  allowed(urls: string[]): string[] {
    if (this.relayOnly && this.nodes !== undefined) {
      return urls.filter((url) => url === this.main || this.nodeToken(url) !== null)
    }
    if (this.relayOnly) return urls
    if (this.features !== null && !this.features.includes(RELAY_TOKENS_FEATURE)) return urls
    return urls.filter((url) => url === this.main)
  }

  /** Cloud relay groups the current relay token is entitled to, or null when unavailable/unknown. */
  entitledGroups(): RelayGroup[] | null {
    if (!this.relayOnly || !this.relay) return null
    const status = this.account.status?.()
    return (
      parseAccountRelayGroups(this.relay.relayGroups) ??
      relayTokenGroups(this.relay.token) ??
      (status?.state === 'signed-in' ? parseAccountRelayGroups(status.relayGroups) : undefined) ??
      null
    )
  }

  /**
   * Returns the verified signed region list, triggering and awaiting an initial load when the
   * main relay advertises `regions` and the list has not loaded yet.
   */
  async ensureRegions(signal?: AbortSignal): Promise<readonly ListedRegion[] | null> {
    if (signal?.aborted) return null
    const current = (): readonly ListedRegion[] | null => this.source.list?.regions ?? null
    const existing = current()
    if (existing) return existing
    if (this.features === null) await this.readFeatures()
    if (signal?.aborted) return null
    if (!this.features?.includes(REGIONS_FEATURE)) return current()
    this.source.start()
    const refresh = this.source.refresh()
    if (!signal) {
      await refresh
    } else {
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve()
        const onAbort = (): void => resolve()
        signal.addEventListener('abort', onAbort, { once: true })
        void refresh.finally(() => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        })
      })
    }
    if (signal?.aborted) return null
    return current()
  }

  /**
   * Returns a `DialRegions` view scoped to a v5 pairing payload's cloud `groups` / `policy`
   * without mutating attached host state before pairing finishes.
   */
  pairingRegions(relay: Pick<HostRelay, 'groups' | 'policy'>): DialRegions {
    if (relay.groups === undefined && relay.policy === undefined) return this
    const overrides = {
      ...(relay.groups !== undefined ? { groups: relay.groups } : {}),
      ...(relay.policy !== undefined ? { policy: relay.policy } : {}),
    }
    return {
      credentials: (token) => this.credentials(token),
      endpoints: (hostId, named) => this.endpoints(hostId, named, overrides),
      dialed: (url, outcome) => this.dialed(url, outcome),
      track: (url, transport) => this.track(url, transport),
      drained: (url, leave) => this.drained(url, leave),
    }
  }

  /** A host's regions to try, honoring manual preference, host priority policy, and stability score. */
  endpoints(
    hostId: string,
    named: string[],
    overrides?: { groups?: readonly RelayGroup[]; policy?: RelayPolicy },
  ): RelayEndpoint[] {
    const attachedGroups = this.hostGroups.get(hostId)
    let activeGroups: readonly RelayGroup[] | undefined =
      attachedGroups !== undefined && overrides?.groups !== undefined
        ? attachedGroups.filter((group) => overrides.groups!.includes(group))
        : (overrides?.groups ?? attachedGroups)
    const entitled = this.entitledGroups()
    if (entitled !== null) {
      activeGroups =
        activeGroups === undefined
          ? entitled
          : activeGroups.filter((group) => entitled.includes(group))
    }
    const cloudPermitted = activeGroups === undefined || activeGroups.length > 0
    const groupPermitted = (
      url: string,
      id?: string,
      group?: RelayGroup,
      allowUnknownNamed = false,
    ): boolean => {
      if (!activeGroups) return true
      if (activeGroups.length === 0) return false
      if (url === this.main || id === 'main') return activeGroups.includes('community')
      const listed = group === undefined ? this.source.regionByUrl(url) : null
      if (
        allowUnknownNamed &&
        group === undefined &&
        id === undefined &&
        listed === null &&
        trustedRelay(url, this.main)
      ) {
        return activeGroups.length > 0
      }
      const resolvedGroup =
        group !== undefined || id !== undefined
          ? regionGroupOf({ id: id ?? listed?.id ?? '', group: group ?? listed?.group })
          : listed
            ? regionGroupOf(listed)
            : 'community'
      return activeGroups.includes(resolvedGroup === 'official' ? 'official' : 'community')
    }
    const poolOf = (url: string): ListedRegion['proPool'] => this.proPool(url)
    const isSponsorUrl = (url: string, operator?: 'sponsor'): boolean =>
      operator === 'sponsor' || this.isSponsor(url)
    const scoreOf = (
      url: string,
      rtt: number | null,
      penalty: number,
      failPenalty: number,
      operator?: 'sponsor',
    ): number | null => {
      if (rtt === null) return null
      const handicap =
        isSponsorUrl(url, operator) && poolOf(url) !== 'premium' ? SPONSOR_HANDICAP_MS : 0
      return effectiveRtt(rtt + handicap) + penalty + failPenalty
    }
    const endpointOf = (url: string, operator?: 'sponsor'): RelayEndpoint => {
      const sponsor = isSponsorUrl(url, operator) && poolOf(url) !== 'premium'
      return sponsor ? { url, sponsor: true } : { url }
    }
    const pref = this.preference()
    const manual = pref.kind === 'official' ? this.officialUrlForId(pref.id, hostId) : null
    const ranked =
      this.relayOnly && cloudPermitted
        ? (this.devices.ranked(hostId) ?? []).filter((region) =>
            groupPermitted(region.url, region.id, region.group),
          )
        : []
    let official: {
      endpoint: RelayEndpoint
      slot: RelayGroup
      tier: number
      score: number | null
      unknownPenalty: number
      order: number
    }[] = ranked.map(({ url, id, group, operator, rtt, penaltyMs }, order) => {
      const penalty = penaltyMs ?? this.devices.regionPenalty(url)
      const failPenalty = failurePenalty(this.devices.recentFailureCount(url))
      const slotGroup: RelayGroup =
        regionGroupOf({ id, group }) === 'official' ? 'official' : 'community'
      return {
        endpoint: endpointOf(url, operator),
        slot: slotGroup,
        tier: this.devices.isDrained(url) ? 2 : this.devices.isCoolingDown(url) ? 1 : 0,
        score: scoreOf(url, rtt, penalty, failPenalty, operator),
        unknownPenalty: penalty + failPenalty,
        order,
      }
    })
    if (this.relayOnly && ranked.length === 0 && cloudPermitted && this.source.list) {
      let officialCount = 0
      let communityCount = 0
      const candidates = this.source.list.regions
        .filter(
          (region) =>
            region.state === 'active' &&
            !region.pin &&
            region.url !== this.main &&
            trustedRelay(region.url, this.main) &&
            (this.nodes === undefined || this.nodeToken(region.url) !== null) &&
            groupPermitted(region.url, region.id, region.group),
        )
        .map((region, idx) => {
          const rtt = this.times.rtt(region)
          const failPenalty = failurePenalty(this.devices.recentFailureCount(region.url))
          const slotGroup: RelayGroup =
            regionGroupOf(region) === 'official' ? 'official' : 'community'
          return {
            region,
            slot: slotGroup,
            tier: this.devices.isDrained(region.url)
              ? 2
              : this.devices.isCoolingDown(region.url)
                ? 1
                : 0,
            score: scoreOf(region.url, rtt, region.penaltyMs, failPenalty, region.operator),
            unknownPenalty: region.penaltyMs + failPenalty,
            order: idx,
          }
        })
      candidates.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier
        if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score
        if (a.score === null && b.score !== null) return 1
        if (a.score !== null && b.score === null) return -1
        if (a.unknownPenalty !== b.unknownPenalty) return a.unknownPenalty - b.unknownPenalty
        return a.order - b.order
      })
      for (const candidate of this.devices.available(candidates, (c) => c.region.url, manual)) {
        if (official.some((entry) => entry.endpoint.url === candidate.region.url)) continue
        if (candidate.slot === 'official') {
          if (officialCount >= MAX_REGIONS) continue
          officialCount++
        } else {
          if (communityCount >= COLD_START_COMMUNITY_REGIONS) continue
          communityCount++
        }
        official.push({
          endpoint: endpointOf(candidate.region.url, candidate.region.operator),
          slot: candidate.slot,
          tier: candidate.tier,
          score: candidate.score,
          unknownPenalty: candidate.unknownPenalty,
          order: official.length,
        })
      }
    }
    if (cloudPermitted) {
      for (const url of this.allowed(named)) {
        if (!groupPermitted(url, undefined, undefined, true)) continue
        if (official.some((entry) => entry.endpoint.url === url)) continue
        const penalty = this.devices.regionPenalty(url)
        const failPenalty = failurePenalty(this.devices.recentFailureCount(url))
        const listed = this.source.regionByUrl(url)
        const rtt = url !== this.main ? this.times.rtt({ url }) : null
        const slotGroup: RelayGroup =
          listed && regionGroupOf(listed) === 'official' ? 'official' : 'community'
        official.push({
          endpoint: endpointOf(url, listed?.operator),
          slot: slotGroup,
          tier: this.devices.isDrained(url) ? 2 : this.devices.isCoolingDown(url) ? 1 : 0,
          score: scoreOf(url, rtt, penalty, failPenalty, listed?.operator),
          unknownPenalty: penalty + failPenalty,
          order: official.length,
        })
      }
    }
    const compare = (
      a: {
        tier: number
        score: number | null
        unknownPenalty: number
        order: number
      },
      b: {
        tier: number
        score: number | null
        unknownPenalty: number
        order: number
      },
    ): number => {
      if (a.tier !== b.tier) return a.tier - b.tier
      if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score
      if (a.score === null && b.score !== null) return 1
      if (a.score !== null && b.score === null) return -1
      if (a.unknownPenalty !== b.unknownPenalty) return a.unknownPenalty - b.unknownPenalty
      return a.order - b.order
    }
    if (this.relayOnly && this.nodes !== undefined) {
      official = official.filter(({ endpoint }) => {
        if (endpoint.url === this.main) return true
        const token = this.nodeToken(endpoint.url)
        if (!token) return false
        endpoint.token = token
        endpoint.node = true
        return true
      })
    }
    official = this.devices.available(official, (entry) => entry.endpoint.url, manual)
    official.sort(compare)

    const owns = this.ownRelays.get(hostId) ?? []
    // Browser own-relay endpoints strictly carry `token: null` so Kettu tokens are never leaked.
    const ownEntries = owns.map((own, idx) => {
      const deviceOwnRtt = this.times.rtt({ url: own.url })
      const ownTotalRtt =
        deviceOwnRtt !== null && own.hostRtt !== null ? deviceOwnRtt + own.hostRtt : null
      return {
        endpoint: { url: own.url, token: null } as RelayEndpoint,
        slot: `own:${own.url}`,
        tier: 0,
        score: ownTotalRtt !== null ? effectiveRtt(ownTotalRtt) : null,
        unknownPenalty: 0,
        order: official.length + idx,
      }
    })

    if (pref.kind === 'own') {
      const preferredOwn = ownEntries.find((entry) => entry.endpoint.url === pref.origin)
      if (preferredOwn) {
        const restOwns = ownEntries
          .filter((entry) => entry.endpoint.url !== pref.origin)
          .map((entry) => entry.endpoint)
        return [preferredOwn.endpoint, ...official.map((entry) => entry.endpoint), ...restOwns]
      }
    }
    if (pref.kind === 'official') {
      const targetUrl = manual
      const orderedOfficial = official.map((entry) => entry.endpoint)
      if (targetUrl) {
        const index = official.findIndex(
          (entry) => entry.endpoint.url === targetUrl && entry.tier === 0,
        )
        if (index > 0) {
          const chosen = orderedOfficial[index]!
          orderedOfficial.splice(index, 1)
          orderedOfficial.unshift(chosen)
        }
      }
      return [...orderedOfficial, ...ownEntries.map((entry) => entry.endpoint)]
    }

    const policy = this.hostPolicies.get(hostId) ?? overrides?.policy
    if (policy?.mode === 'priority' && policy.order.length > 0) {
      const slotRank = new Map(policy.order.map((slot, idx) => [slot, idx]))
      const fallbackRank = policy.order.length
      const combined = [...official, ...ownEntries].map((entry) => ({
        ...entry,
        policyRank: slotRank.get(entry.slot) ?? fallbackRank,
      }))
      combined.sort((a, b) => {
        if (a.policyRank !== b.policyRank) return a.policyRank - b.policyRank
        return compare(a, b)
      })
      return combined.map((entry) => entry.endpoint)
    }

    if (ownEntries.length === 0) return official.map((entry) => entry.endpoint)
    const combined = [...official, ...ownEntries].sort(compare)
    return combined.map((entry) => entry.endpoint)
  }

  routeKind(hostId: string, url: string): DataLaneRouteKind {
    if (url === this.main) return 'main-relay'
    if (this.ownRelays.get(hostId)?.some((own) => own.url === url)) return 'own-relay'
    const region =
      this.source.regionByUrl(url) ??
      this.devices.ranked(hostId)?.find((entry) => entry.url === url)
    const group = region ? regionGroupOf(region) : 'community'
    return group === 'main'
      ? 'main-relay'
      : group === 'official'
        ? 'official-relay'
        : 'community-relay'
  }

  /** Server-reported load penalty in ms for a cloud region URL, or 0. */
  regionPenalty(url: string): number {
    return this.isOfficialUrl(url) || this.isSponsor(url) ? this.devices.regionPenalty(url) : 0
  }

  track(url: string, transport: Transport): void {
    this.joined.set(transport, url)
    if (this.isOfficialUrl(url) || this.isSponsor(url)) this.devices.track(url, transport)
  }

  /** Records a connection drop or dial failure on a cloud relay and updates preferences if needed. */
  failed(url: string, kind: 'dropped' | 'unreachable' = 'dropped'): void {
    if (!this.isOfficialUrl(url) && !this.isSponsor(url)) return
    this.devices.recordFailure(url, kind)
    this.timesChanged()
  }

  /** The link to a host: hears its regions and own relays, and tells it this browser's preference. */
  attach(link: HostLink, host: HostRelay): void {
    this.links.set(host.id, link)
    if (host.policy) this.hostPolicies.set(host.id, host.policy)
    if (host.groups) this.hostGroups.set(host.id, [...host.groups])
    const initialOwns: HostedOwnRelayState[] = hostOwnRelays(host, this.main)
      .filter((entry) => !entry.pin && !trustedRelay(entry.url, this.main))
      .map((entry) => ({
        ...(entry.id ? { id: entry.id } : {}),
        ...(entry.name ? { name: entry.name } : {}),
        url: entry.url,
        hostRtt: null,
      }))
    if (initialOwns.length > 0) {
      this.ownRelays.set(host.id, initialOwns)
      void this.times.measure(initialOwns.map((entry) => ({ id: 'own', url: entry.url })))
      this.notify()
    }
    // The link hands on what followed the welcome before it says it is connected; the host sends
    // its regions right after the welcome, so they wait for it.
    let early: RelayRegionsMessage | null = null
    link.onMessage((message) => {
      if (message.type === 'relay.own') {
        const parsed = parseRelayOwn(message, this.main)
        if (!parsed) return
        this.applyOwnRelays(
          host.id,
          parsed.owns ?? (parsed.own ? [parsed.own] : []),
          parsed.groups,
          parsed.policy,
        )
        return
      }
      if (message.type !== 'relay.regions') return
      const parsed = parseRelayRegions(message)
      if (!parsed) return
      if (link.state.kind !== 'connected') early = parsed
      else if (this.offered(link)) this.regionsOf(host.id, parsed)
    })
    link.onState((state) => {
      if (state.kind !== 'connected') return
      if (early && this.offered(link)) this.regionsOf(host.id, early)
      early = null
      this.sendPreference(link)
    })
  }

  private applyOwnRelays(
    hostId: string,
    owns: readonly RelayOwnEntry[],
    groups?: readonly RelayGroup[],
    policy?: RelayPolicy,
  ): void {
    let changed = false
    if (groups !== undefined) {
      const prev = this.hostGroups.get(hostId)
      if (JSON.stringify(prev) !== JSON.stringify(groups)) {
        this.hostGroups.set(hostId, [...groups])
        changed = true
      }
    }
    if (policy !== undefined) {
      const prev = this.hostPolicies.get(hostId)
      if (JSON.stringify(prev) !== JSON.stringify(policy)) {
        this.hostPolicies.set(hostId, policy)
        changed = true
      }
    }
    // Browsers cannot verify self-signed certificate pins; ignore IP-only pinned own relays.
    const usable: HostedOwnRelayState[] = owns
      .filter((entry) => entry.pin === undefined && !trustedRelay(entry.url, this.main))
      .map((entry) => ({
        ...(entry.id ? { id: entry.id } : {}),
        ...(entry.name ? { name: entry.name } : {}),
        url: entry.url,
        hostRtt: entry.rtt,
      }))
    const previous = this.ownRelays.get(hostId) ?? []
    if (usable.length === 0) {
      if (this.ownRelays.delete(hostId)) changed = true
    } else {
      if (JSON.stringify(previous) !== JSON.stringify(usable)) {
        this.ownRelays.set(hostId, usable)
        changed = true
      }
      void this.times.measure(usable.map((entry) => ({ id: 'own', url: entry.url })))
    }
    if (changed) this.notify()
  }

  private regionsOf(hostId: string, message: RelayRegionsMessage): void {
    void this.devices.received(hostId, message).then((resolved) => {
      void this.times.measure(resolved)
      this.notify()
    })
  }

  /** The STUN servers of the verified list, as `host:port`. */
  stun(): string[] {
    return this.source.list?.stun ?? []
  }

  /** A peer to peer attempt ended, for the day's report. */
  punched(opened: boolean, reason?: P2pFailureReason): void {
    this.stats?.punched(opened, reason)
  }

  dialed(url: string, outcome: RelayAttempt): void {
    if (outcome === 'answered' || (!this.isOfficialUrl(url) && !this.isSponsor(url))) return
    const id = this.idOf(url)
    if (id) this.stats?.connected(id, outcome === 'joined')
    if (outcome === 'joined') this.devices.recordJoin(url)
    if (outcome === 'unreachable') {
      this.failed(url, 'unreachable')
      this.source.failed()
    }
  }

  /** A region that drains is tried last for a while, and left by connecting again. */
  drained(url: string, leave: () => void): void {
    if (this.isOfficialUrl(url) || this.isSponsor(url)) {
      this.devices.drain(url)
      this.source.failed()
    }
    leave()
  }

  private measurableOfficialRegions(): RelayRegion[] {
    const listed = this.devices.ownRegions()
    if (listed.some((region) => region.url === this.main)) return listed
    return [{ id: 'main', url: this.main }, ...listed]
  }

  private measurableTargets(): RelayRegion[] {
    const targets: RelayRegion[] = [...this.measurableOfficialRegions()]
    const seen = new Set(targets.map((region) => region.url))
    for (const entries of this.ownRelays.values()) {
      for (const own of entries) {
        if (seen.has(own.url)) continue
        seen.add(own.url)
        targets.push({ id: 'own', url: own.url })
      }
    }
    return targets
  }

  private isOfficialRegion(region: RelayRegion): boolean {
    return region.id !== 'own' && this.isOfficialUrl(region.url)
  }

  private isOfficialUrl(url: string): boolean {
    return url === this.main || trustedRelay(url, this.main)
  }

  private officialUrlForId(id: string, hostId: string): string | null {
    const ranked = this.devices.ranked(hostId) ?? []
    const inRanked = ranked.find((region) => region.id === id)
    if (inRanked) return inRanked.url
    if (id === 'main') return this.main
    const listed = this.source.list?.regions.find(
      (region) => region.id === id && region.state === 'active' && !region.pin,
    )
    return listed?.url ?? null
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        console.error('A relay listener failed', error)
      }
    }
  }

  private offered(link: HostLink): boolean {
    const { state } = link
    return state.kind === 'connected' && state.welcome.features.includes(REGIONS_CHANNEL_FEATURE)
  }

  private preferMessage(): RelayPreferMessage | null {
    return this.relayOnly ? this.devices.prefer() : null
  }

  private sendPreference(link: HostLink): void {
    const prefer = this.preferMessage()
    if (prefer && this.offered(link)) link.send({ ...prefer })
  }

  private timesChanged(): void {
    const prefer = this.preferMessage()
    const key = prefer ? `${prefer.regions.join()} ${prefer.list.payload}` : ''
    if (key === this.sentPrefer) return
    this.sentPrefer = key
    for (const link of this.links.values()) this.sendPreference(link)
  }

  private idOf(url: string): string | null {
    const listed = this.source.regionByUrl(url)
    return listed?.id ?? (url === this.main ? 'main' : null)
  }

  private async readFeatures(): Promise<void> {
    if (Date.now() - this.featuresAt < FEATURES_MS) return
    try {
      const response = await fetch(`${this.main}${relayInfoPath()}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      const info = response.ok ? parseRelayInfo(await response.json()) : null
      if (!info) return
      this.features = info.features
      this.featuresAt = Date.now()
    } catch {
      // Unread, as from a relay that does not answer this page: the regions it named stay in use.
    }
  }

  /** Sends the day before's report, once a day, to a main relay that takes it. */
  private async report(): Promise<void> {
    const token = await this.token()
    if (!token || token !== this.cachedRelayToken() || !this.features?.includes(REPORTS_FEATURE))
      return
    const epoch = this.relayEpoch
    const body = this.stats?.due('web')
    if (!body) return
    try {
      const response = await fetch(`${this.main}${reportsPath()}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (response.status === 401 && epoch === this.relayEpoch) this.refused(this.main, token)
      if (response.status < 500 && response.status !== 401 && response.status !== 429) {
        this.stats?.sent(body.day)
      }
    } catch {
      // Tried again within the hour.
    }
  }
}

/** The hello's features of the hosted web client, which reads `relay.regions`. */
export const HOSTED_FEATURES = [REGIONS_CHANNEL_FEATURE]
