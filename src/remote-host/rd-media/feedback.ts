import { BLOCK, HEADER, MAX_BLOCKS, MAX_RTT, MTU, validTime } from './packet'

const FEEDBACK = 2
const BASE = 32
const SAMPLE = 50
export const MAX_SAMPLES = 4
export const MAX_REQUESTS = 96
export const MAX_LOSSES = 40
export const WHOLE = 255
export const MAX_PACKETS = 8192

export interface Sample {
  segment: number
  count: number
  bytes: number // excludes the first packet, whose serialization precedes first
  first: number
  last: number
  firstSent: number
  lastSent: number
  delay: number
  idle: number // longest silence between two of its packets
}

export interface Feedback {
  sequence: number
  key: number | null
  echo: number | null
  held: number
  delay: number | null
  samples: Sample[]
  requests: [frame: number, block: number, index: number][]
  losses: [frame: number, block: number, missing: number][]
}

export function encodeFeedback(f: Feedback): Uint8Array {
  const packet = new Uint8Array(
    BASE + SAMPLE * f.samples.length + 6 * (f.requests.length + f.losses.length),
  )
  const flags =
    Number(f.key !== null) | (Number(f.echo !== null) << 1) | (Number(f.delay !== null) << 2)
  packet.set([FEEDBACK, flags, f.samples.length, f.requests.length, f.losses.length])
  const view = new DataView(packet.buffer)
  view.setUint16(6, Math.round(f.held))
  view.setUint32(8, f.sequence)
  view.setUint32(12, f.key ?? 0)
  view.setFloat64(16, f.echo ?? 0)
  view.setFloat64(24, f.delay ?? 0)
  let offset = BASE
  for (const s of f.samples) {
    view.setUint16(offset, s.segment)
    view.setUint16(offset + 2, s.count)
    view.setUint32(offset + 4, s.bytes)
    view.setFloat64(offset + 8, s.first)
    view.setFloat64(offset + 16, s.last)
    view.setFloat64(offset + 24, s.firstSent)
    view.setFloat64(offset + 32, s.lastSent)
    view.setFloat64(offset + 40, s.delay)
    view.setUint16(offset + 48, Math.min(65535, Math.round(s.idle)))
    offset += SAMPLE
  }
  for (const [frame, block, value] of [...f.requests, ...f.losses]) {
    view.setUint32(offset, frame)
    packet[offset + 4] = block
    packet[offset + 5] = value
    offset += 6
  }
  return packet
}

export function decodeFeedback(packet: Uint8Array): Feedback | null {
  if (packet.length < BASE || packet.length > MTU || packet[0] !== FEEDBACK) return null
  const [, flags, segments, wanted, closed, reserved] = packet
  if (
    flags > 7 ||
    reserved ||
    segments > MAX_SAMPLES ||
    wanted > MAX_REQUESTS ||
    closed > MAX_LOSSES ||
    packet.length !== BASE + SAMPLE * segments + 6 * (wanted + closed)
  )
    return null
  const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
  const held = view.getUint16(6)
  const key = view.getUint32(12)
  const echo = view.getFloat64(16)
  const delay = view.getFloat64(24)
  if (
    held > MAX_RTT ||
    !validTime(echo) ||
    !validTime(Math.abs(delay)) ||
    (!(flags & 1) && key) ||
    (!(flags & 2) && (echo || held)) ||
    (!(flags & 4) && delay)
  )
    return null
  const samples: Sample[] = []
  let offset = BASE
  for (let i = 0; i < segments; i++, offset += SAMPLE) {
    const segment = view.getUint16(offset)
    const count = view.getUint16(offset + 2)
    const bytes = view.getUint32(offset + 4)
    const first = view.getFloat64(offset + 8)
    const last = view.getFloat64(offset + 16)
    const firstSent = view.getFloat64(offset + 24)
    const lastSent = view.getFloat64(offset + 32)
    const low = view.getFloat64(offset + 40)
    const idle = view.getUint16(offset + 48)
    // Relative delay can be negative when the two clocks have different origins.
    if (
      count < 1 ||
      count > MAX_PACKETS ||
      bytes < (count - 1) * (HEADER + 1) ||
      bytes > (count - 1) * MTU ||
      !validTime(first) ||
      !validTime(last) ||
      last < first ||
      idle > Math.round(last - first) ||
      !validTime(firstSent) ||
      !validTime(lastSent) ||
      !validTime(Math.abs(low)) ||
      samples.some((s) => s.segment === segment)
    )
      return null
    samples.push({ segment, count, bytes, first, last, firstSent, lastSent, delay: low, idle })
  }
  const requests: Feedback['requests'] = []
  const losses: Feedback['losses'] = []
  for (let i = 0; i < wanted + closed; i++, offset += 6) {
    const frame = view.getUint32(offset)
    const block = packet[offset + 4]
    const value = packet[offset + 5]
    if (i < wanted) {
      if (
        block === WHOLE
          ? value !== 0
          : block >= MAX_BLOCKS || (value !== WHOLE && value >= BLOCK + 127)
      )
        return null
      requests.push([frame, block, value])
    } else {
      if (block >= MAX_BLOCKS || value > BLOCK + 127) return null
      losses.push([frame, block, value])
    }
  }
  return {
    sequence: view.getUint32(8),
    key: flags & 1 ? key : null,
    echo: flags & 2 ? echo : null,
    held,
    delay: flags & 4 ? delay : null,
    samples,
    requests,
    losses,
  }
}
