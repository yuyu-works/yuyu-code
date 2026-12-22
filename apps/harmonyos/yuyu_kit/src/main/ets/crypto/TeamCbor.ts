// Deterministic CBOR encoder and decoder (RFC 8949 section 4.2.1 restricted subset)
// for team key protocol Suite 1. Pure strict ArkTS with zero Node/DOM globals.

import { bytesEqual, utf8Decode, utf8Encode } from './BaseEncoding';

export type TeamCryptoErrorCode =
  | 'invalid_format'
  | 'invalid_signature'
  | 'invalid_commit'
  | 'chain_conflict'
  | 'sync_required'
  | 'commit_forbidden'
  | 'invalid_recipients'
  | 'stale_epoch'
  | 'invalid_object'
  | 'invalid_receipt'
  | 'invalid_envelope'
  | 'offline_only';

export class TeamCryptoError extends Error {
  readonly code: TeamCryptoErrorCode;

  constructor(code: TeamCryptoErrorCode, message?: string) {
    super(message !== undefined ? message : code);
    this.name = 'TeamCryptoError';
    this.code = code;
  }
}

export function teamCryptoCheck(condition: boolean, code: TeamCryptoErrorCode = 'invalid_format'): void {
  if (!condition) {
    throw new TeamCryptoError(code);
  }
}

export type TeamCborKind = 'uint' | 'bytes' | 'text' | 'array' | 'map';

const MAX_SAFE_UINT = 9007199254740991; // 2^53 - 1
const MAX_CBOR_DEPTH = 8;
const MAX_CBOR_MAP_KEY = 23;
const MAX_CBOR_MAP_SIZE = 24;
const MAX_CBOR_BYTES = 2 * 1024 * 1024; // 2 MiB

/**
 * Strongly typed CBOR value representation compatible with ArkTS strict mode
 * (avoids recursive type aliases, `any`/`unknown`, and dynamic property access).
 */
export class TeamCborValue {
  readonly kind: TeamCborKind;
  private readonly uintVal: number;
  private readonly bytesVal: Uint8Array | null;
  private readonly textVal: string;
  private readonly arrayVal: TeamCborValue[] | null;
  private readonly mapVal: Map<number, TeamCborValue> | null;

  private constructor(
    kind: TeamCborKind,
    uintVal: number,
    bytesVal: Uint8Array | null,
    textVal: string,
    arrayVal: TeamCborValue[] | null,
    mapVal: Map<number, TeamCborValue> | null
  ) {
    this.kind = kind;
    this.uintVal = uintVal;
    this.bytesVal = bytesVal;
    this.textVal = textVal;
    this.arrayVal = arrayVal;
    this.mapVal = mapVal;
  }

  static uint(value: number): TeamCborValue {
    checkTeamUint(value, 0, MAX_SAFE_UINT);
    return new TeamCborValue('uint', value, null, '', null, null);
  }

  static bytes(value: Uint8Array): TeamCborValue {
    return new TeamCborValue('bytes', 0, value, '', null, null);
  }

  static text(value: string): TeamCborValue {
    return new TeamCborValue('text', 0, null, value, null, null);
  }

  static array(items: ReadonlyArray<TeamCborValue>): TeamCborValue {
    const copy: TeamCborValue[] = [];
    for (let i = 0; i < items.length; i++) {
      copy.push(items[i]);
    }
    return new TeamCborValue('array', 0, null, '', copy, null);
  }

  static map(entries: Map<number, TeamCborValue>): TeamCborValue {
    return new TeamCborValue('map', 0, null, '', null, entries);
  }

  static fields(values: ReadonlyArray<TeamCborValue | undefined>): TeamCborValue {
    const entries = new Map<number, TeamCborValue>();
    for (let i = 0; i < values.length; i++) {
      const item = values[i];
      if (item !== undefined) {
        entries.set(i, item);
      }
    }
    return TeamCborValue.map(entries);
  }

  asUint(min: number = 0, max: number = MAX_SAFE_UINT): number {
    teamCryptoCheck(this.kind === 'uint', 'invalid_format');
    return checkTeamUint(this.uintVal, min, max);
  }

  asBytes(expectedLength?: number): Uint8Array {
    teamCryptoCheck(this.kind === 'bytes' && this.bytesVal !== null, 'invalid_format');
    const data = this.bytesVal as Uint8Array;
    if (expectedLength !== undefined) {
      teamCryptoCheck(data.length === expectedLength, 'invalid_format');
    }
    return data;
  }

  asText(): string {
    teamCryptoCheck(this.kind === 'text', 'invalid_format');
    return this.textVal;
  }

  asArray(minLength: number = 0, maxLength: number = MAX_SAFE_UINT): TeamCborValue[] {
    teamCryptoCheck(this.kind === 'array' && this.arrayVal !== null, 'invalid_format');
    const items = this.arrayVal as TeamCborValue[];
    teamCryptoCheck(items.length >= minLength && items.length <= maxLength, 'invalid_format');
    return items;
  }

