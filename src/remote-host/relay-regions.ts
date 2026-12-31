// The remote host's relay regions, for both of its sides. It keeps the main relay's signed list for
// this computer's location and what the main relay offers. As a host, it picks the regions to sign
// in to from that list and from the regions its devices prefer, kept per device for 30 days, and
// tells devices its list and its leg to each region. As a device, it times its own leg to each
// region, tells hosts its fastest, and ranks a host's regions by the whole path. It counts the day
// for the round trip report and sends it once the day is over. A region at an IP address is used
// only with a relay token, which is all such a region ever gets.

import { PRO_RELAY, SPONSOR_NODES } from '@shared/yuyu/features'
import path from 'node:path'
import type { P2pFailureReason } from '@shared/remote/p2p'
import type { RdRelayGrant } from '@shared/remote/rd-relay'
import { effectiveRtt, failurePenalty } from '@shared/remote/paths'
import { allowsOwnRelay } from '@shared/remote/own-relay'
import {
  MAX_REGIONS,
  RELAY_PROTOCOL,
  RELAY_TOKENS_FEATURE,
  REGIONS_FEATURE,
  REPORTS_FEATURE,
  parseRelayInfo,
  rdNodeToken,
  rdRelaySession,
  relayInfoPath,
  regionsPath,
  reportsPath,
  trustedRelay,
  type NodeTokens,
  type RelayGroup,
  type RelayRegion,
} from '@shared/remote/relay'
import {
  DeviceRegions,
  RegionSource,
  RegionTimes,
  SponsorSource,
  parseSavedRegionList,
  type SavedRegionList,
} from '@shared/remote/region-source'
import {
  PREFERENCE_TTL_MS,
  asRelay,
  hostRegions,
  inTurns,
  isRegionId,
  parseRelayPrefer,
  parseRelayPreferSponsor,
  parseRelayPreference,
  parseRelayRegions,
  parseRelaySponsors,
  parseSignedRegionList,
  regionGroupOf,
  sortOfficialRelayNodes,
  verifyRegionList,
  withSponsors,
  type DeviceLegs,
  type ListedRegion,
  type RankedRegion,
  type RelayPreferMessage,
  type RelayPreferSponsorMessage,
  type RelayPreference,
  type RelayRegionsMessage,
  type RelaySponsorsMessage,
  type SignedRegionList,
} from '@shared/remote/relay-regions'
import type { RelayRegionStatus, RelayStatus } from '@shared/remote/relay-host'
import { DEVICE_ID } from '@shared/remote/device'
import { parseRelayHistory, type SavedRelayHistory } from '@shared/remote/relay-rest'
import type { Transport } from '@shared/remote/transport'
import { RelayStats, parseRelayStats, type RelayStatsState } from '@shared/remote/relay-report'
import { NodeBindings } from '@shared/remote/relay-nodes'
import { relayValidRemaining } from '@shared/remote/relay-time'
import { JsonFile, type LogFn } from '../agent-host/storage'
import { jsonOf, relayRequest } from './relay-net'

/** How long reading the main relay's features, the list or a report may take. */
const REQUEST_TIMEOUT_MS = 15_000
/** How long one `GET /v1/ping` may take. */
const PING_TIMEOUT_MS = 5_000
/** How often the main relay's features are read again, as main reads them for the tokens. */
const FEATURES_MS = 10 * 60_000
/** How often the features are read and the regions timed again when due, and a report looked for. */
const TICK_MS = 10 * 60_000
/** The first look for a report after the start. */
const FIRST_REPORT_MS = 60_000
/** The most devices whose preferred regions are kept. */
const MAX_PREFERENCES = 64

interface Preference {
  seenAt: number
  /** When the device came to name the first of its regions. */
  namedAt: number
  /** The regions' ids, as the device sent them. */
  ids: string[]
  list: SignedRegionList
  /** Its list's serial: below the newest seen, the list may name regions since withdrawn. */
  serial: number
  /** The regions, as its list gave them. */
  regions: ListedRegion[]
}

interface SponsorPreference {
  /** When the device came to name the first of its nodes. */
  namedAt: number
  /** When it was last known to be connected. */
  connectedAt: number
  ids: string[]
  legs: DeviceLegs | null
}

interface PreferencesFile {
  version: 1
  devices: Record<
    string,
    { seenAt: number; namedAt: number; ids: string[]; list: SignedRegionList }
  >
}

interface RegionsFile {
  version: 1
  saved: SavedRegionList | null
}

interface StatsFile {
  version: 1
  stats: RelayStatsState | null
}

export interface RemoteRegionsOptions {
  userDataPath: string
  /** The main relay's origin. */
  main: string
  app: 'desktop' | 'daemon'
  keys: Readonly<Record<string, string>>
  /** Whether this process connects to hosts as a device, which times its own leg. */
  device: boolean
  allowedRelayOrigins?(): readonly string[] | undefined
  /** The account's access token now; null while the relay may not be used at all. */
  login?(): number
  suspended?(): boolean
  accessToken(): string | null
  /** The relay token now; null where the relays take the access token. */
  relayToken(): string | null
  /** The main relay refused the credential sent with an HTTP request. */
  unauthorized?(token: string): void
  /** The tokens of the listed nodes now, each taken by its own node alone. */
  nodeTokens?(): NodeTokens
  /** Only short grants from the Remote Desktop exchange can establish RD routes. */
  rdCredentials?(): { token: string | null; nodes: NodeTokens }
  /** Node grants may outlive the main relay's grant. */
  hasNodeTokens?(): boolean
  /** A listed node has no token here, or one it did not take: new ones are to be had. */
  nodeTokenMissing?(): void
  /** This login and the local policy must both allow the dedicated route. */
  rdAccount?(): string | null
  rdEnabled?(): boolean
  /** Resolves once the parent has delivered a fresh set of node tokens or timed out. */
  rdRefresh?(id: string): Promise<void>
  rdChanged?(): void
  /** Whether Use official nodes only is on: sponsor nodes are neither measured nor used. */
  officialOnly?(): boolean
  /** Whether Use the Kettu relay is on. */
  relayOn(): boolean
  /** The regions the host signs in to, null for those `GET /v1` lists. */
  plan(regions: RelayRegion[] | null): void
  /** Paid official-tier regions for the independent official switch (never includes `main`). */
  planOfficial?(regions: RelayRegion[]): void
  /** Community-tier + fallback main regions for the independent community switch. */
  planCommunity?(regions: RelayRegion[] | null): void
  /** The list or the host's regions changed: devices hear `relay.regions` again. */
  hostChanged(): void
  /**
   * This device timed its regions again, so hosts' regions rank anew; `prefer` when its fastest
   * changed too, which hosts then hear in `relay.prefer`.
   */
  timesChanged(prefer: boolean): void
  /** Explicit host-selected region ids; null or absent uses automatic RTT-ranked selection. */
  selectedRegions?: readonly string[] | null
  /** Initial serialized client relay preference (`'auto'`, `'official:<id>'`, `'own:<origin>'`). */
  relayPreference?: string
  /** Live host-to-region RTT from an active control socket, when available. */
  hostLegRtt?(url: string): number | null
  /** Stable host relay id used to spread peer hosts deterministically across low-penalty nodes. */
  hostId?(): string | null
  /** Forces a fresh RTT probe on active host control sockets during manual speed tests. */
  measureHostLegs?(): Promise<void>
  /** The ids of the devices connected now. */
  onlineDevices?(): readonly string[]
  /** Measured RTTs or available regions changed, so the host's status report should refresh. */
  statusChanged?(): void
  log: LogFn
  now?: () => number
}

/**
 * Since when a device names the first of `ids` first, which orders the devices' choices. It says
 * them again whenever it connects, and that must take no place from another device.
 */
const namedSince = (
  before: { ids: string[]; namedAt: number } | undefined,
  ids: string[],
  now: number,
): number => (before && before.ids[0] === ids[0] ? before.namedAt : now)

function normalizeSelectedRegions(regions: readonly string[] | null | undefined): string[] | null {
  if (!regions || regions.length === 0) return null
  const kept: string[] = []
  for (const id of regions) {
    if (!isRegionId(id) || id === 'main' || kept.includes(id)) continue
    kept.push(id)
  }
  return kept.length > 0 ? kept : null
}

