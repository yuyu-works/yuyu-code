// Pure TypeScript loader for Bot workspace deliverable files (#408 PR 1E).
// Always resolves the Bot's workspace on the Bot's Home Host (`hostId`, never guessing a remote
// host from `file.hostId`), and streams binary / media / truncated files through `media.read`
// (when `mediaFile` is present) and `file.read` fallback instead of expecting base64 in
// `bots.workspaceRead`.

import {
  MEDIA_CHUNK_BYTES,
  utf8Encode,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotDeliverableFile,
  BotWorkspaceFileContent,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { MediaReadResult } from './MediaProtocol';
import { decodeFlexibleBase64 } from './MediaProtocol';

const MAX_DELIVERABLE_READ_CHUNKS: number = 64;

export interface RawFileChunkReadResult {
  kind: 'granted' | 'not_found' | 'forbidden' | 'is_directory' | 'unsupported';
  size: number;
  offset: number;
  length: number;
  bytes?: Uint8Array;
}

export function parseRawFileChunkReadResult(raw: unknown): RawFileChunkReadResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'unsupported', size: 0, offset: 0, length: 0 };
  }
  const o = raw as Record<string, unknown>;
  const rawKind = typeof o.kind === 'string' ? o.kind : '';
  const bytesStr = typeof o.bytes === 'string' ? o.bytes : undefined;
  if (rawKind === 'not_found' || rawKind === 'forbidden' || rawKind === 'is_directory') {
    return { kind: rawKind, size: 0, offset: 0, length: 0 };
  }
  if (rawKind === 'granted' || (rawKind.length === 0 && bytesStr !== undefined)) {
    const bytes = bytesStr !== undefined ? (decodeFlexibleBase64(bytesStr) ?? new Uint8Array(0)) : new Uint8Array(0);
    const size = typeof o.size === 'number' && Number.isFinite(o.size) ? Math.max(0, Math.round(o.size)) : bytes.byteLength;
    const offset = typeof o.offset === 'number' && Number.isFinite(o.offset) ? Math.max(0, Math.round(o.offset)) : 0;
    const length = typeof o.length === 'number' && Number.isFinite(o.length) ? Math.max(0, Math.round(o.length)) : bytes.byteLength;
    return { kind: 'granted', size, offset, length, bytes };
  }
  return { kind: 'unsupported', size: 0, offset: 0, length: 0 };
}

export interface DeliverableFileFetchDeps {
  readWorkspace: (hostId: string, botId: string, relativePath: string) => Promise<BotWorkspaceFileContent>;
  readMedia: (
    hostId: string,
    projectPath: string,
    path: string,
    offset?: number,
    length?: number,
  ) => Promise<MediaReadResult>;
  readRawFile?: (
    hostId: string,
    path: string,
    projectPath: string,
    offset?: number,
    length?: number,
  ) => Promise<RawFileChunkReadResult>;
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].byteLength;
  }
  return out;
}

async function streamViaMediaRead(
  hostId: string,
  workspacePath: string,
  filePath: string,
  expectedSize: number,
  deps: DeliverableFileFetchDeps,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let total = expectedSize;
  let totalCollected = 0;
  for (let round = 0; round < MAX_DELIVERABLE_READ_CHUNKS; round++) {
    const res = await deps.readMedia(hostId, workspacePath, filePath, offset, MEDIA_CHUNK_BYTES);
    if (res.kind !== 'granted') return null;
    if (res.media !== undefined && res.media.size >= 0) {
      total = res.media.size;
    }
    const bytes = res.bytes;
    if (bytes === undefined || bytes.byteLength === 0) {
      if (total === 0) return new Uint8Array(0);
      break;
    }
    chunks.push(bytes);
    totalCollected += bytes.byteLength;
    offset += bytes.byteLength;
    if (offset >= total || bytes.byteLength < MEDIA_CHUNK_BYTES) {
      break;
    }
  }
  return chunks.length > 0 ? concatChunks(chunks, totalCollected) : null;
}

async function streamViaRawFileRead(
  hostId: string,
  workspacePath: string,
  filePath: string,
  expectedSize: number,
  deps: DeliverableFileFetchDeps,
): Promise<Uint8Array | null> {
  if (deps.readRawFile === undefined) return null;
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let total = expectedSize;
  let totalCollected = 0;
  for (let round = 0; round < MAX_DELIVERABLE_READ_CHUNKS; round++) {
    const res = await deps.readRawFile(hostId, filePath, workspacePath, offset, MEDIA_CHUNK_BYTES);
    if (res.kind !== 'granted') return null;
    if (res.size >= 0) {
      total = res.size;
    }
    const bytes = res.bytes;
    if (bytes === undefined || bytes.byteLength === 0) {
      if (total === 0) return new Uint8Array(0);
      break;
    }
    chunks.push(bytes);
    totalCollected += bytes.byteLength;
    offset += bytes.byteLength;
    if (offset >= total || bytes.byteLength < MEDIA_CHUNK_BYTES) {
      break;
    }
  }
  return chunks.length > 0 ? concatChunks(chunks, totalCollected) : null;
}

/**
 * Fetches full raw bytes for a Bot deliverable file.
 * - Always addresses the Bot's Home Host (`hostId`) so cross-host deliverables never fail looking
 *   up `botId` on a remote host.
 * - Uses `media.read` when `bots.workspaceRead` returns a `mediaFile` descriptor (images, audio,
 *   video, PDF/Office documents).
 * - Falls back to `file.read` for binary files without a `mediaFile` descriptor (e.g. `.zip`) and
 *   for truncated >512 KB text files.
 * - Encodes UTF-8 text directly only for non-binary, non-truncated text files.
 */
export async function loadDeliverableFileBytes(
  hostId: string,
  botId: string,
  file: BotDeliverableFile,
  deps: DeliverableFileFetchDeps,
): Promise<Uint8Array | null> {
  const targetBotId = file.botId !== undefined && file.botId.length > 0 ? file.botId : botId;
  const loaded = await deps.readWorkspace(hostId, targetBotId, file.relativePath);
  const wsPath = (loaded.workspacePath ?? '').trim();
  const relPath = loaded.path.length > 0 ? loaded.path : file.relativePath;
  const expectedSize = loaded.mediaFile?.size ?? loaded.size;

  if (loaded.mediaFile !== undefined && wsPath.length > 0) {
    const mediaBytes = await streamViaMediaRead(hostId, wsPath, relPath, expectedSize, deps);
    if (mediaBytes !== null) return mediaBytes;
  }

  if (loaded.binary || loaded.truncated) {
    if (wsPath.length > 0) {
      const rawBytes = await streamViaRawFileRead(hostId, wsPath, relPath, expectedSize, deps);
      if (rawBytes !== null) return rawBytes;
    }
    return null;
  }

  return utf8Encode(loaded.content);
}
