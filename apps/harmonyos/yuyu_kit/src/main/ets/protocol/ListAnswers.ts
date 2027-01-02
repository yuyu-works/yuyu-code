// In-memory conditional response cache for the seven list RPCs (`list-etag`).
// Stores immutable UTF-8 JSON bytes only, re-parses on hits, never persists or logs epochs/tags,
// and never coalesces in-flight reads.

import { utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { LIST_ETAG_FEATURE } from './ProtocolTypes';

export const LIST_CACHE_LIMIT_BYTES = 4 * 1024 * 1024;
const MAX_LIST_EPOCH_BYTES = 64;
const MAX_PARAM_DEPTH = 64;

export const CONDITIONAL_LIST_METHODS: ReadonlySet<string> = new Set<string>([
  'bots.list',
  'routines.list',
  'agents.list',
  'agents.options',
  'agentInbox.list',
  'artifacts.list',
  'usage.summary',
]);

export interface ListRead {
  readonly key: string;
  readonly keyBytes: number;
  readonly generation: number;
  readonly seq: number;
  readonly tag: string;
}

interface ListEntry {
  readonly etag: string;
  readonly bytes: Uint8Array;
  readonly cost: number;
  readonly seq: number;
}

export type RawListParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

export function isValidListEtag(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 64) return false;
  for (let i = 0; i < 64; i++) {
    const code = value.charCodeAt(i);
    const digit = code >= 48 && code <= 57;
    const lowerHex = code >= 97 && code <= 102;
    if (!digit && !lowerHex) return false;
  }
  return true;
}

export function isValidListEpoch(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  return utf8Encode(value).length <= MAX_LIST_EPOCH_BYTES;
}

function canonicalizeValue(value: unknown, depth: number): string | undefined {
  if (depth > MAX_PARAM_DEPTH) return undefined;
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'number') {
    const num = value as number;
    return Number.isFinite(num) ? JSON.stringify(num) : 'null';
  }
  if (kind === 'string') return JSON.stringify(value);
  if (kind !== 'object') return undefined;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        parts.push('null');
      } else {
        const encoded = canonicalizeValue(item, depth + 1);
        if (encoded === undefined) return undefined;
        parts.push(encoded);
      }
    }
    return '[' + parts.join(',') + ']';
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const pairs: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const prop = rec[key];
    if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') continue;
    const encoded = canonicalizeValue(prop, depth + 1);
    if (encoded === undefined) return undefined;
    pairs.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + pairs.join(',') + '}';
}

export function canonicalListKey(method: string, params: unknown): string | undefined {
  if (params === undefined) return method + '\nU';
  const encoded = canonicalizeValue(params, 0);
  if (encoded === undefined) return undefined;
  return method + '\nJ' + encoded;
}