export class RemoteRegions {
  private readonly bindings = new NodeBindings()
  private readonly shortBindings = new NodeBindings()
  readonly source: RegionSource
  readonly times: RegionTimes
  readonly devices: DeviceRegions
  private readonly sponsors: SponsorSource | null
  private poolAccount: string | null = null
  private rdLogin: string | null = null
  private heldRdTokens: NodeTokens | null = null
  private rdRefreshes = new Map<string, { at: number; pending: Promise<void> | null }>()
  private readonly preferences = new Map<string, Preference>()
  /** The sponsor nodes each device finds fastest, which it says again whenever it connects. */
  private readonly sponsorPreferences = new Map<string, SponsorPreference>()
  /** The sponsor nodes picked last, which stay unless others are clearly faster. */
  private heldSponsors: ReadonlySet<string> = new Set()
  private readonly stats: RelayStats
  private features: string[] | null = null
  private featuresAt = -Infinity
  private readingFeatures: Promise<void> | null = null
  private tick: ReturnType<typeof setInterval> | null = null
  private firstReport: ReturnType<typeof setTimeout> | null = null
  private running = false
  private stopped = false
  private sentPlan = 'null'
  private sentOfficialPlan = '[]'
  private sentCommunityPlan = 'null'
  private sentPrefer = ''
  private selectedRegions: string[] | null
  /** Every region's id by its origin, for counting the day by region. */
  private readonly ids = new Map<string, string>()
  private readonly now: () => number

