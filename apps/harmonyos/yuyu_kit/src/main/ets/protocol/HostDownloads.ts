import { encodeBase64Url } from '../crypto/BaseEncoding';
import { decodeChannelText, MAX_CHANNEL_MESSAGE } from './Channel';
import type { ChannelCompression } from './Channel';

export type ResponseFailure = 'transport' | 'invalid_message';

export type ArchiveWriter = (chunk: Uint8Array) => Promise<void>;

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
  writeArchive?: ArchiveWriter;
  request: number;
  result?: Record<string, unknown>;
  group?: PendingMultiDownload;
  slot?: StreamSlot;
  deflated: boolean;
  etag?: string;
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

export type StreamResponseHandler = (id: number, result: unknown, rawBytes: Uint8Array, etag?: string) => void;
export type RawResponseHandler = (bytes: Uint8Array, etag?: string) => void;

// Reassembles host-initiated even byte streams for:
// 1. Binary field placeholders (`artifacts.file`, `sessions.blob`, `media.read`, `artifacts.export`) where fields carry `{ $stream, size }`.
// 2. Chunked large JSON responses (`response.stream`) with optional raw deflate compression.
export class HostDownloads {
  private active: Map<number, Download> = new Map();
  private rawResponseHandlers: Map<number, RawResponseHandler> = new Map();
  private archiveWriters = new Map<number, ArchiveWriter>();
  private allocated: number = 0;

  private readonly deliver: (raw: string) => void;
  private readonly cancel: (stream: number) => void;
  private readonly compression?: ChannelCompression;
  private readonly onFailure?: (id: number, cause: ResponseFailure) => void;
  private readonly onStreamResponse?: StreamResponseHandler;

  constructor(
    deliver: (raw: string) => void,
    cancel: (stream: number) => void,
    compression?: ChannelCompression,
    onFailure?: (id: number, cause: ResponseFailure) => void,
    onStreamResponse?: StreamResponseHandler,
  ) {
    this.deliver = deliver;
    this.cancel = cancel;
    this.compression = compression;
    this.onFailure = onFailure;
    this.onStreamResponse = onStreamResponse;
  }

  private validStreamId(stream: number): boolean {
    return Number.isSafeInteger(stream) && stream > 0 && stream <= 0xffffffff && stream % 2 === 0;
  }

  begin(request: number, stream: number, size: number | undefined, result: Record<string, unknown>): void {
    this.beginPlaceholders(request, result, [{ stream, size, slot: { parentObj: result, keyStr: 'bytes' } }]);
  }

  expectArchive(request: number, write: ArchiveWriter): void {
    this.archiveWriters.set(request, write);
  }

