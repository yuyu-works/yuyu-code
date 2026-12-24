// A connection a device keeps beside its session's: the one a move left behind, until the host
// says it is the session's standby, and the standby itself. It carries no session messages, only
// the connection's pings, whose round trips it times, and it can take the session over at once.

import type { DeviceChannel } from './device-channel'
import {
  DEVICE_KEEPALIVE,
  Keepalive,
  keepaliveMessage,
  type KeepaliveTimings,
  type Ping,
  type Pong,
} from './keepalive'
import { LOAD_BYTES } from './paths'
import type { StandbyPromote } from './protocol'
import { isPadded, tryPath, type Tried } from './trial'

export interface AsideOptions {
  timings?: KeepaliveTimings
  /** A ping's round trip on this connection. */
  rtt?(ms: number): void
  /** The host said this connection is its session's standby. */
  standingBy?(): void
  /** The connection ended, or went silent and was ended, before it took the session over. */
  ended?(): void
}

export class AsideConnection<V = unknown> {
  private standing = false
  private done = false
  /** When each ping went that has no answer yet, and what the connection had brought by then. */
  private readonly pinged: { at: number; from: number }[] = []
  private padded: (() => void) | null = null
  private readonly keepalive: Keepalive

  constructor(
    readonly channel: DeviceChannel,
    /** How the connection reaches the host, as its link names paths. */
    readonly via: V,
    private readonly options: AsideOptions = {},
  ) {
    this.keepalive = new Keepalive({
      ...(options.timings ?? DEVICE_KEEPALIVE),
      ping: () => {
        this.pinged.push({ at: Date.now(), from: this.channel.received })
        this.send({ type: 'ping' } satisfies Ping)
      },
      silent: () => {
        this.channel.close()
        this.end()
      },
    })
    channel.onMessage((value) => this.receive(value))
    channel.onBytes(() => this.keepalive.heard())
    void channel.closed.then(() => this.end())
  }

  /** Open, and the host's standby for the session. */
  get standby(): boolean {
    return this.standing && !this.done
  }

  get open(): boolean {
    return !this.done
  }

  /**
   * Takes the session over on this connection: the host answers with a welcome naming what it
   * read, as for a resuming hello. The channel is the caller's from here on, its next message the
   * host's answer.
   */
  promote(received: number): DeviceChannel {
    this.stop()
    this.channel.send({ type: 'standby.promote', received } satisfies StandbyPromote).catch(() => {
      this.channel.close()
    })
    return this.channel
  }

  /** Has `listener` hear of each padded answer to come. */
  readonly onPadded = (listener: () => void): void => {
    this.padded = listener
  }

  /** How much this path carries, on which a small round trip takes `rttMs`; null once over. */
  tryPath(rttMs: number): Promise<Tried | null> {
    return tryPath(this.channel, rttMs, this.onPadded)
  }

  close(): void {
    if (this.done) return
    this.stop()
    this.channel.close()
  }

  private receive(value: unknown): void {
    if (this.done) return
    this.keepalive.heard()
    const own = keepaliveMessage(value)
    if (own === 'ping') return this.send({ type: 'pong' } satisfies Pong)
    if (own === 'pong') {
      if (isPadded(value)) return this.padded?.()
      const ping = this.pinged.shift()
      // Behind a trial, or what the session a move took away had left on the way, it says nothing.
      if (ping && this.channel.received - ping.from < LOAD_BYTES) {
        this.options.rtt?.(Date.now() - ping.at)
      }
      return
    }
    // What the session sent before the host made this the standby is the new connection's now.
    if ((value as { type?: unknown } | null)?.type === 'standby' && !this.standing) {
      this.standing = true
      this.options.standingBy?.()
    }
  }

  private send(value: unknown): void {
    this.channel.send(value).catch(() => this.channel.close())
  }

  private stop(): void {
    this.done = true
    this.keepalive.stop()
  }

  private end(): void {
    if (this.done) return
    this.stop()
    this.options.ended?.()
  }
}
