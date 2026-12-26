// How a host's answer to a ping tells its device what the path between them is like: for how long
// more has waited here than gets through, and as many characters as a trial of the path asks for.

import { randomBytes } from 'node:crypto'
import type { Pong } from '@shared/remote/keepalive'
import { padAsked } from '@shared/remote/trial'

/** How long a message has to wait for its turn for more to wait than its device's path carries. */
const LONG_WAIT_MS = 1_000

/** How long that stands without another, about from one ping of the device to the next. */
const STILL_BEHIND_MS = 10_000

/** A message that went to the device. */
export interface Went {
  /** How long it waited for its turn, and since when. */
  waitedMs: number
  enqueuedAt: number
  /** How many bytes waited as it came. */
  ahead: number
  /** What its connection had carried by then. */
  out: number
}

/** Whether more waits for a session's device than the connection the session is on carries. */
export class Backlog {
  /** When that connection took the session. */
  private attachedAt = 0
  /**
   * Since when more has waited on it than gets through, and until when that stands; when that was
   * found, what the connection had carried by then, and how much waited of late.
   */
  private behind: {
    since: number
    until: number
    found: { at: number; out: number }
    queued: number
  } | null = null

  constructor(private readonly now: () => number) {}

  /** Another connection took the session, on which nothing has waited yet. */
  attached(): void {
    this.attachedAt = this.now()
    this.behind = null
  }

  /** For how long more has waited here for its turn than gets through to the device. */
  get ms(): number {
    const now = this.now()
    return this.behind && now < this.behind.until ? now - this.behind.since : 0
  }

  /**
   * One that found nothing waiting and went soon shows that the path keeps up, however long others
   * had to wait for a packet that was lost.
   */
  went({ waitedMs, enqueuedAt, ahead, out }: Went): void {
    const now = this.now()
    if (waitedMs >= LONG_WAIT_MS) {
      const { since, found } =
        this.behind && this.ms > 0
          ? this.behind
          : { since: Math.max(enqueuedAt, this.attachedAt), found: { at: now, out } }
      this.behind = { since, until: now + STILL_BEHIND_MS, found, queued: ahead }
    } else if (ahead === 0) this.behind = null
  }

  /** What waited for longer than it takes on a connection that carried `out` bytes, for the log. */
  forLog(out: number): Record<string, number> {
    const { behind, ms: behindMs } = this
    if (!behind || behindMs === 0) return {}
    const ms = this.now() - behind.found.at
    return {
      behindMs,
      queuedBytes: behind.queued,
      ...(ms > 0 ? { bytesPerSec: Math.round(((out - behind.found.out) * 1000) / ms) } : {}),
    }
  }
}

/** The answer to `ping`, padded as it asks: with random text, which no compression makes much of. */
export function pongTo(ping: unknown, backlog?: Backlog): Pong {
  const length = padAsked(ping)
  return {
    type: 'pong',
    ...(length > 0 ? { pad: randomBytes(length).toString('base64').slice(0, length) } : {}),
    ...(backlog ? { behind: backlog.ms } : {}),
  }
}
