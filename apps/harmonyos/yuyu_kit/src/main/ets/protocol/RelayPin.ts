// SPKI pinning for certificate-pinned relay nodes: extracting the SubjectPublicKeyInfo of a
// leaf X.509 certificate from its DER, checking it against a base64url SHA-256 pin, parsing a
// pinned node's origin into host, port and Host header, and the minimal HTTP/1.1 response head
// the pinned ping reads. Ported from Kettu for iOS RelayPin.swift; pure logic, no platform APIs.

import { concatBytes, decodeBase64Url, encodeBase64Url, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';

const PIN_LEN = 32;
const MAX_IP6 = 8;

/**
 * The base64url SHA-256 fingerprint of the certificate's SubjectPublicKeyInfo, or null when the
 * DER cannot be parsed. The certificate is trusted no further than this pin: an SPKI match alone
 * proves the server holds the key the signed region list promised.
 */
export async function certificatePin(der: Uint8Array): Promise<string | null> {
  const spki = subjectPublicKeyInfo(der);
  if (spki === null) {
    return null;
  }
  return encodeBase64Url(await currentCryptoPrimitives().sha256(spki));
}

/** Whether `pin` matches the certificate's SPKI fingerprint. */
export async function certificateMatchesPin(der: Uint8Array, pin: string): Promise<boolean> {
  const found = await certificatePin(der);
  return found !== null && found === pin;
}

interface DerElement {
  tag: number;
  content: number;
  end: number;
}

/** One DER element at `offset`: its tag, content start and end, or null past the bytes' end. */
function element(bytes: Uint8Array, offset: number): DerElement | null {
  if (offset + 2 > bytes.length) {
    return null;
  }
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let content = offset + 2;
  if ((length & 0x80) !== 0) {
    const count = length & 0x7f;
    if (count < 1 || count > 4 || content + count > bytes.length) {
      return null;
    }
    length = 0;
    for (let i = 0; i < count; i++) {
      length = length * 256 + bytes[content + i];
    }
    content += count;
  }
  const end = content + length;
  if (end > bytes.length) {
    return null;
  }
  return { tag, content, end };
}

/** The complete SubjectPublicKeyInfo TLV of the leaf certificate, with tag and length. */
export function subjectPublicKeyInfo(der: Uint8Array): Uint8Array | null {
  // Certificate ::= SEQUENCE { tbsCertificate SEQUENCE { [0] version OPTIONAL, serialNumber,
  // signature, issuer, validity, subject, subjectPublicKeyInfo, ... }, ... }
  const certificate = element(der, 0);
  if (certificate === null || certificate.tag !== 0x30) {
    return null;
  }
  const tbs = element(der, certificate.content);
  if (tbs === null || tbs.tag !== 0x30) {
    return null;
  }
  let offset = tbs.content;
  const first = element(der, offset);
  if (first !== null && first.tag === 0xa0) {
    offset = first.end;
  }
  for (let i = 0; i < 5; i++) {
    const skipped = element(der, offset);
    if (skipped === null || skipped.end > tbs.end) {
      return null;
    }
    offset = skipped.end;
  }
  const info = element(der, offset);
  if (info === null || info.tag !== 0x30 || info.end > tbs.end) {
    return null;
  }
  return der.slice(offset, info.end);
}

export interface PinnedTarget {
  host: string;
  port: number;
  /** The Host header value, with the port unless it is 443. */
  hostHeader: string;
}

/** Whether `host` is a literal IPv4 or IPv6 address. */
export function literalAddress(host: string): boolean {
  const trimmed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(trimmed)) {
    return true;
  }
  const parts = trimmed.split(':');
  return parts.length >= 3 && parts.length <= MAX_IP6 && trimmed.includes(':');
}

/**
 * The address of a pinned HTTPS relay. An owner-hosted relay may also use a DNS name.
 */
export function pinnedTarget(origin: string): PinnedTarget | null {
  const match = /^https:\/\/(\[[0-9a-fA-F:]+\]|[^/:]+)(?::(\d+))?$/.exec(origin);
  if (match === null) {
    return null;
  }
  const rawHost = match[1];
  const port = match[2] === undefined ? 443 : parseInt(match[2], 10);
  if (port < 1 || port > 65535) {
    return null;
  }
  const trimmed = rawHost.startsWith('[') ? rawHost.slice(1, -1) : rawHost;
  if (!literalAddress(trimmed) && (!/^[a-zA-Z0-9.-]+$/.test(trimmed) || /^[\d.]+$/.test(trimmed))) {
    return null;
  }
  const formatted = trimmed.includes(':') ? `[${trimmed}]` : trimmed;
  const hostHeader = port === 443 ? formatted : `${formatted}:${port}`;
  return { host: trimmed, port, hostHeader };
}

