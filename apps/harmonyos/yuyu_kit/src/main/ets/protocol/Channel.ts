// Encrypted padded channel framing over Noise transport ciphers.
// Supports power-of-two bucket padding (256 B .. 65,519 B), multi-frame fragmentation,
// priority control-message scheduling, and automatic forward-secret rekeying.

import { concatBytes, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { MAX_NOISE_MESSAGE } from '../crypto/Noise';
import type { TransportCiphers } from '../crypto/Noise';

export const MAX_CHANNEL_MESSAGE = 32 * 1024 * 1024;

// Yield between large UTF-8 slices so a snapshot cannot monopolize the UI event loop.
export async function decodeChannelText(bytes: Uint8Array): Promise<string> {
  const sliceSize = 64 * 1024;
  if (bytes.length <= sliceSize) return utf8Decode(bytes);
  const parts: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + sliceSize, bytes.length);
    if (end < bytes.length) {
      // A valid code point has at most three continuation bytes.
      const min = end - 3;
      while (end > min && (bytes[end] & 0xc0) === 0x80) end--;
    }
    parts.push(utf8Decode(bytes.subarray(start, end)));
    start = end;
    if (start < bytes.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return parts.join('');
}

export class ChannelMessageTooLarge extends RangeError {
  constructor() {
    super('Channel message exceeds 32 MiB');
  }
}

const TAGLEN = 16;
const MAX_FRAME = MAX_NOISE_MESSAGE - TAGLEN;
const MIN_FRAME = 256;
const HEADER = 3;
const MAX_PAYLOAD = MAX_FRAME - HEADER;
const STREAM_ID_LEN = 4;
export const MAX_CHANNEL_BYTES = MAX_PAYLOAD - STREAM_ID_LEN;
const COMPRESS_OVER = 1024;

const KIND_MASK = 0b11;
const JSON_KIND = 0;
const DEFLATED_JSON_KIND = 1;
const BYTES_KIND = 2;
const REKEY_FLAG = 0x40;
const MORE_FLAG = 0x80;
const KNOWN_FLAGS = KIND_MASK | REKEY_FLAG | MORE_FLAG;

const DEFAULT_REKEY_BYTES = 1024 * 1024 * 1024;
const DEFAULT_REKEY_INTERVAL_MS = 60 * 60 * 1000;

export type ChannelMessage =
  | { kind: 'json'; value: unknown }
  | { kind: 'bytes'; stream: number; data: Uint8Array };

export interface ChannelHandlers {
  write: (frame: Uint8Array) => void | Promise<void>;
  message: (message: ChannelMessage) => void | Promise<void>;
  /** A part of a message came, and more of it follows. */
  part?: () => void;
  end: (error: Error) => void;
}

export interface ChannelOptions {
  rekeyBytes?: number;
  rekeyInterval?: number;
  compression?: ChannelCompression;
}

export interface ChannelCompression {
  deflate(body: Uint8Array): Promise<Uint8Array>;
  inflate(body: Uint8Array, limit: number): Promise<Uint8Array | null>;
}

/** True at the transport handoff, false when the message leaves the queue. */
export type ChannelSendCheck = (writing: boolean) => boolean;

export interface ChannelSendOptions {
  priority?: 'high' | 'normal';
  canSend?: ChannelSendCheck;
}

interface PendingSend {
  canSend?: ChannelSendCheck;
  kind: number;
  body: Uint8Array;
  resolve: () => void;
  reject: (error: Error) => void;
}

interface PartialMessage {
  kind: number;
  parts: Uint8Array[];
  length: number;
}

function paddedSize(length: number): number {
  let size = MIN_FRAME;
  while (size < length && size < MAX_FRAME) {
    size *= 2;
  }
  return Math.min(size, MAX_FRAME);
}

export class EncryptedChannel {
  private readonly ciphers: TransportCiphers;
  private readonly handlers: ChannelHandlers;
  private readonly rekeyBytes: number;
  private readonly rekeyInterval: number;
  private readonly compression: ChannelCompression | null;
  private readonly highQueue: PendingSend[] = [];
  private readonly normalQueue: PendingSend[] = [];
  private flushing: boolean = false;
  private receiving: Promise<void> = Promise.resolve();
  private error: Error | null = null;
  private sentOnKey: number = 0;
  private keySince: number = Date.now();
  private partial: PartialMessage | null = null;

  constructor(ciphers: TransportCiphers, handlers: ChannelHandlers, options: ChannelOptions = {}) {
    this.ciphers = ciphers;
    this.handlers = handlers;
    this.rekeyBytes = options.rekeyBytes !== undefined ? options.rekeyBytes : DEFAULT_REKEY_BYTES;
    this.rekeyInterval =
      options.rekeyInterval !== undefined ? options.rekeyInterval : DEFAULT_REKEY_INTERVAL_MS;
    this.compression = options.compression !== undefined ? options.compression : null;
  }

  async send(message: ChannelMessage, options?: ChannelSendOptions): Promise<void> {
    if (this.error !== null) {
      throw this.error;
    }
    const encoded = this.encodeMessage(message);
    return new Promise<void>((resolve, reject) => {
      const target = options?.priority === 'high' ? this.highQueue : this.normalQueue;
      target.push({ kind: encoded.kind, body: encoded.body, canSend: options?.canSend, resolve, reject });
      void this.drainSendQueue();
    });
  }

  receive(frame: Uint8Array): Promise<void> {
    this.receiving = this.receiving.then(async (): Promise<void> => {
      if (this.error !== null) {
        return;
      }
      try {
        await this.readFrame(frame);
      } catch (err) {
        this.fail(err);
      }
    });
    return this.receiving;
  }

  private encodeMessage(message: ChannelMessage): { kind: number; body: Uint8Array } {
    if (message.kind === 'json') {
      const json = JSON.stringify(message.value);
      if (json === undefined) {
        throw new TypeError('Channel JSON message cannot be undefined');
      }
      const body = utf8Encode(json);
      if (body.length > MAX_CHANNEL_MESSAGE) {
        throw new ChannelMessageTooLarge();
      }
      return { kind: JSON_KIND, body };
    }
    const stream = message.stream;
    if (!Number.isInteger(stream) || stream < 0 || stream > 0xffffffff) {
      throw new RangeError('Channel stream id must be a 32-bit unsigned integer');
    }
    if (STREAM_ID_LEN + message.data.length > MAX_CHANNEL_MESSAGE) {
      throw new ChannelMessageTooLarge();
    }
    const body = new Uint8Array(STREAM_ID_LEN + message.data.length);
    new DataView(body.buffer).setUint32(0, stream, false);
    body.set(message.data, STREAM_ID_LEN);
    return { kind: BYTES_KIND, body };
  }

  private async drainSendQueue(): Promise<void> {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    try {
      while (true) {
        const next = this.highQueue.shift() ?? this.normalQueue.shift();
        if (next === undefined) {
          break;
        }
        if (this.error !== null) {
          next.reject(this.error);
          continue;
        }
        try {
          await this.transmit(next.kind, next.body, next.canSend);
          next.resolve();
        } catch (err) {
          next.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private async transmit(kind: number, body: Uint8Array, canSend?: ChannelSendCheck): Promise<void> {
    let actualKind = kind;
    let payloadBody = body;
    if (
      actualKind === JSON_KIND &&
      payloadBody.length > COMPRESS_OVER &&
      this.compression !== null
    ) {
      payloadBody = await this.compression.deflate(payloadBody);
      actualKind = DEFLATED_JSON_KIND;
    }
    if (canSend?.(false) === false) throw new Error('Send cancelled');
    let offset = 0;
    do {
      const chunk = payloadBody.subarray(offset, offset + MAX_PAYLOAD);
      offset += chunk.length;
      const flags = actualKind | (offset < payloadBody.length ? MORE_FLAG : 0);
      await this.writeFrame(flags, chunk, canSend);
    } while (offset < payloadBody.length);
  }

  private async writeFrame(flags: number, payload: Uint8Array, canSend?: ChannelSendCheck): Promise<void> {
    if (this.error !== null) {
      throw this.error;
    }
    const frame = new Uint8Array(paddedSize(HEADER + payload.length));
    this.sentOnKey += frame.length;
    const shouldRekey =
      this.sentOnKey >= this.rekeyBytes || Date.now() - this.keySince >= this.rekeyInterval;
    frame[0] = flags | (shouldRekey ? REKEY_FLAG : 0);
    frame[1] = (payload.length >>> 8) & 0xff;
    frame[2] = payload.length & 0xff;
    frame.set(payload, HEADER);
    try {
      const sealed = await this.ciphers.send.encrypt(frame);
      if (shouldRekey) {
        await this.ciphers.send.rekey();
        this.sentOnKey = 0;
        this.keySince = Date.now();
      }
      if (this.error !== null) {
        throw this.error;
      }
      // Once sealed, dropping a frame must also end the channel to keep its counters in sync.
      if (canSend?.(true) === false) throw new Error('Send cancelled');
      await this.handlers.write(sealed);
    } catch (err) {
      throw this.fail(err);
    }
  }

  private async readFrame(sealed: Uint8Array): Promise<void> {
    const frame = await this.ciphers.receive.decrypt(sealed);
    if (frame.length < HEADER) {
      throw new Error('Channel frame is too short');
    }
    const flags = frame[0];
    const kind = flags & KIND_MASK;
    if ((flags & ~KNOWN_FLAGS) !== 0 || kind === KIND_MASK) {
      throw new Error('Channel frame contains unknown flags');
    }
    const length = (frame[1] << 8) | frame[2];
    const end = HEADER + length;
    if (end > frame.length) {
      throw new Error('Channel frame payload length exceeds frame boundary');
    }
    for (let i = end; i < frame.length; i++) {
      if (frame[i] !== 0) {
        throw new Error('Channel frame padding must be zero');
      }
    }
    if ((flags & REKEY_FLAG) !== 0) {
      await this.ciphers.receive.rekey();
    }

    const partial: PartialMessage =
      this.partial !== null ? this.partial : { kind, parts: [], length: 0 };
    if (partial.kind !== kind) {
      throw new Error('Channel message changed kind across fragments');
    }
    partial.length += length;
    if (partial.length > MAX_CHANNEL_MESSAGE) {
      throw new Error('Channel message exceeds 32 MiB');
    }
    partial.parts.push(frame.subarray(HEADER, end));
    if ((flags & MORE_FLAG) !== 0) {
      this.partial = partial;
      this.handlers.part?.();
      return;
    }
    this.partial = null;
    const joined = concatBytes(partial.parts);
    const decoded = await this.decodeMessage(kind, joined);
    const handled = this.handlers.message(decoded);
    if (handled instanceof Promise) await handled;
  }

  private async decodeMessage(kind: number, body: Uint8Array): Promise<ChannelMessage> {
    if (kind === BYTES_KIND) {
      if (body.length < STREAM_ID_LEN) {
        throw new Error('Channel bytes message missing stream id');
      }
      const stream = new DataView(body.buffer, body.byteOffset, body.length).getUint32(0, false);
      return { kind: 'bytes', stream, data: body.subarray(STREAM_ID_LEN) };
    }
    let jsonBytes = body;
    if (kind === DEFLATED_JSON_KIND) {
      if (this.compression === null) {
        throw new Error('Received compressed frame without a configured decompressor');
      }
      const inflated = await this.compression.inflate(body, MAX_CHANNEL_MESSAGE);
      if (inflated === null) {
        throw new Error('Channel message inflates past 32 MiB');
      }
      jsonBytes = inflated;
    }
    const text = await decodeChannelText(jsonBytes);
    return { kind: 'json', value: JSON.parse(text) };
  }

  private fail(err: unknown): Error {
    if (this.error === null) {
      this.error = err instanceof Error ? err : new Error(String(err));
      this.partial = null;
      this.handlers.end(this.error);
    }
    return this.error;
  }
}
