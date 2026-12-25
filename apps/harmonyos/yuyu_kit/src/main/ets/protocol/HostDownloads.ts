import { encodeBase64Url } from '../crypto/BaseEncoding';
import { decodeChannelText, MAX_CHANNEL_MESSAGE } from './Channel';
import type { ChannelCompression } from './Channel';

type DownloadKind = 'field' | 'response';

interface StreamSlot {
  parentObj?: Record<string, unknown>;
  parentArr?: unknown[];
  keyStr?: string;
  keyNum?: number;
}

export interface StreamPlaceholder {
  stream: number;
  size?: number;
  slot: StreamSlot;
}

const MAX_UNKNOWN_STREAM_BYTES: number = 512 * 1024 * 1024;

interface PendingMultiDownload {
  request: number;
  result: unknown;
  remaining: number;
  failed: boolean;
  streams: number[];
}

interface Download {
  kind: DownloadKind;
  request: number;
  result?: Record<string, unknown>;
  group?: PendingMultiDownload;
  slot?: StreamSlot;
  deflated: boolean;
  expectedSize?: number;
  bytes?: Uint8Array;
  chunks?: Uint8Array[];
  offset: number;
}

export interface StreamErrorPayload {
  code: string;
  message: string;
}

export function findStreamPlaceholders(value: unknown): StreamPlaceholder[] {
  const found: StreamPlaceholder[] = [];
  const visit = (node: unknown, slot: StreamSlot | null): void => {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], { parentArr: node, keyNum: i });
      }
      return;
    }
    const rec = node as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (
      slot !== null &&
      '$stream' in rec &&
      typeof rec.$stream === 'number' &&
      ((keys.length === 1) || (keys.length === 2 && typeof rec.size === 'number'))
    ) {
      found.push({
        stream: rec.$stream,
        size: typeof rec.size === 'number' ? rec.size : undefined,
        slot,
      });
      return;
    }
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      visit(rec[k], { parentObj: rec, keyStr: k });
    }
  };
  visit(value, null);
  return found;
}

// Reassembles host-initiated even byte streams for:
// 1. Binary field placeholders (`artifacts.file`, `sessions.blob`, `media.read`, `artifacts.export`) where fields carry `{ $stream, size }`.
// 2. Chunked large JSON responses (`response.stream`) with optional raw deflate compression.
export class HostDownloads {
  private active: Map<number, Download> = new Map();
  private rawResponseHandlers: Map<number, (bytes: Uint8Array) => void> = new Map();
  private allocated: number = 0;

  private readonly deliver: (raw: string) => void;
  private readonly cancel: (stream: number) => void;
  private readonly compression?: ChannelCompression;

  constructor(
    deliver: (raw: string) => void,
    cancel: (stream: number) => void,
    compression?: ChannelCompression,
  ) {
    this.deliver = deliver;
    this.cancel = cancel;
    this.compression = compression;
  }

  private validStreamId(stream: number): boolean {
    return Number.isSafeInteger(stream) && stream > 0 && stream <= 0xffffffff && stream % 2 === 0;
  }

  begin(request: number, stream: number, size: number | undefined, result: Record<string, unknown>): void {
    this.beginPlaceholders(request, result, [{ stream, size, slot: { parentObj: result, keyStr: 'bytes' } }]);
  }