export interface PinnedHttpHead {
  status: number;
  bodyLength: number;
  /** Where the body starts within the read bytes. */
  bodyStart: number;
}

/**
 * The response head of a minimal HTTP/1.1 answer: status line, content length of the body to
 * consume, and the body's offset. 204, 304 and 1xx carry no body by definition. Null while the
 * head is incomplete or malformed.
 */
export function parsePinnedHttpHead(bytes: Uint8Array): PinnedHttpHead | null {
  let end = -1;
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a && bytes[i + 2] === 0x0d && bytes[i + 3] === 0x0a) {
      end = i;
      break;
    }
  }
  if (end < 0) {
    return null;
  }
  let text = '';
  for (let i = 0; i < end; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  const lines = text.split('\r\n');
  const statusLine = lines[0];
  const parts = statusLine.split(' ').filter((part) => part.length > 0);
  if (parts.length < 2 || !parts[0].startsWith('HTTP/1.')) {
    return null;
  }
  const status = parseInt(parts[1], 10);
  if (!Number.isSafeInteger(status) || status < 100 || status > 599) {
    return null;
  }
  let bodyLength = 0;
  if (status !== 204 && status !== 304 && !(status >= 100 && status < 200)) {
    for (let i = 1; i < lines.length; i++) {
      const colon = lines[i].indexOf(':');
      if (colon < 0) {
        continue;
      }
      if (lines[i].slice(0, colon).trim().toLowerCase() !== 'content-length') {
        continue;
      }
      const parsed = parseInt(lines[i].slice(colon + 1).trim(), 10);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return null;
      }
      bodyLength = parsed;
    }
  }
  return { status, bodyLength, bodyStart: end + 4 };
}

/** RFC 6455 requires the server to acknowledge the challenge and upgrade. */
export function isWebSocketUpgrade(header: Uint8Array, accept: string): boolean {
  let upgrade = false;
  let connection = false;
  let acceptance: string | null = null;
  for (const line of utf8Decode(header).split('\r\n').slice(1)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'upgrade') upgrade = value.toLowerCase() === 'websocket';
    if (name === 'connection') connection = value.toLowerCase().split(',').some((v) => v.trim() === 'upgrade');
    if (name === 'sec-websocket-accept') {
      if (acceptance !== null) return false;
      acceptance = value;
    }
  }
  return connection && upgrade && acceptance === accept;
}

/** Whether a pin string is a valid base64url SHA-256 fingerprint, as the list carries them. */
export function isValidPin(pin: string): boolean {
  const raw = decodeBase64Url(pin);
  return raw !== null && raw.length === PIN_LEN;
}

export interface PinnedHttpResponseHead {
  status: number;
  contentLength: number | null;
  chunked: boolean;
  headers: Record<string, string>;
  bodyStart: number;
}

/**
 * Parses an HTTP/1.1 response head for pinned HTTPS GET requests, preserving lowercase
 * headers, Content-Length, and Transfer-Encoding: chunked metadata.
 */
export function parsePinnedHttpResponseHead(bytes: Uint8Array): PinnedHttpResponseHead | null {
  let end = -1;
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a && bytes[i + 2] === 0x0d && bytes[i + 3] === 0x0a) {
      end = i;
      break;
    }
  }
  if (end < 0) {
    return null;
  }
  let text = '';
  for (let i = 0; i < end; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  const lines = text.split('\r\n');
  const statusLine = lines[0];
  const parts = statusLine.split(' ').filter((part) => part.length > 0);
  if (parts.length < 2 || !parts[0].startsWith('HTTP/1.')) {
    return null;
  }
  const status = parseInt(parts[1], 10);
  if (!Number.isSafeInteger(status) || status < 100 || status > 599) {
    return null;
  }
  const headers: Record<string, string> = {};
  let contentLength: number | null = null;
  let chunked = false;
  const noBody = status === 204 || status === 304 || (status >= 100 && status < 200);
  if (noBody) {
    contentLength = 0;
  }
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(':');
    if (colon < 0) {
      continue;
    }
    const name = lines[i].slice(0, colon).trim().toLowerCase();
    const value = lines[i].slice(colon + 1).trim();
    if (name.length === 0) {
      continue;
    }
    headers[name] = value;
    if (!noBody && name === 'content-length') {
      const parsed = parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || !/^\d+$/.test(value)) {
        return null;
      }
      contentLength = parsed;
    } else if (!noBody && name === 'transfer-encoding') {
      const tokens = value.toLowerCase().split(',').map((token) => token.trim());
      if (tokens.includes('chunked')) {
        chunked = true;
      }
    }
  }
  return { status, contentLength: chunked ? null : contentLength, chunked, headers, bodyStart: end + 4 };
}

