// A client's region list and what it measured: the main relay's signed list for this client's
// location, read again every 10 minutes with its ETag and at once when a region fails; the round
// trip to each region, measured while the client is in the foreground; and, as a device, the
// regions each host is signed in to with the host's leg, ranked by the whole path. Shared by the
// remote host, the web client and their tests; the caller brings the network.

import { PRO_RELAY } from '@shared/yuyu/features'
import { PathTimes, roundTrips, WAIT_WEIGHT, WAITS_LEAST } from './paths'
import {
  availableRelays,
  relayEvent,
  RELAY_STABLE_MS,
  type RelayEvent,
  type RelayHistory,
  type SavedRelayHistory,
} from './relay-rest'
import type { Transport } from './transport'
import { pingPath, regionsPath, type RelayRegion } from './relay'
import {
  MEASURE_EVERY_MS,
  MEASURE_RETRY_MS,
  PREFERRED_REGIONS,
  REGIONS_CHECK_MS,
  REGIONS_RETRY_GAP_MS,
  RegionSerial,
  asRelay,
  DRAINED_MS,
  fastestRegions,
  parseSignedRegionList,
  rankRegions,
  regionGroupOf,
  serializeRelayPreference,
  verifyRegionList,
  type HostLegRegion,
  type ListedRegion,
  type RankedRegion,
  type RegionList,
  type RelayPreferMessage,
  type RelayPreferSponsorMessage,
  type RelayPreference,
  type RelayRegionsMessage,
  type SignedRegionList,
} from './relay-regions'

type Log = (level: 'info' | 'warn' | 'error', message: string) => void

/** What a read of `GET /v1/regions` answered: 304 when the ETag still holds. */
export interface RegionListAnswer {
  status: number
  etag: string | null
  body: unknown
  personalized?(): boolean
}

/** The list kept between runs, verified again when it is read back. */
export interface SavedRegionList {
  signed: SignedRegionList
  etag: string | null
  /** The newest serial seen, of any list. */
  serial: number
}

export function parseSavedRegionList(value: unknown): SavedRegionList | null {
  if (typeof value !== 'object' || value === null) return null
  const { signed, etag, serial } = value as Record<string, unknown>
  const list = parseSignedRegionList(signed)
  if (!list || (etag !== null && typeof etag !== 'string')) return null
  if (typeof serial !== 'number' || !Number.isSafeInteger(serial)) return null
  return { signed: list, etag, serial }
}

export interface SponsorSourceOptions {
  main: string
  keys?: Readonly<Record<string, string>>
  saved?: SavedRegionList | null
  save?(saved: SavedRegionList): void
  /** A peer proved that our own list is out of date. */
  advanced?(list: RegionList): void
}

/**
 * The list of nodes sponsors share, which comes beside the main relay's own list. It has its own
 * signature, serial and place on disk, so a bad one costs the official regions nothing, nor the
 * other way round.
 */
export class SponsorSource {
  list: RegionList | null = null
  signed: SignedRegionList | null = null
  readonly serial = new RegionSerial()
  /** The nodes of every verified list seen, by origin, the newest list's first. */
  private readonly known = new Map<string, { region: ListedRegion; serial: number }>()

  constructor(readonly options: SponsorSourceOptions) {}

  // Keep the signed nodes across restarts, but get the plan from this login.
  needsPoolRefresh = false

  clearPoolPreference(): void {
    for (const region of this.list?.regions ?? []) {
      if (region.proPool) {
        delete region.proPool
        this.needsPoolRefresh = true
      }
    }
  }

  async load(): Promise<void> {
    const { saved } = this.options
    if (!saved) return
    this.serial.take(saved.serial)
    const list = await this.parse(saved.signed)
    if (!list || list.serial < this.serial.current) return
    this.list = this.record(list)
    this.signed = saved.signed
    this.clearPoolPreference()
  }

  /** Takes the list as this client's own: whether it is new; null when it is refused. */
  async take(value: unknown, personalized: () => boolean = () => false): Promise<boolean | null> {
    const signed = parseSignedRegionList(value)
    const list = signed && (await this.parse(signed))
    if (!signed || !list || !this.serial.take(list.serial)) return null
    const same =
      !this.needsPoolRefresh &&
      this.signed?.payload === signed.payload &&
      this.signed.signature === signed.signature
    this.list = this.record(list)
    this.needsPoolRefresh = false
    if (!personalized()) this.clearPoolPreference()
    this.signed = signed
    this.options.save?.({ signed, etag: null, serial: this.serial.current })
    return !same
  }

  /** A list a host or a device forwarded, for the nodes it names. */
  async verify(value: unknown): Promise<RegionList | null> {
    const list = await this.parse(value)
    const before = this.serial.current
    if (!list || !this.serial.take(list.serial)) return null
    if (list.serial > before) this.options.advanced?.(list)
    return this.record(list)
  }

  regionByUrl(url: string): ListedRegion | null {
    return this.known.get(url)?.region ?? null
  }

  // A forwarded list may have the same serial and belong to a different account.
  proPool(url: string): ListedRegion['proPool'] {
    const regions = this.list?.regions
    if (!regions) return undefined
    const local = regions.find((region) => region.url === url)
    return (
      local?.proPool ??
      (this.known.has(url) && regions.some((region) => region.proPool) ? 'sponsor' : undefined)
    )
  }

