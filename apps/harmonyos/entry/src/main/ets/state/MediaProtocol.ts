// Pure TS wire protocol parsers & helpers for Pillar 1:
// - `media.read` RPC params & response decoding (with base64url/base64 byte support)
// - Fallback candidate probing (`readMediaWithFallback`) & 1 MiB chunked `MediaRangeReader`
// - `MediaAvailabilityCache` (60s TTL)
// - Thread entry parsers for `artifact`, `git`, `session_message` / `FromSession`, and carried `ContentRef`s.

import {
  decodeBase64Url,
  mediaReadCandidates,
  MEDIA_AVAILABILITY_TTL_MS,
  MEDIA_CHUNK_BYTES,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ArtifactEntryAction,
  ArtifactThreadEntry,
  CarriedContentRef,
  FromSessionEnd,
  GitEntryCommit,
  GitThreadEntry,
  MediaAvailability,
  MediaKind,
} from '../../../../../yuyu_kit/src/main/ets/index';

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function optInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined;
}

export interface MediaFileMeta {
  name: string;
  kind: MediaKind | 'document' | 'other';
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
}

export type MediaReadResultKind = 'granted' | 'not_found' | 'forbidden' | 'not_media' | 'unsupported';

export interface MediaReadResult {
  kind: MediaReadResultKind;
  media?: MediaFileMeta;
  offset: number;
  length: number;
  /** Encoded bytes string (base64url from HostDownloads or standard base64). */
  bytesBase64?: string;
  /** Decoded raw bytes when present. */
  bytes?: Uint8Array;
  resolvedPath?: string;
  unsupportedKind?: string;
}

export interface MediaReadParams {
  projectPath: string;
  path: string;
  sessionId?: string;
  offset?: number;
  length?: number;
}

export function buildMediaReadParams(
  projectPath: string,
  path: string,
  sessionId?: string,
  offset?: number,
  length?: number,
): MediaReadParams {
  const params: MediaReadParams = { projectPath, path };
  if (sessionId !== undefined && sessionId.length > 0) params.sessionId = sessionId;
  if (offset !== undefined && Number.isFinite(offset) && offset >= 0) params.offset = Math.floor(offset);
  if (length !== undefined && Number.isFinite(length) && length >= 0) params.length = Math.floor(length);
  return params;
}

/** Decodes either standard base64 or base64url into Uint8Array. */
export function decodeFlexibleBase64(encoded: string): Uint8Array | null {
  if (encoded.length === 0) return new Uint8Array(0);
  const normalized = encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return decodeBase64Url(normalized);
}

/** Converts standard/base64url bytes into a data: URI for ArkUI Image rendering. */
export function mediaBytesToDataUrl(encoded: string, mimeType: string): string {
  const std = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (std.length % 4)) % 4;
  const padded = padLen === 0 ? std : std + '='.repeat(padLen);
  return `data:${mimeType || 'application/octet-stream'};base64,${padded}`;
}

export function parseMediaFileMeta(raw: unknown): MediaFileMeta | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const rawKind = str(o.kind);
  const kind: MediaKind | 'document' | 'other' =
    rawKind === 'image' || rawKind === 'video' || rawKind === 'audio' || rawKind === 'document'
      ? rawKind
      : 'other';
  const meta: MediaFileMeta = {
    name: str(o.name),
    kind,
    mimeType: str(o.mimeType, 'application/octet-stream'),
    size: Math.max(0, optInt(o.size) ?? 0),
  };
  const width = optInt(o.width);
  const height = optInt(o.height);
  if (width !== undefined && width > 0) meta.width = width;
  if (height !== undefined && height > 0) meta.height = height;
  return meta;
}

export function parseMediaReadResult(raw: unknown): MediaReadResult {
  const o = obj(raw);
  const kind = str(o?.kind);
  if (kind === 'granted') {
    const media = parseMediaFileMeta(o?.media);
    const bytesStr = typeof o?.bytes === 'string' ? o.bytes : undefined;
    const bytes = bytesStr !== undefined ? (decodeFlexibleBase64(bytesStr) ?? undefined) : undefined;
    const offset = Math.max(0, optInt(o?.offset) ?? 0);
    const length = Math.max(0, optInt(o?.length) ?? (bytes?.length ?? 0));
    return {
      kind: 'granted',
      media,
      offset,
      length,
      bytesBase64: bytesStr,
      bytes,
    };
  }
  if (kind === 'not_found') return { kind: 'not_found', offset: 0, length: 0 };
  if (kind === 'forbidden') return { kind: 'forbidden', offset: 0, length: 0 };
  if (kind === 'not_media') return { kind: 'not_media', offset: 0, length: 0 };
  return { kind: 'unsupported', offset: 0, length: 0, unsupportedKind: kind || 'unknown' };
}

export type MediaReadInvoker = (params: MediaReadParams) => Promise<MediaReadResult>;

