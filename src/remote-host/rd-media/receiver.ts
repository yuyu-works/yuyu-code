import { Accounting } from './accounting'
import { encodeFeedback, MAX_REQUESTS, WHOLE, type Feedback } from './feedback'
import { blockStart, decodePing, decodeShard, layout, newer } from './packet'
import { repair } from './parity'
import { decodePicture } from './picture'
import type { MediaIO } from './sender'

const WINDOW = 64
const MAX_GROUPS = 192
interface Group {
  data: number
  parity: number
  shards: Map<number, Uint8Array>
  asked: Map<number, number>
  rounds: number
  done: boolean
}
interface Frame {
  id: number
  key: boolean
  captured: number
  bytes: number
  groups: (Group | undefined)[]
  left: number
  progress: number
  asked: number
  complete?: Uint8Array
}
interface Gap {
  progress: number
  asked: number
}

function assemble(frame: Frame): Uint8Array | null {
  const out = new Uint8Array(frame.bytes)
  const { count, size, blocks } = layout(frame.bytes)
  for (let b = 0; b < blocks; b++) {
    const group = frame.groups[b]!
    const start = blockStart(count, blocks, b)
    for (let i = 0; i < group.data; i++) {
      const offset = (start + i) * size
      out.set(group.shards.get(i)!.subarray(0, frame.bytes - offset), offset)
    }
  }
  const video = decodePicture(out)?.frame
  if (!video || frame.key !== (video.kind === 'key' || video.kind === 'jpeg')) return null
  return out
}

export class MediaReceiver {
  private readonly io: MediaIO & { show: (bytes: Uint8Array, captured: number) => void }
  private accounting = new Accounting()
  private frames = new Map<number, Frame>()
  private gaps = new Map<number, Gap>()
  private groups = 0
  private next = 1
  private highest = 0
  private lastBlock = -1
  private needKey: number | null = null
  private rtt = 100
  private repeat: Feedback['requests'] = []
  private lastReport = -Infinity
  private heard: number | null = null
  private waiting: number | null = null

  get lastReceived(): number | null {
    return this.heard
  }

  get waitingSince(): number | null {
    return this.waiting
  }

  constructor(io: MediaIO & { show: (bytes: Uint8Array, captured: number) => void }) {
    this.io = io
  }

  receive(packet: Uint8Array): void {
    const now = this.io.now()
    const latest = decodePing(packet)
    if (latest !== null) {
      this.heard = now
      this.expect(latest, now)
      return
    }
    const s = decodeShard(packet)
    if (!s || !this.accounting.record(s, now)) return
    this.heard = now
    if (s.rtt) this.rtt = s.rtt
    const id = s.frame
    if (id !== this.next && !newer(id, this.next)) return
    this.waiting ??= now
    if (this.needKey !== null && !s.key) return
    const distance = (id - this.next) >>> 0
    if (
      this.needKey !== null ||
      distance >= WINDOW ||
      this.groups + (this.frames.has(id) ? 0 : s.blocks) > MAX_GROUPS
    ) {
      if (!s.key) {
        // A large key frame can still be making progress. Never displace
        // it with a delta, even when the reordering window is exhausted.
        if (!this.frames.get(this.next)?.key) this.abandon(id)
        return
      }
      this.reset(id)
    }
    if (!s.resent && newer(id, this.highest)) {
      this.highest = id
      this.lastBlock = s.block
    } else if (!s.resent && id === this.highest) this.lastBlock = Math.max(this.lastBlock, s.block)

    let frame = this.frames.get(id)
    if (!frame) {
      this.gaps.delete(id)
      frame = {
        id,
        key: s.key,
        captured: s.captured,
        bytes: s.bytes,
        groups: new Array(s.blocks),
        left: s.blocks,
        progress: now,
        asked: -Infinity,
      }
      this.frames.set(id, frame)
      this.groups += s.blocks
    }
    if (
      frame.complete ||
      frame.key !== s.key ||
      frame.bytes !== s.bytes ||
      frame.captured !== s.captured
    )
      return
    const group = (frame.groups[s.block] ??= {
      data: s.data,
      parity: s.parity,
      shards: new Map(),
      asked: new Map(),
      rounds: 0,
      done: false,
    })
    if (group.done || group.parity !== s.parity || group.shards.has(s.index)) return
    group.shards.set(s.index, new Uint8Array(s.payload))
    frame.progress = now
    if (!repair(group.shards, group.data)) return
    group.done = true
    if (--frame.left) return
    const bytes = assemble(frame)
    if (!bytes) {
      this.abandon(id)
      return
    }
    frame.complete = bytes
    frame.groups.fill(undefined)
    if (frame.key && id !== this.next) {
      this.next = id
      this.needKey = null
      for (const [other, old] of this.frames) {
        if (newer(id, other)) this.remove(old)
      }
      this.gaps.clear()
      this.repeat = []
    }
    this.flush()
  }

