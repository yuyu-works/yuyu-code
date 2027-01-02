import {
  sanitizeRemoteDesktopInputEvent,
  type RemoteDesktopPluginToHostControl,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerToHostControl as Control,
} from '@shared/remote-desktop'
import { matchesConfig, VideoPackets } from '../../remote-host/rd-media/picture'
import type { ViewerRecord } from './host-viewer'

type Resume = Extract<RemoteDesktopPluginToHostControl, { type: 'capture.resumed' }>
type Candidate = { packet: RemoteDesktopVideoPacket; bytes: Uint8Array }
type Output = (packet: RemoteDesktopVideoPacket, bytes: Uint8Array) => void

const MAX_WAIT_MS = 1_000
const MAX_INPUTS = 256
/** Puts a paste in its place among the input, or drops it with the rest of the queue. */
type Place = (kept: boolean) => void
type Handover = {
  queue: (Control | Place)[]
  send: (message: Control) => Promise<void>
  release: () => void
  releasesOnly?: boolean
  deadline?: number
  timer?: ReturnType<typeof setTimeout>
}

// The helper writes a pause before starting a new source. The first complete picture and
// its resume message can reach different callbacks first. Keep at most one restart pair.
export class CaptureGate {
  private readonly packets = new VideoPackets()
  private config?: Candidate
  private first?: Candidate
  private resume?: Resume
  private newest = 0
  private retired = 0
  private source?: boolean
  private awaiting = false
  private expected?: boolean
  private readonly sent = new Set<number>()
  private acknowledged = false
  private paired = false
  private handover?: Handover

  constructor(
    private readonly viewer: ViewerRecord,
    private readonly locked: () => boolean | null,
    private readonly output: Output,
    private readonly requestKey: () => void,
  ) {}

  get live(): boolean {
    return this.source !== undefined && this.source === this.locked() && !this.viewer.closing
  }

  /** The pause fixes the boundary even when the next restart pair is already here. */
  get afterSeq(): number {
    return this.retired
  }

  get canInput(): boolean {
    return this.live && this.acknowledged
  }

  get awaitingHandoverAck(): boolean {
    return !!this.handover && !this.acknowledged
  }

  /** Watch the transfer immediately, but let earlier input reach its target first. */
  placePaste(place: Place): void {
    const handover = this.handover
    if (!handover?.queue.length) return place(true)
    handover.queue.push(place)
    if (!this.acknowledged && handover.queue.length > MAX_INPUTS) this.cancelHandover(handover)
  }

  resetInput(): void {
    this.discardInput()
    this.viewer.dataLaneVideo?.delivery?.cancelMediaRetry()
    this.paired = false
    this.sent.clear()
    this.acknowledged = false
  }

  discardInput(): void {
    this.viewer.dataLaneControl?.input.discardPending()
    this.cancelHandover()
  }

  takeControl(send: Handover['send'], release: () => void): void {
    this.resetInput()
    if (this.live && !this.locked() && !this.viewer.paused && this.viewer.caller.kind !== 'agent')
      this.handover = { queue: [], send, release }
  }

  /** Ends a switch that is out of time, even while the timer itself is late. */
  expire(): boolean {
    const handover = this.handover
    if (handover?.deadline === undefined || performance.now() < handover.deadline) return false
    this.cancelHandover(handover)
    return true
  }

  /** Counts from the first input of a switch. Its confirmation ends the count. */
  private limit(handover: Handover): void {
    if (this.acknowledged || handover.deadline !== undefined) return
    handover.deadline = performance.now() + MAX_WAIT_MS
    handover.timer = setTimeout(() => this.cancelHandover(handover), MAX_WAIT_MS)
  }

  private cancelHandover(expired?: Handover): void {
    const handover = this.handover
    if (!handover || (expired && expired !== handover)) return
    this.handover = undefined
    clearTimeout(handover.timer)
    for (const item of handover.queue.splice(0)) if (typeof item === 'function') item(false)
    // The current send can still be waiting on the clipboard or a plugin write.
    if ((expired || this.acknowledged) && !this.viewer.closing && this.viewer.mode === 'control')
      handover.release()
  }

  defer(message: Control): boolean {
    const handover = this.handover
    if (!handover || this.viewer.noPicture?.asleep) return false
    if (message.type === 'clipboard.target') {
      // The contents travel separately and cannot be replayed with the queued input.
      if (!this.acknowledged) handover.releasesOnly = true
      this.limit(handover)
      return this.expire()
    }
    if (
      message.type !== 'input' &&
      message.type !== 'input.releaseAll' &&
      message.type !== 'clipboard'
    )
      return false
    if (!this.acknowledged && handover.releasesOnly && message.type !== 'input.releaseAll') {
      if (message.type === 'clipboard') return true
      const { event } = message
      if (
        !('action' in event && event.action === 'up') &&
        !(event.kind === 'zoom' && event.phase === 'end')
      )
        return true
    }
    if (message.type !== 'clipboard' || message.paste) this.limit(handover)
    if (this.expire()) return true
    if (message.type === 'clipboard' && !message.paste) this.viewer.clip?.came?.(message)
    const { queue } = handover
    const last = queue.at(-1)
    // A paste has its own position in the queue, even while its bytes are in flight.
    const merged = typeof last === 'function' ? undefined : this.mergeMoves(last, message)
    if (merged) queue[queue.length - 1] = merged
    else if (!this.acknowledged && queue.length >= MAX_INPUTS) this.cancelHandover(handover)
    else queue.push(message)
    return true
  }