  private constructor(
    readonly options: RemoteRegionsOptions,
    private readonly files: {
      regions: JsonFile<RegionsFile>
      sponsors: JsonFile<RegionsFile>
      preferences: JsonFile<PreferencesFile>
      history: JsonFile<SavedRelayHistory>
      stats: JsonFile<StatsFile>
    },
    saved: SavedRegionList | null,
    savedSponsors: SavedRegionList | null,
    history: SavedRelayHistory,
    stats: RelayStatsState | null,
  ) {
    this.now = options.now ?? Date.now
    this.selectedRegions = normalizeSelectedRegions(options.selectedRegions)
    const log = (level: 'info' | 'warn' | 'error', message: string): void =>
      options.log(level, message)
    this.sponsors = SPONSOR_NODES
      ? new SponsorSource({
          main: options.main,
          keys: options.keys,
          saved: savedSponsors,
          save: (next) => files.sponsors.save({ version: 1, saved: next }),
          advanced: (list) => this.source.restrictRd(list),
        })
      : null
    this.source = new RegionSource({
      ...(this.sponsors ? { sponsors: this.sponsors } : {}),
      main: options.main,
      keys: options.keys,
      saved,
      fetchList: async (url, etag, pin) => {
        // The main relay alone hears who asks, to order the list for the account's plan.
        const account = this.poolAccount
        const login = options.login?.()
        const token =
          !options.suspended?.() && url === `${options.main}${regionsPath()}`
            ? options.relayToken()
            : null
        const response = await relayRequest(url, {
          headers: {
            ...(etag ? { 'if-none-match': etag } : {}),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          ...(pin ? { pin } : {}),
          timeoutMs: REQUEST_TIMEOUT_MS,
        }).catch((error: unknown) => {
          // A transport error can quote the authorization header.
          if (token) throw new Error('The authenticated relay request failed')
          throw error
        })
        if (token && response.status === 401 && login === options.login?.())
          options.unauthorized?.(token)
        return {
          status: response.status,
          personalized: () =>
            this.running &&
            !!token &&
            login === options.login?.() &&
            token === options.relayToken() &&
            account === this.poolAccount,
          etag: response.header('etag'),
          body: jsonOf(response.text),
        }
      },
      fallbackUrls: () => {
        const regions = (this.source.list?.regions ?? []).filter(
          (region) => region.state === 'active' && region.url !== options.main,
        )
        return regions
          .map((region, order) => ({ region, order, rtt: this.times.rtt(region) }))
          .sort((a, b) => {
            if (a.rtt !== null && b.rtt !== null && a.rtt !== b.rtt) return a.rtt - b.rtt
            if (a.rtt === null && b.rtt !== null) return 1
            if (a.rtt !== null && b.rtt === null) return -1
            return a.order - b.order
          })
          .map(({ region }) => ({
            url: region.url,
            ...(region.pin ? { pin: region.pin } : {}),
          }))
      },
      save: (next) => files.regions.save({ version: 1, saved: next }),
      changed: () => this.listChanged(),
      rdChanged: () => this.rdChanged(),
      log,
      now: this.now,
    })
    this.times = new RegionTimes({
      ping: async (region, url, reachabilityOnly) => {
        if (region.id === 'own' && !allowsOwnRelay(options.allowedRelayOrigins?.(), url)) {
          throw new Error('relay_not_allowed')
        }
        const response = await relayRequest(url, {
          ...(region.pin ? { pin: region.pin } : {}),
          timeoutMs: PING_TIMEOUT_MS,
        })
        if (!reachabilityOnly && (response.status < 200 || response.status >= 300)) {
          throw new Error(`it answered ${response.status}`)
        }
      },
      measured: (region, rtt) => {
        if (!options.device || !this.isOfficialRegion(region)) return
        if (rtt !== null) this.stats.sample(region.id, rtt)
      },
      changed: () => this.timesChanged(),
      waits: true,
      now: this.now,
    })
    this.devices = new DeviceRegions({
      source: this.source,
      times: this.times,
      pinned: true,
      history: history.nodes,
      saveHistory: (next) => files.history.save(next),
      restChanged: () => this.timesChanged(),
      preference: parseRelayPreference(options.relayPreference),
      sponsorsOn: () => this.sponsorsOn,
      now: this.now,
    })
    this.stats = new RelayStats({
      state: stats,
      save: (state) => files.stats.save({ version: 1, stats: state }),
      now: this.now,
    })
  }

  static async load(options: RemoteRegionsOptions): Promise<RemoteRegions> {
    const dir = path.join(options.userDataPath, 'remote')
    const regions = new JsonFile<RegionsFile>({
      file: path.join(dir, 'relay-regions.json'),
      version: 1,
      migrations: {},
      parse: (data) => ({ version: 1, saved: parseSavedRegionList(data.saved) }),
      empty: () => ({ version: 1, saved: null }),
      log: options.log,
    })
    const sponsors = new JsonFile<RegionsFile>({
      file: path.join(dir, 'relay-sponsors.json'),
      version: 1,
      migrations: {},
      parse: (data) => ({ version: 1, saved: parseSavedRegionList(data.saved) }),
      empty: () => ({ version: 1, saved: null }),
      log: options.log,
    })
    const preferences = new JsonFile<PreferencesFile>({
      file: path.join(dir, 'relay-preferences.json'),
      version: 1,
      migrations: {},
      parse: (data) => ({ version: 1, devices: parsePreferences(data.devices) }),
      empty: () => ({ version: 1, devices: {} }),
      log: options.log,
    })
    const history = new JsonFile<SavedRelayHistory>({
      file: path.join(dir, 'relay-rest.json'),
      version: 1,
      migrations: {},
      parse: (data) => ({
        version: 1,
        nodes: parseRelayHistory(data, (options.now ?? Date.now)()),
      }),
      empty: () => ({ version: 1, nodes: {} }),
      compact: true,
      log: options.log,
    })
    const stats = new JsonFile<StatsFile>({
      file: path.join(dir, 'relay-stats.json'),
      version: 1,
      migrations: {},
      parse: (data) => ({ version: 1, stats: parseRelayStats(data.stats) }),
      empty: () => ({ version: 1, stats: null }),
      log: options.log,
      compact: true,
    })
    const [savedRegions, savedSponsors, savedPreferences, savedHistory, savedStats] =
      await Promise.all([
        regions.load(),
        sponsors.load(),
        preferences.load(),
        history.load(),
        stats.load(),
      ])
    const loaded = new RemoteRegions(
      options,
      { regions, sponsors, preferences, history, stats },
      savedRegions.saved,
      savedSponsors.saved,
      savedHistory,
      savedStats.stats,
    )
    await Promise.all([loaded.source.load(), loaded.sponsors?.load()])
    for (const region of loaded.listed()) loaded.ids.set(region.url, region.id)
    await loaded.loadPreferences(savedPreferences.devices)
    return loaded
  }

  private get usesNodeTokens(): boolean {
    return this.options.relayToken() !== null || this.options.hasNodeTokens?.() === true
  }

  /** A signed list and credentials scoped to individual nodes. */
  private get listUsable(): boolean {
    return this.usesNodeTokens && this.source.list !== null
  }

  /** Whether sponsor nodes are used now. */
  private get sponsorsOn(): boolean {
    return this.sponsors !== null && !this.options.officialOnly?.()
  }

  /** Every region of the two lists this client holds, used now or not. */
  private listed(): ListedRegion[] {
    return [...(this.source.list?.regions ?? []), ...(this.sponsors?.list?.regions ?? [])]
  }

  /** The sponsor nodes to choose from now. */
  private usableSponsors(): ListedRegion[] {
    if (!this.sponsorsOn) return []
    return (this.sponsors?.list?.regions ?? []).filter((region) => region.state === 'active')
  }

  proPool(url: string): ListedRegion['proPool'] {
    return this.sponsors?.proPool(url)
  }

  isSponsor(url: string): boolean {
    return this.source.regionByUrl(url)?.operator === 'sponsor'
  }

  /** Whether `url` is a sponsor node while Use official nodes only is on. */
  barred(url: string): boolean {
    return this.isSponsor(url) && !this.sponsorsOn
  }

  /**
   * What the relay at `url` may be given: the main relay its token; a listed node the token made
   * for it alone, or null while there is none, never the main relay's. Without relay tokens, the
   * regions `allowed` lets through take the access token; a sponsor node never does. A barred one
   * gets nothing.
   */
  suspended(): boolean {
    return this.options.suspended?.() === true
  }

  peer(url: string, login: number) {
    const region = this.source.regionByUrl(url)
    const id = region?.id ?? (url === this.options.main ? 'main' : undefined)
    return { login, id, pin: region?.pin ?? undefined }
  }

  tokenFor(url: string, expected?: RelayRegion): string | null {
    if (this.suspended()) return null
    if (expected && url !== this.options.main) {
      const current = this.source.regionByUrl(url)
      if (expected.url !== url || expected.pin !== (current?.pin ?? undefined)) return null
      if (current && (current.id !== expected.id || current.state !== 'active')) return null
      if (!current && this.usesNodeTokens) return null
    }
    const relay = this.options.relayToken()
    if (url === this.options.main) return relay ?? this.options.accessToken()
    if (this.barred(url)) return null
    if (relay === null && !this.options.hasNodeTokens?.()) {
      if (this.isSponsor(url) || this.allowed([url]).length === 0) return null
      return this.options.accessToken()
    }
    const region = this.source.regionByUrl(url)
    if (!region || region.state !== 'active') return null
    const tick = Number(process.hrtime.bigint()) / 1e6
    const now = this.now()
    const own = this.options.nodeTokens?.()[region.id]
    if (own && relayValidRemaining(own, now, tick) > 0 && this.bindings.accept(region, own))
      return own.token
    const short = this.options.rdCredentials?.().nodes[region.id]
    if (!short || !this.shortBindings.accept(region, short)) return null
    return relayValidRemaining(short, now, tick) > 0 ? short.token : null
  }

  /** The relay at `url` has no token, or did not take it: asks for new ones when that may help. */
  tokenMissing(url: string): void {
    if (this.barred(url)) return
    if (this.listed().some((region) => region.url === url)) this.options.nodeTokenMissing?.()
  }

  private rdSession(): string | null {
    const { options } = this
    if (!this.running || !this.sponsorsOn || !options.relayOn() || !options.rdEnabled?.())
      return null
    const token = options.rdCredentials ? options.rdCredentials().token : options.relayToken()
    return rdRelaySession(token, options.rdAccount?.() ?? null, this.now())
  }

  private rdNodes(): NodeTokens {
    return this.options.rdCredentials?.().nodes ?? this.options.nodeTokens?.() ?? {}
  }

  private rdChanged(): void {
    // Token rotation alone cannot renew an unconfirmed route.
    if (this.source.rdSuspended) this.heldRdTokens ??= this.rdNodes()
    else this.heldRdTokens = null
    this.options.rdChanged?.()
    this.options.statusChanged?.()
  }

  private syncRdSession(): void {
    const session = this.rdSession()
    if (session === this.rdLogin) {
      if (session) this.rdChanged()
      return
    }
    this.rdLogin = session
    this.rdRefreshes = new Map()
    this.source.setRdSession(session)
  }

  /** Keep measured routes ahead of unmeasured ones. Equal scores break by ASCII node id. */
  private rankedRd(regions: readonly ListedRegion[]): ListedRegion[] {
    return regions
      .map((region) => {
        const rtt = this.hostRtt(region)
        return {
          region,
          unknown: rtt === null,
          score: (rtt ?? 0) + region.penaltyMs + 2 * (region.rd?.load ?? 0),
        }
      })
      .sort(
        (a, b) =>
          Number(a.unknown) - Number(b.unknown) ||
          a.score - b.score ||
          (a.region.id < b.region.id ? -1 : a.region.id > b.region.id ? 1 : 0),
      )
      .map(({ region }) => region)
  }

  /** A local hint only. A new connection still revalidates the signed list. */
  rdAvailable(): RdRelayGrant | null {
    if (this.source.rdSuspended) return null
    const session = this.rdSession()
    if (session) {
      for (const region of this.source.rdRegions(session)) {
        const grant = this.rdCurrent(region.id)
        if (grant) return grant
      }
    }
    return null
  }

  /** Recheck the original node, even if a different one would win a new dial. */
  rdCurrent(regionId: string): RdRelayGrant | null {
    const session = this.rdSession()
    const region = session && this.source.rdRegions(session).find((entry) => entry.id === regionId)
    if (!region || !region.rd || !region.pin) return null
    const { generation, maxStreams, port } = region.rd
    const current = this.rdNodes()[region.id]
    const entry = this.heldRdTokens ? this.heldRdTokens[region.id] : current
    const now = this.now()
    const claims = rdNodeToken(entry, region.id, generation, now)
    if (!entry || !claims) return null
    if (entry !== current) {
      const fresh = rdNodeToken(current, region.id, generation, now)
      if (fresh?.account !== claims.account || fresh.family !== claims.family) return null
    }
    const endpoint = new URL(region.url)
    endpoint.port = String(port)
    return {
      id: region.id,
      url: endpoint.origin,
      pin: region.pin,
      name: region.name,
      ...(region.names ? { names: region.names } : {}),
      generation,
      maxStreams,
      token: entry.token,
      expiresAt: entry.expiresAt,
      ...claims,
    }
  }

  /** Recheck the signed view, then request a replacement credential at most once per minute. */
  async rdGrant(regionId?: string, rejectedToken?: string): Promise<RdRelayGrant | null> {
    const session = this.rdSession()
    if (!session) return null
    const refreshes = this.rdRefreshes
    const regions = await this.source.revalidateRd(session)
    if (refreshes !== this.rdRefreshes || session !== this.rdSession()) return null
    const candidates = (list: readonly ListedRegion[]): ListedRegion[] =>
      regionId === undefined ? this.rankedRd(list) : list.filter((entry) => entry.id === regionId)
    const available = (list: readonly ListedRegion[]): RdRelayGrant | null => {
      for (const candidate of list) {
        const grant = this.rdCurrent(candidate.id)
        if (grant && grant.token !== rejectedToken) return grant
      }
      return null
    }
    const ranked = candidates(regions)
    const region = ranked[0]
    if (!region) return null
    const grant = available(ranked)
    if (grant) return grant
    const refresh = this.options.rdRefresh
    if (!refresh) return null
    let attempt = refreshes.get(region.id)
    if (!attempt?.pending) {
      const now = this.now()
      if (attempt && now - attempt.at < 60_000) return null
      for (const [id, previous] of refreshes) {
        if (!previous.pending && now - previous.at >= 60_000) refreshes.delete(id)
      }
      attempt = { at: now, pending: refresh(region.id) }
      refreshes.set(region.id, attempt)
    }
    try {
      await attempt.pending
    } catch {
      return null
    } finally {
      attempt.pending = null
    }
    if (refreshes !== this.rdRefreshes || session !== this.rdSession()) return null
    const current = await this.source.revalidateRd(session)
    if (refreshes !== this.rdRefreshes || session !== this.rdSession()) return null
    return available(candidates(current))
  }

  /** Use official nodes only was turned on or off. */
  officialOnlyChanged(): void {
    this.syncRdSession()
    this.replan()
    this.options.hostChanged()
    this.options.statusChanged?.()
    if (this.shouldMeasure) void this.times.measure(this.measurableRegions())
  }

  /** Whether this process should probe region RTTs (as a device or as an official-relay host). */
  private get shouldMeasure(): boolean {
    return this.running && (this.options.device || this.options.relayOn())
  }

  /** All usable regions to probe, ensuring the main relay is included alongside the signed list. */
  private measurableRegions(): RelayRegion[] {
    const listed = this.devices.ownRegions()
    if (listed.length === 0) return []
    if (listed.some((region) => region.url === this.options.main)) return listed
    return [{ id: 'main', url: this.options.main }, ...listed]
  }

  /** The tokens or Use the Kettu relay changed: starts or stops reading, and picks again. */
  update(): void {
    if (this.stopped) return
    const active = this.options.accessToken() !== null
    this.bindNodes(active)
    const account = this.options.rdAccount?.() ?? null
    if (account !== this.poolAccount) {
      this.poolAccount = account
      this.sponsors?.clearPoolPreference()
      if (active && this.running) void this.source.refresh()
    }
    if (active && !this.running) {
      this.running = true
      if (this.options.device) this.devices.resumeRetries()
      this.tick = setInterval(() => this.onTick(), TICK_MS)
      this.tick.unref?.()
      this.firstReport = setTimeout(() => void this.report(), FIRST_REPORT_MS)
      this.firstReport.unref?.()
    } else if (!active && this.running) {
      this.halt()
    }
    this.syncRdSession()
    this.replan()
    if (this.shouldMeasure && this.source.list !== null) {
      void this.times.measure(this.measurableRegions())
    }
    if (this.running) void this.readFeatures().then(() => this.featuresRead())
  }

  /** Stops, writing what is kept; settles once it is written. */
  async stop(): Promise<void> {
    this.stopped = true
    this.halt()
    await Promise.all([
      this.files.regions.flush(),
      this.files.sponsors.flush(),
      this.files.preferences.flush(),
      this.files.history.flush(),
      this.files.stats.flush(),
    ])
  }

  private halt(): void {
    this.running = false
    this.devices.pauseRetries()
    this.syncRdSession()
    this.source.stop()
    if (this.tick) clearInterval(this.tick)
    if (this.firstReport) clearTimeout(this.firstReport)
    this.tick = null
    this.firstReport = null
  }

  /** What the main relay offers is known: the list to read, and where the tokens may go. */
  private featuresRead(): void {
    if (
      this.running &&
      (this.features?.includes(REGIONS_FEATURE) || (PRO_RELAY && this.source.list !== null))
    ) {
      this.source.start()
    }
    this.replan()
  }

  private onTick(): void {
    void this.readFeatures().then(() => this.featuresRead())
    if (this.shouldMeasure) void this.times.measure(this.measurableRegions())
    void this.report()
    this.prunePreferences()
  }

  private async readFeatures(): Promise<void> {
    if (this.now() - this.featuresAt < FEATURES_MS) return
    this.readingFeatures ??= (async () => {
      try {
        const response = await relayRequest(`${this.options.main}${relayInfoPath()}`, {
          timeoutMs: REQUEST_TIMEOUT_MS,
        })
        const info = response.status === 200 ? parseRelayInfo(jsonOf(response.text)) : null
        if (info?.protocol === RELAY_PROTOCOL) {
          this.features = info.features
          this.featuresAt = this.now()
          for (const region of info.regions) this.ids.set(region.url, region.id)
        }
      } catch (error) {
        this.options.log('warn', `Cannot read the main relay: ${(error as Error).message}`)
      } finally {
        this.readingFeatures = null
      }
    })()
    await this.readingFeatures
  }

  private bindNodes(active: boolean): void {
    const listed = this.listed()
    this.bindings.update(active ? (this.options.nodeTokens?.() ?? {}) : {}, listed)
    this.shortBindings.update(active ? (this.options.rdCredentials?.().nodes ?? {}) : {}, listed)
  }

  private listChanged(): void {
    this.bindNodes(this.options.accessToken() !== null)
    for (const region of this.listed()) this.ids.set(region.url, region.id)
    this.replan()
    this.options.hostChanged()
    this.options.statusChanged?.()
    if (this.shouldMeasure) void this.times.measure(this.measurableRegions(), true)
    this.timesChanged()
  }

  private timesChanged(): void {
    this.replan()
    this.options.statusChanged?.()
    const prefer = this.preferMessage()
    const key = this.preferKey(prefer)
    const changed = key !== this.sentPrefer && key !== ''
    this.sentPrefer = key
    this.options.timesChanged(changed)
  }

  // The host's side.

  /** Updates the host's explicit region selection (`null` returns to automatic selection). */
  setSelectedRegions(next: readonly string[] | null): void {
    const normalized = normalizeSelectedRegions(next)
    if (JSON.stringify(normalized) === JSON.stringify(this.selectedRegions)) return
    this.selectedRegions = normalized
    this.replan()
    this.options.statusChanged?.()
  }

  /** Current client-side relay preference. */
  getPreference(): RelayPreference {
    return this.devices.getPreference()
  }

  /** Updates the client-side relay preference; returns true when the effective preference changed. */
  setPreference(next: RelayPreference): boolean {
    if (!this.devices.setPreference(next)) return false
    this.sentPrefer = this.preferKey(this.preferMessage())
    return true
  }

  /** What both preferences say, to tell whether hosts heard it. */
  private preferKey(prefer: RelayPreferMessage | null): string {
    const sponsors = this.preferSponsorMessage()
    const legs = (sponsors?.rtts ?? []).map(({ id, rtt }) => `${id}=${rtt}`).join(',')
    return [prefer, sponsors]
      .map((message) => (message ? `${message.regions.join(',')} ${message.list.payload}` : ''))
      .concat(legs)
      .join(' ')
      .trim()
  }

  /** Last measured device-to-own-relay RTT for `origin`, or null when unmeasured. */
  ownRtt(origin: string): number | null {
    return this.times.rtt({ url: origin })
  }

  /** Measures device-to-own-relay RTT via unauthenticated `GET /v1/ping` (honoring `pin`). */
  async measureOwnRelays(relays: readonly RelayRegion[], all = false): Promise<void> {
    if (this.stopped || relays.length === 0) return
    const targets: RelayRegion[] = []
    const seen = new Set<string>()
    for (const relay of relays) {
      if (seen.has(relay.url)) continue
      seen.add(relay.url)
      targets.push({ id: 'own', url: relay.url, ...(relay.pin ? { pin: relay.pin } : {}) })
    }
    await this.times.measure(targets, all)
  }

  /** 手动测速前强制刷新已签名区域清单，确保代理或网络切换后使用最新清单。 */
  private async refreshRegionList(): Promise<void> {
    if (this.features === null) await this.readFeatures()
    if (this.features?.includes(REGIONS_FEATURE) || (PRO_RELAY && this.source.list !== null)) {
      this.source.start()
      await this.source.refresh()
    }
  }

  /** Forces a fresh RTT probe across all official regions (when signed in) and known own relays. */
  async measureClientRelays(ownRelays: readonly RelayRegion[] = []): Promise<void> {
    if (this.stopped) return
    const targets: RelayRegion[] = []
    const seen = new Set<string>()
    if (this.running) {
      await this.refreshRegionList()
      const listed = this.measurableRegions()
      const official = listed.length > 0 ? listed : [{ id: 'main', url: this.options.main }]
      for (const region of official) {
        if (seen.has(region.url)) continue
        seen.add(region.url)
        targets.push(region)
      }
    }
    for (const own of ownRelays) {
      if (seen.has(own.url)) continue
      seen.add(own.url)
      targets.push({ id: 'own', url: own.url, ...(own.pin ? { pin: own.pin } : {}) })
    }
    if (targets.length === 0) {
      if (this.running) {
        await this.options.measureHostLegs?.()
        this.replan()
        this.options.statusChanged?.()
      }
      return
    }
    await Promise.all([
      this.times.measure(targets, true),
      this.running ? (this.options.measureHostLegs?.() ?? Promise.resolve()) : Promise.resolve(),
    ])
    if (this.running) {
      this.replan()
      this.options.statusChanged?.()
    }
  }

  /** 返回所有可选官方中继区域，统一按「使用中优先 → 实测 RTT 升序（已测优先于未测）→ 原序」排序。 */
  officialNodes(inUseUrls?: ReadonlySet<string>): {
    id: string
    url: string
    name?: string
    names?: Record<string, string>
    group?: RelayGroup
    operator?: 'sponsor'
    remoteDesktop?: boolean
    rtt: number | null
  }[] {
    if (!this.running) return []
    const own = this.source.list
    if (!own) {
      return [{ id: 'main', url: this.options.main, rtt: this.hostRtt({ url: this.options.main }) }]
    }
    const result: {
      id: string
      url: string
      name?: string
      names?: Record<string, string>
      group?: RelayGroup
      operator?: 'sponsor'
      remoteDesktop?: boolean
      rtt: number | null
    }[] = []
    const listedMain = own.regions.find((region) => region.url === this.options.main)
    result.push({
      id: listedMain?.id ?? 'main',
      url: this.options.main,
      ...(listedMain?.name !== undefined ? { name: listedMain.name } : {}),
      ...(listedMain?.names ? { names: listedMain.names } : {}),
      rtt: this.hostRtt({ url: this.options.main }),
    })
    for (const region of [...own.regions, ...this.usableSponsors()]) {
      if (region.state !== 'active' || region.url === this.options.main) continue
      if (result.some((item) => item.url === region.url || item.id === region.id)) continue
      result.push({
        id: region.id,
        url: region.url,
        name: region.name,
        ...(region.names ? { names: region.names } : {}),
        ...(region.group ? { group: region.group } : {}),
        ...(region.operator ? { operator: region.operator } : {}),
        ...(region.rd && this.rdCurrent(region.id) ? { remoteDesktop: true } : {}),
        rtt: this.hostRtt(region),
      })
    }
    if (!inUseUrls || inUseUrls.size === 0) return sortOfficialRelayNodes(result)
    return sortOfficialRelayNodes(
      result.map((node) => ({ node, rtt: node.rtt, inUse: inUseUrls.has(node.url) })),
    ).map(({ node }) => node)
  }

  /** Whether `region` belongs to Kettu's official relays (excluded from stats when self-hosted). */
  private isOfficialRegion(region: RelayRegion): boolean {
    if (region.id === 'own') return false
    return this.isOfficialUrl(region.url)
  }

  /** Whether `url` is a verified official Kettu relay origin (domain or verified signed-list node). */
  isOfficialUrl(url: string): boolean {
    return (
      url === this.options.main ||
      trustedRelay(url, this.options.main) ||
      this.ids.has(url) ||
      this.source.regionByUrl(url) !== null
    )
  }

  /** 手动测速：先强制刷新区域清单，再对全部区域与主机控制连接重新测速。 */
  async measureNow(): Promise<void> {
    if (this.stopped || !this.running) return
    await this.refreshRegionList()
    const targets = this.measurableRegions()
    const toProbe = targets.length > 0 ? targets : [{ id: 'main', url: this.options.main }]
    await Promise.all([
      this.times.measure(toProbe, true),
      this.options.measureHostLegs?.() ?? Promise.resolve(),
    ])
    this.replan()
    this.options.statusChanged?.()
  }

  private hostRtt(region: { url: string }): number | null {
    return this.options.hostLegRtt?.(region.url) ?? this.times.rtt(region)
  }

  /** The host's leg to a region as it counts in choosing one. */
  private hostWait(region: { url: string }): number | null {
    return this.times.wait(region, this.options.hostLegRtt?.(region.url) ?? null)
  }

  /** The same of a region the host is signed in to, for its devices; null until it was timed. */
  private legWait(leg: { url: string; hostRtt: number | null }): number | null {
    return leg.hostRtt === null ? null : this.times.wait(leg, leg.hostRtt)
  }

  /**
   * Every usable official region in the signed list—including the main relay and standby regions
   * not currently signed in—with live connection state and host-measured RTT.
   */
  availableRegions(
    connected: readonly RelayStatus[],
    legs: readonly (RelayRegion & { hostRtt: number | null })[],
  ): RelayRegionStatus[] {
    const connectedByUrl = new Map(connected.map((entry) => [entry.url, entry]))
    const legRttByUrl = new Map(legs.map((leg) => [leg.url, leg.hostRtt]))
    const rttOf = (url: string, status?: RelayStatus): number | null => {
      const live = legRttByUrl.get(url)
      if (live !== undefined && live !== null) return live
      if (
        status?.connection.state === 'connected' &&
        status.rtt !== undefined &&
        status.rtt !== null
      ) {
        return status.rtt
      }
      return this.hostRtt({ url })
    }

    const own = this.source.list
    if (!own) {
      return connected.map((entry) => {
        const group = this.regionGroup(entry.url)
        return {
          id: entry.id,
          url: entry.url,
          ...(entry.name !== undefined ? { name: entry.name } : {}),
          ...(entry.names ? { names: entry.names } : {}),
          ...(entry.group ? { group: entry.group } : group && group !== 'main' ? { group } : {}),
          ...(this.isSponsor(entry.url) ? { operator: 'sponsor' as const } : {}),
          connection: entry.connection,
          rtt: rttOf(entry.url, entry),
        }
      })
    }

    const result: RelayRegionStatus[] = []
    const listedMain = own.regions.find((region) => region.url === this.options.main)
    const connectedMain = connectedByUrl.get(this.options.main)
    const mainName = listedMain?.name ?? connectedMain?.name
    const mainNames = listedMain?.names ?? connectedMain?.names
    result.push({
      id: listedMain?.id ?? connectedMain?.id ?? 'main',
      url: this.options.main,
      ...(mainName !== undefined ? { name: mainName } : {}),
      ...(mainNames ? { names: mainNames } : {}),
      connection: connectedMain?.connection ?? { state: 'standby' },
      rtt: rttOf(this.options.main, connectedMain),
    })

    for (const region of [...own.regions, ...this.usableSponsors()]) {
      if (region.state !== 'active' || region.url === this.options.main) continue
      if (result.some((item) => item.url === region.url || item.id === region.id)) continue
      const status = connectedByUrl.get(region.url)
      const relay = asRelay(region)
      const group = regionGroupOf(region)
      result.push({
        id: relay.id,
        url: relay.url,
        ...(relay.name !== undefined ? { name: relay.name } : {}),
        ...(relay.names ? { names: relay.names } : {}),
        ...(group !== 'main' ? { group } : {}),
        ...(relay.operator ? { operator: relay.operator } : {}),
        ...(region.rd && this.rdCurrent(relay.id) ? { remoteDesktop: true } : {}),
        connection: status?.connection ?? { state: 'standby' },
        rtt: rttOf(region.url, status),
      })
    }

    // Preserve any active signed-in region not present in the host's own list (e.g. device-preferred).
    for (const entry of connected) {
      if (result.some((item) => item.url === entry.url || item.id === entry.id)) continue
      const group = this.regionGroup(entry.url)
      result.push({
        id: entry.id,
        url: entry.url,
        ...(entry.name !== undefined ? { name: entry.name } : {}),
        ...(entry.names ? { names: entry.names } : {}),
        ...(entry.group ? { group: entry.group } : group && group !== 'main' ? { group } : {}),
        ...(this.isSponsor(entry.url) ? { operator: 'sponsor' as const } : {}),
        connection: entry.connection,
        rtt: rttOf(entry.url, entry),
      })
    }

    return result
  }

  private resolvedPreferences(own: { regions: ListedRegion[] }): ListedRegion[] {
    const ownById = new Map(
      own.regions
        .filter((region) => region.state === 'active')
        .map((region) => [region.id, region]),
    )
    const newest = this.source.serial.current
    return inTurns(
      [...this.preferences.values()]
        .sort((a, b) => b.namedAt - a.namedAt)
        .map((preference) =>
          preference.ids.flatMap((id) => {
            // Resolve against the host's current verified list first so unrelated serial bumps do
            // not wipe 30-day offline device preferences (and always pick up rotated URLs/pins).
            const current = ownById.get(id)
            if (current) return [current]
            if (preference.serial < newest) return []
            const forwarded = preference.regions.find((region) => region.id === id)
            return forwarded ? [forwarded] : []
          }),
        ),
    )
  }

  /**
   * The regions to sign in to: by the region rules with a relay token; with the access token, the
   * main relay alone once it takes relay tokens or before it said, else `GET /v1`'s (null).
   */
  plan(): RelayRegion[] | null {
    if (!this.usesNodeTokens) {
      const takesRelayTokens =
        this.features === null || this.features.includes(RELAY_TOKENS_FEATURE)
      return takesRelayTokens ? [{ id: 'main', url: this.options.main }] : null
    }
    const own = this.source.list
    if (!own) return null
    const hostId = this.options.hostId?.() ?? undefined
    const regions = hostRegions({
      main: this.options.main,
      own,
      preferred: this.resolvedPreferences(own),
      hostRtt: (region) => this.hostWait(region),
      ...(hostId ? { hostId } : {}),
    })
    return this.plusSponsors(regions)
  }

  private plusSponsors(regions: RelayRegion[]): RelayRegion[] {
    const list = this.sponsorsOn ? this.sponsors?.list : null
    if (!list) return regions
    this.noteOnline()
    // Every device has its say here, so one long gone must not go on deciding.
    const cutoff = this.now() - PREFERENCE_TTL_MS
    const heard = [...this.sponsorPreferences.values()]
      .filter(({ connectedAt }) => connectedAt >= cutoff)
      .sort((a, b) => b.namedAt - a.namedAt)
    const planned = withSponsors(regions, {
      list,
      preferred: heard.flatMap(({ ids, legs }) => (legs ? [] : [ids])),
      hostRtt: (region) => this.hostWait(region),
      hostFailed: (region) => this.times.failed(region),
      devices: heard.flatMap(({ legs }) => (legs ? [legs] : [])),
      held: this.heldSponsors,
    })
    this.heldSponsors = new Set(
      planned.filter(({ operator }) => operator === 'sponsor').map(({ id }) => id),
    )
    return planned
  }

  /**
   * Paid official-tier regions for the independent official switch. Never includes `main`, and
   * returns `[]` until a relay token and verified signed list with official regions are present.
   */
  planOfficial(): RelayRegion[] {
    if (!this.usesNodeTokens) return []
    const own = this.source.list
    if (!own) return []
    const hostId = this.options.hostId?.() ?? undefined
    return hostRegions({
      main: this.options.main,
      own,
      preferred: this.resolvedPreferences(own),
      hostRtt: (region) => this.hostWait(region),
      ...(hostId ? { hostId } : {}),
      group: 'official',
      includeMain: false,
    })
  }

  /**
   * Community-tier regions plus the fallback main relay for the independent community switch.
   */
  planCommunity(): RelayRegion[] | null {
    if (!this.usesNodeTokens) {
      const takesRelayTokens =
        this.features === null || this.features.includes(RELAY_TOKENS_FEATURE)
      return takesRelayTokens ? [{ id: 'main', url: this.options.main }] : null
    }
    const own = this.source.list
    if (!own) return null
    const hostId = this.options.hostId?.() ?? undefined
    const regions = hostRegions({
      main: this.options.main,
      own,
      preferred: this.resolvedPreferences(own),
      hostRtt: (region) => this.hostWait(region),
      ...(hostId ? { hostId } : {}),
      group: 'community',
      includeMain: true,
    })
    return this.plusSponsors(regions)
  }

  /** Picks the regions again, telling the host when they changed. */
  replan(): void {
    const plan = this.plan()
    const key = JSON.stringify(plan)
    if (key !== this.sentPlan) {
      this.sentPlan = key
      this.options.plan(plan)
    }
    if (this.options.planOfficial) {
      const official = this.planOfficial()
      const officialKey = JSON.stringify(official)
      if (officialKey !== this.sentOfficialPlan) {
        this.sentOfficialPlan = officialKey
        this.options.planOfficial(official)
      }
    }
    if (this.options.planCommunity) {
      const community = this.planCommunity()
      const communityKey = JSON.stringify(community)
      if (communityKey !== this.sentCommunityPlan) {
        this.sentCommunityPlan = communityKey
        this.options.planCommunity(community)
      }
    }
  }

  /**
   * What a device that reads it hears of the host's regions; null without a list. Caps entries at
   * `MAX_REGIONS`, deduplicating by `id`, preserving `main` when present, and prioritizing
   * connected official + community legs so `parseRelayRegions()` never rejects the message.
   */
  regionsMessage(
    legs: readonly (RelayRegion & {
      hostRtt: number | null
      connection?: RelayStatus['connection']
    })[],
  ): RelayRegionsMessage | null {
    const signed = this.source.signed
    if (!signed || !this.source.list) return null
    type AnnotatedLeg = {
      id: string
      hostRtt: number | null
      order: number
      connected: boolean
      isMain: boolean
      group: RelayGroup | 'main'
    }
    const byId = new Map<string, AnnotatedLeg>()
    legs.forEach((leg, order) => {
      // An older device would give a sponsor node the main relay's token.
      if (this.isSponsor(leg.url)) return
      const isMain = leg.url === this.options.main || leg.id === 'main'
      const connected = leg.connection ? leg.connection.state === 'connected' : true
      const group: RelayGroup | 'main' = isMain
        ? 'main'
        : (leg.group ?? (this.regionGroup(leg.url) === 'official' ? 'official' : 'community'))
      const existing = byId.get(leg.id)
      if (!existing || (!existing.connected && connected)) {
        byId.set(leg.id, {
          id: leg.id,
          hostRtt: this.legWait(leg),
          order: existing?.order ?? order,
          connected,
          isMain,
          group,
        })
      }
    })
    const unique = [...byId.values()].sort((a, b) => a.order - b.order)
    if (unique.length <= MAX_REGIONS) {
      return {
        type: 'relay.regions',
        list: signed,
        regions: unique.map((leg) => ({ id: leg.id, rtt: leg.hostRtt })),
      }
    }
    const compareLegs = (a: AnnotatedLeg, b: AnnotatedLeg): number => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1
      if (a.hostRtt !== null && b.hostRtt !== null && a.hostRtt !== b.hostRtt) {
        return a.hostRtt - b.hostRtt
      }
      if (a.hostRtt === null && b.hostRtt !== null) return 1
      if (a.hostRtt !== null && b.hostRtt === null) return -1
      return a.order - b.order
    }
    const mainLeg = unique.find((leg) => leg.isMain) ?? null
    const officialConnected = unique
      .filter((leg) => !leg.isMain && leg.group === 'official' && leg.connected)
      .sort(compareLegs)
    const communityConnected = unique
      .filter((leg) => !leg.isMain && leg.group !== 'official' && leg.connected)
      .sort(compareLegs)
    const officialOther = unique
      .filter((leg) => !leg.isMain && leg.group === 'official' && !leg.connected)
      .sort(compareLegs)
    const communityOther = unique
      .filter((leg) => !leg.isMain && leg.group !== 'official' && !leg.connected)
      .sort(compareLegs)

    const budget = MAX_REGIONS - (mainLeg ? 1 : 0)
    const picked: AnnotatedLeg[] = []
    const interleave = (a: readonly AnnotatedLeg[], b: readonly AnnotatedLeg[]): void => {
      let i = 0
      let j = 0
      while (picked.length < budget && (i < a.length || j < b.length)) {
        if (i < a.length && picked.length < budget) picked.push(a[i++]!)
        if (j < b.length && picked.length < budget) picked.push(b[j++]!)
      }
    }
    interleave(officialConnected, communityConnected)
    interleave(officialOther, communityOther)
    const selected = mainLeg ? [...picked, mainLeg] : picked
    selected.sort((a, b) => a.order - b.order)
    return {
      type: 'relay.regions',
      list: signed,
      regions: selected.map((leg) => ({ id: leg.id, rtt: leg.hostRtt })),
    }
  }

