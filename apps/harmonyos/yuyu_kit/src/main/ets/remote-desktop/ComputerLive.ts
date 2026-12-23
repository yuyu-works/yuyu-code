// HarmonyOS Computer Live protocol (`computer-live-v1`), mirroring host `src/shared/remote/computer-live.ts`
// and iOS/Android `ComputerLive`: status parsing, incremental JPEG SOF-validated frame decoder,
// 1-in-flight backpressure & input-binding viewer state machine, coordinate mapping, and reason mapping.

import { encodeHex, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { COMPUTER_LIVE_FEATURE, LaneRequestError } from './DataLane';
import { DataLaneCancelled, DataLaneFailure, DataLaneForbidden, DataLaneUnsupported } from './ClientDataLane';

export { COMPUTER_LIVE_FEATURE } from './DataLane';
export const COMPUTER_LIVE_MAX_FRAME_BYTES = 192 * 1024;
export const COMPUTER_LIVE_MAX_SIDE = 1280;
export const COMPUTER_LIVE_MAX_TEXT_BYTES = 4096;
export const COMPUTER_LIVE_HEADER_LIMIT = 32 * 1024;
export const COMPUTER_LIVE_STALE_MS = 10_000;
export const COMPUTER_LIVE_RENEW_MS = 5_000;
export const COMPUTER_LIVE_STATUS_TIMEOUT_MS = 12_000;
export const COMPUTER_LIVE_DEADLINE_MS = 5_000;
export const COMPUTER_LIVE_CLOSE_GRACE_MS = 300;

const MAX_COUNTER = 9_007_199_254_740_991;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;

const PROTOCOL_REASONS: ReadonlySet<string> = new Set<string>([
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
]);

export type ComputerLiveStateKind = 'waiting' | 'ready' | 'streaming' | 'unavailable' | 'ended';
export type ComputerLiveAction = 'click' | 'type';

export interface ComputerLiveStatus {
  readonly requestId: string;
  readonly viewerId?: string;
  readonly state: ComputerLiveStateKind;
  readonly reason?: string;
  readonly retryable: boolean;
  readonly actions: readonly ComputerLiveAction[];
  readonly rev: number;
}

export interface ComputerLiveFrame {
  readonly kind: 'frame';
  readonly rev: number;
  readonly epoch: string;
  readonly seq: number;
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
}

export interface ComputerLiveResult {
  readonly kind: 'result';
  readonly id: number;
  readonly ok: boolean;
  readonly reason?: string;
  readonly controlId?: string;
  readonly rev?: number;
}

export type ComputerLivePacket = ComputerLiveFrame | ComputerLiveResult;

export interface NormalizedWindowPoint {
  readonly u: number;
  readonly v: number;
}

export class ComputerLiveError extends Error {
  constructor() {
    super('Invalid computer live record');
    this.name = 'ComputerLiveError';
  }
}

function invalid(): never {
  throw new ComputerLiveError();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function parseCounter(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_COUNTER) {
    return undefined;
  }
  return value;
}

function parseUuid(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length !== 36 || !UUID_RE.test(value)) return undefined;
  return value;
}

export function isComputerLiveUuid(value: string): boolean {
  return value.length === 36 && UUID_RE.test(value);
}

/** Generates a random RFC 4122 v4 UUID using the active crypto primitives (ArkTS + Node safe). */
export function generateComputerLiveUuid(): string {
  const bytes = currentCryptoPrimitives().randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = encodeHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Normalizes a host-reported reason into the protocol enum (or `'unknown'` for unrecognized non-null strings). */
export function computerLiveReasonCode(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') return undefined;
  return PROTOCOL_REASONS.has(value) ? value : 'unknown';
}

export function isComputerLiveTerminal(status: ComputerLiveStatus): boolean {
  return status.state === 'unavailable' || status.state === 'ended';
}

export function sameComputerLiveStatus(a: ComputerLiveStatus | undefined, b: ComputerLiveStatus | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.requestId !== b.requestId || a.viewerId !== b.viewerId || a.state !== b.state ||
    a.reason !== b.reason || a.retryable !== b.retryable || a.rev !== b.rev ||
    a.actions.length !== b.actions.length) {
    return false;
  }
  for (let i = 0; i < a.actions.length; i++) {
    if (a.actions[i] !== b.actions[i]) return false;
  }
  return true;
}

