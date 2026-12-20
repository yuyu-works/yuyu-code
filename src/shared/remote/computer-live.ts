// Only subscription and status messages travel over the paired control channel.
// Frames and user input belong to a single authorized data stream.
export const COMPUTER_LIVE_FEATURE = 'computer-live-v1'
export const COMPUTER_LIVE_MAX_FRAME_BYTES = 192 * 1024
export const COMPUTER_LIVE_MAX_SIDE = 1280
export const COMPUTER_LIVE_MAX_TEXT_BYTES = 4096
const MAX_HEADER_BYTES = 32 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

const reasons = [
  'host_timeout',
  'no_window',
  'idle',
  'frame_timeout',
  'relay_restricted',
  'policy',
  'no_rd_node',
  'signed-out',
  'account_mismatch',
  'busy',
  'account-limit',
  'update_host',
  'update_viewer',
  'host_offline',
  'disabled',
  'remote_disabled',
  'approval_pending',
  'forbidden',
  'screen_recording',
  'accessibility',
  'permission_unknown',
  'minimized',
  'not_visible',
  'window_gone',
  'locked',
  'screen_only',
  'remote_target',
  'capture_unsupported',
  'capture_failed',
  'frame_too_large',
  'control_busy',
  'not_controller',
  'stale_frame',
  'focus_lost',
  'input_unsupported',
] as const
export type ComputerLiveReason = (typeof reasons)[number]
export function isComputerLiveReason(value: unknown): value is ComputerLiveReason {
  return reasons.some((reason) => reason === value)
}

export interface ComputerLiveState {
  state: 'waiting' | 'ready' | 'streaming' | 'unavailable' | 'ended'
  reason?: ComputerLiveReason
  retryable: boolean
  actions?: ('click' | 'type')[]
  rev: number
}
export type ComputerLiveRequest =
  | { type: 'computer.live.subscribe'; requestId: string; sessionId: string }
  | { type: 'computer.live.renew'; viewerId: string }
  | { type: 'computer.live.unsubscribe'; viewerId: string }

interface FrameRef {
  epoch: string
  seq: number
}
export type ComputerLiveCommand =
  | { type: 'refresh' }
  | (FrameRef & { type: 'ack' })
  | (FrameRef & { type: 'takeOver'; id: number })
  | (FrameRef & { type: 'click'; id: number; controlId: string; u: number; v: number })
  | (FrameRef & { type: 'type'; id: number; controlId: string; text: string })

export type ComputerLiveHeader =
  | (FrameRef & {
      type: 'frame'
      rev: number
      width: number
      height: number
      mime: 'image/jpeg'
      bytes: number
    })
  | {
      type: 'result'
      id: number
      ok: boolean
      reason?: ComputerLiveReason
      controlId?: string
      rev?: number
    }

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
}
function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function fraction(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value < 1
}

export function parseComputerLiveRequest(value: unknown): ComputerLiveRequest | null {
  if (!record(value)) return null
  const { type, requestId, sessionId, viewerId } = value
  if (
    type === 'computer.live.subscribe' &&
    Object.keys(value).length === 3 &&
    typeof requestId === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(requestId) &&
    typeof sessionId === 'string' &&
    sessionId.length > 0 &&
    sessionId.length <= 256
  ) {
    return { type, requestId, sessionId }
  }
  if (
    (type === 'computer.live.renew' || type === 'computer.live.unsubscribe') &&
    Object.keys(value).length === 2 &&
    uuid(viewerId)
  )
    return { type, viewerId }
  return null
}

function command(value: unknown): ComputerLiveCommand | null {
  if (!record(value)) return null
  const { type, epoch, seq, id, controlId, u, v, text } = value
  const size = Object.keys(value).length
  if (type === 'refresh' && size === 1) return { type }
  if (!uuid(epoch) || !counter(seq)) return null
  if (type === 'ack' && size === 3) return { type, epoch, seq }
  if (!counter(id)) return null
  if (type === 'takeOver' && size === 4) return { type, epoch, seq, id }
  if (!uuid(controlId)) return null
  if (type === 'click' && size === 7 && fraction(u) && fraction(v))
    return { type, epoch, seq, id, controlId, u, v }
  if (
    type === 'type' &&
    size === 6 &&
    typeof text === 'string' &&
    text.length > 0 &&
    encoder.encode(text).length <= COMPUTER_LIVE_MAX_TEXT_BYTES
  )
    return { type, epoch, seq, id, controlId, text }
  return null
}

function invalid(): never {
  // A JSON parser's error message can contain the user's input.
  throw new Error('Invalid computer live record')
}

export class ComputerLiveDecoder {
  private readonly buffer = new Uint8Array(MAX_HEADER_BYTES)
  private used = 0
  private length = 0
  private lastId = 0
  private failed = false

  push(chunk: Uint8Array): ComputerLiveCommand[] {
    if (this.failed) invalid()
    const commands: ComputerLiveCommand[] = []
    let offset = 0
    try {
      while (offset < chunk.length) {
        // A zero length means the next four bytes are a length prefix.
        const target = this.length || 4
        const count = Math.min(target - this.used, chunk.length - offset)
        this.buffer.set(chunk.subarray(offset, offset + count), this.used)
        this.used += count
        offset += count
        if (this.used < target) break
        this.used = 0
        if (this.length === 0) {
          this.length = new DataView(this.buffer.buffer).getUint32(0)
          if (!this.length || this.length > MAX_HEADER_BYTES) invalid()
          continue
        }
        const message = command(JSON.parse(decoder.decode(this.buffer.subarray(0, this.length))))
        this.buffer.fill(0, 0, this.length)
        this.length = 0
        if (!message) invalid()
        if ('id' in message) {
          if (message.id <= this.lastId) invalid()
          this.lastId = message.id
        }
        commands.push(message)
      }
      return commands
    } catch {
      this.buffer.fill(0)
      this.failed = true
      invalid()
    }
  }
}

export function encodeComputerLive(header: ComputerLiveHeader, jpeg?: Uint8Array): Uint8Array {
  if (header.type === 'frame') {
    const { epoch, seq, rev, width, height, mime, bytes } = header
    if (
      !uuid(epoch) ||
      !counter(seq) ||
      !counter(rev) ||
      mime !== 'image/jpeg' ||
      !counter(width) ||
      width > COMPUTER_LIVE_MAX_SIDE ||
      !counter(height) ||
      height > COMPUTER_LIVE_MAX_SIDE ||
      !counter(bytes) ||
      bytes > COMPUTER_LIVE_MAX_FRAME_BYTES ||
      jpeg?.length !== bytes ||
      Object.keys(header).length !== 8
    )
      invalid()
  } else if (header.type === 'result') {
    const { id, ok, reason, controlId, rev } = header
    if (
      jpeg !== undefined ||
      !counter(id) ||
      typeof ok !== 'boolean' ||
      (reason !== undefined && !isComputerLiveReason(reason)) ||
      (controlId !== undefined && (!ok || !uuid(controlId) || !counter(rev))) ||
      (rev !== undefined && !counter(rev)) ||
      Object.keys(header).some(
        (key) => !['type', 'id', 'ok', 'reason', 'controlId', 'rev'].includes(key),
      )
    )
      invalid()
  } else invalid()
  const json = encoder.encode(JSON.stringify(header))
  if (json.length > MAX_HEADER_BYTES) invalid()
  const bytes = new Uint8Array(4 + json.length + (jpeg?.length ?? 0))
  new DataView(bytes.buffer).setUint32(0, json.length)
  bytes.set(json, 4)
  if (jpeg) bytes.set(jpeg, 4 + json.length)
  return bytes
}