  private parse(value: unknown): Promise<RegionList | null> {
    return verifyRegionList(value, this.options.main, this.options.keys, 'sponsors')
  }

  private record(list: RegionList): RegionList {
    for (const region of list.regions) {
      const previous = this.known.get(region.url)
      if (!previous || list.serial >= previous.serial) {
        this.known.set(region.url, { region, serial: list.serial })
      }
    }
    return list
  }
}

export interface RegionSourceOptions {
  /** The main relay's origin. */
  main: string
  /** Reads the list, sending `If-None-Match` with `etag` when there is one; rejects offline. */
  fetchList(url: string, etag: string | null, pin?: string): Promise<RegionListAnswer>
  /**
   * Optional fallback endpoints (such as cached active regional nodes with verified pins) tried
   * when reading `GET /v1/regions` from `main` fails. Responses are verified against `keys` and
   * the monotonic serial before acceptance.
   */
  fallbackUrls?(): { url: string; pin?: string }[]
  /** Takes the sponsors' list that comes in the same answer; absent, it is passed over. */
  sponsors?: SponsorSource
  keys?: Readonly<Record<string, string>>
  /** What a run before kept. */
  saved?: SavedRegionList | null
  save?(saved: SavedRegionList): void
  /** The list changed. */
  changed(): void
  /** The current login's verified Remote Desktop route changed or was withdrawn. */
  rdChanged?(): void
  log: Log
  checkMs?: number
  retryGapMs?: number
  now?: () => number
}

interface RdLogin {
  session: string
  /** Only an authenticated main response can populate this view. Never restored from disk. */
  view: {
    list: RegionList
    checkedSerial: number
    etag: string | null
    regions: ListedRegion[]
    suspended?: boolean
  } | null
}

class TemporaryRegionFailure extends Error {}

/** Outcome of verifying a peer-forwarded region list against signing keys and serial floor. */
export type RegionListVerifyResult =
  | { ok: true; list: RegionList }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'stale'; serial: number; current: number }

/** The main relay's list for this client, kept current. */
export class RegionSource {
  list: RegionList | null = null
  signed: SignedRegionList | null = null
  readonly serial = new RegionSerial()
  private etag: string | null = null
  private rdLogin: RdLogin | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private reading: Promise<void> | null = null
  private lastRead = -Infinity
  /** Whether it reads at all: only while the relay may be used. */
  private running = false
  /** Official regions from every verified signed list seen (own or peer-forwarded), by origin. */
  private readonly known = new Map<string, { region: ListedRegion; serial: number }>()
  private readonly now: () => number

  constructor(readonly options: RegionSourceOptions) {
    this.now = options.now ?? Date.now
  }

  get main(): string {
    return this.options.main
  }

  /** Only existing viewers may use their unexpired credentials until main answers again. */
  get rdSuspended(): boolean {
    return this.rdLogin?.view?.suspended === true
  }

  /** Forget the ETag even across a sign-out followed by the same login. */
  setRdSession(session: string | null): void {
    if ((this.rdLogin?.session ?? null) === session) return
    const login = session ? { session, view: null } : null
    this.rdLogin = login
    this.etag = null
    this.options.rdChanged?.()
    if (login && this.running) {
      void Promise.resolve(this.reading).then(() => {
        if (login === this.rdLogin) void this.refresh()
      })
    }
  }

  rdRegions(session: string): readonly ListedRegion[] {
    const login = this.rdLogin
    if (!login || login.session !== session) return []
    const view = login.view
    const sponsors = this.options.sponsors
    if (
      !view ||
      !sponsors ||
      (!view.suspended && view.list !== sponsors.list) ||
      view.checkedSerial < sponsors.serial.current
    )
      return []
    return view.regions
  }

  /** A newer peer list may only narrow existing routes. A new dial still needs main. */
  restrictRd(peer: RegionList): void {
    const login = this.rdLogin
    const view = login?.view
    if (!login || !view || peer.serial <= view.checkedSerial) return
    const regions = view.regions.filter((current) => {
      const next = peer.regions.find((region) => region.id === current.id)
      return (
        next?.rd &&
        current.rd &&
        next.url === current.url &&
        next.pin === current.pin &&
        next.rd.generation === current.rd.generation &&
        next.rd.port === current.rd.port &&
        next.rd.maxStreams === current.rd.maxStreams
      )
    })
    this.setRdView(login, { ...view, checkedSerial: peer.serial, regions, etag: null })
  }

  /** Never accept a fallback, a peer's list or an old login's in-flight response. */
  async revalidateRd(session: string): Promise<readonly ListedRegion[]> {
    const login = this.rdLogin
    if (!this.running || !login || login.session !== session) return []
    await (this.reading ?? this.read(true))
    if (
      !this.running ||
      login !== this.rdLogin ||
      this.rdSuspended ||
      login.view?.list.serial !== login.view?.checkedSerial
    )
      return []
    return this.rdRegions(session)
  }

  private setRdView(login: RdLogin, view: RdLogin['view']): void {
    if (this.rdLogin !== login) return
    const previous = login.view
    login.view = view
    if (previous?.regions.length || view?.regions.length) this.options.rdChanged?.()
  }