export function parseComputerLiveStatus(raw: unknown): ComputerLiveStatus | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.type !== 'computer.live.status') return null;
  const requestId = raw.requestId;
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) return null;
  const stateRaw = raw.state;
  if (stateRaw !== 'waiting' && stateRaw !== 'ready' && stateRaw !== 'streaming' &&
    stateRaw !== 'unavailable' && stateRaw !== 'ended') {
    return null;
  }
  const state: ComputerLiveStateKind = stateRaw;
  if (typeof raw.retryable !== 'boolean') return null;
  const rev = parseCounter(raw.rev);
  if (rev === undefined) return null;

  const hasViewerId = Object.prototype.hasOwnProperty.call(raw, 'viewerId') && raw.viewerId !== undefined;
  const viewerId = hasViewerId ? parseUuid(raw.viewerId) : undefined;
  if (hasViewerId && viewerId === undefined) return null;
  if (viewerId === undefined && state !== 'unavailable' && state !== 'ended') return null;

  const hasReason = Object.prototype.hasOwnProperty.call(raw, 'reason') && raw.reason !== undefined;
  const reason = hasReason ? computerLiveReasonCode(raw.reason) : undefined;
  if (hasReason && reason === undefined) return null;

  const actions: ComputerLiveAction[] = [];
  if (Object.prototype.hasOwnProperty.call(raw, 'actions') && raw.actions !== undefined) {
    if (!Array.isArray(raw.actions)) return null;
    for (let i = 0; i < raw.actions.length; i++) {
      const item: unknown = raw.actions[i];
      if (item !== 'click' && item !== 'type') return null;
      if (!actions.includes(item)) actions.push(item);
    }
    actions.sort();
  }

  return {
    requestId,
    viewerId,
    state,
    reason,
    retryable: raw.retryable,
    actions,
    rev,
  };
}

export function buildComputerLiveSubscribe(requestId: string, sessionId: string): string {
  return JSON.stringify({ type: 'computer.live.subscribe', requestId, sessionId });
}

export function buildComputerLiveRenew(viewerId: string): string {
  return JSON.stringify({ type: 'computer.live.renew', viewerId });
}

export function buildComputerLiveUnsubscribe(viewerId: string): string {
  return JSON.stringify({ type: 'computer.live.unsubscribe', viewerId });
}

/** Maps a data-lane / transport error to a known Computer Live reason code (including client-side `relay_declined`). */
export function dataLaneFailureToComputerLiveReason(error: unknown, isOfficialRelay: boolean = false): string {
  if (error instanceof ComputerLiveError) return 'capture_failed';
  if (error instanceof DataLaneUnsupported) return 'update_host';
  if (error instanceof DataLaneForbidden) return 'forbidden';
  if (error instanceof DataLaneCancelled) return 'host_offline';
  if (error instanceof LaneRequestError) {
    const fromData = computerLiveReasonCode(error.dataReason);
    if (fromData !== undefined && fromData !== 'unknown') return fromData;
    if (error.code === 'timeout') return 'host_timeout';
    if (error.code === 'unsupported') return 'update_host';
    if (error.code === 'forbidden' || error.code === 'busy') return error.code;
    // Refused by the computer, which is there; only its own reason says a relay cannot carry the window.
    if (error.code === 'restricted') return 'forbidden';
    return 'host_offline';
  }
  if (error instanceof DataLaneFailure) {
    switch (error.relay) {
      case 'declined':
      case 'approval-timeout':
        return 'relay_declined';
      case 'busy':
        return 'busy';
      case 'account-limit':
        return 'account-limit';
      case 'signed-out':
      case 'host-signed-out':
        return 'signed-out';
      case 'forbidden':
        return 'account_mismatch';
      case 'policy':
      case 'host-policy':
        return 'policy';
      case 'unsupported':
        return 'update_host';
      case 'no-node':
        return isOfficialRelay ? 'relay_restricted' : 'no_rd_node';
      case 'node-failed':
        return 'host_offline';
      case 'failed':
      case 'unavailable':
      default:
        return isOfficialRelay ? 'relay_restricted' : 'host_offline';
    }
  }
  return 'host_offline';
}