/**
 * Decodes an HTTP/1.1 chunked body up to `maxBytes`. Returns null while the final
 * terminating chunk is not yet buffered; throws on malformed framing or size limit breach.
 */
export function decodeChunkedBody(bytes: Uint8Array, maxBytes: number): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  for (;;) {
    let lineEnd = -1;
    for (let i = offset; i + 1 < bytes.length; i++) {
      if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
        lineEnd = i;
        break;
      }
    }
    if (lineEnd < 0) {
      return null;
    }
    let sizeLine = '';
    for (let i = offset; i < lineEnd; i++) {
      sizeLine += String.fromCharCode(bytes[i]);
    }
    const semi = sizeLine.indexOf(';');
    const hex = (semi >= 0 ? sizeLine.slice(0, semi) : sizeLine).trim();
    if (!/^[0-9a-fA-F]{1,8}$/.test(hex)) {
      throw new Error('invalid chunk size');
    }
    const size = parseInt(hex, 16);
    if (size === 0) {
      const trailerStart = lineEnd + 2;
      if (trailerStart + 2 <= bytes.length && bytes[trailerStart] === 0x0d && bytes[trailerStart + 1] === 0x0a) {
        return concatBytes(chunks);
      }
      for (let i = trailerStart; i + 3 < bytes.length; i++) {
        if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a && bytes[i + 2] === 0x0d && bytes[i + 3] === 0x0a) {
          return concatBytes(chunks);
        }
      }
      return null;
    }
    if (total + size > maxBytes) {
      throw new Error('pinned relay answer too large');
    }
    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + size;
    if (dataEnd + 2 > bytes.length) {
      return null;
    }
    if (bytes[dataEnd] !== 0x0d || bytes[dataEnd + 1] !== 0x0a) {
      throw new Error('invalid chunk terminator');
    }
    chunks.push(bytes.slice(dataStart, dataEnd));
    total += size;
    offset = dataEnd + 2;
  }
}

const MAX_ANSWER_HEAD_BYTES = 16 * 1024;
const MAX_CHUNK_LINE_LENGTH = 16 * 1024;

/** An HTTP/1.1 answer as a socket hands it over, in any number of pieces. */
export class PinnedAnswerReader {
  private readonly maxBodyBytes: number;
  private head: PinnedHttpResponseHead | null = null;
  private opening: Uint8Array = new Uint8Array(0);
  private pieces: Uint8Array[] = [];
  private size: number = 0;
  /** Where a chunked body stands: at the size of a chunk, in its data, behind that, or after the last one. */
  private stage: 'size' | 'data' | 'behind' | 'trailer' = 'size';
  private line: string = '';
  private chunkLeft: number = 0;

  constructor(maxBodyBytes: number) {
    this.maxBodyBytes = maxBodyBytes;
  }

  /** Whether the answer is whole with this piece. Throws when it is none, or longer than allowed. */
  take(piece: Uint8Array): boolean {
    if (this.head !== null) {
      return this.takeBody(this.head, piece);
    }
    this.opening = concatBytes([this.opening, piece]);
    // A head can only have ended where a line did.
    this.head = piece.includes(0x0a) ? parsePinnedHttpResponseHead(this.opening) : null;
    if ((this.head !== null ? this.head.bodyStart : this.opening.length) > MAX_ANSWER_HEAD_BYTES) {
      throw new Error('pinned answer unreadable');
    }
    if (this.head === null) {
      return false;
    }
    if (this.head.contentLength !== null && this.head.contentLength > this.maxBodyBytes) {
      throw new Error('pinned answer too large');
    }
    const rest = this.opening.subarray(this.head.bodyStart);
    this.opening = new Uint8Array(0);
    return this.takeBody(this.head, rest);
  }

