// 1:1 port of Kettu for iOS MobileDeviceTypes.swift & MobileDeviceVideo.swift:
// Full MobileDevice models, 13 known problem codes, input payloads & move coalescing queue,
// FrameGate & 4ms Ack coalescer, plus avcC/hvcC parameter set parser & Annex-B converter.

export const MOBILE_DEVICE_FLOW_WINDOW: number = 8;
export const MOBILE_DEVICE_MAX_TEXT: number = 4096;

export type MobileDevicePlatform = 'ios' | 'android';
export type MobileDeviceKind = 'simulator' | 'emulator' | 'physical';
export type MobileDeviceState = 'booted' | 'booting' | 'shutdown' | 'connected' | 'unavailable';
export type MobileDeviceAppearance = 'light' | 'dark';
export type MobileDeviceOrientation = 'portrait' | 'portrait_upside_down' | 'landscape_left' | 'landscape_right';

export const KNOWN_MOBILE_DEVICE_PROBLEMS: Set<string> = new Set([
  'xcode-missing',
  'apple-silicon-required',
  'android-sdk-missing',
  'developer-mode-off',
  'not-paired',
  'ddi-not-mounted',
  'usb-required',
  'ios-27-for-input',
  'runner-unsigned',
  'runner-untrusted',
  'ui-automation-off',
  'usb-debugging-unauthorized',
  'offline',
]);

export interface MobileDeviceOperator {
  sessionId?: string;
  agentName?: string;
  user: boolean;
}

export interface MobileDeviceInfo {
  id: string;
  platform: MobileDevicePlatform;
  kind: MobileDeviceKind;
  name: string;
  osVersion?: string;
  model?: string;
  state: MobileDeviceState;
  connection?: 'usb' | 'network';
  sessionId?: string;
  operator?: MobileDeviceOperator;
  problems: string[];
  input: boolean;
  bootedByHost: boolean;
}

export interface MobileDeviceEnvironment {
  platform: string;
  ios: boolean;
  iosStream: boolean;
  android: boolean;
  problems: string[];
}

export interface MobileDeviceScreen {
  width: number;
  height: number;
  orientation: MobileDeviceOrientation;
  codec: string;
}

export interface MobileDeviceChromeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MobileDeviceChromeImage {
  x: number;
  y: number;
  width: number;
  height: number;
  pngBase64: string;
}

export interface MobileDeviceChrome {
  width: number;
  height: number;
  screen: MobileDeviceChromeRect;
  radii: number[];
  images: MobileDeviceChromeImage[];
}

export type MobileDeviceButtonKind = 'back' | 'home' | 'recents' | 'lock' | 'volumeDown' | 'volumeUp' | 'rotate';

export interface MobileDeviceTouchInput {
  type: 'touch';
  phase: 'begin' | 'move' | 'end';
  x: number;
  y: number;
  finger: number;
}

export interface MobileDeviceKeyInput {
  type: 'key';
  phase: 'down' | 'up';
  code: string;
}

export interface MobileDeviceTextInput {
  type: 'text';
  text: string;
}

export interface MobileDeviceButtonInput {
  type: 'button';
  button: MobileDeviceButtonKind;
}

export type MobileDeviceInput =
  | MobileDeviceTouchInput
  | MobileDeviceKeyInput
  | MobileDeviceTextInput
  | MobileDeviceButtonInput;

export function mobileDeviceSupportsTwoFingers(device: MobileDeviceInfo): boolean {
  return device.platform === 'android' || device.kind === 'physical';
}

export function mobileDeviceButtonsFor(platform: MobileDevicePlatform): MobileDeviceButtonKind[] {
  if (platform === 'android') {
    return ['back', 'home', 'recents', 'lock', 'rotate', 'volumeDown', 'volumeUp'];
  }
  return ['home', 'lock', 'rotate', 'volumeDown', 'volumeUp', 'recents'];
}

export interface DeviceSetupStep {
  id: string;
  done: boolean;
  hasAppleStepsLink: boolean;
}

export function isDeviceHostReady(
  platform: MobileDevicePlatform,
  env: MobileDeviceEnvironment | null,
  problems: string[],
): boolean {
  if (platform === 'ios') {
    return (env?.ios ?? true) && !problems.includes('xcode-missing');
  }
  return (env?.android ?? true) && !problems.includes('android-sdk-missing');
}

