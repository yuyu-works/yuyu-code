// Loads the files a Bot handed back (#408).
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

interface FileChunk {
  /** The size of the whole file. */
  total: number;
  offset: number;
  length: number;
  bytes: Uint8Array;
}

/** Reads a file to its end. Null when a part is missing, which must not pass for the file. */
async function readWhole(readChunk: (offset: number) => Promise<FileChunk | null>): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total: number | undefined;
  let offset = 0;
  for (let round = 0; round < MAX_DELIVERABLE_READ_CHUNKS; round++) {
    const chunk = await readChunk(offset);
    if (chunk === null || chunk.offset !== offset || chunk.length !== chunk.bytes.byteLength ||
        chunk.length > MEDIA_CHUNK_BYTES) return null;
    if (total === undefined) {
      if (!Number.isSafeInteger(chunk.total) || chunk.total < 0) return null;
      total = chunk.total;
    }
    if (chunk.total !== total || offset + chunk.length > total) return null;
    chunks.push(chunk.bytes);
    offset += chunk.length;
    if (offset === total) return concatChunks(chunks, total);
    if (chunk.length === 0) return null;
  }
  return null;
}

function streamViaMediaRead(
  hostId: string,
  workspacePath: string,
  filePath: string,
  expectedSize: number,
  deps: DeliverableFileFetchDeps,
): Promise<Uint8Array | null> {
  return readWhole(async (offset: number): Promise<FileChunk | null> => {
    const res = await deps.readMedia(hostId, workspacePath, filePath, offset, MEDIA_CHUNK_BYTES);
    if (res.kind !== 'granted') return null;
    return { total: res.media?.size ?? expectedSize, offset: res.offset, length: res.length,
      bytes: res.bytes ?? new Uint8Array(0) };
  });
}

function streamViaRawFileRead(
  hostId: string,
  workspacePath: string,
  filePath: string,
  readRawFile: NonNullable<DeliverableFileFetchDeps['readRawFile']>,
): Promise<Uint8Array | null> {
  return readWhole(async (offset: number): Promise<FileChunk | null> => {
    const res = await readRawFile(hostId, filePath, workspacePath, offset, MEDIA_CHUNK_BYTES);
    if (res.kind !== 'granted') return null;
    return { total: res.size, offset: res.offset, length: res.length, bytes: res.bytes ?? new Uint8Array(0) };
  });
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
    return wsPath.length > 0 && deps.readRawFile !== undefined
      ? await streamViaRawFileRead(hostId, wsPath, relPath, deps.readRawFile) : null;
  }

  return utf8Encode(loaded.content);
}