  asMap(
    requiredKeys?: ReadonlyArray<number>,
    optionalKeys?: ReadonlyArray<number>
  ): Map<number, TeamCborValue> {
    teamCryptoCheck(this.kind === 'map' && this.mapVal !== null, 'invalid_format');
    const entries = this.mapVal as Map<number, TeamCborValue>;
    if (requiredKeys !== undefined || optionalKeys !== undefined) {
      const allowed = new Set<number>();
      if (requiredKeys !== undefined) {
        for (let i = 0; i < requiredKeys.length; i++) {
          teamCryptoCheck(entries.has(requiredKeys[i]), 'invalid_format');
          allowed.add(requiredKeys[i]);
        }
      }
      if (optionalKeys !== undefined) {
        for (let i = 0; i < optionalKeys.length; i++) {
          allowed.add(optionalKeys[i]);
        }
      }
      entries.forEach((_value: TeamCborValue, key: number): void => {
        teamCryptoCheck(allowed.has(key), 'invalid_format');
      });
    }
    return entries;
  }
}

export function checkTeamUint(
  value: number,
  min: number = 0,
  max: number = MAX_SAFE_UINT
): number {
  teamCryptoCheck(
    Number.isSafeInteger(value) && value >= min && value <= max,
    'invalid_format'
  );
  return value;
}

export function checkTeamBytes(value: Uint8Array, expectedLength?: number): Uint8Array {
  if (expectedLength !== undefined) {
    teamCryptoCheck(value.length === expectedLength, 'invalid_format');
  }
  return value;
}

function isWellFormedUtf16(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) {
        return false;
      }
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return false;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function writeCborHeader(out: number[], majorType: number, value: number): void {
  checkTeamUint(value, 0, MAX_SAFE_UINT);
  const typePrefix = majorType << 5;
  if (value < 24) {
    out.push(typePrefix | value);
    return;
  }
  if (value <= 0xff) {
    out.push(typePrefix | 24, value);
    return;
  }
  if (value <= 0xffff) {
    out.push(typePrefix | 25, (value >>> 8) & 0xff, value & 0xff);
    return;
  }
  if (value <= 0xffffffff) {
    out.push(
      typePrefix | 26,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff
    );
    return;
  }
  const hi = Math.floor(value / 4294967296);
  const lo = value % 4294967296;
  out.push(
    typePrefix | 27,
    (hi >>> 24) & 0xff,
    (hi >>> 16) & 0xff,
    (hi >>> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >>> 16) & 0xff,
    (lo >>> 8) & 0xff,
    lo & 0xff
  );
}

function writeCborValue(
  out: number[],
  value: TeamCborValue,
  depth: number,
  allowText: boolean
): void {
  teamCryptoCheck(out.length < MAX_CBOR_BYTES, 'invalid_format');
  if (value.kind === 'uint') {
    writeCborHeader(out, 0, value.asUint());
    return;
  }
  if (value.kind === 'bytes') {
    const data = value.asBytes();
    writeCborHeader(out, 2, data.length);
    teamCryptoCheck(out.length + data.length <= MAX_CBOR_BYTES, 'invalid_format');
    for (let i = 0; i < data.length; i++) {
      out.push(data[i]);
    }
    return;
  }
  if (value.kind === 'text') {
    const text = value.asText();
    teamCryptoCheck(allowText && isWellFormedUtf16(text), 'invalid_format');
    const encoded = utf8Encode(text);
    writeCborHeader(out, 3, encoded.length);
    teamCryptoCheck(out.length + encoded.length <= MAX_CBOR_BYTES, 'invalid_format');
    for (let i = 0; i < encoded.length; i++) {
      out.push(encoded[i]);
    }
    return;
  }
  teamCryptoCheck(depth < MAX_CBOR_DEPTH, 'invalid_format');
  if (value.kind === 'array') {
    const items = value.asArray();
    writeCborHeader(out, 4, items.length);
    for (let i = 0; i < items.length; i++) {
      writeCborValue(out, items[i], depth + 1, allowText);
    }
    return;
  }
  const entries = value.asMap();
  teamCryptoCheck(entries.size <= MAX_CBOR_MAP_SIZE, 'invalid_format');
  const keys: number[] = [];
  entries.forEach((_item: TeamCborValue, key: number): void => {
    checkTeamUint(key, 0, MAX_CBOR_MAP_KEY);
    keys.push(key);
  });
  keys.sort((a: number, b: number): number => a - b);
  writeCborHeader(out, 5, keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    writeCborHeader(out, 0, key);
    const entry = entries.get(key);
    teamCryptoCheck(entry !== undefined, 'invalid_format');
    writeCborValue(out, entry as TeamCborValue, depth + 1, allowText);
  }
}

/**
 * Encodes a value using RFC 8949 section 4.2.1 core deterministic CBOR
 * under the team key protocol restricted subset.
 */