  /** Takes back what a run before kept, when it still verifies. */
  async load(): Promise<void> {
    const saved = this.options.saved
    if (!saved) return
    this.serial.take(saved.serial)
    const list = await verifyRegionList(saved.signed, this.main, this.options.keys)
    if (!list || list.serial < this.serial.current || this.list) return
    this.list = this.recordVerified(list)
    this.signed = saved.signed
    this.etag = saved.etag
  }

  /** Reads now, then every 10 minutes, until stopped. */
  start(): void {
    if (this.running) return
    this.running = true
    if (!this.reading) void this.read()
  }

  /** Reads no more until started again; the list held stays. */
  stop(): void {
    this.running = false
    this.options.sponsors?.clearPoolPreference()
    this.setRdSession(null)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** A region could not be reached, or said it drains: reads now, unless it just did. */
  failed(): void {
    if (!this.running || this.reading) return
    if (this.now() - this.lastRead < (this.options.retryGapMs ?? REGIONS_RETRY_GAP_MS)) return
    void this.read()
  }

  /** Reads now whatever the gap, resolving once it is read. */
  refresh(): Promise<void> {
    if (!this.running) return Promise.resolve()
    return this.reading ?? this.read()
  }

  /**
   * A list a host or a device forwarded, for the regions it names: verified, and refused below
   * the newest serial, distinguishing signature/format failures from stale serials. A newer serial
   * than this client's own list means the main relay has a newer one for here too, which is read
   * now.
   */
  async verifyDetailed(value: unknown): Promise<RegionListVerifyResult> {
    const list = await verifyRegionList(value, this.main, this.options.keys)
    if (!list) return { ok: false, reason: 'invalid' }
    const current = this.serial.current
    if (!this.serial.take(list.serial)) {
      return { ok: false, reason: 'stale', serial: list.serial, current }
    }
    if (this.list && list.serial > this.list.serial) this.failed()
    return { ok: true, list: this.recordVerified(list) }
  }

  /**
   * A list a host or a device forwarded, for the regions it names: verified, and refused below
   * the newest serial. A newer serial than this client's own list means the main relay has a
   * newer one for here too, which is read now.
   */
  async verify(value: unknown): Promise<RegionList | null> {
    const result = await this.verifyDetailed(value)
    return result.ok ? result.list : null
  }

  /** Remember all verified tiers to reject stale endpoints, and return only usable regions. */
  recordVerified(list: RegionList): RegionList {
    for (const region of list.regions) {
      const previous = this.known.get(region.url)
      if (!previous || list.serial >= previous.serial) {
        this.known.set(region.url, { region, serial: list.serial })
      }
    }
    if (PRO_RELAY) return list
    return {
      ...list,
      regions: list.regions.filter((region) => regionGroupOf(region) !== 'official'),
    }
  }

  /**
   * Looks up a verified official region by origin across the current list and any previously
   * verified lists (including host-forwarded `relay.regions`), preferring the newest serial.
   */
  regionByUrl(url: string): ListedRegion | null {
    return this.officialByUrl(url) ?? this.options.sponsors?.regionByUrl(url) ?? null
  }

  private officialByUrl(url: string): ListedRegion | null {
    const currentList = this.list
    const current = currentList?.regions.find((region) => region.url === url) ?? null
    const cached = this.known.get(url) ?? null
    if (current && cached) {
      return cached.serial > currentList!.serial ? cached.region : current
    }
    return current ?? cached?.region ?? null
  }

  private read(mainOnly = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.lastRead = this.now()
    this.reading = (async () => {
      try {
        await this.fetch(mainOnly)
      } catch (error) {
        // The list kept stays.
        this.options.log('warn', `Cannot read the relay regions: ${(error as Error).message}`)
      }
      this.reading = null
      if (!this.running) return
      this.timer = setTimeout(() => {
        this.timer = null
        void this.read()
      }, this.options.checkMs ?? REGIONS_CHECK_MS)
    })()
    return this.reading
  }

  private async fetch(mainOnly: boolean): Promise<void> {
    const login = this.rdLogin
    try {
      // A run before that knew no sponsors' list kept the ETag of an answer that had one.
      const { sponsors } = this.options
      const etag = login
        ? (login.view?.etag ?? null)
        : sponsors && (!sponsors.signed || sponsors.needsPoolRefresh)
          ? null
          : this.etag
      await this.fetchFrom(this.main, etag, undefined, true)
      return
    } catch (primaryError) {
      if (login && primaryError instanceof TemporaryRegionFailure) {
        if (login.view && !login.view.suspended)
          this.setRdView(login, { ...login.view, suspended: true })
      } else if (login) this.setRdView(login, null)
      if (mainOnly) return
      const fallbacks = this.options.fallbackUrls?.() ?? []
      const seen = new Set<string>([this.main])
      for (const fallback of fallbacks) {
        if (seen.has(fallback.url)) continue
        seen.add(fallback.url)
        try {
          await this.fetchFrom(fallback.url, null, fallback.pin, false)
          return
        } catch {
          // Try the next cached regional node.
        }
      }
      throw primaryError
    }
  }

  private async fetchFrom(
    origin: string,
    etag: string | null,
    pin: string | undefined,
    isMain: boolean,
  ): Promise<void> {
    const login = this.rdLogin
    let answer: RegionListAnswer
    try {
      answer = await this.options.fetchList(`${origin}${regionsPath()}`, etag, pin)
    } catch (error) {
      throw new TemporaryRegionFailure(error instanceof Error ? error.message : 'unreachable')
    }
    if (login !== this.rdLogin) return
    if (answer.status === 429 || (answer.status >= 500 && answer.status < 600))
      throw new TemporaryRegionFailure(`it answered ${answer.status}`)
    if (answer.status === 304) {
      if (
        isMain &&
        login &&
        (!etag || login.view?.etag !== etag || (answer.etag && answer.etag !== etag))
      ) {
        this.setRdView(login, null)
      } else if (isMain && login?.view?.suspended) {
        this.setRdView(login, { ...login.view, suspended: false })
      }
      return
    }
    // A relay without the list answers 404: the regions of `GET /v1` stay in use.
    if (answer.status !== 200) throw new Error(`it answered ${answer.status}`)
    const { sponsors } = this.options
    const offered = (answer.body as { sponsors?: unknown } | null | undefined)?.sponsors
    const taken =
      sponsors && offered !== undefined
        ? await sponsors.take(offered, isMain ? answer.personalized : undefined)
        : false
    if (login !== this.rdLogin) return
    if (taken === null) this.options.log('warn', 'The sponsor relay list was refused')
    if (!isMain && login?.view && sponsors?.list && sponsors.list !== login.view.list) {
      // A mirror can replace the ordinary list, but cannot validate the main relay's ETag.
      login.view.etag = null
      this.restrictRd(sponsors.list)
    }
    try {
      const own = await this.takeOfficial(answer, isMain && taken !== null, taken === true)
      if (isMain && login) {
        if (
          !sponsors?.list ||
          offered === undefined ||
          taken === null ||
          sponsors.list.serial < sponsors.serial.current
        ) {
          this.setRdView(login, null)
          return
        }
        const { list } = sponsors
        const regions = list.regions.filter((region) => {
          if (!region.rd) return false
          const endpoint = new URL(region.url)
          endpoint.port = String(region.rd.port)
          return !own.regions.some(
            ({ id, url }) => id === region.id || url === region.url || url === endpoint.origin,
          )
        })
        // Never send a wildcard or a set of validators for an account-specific view.
        const validator = answer.etag && /^"[^"]+"$/.test(answer.etag) ? answer.etag : null
        this.setRdView(login, { list, checkedSerial: list.serial, regions, etag: validator })
      }
    } catch (error) {
      if (taken) this.options.changed()
      throw error
    }
  }

