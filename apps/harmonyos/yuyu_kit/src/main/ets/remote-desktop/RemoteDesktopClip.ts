import { utf8Decode } from '../crypto/BaseEncoding';

export const CLIP_CHANNEL = 'rd/clip';
export const IMAGE_CAPABILITY = 'clipboard.image';
export const CLIP_WINDOW = 32 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PIXELS = 40_000_000;
export const HEADER = 16;
export const OFFER = 1;
export const WANT = 2;
export const CONTENT = 3;
export const CANCEL = 4;
export const PART = 8 * 1024 - 128;
const EMPTY = new Uint8Array(0);

type ClipMime = 'image/png' | 'image/jpeg';

export interface ClipImage {
  kind: 'image';
  mime: ClipMime;
  width: number;
  height: number;
}

export interface ClipFrame {
  kind: number;
  id: number;
  value: number;
  paste: boolean;
  data: Uint8Array;
}

export function clipFrame(kind: number, id: number, value = 0, data: Uint8Array = EMPTY, paste = false): Uint8Array {
  const bytes = new Uint8Array(HEADER + data.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = 1;
  bytes[1] = kind;
  view.setUint16(2, paste ? 1 : 0);
  view.setUint32(4, id);
  view.setUint32(8, value);
  view.setUint32(12, data.length);
  bytes.set(data, HEADER);
  return bytes;
}

function validHeader(header: DataView, length: number): boolean {
  const kind = header.getUint8(1);
  const flags = header.getUint16(2);
  if (header.getUint8(0) !== 1 || flags > (kind === OFFER ? 1 : 0)) return false;
  if (kind === OFFER) return length > 0 && length <= 4096;
  if (kind === CONTENT) return length > 0 && length <= 65536;
  return (kind === WANT || kind === CANCEL) && length === 0 && header.getUint32(8) === 0;
}

export class ClipDecoder {
  private readonly header = new Uint8Array(HEADER);
  private readonly view = new DataView(this.header.buffer);
  private body: Uint8Array = EMPTY;
  private offset = 0;
  private failed = false;

  push(chunk: Uint8Array): ClipFrame[] {
    if (this.failed) throw new Error('Invalid clipboard stream');
    const frames: ClipFrame[] = [];
    let at = 0;
    while (at < chunk.length) {
      if (this.offset < HEADER) {
        const take = Math.min(HEADER - this.offset, chunk.length - at);
        this.header.set(chunk.subarray(at, at + take), this.offset);
        at += take;
        this.offset += take;
        if (this.offset < HEADER) break;
        const length = this.view.getUint32(12);
        if (!validHeader(this.view, length)) {
          this.failed = true;
          throw new Error('Invalid clipboard frame');
        }
        this.body = length ? new Uint8Array(length) : EMPTY;
      }
      const take = Math.min(HEADER + this.body.length - this.offset, chunk.length - at);
      this.body.set(chunk.subarray(at, at + take), this.offset - HEADER);
      at += take;
      this.offset += take;
      if (this.offset < HEADER + this.body.length) break;
      frames.push({
        kind: this.header[1], id: this.view.getUint32(4), value: this.view.getUint32(8),
        paste: this.view.getUint16(2) === 1, data: this.body,
      });
      this.offset = 0;
      this.body = EMPTY;
    }
    return frames;
  }
}

export function clipOffer(frame: ClipFrame): ClipImage | 'large' | 'invalid' | null {
  let image: ClipImage;
  try {
    image = JSON.parse(utf8Decode(frame.data)) as ClipImage;
  } catch {
    return null;
  }
  if (image?.kind !== 'image') return null;
  const mime = image.mime;
  const width = image.width;
  const height = image.height;
  if ((mime !== 'image/png' && mime !== 'image/jpeg') || !frame.value ||
      !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return 'invalid';
  if (frame.value > MAX_IMAGE_BYTES || width * height > MAX_PIXELS) return 'large';
  return { kind: 'image', mime, width, height };
}

function dimensions(mime: ClipMime, width: number, height: number): ClipImage | 'large' | null {
  if (!width || !height) return null;
  if (width * height > MAX_PIXELS) return 'large';
  return { kind: 'image', mime, width, height };
}

// Read the size before asking a system decoder to allocate pixels.
export function imageInfo(bytes: Uint8Array): ClipImage | 'large' | null {
  if (bytes.length > MAX_IMAGE_BYTES) return 'large';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(12) === 0x49484452) {
    return dimensions('image/png', view.getUint32(16), view.getUint32(20));
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    // Start of frame, excluding the Huffman and arithmetic tables and JPG.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      return dimensions('image/jpeg', view.getUint16(at + 7), view.getUint16(at + 5));
    }
    at += 2 + length;
  }
  return null;
}

export class ClipPace {
  private readonly nowMs: () => number;
  private last = -Infinity;
  private credit = 0;

  constructor(nowMs: () => number = Date.now) {
    this.nowMs = nowMs;
  }

  picture(bytes: number): void {
    const now = this.nowMs();
    if (now - this.last > 300) this.credit = 0;
    this.last = now;
    this.credit = Math.min(CLIP_WINDOW, this.credit + bytes * 3 / 7);
  }

  allow(bytes: number): boolean {
    if (this.nowMs() - this.last > 300) return true;
    if (bytes > this.credit) return false;
    this.credit -= bytes;
    return true;
  }

  async wait(bytes: number, current: () => boolean): Promise<void> {
    do {
      await new Promise<void>(resolve => setTimeout(resolve, 2));
    } while (current() && !this.allow(bytes));
  }
}