  /** The same of the sponsor nodes, for a device that reads it; none while they are not used. */
  sponsorsMessage(
    legs: readonly (RelayRegion & { hostRtt: number | null })[],
  ): RelaySponsorsMessage | null {
    const signed = this.sponsors?.signed
    if (!signed) return null
    const used = this.sponsorsOn ? legs.filter((leg) => this.isSponsor(leg.url)) : []
    return {
      type: 'relay.sponsors',
      list: signed,
      regions: used.slice(0, MAX_REGIONS).map((leg) => ({ id: leg.id, rtt: this.legWait(leg) })),
    }
  }

  /** A device's `relay.prefer-sponsor`, resolved against this host's own list as it plans. */
  async sponsorPreferred(deviceId: string, value: unknown): Promise<void> {
    const message = parseRelayPreferSponsor(value)
    if (!message || !(await this.sponsors?.verify(message.list))) return
    const before = this.sponsorPreferences.get(deviceId)
    this.sponsorPreferences.set(deviceId, {
      namedAt: namedSince(before?.legs ? undefined : before, message.regions, this.now()),
      connectedAt: this.now(),
      ids: message.regions,
      legs: message.rtts ? new Map(message.rtts.map(({ id, rtt }) => [id, rtt])) : null,
    })
    const online = this.noteOnline().add(deviceId)
    const away = [...this.sponsorPreferences]
      .filter(([id]) => !online.has(id))
      .sort(([, a], [, b]) => a.connectedAt - b.connectedAt)
    const over = Math.max(0, this.sponsorPreferences.size - MAX_PREFERENCES)
    for (const [id] of away.slice(0, over)) this.sponsorPreferences.delete(id)
    this.replan()
  }