  private async takeOfficial(
    answer: RegionListAnswer,
    keepEtag: boolean,
    sponsorsChanged: boolean,
  ): Promise<RegionList> {
    const signed = parseSignedRegionList(answer.body)
    const list = signed && (await verifyRegionList(signed, this.main, this.options.keys))
    if (!signed || !list) throw new Error('the list does not verify')
    if (!this.serial.take(list.serial)) {
      throw new Error(`its serial ${list.serial} is below ${this.serial.current}`)
    }
    const same =
      this.signed?.payload === signed.payload && this.signed.signature === signed.signature
    this.list = this.recordVerified(list)
    this.signed = signed
    // Keep main's ETag when all of its answer was taken; clear a stale one when updated otherwise.
    const nextEtag = keepEtag ? answer.etag : same && !sponsorsChanged ? this.etag : null
    this.etag = nextEtag
    this.options.save?.({ signed, etag: nextEtag, serial: this.serial.current })
    if (!same || sponsorsChanged) this.options.changed()
    return list
  }
}

/**
 * Times a region: one request to open the connection, then the round trip of a second on it.
 * Null when either fails.
 */
export async function timeRegion(
  ping: () => Promise<void>,
  now: () => number = Date.now,
): Promise<number | null> {
  try {
    await ping()
    const start = now()
    await ping()
    return Math.max(0, Math.round(now() - start))
  } catch {
    return null
  }
}

/** The pause between the round trips that tell how many of them a region holds up. */
const WAITS_GAP_MS = 200

export interface RegionTimesOptions {
  /** One `GET /v1/ping` on the region, through its pin when it has one; rejects when it fails. */
  ping(region: RelayRegion, url: string, reachabilityOnly?: boolean): Promise<void>
  /** Whether to time enough round trips to each region to tell how many it holds up. */
  waits?: boolean
  /** Whether measuring may happen now: in the foreground. */
  active?(): boolean
  /** A region was timed, or could not be. */
  measured?(region: RelayRegion, rtt: number | null): void
  /** The round trips changed. */
  changed(): void
  everyMs?: number
  /** How many regions are timed at once. */
  concurrency?: number
  now?: () => number
}

/** This device's leg to each region: the last round trip timed, by origin. */
export class RegionTimes {
  private readonly times = new Map<string, { rtt: number | null; at: number }>()
  /** What is usual of many round trips in a row, and how much longer one takes on average. */
  private readonly waits = new Map<string, { usual: number; extra: number }>()
  /** When those may be timed again; never while they are. */
  private readonly waitsDue = new Map<string, number>()
  /** 记录正在进行中的测速批次，避免重复探测并让手动重测等待刚启动的新清单探测完成。 */
  private readonly inflight = new Map<string, Promise<void>>()
  private readonly now: () => number

  constructor(readonly options: RegionTimesOptions) {
    this.now = options.now ?? Date.now
  }

