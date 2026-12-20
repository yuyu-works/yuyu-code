import { randomUUID } from 'node:crypto'
import type { PortChannel } from '@shared/port-channel'
import type { ComputerFrame } from '@shared/computer-use'
import {
  encodeComputerLive,
  type ComputerLiveReason,
  type ComputerLiveCommand,
  type ComputerLiveState,
} from '@shared/remote/computer-live'
import type {
  ComputerLiveGate,
  FromComputerLive,
  ToComputerLive,
} from '@shared/remote/computer-live-port'
import type { ComputerUse, LiveWindowTarget } from './service'
import type { CaptureWindow, WindowImage, SendWindowInput, WindowInput } from './window'

const PERIOD = 500
const TIMEOUT = 5000
type Source = Pick<
  ComputerUse,
  | 'liveTarget'
  | 'frame'
  | 'onLiveChange'
  | 'takeLive'
  | 'releaseLive'
  | 'liveControlled'
  | 'withLiveInput'
>
type Intent = Extract<ComputerLiveCommand, { id: number }>
interface Controls {
  capture: CaptureWindow
  visibility(
    target: LiveWindowTarget,
    bounds: Bounds,
    signal: AbortSignal,
  ): Promise<ComputerLiveReason>
  input: SendWindowInput
  assertWritable(id: string): void
}
type Bounds = ComputerFrame['bounds']
interface Presented {
  epoch: string
  seq: number
  bounds: Bounds
  scale: number
  at: number
}
interface Viewer {
  gate: ComputerLiveGate
  inputReason?: ComputerLiveReason | null
  lastId: number
  streaming: boolean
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
    private readonly controls: Controls,
  ) {
    source.onLiveChange((id, change) => {
      const session = this.sessions.get(id)
      if (change === 'forbidden') session?.end('forbidden')
      else if (change === 'end') session?.end('idle')
      else session?.refresh(change === 'invalidate')
    })
  }

  connect(
    id: string,
    port: PortChannel<FromComputerLive>,
    current: () => boolean,
    gate: ComputerLiveGate,
  ): void {
    if (!current()) {
      gate.close()
      return denyWindow(port, 'forbidden')
    }
    let session = this.sessions.get(id)
    if (!session) {
      session = new WindowSession(
        id,
        this.source,
        this.controls,
        this.recentCaptures.get(id) ?? -Infinity,
        (last) => this.release(id, last),
      )
      this.sessions.set(id, session)
    }
    session.add(port, current, gate)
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
  private hidden?: AbortController
  private revision = 0
  private controller?: { viewer: Viewer; id: string; target: LiveWindowTarget }
  private operation?: { viewer: Viewer; abort: AbortController }

  constructor(
    private readonly id: string,
    private readonly source: Source,
    private readonly controls: Controls,
    private last: number,
    private readonly empty: (last: number) => void,
  ) {}

  add(port: PortChannel<FromComputerLive>, current: () => boolean, gate: ComputerLiveGate): void {
    const viewer: Viewer = {
      gate,
      lastId: 0,
      streaming: false,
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
        if (message.id <= viewer.lastId) return
        viewer.lastId = message.id
        void this.perform(viewer, message)
        return
    }
    viewer.dirty = true
    this.schedule()
  }

  private dropControl(): void {
    this.operation?.abort.abort()
    const owner = this.controller
    this.controller = undefined
    if (!owner) return
    owner.viewer.gate.release()
    this.source.releaseLive(this.id)
  }

  private reply(
    viewer: Viewer,
    id: number,
    reason: ComputerLiveReason | null,
    controlId?: string,
  ): void {
    if (!this.valid(viewer)) return
    viewer.port.send({
      type: 'packet',
      data: encodeComputerLive({
        type: 'result',
        id,
        ok: !reason,
        ...(reason ? { reason } : {}),
        ...(controlId ? { controlId, rev: viewer.rev } : {}),
      }),
    })
  }

  private async perform(viewer: Viewer, intent: Intent): Promise<void> {
    const { id } = intent
    const reject = (reason: ComputerLiveReason): void => this.reply(viewer, id, reason)
    if (this.operation || this.hidden) return reject('control_busy')
    this.sync()
    const frame = viewer.displayed
    const target = this.target
    if (
      !target ||
      !frame ||
      frame.epoch !== intent.epoch ||
      frame.seq !== intent.seq ||
      viewer.pending ||
      viewer.dirty
    )
      return reject('stale_frame')
    if (Date.now() - frame.at > 10000) {
      this.refresh()
      return reject('stale_frame')
    }
    if (viewer.inputReason !== null) return reject(viewer.inputReason ?? 'input_unsupported')
    const take = intent.type === 'takeOver'
    if (take) {
      if (this.controller) return reject('control_busy')
    } else if (
      this.controller?.viewer !== viewer ||
      this.controller.id !== intent.controlId ||
      !this.source.liveControlled(this.id, target.epoch)
    )
      return reject('not_controller')

    const abort = new AbortController()
    const { signal } = abort
    this.operation = { viewer, abort }
    const current = (): boolean => {
      if (signal.aborted || !this.valid(viewer)) return false
      const now = this.source.liveTarget(this.id)
      return (
        typeof now !== 'string' &&
        now.epoch === target.epoch &&
        viewer.displayed === frame &&
        !viewer.pending &&
        (take || !viewer.dirty) &&
        Date.now() - frame.at <= 10000
      )
    }
    let claimed = false
    let paused = false
    const timeout = setTimeout(() => abort.abort(), TIMEOUT)
    try {
      this.controls.assertWritable(this.id)
      const denial = take ? await viewer.gate.check('claim') : null
      if (denial) {
        return reject(denial)
      }
      claimed = take
      if (!current()) return reject('stale_frame')
      if (take) {
        paused = await this.source.takeLive(this.id, target.epoch, signal)
        if (!paused) return reject('control_busy')
      }
      const actual = await this.source.frame()
      if (!current() || !actual?.visible || !sameBounds(frame.bounds, actual.bounds)) {
        this.refresh(true)
        return reject('stale_frame')
      }
      const revoked = await viewer.gate.check('verify')
      if (revoked) {
        if (!take) this.refresh(true)
        return reject(revoked)
      }
      this.controls.assertWritable(this.id)
      if (!current()) return reject('stale_frame')
      if (!this.source.liveControlled(this.id, target.epoch)) return reject('not_controller')
      if (take) {
        const controlId = randomUUID()
        this.controller = { viewer, id: controlId, target }
        claimed = paused = false
        viewer.displayed = undefined
        this.status(viewer, 'streaming')
        this.deadline(viewer)
        this.refresh()
        return this.reply(viewer, id, null, controlId)
      }
      const point = (fraction: number, length: number): number =>
        Math.floor(fraction * Math.round(length * frame.scale)) / frame.scale
      const input: WindowInput =
        intent.type === 'click'
          ? {
              op: 'click',
              x: point(intent.u, frame.bounds.width),
              y: point(intent.v, frame.bounds.height),
            }
          : { op: 'type', text: intent.text }
      const error = await this.source.withLiveInput(this.id, target.epoch, () => {
        if (!current()) return Promise.resolve('stale_frame' as const)
        return this.controls.input(target, frame.bounds, frame.scale, input, signal)
      })
      this.reply(viewer, id, signal.aborted ? 'stale_frame' : error)
      if (
        error === 'locked' ||
        error === 'screen_recording' ||
        error === 'window_gone' ||
        error === 'not_visible'
      )
        return this.end(error)
      this.refresh(error === 'stale_frame' || error === 'accessibility')
    } catch {
      this.dropControl()
      reject('forbidden')
    } finally {
      clearTimeout(timeout)
      if (claimed) viewer.gate.release()
      if (paused) this.source.releaseLive(this.id)
      this.operation = undefined
      this.schedule()
    }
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
    viewer.streaming = state === 'streaming'
    viewer.port.send({
      type: 'status',
      state: {
        state,
        reason: reason ?? (viewer.streaming ? (viewer.inputReason ?? undefined) : undefined),
        rev: ++viewer.rev,
        retryable: reason !== 'forbidden',
        ...(viewer.streaming && viewer.inputReason === null ? { actions: ['click', 'type'] } : {}),
      },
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
    this.dropControl()
    this.hidden?.abort()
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
    if (this.controller && !this.source.liveControlled(this.id, this.controller.target.epoch))
      invalidate = true
    this.sync(invalidate)
    this.revision++
    for (const viewer of this.viewers) viewer.dirty = true
    this.schedule()
  }

  private async reportHidden(bounds: Bounds): Promise<void> {
    if (!this.target || this.hidden) return
    const abort = (this.hidden = new AbortController())
    this.dropControl()
    try {
      const reason = await this.controls.visibility(this.target, bounds, abort.signal)
      if (!abort.signal.aborted) this.end(reason)
    } finally {
      this.hidden = undefined
      this.schedule()
    }
  }

  // The idle check asks for geometry only. It never triggers a periodic screenshot.
  private async inspect(): Promise<void> {
    if (this.checking || this.active || this.hidden || this.operation) return
    this.checking = true
    try {
      for (const viewer of this.viewers) this.valid(viewer)
      this.sync()
      if (!this.target || !this.bounds || !this.viewers.size) return
      const revision = this.revision
      await this.checkAccess(
        [...this.viewers].filter((v) => v.started),
        true,
      )
      if (revision !== this.revision || !this.viewers.size) return
      const frame = await this.source.frame()
      if (revision !== this.revision || !this.viewers.size || !this.bounds) return
      if (!frame) this.end('window_gone')
      else if (!frame.visible) await this.reportHidden(frame.bounds)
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
    if (this.active || this.timer || !this.target || this.operation || this.hidden) return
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

  private async checkAccess(viewers: Viewer[], idle = false): Promise<void> {
    await Promise.all(
      viewers.map(async (viewer) => {
        if (!this.valid(viewer)) return
        const reason = await viewer.gate.check('inspect').catch(() => 'host_offline' as const)
        if (!this.valid(viewer)) return
        if (reason && reason !== 'input_unsupported' && reason !== 'accessibility')
          return this.remove(viewer, reason)
        if (reason === viewer.inputReason) return
        if (reason && this.controller?.viewer === viewer) this.dropControl()
        viewer.inputReason = reason
        if (idle && viewer.streaming) {
          this.status(viewer, 'streaming')
          // Require a new acknowledged image before re-enabling input.
          if (!reason) {
            viewer.dirty = true
            this.schedule()
          }
        } else viewer.streaming = false
      }),
    )
  }

  private async run(): Promise<void> {
    if (this.operation || this.hidden) return
    this.sync()
    const target = this.target
    const viewers = this.eligible().filter((v) => Date.now() - v.sent >= PERIOD)
    if (!target || !viewers.length) return this.schedule()
    const active = (this.active = new AbortController())
    const fresh = (): boolean => {
      if (active.signal.aborted || !viewers.some((v) => this.valid(v))) return false
      this.sync()
      return !active.signal.aborted
    }
    try {
      await this.checkAccess(viewers)
      if (!fresh()) return
      const before = await this.source.frame()
      if (!fresh()) return
      if (!before) return this.end('window_gone')
      if (!before.visible) return await this.reportHidden(before.bounds)
      if (this.bounds && !sameBounds(before.bounds, this.bounds)) return this.refresh(true)
      // A new read of this same target requests another frame. Only a change
      // of target or access cancels the image already being captured.
      const revision = this.revision
      this.last = Date.now()
      const image = await this.controls.capture(target, before.bounds, active.signal)
      if (!fresh()) return
      if (typeof image === 'string') return this.end(image)
      const after = await this.source.frame()
      if (!fresh()) return
      if (!after) return this.end('window_gone')
      if (!after.visible) return await this.reportHidden(after.bounds)
      if (
        !sameBounds(before.bounds, after.bounds) ||
        (this.scale !== undefined && this.scale !== image.scale)
      )
        return this.refresh(true)
      await this.checkAccess(viewers)
      if (!fresh()) return
      this.bounds = after.bounds
      this.scale = image.scale
      for (const viewer of viewers) {
        if (this.valid(viewer) && !active.signal.aborted)
          this.send(viewer, image, after.bounds, revision)
      }
    } catch {
      if (!active.signal.aborted) this.end('capture_failed')
    } finally {
      this.active = undefined
      this.schedule()
    }
  }

  private send(viewer: Viewer, image: WindowImage, bounds: Bounds, revision: number): void {
    if (!viewer.streaming) this.status(viewer, 'streaming')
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
    viewer.dirty = revision !== this.revision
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
    if (this.operation?.viewer === viewer || this.controller?.viewer === viewer) this.dropControl()
    viewer.gate.close()
    clearTimeout(viewer.deadline)
    if (!this.viewers.size) {
      this.active?.abort()
      this.hidden?.abort()
      clearTimeout(this.timer)
      clearInterval(this.monitor)
      this.empty(this.last)
    }
    if (reason) this.status(viewer, reason === 'idle' ? 'ended' : 'unavailable', reason)
    viewer.port.close()
  }
}