/**
 * Probes candidate path encodings sequentially matching iOS `readMediaResolvingFallback`:
 * - Returns first `granted` with `resolvedPath`.
 * - Preserves `not_found` over `forbidden` so an authorized missing file never looks forbidden.
 * - Immediately returns `not_media` / `unsupported`.
 */
export async function readMediaWithFallback(
  invoker: MediaReadInvoker,
  projectPath: string,
  path: string,
  sessionId?: string,
  offset?: number,
  length?: number,
): Promise<MediaReadResult> {
  const candidates = mediaReadCandidates(path);
  let bestFailure: MediaReadResult | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const res = await invoker(buildMediaReadParams(projectPath, candidate, sessionId, offset, length));
    if (res.kind === 'granted') {
      res.resolvedPath = candidate;
      return res;
    }
    if (res.kind === 'not_found') {
      bestFailure = res;
      continue;
    }
    if (res.kind === 'forbidden') {
      if (i === 0 && bestFailure === null) bestFailure = res;
      continue;
    }
    return res;
  }
  return bestFailure ?? { kind: 'not_found', offset: 0, length: 0 };
}

/**
 * Chunked range reader (1 MiB default chunk size) that caches the winning candidate path
 * across subsequent reads for video/audio streaming.
 */
export class MediaRangeReader {
  private readonly invoker: MediaReadInvoker;
  private readonly projectPath: string;
  private readonly initialPath: string;
  private readonly sessionId?: string;
  private resolvedPath?: string;

  constructor(invoker: MediaReadInvoker, projectPath: string, path: string, sessionId?: string) {
    this.invoker = invoker;
    this.projectPath = projectPath;
    this.initialPath = path;
    this.sessionId = sessionId;
  }

  async readRange(offset: number, length: number = MEDIA_CHUNK_BYTES): Promise<MediaReadResult> {
    if (this.resolvedPath !== undefined) {
      return this.invoker(buildMediaReadParams(this.projectPath, this.resolvedPath, this.sessionId, offset, length));
    }
    const res = await readMediaWithFallback(this.invoker, this.projectPath, this.initialPath, this.sessionId, offset, length);
    if (res.kind === 'granted' && res.resolvedPath !== undefined) {
      this.resolvedPath = res.resolvedPath;
    }
    return res;
  }

  async probe(): Promise<MediaReadResult> {
    return this.readRange(0, 0);
  }
}

interface AvailabilityCacheEntry {
  state: MediaAvailability;
  at: number;
}

/** 60-second TTL cache of media availability keyed by `(hostId, canonicalKey)`. */
export class MediaAvailabilityCache {
  private entries: Map<string, AvailabilityCacheEntry> = new Map();

  private key(hostId: string, canonicalKey: string): string {
    return `${hostId}\n${canonicalKey}`;
  }

  get(hostId: string, canonicalKey: string, now: number = Date.now()): MediaAvailability | undefined {
    const k = this.key(hostId, canonicalKey);
    const entry = this.entries.get(k);
    if (entry === undefined) return undefined;
    if (now - entry.at > MEDIA_AVAILABILITY_TTL_MS) {
      this.entries.delete(k);
      return undefined;
    }
    return entry.state;
  }

  set(hostId: string, canonicalKey: string, state: MediaAvailability, now: number = Date.now()): void {
    const k = this.key(hostId, canonicalKey);
    this.entries.delete(k);
    this.entries.set(k, { state, at: now });
    if (this.entries.size > 512) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clearHost(hostId: string): void {
    const prefix = `${hostId}\n`;
    const keys = Array.from(this.entries.keys());
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith(prefix)) this.entries.delete(keys[i]);
    }
  }

  clearAll(): void {
    this.entries.clear();
  }
}

// MARK: - Pillar 1 Thread Entry Parsers (`artifact`, `git`, `from.ended`, carried `ref`s)

export function parseArtifactThreadEntry(raw: WireObject): ArtifactThreadEntry | undefined {
  const artifactId = str(raw.artifactId);
  if (artifactId.length === 0) return undefined;
  const rawAction = str(raw.action);
  const action: ArtifactEntryAction =
    rawAction === 'create' || rawAction === 'update' || rawAction === 'restore' || rawAction === 'delete'
      ? rawAction
      : 'update';
  const entry: ArtifactThreadEntry = {
    artifactId,
    title: str(raw.title) || artifactId,
    action,
    writes: Math.max(1, optInt(raw.writes) ?? 1),
  };
  const version = optInt(raw.version);
  if (version !== undefined && version > 0) entry.version = version;
  return entry;
}

