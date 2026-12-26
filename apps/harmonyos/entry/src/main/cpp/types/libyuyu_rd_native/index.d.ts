export interface DecoderStatus {
  depth: number;
  width: number;
  height: number;
  rendered: number;
  completed: number;
  needsKeyframe: boolean;
  unavailable: boolean;
}

export interface VideoDecoder {
  submit(kind: number, width: number, height: number, timestampUs: number, payload: Uint8Array): boolean;
  poll(): DecoderStatus;
  close(): void;
}

export function createDecoder(surfaceId: string): VideoDecoder;

export function createDeviceDecoder(surfaceId: string, hevc: boolean): VideoDecoder;

export interface PeerEvent {
  type: string;
  id: number;
  text: string;
  mid: string;
  data?: Uint8Array;
}

export interface NativePeer {
  createChannel(label: string): number;
  offer(): boolean;
  answer(sdp: string): boolean;
  candidate(candidate: string, mid: string): boolean;
  send(id: number, data: Uint8Array): boolean;
  bufferedAmount(id: number): number;
  closeChannel(id: number): void;
  close(): void;
}

export function createPeer(servers: string[], callback: (event: PeerEvent) => void): NativePeer;
