// The ways to a host, tried side by side for a Remote Desktop: its own addresses first, a punch
// through the routers a moment later, and beside it a relay, which is used only once the punch has
// had its time.

import { randomUUID } from 'node:crypto'
import type { RemoteDesktopViewerError } from '@shared/remote-desktop'
import type { ViewerLane } from './rd-viewer-lane'

/** `relay` is the user's own or an official one, `node` a sponsor's marked for Remote Desktop. */
export type ViewerWay = 'direct' | 'p2p' | 'relay' | 'node'

export interface ViewerPath {
  lane: ViewerLane
  nodeName?: string
  /** Why a relay ended it, where it said so. */
  problem?(): RemoteDesktopViewerError | null
}

export interface ViewerConnect {
  viewerId: string
  /** Gives the way up, and ends a connection that serves this viewer alone. */
  signal: AbortSignal
  /** Tries now, however lately it failed. */
  fresh: boolean
}

export type ConnectWay = (way: ViewerWay, options: ViewerConnect) => Promise<ViewerPath>

/** So a host next door is reached without a punch, and without a relay hearing of it. */
export const OTHERS_AFTER_MS = 300
/** How long the host's own addresses are waited for once another way is through. */
export const DIRECT_FIRST_MS = 1_500
/** How long a punch has before the picture goes through a relay instead. */
export const PUNCH_FIRST_MS = 3_000
/** How soon a failed punch is tried again while the user is asked about a relay. */
const PUNCH_AGAIN_MS = 10_000

/** One way being tried, or reached. */
export class Attempt {
  readonly viewerId = `rd_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  readonly startedAt = performance.now()
  path: ViewerPath | null = null
  error: unknown = null
  /** When it got through or failed. */
  settledAt: number | null = null
  readonly settled: Promise<void>
  private readonly giving = new AbortController()

  constructor(
    readonly way: ViewerWay,
    connect: ConnectWay,
    signal: AbortSignal,
    fresh: boolean,
  ) {
    const given = AbortSignal.any([signal, this.giving.signal])
    this.settled = connect(way, { viewerId: this.viewerId, signal: given, fresh }).then(
      (path) => {
        if (given.aborted) return this.fail(null)
        this.path = path
        this.settledAt = performance.now()
      },
      (error: unknown) => this.fail(error),
    )
  }

  get trying(): boolean {
    return this.settledAt === null
  }

  fail(error: unknown): void {
    this.path = null
    this.error = error ?? new Error('Given up')
    this.settledAt ??= performance.now()
    this.giving.abort()
  }

  giveUp(): void {
    this.giving.abort()
  }
}

export interface WayRaceOptions {
  connect: ConnectWay
  signal: AbortSignal
  fresh: boolean
  /** The way that last carried the picture, used as soon as it is there again. */
  last?: ViewerWay
  /** A punch took over from a relay and dropped soon after: used only when nothing else is there. */
  avoidPunch?: boolean
}

export class WayRace {
  readonly attempts = new Map<ViewerWay, Attempt>()
  /** Set while the user is asked about a relay: meanwhile a failed punch is tried again. */
  asking = false
  /** Resolves once the picture is to go through a relay, if one is there. */
  readonly relaysTurn: Promise<void>
  private callRelays!: () => void
  private readonly wakeups = new Set<() => void>()

  constructor(private readonly options: WayRaceOptions) {
    this.relaysTurn = new Promise((resolve) => (this.callRelays = resolve))
    this.start('direct')
  }

  /** The best way through by now, or null once none is left. Asked again when that one breaks. */
  async next(): Promise<Attempt | null> {
    const { signal } = this.options
    while (!signal.aborted) {
      const wait = this.startDue()
      const best = this.best()
      if (best) return best
      const all = [...this.attempts.values()]
      if (all.length === 4 && all.every((one) => !one.trying && !one.path)) break
      await this.change(wait)
    }
    return null
  }

  /** Ends the ways that are no better than the one in use, and names the punch if it goes on. */
  settleOn(used: Attempt): Attempt | null {
    const punch = this.attempts.get('p2p')
    const goesOn =
      punch && (used.way === 'relay' || used.way === 'node') && (punch.trying || punch.path)
    for (const one of this.attempts.values()) {
      if (one !== used && !(goesOn && one === punch)) one.giveUp()
    }
    return goesOn && used !== punch ? punch : null
  }

  private start(way: ViewerWay): void {
    const { connect, signal, fresh } = this.options
    const again = this.attempts.has(way)
    const attempt = new Attempt(way, connect, signal, fresh || again)
    this.attempts.set(way, attempt)
    void attempt.settled.then(() => this.wake())
  }

  private startDue(): number {
    const direct = this.attempts.get('direct')!
    const since = performance.now() - direct.startedAt
    if (!this.attempts.has('p2p')) {
      if (direct.path) return Infinity
      if (direct.trying && since < OTHERS_AFTER_MS) return OTHERS_AFTER_MS - since
      this.start('p2p')
      this.start('relay')
      this.start('node')
    }
    const punch = this.attempts.get('p2p')!
    if (this.asking && !punch.trying && !punch.path) {
      const rested = performance.now() - punch.settledAt!
      if (rested >= PUNCH_AGAIN_MS) this.start('p2p')
      else return PUNCH_AGAIN_MS - rested
    }
    const waits = [
      ...(direct.trying ? [DIRECT_FIRST_MS - since] : []),
      ...(punch.trying ? [PUNCH_FIRST_MS - (performance.now() - punch.startedAt)] : []),
    ].filter((wait) => wait > 0)
    return Math.min(...waits)
  }

  private best(): Attempt | null {
    const { last, avoidPunch } = this.options
    const [direct, punch, relay, node] = (['direct', 'p2p', 'relay', 'node'] as const).map((way) =>
      this.attempts.get(way),
    )
    const now = performance.now()
    if (direct!.path) return direct!
    if (!punch || (direct!.trying && now - direct!.startedAt < DIRECT_FIRST_MS)) return null
    const others = [relay!, node!]
    const relaysLeft = others.some((one) => one.trying || one.path)
    if (punch.path && !(avoidPunch && relaysLeft)) return punch
    const waits = punch.trying && now - punch.startedAt < PUNCH_FIRST_MS && !avoidPunch
    if (!waits && !relay!.trying && !relay!.path) this.callRelays()
    return others.find((one) => one.path && (!waits || one.way === last)) ?? null
  }

  private change(wait: number): Promise<void> {
    const { signal } = this.options
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.wakeups.delete(done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = Number.isFinite(wait) ? setTimeout(done, Math.ceil(wait)) : undefined
      this.wakeups.add(done)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  /** Looks again at who is through, as after the user was asked. */
  wake(): void {
    for (const done of [...this.wakeups]) done()
  }
}