  /** One message for two moves in a row: the newer position, or the whole relative distance. */
  private mergeMoves(last: Control | undefined, next: Control): Control | undefined {
    if (last?.type !== 'input' || next.type !== 'input') return
    const { event: from } = last
    const { event: to } = next
    if (from.kind === 'mouseMove' && to.kind === 'mouseMove') return next
    if (this.acknowledged || from.kind !== 'mouseMoveRel' || to.kind !== 'mouseMoveRel') return
    // Null when the sum is further than one message may move.
    const event = sanitizeRemoteDesktopInputEvent({
      kind: 'mouseMoveRel',
      dx: from.dx + to.dx,
      dy: from.dy + to.dy,
    })
    return event ? { ...next, event } : undefined
  }

  private async flush(handover: Handover): Promise<void> {
    // Input arriving during a paste still belongs behind everything already received.
    while (this.handover === handover) {
      const next = handover.queue.shift()
      if (!next) break
      if (typeof next === 'function') next(true)
      else {
        const sent = handover.send(next).catch(() => this.cancelHandover(handover))
        // Once the marker owns input ordering, the image has its own deadline.
        // Let later clicks reach it without waiting on a key held for the image.
        if (!this.viewer.inputTarget.image) await sent
      }
    }
    if (this.handover === handover) this.handover = undefined
  }

  // Clear the sender and every cache that can independently start a new decoding chain.
  pause(reason?: string): void {
    this.awaiting = reason !== undefined
    this.expected = reason === 'locked' ? true : reason === 'unlocked' ? false : undefined
    this.newest = Math.max(this.newest, this.resume?.seq ?? 0)
    this.source = this.config = this.first = this.resume = undefined
    this.retired = this.newest
    this.packets.discardPartial()
    this.discard()
  }

  // Renumbering invalidates delivery, but the helper may already have resumed on the new index.
  discard(): void {
    this.resetInput()
    const viewer = this.viewer
    viewer.lastConfigPacket = viewer.dataLaneConfigPending = null
    viewer.needsConfigReplay = viewer.dataLaneNeedsConfig = true
    viewer.dataLaneWaitingForKeyframe = viewer.waitingForKeyframe = true
    viewer.lastDeliveredWasConfig = false
    viewer.inFlightSeqs = []
    viewer.dataLaneVideo?.delivery?.discard()
    viewer.dataLaneVideo?.discardPictures?.()
    if (viewer.caller.kind === 'remote') {
      viewer.portEntry?.port.send({
        type: 'remoteDesktop.discardPictures',
        viewerId: viewer.viewerId,
      })
    }
  }

  get changed(): boolean {
    const phase = this.source ?? this.expected ?? this.resume?.locked
    return phase !== undefined && phase !== this.locked()
  }

  resumed(message: Resume): void {
    if (
      !this.awaiting ||
      (this.expected !== undefined && message.locked !== this.expected) ||
      !Number.isInteger(message.seq) ||
      message.seq <= this.retired ||
      message.seq > 0xffffffff ||
      typeof message.locked !== 'boolean'
    )
      return
    this.resume = message
    this.open()
  }

  open(): void {
    const { resume, first, config } = this
    if (
      !resume ||
      !first ||
      first.packet.seq !== resume.seq ||
      first.packet.displayIndex !== this.viewer.displayIndex ||
      resume.locked !== this.locked() ||
      this.viewer.closing ||
      (resume.locked && this.viewer.caller.kind === 'agent')
    )
      return
    if (first.packet.kind === 'key') {
      if (
        !config ||
        config.packet.seq + 1 !== resume.seq ||
        !matchesConfig(config.packet, first.packet)
      )
        return
    }
    this.awaiting = false
    this.source = resume.locked
    this.first = this.config = this.resume = undefined
    if (first.packet.kind === 'key' && config) this.output(config.packet, config.bytes)
    if (this.live) this.output(first.packet, first.bytes)
    if (this.live && this.newest > resume.seq) this.requestKey()
  }

  receive(chunk: Uint8Array): boolean {
    return this.packets.push(chunk, (bytes, packet) => {
      if (
        this.viewer.closing ||
        (!this.awaiting && packet.displayIndex !== this.viewer.displayIndex) ||
        !packet.seq ||
        !packet.payload.length ||
        !packet.width ||
        !packet.height
      )
        return
      const { seq, kind } = packet
      if ((!this.awaiting && !this.live) || seq <= this.retired) return
      if (this.live) {
        if (seq <= this.newest) return
        this.newest = seq
        this.output(packet, bytes)
        return
      }
      this.newest = Math.max(seq, this.newest)
      if (kind === 'delta') return
      if (this.resume && seq !== this.resume.seq - Number(kind === 'config')) return
      if (kind === 'config') {
        if (!this.config || seq > this.config.packet.seq) this.config = { packet, bytes }
      } else if (!this.first || seq > this.first.packet.seq) {
        this.first = { packet, bytes }
      }
      this.open()
    })
  }

  delivered(packet: RemoteDesktopVideoPacket): void {
    if (!this.live || packet.kind === 'config') return
    if (packet.kind !== 'delta') this.paired = true
    if (!this.paired || this.viewer.mode !== 'control' || this.viewer.paused) return
    // Mobile viewers can acknowledge a batch with its last sequence.
    if (!this.sent.size) this.viewer.dataLaneVideo?.delivery?.waitForMediaAck()
    this.sent.add(packet.seq)
    if (this.sent.size > 1024) this.sent.delete(this.sent.values().next().value!)
  }

  ack(seq: number): void {
    if (!this.live || !this.sent.has(seq)) return
    const first = !this.acknowledged
    // The timer itself can be late.
    if (first) this.expire()
    this.acknowledged = true
    this.viewer.dataLaneVideo?.delivery?.cancelMediaRetry()
    const { handover } = this
    if (!first || !handover) return
    clearTimeout(handover.timer)
    handover.deadline = undefined
    void this.flush(handover)
  }
}
