import { utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES } from './RemoteDesktopCursorImage';

export const REMOTE_DESKTOP_VIDEO_HEADER_BYTES = 24;
export const REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const REMOTE_DESKTOP_CONTROL_HEADER_BYTES = 4;
export const REMOTE_DESKTOP_MAX_CONTROL_MESSAGE_BYTES = 64 * 1024;

const VIDEO_VERSION = 1;
const MAX_DISPLAY_INDEX = 15;
const UINT32_RANGE = 0x100000000;
const CURSOR_INCLUDED = 1;
const HARDWARE_ENCODED = 2;
const EMPTY_BODY = new Uint8Array(0);

export type RemoteDesktopFrameKind = 'config' | 'key' | 'delta' | 'jpeg';

export interface RemoteDesktopVideoPacket {
  kind: RemoteDesktopFrameKind;
  displayIndex: number;
  cursorIncluded: boolean;
  hardwareEncoded: boolean;
  seq: number;
  timestampUs: number;
  width: number;
  height: number;
  payload: Uint8Array;
}

function kindByte(kind: RemoteDesktopFrameKind): number {
  switch (kind) {
    case 'config': return 0x01;
    case 'key': return 0x02;
    case 'delta': return 0x03;
    case 'jpeg': return 0x10;
    default: throw new RangeError('Invalid video frame kind');
  }
}

function frameKind(byte: number): RemoteDesktopFrameKind | null {
  switch (byte) {
    case 0x01: return 'config';
    case 0x02: return 'key';
    case 0x03: return 'delta';
    case 0x10: return 'jpeg';
    default: return null;
  }
}

