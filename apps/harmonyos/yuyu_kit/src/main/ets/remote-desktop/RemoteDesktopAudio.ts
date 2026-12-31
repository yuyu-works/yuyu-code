const HEADER_BYTES = 16;
const MAX_OPUS_BYTES = 1275;
const DISCONTINUITY = 1;

export interface RemoteDesktopAudioPacket {
  flags: number;
  seq: number;
  timestampUs: bigint;
  payload: Uint8Array;
}

export interface RemoteDesktopAudioDecodeResult {
  ok: boolean;
  packets: RemoteDesktopAudioPacket[];
  code?: 'audio_failed';
}

// Keep just one partial packet. A bad header retires this stream, including
// any packets preceding that header in the same mux message.
export class RemoteDesktopAudioStreamDecoder {
  private readonly bytes = new Uint8Array(HEADER_BYTES + MAX_OPUS_BYTES);
  private readonly header = new DataView(this.bytes.buffer);
  private used = 0;
  private needed = HEADER_BYTES;
  private failed = false;

  push(chunk: Uint8Array): RemoteDesktopAudioDecodeResult {
    if (this.failed) return { ok: false, packets: [], code: 'audio_failed' };
    const packets: RemoteDesktopAudioPacket[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      const count = Math.min(chunk.length - offset, this.needed - this.used);
      this.bytes.set(chunk.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used !== this.needed) break;
      if (this.needed === HEADER_BYTES) {
        const length = this.header.getUint16(2);
        if (this.bytes[0] !== 1 || !length || length > MAX_OPUS_BYTES) {
          this.failed = true;
          return { ok: false, packets: [], code: 'audio_failed' };
        }
        this.needed += length;
      } else {
        packets.push({
          flags: this.bytes[1],
          seq: this.header.getUint32(4),
          timestampUs: this.header.getBigUint64(8),
          payload: this.bytes.slice(HEADER_BYTES, this.used),
        });
        this.used = 0;
        this.needed = HEADER_BYTES;
      }
    }
    return { ok: true, packets };
  }
}

const FRAME_MS = 20;
const SAMPLES = 960 * 2;
const MIN_FRAMES = 60 / FRAME_MS;
const MAX_FRAMES = 200 / FRAME_MS;
const FADE_PAIRS = 48 * 3;

function quietPacket(pcm: Int16Array | undefined): boolean {
  if (!pcm) return true;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) >= 164) return false;
  }
  return true;
}

class AudioFrame {
  readonly pcm = new Int16Array(SAMPLES);
  quiet = false;
  missing = false;
  cut = false;

  load(pcm: Int16Array | undefined, quiet: boolean, cut: boolean): void {
    this.cut = cut;
    this.missing = !pcm;
    this.quiet = quiet;
    if (pcm) this.pcm.set(pcm);
    else this.pcm.fill(0);
  }
}

// PCM is interleaved stereo at 48 kHz. The renderer can request any number
// of samples. Reuse ten slots and move references when dropping a packet.
export class RemoteDesktopAudioBuffer {
  private readonly frames: AudioFrame[] = [];
  private size = 0;
  private offset = 0;
  private playing = false;
  private fadeIn = true;
  private fadeOut = false;
  private expected?: number;
  private previousMs = 0;
  private target = MIN_FRAMES;
  private delayMs = 0;
  private grow = false;
  private stable = 0;
  private cooldown = 0;
  private cutNext = false;

  constructor() {
    for (let i = 0; i < MAX_FRAMES; i++) this.frames.push(new AudioFrame());
  }

  get targetMs(): number { return this.target * FRAME_MS; }

  reset(): void {
    this.size = 0;
    this.offset = 0;
    this.playing = false;
    this.fadeIn = true;
    this.fadeOut = false;
    this.expected = undefined;
    this.target = MIN_FRAMES;
    this.delayMs = 0;
    this.grow = false;
    this.stable = 0;
    this.cooldown = 0;
    this.cutNext = false;
  }