  rtt(region: { url: string }): number | null {
    return this.times.get(region.url)?.rtt ?? null
  }

  /**
   * How long somebody waits for a round trip to a region, for choosing one: with what it is held
   * up on average, as where packets are lost. `live` is a round trip known otherwise.
   */
  wait(region: { url: string }, live: number | null = null): number | null {
    const known = this.waits.get(region.url)
    const rtt = this.rtt(region)
    const usual = live ?? (rtt === null ? null : (known?.usual ?? rtt))
    return usual === null ? null : Math.round(usual + (known?.extra ?? 0) * WAIT_WEIGHT)
  }

  /** Whether the last try to time a region failed, unlike one never tried. */
  failed(region: { url: string }): boolean {
    return this.times.get(region.url)?.rtt === null
  }

  /**
   * Times the regions not timed within the last few hours, those that failed after a few minutes,
   * or all of them with `all`, as for a new list; skipped while in the background. How many round
   * trips they hold up is found out after that, which nobody waits for.
   */
  async measure(regions: readonly RelayRegion[], all = false): Promise<void> {
    if (this.options.active && !this.options.active()) return
    await this.timeOnce(regions, all)
    if (this.options.waits) void this.timeWaits(regions)
  }

  private async timeOnce(regions: readonly RelayRegion[], all: boolean): Promise<void> {
    const waiting: Promise<void>[] = []
    const due: RelayRegion[] = []
    const seen = new Set<string>()
    for (const region of regions) {
      if (seen.has(region.url)) continue
      seen.add(region.url)
      const pending = this.inflight.get(region.url)
      if (pending) {
        waiting.push(pending)
        continue
      }
      if (all || !this.fresh(region)) due.push(region)
    }
    if (due.length === 0) {
      if (waiting.length > 0) await Promise.all(waiting)
      return
    }
    let done!: () => void
    const batch = new Promise<void>((resolve) => {
      done = resolve
    })
    for (const region of due) this.inflight.set(region.url, batch)
    let next = 0
    let changed = false
    const worker = async (): Promise<void> => {
      while (next < due.length) {
        const region = due[next++]!
        const rtt = await timeRegion(
          () => this.options.ping(region, `${region.url}${pingPath()}`),
          this.now,
        )
        const before = this.times.get(region.url)?.rtt ?? null
        this.times.set(region.url, { rtt, at: this.now() })
        this.options.measured?.(region, rtt)
        if (rtt !== before) changed = true
      }
    }
    try {
      const workers = Math.min(due.length, this.options.concurrency ?? 4)
      await Promise.all(Array.from({ length: workers }, worker))
      if (changed) this.options.changed()
    } finally {
      for (const region of due) this.inflight.delete(region.url)
      done()
    }
    if (waiting.length > 0) await Promise.all(waiting)
  }

  private async timeWaits(regions: readonly RelayRegion[]): Promise<void> {
    const due = regions.filter(
      (region) => this.rtt(region) !== null && (this.waitsDue.get(region.url) ?? 0) <= this.now(),
    )
    for (const { url } of due) this.waitsDue.set(url, Infinity)
    const every = this.options.everyMs ?? MEASURE_EVERY_MS
    let next = 0
    let changed = false
    const worker = async (): Promise<void> => {
      while (next < due.length) {
        const region = due[next++]!
        const before = this.wait(region)
        const known = await this.manyOf(region)
        if (known) this.waits.set(region.url, known)
        this.waitsDue.set(region.url, this.now() + (known ? every : MEASURE_RETRY_MS))
        if (this.wait(region) !== before) changed = true
      }
    }
    const workers = Math.min(due.length, this.options.concurrency ?? 4)
    await Promise.all(Array.from({ length: workers }, worker))
    if (changed) this.options.changed()
  }

  /** Times round trips to a region one after the other; null when one fails. */
  private async manyOf(region: RelayRegion): Promise<{ usual: number; extra: number } | null> {
    const took: number[] = []
    for (let i = 0; i < WAITS_LEAST; i++) {
      await new Promise<void>((resolve) => void setTimeout(resolve, WAITS_GAP_MS))
      if (this.options.active && !this.options.active()) return null
      const start = this.now()
      try {
        await this.options.ping(region, `${region.url}${pingPath()}`)
      } catch {
        return null
      }
      took.push(this.now() - start)
    }
    return roundTrips(took)
  }

  /** Whether a region was timed within the last few hours, or failed within the last minutes. */
  fresh(region: RelayRegion): boolean {
    const last = this.times.get(region.url)
    if (!last) return false
    const every = this.options.everyMs ?? MEASURE_EVERY_MS
    return this.now() - last.at < (last.rtt === null ? Math.min(every, MEASURE_RETRY_MS) : every)
  }
}

export interface DeviceRegionsOptions {
  source: RegionSource
  times: RegionTimes
  /** Whether regions with a pin may be used: never in a browser. */
  pinned: boolean
  history?: RelayHistory
  saveHistory?(history: SavedRelayHistory): void
  restChanged?(): void
  /** Initial client relay preference; defaults to automatic fastest-path selection. */
  preference?: RelayPreference
  /** How long a region that said it drains is tried last. */
  drainedMs?: number
  /** Optional shared PathTimes tracking relay failures and cooldowns by region URL. */
  pathTimes?: PathTimes
  /** Whether sponsor nodes are used now; never, when absent. */
  sponsorsOn?(): boolean
  now?: () => number
}

