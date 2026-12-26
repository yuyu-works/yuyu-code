import {
  REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
} from '@shared/remote-desktop'

export const MTU = 1100
export const HEADER = 40
export const PAYLOAD = MTU - HEADER
export const BLOCK = 48
export const MAX_FRAME = REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES + REMOTE_DESKTOP_VIDEO_HEADER_BYTES
export const MAX_BLOCKS = Math.ceil(MAX_FRAME / PAYLOAD / BLOCK)
export const MAX_RTT = 10_000
// Five bytes: the ping tag followed by the latest picture's uint32 serial in network order.
export const PING = 3
const VIDEO = 1
const MOVE = 4

// Only compare serials within half a cycle. Zero is a valid serial after wrap.
export function newer(a: number, b: number): boolean {
  return ((a - b) | 0) > 0
}

export function validTime(value: number): boolean {
  return value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

// Spread the last few shards over all blocks. A tiny last block would be
// disproportionately expensive to protect. The last shard is zero padded.
export function layout(bytes: number) {
  const count = Math.ceil(bytes / PAYLOAD)
  return { count, blocks: Math.ceil(count / BLOCK), size: Math.ceil(bytes / count) }
}

export function blockStart(count: number, blocks: number, block: number): number {
  return Math.floor((count * block) / blocks)
}

export interface Shard {
  frame: number
  bytes: number
  key: boolean
  captured: number
  blocks: number
  block: number
  data: number
  parity: number
  index: number
  payload: Uint8Array
  sequence: number
  segment: number
  resent: boolean
  sent: number
  rtt: number
}

// All multi-byte fields use network byte order. Both times are in milliseconds
// on the sender's monotonic clock, independent of the video header timestamp.
export function encodeShard(s: Shard): Uint8Array {
  const packet = new Uint8Array(HEADER + s.payload.length)
  packet.set([
    VIDEO,
    Number(s.key) | (Number(s.resent) << 1),
    s.block,
    s.blocks,
    s.data,
    s.parity,
    s.index,
  ])
  const view = new DataView(packet.buffer)
  view.setUint32(8, s.sequence)
  view.setUint32(12, s.frame)
  view.setUint32(16, s.bytes)
  view.setFloat64(20, s.captured)
  view.setFloat64(28, s.sent)
  view.setUint16(36, Math.round(s.rtt))
  view.setUint16(38, s.segment)
  packet.set(s.payload, HEADER)
  return packet
}

export function decodeShard(packet: Uint8Array): Shard | null {
  if (packet.length <= HEADER || packet.length > MTU || packet[0] !== VIDEO) return null
  const [, flags, block, blocks, data, parity, index, reserved] = packet
  if (flags > 3 || reserved || block >= blocks || parity > 127 || index >= data + parity)
    return null
  const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
  const bytes = view.getUint32(16)
  if (bytes < REMOTE_DESKTOP_VIDEO_HEADER_BYTES || bytes > MAX_FRAME) return null
  const shape = layout(bytes)
  if (blocks !== shape.blocks || packet.length !== HEADER + shape.size) return null
  const start = blockStart(shape.count, blocks, block)
  if (data !== blockStart(shape.count, blocks, block + 1) - start) return null
  const captured = view.getFloat64(20)
  const sent = view.getFloat64(28)
  const rtt = view.getUint16(36)
  if (!validTime(captured) || !validTime(sent) || sent < captured || rtt > MAX_RTT) return null
  return {
    frame: view.getUint32(12),
    bytes,
    key: !!(flags & 1),
    captured,
    blocks,
    block,
    data,
    parity,
    index,
    payload: packet.subarray(HEADER),
    sequence: view.getUint32(8),
    segment: view.getUint16(38),
    resent: !!(flags & 2),
    sent,
    rtt,
  }
}

/** Tells the receiver which picture was the last, in case every packet of it was lost. */
export function encodePing(frame: number): Uint8Array {
  const packet = new Uint8Array(5)
  packet[0] = PING
  new DataView(packet.buffer).setUint32(1, frame)
  return packet
}

export function decodePing(packet: Uint8Array): number | null {
  if (packet.length !== 5 || packet[0] !== PING) return null
  return new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(1)
}

export function encodeMove(sequence: number, x: number, y: number): Uint8Array {
  const packet = new Uint8Array(13)
  packet[0] = MOVE
  const view = new DataView(packet.buffer)
  view.setUint32(1, sequence)
  view.setFloat32(5, x)
  view.setFloat32(9, y)
  return packet
}

// Only absolute positions supersede earlier input. Relative motion and
// button, wheel and keyboard events still require ordered, reliable delivery.
export class MouseMoves {
  private last?: number

  receive(packet: Uint8Array): { kind: 'mouseMove'; x: number; y: number } | null {
    if (packet.length !== 13 || packet[0] !== MOVE) return null
    const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
    const sequence = view.getUint32(1)
    if (this.last !== undefined && !newer(sequence, this.last)) return null
    const x = view.getFloat32(5)
    const y = view.getFloat32(9)
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null
    this.last = sequence
    return { kind: 'mouseMove', x, y }
  }
}