function unsigned(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

export function encodeRemoteDesktopVideoFrame(packet: RemoteDesktopVideoPacket): Uint8Array {
  if (!unsigned(packet.displayIndex, MAX_DISPLAY_INDEX) || !unsigned(packet.seq, 0xffffffff) ||
    !unsigned(packet.timestampUs, Number.MAX_SAFE_INTEGER) ||
    !unsigned(packet.width, 0xffff) || !unsigned(packet.height, 0xffff) ||
    packet.payload.length > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES) {
    throw new RangeError('Invalid video packet');
  }
  const out = new Uint8Array(REMOTE_DESKTOP_VIDEO_HEADER_BYTES + packet.payload.length);
  const header = new DataView(out.buffer);
  out[0] = VIDEO_VERSION;
  out[1] = kindByte(packet.kind);
  out[2] = packet.displayIndex;
  out[3] = (packet.cursorIncluded ? CURSOR_INCLUDED : 0) | (packet.hardwareEncoded ? HARDWARE_ENCODED : 0);
  header.setUint32(4, packet.seq);
  header.setUint32(8, Math.floor(packet.timestampUs / UINT32_RANGE));
  header.setUint32(12, packet.timestampUs % UINT32_RANGE);
  header.setUint16(16, packet.width);
  header.setUint16(18, packet.height);
  header.setUint32(20, packet.payload.length);
  out.set(packet.payload, REMOTE_DESKTOP_VIDEO_HEADER_BYTES);
  return out;
}

function jsonObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function encodeRemoteDesktopControlMessage(message: unknown): Uint8Array {
  if (!jsonObject(message)) throw new TypeError('Expected a control object');
  const json = JSON.stringify(message);
  if (!json || json[0] !== '{') throw new TypeError('Expected a JSON object');
  if (json.length > REMOTE_DESKTOP_MAX_CONTROL_MESSAGE_BYTES) throw new RangeError('Control message too large');
  const body = utf8Encode(json);
  if (body.length > REMOTE_DESKTOP_MAX_CONTROL_MESSAGE_BYTES) throw new RangeError('Control message too large');
  const out = new Uint8Array(REMOTE_DESKTOP_CONTROL_HEADER_BYTES + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set(body, REMOTE_DESKTOP_CONTROL_HEADER_BYTES);
  return out;
}

interface DecodeFailure {
  ok: false;
  code: 'protocol_error' | 'frame_too_large' | 'invalid_json' | 'message_too_large';
  message: string;
}

export type RemoteDesktopVideoDecodeResult = { ok: true; packets: RemoteDesktopVideoPacket[] } | DecodeFailure;
export type RemoteDesktopControlDecodeResult = { ok: true; messages: unknown[] } | DecodeFailure;

// Both streams end their fixed header with a big-endian payload length. Keep only the
// incomplete frame and fill its body in place, even when it spans many mux messages.
class FrameReader {
  private readonly header: Uint8Array;
  private readonly view: DataView;
  private offset = 0;
  private body = EMPTY_BODY;
  private failure: DecodeFailure | null = null;

  constructor(headerSize: number) {
    this.header = new Uint8Array(headerSize);
    this.view = new DataView(this.header.buffer);
  }

  hasTrailingBytes(): boolean {
    return this.failure === null && this.offset > 0;
  }

  read(
    chunk: Uint8Array,
    validate: (header: DataView, length: number) => DecodeFailure | null,
    consume: (header: DataView, body: Uint8Array) => DecodeFailure | null,
  ): DecodeFailure | null {
    if (this.failure !== null) return this.failure;
    const size = this.header.length;
    let cursor = 0;
    while (cursor < chunk.length) {
      if (this.offset < size) {
        const count = Math.min(size - this.offset, chunk.length - cursor);
        this.header.set(chunk.subarray(cursor, cursor + count), this.offset);
        this.offset += count;
        cursor += count;
        if (this.offset < size) break;
        const length = this.view.getUint32(size - 4);
        this.failure = validate(this.view, length);
        if (this.failure !== null) return this.failure;
        this.body = new Uint8Array(length);
      }
      const filled = this.offset - size;
      const count = Math.min(this.body.length - filled, chunk.length - cursor);
      this.body.set(chunk.subarray(cursor, cursor + count), filled);
      cursor += count;
      this.offset += count;
      if (filled + count < this.body.length) break;
      this.failure = consume(this.view, this.body);
      this.body = EMPTY_BODY;
      this.offset = 0;
      if (this.failure !== null) return this.failure;
    }
    return null;
  }
}

function videoTimestamp(header: DataView): number {
  return header.getUint32(8) * UINT32_RANGE + header.getUint32(12);
}

function validateVideoHeader(header: DataView, length: number): DecodeFailure | null {
  if (header.getUint8(0) !== VIDEO_VERSION || frameKind(header.getUint8(1)) === null ||
    header.getUint8(2) > MAX_DISPLAY_INDEX || !Number.isSafeInteger(videoTimestamp(header))) {
    return { ok: false, code: 'protocol_error', message: 'Invalid video header' };
  }
  if (length > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES) {
    return { ok: false, code: 'frame_too_large', message: 'Video payload too large' };
  }
  return null;
}

function videoPacket(header: DataView, payload: Uint8Array): RemoteDesktopVideoPacket {
  const flags = header.getUint8(3);
  return {
    kind: frameKind(header.getUint8(1)) as RemoteDesktopFrameKind,
    displayIndex: header.getUint8(2),
    cursorIncluded: (flags & CURSOR_INCLUDED) !== 0,
    hardwareEncoded: (flags & HARDWARE_ENCODED) !== 0,
    seq: header.getUint32(4),
    timestampUs: videoTimestamp(header),
    width: header.getUint16(16),
    height: header.getUint16(18),
    payload,
  };
}

export function decodeRemoteDesktopVideoFrame(bytes: Uint8Array, copyPayload: boolean = true): RemoteDesktopVideoPacket | null {
  if (bytes.length < REMOTE_DESKTOP_VIDEO_HEADER_BYTES) return null;
  const header = new DataView(bytes.buffer, bytes.byteOffset, REMOTE_DESKTOP_VIDEO_HEADER_BYTES);
  const length = header.getUint32(20);
  if (length !== bytes.length - REMOTE_DESKTOP_VIDEO_HEADER_BYTES || validateVideoHeader(header, length)) return null;
  const payload = bytes.subarray(REMOTE_DESKTOP_VIDEO_HEADER_BYTES);
  return videoPacket(header, copyPayload ? new Uint8Array(payload) : payload);
}

export class RemoteDesktopVideoStreamDecoder {
  private readonly reader = new FrameReader(REMOTE_DESKTOP_VIDEO_HEADER_BYTES);

  push(chunk: Uint8Array): RemoteDesktopVideoDecodeResult {
    const packets: RemoteDesktopVideoPacket[] = [];
    const error = this.reader.read(chunk, validateVideoHeader, (header, body) => {
      packets.push(videoPacket(header, body));
      return null;
    });
    return error ?? { ok: true, packets };
  }

  hasTrailingBytes(): boolean {
    return this.reader.hasTrailingBytes();
  }
}

function validateControlHeader(_header: DataView, length: number): DecodeFailure | null {
  if (length === 0) return { ok: false, code: 'invalid_json', message: 'Empty control message' };
  if (length > REMOTE_DESKTOP_MAX_CONTROL_MESSAGE_BYTES) {
    return { ok: false, code: 'message_too_large', message: 'Control message too large' };
  }
  return null;
}

export class RemoteDesktopControlDecoder {
  private readonly reader = new FrameReader(REMOTE_DESKTOP_CONTROL_HEADER_BYTES);

  push(chunk: Uint8Array): RemoteDesktopControlDecodeResult {
    const messages: unknown[] = [];
    const error = this.reader.read(chunk, validateControlHeader, (_header, body) => {
      try {
        const message: unknown = JSON.parse(utf8Decode(body));
        if (jsonObject(message)) {
          if (body.length <= REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES ||
              (message as Record<string, unknown>).type !== 'cursor.image') {
            messages.push(message);
          }
          return null;
        }
      } catch {
        // Use the same failure for invalid UTF-8, invalid JSON and non-object payloads.
      }
      return { ok: false, code: 'invalid_json', message: 'Invalid control message' };
    });
    return error ?? { ok: true, messages };
  }

  hasTrailingBytes(): boolean {
    return this.reader.hasTrailingBytes();
  }
}

export interface RemoteDesktopAvcConfiguration {
  lengthSize: number;
  sps: Uint8Array[];
  pps: Uint8Array[];
}

// Parameter set lengths in avcC are always u16. lengthSize applies to later access units.
export function parseAvcConfiguration(bytes: Uint8Array): RemoteDesktopAvcConfiguration | null {
  if (bytes.length < 7 || bytes.length > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES || bytes[0] !== 1) return null;
  const lengthSize = (bytes[4] & 3) + 1;
  if (lengthSize === 3) return null;
  let offset = 5;
  const readSets = (type: number, countMask: number): Uint8Array[] | null => {
    if (offset >= bytes.length) return null;
    const count = bytes[offset++] & countMask;
    if (count === 0) return null;
    const sets: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      if (offset + 2 > bytes.length) return null;
      const size = bytes[offset] * 256 + bytes[offset + 1];
      offset += 2;
      if (size === 0 || offset + size > bytes.length || (bytes[offset] & 0x9f) !== type) return null;
      sets.push(bytes.subarray(offset, offset + size));
      offset += size;
    }
    return sets;
  };
  const sps = readSets(7, 0x1f);
  if (sps === null) return null;
  const pps = readSets(8, 0xff);
  if (pps === null) return null;
  return { lengthSize, sps, pps };
}

export interface RemoteDesktopReceiveAck {
  seq: number;
  recvAtUs: number;
  bytes: number;
}

export class RemoteDesktopReceiveAckScheduler {
  private readonly maxQueueDepth: number;
  private deferred: RemoteDesktopReceiveAck[] = [];

  constructor(maxQueueDepth: number = 2) {
    this.maxQueueDepth = Math.max(0, maxQueueDepth);
  }

  get deferredCount(): number {
    return this.deferred.length;
  }

  // The caller supplies a monotonic receive time and the full wire size before decoding.
  onPacketReceived(seq: number, recvAtUs: number, bytes: number, decoderQueueDepth: number): RemoteDesktopReceiveAck[] {
    const ack: RemoteDesktopReceiveAck = { seq, recvAtUs, bytes };
    if (decoderQueueDepth > this.maxQueueDepth) {
      // ACKs are cumulative. Bound the queue even if the decoder never drains.
      if (this.deferred.length >= 64) this.deferred.shift();
      this.deferred.push(ack);
      return [];
    }
    const ready = this.onDecoderQueueDrained(decoderQueueDepth);
    ready.push(ack);
    return ready;
  }

  onDecoderQueueDrained(decoderQueueDepth: number): RemoteDesktopReceiveAck[] {
    if (decoderQueueDepth > this.maxQueueDepth || this.deferred.length === 0) return [];
    const ready = this.deferred;
    this.deferred = [];
    return ready;
  }

  reset(): void {
    this.deferred = [];
  }
}

export type RemoteDesktopFrameStep = 'configure' | 'decode' | 'jpeg' | 'skip';

export class RemoteDesktopFrameGate {
  private hasConfig = false;
  private needsKey = true;
  private lastRequestMs: number | undefined;

  get waitingForKey(): boolean {
    return this.needsKey;
  }

  admit(kind: RemoteDesktopFrameKind): RemoteDesktopFrameStep {
    if (kind === 'jpeg') return 'jpeg';
    if (kind === 'config') {
      this.hasConfig = true;
      this.needsKey = true;
      return 'configure';
    }
    if (!this.hasConfig) return 'skip';
    if (kind === 'key') this.needsKey = false;
    return this.needsKey ? 'skip' : 'decode';
  }

  lost(preserveConfig: boolean = true): void {
    if (!preserveConfig) this.hasConfig = false;
    this.needsKey = true;
  }

  requestDelayMs(nowMs: number): number {
    return this.lastRequestMs === undefined ? 0 : Math.max(0, this.lastRequestMs + 300 - nowMs);
  }

  shouldRequestKeyframe(nowMs: number, refresh: boolean = false): boolean {
    if ((!this.needsKey && !refresh) || !Number.isFinite(nowMs) || this.requestDelayMs(nowMs) > 0) return false;
    this.lastRequestMs = nowMs;
    return true;
  }
}