  // Nothing follows the last picture to reveal that all of its packets were lost.
  private expect(id: number, now: number): void {
    if (this.needKey !== null || (id !== this.next && !newer(id, this.next))) return
    this.waiting ??= now
    if ((id - this.next) >>> 0 >= WINDOW) this.abandon(id)
    else if (newer(id, this.highest)) {
      this.highest = id
      this.lastBlock = -1
    }
  }

  private remove(frame: Frame): void {
    this.frames.delete(frame.id)
    this.groups -= frame.groups.length
  }

  private flush(): void {
    let frame = this.frames.get(this.next)
    while (frame?.complete) {
      this.remove(frame)
      this.next = (this.next + 1) >>> 0
      this.waiting = this.frames.size || newer(this.highest, frame.id) ? this.io.now() : null
      this.io.show(frame.complete, frame.captured)
      frame = this.frames.get(this.next)
    }
  }

  private reset(next: number): void {
    this.frames.clear()
    this.gaps.clear()
    this.groups = 0
    this.next = next
    this.highest = (next - 1) >>> 0
    this.lastBlock = -1
    this.needKey = null
    this.repeat = []
  }

  private abandon(id: number): void {
    this.reset((id + 1) >>> 0)
    this.needKey = id
  }

  private missing(now: number): Feedback['requests'] {
    const requests: Feedback['requests'] = []
    const timeout = Math.max(600, 2.5 * this.rtt + 150)
    const retry = this.rtt + 25
    // The sender discards its old history when it starts a new key frame.
    // Don't time out an older gap while the new key is still arriving.
    let from = this.next
    for (const frame of this.frames.values()) {
      if (frame.key && newer(frame.id, from)) from = frame.id
    }
    for (let offset = 0; offset < WINDOW && requests.length < MAX_REQUESTS; offset++) {
      const id = (from + offset) >>> 0
      if (id !== this.highest && !newer(this.highest, id)) break
      const frame = this.frames.get(id)
      if (frame?.complete) continue
      let status = frame ?? this.gaps.get(id)
      if (!status) {
        status = { progress: now, asked: -Infinity }
        this.gaps.set(id, status)
      }
      if (now - status.progress > timeout) {
        if (this.frames.get(from)?.key && id !== from) break
        this.abandon(id)
        return []
      }
      if (!frame) {
        if (now - status.asked > retry) {
          requests.push([id, WHOLE, 0])
          status.asked = now
        }
        continue
      }
      for (let b = 0; b < frame.groups.length && requests.length < MAX_REQUESTS; b++) {
        const group = frame.groups[b]
        if (
          group?.done ||
          (id === this.highest && b >= this.lastBlock && now - frame.progress <= 20)
        )
          continue
        if (!group) {
          if (now - frame.asked > retry) {
            requests.push([id, b, WHOLE])
            frame.asked = now
          }
        } else this.request(group, id, b, now, requests)
      }
    }
    return requests
  }

  private request(
    group: Group,
    id: number,
    block: number,
    now: number,
    requests: Feedback['requests'],
  ): void {
    for (const [index, time] of group.asked) {
      if (group.shards.has(index) || now - time > this.rtt + 25) group.asked.delete(index)
    }
    let need = group.data - group.shards.size - group.asked.size
    if (need <= 0) return
    need += group.rounds++ ? Math.ceil(need * 0.3) : Math.floor(need * 0.15)
    for (
      let i = 0;
      i < group.data + group.parity && need > 0 && requests.length < MAX_REQUESTS;
      i++
    ) {
      if (group.shards.has(i) || group.asked.has(i)) continue
      requests.push([id, block, i])
      group.asked.set(i, now)
      need--
    }
  }

  tick(hidden = false): void {
    const now = this.io.now()
    if (hidden && now - this.lastReport < 500) return
    const wanted = this.missing(now)
    if (!wanted.length && !this.repeat.length && now - this.lastReport < 40) return
    const requests = [...wanted, ...this.repeat].slice(0, MAX_REQUESTS)
    this.repeat = wanted
    this.lastReport = now
    this.io.send(encodeFeedback(this.accounting.report(now, this.needKey, requests)))
  }
}