  /** Marks the devices connected now as such, and names them. */
  private noteOnline(): Set<string> {
    const online = new Set(this.options.onlineDevices?.())
    for (const id of online) {
      const preference = this.sponsorPreferences.get(id)
      if (preference) preference.connectedAt = this.now()
    }
    return online
  }

  /** Whether devices hear of the regions: a host with a verified list. */
  get offered(): boolean {
    return this.source.list !== null
  }

  /** A device's `relay.prefer`: kept with its list when that verifies, and the regions picked again. */
  async preferred(deviceId: string, value: unknown): Promise<void> {
    const message = parseRelayPrefer(value)
    if (!message) return
    const verified = await this.source.verifyDetailed(message.list)
    if (!verified.ok) {
      if (verified.reason === 'stale') {
        this.options.log(
          'info',
          `Device ${deviceId} sent a stale region list (serial ${verified.serial} < ${verified.current}); ignoring`,
        )
      } else {
        this.options.log('warn', `Device ${deviceId} sent a region list that does not verify`)
      }
      return
    }
    const { list } = verified
    const regions = message.regions
      .map((id) => list.regions.find((region) => region.id === id))
      .filter((region): region is ListedRegion => region?.state === 'active')
    this.preferences.set(deviceId, {
      seenAt: this.now(),
      namedAt: namedSince(this.preferences.get(deviceId), message.regions, this.now()),
      ids: message.regions,
      list: message.list,
      serial: list.serial,
      regions,
    })
    for (const region of regions) this.ids.set(region.url, region.id)
    this.prunePreferences()
    this.savePreferences()
    this.replan()
  }

