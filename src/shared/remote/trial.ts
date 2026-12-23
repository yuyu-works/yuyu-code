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

/** How many such answers a trial asks for, about 64 KB in all. */
export const TRIAL_PINGS = 4

/** How long a trial waits for them: what came by then says enough of a path that slow. */
export const TRIAL_TIMEOUT_MS = 5_000

/** How many characters a ping asks its answer to be padded with; 0 when it asks for none. */
export function padAsked(value: unknown): number {
  const pad = (value as { pad?: unknown } | null)?.pad
  return typeof pad === 'number' && Number.isInteger(pad) && pad > 0 && pad <= MAX_PAD ? pad : 0
}

/** Whether an answer to a ping is a padded one, which only a trial asks for. */
export function isPadded(value: unknown): boolean {
  return typeof (value as { pad?: unknown } | null)?.pad === 'string'
}

/**
 * Bytes a second the path of `channel` carries, on which a small round trip takes `rttMs`; null
 * when the connection ends first. `padded` takes the listener for the padded answers.
 */
export function tryPath(
  channel: Pick<DeviceChannel, 'send' | 'received' | 'closed'>,
  rttMs: number,
  padded: (listener: () => void) => void,
): Promise<number | null> {
  const before = channel.received
  const startedAt = Date.now()
  let missing = TRIAL_PINGS
  return new Promise((resolve) => {
    const end = (carries: number | null): void => {
      clearTimeout(timer)
      resolve(carries)
    }
    // The first byte comes a round trip after the pings went.
    const measure = (): void =>
      end(((channel.received - before) * 1000) / Math.max(1, Date.now() - startedAt - rttMs))
    const timer = setTimeout(measure, TRIAL_TIMEOUT_MS)
    padded(() => {
      if (--missing === 0) measure()
    })
    void channel.closed.then(() => end(null))
    for (let i = 0; i < TRIAL_PINGS; i++) {
      channel.send({ type: 'ping', pad: MAX_PAD } satisfies Ping).catch(() => end(null))
    }
  })
}

/** `tryPath` on a connection past its handshake that nothing else goes over yet. */
export function tryChannel(channel: DeviceChannel): Promise<number | null> {
  return tryPath(channel, channel.handshakeMs, (listener) =>
    channel.onMessage((value) => {
      if (isPadded(value)) listener()
    }),
  )
}

/** Tries those paths of which nobody knows how much they carry, all at once. */
export async function tryPaths(
  times: PathTimes,
  paths: readonly { key: string; run(): Promise<number | null> }[],
): Promise<void> {
  await Promise.all(
    paths
      .filter(({ key }) => times.pace(key) === null)
      .map(async ({ key, run }) => {
        const pace = await run()
        if (pace !== null) times.carries(key, pace)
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