/** As a device: what each host said of its regions, ranked by composite stability score. */
export class DeviceRegions {
  private readonly hosts = new Map<string, HostLegRegion[]>()
  private readonly sponsorHosts = new Map<string, HostLegRegion[]>()
  private readonly drained = new Map<string, number>()
  private readonly pathTimes: PathTimes
  private readonly now: () => number
  private history: RelayHistory
  private running = false
  private retryTimer?: ReturnType<typeof setTimeout>
  private readonly retrying = new Map<string, symbol>()
  private preference: RelayPreference

  constructor(readonly options: DeviceRegionsOptions) {
    this.now = options.now ?? Date.now
    this.history = options.history ?? {}
    this.preference = options.preference ?? { kind: 'automatic' }
    this.pathTimes = options.pathTimes ?? new PathTimes(this.now)
  }

  private record(event: RelayEvent): void {
    if (event.kind !== 'network') this.retrying.delete(event.url)
    this.history = relayEvent(this.history, this.options.source.main, event, this.now())
    this.options.saveHistory?.({ version: 1, nodes: this.history })
    this.scheduleRetry()
  }

  recordFailure(url: string, kind: 'dropped' | 'unreachable' = 'dropped'): void {
    this.pathTimes.failed(url)
    if (kind === 'dropped' && this.isDrained(url)) return
    this.record({ kind, url })
  }

  recordJoin(url: string): void {
    const retry = this.retrying.has(url)
    this.record({ kind: 'joined', url, retry })
    if (retry) this.options.restChanged?.()
  }

  /** A comparison can briefly join the same node as a session. Time each socket separately. */
  track(url: string, transport: Pick<Transport, 'onClose'>): void {
    const since = this.now()
    let done = false
    const stable = (): void => {
      if (done || this.now() - since < RELAY_STABLE_MS) return
      done = true
      const resting = (this.history[url]?.until ?? 0) > this.now()
      this.record({ kind: 'stable', url, since })
      if (resting) this.options.restChanged?.()
    }
    const timer = setTimeout(stable, RELAY_STABLE_MS)
    transport.onClose(() => {
      clearTimeout(timer)
      stable()
    })
  }

  /** A retry only tests reachability. It neither supplies an RTT nor counts as a join. */
  resumeRetries(networkChanged = false): void {
    this.running = true
    const now = this.now()
    const due = Object.entries(this.history).filter(
      ([, node]) => node.until > 0 && (networkChanged || node.until <= now),
    )
    if (networkChanged) {
      this.retrying.clear()
      this.record({ kind: 'network' })
    }
    for (const [url] of due) {
      const region = this.regionByUrl(url)
      if (
        !region ||
        region.state !== 'active' ||
        (region.pin && !this.options.pinned) ||
        (region.operator === 'sponsor' && !this.options.sponsorsOn?.())
      )
        continue
      void this.retry(asRelay(region))
    }
    this.scheduleRetry()
    if (due.length) this.options.restChanged?.()
  }

