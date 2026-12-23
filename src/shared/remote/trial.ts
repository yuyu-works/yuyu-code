// How much a path carries, found out before a session moves there for that: the device asks for a
// few long answers at once, on its standby or on a connection that has not said hello, and sees how
// fast they come. Seldom, and little each time, since some relays are lent by others.

import type { DeviceChannel } from './device-channel'
import type { Ping } from './keepalive'
import type { PathTimes } from './paths'

/**
 * The welcome's feature of a host that pads its answer to a ping as the ping asks, for a device it
 * knows also before the hello.
 */
export const PATH_TRIAL_FEATURE = 'path-trial'

/** The most characters a host pads an answer with. */
export const MAX_PAD = 16 * 1024

/** What a trial has its answers padded with: a short one times the way, then come about 64 KB. */
export const TRIAL_PADS = [1, MAX_PAD, MAX_PAD, MAX_PAD, MAX_PAD]

/** How long a trial waits for them: what came by then says enough of a path that slow. */
export const TRIAL_TIMEOUT_MS = 5_000

/**
 * How many round trips that much takes at least on a connection that just began, however much the
 * path carries: TCP has about 15 KB on its way at first, then twice as much each time.
 */
const TRIAL_ROUND_TRIPS = 3

/** How many characters a ping asks its answer to be padded with; 0 when it asks for none. */
export function padAsked(value: unknown): number {
  const pad = (value as { pad?: unknown } | null)?.pad
  return typeof pad === 'number' && Number.isInteger(pad) && pad > 0 && pad <= MAX_PAD ? pad : 0
}

/** Whether an answer to a ping is a padded one, which only a trial asks for. */
export function isPadded(value: unknown): boolean {
  return typeof (value as { pad?: unknown } | null)?.pad === 'string'
}

/** Bytes a second: how fast the answers came, and how much a path as fast as that may carry. */
export interface Tried {
  seen: number
  likely: number
}

/**
 * How much the path of `channel` carries, on which a small round trip has taken `rttMs`; null when
 * the connection ends first. `padded` takes the listener for the padded answers.
 */
export function tryPath(
  channel: Pick<DeviceChannel, 'send' | 'received' | 'closed'>,
  rttMs: number,
  padded: (listener: () => void) => void,
): Promise<Tried | null> {
  const before = channel.received
  const startedAt = Date.now()
  let missing = TRIAL_PADS.length
  let rtt = rttMs
  return new Promise((resolve) => {
    const end = (tried: Tried | null): void => {
      clearTimeout(timer)
      resolve(tried)
    }
    const measure = (): void => {
      const came = (channel.received - before) * 1000
      const tookMs = Date.now() - startedAt
      // The first round trips go by how far the path is, not by how much it carries. Of one far
      // away that loses nothing, so little shows no more than that it is as much each round trip.
      const likely = came / Math.max(1, rtt, tookMs - TRIAL_ROUND_TRIPS * rtt)
      end({ seen: Math.min(likely, came / Math.max(1, tookMs - rtt)), likely })
    }
    const timer = setTimeout(measure, TRIAL_TIMEOUT_MS)
    padded(() => {
      // The one known so far may have been held up by a packet that was lost.
      if (missing === TRIAL_PADS.length) rtt = Math.min(rtt, Date.now() - startedAt)
      if (--missing === 0) measure()
    })
    void channel.closed.then(() => end(null))
    for (const pad of TRIAL_PADS) {
      channel.send({ type: 'ping', pad } satisfies Ping).catch(() => end(null))
    }
  })
}

/** `tryPath` on a connection past its handshake that nothing else goes over yet. */
export function tryChannel(channel: DeviceChannel, rttMs: number): Promise<Tried | null> {
  return tryPath(channel, rttMs, (listener) =>
    channel.onMessage((value) => {
      if (isPadded(value)) listener()
    }),
  )
}

/** Tries those of the paths that may be tried now, all at once. */
export async function tryPaths(
  times: PathTimes,
  paths: readonly { key: string; run(): Promise<Tried | null> }[],
): Promise<void> {
  await Promise.all(
    paths
      .filter(({ key }) => times.mayTry(key))
      .map(async ({ key, run }) => {
        const tried = await run()
        if (tried) times.carries(key, tried.likely, tried.seen)
      }),
  )
}

/** The trial a comparison waits for, unless something comes up that cannot wait as long. */
export class PathTrial {
  private cut: (() => void) | null = null

  /** As `tryPaths`: whether it was left to finish. */
  async run(...trial: Parameters<typeof tryPaths>): Promise<boolean> {
    const cut = new Promise<boolean>((resolve) => (this.cut = () => resolve(false)))
    const finished = await Promise.race([tryPaths(...trial).then(() => true), cut])
    this.cut = null
    return finished
  }

  /** Has the trial under way waited for no longer: whether there is one. */
  end(): boolean {
    this.cut?.()
    return this.cut !== null
  }
}