  /** A device connected: its preference is kept 30 days from now. */
  seen(deviceId: string): void {
    const sponsors = this.sponsorPreferences.get(deviceId)
    if (sponsors) sponsors.connectedAt = this.now()
    const preference = this.preferences.get(deviceId)
    if (!preference) return
    preference.seenAt = this.now()
    this.savePreferences()
  }

  /** A device was removed, and what it asked for with it. */
  forget(deviceId: string): void {
    const named = this.preferences.delete(deviceId)
    if (named) this.savePreferences()
    if (this.sponsorPreferences.delete(deviceId) || named) this.replan()
  }

  /** A sign-in to a region was made or failed. */
  hostConnected(region: RelayRegion, ok: boolean): void {
    this.stats.connected(this.idOf(region), ok)
  }

  /** A round trip on a region's control socket. */
  hostMeasured(region: RelayRegion, rtt: number): void {
    this.stats.sample(this.idOf(region), rtt)
  }

  /** A region could not be reached, or said it drains: the list is read again. */
  regionFailed(): void {
    if (!this.running) return
    this.source.failed()
    // Until the main relay said what it offers, only it gets a token; ask it again.
    if (this.features === null) void this.readFeatures().then(() => this.featuresRead())
  }

  /** A region the host is signed in to said it drains. */
  hostDrained(): void {
    if (this.running) void this.source.refresh()
  }