  push(seq: number, flags: number, pcm: Int16Array, receivedMs: number): void {
    if (pcm.length !== SAMPLES) throw new RangeError('Expected one stereo audio packet');
    if ((flags & DISCONTINUITY) !== 0) this.reset();
    if (this.expected !== undefined) {
      const missing = (seq - this.expected) >>> 0;
      if (missing >= 0x80000000) return;
      if (missing >= MAX_FRAMES) {
        this.reset();
      } else {
        this.jitter(receivedMs - this.previousMs - (missing + 1) * FRAME_MS);
        for (let i = 0; i < missing; i++) this.append(undefined);
      }
    }
    this.expected = (seq + 1) >>> 0;
    this.previousMs = receivedMs;
    this.append(pcm);
  }

  // Early arrivals pay back delay so regular bursts do not ratchet the
  // target up. Give back one packet per second of steady delivery.
  private jitter(lateMs: number): void {
    this.delayMs = Math.min((MAX_FRAMES - MIN_FRAMES) * FRAME_MS, Math.max(0, this.delayMs + lateMs));
    if (lateMs > FRAME_MS / 2) {
      const target = MIN_FRAMES + Math.round(this.delayMs / FRAME_MS);
      if (target > this.target) {
        this.target = target;
        this.grow = true;
      }
      this.stable = 0;
    } else if (++this.stable >= 1000 / FRAME_MS) {
      this.target = Math.max(MIN_FRAMES, this.target - 1);
      if (this.target === MIN_FRAMES) this.grow = false;
      this.delayMs = 0;
      this.stable = 0;
    }
  }

  private remove(index: number): void {
    const slot = this.frames[index];
    this.size--;
    for (let i = index; i < this.size; i++) this.frames[i] = this.frames[i + 1];
    this.frames[this.size] = slot;
  }

  // The arrival at index size is a candidate too. Protect a partially
  // rendered packet and only sacrifice speech if all whole packets are loud.
  private dropIndex(quiet: boolean): number {
    const first = this.offset > 0 ? 1 : 0;
    for (let i = first; i < this.size; i++) {
      if (this.frames[i].quiet) return i;
    }
    if (quiet) return this.size;
    return this.size === MAX_FRAMES ? first : -1;
  }

  // Trim at most once per 200 ms of playback unless at the hard limit.
  private append(pcm: Int16Array | undefined): void {
    const quiet = quietPacket(pcm);
    if (this.size === MAX_FRAMES || (this.size > this.target && !this.cooldown)) {
      const drop = this.dropIndex(quiet);
      if (drop >= 0) {
        this.cooldown = 200 / FRAME_MS;
        if (drop === this.size) {
          this.cutNext = true;
          return;
        }
        this.remove(drop);
        if (drop === this.size) this.cutNext = true;
        else this.frames[drop].cut = true;
      }
    }
    this.frames[this.size++].load(pcm, quiet, this.cutNext);
    this.cutNext = false;
  }

  pull(out: Int16Array): void {
    let written = 0;
    while (written < out.length) {
      const frame = this.frames[0];
      // When delay grows, let speech finish before waiting for the new target.
      if (!this.size || (this.grow && !this.offset && frame.quiet)) this.playing = false;
      if (!this.playing && this.size < this.target) {
        out.fill(0, written);
        return;
      }
      this.playing = true;
      if (this.size >= this.target) this.grow = false;
      if (frame.cut) this.fadeIn = true;
      const end = Math.min(SAMPLES, this.offset + out.length - written);
      // Latch the fade once started, even if a packet arrives halfway through.
      const next = this.frames[1];
      if (end > SAMPLES - FADE_PAIRS * 2 &&
          (this.size === 1 || next.missing || next.cut || (this.grow && next.quiet))) this.fadeOut = true;
      for (let i = this.offset; i < end; i++) {
        let value = frame.pcm[i];
        if (this.fadeIn && i < FADE_PAIRS * 2) value *= (i >> 1) / (FADE_PAIRS - 1);
        if (this.fadeOut && i >= SAMPLES - FADE_PAIRS * 2) value *= ((SAMPLES - 1 - i) >> 1) / (FADE_PAIRS - 1);
        out[written++] = value;
      }
      this.offset = end;
      if (this.offset === SAMPLES) {
        this.fadeIn = this.fadeOut || frame.missing;
        this.fadeOut = false;
        this.offset = 0;
        this.remove(0);
        if (this.cooldown) this.cooldown--;
      }
    }
  }
}