  beginPlaceholders(request: number, result: unknown, placeholders: StreamPlaceholder[]): void {
    if (placeholders.length === 0) {
      this.deliver(JSON.stringify({ type: 'response', id: request, result }));
      return;
    }
    const seen = new Set<number>();
    let totalSize = 0;
    for (let i = 0; i < placeholders.length; i++) {
      const p = placeholders[i];
      if (!this.validStreamId(p.stream) || this.active.has(p.stream) || seen.has(p.stream)) {
        throw new Error('Invalid download stream');
      }
      seen.add(p.stream);
      if (p.size !== undefined) {
        if (!Number.isSafeInteger(p.size) || p.size < 0) {
          for (let j = 0; j < placeholders.length; j++) {
            if (this.validStreamId(placeholders[j].stream)) this.cancel(placeholders[j].stream);
          }
          this.fail(request);
          return;
        }
        totalSize += p.size;
      }
    }
    if (totalSize > MAX_CHANNEL_MESSAGE - this.allocated) {
      for (let i = 0; i < placeholders.length; i++) {
        this.cancel(placeholders[i].stream);
      }
      this.fail(request);
      return;
    }
    const streamIds: number[] = [];
    for (let i = 0; i < placeholders.length; i++) {
      streamIds.push(placeholders[i].stream);
    }
    const group: PendingMultiDownload = {
      request,
      result,
      remaining: placeholders.length,
      failed: false,
      streams: streamIds,
    };
    this.allocated += totalSize;
    for (let i = 0; i < placeholders.length; i++) {
      const p = placeholders[i];
      this.active.set(p.stream, {
        kind: 'field',
        request,
        group,
        slot: p.slot,
        deflated: false,
        expectedSize: p.size,
        bytes: p.size !== undefined ? new Uint8Array(p.size) : undefined,
        chunks: p.size === undefined ? [] : undefined,
        offset: 0,
      });
    }
  }

  beginResponse(request: number, stream: number, size: number, deflated: boolean): void {
    if (!this.validStreamId(stream) || this.active.has(stream) ||
      !Number.isSafeInteger(size) || size < 0 || size > MAX_CHANNEL_MESSAGE - this.allocated) {
      if (this.validStreamId(stream)) {
        this.cancel(stream);
      }
      this.fail(request, { code: 'stream', message: 'Response stream failed' });
      return;
    }
    this.allocated += size;
    this.active.set(stream, {
      kind: 'response',
      request,
      deflated,
      expectedSize: size,
      bytes: new Uint8Array(size),
      offset: 0,
    });
  }

  append(stream: number, data: Uint8Array): void {
    const item = this.active.get(stream);
    if (item === undefined) return; // A cancelled stream can still have bytes in transit.
    if (item.expectedSize !== undefined && item.bytes !== undefined) {
      if (data.length > item.bytes.length - item.offset) {
        this.cancel(stream);
        void this.end(stream, false);
        return;
      }
      item.bytes.set(data, item.offset);
      item.offset += data.length;
      return;
    }
    if (item.offset + data.length > MAX_UNKNOWN_STREAM_BYTES) {
      this.cancel(stream);
      void this.end(stream, false);
      return;
    }
    const copy = new Uint8Array(data.length);
    copy.set(data);
    if (item.chunks === undefined) item.chunks = [];
    item.chunks.push(copy);
    item.offset += data.length;
    this.allocated += data.length;
  }

  private cancelGroupSiblings(group: PendingMultiDownload, failedStream: number): void {
    for (let i = 0; i < group.streams.length; i++) {
      const sid = group.streams[i];
      if (sid === failedStream) continue;
      const sibling = this.active.get(sid);
      if (sibling !== undefined) {
        this.active.delete(sid);
        this.allocated -= sibling.expectedSize ?? sibling.offset;
        this.cancel(sid);
      }
    }
  }

  private materializeBytes(item: Download): Uint8Array {
    if (item.bytes !== undefined) return item.bytes;
    const merged = new Uint8Array(item.offset);
    const chunks = item.chunks ?? [];
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    return merged;
  }

