import { randomUUID } from 'node:crypto'
import type { PortChannel } from '@shared/port-channel'
import type { ComputerFrame } from '@shared/computer-use'
import {
  encodeComputerLive,
  type ComputerLiveReason,
  type ComputerLiveState,
} from '@shared/remote/computer-live'
import type { FromComputerLive, ToComputerLive } from '@shared/remote/computer-live-port'
import type { ComputerUse, LiveWindowTarget } from './service'
import type { CaptureWindow, WindowImage } from './window'

const PERIOD = 500
const TIMEOUT = 5000
type Source = Pick<ComputerUse, 'liveTarget' | 'frame' | 'onLiveChange'>
type Bounds = ComputerFrame['bounds']
interface Presented {
  epoch: string
  seq: number
  bounds: Bounds
  scale: number
  at: number
}
interface Viewer {
  port: PortChannel<FromComputerLive>
  current: () => boolean
  started: boolean
  dirty: boolean
  rev: number
  seq: number
  sent: number
  pending?: Presented
  displayed?: Presented
  deadline?: ReturnType<typeof setTimeout>
}

function sameBounds(a: Bounds, b: Bounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export function denyWindow(port: PortChannel<FromComputerLive>, reason: ComputerLiveReason): void {
  port.send({ type: 'status', state: { state: 'unavailable', reason, rev: 1, retryable: false } })
  port.close()
}

export class ComputerLive {
  private readonly sessions = new Map<string, WindowSession>()
  private readonly recentCaptures = new Map<string, number>()

  constructor(
    private readonly source: Source,
    private readonly capture: CaptureWindow,
  ) {
    source.onLiveChange((id, change) => {
      const session = this.sessions.get(id)
      if (change === 'forbidden') session?.end('forbidden')
      else if (change === 'end') session?.end('idle')
      else session?.refresh(change === 'invalidate')
    })
  }

  connect(id: string, port: PortChannel<FromComputerLive>, current: () => boolean): void {
    if (!current()) return denyWindow(port, 'forbidden')
    let session = this.sessions.get(id)
    if (!session) {
      session = new WindowSession(
        id,
        this.source,
        this.capture,
        this.recentCaptures.get(id) ?? -Infinity,
        (last) => this.release(id, last),
      )
      this.sessions.set(id, session)
    }
    session.add(port, current)
  }

  revoke(reason: ComputerLiveReason): void {
    for (const session of this.sessions.values()) session.end(reason)
  }

  private release(id: string, last: number): void {
    this.sessions.delete(id)
    // A reconnect must wait out the same period without retaining the old window or viewers.
    const remaining = last + PERIOD - Date.now()
    if (remaining <= 0 || this.recentCaptures.get(id) === last) return
    this.recentCaptures.set(id, last)
    setTimeout(() => {
      if (this.recentCaptures.get(id) === last) this.recentCaptures.delete(id)
    }, remaining).unref()
  }
}

// Share a single capture per session, never a queue of encoded frames.
class WindowSession {
  private readonly viewers = new Set<Viewer>()
  private target?: LiveWindowTarget
  private epoch = randomUUID()
  private bounds?: Bounds
  private scale?: number
  private timer?: ReturnType<typeof setTimeout>
  private monitor?: ReturnType<typeof setInterval>
  private active?: AbortController
  private checking = false
  private revision = 0

  constructor(
    private readonly id: string,
    private readonly source: Source,
    private readonly capture: CaptureWindow,
    private last: number,
    private readonly empty: (last: number) => void,
  ) {}

  add(port: PortChannel<FromComputerLive>, current: () => boolean): void {
    const viewer: Viewer = {
      port,
      current,
      started: false,
      dirty: false,
      rev: 0,
      seq: 0,
      sent: -Infinity,
    }
    this.viewers.add(viewer)
    port.onClose(() => this.remove(viewer))
    this.sync()
    if (!this.viewers.has(viewer)) return
    if (!viewer.rev) this.announce(viewer)
    port.onMessage((data) => this.command(viewer, data as ToComputerLive))
  }

  private command(viewer: Viewer, message: ToComputerLive): void {
    if (!this.valid(viewer)) return
    switch (message.type) {
      case 'start':
        if (viewer.started) return
        viewer.started = true
        this.monitor ??= setInterval(() => void this.inspect(), 1000)
        this.deadline(viewer)
        break
      case 'ack':
        if (viewer.pending?.epoch !== message.epoch || viewer.pending.seq !== message.seq) return
        clearTimeout(viewer.deadline)
        viewer.displayed = viewer.pending
        viewer.pending = undefined
        return this.schedule()
      case 'refresh':
        break
      default:
        viewer.port.send({
          type: 'packet',
          data: encodeComputerLive({
            type: 'result',
            id: message.id,
            ok: false,
            reason: 'input_unsupported',
          }),
        })
        return
    }
    viewer.dirty = true
    this.schedule()
  }

  private valid(viewer: Viewer): boolean {
    if (!this.viewers.has(viewer)) return false
    if (viewer.current()) return true
    this.remove(viewer, 'forbidden')
    return false
  }

  private status(
    viewer: Viewer,
    state: ComputerLiveState['state'],
    reason?: ComputerLiveReason,
  ): void {
    viewer.port.send({
      type: 'status',
      state: { state, reason, rev: ++viewer.rev, retryable: reason !== 'forbidden' },
    })
  }

  private announce(viewer: Viewer): void {
    if (this.target) this.status(viewer, 'ready')
    else this.status(viewer, 'waiting', 'no_window')
  }

  private sync(invalidate = false): void {
    const next = this.source.liveTarget(this.id)
    if (typeof next === 'string' && next !== 'no_window') return this.end(next)
    const target = typeof next === 'string' ? undefined : next
    if (!invalidate && target?.epoch === this.target?.epoch) return
    this.target = target
    this.epoch = randomUUID()
    this.revision++
    this.bounds = undefined
    this.scale = undefined
    this.active?.abort()
    for (const viewer of this.viewers) {
      if (!this.valid(viewer)) continue
      viewer.pending = viewer.displayed = undefined
      clearTimeout(viewer.deadline)
      this.announce(viewer)
      viewer.dirty = true
      if (viewer.started && target) this.deadline(viewer)
    }
  }

  refresh(invalidate = false): void {
    this.sync(invalidate)
    this.revision++
    for (const viewer of this.viewers) viewer.dirty = true
    this.schedule()
  }

  // The idle check asks for geometry only. It never triggers a periodic screenshot.
  private async inspect(): Promise<void> {
    if (this.checking || this.active) return
    this.checking = true
    try {
      for (const viewer of this.viewers) this.valid(viewer)
      this.sync()
      if (!this.target || !this.bounds || !this.viewers.size) return
      const revision = this.revision
      const frame = await this.source.frame()
      if (revision !== this.revision || !this.bounds) return
      if (!frame) this.end('window_gone')
      else if (!frame.visible) this.end('not_visible')
      else if (!sameBounds(frame.bounds, this.bounds)) this.refresh(true)
    } catch {
      this.end('capture_failed')
    } finally {
      this.checking = false
    }
  }

  private deadline(viewer: Viewer): void {
    clearTimeout(viewer.deadline)
    viewer.deadline = setTimeout(() => this.remove(viewer, 'frame_timeout'), TIMEOUT)
  }

  private eligible(): Viewer[] {
    return [...this.viewers].filter((v) => v.started && v.dirty && !v.pending && this.valid(v))
  }

  private schedule(): void {
    if (this.active || this.timer || !this.target) return
    const due = this.eligible().map((v) => Math.max(this.last, v.sent) + PERIOD)
    if (!due.length) return
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        void this.run()
      },
      Math.max(0, Math.min(...due) - Date.now()),
    )
  }

  private async run(): Promise<void> {
    this.sync()
    const target = this.target
    const viewers = this.eligible().filter((v) => Date.now() - v.sent >= PERIOD)
    if (!target || !viewers.length) return this.schedule()
    const active = (this.active = new AbortController())
    const revision = this.revision
    const fresh = (): boolean => {
      if (active.signal.aborted || !viewers.some((v) => this.valid(v))) return false
      this.sync()
      return !active.signal.aborted && revision === this.revision
    }
    try {
      const before = await this.source.frame()
      if (!fresh()) return
      if (!before) return this.end('window_gone')
      if (!before.visible) return this.end('not_visible')
      if (this.bounds && !sameBounds(before.bounds, this.bounds)) return this.refresh(true)
      this.last = Date.now()
      const image = await this.capture(target, before.bounds, active.signal)
      if (!fresh()) return
      if (typeof image === 'string') return this.end(image)
      const after = await this.source.frame()
      if (!fresh()) return
      if (!after) return this.end('window_gone')
      if (!after.visible) return this.end('not_visible')
      if (
        !sameBounds(before.bounds, after.bounds) ||
        (this.scale !== undefined && this.scale !== image.scale)
      )
        return this.refresh(true)
      this.bounds = after.bounds
      this.scale = image.scale
      for (const viewer of viewers) {
        if (this.valid(viewer) && !active.signal.aborted) this.send(viewer, image, after.bounds)
      }
    } catch {
      if (!active.signal.aborted) this.end('capture_failed')
    } finally {
      this.active = undefined
      this.schedule()
    }
  }

  private send(viewer: Viewer, image: WindowImage, bounds: Bounds): void {
    if (!viewer.displayed) this.status(viewer, 'streaming')
    const seq = ++viewer.seq
    const epoch = this.epoch
    const data = encodeComputerLive(
      {
        type: 'frame',
        rev: viewer.rev,
        epoch,
        seq,
        width: image.width,
        height: image.height,
        mime: 'image/jpeg',
        bytes: image.jpeg.length,
      },
      image.jpeg,
    )
    viewer.dirty = false
    viewer.sent = Date.now()
    viewer.pending = { epoch, seq, bounds, scale: image.scale, at: this.last }
    this.deadline(viewer)
    viewer.port.send({ type: 'packet', data })
  }

  end(reason: ComputerLiveReason): void {
    for (const viewer of this.viewers) this.remove(viewer, reason)
  }

  private remove(viewer: Viewer, reason?: ComputerLiveReason): void {
    if (!this.viewers.delete(viewer)) return
    clearTimeout(viewer.deadline)
    if (!this.viewers.size) {
      this.active?.abort()
      clearTimeout(this.timer)
      clearInterval(this.monitor)
      this.empty(this.last)
    }
    if (reason) this.status(viewer, reason === 'idle' ? 'ended' : 'unavailable', reason)
    viewer.port.close()
  }
}
