import type { MobileDeviceScreen } from './MobileDeviceModels';
import { deviceVideoRotation } from './MobileDevicePreview';
import type { DevicePicture } from './MobileDevicePreview';

export interface DeviceMovieIO {
  now: () => number;
  write: (bytes: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  request: () => Promise<string[]>;
  copy: (uri: string) => Promise<void>;
  remove: () => Promise<void>;
}

export type MovieResult = 'empty' | 'ready' | 'saved' | 'cancel' | 'denied' | 'disk' | 'short' | 'failed';

function join(parts: Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) size += part.length;
  const bytes = new Uint8Array(size);
  let position = 0;
  for (const part of parts) {
    bytes.set(part, position);
    position += part.length;
  }
  return bytes;
}

function words(values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setUint32(i * 4, values[i]);
  return bytes;
}

function tag(name: string): Uint8Array {
  const bytes = new Uint8Array(name.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = name.charCodeAt(i);
  return bytes;
}

function box(name: string, parts: Uint8Array[]): Uint8Array {
  const bytes = join([new Uint8Array(4), tag(name), ...parts]);
  new DataView(bytes.buffer).setUint32(0, bytes.length);
  return bytes;
}

// ISO BMFF with one length-prefixed access unit per chunk. Separate mdat boxes keep
// writes append-only. No screen capture, audio, re-encoding or copy of earlier pictures.
class MovieIndex {
  header: Uint8Array = box('ftyp', [tag('isom'), words([512]), tag('isomiso2mp41')]);
  position: number = this.header.length;
  private offsets: number[] = [];
  private sizes: number[] = [];
  private times: number[] = [];
  private sync: number[] = [];
  private width: number;
  private height: number;
  private sampleEntry: Uint8Array;
  private rotation: number;

  constructor(screen: MobileDeviceScreen, description: Uint8Array) {
    this.rotation = deviceVideoRotation(screen);
    this.width = screen.width;
    this.height = screen.height;
    const hevc = /^(hvc|hev)/i.test(screen.codec);
    this.sampleEntry = box(hevc ? 'hvc1' : 'avc1', [
      words([0, 1, 0, 0, 0, 0, (this.width << 16) | this.height, 72 << 16, 72 << 16, 0]),
      new Uint8Array([0, 1]), new Uint8Array(32), words([0x0018ffff]),
      box(hevc ? 'hvcC' : 'avcC', [description]),
    ]);
  }

  sample(frame: DevicePicture, elapsed: number): void {
    this.offsets.push(this.position + 8);
    this.sizes.push(frame.bytes.length);
    this.times.push(this.times.length ? Math.max(this.times[this.times.length - 1] + 1, elapsed) : 0);
    if (frame.key) this.sync.push(this.times.length);
    this.position += 8 + frame.bytes.length;
  }

  finish(end: number): Uint8Array {
    const count = this.times.length;
    const duration = Math.max(this.times[count - 1] + 1, end);
    const runs: number[] = [];
    for (let i = 0; i < count; i++) {
      const delta = (i + 1 === count ? duration : this.times[i + 1]) - this.times[i];
      if (runs.length && runs[runs.length - 1] === delta) runs[runs.length - 2]++;
      else runs.push(1, delta);
    }
    const matrix = words([65536,0,0,0,65536,0,0,0,0x40000000]);
    const mvhd = box('mvhd', [words([0,0,0,1000,duration,65536,0x01000000,0,0]),
      matrix, new Uint8Array(24), words([2])]);
    let trackMatrix = matrix;
    const w = this.width << 16, h = this.height << 16;
    if (this.rotation === 90) trackMatrix = words([0,65536,0,-65536,0,0,h,0,0x40000000]);
    if (this.rotation === -90) trackMatrix = words([0,-65536,0,65536,0,0,0,w,0x40000000]);
    if (this.rotation === 180) trackMatrix = words([-65536,0,0,0,-65536,0,w,h,0x40000000]);
    const tkhd = box('tkhd', [words([7,0,0,1,0,duration,0,0,0,0]), trackMatrix,
      words([this.width << 16, this.height << 16])]);
    const mdhd = box('mdhd', [words([0,0,0,1000,duration,0x55c40000])]);
    const hdlr = box('hdlr', [words([0,0]), tag('vide'), new Uint8Array(13)]);
    const dinf = box('dinf', [box('dref', [words([0,1]), box('url ', [words([1])])])]);
    const stbl = box('stbl', [
      box('stsd', [words([0,1]), this.sampleEntry]),
      box('stts', [words([0,runs.length / 2]), words(runs)]),
      box('stss', [words([0,this.sync.length]), words(this.sync)]),
      box('stsc', [words([0,1,1,1,1])]),
      box('stsz', [words([0,0,count]), words(this.sizes)]),
      box('stco', [words([0,count]), words(this.offsets)]),
    ]);
    const minf = box('minf', [box('vmhd', [words([1,0,0])]), dinf, stbl]);
    return box('moov', [mvhd, box('trak', [tkhd, box('mdia', [mdhd, hdlr, minf])])]);
  }
}

function failure(error: Error): MovieResult {
  if (error.message === 'disk' || error.message === 'denied' || error.message === 'short') return error.message;
  return 'failed';
}

export class DeviceRecording {
  private io: DeviceMovieIO;
  private index?: MovieIndex;
  private writing: Promise<void> = Promise.resolve();
  private ending?: Promise<MovieResult>;
  private saving?: Promise<MovieResult>;
  private error?: MovieResult;
  private started: number = -1;
  private queued: number = 0;
  private bytes: number = 0;
  private count: number = 0;
  private needKey: boolean = true;

  constructor(io: DeviceMovieIO) {
    this.io = io;
  }

  failed(): boolean {
    return this.error !== undefined;
  }

  elapsed(): number {
    return this.started < 0 ? 0 : Math.max(0, Math.floor(this.io.now() - this.started));
  }

  append(screen: MobileDeviceScreen, description: Uint8Array, frame: DevicePicture): boolean {
    if (this.ending || this.error || this.count >= 216000 ||
      (this.index?.position ?? 0) > 4000000000 || this.elapsed() > 0xffffffff - 1000) return false;
    // A dropped picture invalidates dependent deltas, even if space returns immediately.
    if (this.queued >= 12 || this.bytes + frame.bytes.length > 8388608) {
      this.needKey = true;
      return true;
    }
    if (this.needKey && !frame.key) return true;
    this.needKey = false;
    if (!this.index) {
      this.started = this.io.now();
      this.index = new MovieIndex(screen, description);
    }
    const header = this.count === 0 ? this.index.header : undefined;
    this.index.sample(frame, this.elapsed());
    this.count++;
    this.queued++;
    this.bytes += frame.bytes.length;
    this.writing = this.writing.then(async (): Promise<void> => {
      try {
        if (this.error) return;
        if (header) await this.io.write(header);
        await this.io.write(box('mdat', [frame.bytes]));
      } catch (error) {
        this.error = failure(error as Error);
      } finally {
        this.queued--;
        this.bytes -= frame.bytes.length;
      }
    });
    return true;
  }

  finish(): Promise<MovieResult> {
    if (!this.ending) this.ending = this.finalize(this.elapsed());
    return this.ending;
  }

  private async finalize(end: number): Promise<MovieResult> {
    if (!this.index) return 'empty';
    try {
      await this.writing;
      if (!this.error) await this.io.write(this.index.finish(end));
    } catch (error) {
      this.error = failure(error as Error);
    }
    try { await this.io.close(); } catch (error) { this.error = this.error ?? failure(error as Error); }
    if (this.error) await this.io.remove().catch((): void => {});
    return this.error ?? 'ready';
  }

  save(): Promise<MovieResult> {
    if (!this.saving) this.saving = this.publish();
    return this.saving;
  }

  private async publish(): Promise<MovieResult> {
    const result = await this.finish();
    if (result !== 'ready') return result;
    try {
      const uris = await this.io.request();
      if (!uris.length) return 'cancel';
      if (!uris[0].startsWith('file://')) return 'failed';
      await this.io.copy(uris[0]);
      return 'saved';
    } catch (error) {
      return failure(error as Error);
    } finally {
      await this.io.remove().catch((): void => {});
    }
  }
}