/** Maps a tap inside a fitted window rect (`width x height`) to host-normalized coordinates `u, v in [0, 1)`. */
export function mapWindowTapToNormalized(
  x: number,
  y: number,
  width: number,
  height: number,
): NormalizedWindowPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  if (x < 0 || y < 0 || x > width || y > height) return null;
  const maxFrac = 0.999999;
  const u = Math.min(maxFrac, Math.max(0, x / width));
  const v = Math.min(maxFrac, Math.max(0, y / height));
  return { u, v };
}

const RESULT_KEYS: ReadonlySet<string> = new Set<string>(['type', 'id', 'ok', 'reason', 'controlId', 'rev']);

function parseResultHeader(obj: Record<string, unknown>): ComputerLiveResult {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (!RESULT_KEYS.has(keys[i])) invalid();
  }
  const id = parseCounter(obj.id);
  if (id === undefined || typeof obj.ok !== 'boolean') invalid();
  const hasRev = Object.prototype.hasOwnProperty.call(obj, 'rev') && obj.rev !== undefined;
  const rev = hasRev ? parseCounter(obj.rev) : undefined;
  if (hasRev && rev === undefined) invalid();

  const hasReason = Object.prototype.hasOwnProperty.call(obj, 'reason') && obj.reason !== undefined;
  const reason = hasReason ? computerLiveReasonCode(obj.reason) : undefined;
  if (hasReason && (obj.ok || reason === undefined)) invalid();

  const hasControlId = Object.prototype.hasOwnProperty.call(obj, 'controlId') && obj.controlId !== undefined;
  const controlId = hasControlId ? parseUuid(obj.controlId) : undefined;
  if (hasControlId && (!obj.ok || controlId === undefined || rev === undefined)) invalid();

  return { kind: 'result', id, ok: obj.ok, reason, controlId, rev };
}

class ParsedFrameHeader {
  readonly rev: number;
  readonly epoch: string;
  readonly seq: number;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;

  constructor(obj: Record<string, unknown>) {
    if (Object.keys(obj).length !== 8 || obj.mime !== 'image/jpeg') invalid();
    const rev = parseCounter(obj.rev);
    const epoch = parseUuid(obj.epoch);
    const seq = parseCounter(obj.seq);
    const width = parseCounter(obj.width);
    const height = parseCounter(obj.height);
    const bytes = parseCounter(obj.bytes);
    if (
      rev === undefined ||
      epoch === undefined ||
      seq === undefined ||
      width === undefined ||
      width > COMPUTER_LIVE_MAX_SIDE ||
      height === undefined ||
      height > COMPUTER_LIVE_MAX_SIDE ||
      bytes === undefined ||
      bytes > COMPUTER_LIVE_MAX_FRAME_BYTES
    ) {
      invalid();
    }
    this.rev = rev;
    this.epoch = epoch;
    this.seq = seq;
    this.width = width;
    this.height = height;
    this.bytes = bytes;
  }

  /** Verifies JPEG SOI/EOI and SOF0/SOF2 dimensions before passing untrusted bytes to platform image decoders. */
  buildFrame(jpeg: Uint8Array): ComputerLiveFrame {
    const n = this.bytes;
    if (jpeg.length !== n || n < 4) invalid();
    if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[n - 2] !== 0xff || jpeg[n - 1] !== 0xd9) invalid();
    let at = 2;
    while (at + 9 < n && jpeg[at] === 0xff) {
      const marker = jpeg[at + 1];
      const size = (jpeg[at + 2] << 8) | jpeg[at + 3];
      if (size < 2 || at + 2 + size > n - 2 || marker === 0xda) invalid();
      if (marker === 0xc0 || marker === 0xc2) {
        const sofHeight = (jpeg[at + 5] << 8) | jpeg[at + 6];
        const sofWidth = (jpeg[at + 7] << 8) | jpeg[at + 8];
        if (size < 8 || sofHeight !== this.height || sofWidth !== this.width) invalid();
        return {
          kind: 'frame',
          rev: this.rev,
          epoch: this.epoch,
          seq: this.seq,
          width: this.width,
          height: this.height,
          jpeg,
        };
      }
      at += 2 + size;
    }
    invalid();
  }
}