export function encodeTeamCbor(value: TeamCborValue, allowText: boolean = false): Uint8Array {
  const out: number[] = [];
  writeCborValue(out, value, 0, allowText);
  teamCryptoCheck(out.length <= MAX_CBOR_BYTES, 'invalid_format');
  const result = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) {
    result[i] = out[i];
  }
  return result;
}

class CborReader {
  private readonly raw: Uint8Array;
  private readonly allowText: boolean;
  pos: number = 0;

  constructor(raw: Uint8Array, allowText: boolean) {
    this.raw = raw;
    this.allowText = allowText;
  }

  private nextByte(): number {
    teamCryptoCheck(this.pos < this.raw.length, 'invalid_format');
    const b = this.raw[this.pos];
    this.pos += 1;
    return b;
  }

  private readArg(ai: number): number {
    teamCryptoCheck(ai <= 27, 'invalid_format');
    if (ai < 24) {
      return ai;
    }
    if (ai === 24) {
      return this.nextByte();
    }
    if (ai === 25) {
      const b0 = this.nextByte();
      const b1 = this.nextByte();
      return (b0 << 8) | b1;
    }
    if (ai === 26) {
      const b0 = this.nextByte();
      const b1 = this.nextByte();
      const b2 = this.nextByte();
      const b3 = this.nextByte();
      return ((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3;
    }
    const b0 = this.nextByte();
    const b1 = this.nextByte();
    const b2 = this.nextByte();
    const b3 = this.nextByte();
    const b4 = this.nextByte();
    const b5 = this.nextByte();
    const b6 = this.nextByte();
    const b7 = this.nextByte();
    // Reject integers > 2^53 - 1 before converting to JS number to avoid rounding.
    teamCryptoCheck(b0 === 0 && (b1 & 0xe0) === 0, 'invalid_format');
    const hi = (b1 << 16) + (b2 << 8) + b3;
    const lo = ((b4 << 24) >>> 0) + (b5 << 16) + (b6 << 8) + b7;
    return checkTeamUint(hi * 4294967296 + lo, 0, MAX_SAFE_UINT);
  }

  readValue(depth: number): TeamCborValue {
    const first = this.nextByte();
    const majorType = first >>> 5;
    const ai = first & 0x1f;
    const arg = this.readArg(ai);

    if (majorType === 0) {
      return TeamCborValue.uint(arg);
    }
    if (majorType === 2 || majorType === 3) {
      teamCryptoCheck(arg <= this.raw.length - this.pos, 'invalid_format');
      const slice = this.raw.slice(this.pos, this.pos + arg);
      this.pos += arg;
      if (majorType === 2) {
        return TeamCborValue.bytes(slice);
      }
      teamCryptoCheck(this.allowText, 'invalid_format');
      try {
        const decoded = utf8Decode(slice);
        return TeamCborValue.text(decoded);
      } catch {
        throw new TeamCryptoError('invalid_format');
      }
    }

    teamCryptoCheck(depth < MAX_CBOR_DEPTH, 'invalid_format');
    if (majorType === 4) {
      teamCryptoCheck(arg <= this.raw.length - this.pos, 'invalid_format');
      const items: TeamCborValue[] = [];
      for (let i = 0; i < arg; i++) {
        items.push(this.readValue(depth + 1));
      }
      return TeamCborValue.array(items);
    }
    teamCryptoCheck(majorType === 5 && arg <= MAX_CBOR_MAP_SIZE, 'invalid_format');
    const entries = new Map<number, TeamCborValue>();
    let lastKey = -1;
    for (let i = 0; i < arg; i++) {
      const keyByte = this.nextByte();
      // Map keys are restricted to canonical unsigned integers 0..23 (single byte 0x00..0x17).
      teamCryptoCheck(keyByte <= MAX_CBOR_MAP_KEY && keyByte > lastKey, 'invalid_format');
      entries.set(keyByte, this.readValue(depth + 1));
      lastKey = keyByte;
    }
    return TeamCborValue.map(entries);
  }
}

/**
 * Strictly decodes deterministic CBOR, then re-encodes and compares byte-for-byte
 * against the input. Rejects any non-canonical encoding or trailing bytes.
 */
export function decodeTeamCbor(raw: Uint8Array, allowText: boolean = false): TeamCborValue {
  teamCryptoCheck(raw.length > 0 && raw.length <= MAX_CBOR_BYTES, 'invalid_format');
  const reader = new CborReader(raw, allowText);
  const value = reader.readValue(0);
  teamCryptoCheck(reader.pos === raw.length, 'invalid_format');
  const canonical = encodeTeamCbor(value, allowText);
  teamCryptoCheck(bytesEqual(raw, canonical), 'invalid_format');
  return value;
}

export function compareUnsignedBytes(a: Uint8Array, b: Uint8Array): number {
  const limit = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < limit; i++) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }
  return a.length - b.length;
}
