export interface DecoderStatus {
  depth: number;
  width: number;
  height: number;
  rendered: number;
  needsKeyframe: boolean;
  unavailable: boolean;
}

export interface VideoDecoder {
  submit(kind: number, width: number, height: number, timestampUs: number, payload: Uint8Array): boolean;
  poll(): DecoderStatus;
  close(): void;
}

export function createDecoder(surfaceId: string): VideoDecoder;