/** Builds the 7-step iOS or 2-step Android physical-device readiness checklist matching `g6-live/device-setup.html`. */
export function buildDeviceSetupSteps(
  platform: MobileDevicePlatform,
  problems: string[],
): DeviceSetupStep[] {
  const set = new Set<string>(problems);
  if (platform === 'ios') {
    return [
      { id: 'cable', done: !set.has('usb-required') && !set.has('offline'), hasAppleStepsLink: false },
      { id: 'trust-computer', done: !set.has('not-paired'), hasAppleStepsLink: false },
      { id: 'developer-mode', done: !set.has('developer-mode-off'), hasAppleStepsLink: false },
      { id: 'ddi', done: !set.has('ddi-not-mounted'), hasAppleStepsLink: false },
      { id: 'sign-runner', done: !set.has('runner-unsigned'), hasAppleStepsLink: false },
      { id: 'trust-developer', done: !set.has('runner-untrusted'), hasAppleStepsLink: false },
      { id: 'ui-automation', done: !set.has('ui-automation-off'), hasAppleStepsLink: true },
    ];
  }
  return [
    { id: 'cable', done: !set.has('usb-required') && !set.has('offline'), hasAppleStepsLink: false },
    { id: 'usb-debugging', done: !set.has('usb-debugging-unauthorized'), hasAppleStepsLink: false },
  ];
}

export function clampNormalizedCoord(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/** Strips ASCII control chars 0x00..0x1F and 0x7F except \t and \n, then splits into <= 4096-unit chunks. */
export function prepareMobileDeviceTextChunks(raw: string): string[] {
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || (c >= 0x20 && c !== 0x7f)) {
      clean += raw[i];
    }
  }
  if (clean.length === 0) return [];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < clean.length) {
    let end = Math.min(clean.length, offset + MOBILE_DEVICE_MAX_TEXT);
    // Avoid splitting a surrogate pair
    if (end < clean.length) {
      const lastCode = clean.charCodeAt(end - 1);
      if (lastCode >= 0xD800 && lastCode <= 0xDBFF) end--;
    }
    if (end <= offset) end = Math.min(clean.length, offset + 2);
    chunks.push(clean.slice(offset, end));
    offset = end;
  }
  return chunks;
}

// MARK: - Input Queue with Move Coalescing (`MobileDeviceInputQueue`)

export class MobileDeviceInputQueue {
  private pending: MobileDeviceInput[] = [];
  private sending: boolean = false;
  private readonly sender: (input: MobileDeviceInput) => Promise<void>;

  constructor(sender: (input: MobileDeviceInput) => Promise<void>) {
    this.sender = sender;
  }

  enqueue(input: MobileDeviceInput): void {
    if (input.type === 'touch' && input.phase === 'move') {
      // Replace an existing trailing move for the same finger if only move entries follow it
      for (let i = this.pending.length - 1; i >= 0; i--) {
        const item = this.pending[i];
        if (item.type !== 'touch' || item.phase !== 'move') break;
        if (item.finger === input.finger) {
          this.pending[i] = input;
          return;
        }
      }
    }
    this.pending.push(input);
    void this.drain();
  }

  /** Remove text returned to the editor without dropping other input, such as touch-up. */
  discardText(): void {
    this.pending = this.pending.filter(input => input.type !== 'text');
  }

  clear(): void {
    this.pending = [];
  }

  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift();
        if (next === undefined) break;
        try {
          await this.sender(next);
        } catch {
          // Recoverable errors handled by sender
        }
      }
    } finally {
      this.sending = false;
    }
  }
}

// MARK: - Frame Gate & Coalesced Acks (`MobileDeviceFrameGate` & `MobileDeviceAcks`)

export type FrameGateAction = 'configure' | 'seed' | 'decode' | 'skip';

export class MobileDeviceFrameGate {
  private waitingForKey: boolean = true;

  get needsKeyFrame(): boolean {
    return this.waitingForKey;
  }

  lost(): void {
    this.waitingForKey = true;
  }

  decide(kind: 'description' | 'seed' | 'key' | 'delta'): FrameGateAction {
    if (kind === 'description') {
      this.waitingForKey = true;
      return 'configure';
    }
    if (kind === 'seed') {
      return 'seed';
    }
    if (kind === 'key') {
      this.waitingForKey = false;
      return 'decode';
    }
    return this.waitingForKey ? 'skip' : 'decode';
  }
}