  // The device's side.

  /** A host's `relay.regions`, resolved through the lists this computer holds. */
  async hostRegions(hostId: string, value: unknown): Promise<void> {
    const message = parseRelayRegions(value)
    if (!message || !this.running) return
    const resolved = await this.devices.received(hostId, message)
    for (const region of resolved) this.ids.set(region.url, region.id)
    if (this.options.device) void this.times.measure(resolved)
  }

  /** A host's `relay.sponsors`, resolved the same way. */
  async hostSponsors(hostId: string, value: unknown): Promise<void> {
    const message = parseRelaySponsors(value)
    if (!message || !this.running) return
    const resolved = await this.devices.receivedSponsors(hostId, message)
    for (const region of resolved) this.ids.set(region.url, region.id)
    if (this.options.device && this.sponsorsOn) void this.times.measure(resolved)
  }

  /** A host's regions in the order to try them; null where the regions of `GET /v1` are used. */
  ranked(hostId: string): RankedRegion[] | null {
    if (!this.usesNodeTokens) return null
    return this.devices.ranked(hostId)
  }

  /** 为数据面返回优先选择 `bulk` 节点的区域列表；无健康 `bulk` 节点时回落常规节点并标记限速。 */
  rankedForData(hostId: string): { regions: RankedRegion[]; fallbackRateLimited: boolean } | null {
    if (!this.usesNodeTokens) return null
    return this.devices.rankedForData(hostId)
  }

  /** 判断指定官方中继 origin 在已验签区域清单中是否具备 `bulk: true` 大流量能力标记。 */
  regionBulk(url: string): boolean {
    return this.source.regionByUrl(url)?.bulk === true
  }

