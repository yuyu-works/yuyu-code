// One queue per welcomed connection. An upload occupies a place until the request names it:
// even a finished stream counts against the host's per-device limit until then.
import { BYTES_PER_FRAME } from './channel'
import { DATA_LANE_IDLE_MS } from './data-lane'
import { KEEPALIVE_VERSION } from './keepalive'
import { givesWay, RelayPace, type DataLaneRouteKind, type PaceMemory } from './relay-pace'

const HIGH_WATER = 256 * 1024
const MAX_ACTIVE = 4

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

interface Turn {
  controller: AbortController
  streams: number[]
}

export class UploadQueue {
  private readonly active = new Map<object, Turn>()
  private readonly waiting = new Map<object, () => void>()
  private closed = false
  private pace: RelayPace | null = null
  private idle?: ReturnType<typeof setTimeout>
  private readonly paced: boolean

  constructor(private readonly options: UploadOptions) {
    this.paced =
      !!options.routeKind && givesWay(options.routeKind) && options.protocol >= KEEPALIVE_VERSION
  }

  run(owner: object, send: () => Promise<void>): void {
    if (this.closed) return
    const start = (): void => {
      this.active.set(owner, { controller: new AbortController(), streams: [] })
      void send().finally(() => this.release(owner))
    }
    if (this.active.size < MAX_ACTIVE) start()
    else this.waiting.set(owner, start)
  }

  private release(owner: object): void {
    if (!this.active.delete(owner) || this.closed) return
    const next = this.waiting.entries().next().value
    if (!next) return
    this.waiting.delete(next[0])
    next[1]()
  }

  cancel(owner: object, discard: (stream: number) => void): void {
    if (this.waiting.delete(owner)) return
    const turn = this.active.get(owner)
    if (!turn) return
    turn.controller.abort()
    for (const stream of turn.streams) discard(stream)
    this.release(owner)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    this.pace?.close()
    this.pace = null
    for (const turn of this.active.values()) turn.controller.abort()
    this.active.clear()
    this.waiting.clear()
  }

  /** Called for every ordinary ping, including those the keepalive sends. */
  pinged(): RelayPace | null {
    this.pace?.pinged()
    return this.pace
  }

  get pacing(): boolean {
    return this.paced && this.active.size > 0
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
          this.pace?.close()
          this.pace = null
        }, DATA_LANE_IDLE_MS)
      }
      await wire.sendBytes(stream, bytes.subarray(offset, offset + size))
      offset += size
      signal.throwIfAborted()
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