  /** The other side sends no more. Throws when that cut the answer short. */
  end(): void {
    if (this.head === null || this.head.chunked || this.head.contentLength !== null) {
      throw new Error('pinned answer closed early');
    }
  }

  status(): number {
    return this.head !== null ? this.head.status : 0;
  }

  headers(): Record<string, string> {
    return this.head !== null ? this.head.headers : {};
  }

  body(): string {
    return utf8Decode(concatBytes(this.pieces));
  }

  private takeBody(head: PinnedHttpResponseHead, piece: Uint8Array): boolean {
    if (head.chunked) {
      return this.takeChunks(piece);
    }
    if (head.contentLength === null) {
      this.keep(piece);
      return false;
    }
    this.keep(piece.subarray(0, head.contentLength - this.size));
    return this.size === head.contentLength;
  }

  private takeChunks(piece: Uint8Array): boolean {
    let at = 0;
    while (at < piece.length) {
      if (this.stage === 'data') {
        const data = piece.subarray(at, at + this.chunkLeft);
        this.keep(data);
        this.chunkLeft -= data.length;
        at += data.length;
        if (this.chunkLeft === 0) {
          this.stage = 'behind';
        }
        continue;
      }
      const code = piece[at++];
      if (code !== 0x0a) {
        this.line += String.fromCharCode(code);
        if (this.line.length > (this.stage === 'behind' ? 1 : MAX_CHUNK_LINE_LENGTH)) {
          throw new Error('invalid chunk line');
        }
        continue;
      }
      if (!this.line.endsWith('\r')) {
        throw new Error('invalid chunk line');
      }
      const line = this.line.slice(0, this.line.length - 1);
      this.line = '';
      if (this.stage === 'behind') {
        this.stage = 'size';
      } else if (this.stage === 'size') {
        this.startChunk(line);
      } else if (line.length === 0) {
        return true;
      }
    }
    return false;
  }

  private startChunk(line: string): void {
    const hex = line.split(';')[0].trim();
    if (!/^[0-9a-fA-F]{1,8}$/.test(hex)) {
      throw new Error('invalid chunk size');
    }
    this.chunkLeft = parseInt(hex, 16);
    if (this.size + this.chunkLeft > this.maxBodyBytes) {
      throw new Error('pinned answer too large');
    }
    this.stage = this.chunkLeft === 0 ? 'trailer' : 'data';
  }

  private keep(data: Uint8Array): void {
    this.size += data.length;
    if (this.size > this.maxBodyBytes) {
      throw new Error('pinned answer too large');
    }
    this.pieces.push(data);
  }
}

/** Builds a minimal HTTP/1.1 GET request for a pinned HTTPS socket, rejecting header injection. */
export function buildPinnedGetRequest(
  target: PinnedTarget,
  path: string,
  headers?: Record<string, string>
): Uint8Array {
  return buildPinnedHttpRequest(target, 'GET', path, headers);
}

/** Builds a minimal HTTP/1.1 request (GET/POST/PATCH/DELETE) for a pinned HTTPS socket, rejecting header injection. */
export function buildPinnedHttpRequest(
  target: PinnedTarget,
  method: string,
  path: string,
  headers?: Record<string, string>,
  body?: Uint8Array
): Uint8Array {
  const upperMethod = method.toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'POST' && upperMethod !== 'PATCH' && upperMethod !== 'DELETE') {
    throw new Error('invalid pinned request method');
  }
  if (!path.startsWith('/') || /[\r\n\s]/.test(path)) {
    throw new Error('invalid pinned request path');
  }
  const payload = body !== undefined ? body : new Uint8Array(0);
  const lines: string[] = [
    `${upperMethod} ${path} HTTP/1.1`,
    `Host: ${target.hostHeader}`,
    'Connection: close',
  ];
  if (headers !== undefined) {
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      const name = keys[i];
      const value = headers[name];
      const lower = name.toLowerCase();
      if (lower === 'host' || lower === 'connection' || lower === 'content-length') {
        continue;
      }
      if (!/^[A-Za-z0-9-]+$/.test(name) || /[\r\n]/.test(value)) {
        throw new Error('invalid pinned request header');
      }
      lines.push(`${name}: ${value}`);
    }
  }
  if (upperMethod === 'POST' || payload.length > 0) {
    lines.push(`Content-Length: ${payload.length}`);
  }
  const headBytes = utf8Encode(lines.join('\r\n') + '\r\n\r\n');
  return payload.length > 0 ? concatBytes([headBytes, payload]) : headBytes;
}