  beginPlaceholders(request: number, result: unknown, placeholders: StreamPlaceholder[]): void {
    const writeArchive = this.archiveWriters.get(request);
    this.archiveWriters.delete(request);
    if (writeArchive && placeholders.length > 0 && (placeholders.length !== 1 || placeholders[0].slot.parentObj !== result ||
      placeholders[0].slot.keyStr !== 'bytes' || (result as Record<string, unknown>)?.kind !== 'granted')) {
      for (const field of placeholders) this.rejectStream(field.stream);
      this.fail(request);
      return;
    }
    if (placeholders.length === 0) {
      this.rawResponseHandlers.delete(request);
      this.deliver(JSON.stringify({ type: 'response', id: request, result }));
      return;
    }
    const seen = new Set<number>();
    let totalSize = 0;
    for (let i = 0; i < placeholders.length; i++) {
      const p = placeholders[i];
      if (!this.validStreamId(p.stream) || this.active.has(p.stream) || seen.has(p.stream)) {
        for (const field of placeholders) this.rejectStream(field.stream);
        this.fail(request);
        return;
      }
      seen.add(p.stream);
      if (p.size !== undefined) {
        if (!Number.isSafeInteger(p.size) || p.size < 0) {
          for (let j = 0; j < placeholders.length; j++) {
            this.rejectStream(placeholders[j].stream);
          }
          this.fail(request);
          return;
        }
        totalSize += p.size;
      }
    }
    if (!writeArchive && totalSize > MAX_CHANNEL_MESSAGE - this.allocated) {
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
    if (!writeArchive) this.allocated += totalSize;
    for (let i = 0; i < placeholders.length; i++) {
      const p = placeholders[i];
      this.active.set(p.stream, {
        kind: 'field',
        writeArchive,
        request,
        group,
        slot: p.slot,
        deflated: false,
        expectedSize: p.size,
        bytes: !writeArchive && p.size !== undefined ? new Uint8Array(p.size) : undefined,
        chunks: !writeArchive && p.size === undefined ? [] : undefined,
        offset: 0,
      });
    }
  }

  beginResponse(request: number, stream: number, size: number, deflated: boolean, etag?: string): void {
    this.archiveWriters.delete(request);
    if (!this.validStreamId(stream) || this.active.has(stream) ||
      !Number.isSafeInteger(size) || size < 0 || size > MAX_CHANNEL_MESSAGE - this.allocated) {
      this.rejectStream(stream);
      this.fail(request);
      return;
    }
    this.allocated += size;
    this.active.set(stream, {
      kind: 'response',
      request,
      deflated,
      etag,
      expectedSize: size,
      bytes: new Uint8Array(size),
      offset: 0,
    });
  }

  append(stream: number, data: Uint8Array): void | Promise<void> {
    const item = this.active.get(stream);
    if (item === undefined) return; // A cancelled stream can still have bytes in transit.
    if (item.writeArchive) return this.appendArchive(stream, item, data, item.writeArchive);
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

  // The channel awaits each write, so an unknown-length ZIP never needs a second in-memory copy.
  private async appendArchive(stream: number, item: Download, data: Uint8Array, write: ArchiveWriter): Promise<void> {
    try {
      if (item.expectedSize !== undefined && item.offset + data.length > item.expectedSize) throw new Error('size');
      await write(data);
      item.offset += data.length;
    } catch {
      if (this.active.get(stream) !== item) return;
      this.cancel(stream);
      await this.end(stream, false);
    }
  }

  private cancelGroupSiblings(group: PendingMultiDownload, failedStream: number): void {
    for (let i = 0; i < group.streams.length; i++) {
      const sid = group.streams[i];
      if (sid === failedStream) continue;
      const sibling = this.active.get(sid);
      if (sibling?.group === group) {
        this.release(sid, sibling);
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

  private release(stream: number, item: Download): void {
    this.active.delete(stream);
    if (!item.writeArchive) this.allocated -= item.expectedSize ?? item.offset;
  }

  async end(stream: number, complete: boolean, error?: StreamErrorPayload,
    cause: ResponseFailure = 'invalid_message'): Promise<void> {
    const item = this.active.get(stream);
    if (item === undefined) return;
    const sizeMismatch = item.expectedSize !== undefined && item.offset !== item.expectedSize;
    if (!complete || sizeMismatch) {
      this.release(stream, item);
      if (item.group !== undefined) {
        item.group.failed = true;
        this.cancelGroupSiblings(item.group, stream);
      }
      this.fail(item.request, error, cause);
      return;
    }
    if (item.writeArchive && item.group && item.slot?.parentObj) {
      this.release(stream, item);
      item.slot.parentObj.bytes = undefined;
      this.deliver(JSON.stringify({ type: 'response', id: item.request, result: item.group.result }));
      return;
    }
    const finalBytes = this.materializeBytes(item);
    if (item.kind === 'field') {
      this.release(stream, item);
      const encoded = encodeBase64Url(finalBytes);
      if (item.group !== undefined && item.slot !== undefined) {
        if (item.slot.parentObj !== undefined && item.slot.keyStr !== undefined) {
          item.slot.parentObj[item.slot.keyStr] = encoded;
        } else if (item.slot.parentArr !== undefined && item.slot.keyNum !== undefined) {
          item.slot.parentArr[item.slot.keyNum] = encoded;
        }
        item.group.remaining--;
        if (item.group.remaining === 0 && !item.group.failed) {
          this.rawResponseHandlers.delete(item.request);
          this.deliver(JSON.stringify({ type: 'response', id: item.group.request, result: item.group.result }));
        }
        return;
      }
      const resultObj = item.result ?? {};
      resultObj.bytes = encoded;
      this.deliver(JSON.stringify({ type: 'response', id: item.request, result: resultObj }));
      return;
    }
    // Keep ownership until the last await. A close or cancellation can retire the
    // download while decoding, and a new request can reuse both IDs.
    try {
      let payload = finalBytes;
      if (item.deflated) {
        const inflated = await this.compression?.inflate(finalBytes, MAX_CHANNEL_MESSAGE);
        if (this.active.get(stream) !== item) return;
        if (inflated === undefined || inflated === null) {
          this.release(stream, item);
          this.fail(item.request);
          return;
        }
        payload = inflated;
      }
      const rawHandler = this.rawResponseHandlers.get(item.request);
      if (rawHandler !== undefined) {
        this.release(stream, item);
        this.rawResponseHandlers.delete(item.request);
        rawHandler(payload, item.etag);
        return;
      }
      const text = await decodeChannelText(payload);
      if (this.active.get(stream) !== item) return;
      const parsed: unknown = JSON.parse(text);
      this.release(stream, item);
      if (this.onStreamResponse !== undefined) {
        this.onStreamResponse(item.request, parsed, payload, item.etag);
        return;
      }
      const envelope: Record<string, unknown> = item.etag !== undefined
        ? { type: 'response', id: item.request, result: parsed, etag: item.etag }
        : { type: 'response', id: item.request, result: parsed };
      this.deliver(JSON.stringify(envelope));
    } catch {
      if (this.active.get(stream) !== item) return;
      this.release(stream, item);
      this.fail(item.request);
    }
  }

  /** Delivers an inflated `response.stream` payload directly as raw UTF-8 bytes without JSON parsing. */
  expectRawResponse(request: number, onBytes: RawResponseHandler): void {
    this.rawResponseHandlers.set(request, onBytes);
  }

  clearRawResponse(request: number): void {
    this.archiveWriters.delete(request);
    this.rawResponseHandlers.delete(request);
  }

  hasRawResponse(request: number): boolean {
    return this.rawResponseHandlers.has(request);
  }

  rejectStream(stream: number): void {
    if (this.validStreamId(stream) && !this.active.has(stream)) this.cancel(stream);
  }

  cancelRequest(request: number): void {
    this.clearRawResponse(request);
    for (const [stream, item] of this.active) {
      if (item.request !== request) continue;
      this.release(stream, item);
      this.cancel(stream);
    }
  }

  close(): void {
    const keys = Array.from(this.active.keys());
    for (let i = 0; i < keys.length; i++) {
      void this.end(keys[i], false, undefined, 'transport');
    }
    this.rawResponseHandlers.clear();
    this.archiveWriters.clear();
  }

  private fail(id: number, error?: StreamErrorPayload, cause: ResponseFailure = 'invalid_message'): void {
    this.clearRawResponse(id);
    if (error !== undefined) {
      this.deliver(JSON.stringify({ type: 'error', id, error }));
    } else {
      this.onFailure?.(id, cause);
    }
  }
}