  /**
   * Active official regions from the verified signed list (including bare-IP pinned nodes with
   * their verified pins), sorted non-drained & non-cooling-down first, then cooling-down, then
   * draining, and by composite stability score within each tier. Empty while no relay token is held.
   */
  activeRegions(): RankedRegion[] {
    if (!this.listUsable) return []
    const list = this.source.list
    if (!list) return []
    const entries = list.regions
      .filter((region) => region.state === 'active')
      .map((region, order) => {
        const rtt = this.times.rtt(region)
        const failPenalty = failurePenalty(this.devices.recentFailureCount(region.url))
        const score = rtt === null ? null : effectiveRtt(rtt) + region.penaltyMs + failPenalty
        return {
          region: {
            id: region.id,
            url: region.url,
            ...(region.name !== undefined ? { name: region.name } : {}),
            ...(region.names ? { names: region.names } : {}),
            ...(region.pin ? { pin: region.pin } : {}),
            ...(region.bulk ? { bulk: true } : {}),
            ...(region.group ? { group: region.group } : {}),
            rtt,
            penaltyMs: region.penaltyMs,
          } satisfies RankedRegion,
          tier: this.devices.isDrained(region.url)
            ? 2
            : this.devices.isCoolingDown(region.url)
              ? 1
              : 0,
          score,
          unknownPenalty: region.penaltyMs + failPenalty,
          order,
        }
      })
    entries.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier
      if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score
      if (a.score === null && b.score !== null) return 1
      if (a.score !== null && b.score === null) return -1
      if (a.unknownPenalty !== b.unknownPenalty) return a.unknownPenalty - b.unknownPenalty
      return a.order - b.order
    })
    return entries.map(({ region }) => region)
  }

  /** What this device tells a host: its fastest healthy regions, once timed; only with a relay token. */
  preferMessage(): RelayPreferMessage | null {
    if (!this.listUsable) return null
    return this.devices.prefer()
  }

  /** The same of the sponsor nodes, for a host that reads it. */
  preferSponsorMessage(): RelayPreferSponsorMessage | null {
    if (!this.listUsable) return null
    return this.devices.preferSponsor()
  }

  available<T extends { url: string }>(entries: readonly T[], manual: string | null): T[] {
    return this.devices.available(entries, (entry) => entry.url, manual)
  }

  networkChanged(): void {
    if (this.running && this.options.device) this.devices.resumeRetries(true)
  }

  track(url: string, transport: Transport): void {
    if (this.isOfficialUrl(url)) this.devices.track(url, transport)
  }

  /** Records an unexpected drop or dial failure on an official relay and updates preferences if needed. */
  failed(url: string, kind: 'dropped' | 'unreachable' = 'dropped'): void {
    if (!this.isOfficialUrl(url)) return
    this.devices.recordFailure(url, kind)
    const key = this.preferKey(this.preferMessage())
    if (key !== this.sentPrefer && key !== '') {
      this.sentPrefer = key
      this.options.timesChanged(true)
    }
  }

  /** Whether an official region is currently marked as draining. */
  isDrained(url: string): boolean {
    return this.devices.isDrained(url)
  }

  /** Whether an official region is currently cooling down after recent failures. */
  isCoolingDown(url: string): boolean {
    return this.devices.isCoolingDown(url)
  }

  /**
   * Authoritative group classification of `url` from the verified signed region list:
   * `'main'` for the fallback main relay, `'official'` or `'community'` for verified listed
   * regions, or `null` when unknown.
   */
  regionGroup(url: string): RelayGroup | 'main' | null {
    if (url === this.options.main) return 'main'
    const listed = this.source.regionByUrl(url)
    return listed ? regionGroupOf(listed) : null
  }

  /** Server-reported load penalty in ms for an official region from the verified list, or 0. */
  regionPenalty(url: string): number {
    return this.devices.regionPenalty(url)
  }

  /** A relay's try ended, for the day's report; one not reached is reason to read the list. */
  dialed(url: string, outcome: 'joined' | 'unreachable' | 'answered'): void {
    if (outcome === 'answered') return
    this.stats.connected(this.idOf({ id: '', url }), outcome === 'joined')
    if (outcome === 'joined' && this.isOfficialUrl(url)) this.devices.recordJoin(url)
    if (outcome === 'unreachable') {
      this.failed(url, 'unreachable')
      this.regionFailed()
    }
  }

  /**
   * The relays the token in hand may go to: any with a relay token, or while the main relay takes
   * none; the main relay alone with the access token once it does, or before it said.
   */
  allowed(urls: string[]): string[] {
    if (!PRO_RELAY) urls = urls.filter((url) => this.regionGroup(url) !== 'official')
    if (this.usesNodeTokens) return urls
    if (this.features !== null && !this.features.includes(RELAY_TOKENS_FEATURE)) return urls
    return urls.filter((url) => url === this.options.main)
  }

  /** The relay a session went through says its region drains: tried last for a while. */
  drained(url: string): void {
    this.devices.drain(url)
    this.regionFailed()
  }

  /** The id any verified signed list or relay info gives the region at `url`, or null. */
  regionId(url: string): string | null {
    const id = this.ids.get(url) ?? this.source.regionByUrl(url)?.id
    if (id && isRegionId(id)) return id
    return url === this.options.main ? 'main' : null
  }

  /** The name any verified signed list (own or host-forwarded) gives the region at `url`, or null. */
  regionName(url: string): string | null {
    return this.source.regionByUrl(url)?.name ?? null
  }

  /** Localized name map for the region at `url` from any verified signed list, or null. */
  regionNames(url: string): Record<string, string> | null {
    return this.source.regionByUrl(url)?.names ?? null
  }

  /** Unified RTT for the official region at `url`, or null when unmeasured. */
  regionRtt(url: string): number | null {
    return this.hostRtt({ url })
  }

  // Peer to peer.

  /** The STUN servers of the verified list, as `host:port`; none while the relay is not in use. */
  stun(): string[] {
    if (!this.running || !this.options.relayOn()) return []
    return this.source.list?.stun ?? []
  }

  /** A peer to peer attempt ended, for the day's report. */
  punched(opened: boolean, reason?: P2pFailureReason): void {
    if (!this.running || !this.options.relayOn()) return
    this.stats.punched(opened, reason)
  }

  // The report.

  /** Sends the day before's report, once a day, to a main relay that takes it. */
  private async report(): Promise<void> {
    if (this.suspended()) return
    const token = this.options.relayToken()
    if (!token || !this.options.relayOn() || !this.features?.includes(REPORTS_FEATURE)) return
    const login = this.options.login?.()
    const body = this.stats.due(this.options.app)
    if (!body) return
    try {
      const response = await relayRequest(`${this.options.main}${reportsPath()}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs: REQUEST_TIMEOUT_MS,
      })
      if (response.status === 401 && login === this.options.login?.())
        this.options.unauthorized?.(token)
      // A report the relay will never take is not sent again; it tries again tomorrow.
      if (response.status < 500 && response.status !== 401 && response.status !== 429) {
        this.stats.sent(body.day)
      }
      if (response.status >= 300) {
        this.options.log(
          'warn',
          `The relay took no round trip report: it answered ${response.status}`,
        )
      }
    } catch {
      this.options.log('warn', 'Cannot send the round trip report')
    }
  }

  private idOf(region: RelayRegion): string {
    return (
      this.ids.get(region.url) ?? (region.id || (region.url === this.options.main ? 'main' : ''))
    )
  }

  private async loadPreferences(devices: PreferencesFile['devices']): Promise<void> {
    for (const [deviceId, entry] of Object.entries(devices)) {
      // Kept from a list that verified when it came; checked again rather than trusted.
      const list = await verifyRegionList(entry.list, this.options.main, this.options.keys)
      if (!list) continue
      this.source.serial.take(list.serial)
      const usable = this.source.recordVerified(list)
      const regions = entry.ids
        .map((id) => usable.regions.find((region) => region.id === id))
        .filter((region): region is ListedRegion => region?.state === 'active')
      this.preferences.set(deviceId, { ...entry, serial: list.serial, regions })
      for (const region of regions) this.ids.set(region.url, region.id)
    }
    if (this.prunePreferences()) this.savePreferences()
  }

  /** Forgets the preferences of devices not seen for 30 days; whether any went. */
  private prunePreferences(): boolean {
    const before = this.preferences.size
    const cutoff = this.now() - PREFERENCE_TTL_MS
    for (const [deviceId, preference] of this.preferences) {
      if (preference.seenAt < cutoff) this.preferences.delete(deviceId)
    }
    const byAge = [...this.preferences.entries()].sort((a, b) => b[1].seenAt - a[1].seenAt)
    for (const [deviceId] of byAge.slice(MAX_PREFERENCES)) this.preferences.delete(deviceId)
    const changed = this.preferences.size !== before
    if (changed) this.replan()
    return changed
  }

  private savePreferences(): void {
    const devices: PreferencesFile['devices'] = {}
    for (const [deviceId, { seenAt, namedAt, ids, list }] of this.preferences) {
      devices[deviceId] = { seenAt, namedAt, ids, list }
    }
    this.files.preferences.save({ version: 1, devices })
  }
}

function parsePreferences(value: unknown): PreferencesFile['devices'] {
  const devices: PreferencesFile['devices'] = {}
  if (typeof value !== 'object' || value === null) return devices
  for (const [deviceId, entry] of Object.entries(value)) {
    const { seenAt, namedAt, ids, list } = (entry ?? {}) as Record<string, unknown>
    const signed = parseSignedRegionList(list)
    if (!DEVICE_ID.test(deviceId) || typeof seenAt !== 'number' || !signed) continue
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) continue
    devices[deviceId] = {
      seenAt,
      // Older versions did not keep it.
      namedAt: typeof namedAt === 'number' ? namedAt : seenAt,
      ids: ids.slice(0, 2) as string[],
      list: signed,
    }
  }
  return devices
}