export function parseGitThreadEntry(raw: WireObject): GitThreadEntry | undefined {
  const event = str(raw.event);
  if (event.length === 0) return undefined;
  const entry: GitThreadEntry = { event };
  if (Array.isArray(raw.commits)) {
    const commits: GitEntryCommit[] = [];
    for (let i = 0; i < raw.commits.length; i++) {
      const c = obj(raw.commits[i]);
      if (c === undefined) continue;
      const oid = str(c.oid);
      if (oid.length === 0) continue;
      commits.push({ oid, subject: str(c.subject) });
    }
    if (commits.length > 0) entry.commits = commits;
  }
  const more = optInt(raw.more);
  if (more !== undefined && more > 0) entry.more = more;
  const upstream = optStr(raw.upstream);
  if (upstream !== undefined) entry.upstream = upstream;
  const count = optInt(raw.count);
  if (count !== undefined && count > 0) entry.count = count;
  const branch = optStr(raw.branch);
  if (branch !== undefined) entry.branch = branch;
  const url = optStr(raw.url);
  if (url !== undefined) entry.url = url;
  return entry;
}

export function isDrawableGitEvent(event: string): boolean {
  return event === 'branch' || event === 'commit' || event === 'push' || event === 'pull_request';
}

export function parseFromSessionEnded(fromObj: WireObject | undefined): FromSessionEnd | undefined {
  const ended = obj(fromObj?.ended);
  if (ended === undefined) return undefined;
  const agent = str(ended.agent);
  if (agent.length === 0) return undefined;
  const stopReason = optStr(ended.stopReason);
  return stopReason !== undefined ? { agent, stopReason } : { agent };
}

/**
 * Extracts carried `ContentRef` entries (`image`, `audio`, `video`, `link`, `terminal`, `device`,
 * `page`, `plugin`, `unsupported`) from `UserContent[]`, `ToolContent[]`, or `AgentEntry.attachments`.
 */
export function parseCarriedContentRefs(
  items: unknown,
  sessionId: string,
  entryId: string,
): CarriedContentRef[] {
  if (!Array.isArray(items)) return [];
  const out: CarriedContentRef[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = obj(items[i]);
    if (item === undefined) continue;
    // Unwrap `{ type: 'ref', ref: ... }` OR `{ type: 'ref', kind: ... }` OR direct ref objects in `attachments`.
    const isRefWrapper = item.type === 'ref';
    const refObj = isRefWrapper ? (obj(item.ref) ?? item) : (item.type === undefined ? item : undefined);
    if (refObj === undefined) continue;
    const kind = str(refObj.kind);
    if (kind.length === 0 || kind === 'attachment') continue;
    const key = `${sessionId}/${entryId}#${i}`;
    if (kind === 'image') {
      const mimeType = str(refObj.mimeType, 'image/png');
      const data = optStr(refObj.data);
      const blob = optStr(refObj.blob);
      if (data === undefined && blob === undefined) continue;
      out.push({ kind: 'image', key, mimeType, data, blob, name: optStr(refObj.name) });
    } else if (kind === 'audio') {
      const mimeType = str(refObj.mimeType, 'audio/mpeg');
      const data = optStr(refObj.data);
      const size = optInt(refObj.size) ?? 0;
      if (data === undefined) continue;
      out.push({ kind: 'audio', key, mimeType, data, size, name: optStr(refObj.name) });
    } else if (kind === 'video') {
      const mimeType = str(refObj.mimeType, 'video/mp4');
      const data = optStr(refObj.data);
      const size = optInt(refObj.size) ?? 0;
      if (data === undefined) continue;
      out.push({ kind: 'video', key, mimeType, data, size, name: optStr(refObj.name) });
    } else if (kind === 'link') {
      const uri = optStr(refObj.uri);
      if (uri === undefined) continue;
      out.push({ kind: 'link', key, uri, name: optStr(refObj.name) ?? uri });
    } else if (kind === 'terminal') {
      const id = optStr(refObj.terminalId) ?? optStr(refObj.id);
      const name = optStr(refObj.name);
      if (id === undefined || name === undefined) continue;
      out.push({ kind: 'terminal', key, id, name });
    } else if (kind === 'device') {
      const id = optStr(refObj.deviceId) ?? optStr(refObj.id);
      const name = optStr(refObj.name);
      if (id === undefined || name === undefined) continue;
      out.push({ kind: 'device', key, id, name });
    } else if (kind === 'page') {
      const id = optStr(refObj.tabId) ?? optStr(refObj.id);
      const name = optStr(refObj.name);
      if (id === undefined || name === undefined) continue;
      out.push({ kind: 'page', key, id, name });
    } else if (kind === 'plugin') {
      const id = optStr(refObj.item) ?? optStr(refObj.id);
      const name = optStr(refObj.name);
      if (id === undefined || name === undefined) continue;
      out.push({
        kind: 'plugin',
        key,
        id,
        name,
        pluginId: optStr(refObj.pluginId),
        source: optStr(refObj.source),
        word: optStr(refObj.word),
      });
    } else if (kind === 'unsupported' || isRefWrapper) {
      out.push({ kind: 'unsupported', key, label: optStr(refObj.label) ?? kind });
    }
  }
  return out;
}
