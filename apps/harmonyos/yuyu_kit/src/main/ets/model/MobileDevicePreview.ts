import {
  convertAvccToAnnexB, MobileDeviceFrameGate, parseAvcDecoderConfig, parseHevcDecoderConfig,
} from './MobileDeviceModels';
import type { MobileDeviceScreen, VideoCodecConfig } from './MobileDeviceModels';

// The simulator keeps a portrait framebuffer. Android already sends the turned picture.
// Touches stay in displayed coordinates: the host maps them back to the framebuffer.
export function deviceVideoRotation(screen: MobileDeviceScreen): number {
  if (screen.width > screen.height) return 0;
  if (screen.orientation === 'landscape_left') return 90;
  if (screen.orientation === 'landscape_right') return -90;
  if (screen.orientation === 'portrait_upside_down') return 180;
  return 0;
}

export interface DevicePicture {
  seq: number;
  previous: number;
  key: boolean;
  bytes: Uint8Array;
}

export interface DevicePreviewPort {
  configure: (screen: MobileDeviceScreen, codec: 'avc' | 'hevc', sets: Uint8Array) => boolean;
  submit: (key: boolean, annexB: Uint8Array) => boolean;
  reset: () => void;
  done: (seq: number) => void;
  shown: (frame: DevicePicture, screen: MobileDeviceScreen, description: Uint8Array) => void;
  lost: (reason: 'unsupported' | 'lost') => void;
}

function usableConfig(config: VideoCodecConfig): boolean {
  if (config.parameterSets.length > 64) return false;
  const hevc = config.codec === 'hevc';
  let sps = false, pps = false, vps = !hevc;
  for (const set of config.parameterSets) {
    if (set.length < 2 || (set[0] & 128) !== 0) return false;
    const type = hevc ? set[0] >> 1 : set[0] & 31;
    if (type === (hevc ? 33 : 7)) sps = true;
    else if (type === (hevc ? 34 : 8)) pps = true;
    else if (hevc && type === 32) vps = true;
    else return false;
  }
  return sps && pps && vps;
}

// Validate the NAL boundaries and sync flag before allocating Annex B or calling a codec.
function validPicture(frame: DevicePicture, config: VideoCodecConfig): boolean {
  const data = frame.bytes;
  const n = config.lengthSize;
  let picture = false, count = 0;
  for (let i = 0; i < data.length;) {
    if (++count > 1024 || i + n > data.length) return false;
    let size = 0;
    for (let j = 0; j < n; j++) size = size * 256 + data[i++];
    if (size < 2 || i + size > data.length || (data[i] & 128) !== 0) return false;
    if (config.codec === 'avc') {
      const type = data[i] & 31;
      if (type === 0 || type >= 24) return false;
      if (type === 1 || type === 5) {
        if ((type === 5) !== frame.key) return false;
        picture = true;
      }
    } else {
      const type = data[i] >> 1;
      if ((data[i + 1] & 7) === 0 || type > 40) return false;
      if (type <= 31) {
        if (size < 3 || (type >= 16 && type <= 23) !== frame.key) return false;
        picture = true;
      }
    }
    i += size;
  }
  return picture;
}

// One instance per watch. Replay can precede the watch response and includes up to 240 pictures.
// Only four go to the serial codec worker at once. Skips retire behind the oldest pending picture.
export class MobileDevicePreview {
  private port: DevicePreviewPort;
  private gate: MobileDeviceFrameGate = new MobileDeviceFrameGate();
  private format?: MobileDeviceScreen;
  private description?: Uint8Array;
  private config: VideoCodecConfig | null = null;
  private pending: DevicePicture[] = [];
  private submitted: number = 0;
  private bytes: number = 0;
  private latest: number = 0;
  private acknowledged: number = 0;
  private displayed: boolean = false;
  private seeded: boolean = false;

  constructor(port: DevicePreviewPort) {
    this.port = port;
  }

  screen(next: MobileDeviceScreen): void {
    const old = this.format;
    if (old && old.codec === next.codec && old.width === next.width && old.height === next.height &&
      old.orientation === next.orientation) return;
    if (old) this.reset();
    this.format = next;
    if (next.width <= 0 || next.height <= 0 || next.width > 8192 || next.height > 8192 ||
      next.width * next.height > 16777216 || !/^(avc1|avc3|hvc1|hev1)(\.|$)/i.test(next.codec)) {
      this.format = undefined;
      this.port.lost('unsupported');
      return;
    }
    this.pump();
  }

  frame(seq: number, kind: 'description' | 'seed' | 'key' | 'delta', data: Uint8Array): boolean {
    if (!Number.isSafeInteger(seq) || seq <= 0) return false;
    const previous = this.latest;
    this.latest = Math.max(seq, this.latest);
    const action = this.gate.decide(kind);
    if (action === 'configure') {
      this.reset();
      this.description = undefined;
      if (!data.length || data.length > 65536) this.fail();
      else this.description = data;
    } else if (action === 'seed') {
      this.retire();
      if (!this.displayed && !this.seeded && data.length <= 4194304 && data[0] === 255 && data[1] === 216) {
        this.seeded = true;
        return true;
      }
    } else if (action === 'decode') {
      if (!this.description || !data.length || data.length > 4194304 ||
        this.pending.length >= 244 || this.bytes + data.length > 16777216) {
        this.fail();
        return false;
      }
      this.pending.push({ seq, previous, key: kind === 'key', bytes: data });
      this.bytes += data.length;
      this.pump();
    }
    this.retire();
    return false;
  }

  private pump(): void {
    const screen = this.format;
    if (!screen || !this.description || !this.pending.length) return;
    if (!this.config) {
      const config = /^avc/i.test(screen.codec) ? parseAvcDecoderConfig(this.description)
        : parseHevcDecoderConfig(this.description);
      if (!config || !usableConfig(config)) {
        this.fail();
        return;
      }
      const sets = convertAvccToAnnexB(new Uint8Array(0), config.lengthSize, config.parameterSets);
      if (!sets || !this.port.configure(screen, config.codec, sets)) {
        this.reset();
        this.port.lost('unsupported');
        return;
      }
      this.config = config;
    }
    while (this.submitted < 4 && this.submitted < this.pending.length) {
      const frame = this.pending[this.submitted];
      const annexB = validPicture(frame, this.config)
        ? convertAvccToAnnexB(frame.bytes, this.config.lengthSize) : null;
      if (!annexB || annexB.length > 4194304 || !this.port.submit(frame.key, annexB)) {
        this.fail();
        return;
      }
      this.submitted++;
    }
  }

  completed(count: number): void {
    while (count-- > 0 && this.submitted > 0) {
      const frame = this.pending.shift();
      if (!frame) break;
      this.submitted--;
      this.bytes -= frame.bytes.length;
      this.displayed = true;
      if (this.format && this.description) this.port.shown(frame, this.format, this.description);
    }
    this.retire();
    this.pump();
  }

  private retire(): void {
    const seq = this.pending.length ? this.pending[0].previous : this.latest;
    if (seq > this.acknowledged) {
      this.acknowledged = seq;
      this.port.done(seq);
    }
  }

  private reset(): void {
    this.port.reset();
    this.config = null;
    this.gate.lost();
    this.pending = [];
    this.bytes = 0;
    this.submitted = 0;
    this.retire();
  }

  fail(): void {
    this.reset();
    this.port.lost('lost');
  }
}