/** Decodes one binary Computer Live stream. Any malformed record permanently closes this decoder. */
export class ComputerLiveDecoder {
  private buffer: Uint8Array = new Uint8Array(4);
  private filled = 0;
  private readingLength = true;
  private header: ParsedFrameHeader | null = null;
  private failed = false;

  push(chunk: Uint8Array): ComputerLivePacket[] {
    if (this.failed) invalid();
    const packets: ComputerLivePacket[] = [];
    let offset = 0;
    try {
      while (offset < chunk.length) {
        const remaining = this.buffer.length - this.filled;
        const count = Math.min(remaining, chunk.length - offset);
        this.buffer.set(chunk.subarray(offset, offset + count), this.filled);
        this.filled += count;
        offset += count;
        if (this.filled < this.buffer.length) break;

        if (this.readingLength) {
          const size = ((this.buffer[0] << 24) | (this.buffer[1] << 16) | (this.buffer[2] << 8) | this.buffer[3]) >>> 0;
          if (size < 1 || size > COMPUTER_LIVE_HEADER_LIMIT) invalid();
          this.buffer = new Uint8Array(size);
          this.filled = 0;
          this.readingLength = false;
          continue;
        }

        const currentHeader = this.header;
        if (currentHeader !== null) {
          const payload = this.buffer;
          this.header = null;
          this.buffer = new Uint8Array(4);
          this.filled = 0;
          this.readingLength = true;
          packets.push(currentHeader.buildFrame(payload));
          continue;
        }

        const headerBytes = this.buffer;
        for (let i = 0; i < headerBytes.length; i++) {
          if (headerBytes[i] === 0) invalid();
        }
        const text = utf8Decode(headerBytes);
        const parsed: unknown = JSON.parse(text);
        if (!isPlainRecord(parsed)) invalid();
        if (parsed.type === 'frame') {
          const next = new ParsedFrameHeader(parsed);
          this.header = next;
          this.buffer = new Uint8Array(next.bytes);
          this.filled = 0;
          continue;
        }
        if (parsed.type === 'result') {
          this.buffer = new Uint8Array(4);
          this.filled = 0;
          this.readingLength = true;
          packets.push(parseResultHeader(parsed));
          continue;
        }
        invalid();
      }
      return packets;
    } catch {
      // Never quote incoming bytes or user text in errors.
      this.failed = true;
      this.buffer = new Uint8Array(0);
      this.filled = 0;
      this.header = null;
      invalid();
    }
  }
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function encodeCommand(command: Record<string, unknown>): Uint8Array | null {
  const json = utf8Encode(JSON.stringify(command));
  if (json.length > COMPUTER_LIVE_HEADER_LIMIT) return null;
  const out = new Uint8Array(4 + json.length);
  const len = json.length;
  out[0] = (len >>> 24) & 0xff;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(json, 4);
  return out;
}

interface ViewerIntent {
  readonly id: number;
  readonly takeOver: boolean;
  readonly rev: number;
  readonly epoch: string;
  readonly seq: number;
}

interface ViewerGrant {
  readonly id: string;
  readonly rev: number;
  readonly epoch: string;
}

/**
 * One control subscription and its dedicated data stream.
 * Enforces 1-in-flight frame acknowledgment backpressure and binds takeover/click/type
 * commands to the exact displayed `(epoch, seq)` and takeover `controlId`.
 */
export class ComputerLiveViewer {
  readonly requestId: string;
  private _status?: ComputerLiveStatus;
  private _frame?: ComputerLiveFrame;
  private ahead?: ComputerLiveFrame;
  private intent?: ViewerIntent;
  private grant?: ViewerGrant;
  private lastId = 0;
  private lastSeq = 0;
  private acknowledged = 0;
  private staleThrough = 0;
  private refusal?: string;