export function parseListRawBytes(bytes: Uint8Array): RawListParseResult {
  try {
    const text = utf8Decode(bytes);
    const parsed: unknown = JSON.parse(text);
    if (parsed === undefined) return { ok: false };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

/**
 * Per-host in-memory LRU cache for conditional list reads.
 * Scoped by (host, device, hostAccount, clientAccount, listEpoch) and keyed by (method, full params).
 * Stores immutable UTF-8 bytes only; only a host-confirmed matching `notModified` reply releases them.
 */
export class ListAnswers {
  private readonly limit: number;
  private readonly entries: Map<string, ListEntry> = new Map();
  private used: number = 0;
  private scope: string | undefined = undefined;
  private generation: number = 0;
  private seq: number = 0;

  constructor(limit: number = LIST_CACHE_LIMIT_BYTES) {
    this.limit = limit;
  }

  get enabled(): boolean {
    return this.scope !== undefined;
  }

  get usedBytes(): number {
    return this.used;
  }

  get size(): number {
    return this.entries.size;
  }

  welcome(
    hostId: string,
    deviceId: string,
    hostAccount: string | undefined,
    clientAccount: string | undefined,
    features: ReadonlyArray<string>,
    listEpoch: unknown,
  ): void {
    const active = features.includes(LIST_ETAG_FEATURE) && isValidListEpoch(listEpoch);
    const nextScope = active
      ? JSON.stringify([hostId, deviceId, hostAccount ?? '', clientAccount ?? '', listEpoch])
      : undefined;
    if (nextScope !== this.scope) {
      this.clear();
    }
    this.scope = nextScope;
  }

  /** Clears cached entries, bumps generation, and disables caching until the next valid welcome. */
  clear(): void {
    this.generation += 1;
    this.scope = undefined;
    this.entries.clear();
    this.used = 0;
  }

  /**
   * Releases cached entries under system memory pressure without bumping generation or clearing
   * scope, so in-flight conditional reads that receive `notModified` retry once unconditionally.
   */
  trimMemory(): void {
    this.entries.clear();
    this.used = 0;
  }

  begin(method: unknown, params: unknown): ListRead | undefined {
    if (this.scope === undefined || typeof method !== 'string' || !CONDITIONAL_LIST_METHODS.has(method)) {
      return undefined;
    }
    const key = canonicalListKey(method, params);
    if (key === undefined) return undefined;
    const keyBytes = utf8Encode(key).length;
    if (keyBytes > this.limit) return undefined;
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    this.seq += 1;
    return {
      key,
      keyBytes,
      generation: this.generation,
      seq: this.seq,
      tag: entry !== undefined ? entry.etag : '',
    };
  }

  current(read: ListRead): boolean {
    return this.scope !== undefined && read.generation === this.generation;
  }

  private lookup(read: ListRead, tag: unknown): ListEntry | undefined {
    if (!this.current(read) || read.tag.length === 0 || !isValidListEtag(tag) || read.tag !== tag) {
      return undefined;
    }
    const entry = this.entries.get(read.key);
    if (entry === undefined || entry.etag !== tag) {
      return undefined;
    }
    this.entries.delete(read.key);
    this.entries.set(read.key, entry);
    return entry;
  }

  /** Re-parses the cached UTF-8 bytes into a fresh JSON value on a confirmed `notModified` hit. */
  restore(read: ListRead, tag: unknown): unknown {
    const entry = this.lookup(read, tag);
    if (entry === undefined) return undefined;
    const parsed = parseListRawBytes(entry.bytes);
    if (!parsed.ok) {
      this.remove(read.key);
      return undefined;
    }
    return parsed.value;
  }

  /** Returns a defensive copy of the cached UTF-8 bytes on a confirmed `notModified` hit. */
  restoreBytes(read: ListRead, tag: unknown): Uint8Array | undefined {
    const entry = this.lookup(read, tag);
    return entry !== undefined ? entry.bytes.slice() : undefined;
  }

  save(read: ListRead, etag: unknown, bytes: Uint8Array): boolean {
    if (!this.current(read) || !isValidListEtag(etag)) {
      return false;
    }
    const existing = this.entries.get(read.key);
    if (existing !== undefined && read.seq < existing.seq) {
      return false;
    }
    const cost = read.keyBytes + etag.length + bytes.length;
    if (cost > this.limit) {
      this.remove(read.key);
      return false;
    }
    this.remove(read.key);
    while (this.used + cost > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.remove(oldest.value);
    }
    this.entries.set(read.key, {
      etag,
      bytes: bytes.slice(),
      cost,
      seq: read.seq,
    });
    this.used += cost;
    return true;
  }

  saveJson(read: ListRead, etag: unknown, value: unknown): boolean {
    if (!this.current(read) || !isValidListEtag(etag) || value === undefined) {
      return false;
    }
    const json = JSON.stringify(value);
    if (json === undefined) return false;
    return this.save(read, etag, utf8Encode(json));
  }

  private remove(key: string): void {
    const existing = this.entries.get(key);
    if (existing === undefined) return;
    this.used -= existing.cost;
    this.entries.delete(key);
  }
}