  async end(stream: number, complete: boolean, error?: StreamErrorPayload): Promise<void> {
    const item = this.active.get(stream);
    if (item === undefined) return;
    this.active.delete(stream);
    this.allocated -= item.expectedSize ?? item.offset;
    const sizeMismatch = item.expectedSize !== undefined && item.offset !== item.expectedSize;
    if (!complete || sizeMismatch) {
      if (item.group !== undefined) {
        if (!item.group.failed) {
          item.group.failed = true;
          this.cancelGroupSiblings(item.group, stream);
          this.fail(item.request, error);
        }
        return;
      }
      this.fail(item.request, error ?? (item.kind === 'response'
        ? { code: 'stream', message: 'Response stream failed' }
        : undefined));
      return;
    }
    const finalBytes = this.materializeBytes(item);
    if (item.kind === 'field') {
      const encoded = encodeBase64Url(finalBytes);
      if (item.group !== undefined && item.slot !== undefined) {
        if (item.slot.parentObj !== undefined && item.slot.keyStr !== undefined) {
          item.slot.parentObj[item.slot.keyStr] = encoded;
        } else if (item.slot.parentArr !== undefined && item.slot.keyNum !== undefined) {
          item.slot.parentArr[item.slot.keyNum] = encoded;
        }
        item.group.remaining--;
        if (item.group.remaining === 0 && !item.group.failed) {
          this.deliver(JSON.stringify({ type: 'response', id: item.group.request, result: item.group.result }));
        }
        return;
      }
      const resultObj = item.result ?? {};
      resultObj.bytes = encoded;
      this.deliver(JSON.stringify({ type: 'response', id: item.request, result: resultObj }));
      return;
    }
    const expectedRaw = this.rawResponseHandlers.has(item.request);
    try {
      let payload = finalBytes;
      if (item.deflated) {
        if (this.compression === undefined) {
          this.fail(item.request, { code: 'stream', message: 'Decompressor unavailable for response stream' });
          return;
        }
        const inflated = await this.compression.inflate(finalBytes, MAX_CHANNEL_MESSAGE);
        if (inflated === null) {
          if (expectedRaw && !this.rawResponseHandlers.has(item.request)) return;
          this.fail(item.request, { code: 'stream', message: 'Response stream inflates past limit' });
          return;
        }
        payload = inflated;
      }
      const rawHandler = this.rawResponseHandlers.get(item.request);
      if (rawHandler !== undefined) {
        this.rawResponseHandlers.delete(item.request);
        rawHandler(payload);
        return;
      }
      if (expectedRaw) {
        return;
      }
      const parsed: unknown = JSON.parse(await decodeChannelText(payload));
      this.deliver(JSON.stringify({ type: 'response', id: item.request, result: parsed }));
    } catch {
      if (expectedRaw && !this.rawResponseHandlers.has(item.request)) return;
      this.fail(item.request, { code: 'stream', message: 'Malformed streamed response' });
    }
  }

  /** Delivers an inflated `response.stream` payload directly as raw UTF-8 bytes without JSON parsing. */
  expectRawResponse(request: number, onBytes: (bytes: Uint8Array) => void): void {
    this.rawResponseHandlers.set(request, onBytes);
  }

  clearRawResponse(request: number): void {
    this.rawResponseHandlers.delete(request);
  }

  hasRawResponse(request: number): boolean {
    return this.rawResponseHandlers.has(request);
  }

  rejectStream(stream: number): void {
    if (this.validStreamId(stream) && !this.active.has(stream)) this.cancel(stream);
  }

  cancelRequest(request: number): void {
    this.rawResponseHandlers.delete(request);
    for (const [stream, item] of this.active) {
      if (item.request !== request) continue;
      this.active.delete(stream);
      this.allocated -= item.expectedSize ?? item.offset;
      this.cancel(stream);
    }
  }

  close(): void {
    const keys = Array.from(this.active.keys());
    for (let i = 0; i < keys.length; i++) {
      void this.end(keys[i], false);
    }
    this.rawResponseHandlers.clear();
  }

  private fail(id: number, error?: StreamErrorPayload): void {
    this.rawResponseHandlers.delete(id);
    const err = error ?? { code: 'download', message: 'File download failed' };
    this.deliver(JSON.stringify({ type: 'error', id, error: err }));
  }
}