export class MobileDeviceAckCoalescer {
  private waitingSeq: number | null = null;

  done(seq: number): boolean {
    const shouldSchedule = this.waitingSeq === null;
    this.waitingSeq = seq;
    return shouldSchedule;
  }

  take(): number | null {
    const seq = this.waitingSeq;
    this.waitingSeq = null;
    return seq;
  }

  reset(): void {
    this.waitingSeq = null;
  }
}

// MARK: - avcC / hvcC Parameter Set Parser & Length-Prefixed -> Annex-B Converter

export interface VideoCodecConfig {
  codec: 'avc' | 'hevc';
  lengthSize: number;
  parameterSets: Uint8Array[];
}

export function parseAvcDecoderConfig(bytes: Uint8Array): VideoCodecConfig | null {
  if (bytes.length < 7 || bytes[0] !== 1) return null;
  const lengthSize = (bytes[4] & 0x03) + 1;
  if (lengthSize === 3) return null;
  const params: Uint8Array[] = [];
  let offset = 5;
  const spsCount = bytes[offset++] & 0x1f;
  for (let i = 0; i < spsCount; i++) {
    if (offset + 2 > bytes.length) return null;
    const len = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (offset + len > bytes.length) return null;
    params.push(bytes.subarray(offset, offset + len));
    offset += len;
  }
  if (offset >= bytes.length) return null;
  const ppsCount = bytes[offset++];
  for (let i = 0; i < ppsCount; i++) {
    if (offset + 2 > bytes.length) return null;
    const len = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (offset + len > bytes.length) return null;
    params.push(bytes.subarray(offset, offset + len));
    offset += len;
  }
  return { codec: 'avc', lengthSize, parameterSets: params };
}

export function parseHevcDecoderConfig(bytes: Uint8Array): VideoCodecConfig | null {
  if (bytes.length < 23 || bytes[0] !== 1) return null;
  const lengthSize = (bytes[21] & 0x03) + 1;
  if (lengthSize === 3) return null;
  const numArrays = bytes[22];
  let offset = 23;
  const params: Uint8Array[] = [];
  for (let a = 0; a < numArrays; a++) {
    if (offset + 3 > bytes.length) return null;
    const nalType = bytes[offset] & 0x3f;
    const count = (bytes[offset + 1] << 8) | bytes[offset + 2];
    offset += 3;
    for (let n = 0; n < count; n++) {
      if (offset + 2 > bytes.length) return null;
      const len = (bytes[offset] << 8) | bytes[offset + 1];
      offset += 2;
      if (offset + len > bytes.length) return null;
      if (nalType === 32 || nalType === 33 || nalType === 34) {
        params.push(bytes.subarray(offset, offset + len));
      }
      offset += len;
    }
  }
  return { codec: 'hevc', lengthSize, parameterSets: params };
}

/** Converts AVCC/HVCC big-endian length-prefixed NAL access units to Annex-B (`00 00 00 01`) bytes. */
export function convertAvccToAnnexB(
  accessUnit: Uint8Array,
  lengthSize: number,
  prependParameterSets: Uint8Array[] = [],
): Uint8Array | null {
  if (lengthSize !== 1 && lengthSize !== 2 && lengthSize !== 4) return null;
  const nals: Uint8Array[] = [];
  for (let i = 0; i < prependParameterSets.length; i++) nals.push(prependParameterSets[i]);
  let offset = 0;
  while (offset < accessUnit.length) {
    if (offset + lengthSize > accessUnit.length) return null;
    let nalLen = 0;
    for (let b = 0; b < lengthSize; b++) {
      nalLen = (nalLen * 256) + accessUnit[offset + b];
    }
    offset += lengthSize;
    if (nalLen <= 0 || offset + nalLen > accessUnit.length) return null;
    nals.push(accessUnit.subarray(offset, offset + nalLen));
    offset += nalLen;
  }
  let total = 0;
  for (let i = 0; i < nals.length; i++) total += 4 + nals[i].length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (let i = 0; i < nals.length; i++) {
    out[cursor++] = 0;
    out[cursor++] = 0;
    out[cursor++] = 0;
    out[cursor++] = 1;
    out.set(nals[i], cursor);
    cursor += nals[i].length;
  }
  return out;
}