  constructor(requestId: string) {
    this.requestId = requestId;
  }

  get status(): ComputerLiveStatus | undefined { return this._status; }
  get frame(): ComputerLiveFrame | undefined { return this._frame; }
  get reason(): string | undefined { return this.refusal ?? this._status?.reason; }
  get pending(): boolean { return this.intent !== undefined; }
  get pendingId(): number | undefined { return this.intent?.id; }
  get hasControl(): boolean { return this.grant !== undefined; }

  get controlling(): boolean {
    const owner = this.grant;
    const shown = this._frame;
    if (!owner || !shown) return false;
    return owner.rev === shown.rev && owner.epoch === shown.epoch && this.acknowledged === shown.seq;
  }

  private get ready(): boolean {
    const current = this._status;
    const shown = this._frame;
    if (!current || !shown) return false;
    return current.state === 'streaming' &&
      current.reason === undefined &&
      current.actions.length > 0 &&
      shown.rev === current.rev &&
      !this.pending &&
      shown.seq === this.acknowledged &&
      shown.seq > this.staleThrough;
  }

  get canTakeOver(): boolean { return this.ready && !this.hasControl; }
  get canClick(): boolean { return this.ready && this.controlling && this._status?.actions.includes('click') === true; }
  get canType(): boolean { return this.ready && this.controlling && this._status?.actions.includes('type') === true; }

  receiveStatus(next: ComputerLiveStatus): boolean {
    if (next.requestId !== this.requestId) return false;
    const previous = this._status;
    if (previous !== undefined) {
      if (isComputerLiveTerminal(previous) || next.viewerId !== previous.viewerId || next.rev < previous.rev) {
        return false;
      }
      // Same-revision renewals may repeat status but cannot amend permissions or target in place.
      if (next.rev === previous.rev) return sameComputerLiveStatus(next, previous);
    }
    this._status = next;
    this._frame = undefined;
    this.refusal = undefined;
    if (next.state !== 'streaming' || next.actions.length === 0 || next.reason !== undefined) {
      this.intent = undefined;
      this.grant = undefined;
    } else {
      if (this.grant !== undefined && this.grant.rev < next.rev) this.grant = undefined;
      // The control connection can announce takeover before the stream result arrives.
      if (this.intent !== undefined && (!this.intent.takeOver || next.rev !== this.intent.rev + 1)) {
        this.intent = undefined;
      }
    }
    if (isComputerLiveTerminal(next)) this.ahead = undefined;
    const buffered = this.ahead;
    if (buffered !== undefined && buffered.rev <= next.rev) {
      this.ahead = undefined;
      if (buffered.rev === next.rev && next.state === 'streaming') this.present(buffered);
    }
    return true;
  }

  receivePacket(packet: ComputerLivePacket): boolean {
    if (this._status !== undefined && isComputerLiveTerminal(this._status)) return false;
    if (packet.kind === 'result') return this.complete(packet);
    return this.receiveFrame(packet);
  }

  private receiveFrame(next: ComputerLiveFrame): boolean {
    const revision = this._status?.rev ?? 0;
    const aheadRev = this.ahead?.rev ?? 0;
    const grantRev = this.grant?.rev ?? 0;
    // One frame per revision may be waiting for display. A newer revision retires the old slot.
    if (next.seq <= this.lastSeq || next.rev < revision || next.rev <= aheadRev || next.rev < grantRev) {
      return false;
    }
    if (next.rev === revision) {
      if (this._status?.state !== 'streaming') return false;
      const previous = this._frame;
      if (previous !== undefined && (previous.seq !== this.acknowledged || previous.epoch !== next.epoch)) {
        return false;
      }
      this.present(next);
    } else {
      // Status arrives on the control lane; hold only the latest future revision.
      this._frame = undefined;
      this.ahead = next;
      if (this.grant !== undefined && this.grant.rev < next.rev) this.grant = undefined;
    }
    this.lastSeq = next.seq;
    return true;
  }

  private present(next: ComputerLiveFrame): void {
    if (this.grant !== undefined && this.grant.epoch !== next.epoch) this.grant = undefined;
    if (this.intent !== undefined && this.intent.epoch !== next.epoch) this.intent = undefined;
    this._frame = next;
  }