  pauseRetries(): void {
    this.running = false
    clearTimeout(this.retryTimer)
    this.retrying.clear()
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer)
    if (!this.running) return
    let next = Infinity
    const now = this.now()
    for (const { until } of Object.values(this.history)) {
      if (until > now) next = Math.min(next, until)
    }
    if (next < Infinity) this.retryTimer = setTimeout(() => this.resumeRetries(), next - now)
  }

  private async retry(region: RelayRegion): Promise<void> {
    const { url } = region
    if (this.retrying.has(url)) return
    const attempt = Symbol()
    this.retrying.set(url, attempt)
    let reached = true
    try {
      await this.options.times.options.ping(region, url + pingPath(), true)
    } catch {
      reached = false
    }
    // A network change, sign-out or a newer outcome supersedes this request.
    if (this.retrying.get(url) !== attempt) return
    this.record(reached ? { kind: 'reachable', url } : { kind: 'unreachable', url, retry: true })
    this.options.restChanged?.()
  }

  available<T>(candidates: readonly T[], urlOf: (entry: T) => string, manual: string | null): T[] {
    return availableRelays(
      candidates,
      urlOf,
      this.history,
      this.options.source.main,
      manual,
      this.now(),
      this.retrying,
    )
  }

  private usable<T extends { id: string; url: string }>(regions: T[]): T[] {
    const pref = this.preference
    const manual = pref.kind === 'official' ? regions.find((r) => r.id === pref.id)?.url : null
    return this.available(regions, (r) => r.url, manual ?? null)
  }

  /** Number of recent failures recorded for the official relay at `url` within FAILURE_WINDOW_MS. */
  recentFailureCount(url: string): number {
    return this.pathTimes.recentFailureCount(url)
  }

  /** Whether the official relay at `url` is currently in drop or repeated-failure cooldown. */
  isCoolingDown(url: string): boolean {
    return this.pathTimes.isCoolingDown(url)
  }

  /** Whether the official relay at `url` is in extended repeated-failure cooldown (15 min). */
  isRepeatedFailureCoolingDown(url: string): boolean {
    return this.pathTimes.isRepeatedFailureCoolingDown(url)
  }

  /** Server-reported load penalty in ms for `url` from the newest verified list, or 0. */
  regionPenalty(url: string): number {
    return this.options.source.regionByUrl(url)?.penaltyMs ?? 0
  }

  /** Current client relay preference. */
  getPreference(): RelayPreference {
    return this.preference
  }

  /** Updates the client relay preference; returns true when the effective value changed. */
  setPreference(next: RelayPreference): boolean {
    if (serializeRelayPreference(this.preference) === serializeRelayPreference(next)) {
      return false
    }
    this.preference = next
    return true
  }

  /**
   * A host's `relay.regions`: its list verified, each region resolved through that list or this
   * device's own; regions this device cannot use are left out. The regions resolved, which may
   * need timing.
   */
  async received(host: string, message: RelayRegionsMessage): Promise<RelayRegion[]> {
    const { source } = this.options
    const forwarded = await source.verify(message.list)
    return this.resolve(this.hosts, host, message, forwarded, source.list)
  }

  /** A host's `relay.sponsors`, as `received` takes its `relay.regions`. */
  async receivedSponsors(
    host: string,
    message: Omit<RelayRegionsMessage, 'type'>,
  ): Promise<RelayRegion[]> {
    const { sponsors } = this.options.source.options
    if (!sponsors) return []
    const forwarded = await sponsors.verify(message.list)
    return this.resolve(this.sponsorHosts, host, message, forwarded, sponsors.list)
  }

  private resolve(
    hosts: Map<string, HostLegRegion[]>,
    host: string,
    message: Omit<RelayRegionsMessage, 'type'>,
    forwarded: RegionList | null,
    own: RegionList | null,
  ): RelayRegion[] {
    const lists = [forwarded, own].filter((list): list is RegionList => list !== null)
    const resolved: HostLegRegion[] = []
    for (const { id, rtt } of message.regions) {
      let region: ListedRegion | undefined
      for (const list of lists) {
        region = list.regions.find((entry) => entry.id === id)
        if (region) break
      }
      if (!region || region.state !== 'active') continue
      if (region.pin && !this.options.pinned) continue
      resolved.push({ ...asRelay(region), hostRtt: rtt, penaltyMs: region.penaltyMs })
    }
    // A list that did not verify leaves what the host said before, unless this one resolved.
    if (resolved.length > 0 || forwarded) hosts.set(host, resolved)
    return resolved
  }

  /** Refreshes each host leg's server load penalty from the newest verified signed list. */
  private withLatestPenalty(regions: readonly HostLegRegion[]): HostLegRegion[] {
    return regions.map((region) => ({
      ...region,
      proPool: this.options.source.options.sponsors?.proPool(region.url),
      penaltyMs: this.options.source.regionByUrl(region.url)?.penaltyMs ?? region.penaltyMs ?? 0,
    }))
  }

  /** The regions the host is signed in to, with its sponsor nodes while those are used. */
  private regionsOf(host: string): HostLegRegion[] | null {
    const regions = this.hosts.get(host)
    if (!regions) return null
    const sponsors = this.options.sponsorsOn?.() ? this.sponsorHosts.get(host) : undefined
    return sponsors ? [...regions, ...sponsors] : regions
  }

  /** The host's regions in the order to try them; null before the host said. */
  ranked(host: string): RankedRegion[] | null {
    const regions = this.regionsOf(host)
    if (!regions) return null
    const now = this.now()
    const ranked = rankRegions(
      this.withLatestPenalty(this.usable(regions)),
      (region) => this.options.times.wait(region),
      { failures: (region) => this.pathTimes.recentFailureCount(region.url) },
    )
    const drained = (region: RelayRegion): boolean => (this.drained.get(region.url) ?? 0) > now
    const cooling = (region: RelayRegion): boolean => this.pathTimes.isCoolingDown(region.url)
    const healthy = ranked.filter((region) => !drained(region) && !cooling(region))
    const coolingDown = ranked.filter((region) => !drained(region) && cooling(region))
    const draining = ranked.filter(drained)
    if (this.preference.kind === 'official') {
      const targetId = this.preference.id
      const index = healthy.findIndex(
        (region) =>
          region.id === targetId ||
          (targetId === 'main' && region.url === this.options.source.main),
      )
      if (index > 0) {
        const chosen = healthy[index]!
        healthy.splice(index, 1)
        healthy.unshift(chosen)
      }
    }
    return [...healthy, ...coolingDown, ...draining]
  }

  /**
   * Data Lane relay ranking: prefers healthy bulk nodes first, then cooling-down bulk nodes,
   * falling back to regular active nodes (with `fallbackRateLimited: true`) when none are usable.
   */
  rankedForData(host: string): { regions: RankedRegion[]; fallbackRateLimited: boolean } | null {
    const regions = this.regionsOf(host)
    if (!regions) return null
    const now = this.now()
    const ranked = rankRegions(
      this.withLatestPenalty(this.usable(regions)),
      (region) => this.options.times.wait(region),
      {
        preferBulk: true,
        failures: (region) => this.pathTimes.recentFailureCount(region.url),
      },
    )
    const drained = (region: RelayRegion): boolean => (this.drained.get(region.url) ?? 0) > now
    const cooling = (region: RelayRegion): boolean => this.pathTimes.isCoolingDown(region.url)
    const healthyBulk = ranked.filter(
      (region) => region.bulk === true && !drained(region) && !cooling(region),
    )
    const coolingBulk = ranked.filter(
      (region) => region.bulk === true && !drained(region) && cooling(region),
    )
    const activeBulk = [...healthyBulk, ...coolingBulk]
    const drainingBulk = ranked.filter((region) => region.bulk === true && drained(region))
    if (activeBulk.length > 0) {
      if (this.preference.kind === 'official') {
        const targetId = this.preference.id
        const index = healthyBulk.findIndex(
          (region) =>
            region.id === targetId ||
            (targetId === 'main' && region.url === this.options.source.main),
        )
        if (index > 0) {
          const chosen = healthyBulk[index]!
          healthyBulk.splice(index, 1)
          healthyBulk.unshift(chosen)
        }
      }
      return {
        regions: [...healthyBulk, ...coolingBulk, ...drainingBulk],
        fallbackRateLimited: false,
      }
    }
    return {
      regions: this.ranked(host) ?? [],
      fallbackRateLimited: true,
    }
  }

  /** A region said it drains: tried last for a while. */
  drain(url: string): void {
    this.drained.set(url, this.now() + (this.options.drainedMs ?? DRAINED_MS))
  }

  /** Whether a region is currently marked as draining. */
  isDrained(url: string): boolean {
    return (this.drained.get(url) ?? 0) > this.now()
  }

  forget(host: string): void {
    this.hosts.delete(host)
    this.sponsorHosts.delete(host)
  }

  // Consider both lists together: an empty sponsor pool alone is not a reason to
  // advertise a resting sponsor while a regular node is still available.
  private preferredList(list: RegionList | null): RegionList | null {
    if (!list) return null
    const { sponsors } = this.options.source.options
    const active = [
      ...(this.options.source.list?.regions ?? []),
      ...(this.options.sponsorsOn?.() ? (sponsors?.list?.regions ?? []) : []),
    ].filter((region) => region.state === 'active' && (this.options.pinned || !region.pin))
    const urls = new Set(this.usable(active).map((region) => region.url))
    return { ...list, regions: list.regions.filter((region) => urls.has(region.url)) }
  }

  /** What to tell a host: this device's preferred or fastest healthy regions with its list. */
  prefer(): RelayPreferMessage | null {
    const { list, signed } = this.options.source
    const regions = this.preferredOf(this.preferredList(list))
    return signed && regions.length > 0 ? { type: 'relay.prefer', regions, list: signed } : null
  }

  /** The same of the sponsor nodes, for a host that reads it; null while they are not used. */
  preferSponsor(): RelayPreferSponsorMessage | null {
    const { sponsors } = this.options.source.options
    if (!sponsors?.signed || !this.options.sponsorsOn?.()) return null
    const list = this.preferredList(sponsors.list)
    if (!list) return null
    const regions = this.preferredOf(list)
    if (regions.length === 0) return null
    const rtts = this.sponsorLegs(list)
    return {
      type: 'relay.prefer-sponsor',
      regions,
      ...(rtts ? { rtts } : {}),
      list: sponsors.signed,
    }
  }

  /** This device's leg to each sponsor node it tried; null while the user chose one of them. */
  private sponsorLegs(list: RegionList): { id: string; rtt: number | null }[] | null {
    const { times, pinned } = this.options
    const usable = list.regions.filter(
      (region) => region.state === 'active' && (pinned || !region.pin),
    )
    const { preference } = this
    if (preference.kind === 'official' && usable.some(({ id }) => id === preference.id)) return null
    const cooling = (region: ListedRegion): boolean =>
      this.pathTimes.isRepeatedFailureCoolingDown(region.url)
    // As `fastestRegions` does: while every node that answers is cooling down, none is held back.
    const spared = usable.some((region) => times.rtt(region) !== null && !cooling(region))
    return usable
      .filter((region) => times.rtt(region) !== null || times.failed(region))
      .map((region) => ({
        id: region.id,
        rtt: spared && cooling(region) ? null : times.wait(region),
      }))
  }

  private preferredOf(list: RegionList | null): string[] {
    if (!list) return []
    const fastest = fastestRegions(list, (region) => this.options.times.wait(region), {
      pinned: this.options.pinned,
      isCoolingDown: (region) => this.pathTimes.isRepeatedFailureCoolingDown(region.url),
    })
    if (this.preference.kind === 'official' && this.preference.id !== 'main') {
      const targetId = this.preference.id
      const chosen = list.regions.find(
        (region) =>
          region.id === targetId &&
          region.state === 'active' &&
          (this.options.pinned || !region.pin),
      )
      if (chosen) {
        return [chosen.id, ...fastest.filter((id) => id !== chosen.id)].slice(0, PREFERRED_REGIONS)
      }
    }
    return fastest
  }

  /** The regions of this device's own list worth timing: active and probe, usable here. */
  ownRegions(): RelayRegion[] {
    const { list, options } = this.options.source
    const sponsors = this.options.sponsorsOn?.() ? options.sponsors?.list : null
    return [...(list?.regions ?? []), ...(sponsors?.regions ?? [])]
      .filter((region) => this.options.pinned || !region.pin)
      .map(asRelay)
  }

  /** Looks up a verified official region by origin across own and host-forwarded signed lists. */
  regionByUrl(url: string): ListedRegion | null {
    return this.options.source.regionByUrl(url)
  }
}
