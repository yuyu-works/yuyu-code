// How many stream bytes a device may have on their way. Pictures and files share its connection
// with the answers and updates its user waits for, which arrive only after what was sent before
// them: bytes a fast link carries in milliseconds hold a slow one up for half a minute. So the
// window follows the pace the device acknowledges at, to about half a second of its link. The
// outbox keeps a second one that counts every message as a stream's bytes.

/** Where a connection starts, before it has shown how fast it is. */
export const START_WINDOW = 128 * 1024

/**
 * Where a connection starts that takes a session over. Much may wait by then, as for a phone that
 * was away, and what is on its way before the user asks for something goes before the answer.
 */
export const RESUME_WINDOW = 32 * 1024

/** The least, so a link whose answers take long still carries something meanwhile. */
export const MIN_WINDOW = 16 * 1024

/** The most: past what the outbox leaves unacknowledged, so a fast link finds the next ones ready. */
export const MAX_WINDOW = 1024 * 1024

/** How long streams may hold up what is sent after them, past the time the link takes by itself. */
const HOLD_MS = 500

/** The longest a link is taken to need by itself; past it, bytes are waiting on the way. */
const LONGEST_TRIP_MS = 1000

/** When a message left, and the stream bytes that had arrived by then. */
export interface Departure {
  at: number
  arrived: number
  /** When the last of those did, or when the ones on their way began to leave. */
  since: number
}

export class StreamWindow {
  private window = START_WINDOW
  private onTheWay = 0
  /** Stream bytes the device acknowledged in all, and when it last did. */
  private arrived = 0
  private since = 0
  /** The shortest time from a message's departure to its acknowledgement on this connection. */
  private shortest = LONGEST_TRIP_MS

  get bytes(): number {
    return this.window
  }

  /** Another connection carries the session: it may be slower, and shows by itself if faster. */
  moved(): void {
    this.window = Math.min(this.window, RESUME_WINDOW)
    this.shortest = LONGEST_TRIP_MS
    this.onTheWay = 0
  }

  /** A message leaves now, with `bytes` of a stream or none. */
  departed(bytes: number, now: number): Departure {
    if (this.onTheWay === 0) this.since = now
    this.onTheWay += bytes
    return { at: now, arrived: this.arrived, since: this.since }
  }

  /** The device has the message that left at `departure`, and `bytes` of streams with it. */
  acknowledged(departure: Departure, bytes: number, now: number): void {
    this.shortest = Math.min(this.shortest, Math.max(1, now - departure.at))
    if (bytes === 0) return
    this.onTheWay = Math.max(0, this.onTheWay - bytes)
    this.arrived += bytes
    this.since = now
    const carried = this.arrived - departure.arrived
    let next = (carried * (this.shortest + HOLD_MS)) / Math.max(1, now - departure.since)
    if (next < this.window && carried < this.window / 2) {
      // Less than half a window says nothing against a link that was never asked to carry more,
      // unless even that took too long. That may be a packet lost once, so it goes down in steps.
      if (next >= carried) return
      next = this.window / 2
    }
    this.window = Math.round(Math.min(MAX_WINDOW, Math.max(MIN_WINDOW, next)))
  }
}
