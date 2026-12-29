// The ways to a host, tried side by side for a Remote Desktop: its own addresses first, a punch
// through the routers a moment later, and beside it a relay, which is used only once the punch has
// had its time.

import { randomUUID } from 'node:crypto'
import { PortRequestError } from '@shared/port-rpc'
import type { RemoteDesktopViewerError } from '@shared/remote-desktop'
import { RdRelayPending } from './rd-relay'
import type { ViewerLane } from './rd-viewer-lane'

/** `relay` is the user's own or an official one, `node` a sponsor's marked for Remote Desktop. */
export type ViewerWay = 'direct' | 'p2p' | 'relay' | 'node'

export interface ViewerPath {
  lane: ViewerLane
  nodeName?: string
  /** Why a relay ended it, where it said so. */
  problem?(): RemoteDesktopViewerError | null
  /** Whether it ended because the host left the relay, and not the network: it still answers. */
  hostLeft?(): Promise<boolean>
}

export interface ViewerConnect {
  viewerId: string
  /** Gives the way up, and ends a connection that serves this viewer alone. */
  signal: AbortSignal
  /** Tries now, however lately it failed. */
  fresh: boolean
  /** Notes for the log how far it got by now. */
  reached(step: string): void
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
/**
 * How soon a node is tried again when the line to it broke, twice as long each time, and until how
 * long after the start.
 */
const NODE_AGAIN_MS = 1_000
const NODE_AGAIN_UNTIL_MS = 20_000

/** What a way ends with that was no longer wanted, so nobody knows whether it would have done. */
export const GIVEN_UP = new Error('Given up')

function lineBroke(error: unknown): boolean {
  const data = error instanceof PortRequestError ? error.data : null
  return (data as { lineBroke?: boolean } | null)?.lineBroke === true
}

/** One way being tried, or reached. */
export class Attempt {
  readonly viewerId = `rd_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  readonly startedAt = performance.now()
  path: ViewerPath | null = null
  error: unknown = null
  /** Its line broke, before it was through or since. */
  broke = false
  readyAgain = false
  /** When it got through or failed. */
  settledAt: number | null = null
  readonly steps: string[] = []
  readonly settled: Promise<void>
  private readonly giving = new AbortController()

  constructor(
    readonly way: ViewerWay,
    connect: ConnectWay,
    signal: AbortSignal,
    fresh: boolean,
    readonly tries = 1,
  ) {
    const given = AbortSignal.any([signal, this.giving.signal])
    const reached = (step: string): void => {
      this.steps.push(`${step} ${Math.round(performance.now() - this.startedAt)}`)
    }
    this.settled = connect(way, { viewerId: this.viewerId, signal: given, fresh, reached }).then(
      (path) => {
        if (given.aborted) return this.fail(GIVEN_UP)
        this.path = path
        this.settledAt = performance.now()
      },
      (error: unknown) => this.fail(given.aborted ? GIVEN_UP : error, lineBroke(error)),
    )
  }

  get trying(): boolean {
    return this.settledAt === null
  }

  get over(): boolean {
    return !this.trying && !this.path
  }

  fail(error: unknown, broke = false): void {
    this.path = null
    this.error = error
    this.broke = broke
    this.settledAt = performance.now()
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
  /** The host's own addresses did not do for its session either. */
  relayed: boolean
  /** The last punch to the host came to nothing. */
  punchFailed: boolean
}

export class WayRace {
  readonly attempts = new Map<ViewerWay, Attempt>()
  /** Set while the user is asked about a relay: meanwhile a failed punch is tried again. */
  asking = false
  /** Resolves once the picture is to go through a relay, if one is there. */
  readonly relaysTurn: Promise<void>
  private readonly listening = new AbortController()
  private callRelays!: () => void
  private readonly wakeups = new Set<() => void>()
  /** The host's own addresses get a head start, unless there is little hope that they answer. */
  private readonly directFirst: boolean

  constructor(private readonly options: WayRaceOptions) {
    this.directFirst = (options.last ?? 'direct') === 'direct' && !options.relayed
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
      if (all.length === 4 && all.every((one) => one.over && this.dueAgain(one) === null)) break
      await this.change(wait)
    }
    return null
  }

  /** Ends the ways that are no better than the one in use, and names the punch if it goes on. */
  settleOn(used: Attempt): Attempt | null {
    this.listening.abort()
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
    const tried = this.attempts.get(way)?.tries ?? 0
    const attempt = new Attempt(way, connect, signal, fresh || tried > 0, tried + 1)
    this.attempts.set(way, attempt)
    void attempt.settled.then(() => {
      if (attempt.error instanceof RdRelayPending && attempt.error.whenRenewed) {
        attempt.error.whenRenewed(
          () => {
            attempt.readyAgain = true
            this.wake()
          },
          AbortSignal.any([signal, this.listening.signal]),
        )
      }
      this.wake()
    })
  }

  /** Only retries ways that needed the missing session. */
  online(): void {
    const node = this.attempts.get('node')
    if (node?.error instanceof RdRelayPending && !node.error.whenRenewed) node.readyAgain = true
    const punch = this.attempts.get('p2p')
    if (
      punch?.error instanceof PortRequestError &&
      (punch.error.data as { p2pReason?: string } | undefined)?.p2pReason === 'closed'
    ) {
      punch.readyAgain = true
    }
    this.wake()
  }

  private startDue(): number {
    const direct = this.attempts.get('direct')!
    const since = performance.now() - direct.startedAt
    if (!this.attempts.has('p2p')) {
      if (direct.path) return Infinity
      const wait = this.directFirst ? OTHERS_AFTER_MS - since : 0
      if (direct.trying && wait > 0) return wait
      this.start('p2p')
      this.start('relay')
      this.start('node')
    }
    const rests: number[] = []
    for (const one of [...this.attempts.values()]) {
      const rest = this.dueAgain(one)
      if (rest !== null && rest <= 0) this.start(one.way)
      else if (rest !== null) rests.push(rest)
    }
    const punch = this.attempts.get('p2p')!
    const waits = [
      ...(direct.trying && this.directFirst ? [DIRECT_FIRST_MS - since] : []),
      ...(punch.trying ? [PUNCH_FIRST_MS - (performance.now() - punch.startedAt)] : []),
    ].filter((wait) => wait > 0)
    return Math.min(...waits, ...rests)
  }

  /** In how many milliseconds a way that failed is tried again, or null when it is not. */
  private dueAgain(one: Attempt): number | null {
    if (!one.over) return null
    const rested = performance.now() - one.settledAt!
    if (one.readyAgain && one.tries <= 5) {
      const delay = one.tries === 1 ? 0 : NODE_AGAIN_MS * 2 ** (one.tries - 2)
      const due = Math.max(0, delay - rested)
      const elapsed = performance.now() - this.attempts.get('direct')!.startedAt
      if (elapsed + due < NODE_AGAIN_UNTIL_MS) return due
    }
    if (one.way === 'p2p' && this.asking) return PUNCH_AGAIN_MS - rested
    const passed = one.settledAt! - this.attempts.get('direct')!.startedAt
    if (one.way === 'node' && one.broke && passed < NODE_AGAIN_UNTIL_MS) {
      return NODE_AGAIN_MS * 2 ** (one.tries - 1) - rested
    }
    return null
  }

  private best(): Attempt | null {
    const { last, avoidPunch, punchFailed } = this.options
    const [direct, punch, relay, node] = (['direct', 'p2p', 'relay', 'node'] as const).map((way) =>
      this.attempts.get(way),
    )
    const now = performance.now()
    if (direct!.path) return direct!
    const first = direct!.trying && this.directFirst && now - direct!.startedAt < DIRECT_FIRST_MS
    if (!punch || first) return null
    const others = [relay!, node!]
    const relaysLeft = others.some((one) => one.trying || one.path)
    if (punch.path && !(avoidPunch && relaysLeft)) return punch
    const patient = !avoidPunch && !punchFailed && now - punch.startedAt < PUNCH_FIRST_MS
    const waits = punch.trying && patient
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
