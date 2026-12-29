// One queue per connection. The host counts even completed uploads until it has read
// their files. Give slow replies a bounded hold so one busy agent cannot block other sessions.
import { BYTES_PER_FRAME } from './channel'
import { DATA_LANE_IDLE_MS } from './data-lane'
import { KEEPALIVE_VERSION } from './keepalive'
import { givesWay, RelayPace, type DataLaneRouteKind, type PaceMemory } from './relay-pace'

const HIGH_WATER = 256 * 1024
// Leave two of the host's eight slots free for other connections of this device.
const MAX_ACTIVE = 6
const REPLY_HOLD_MS = 30_000
export const PROGRESS_MS = 1_000

interface UploadOptions {
  routeKind?: DataLaneRouteKind | null
  protocol: number
  ping(): void
  memory?(): PaceMemory
}

interface Writer {
  sendBytes(stream: number, data: Uint8Array): Promise<void>
  buffered(): number
  drained(): Promise<void>
}

interface Job {
  count: number
  send(): Promise<void>
  progress?(): void
  refused(error: unknown): void
}

interface Turn {
  job: Job
  replyTimer?: ReturnType<typeof setTimeout>
  controller: AbortController
  streams: number[]
}

export class UploadQueue {
  private readonly active = new Map<object, Turn>()
  private readonly waiting = new Map<object, Job>()
  private used = 0
  private toldAt = -Infinity
  private closed = false
  private pace: RelayPace | null = null
  private idle?: ReturnType<typeof setTimeout>
  private readonly paced: boolean

  constructor(private readonly options: UploadOptions) {
    this.paced =
      !!options.routeKind && givesWay(options.routeKind) && options.protocol >= KEEPALIVE_VERSION
  }

  run(owner: object, job: Job): void {
    if (this.closed) return
    this.waiting.set(owner, job)
    this.admit()
  }

  private admit(): void {
    for (const [owner, job] of this.waiting) {
      // Reserve all files together. Even a request larger than the budget must get a turn.
      if (this.used && this.used + job.count > MAX_ACTIVE) break
      this.waiting.delete(owner)
      this.used += job.count
      this.active.set(owner, { job, controller: new AbortController(), streams: [] })
      void job.send()
    }
  }

  posted(owner: object): void {
    const turn = this.active.get(owner)
    if (!turn) return
    // The host reads the files before dispatching the request. Waiting for an agent
    // can take much longer. Return only the capacity and leave the request in flight.
    turn.replyTimer = setTimeout(() => {
      if (this.release(owner)) this.admit()
    }, REPLY_HOLD_MS)
    this.checkIdle()
  }

  answered(owner: object): void {
    if (!this.release(owner)) return
    this.progress()
    this.admit()
  }

  refused(stream: number, error: unknown): boolean {
    for (const turn of this.active.values()) {
      if (!turn.streams.includes(stream)) continue
      turn.job.refused(error)
      this.progress()
      return true
    }
    return false
  }

  private progress(): void {
    const now = performance.now()
    if (now - this.toldAt < PROGRESS_MS) return
    this.toldAt = now
    for (const turn of this.active.values())
      if (turn.replyTimer === undefined) turn.job.progress?.()
    for (const job of this.waiting.values()) job.progress?.()
  }

  private release(owner: object): boolean {
    const turn = this.active.get(owner)
    if (!turn) return false
    clearTimeout(turn.replyTimer)
    this.used -= turn.job.count
    this.active.delete(owner)
    this.checkIdle()
    return true
  }

  cancel(owner: object, discard: (stream: number) => void): void {
    if (this.waiting.delete(owner)) return this.admit()
    const turn = this.active.get(owner)
    if (!turn) return
    turn.controller.abort()
    for (const stream of turn.streams) discard(stream)
    if (this.release(owner)) this.admit()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    this.pace?.close()
    this.pace = null
    for (const turn of this.active.values()) {
      clearTimeout(turn.replyTimer)
      turn.controller.abort()
    }
    this.active.clear()
    this.waiting.clear()
  }

  /** Called for every ordinary ping, including those the keepalive sends. */
  pinged(): RelayPace | null {
    this.pace?.pinged()
    return this.pace
  }

  get pacing(): boolean {
    return this.paced && [...this.active.values()].some((turn) => turn.replyTimer === undefined)
  }

  private checkIdle(): void {
    if (!this.pace || this.idle || this.pacing) return
    this.pace.close()
    this.pace = null
  }

  private startPace(): RelayPace {
    return (this.pace ??= new RelayPace({
      interactive: true,
      ping: this.options.ping,
      memory: this.options.memory?.(),
    }))
  }

  async upload(
    owner: object,
    stream: number,
    bytes: Uint8Array,
    wire: Writer,
    send: (value: unknown) => void | Promise<void>,
    afterEnd?: () => void,
  ): Promise<void> {
    const turn = this.active.get(owner)
    if (!turn) throw new Error('The upload ended')
    const { signal } = turn.controller
    turn.streams.push(stream)
    const opened = send({ type: 'stream.open', stream, size: bytes.length })
    if (opened) await opened
    signal.throwIfAborted()
    for (let offset = 0; offset < bytes.length;) {
      const left = bytes.length - offset
      let size = Math.min(BYTES_PER_FRAME, left)
      if (this.paced) {
        size = await this.startPace().acquire(left, signal)
        signal.throwIfAborted()
        if (!size) throw new Error('The upload ended')
        clearTimeout(this.idle)
        this.idle = setTimeout(() => {
          this.idle = undefined
          this.checkIdle()
        }, DATA_LANE_IDLE_MS)
      }
      await wire.sendBytes(stream, bytes.subarray(offset, offset + size))
      offset += size
      signal.throwIfAborted()
      this.progress()
      const buffered = wire.buffered()
      if (buffered > HIGH_WATER) {
        const since = performance.now()
        await drained(wire, signal)
        signal.throwIfAborted()
        this.pace?.drained(buffered, since)
      }
    }
    const ended = send({ type: 'stream.end', stream })
    if (ended) await ended
    afterEnd?.()
  }
}

function drained(wire: Writer, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => resolve()
    signal.addEventListener('abort', stop, { once: true })
    wire
      .drained()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop))
  })
}
