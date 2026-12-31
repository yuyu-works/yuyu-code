import type { NodeContent } from '@kit.ArkUI';

/** Coasting begin (1), update (2) and end (3). Deltas are in physical pixels. */
export function watchDesktopCoast(
  slot: NodeContent,
  callback: (phase: number, dx: number, dy: number) => void,
): () => void;

export interface DecoderStatus {
  depth: number;
  width: number;
  height: number;
  rendered: number;
  completed: number;
  decodedSeq?: number;
  decodeMs?: number;
  needsKeyframe: boolean;
  unavailable: boolean;
}

export interface VideoDecoder {
  submit(kind: number, width: number, height: number, timestampUs: number, payload: Uint8Array): boolean;
  submit(kind: number, width: number, height: number, timestampUs: number, payload: Uint8Array, seq: number): boolean | 'overflow';
  poll(): DecoderStatus;
  close(): void;
}

export function createDecoder(surfaceId: string): VideoDecoder;

export function createDeviceDecoder(surfaceId: string, hevc: boolean): VideoDecoder;

export interface OpusDecoder {
  submit(seq: number, flags: number, arrivalMs: number, payload: Uint8Array): boolean;
  close(): void;
}

export function supportsOpus(): boolean;

/** Output is one 20 ms stereo frame at 48 kHz, or an empty array on decoder failure. */
export function createOpusDecoder(
  output: (seq: number, flags: number, arrivalMs: number, pcm: Int16Array) => void,
): OpusDecoder;

export interface PeerEvent {
  type: string;
  id: number;
  text: string;
  mid: string;
  data?: Uint8Array;
}

export interface NativePeer {
  createChannel(label: string): number;
  openMedia(): boolean;
  sendSide(data: Uint8Array): boolean;
  offer(): boolean;
  answer(sdp: string): boolean;
  candidate(candidate: string, mid: string): boolean;
  send(id: number, data: Uint8Array): boolean;
  bufferedAmount(id: number): number;
  closeChannel(id: number): void;
  close(): void;
}

export function createPeer(servers: string[], callback: (event: PeerEvent) => void): NativePeer;
