// What a path is like, found out before a session moves there: the device asks the host on a
// connection that has not said hello. For how much the path carries, it asks for a few long answers
// at once, on its standby too, and sees how fast they come. For how many small round trips the path
// holds up, it asks for short ones, one after another. Seldom, and little each time, since some
// relays are lent by others.

import type { DeviceChannel } from './device-channel'
import type { Ping } from './keepalive'
import { WAITS_LEAST, type PathRef, type PathTimes } from './paths'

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

/** The most small round trips a path is timed by, as many as `unsure` may ask for. */
export const TIMED_PINGS = 2 * WAITS_LEAST

/**
 * How long that may take: on a path so far away, those timed by then will do. A host waits a little
 * longer than this for what a connection says next.
 */
export const TIMED_MS = 9_000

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

const askShort = (channel: DeviceChannel): Promise<void> =>
  channel.send({ type: 'ping', pad: 1 } satisfies Ping)

/**
 * Times round trips on a connection past its handshake that nothing else goes over yet, until they
 * tell what its path holds up, the time is up or it ends.
 */
function timeChannel(channel: DeviceChannel, times: PathTimes, key: string): Promise<void> {
  let left = TIMED_PINGS
  let sentAt = 0
  /** What the last one took. The next one checks whether it was only held up. */
  let last: number | null = null
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer)
      if (last !== null) times.sample(key, last)
      last = null
      left = 0
      resolve()
    }
    const timer = setTimeout(end, TIMED_MS)
    const ask = (): void => {
      sentAt = Date.now()
      askShort(channel).catch(end)
    }
    channel.onMessage((value) => {
      if (left === 0 || !isPadded(value)) return
      const ms = Date.now() - sentAt
      if (last !== null) times.sample(key, Math.min(last, ms), last)
      last = ms
      if (--left === 0 || !times.unsure(key)) end()
      else ask()
    })
    void channel.closed.then(end)
    ask()
  })
}

/**
 * Times those of the paths a session on `current` would move to if they held nothing up, and that
 * nobody knows, all at once: a handshake is but one round trip. The connections of the others stay
 * open meanwhile, as each says something too.
 */
export async function timePaths(
  times: PathTimes,
  current: PathRef,
  paths: readonly (PathRef & { channel: DeviceChannel })[],
): Promise<void> {
  const timed = paths.filter((path) => times.unsure(path.key) && times.beats(path, current, true))
  if (timed.length === 0) return
  for (const path of paths) {
    if (!timed.includes(path)) askShort(path.channel).catch(() => {})
  }
  await Promise.all(timed.map(({ key, channel }) => timeChannel(channel, times, key)))
}

/** The trial a comparison waits for, unless something comes up that cannot wait as long. */
export class PathTrial {
  private cut: (() => void) | null = null

  /** Whether `trial` was left to finish. */
  async run(trial: Promise<void>): Promise<boolean> {
    const cut = new Promise<boolean>((resolve) => (this.cut = () => resolve(false)))
    const finished = await Promise.race([trial.then(() => true), cut])
    this.cut = null
    return finished
  }

  /** Has the trial under way waited for no longer: whether there is one. */
  end(): boolean {
    this.cut?.()
    return this.cut !== null
  }
}