  private complete(result: ComputerLiveResult): boolean {
    const sent = this.intent;
    if (sent === undefined || sent.id !== result.id) return false;
    this.intent = undefined;
    if (!result.ok) {
      this.refusal = result.reason ?? 'unknown';
      if (this.refusal === 'stale_frame') {
        this.staleThrough = Math.max(this.staleThrough, sent.seq);
      } else if (this.refusal !== 'focus_lost' && this.refusal !== 'input_unsupported') {
        this.grant = undefined;
      }
      return true;
    }
    this.staleThrough = Math.max(this.staleThrough, sent.seq);
    if (sent.takeOver) {
      const rev = result.rev;
      const controlId = result.controlId;
      if (
        controlId === undefined ||
        rev === undefined ||
        rev !== sent.rev + 1 ||
        rev < (this._status?.rev ?? 0) ||
        rev < (this.ahead?.rev ?? 0) ||
        (this._frame !== undefined && this._frame.epoch !== sent.epoch) ||
        (this.ahead !== undefined && this.ahead.epoch !== sent.epoch)
      ) {
        this.refusal = 'stale_frame';
        return true;
      }
      this.grant = { id: controlId, rev, epoch: sent.epoch };
      if (this._frame !== undefined && this._frame.rev !== rev) this._frame = undefined;
    }
    return true;
  }

  /** Acknowledge only after the platform decoder succeeded and this frame was displayed. */
  ack(shown: ComputerLiveFrame): Uint8Array | null {
    if (shown !== this._frame || shown.seq <= this.acknowledged) return null;
    const data = encodeCommand({ type: 'ack', epoch: shown.epoch, seq: shown.seq });
    if (data === null) return null;
    this.acknowledged = shown.seq;
    if (this.refusal === 'stale_frame' && shown.seq > this.staleThrough) this.refusal = undefined;
    return data;
  }

  refresh(): Uint8Array | null {
    if (this._status?.state !== 'streaming' || this.pending) return null;
    this.staleThrough = this.lastSeq;
    return encodeCommand({ type: 'refresh' });
  }

  takeOver(): Uint8Array | null {
    if (!this.canTakeOver) return null;
    return this.sendCommand('takeOver', true);
  }

  click(u: number, v: number): Uint8Array | null {
    if (!this.canClick || !Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u >= 1 || v < 0 || v >= 1) {
      return null;
    }
    return this.sendCommand('click', false, { u, v });
  }

  type(text: string): Uint8Array | null {
    if (!this.canType || text.length === 0 || text.length > COMPUTER_LIVE_MAX_TEXT_BYTES || hasLoneSurrogate(text)) {
      return null;
    }
    if (utf8Encode(text).length > COMPUTER_LIVE_MAX_TEXT_BYTES) return null;
    return this.sendCommand('type', false, { text });
  }

  private sendCommand(
    kind: string,
    takeOver: boolean,
    extra?: Record<string, unknown>,
  ): Uint8Array | null {
    const shown = this._frame;
    if (shown === undefined || this.lastId >= MAX_COUNTER) return null;
    const command: Record<string, unknown> = {
      type: kind,
      epoch: shown.epoch,
      seq: shown.seq,
      id: this.lastId + 1,
    };
    if (!takeOver) {
      if (this.grant === undefined) return null;
      command.controlId = this.grant.id;
    }
    if (extra !== undefined) {
      const keys = Object.keys(extra);
      for (let i = 0; i < keys.length; i++) {
        command[keys[i]] = extra[keys[i]];
      }
    }
    const data = encodeCommand(command);
    if (data === null) return null;
    this.lastId++;
    this.intent = { id: this.lastId, takeOver, rev: shown.rev, epoch: shown.epoch, seq: shown.seq };
    this.refusal = undefined;
    return data;
  }

  revoke(): void {
    this.intent = undefined;
    this.grant = undefined;
    this._frame = undefined;
    this.ahead = undefined;
    this.staleThrough = this.lastSeq;
    this.refusal = undefined;
  }
}
