// Pairing codes (v1 direct, v2 relay, v3 pinned relay, v4 dual relay, v5 multi-relay), link parsing, and 6-digit link verification codes.

import {
  concatBytes,
  decodeBase64Url,
  encodeBase32,
  encodeBase64Url,
  utf8Encode,
} from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { AccountTransport } from './AccountClient';
import type { DirectAddress, OwnRelayEndpoint, RelayGroup, RelayPolicy } from './ProtocolTypes';
import { relayIdBytes, relayOrigin } from './Relay';
import { YUYU_PAIRING_URL } from '../yuyu/YuyuBrand';

export const DIRECT_PAIRING_VERSION = 1;
export const PAIRING_VERSION = 2;
export const PINNED_PAIRING_VERSION = 3;
export const DUAL_RELAY_PAIRING_VERSION = 4;
export const MULTI_RELAY_PAIRING_VERSION = 5;
export const PAIRING_URL = YUYU_PAIRING_URL;
export const SHORT_PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const SHORT_PAIRING_LENGTH = 8;
export const BROWSER_PAIRING_PATH = '/pair';
export const PAIRING_SECRET_BYTES = 32;
export const MAX_PAIRING_ADDRESSES = 16;
export const MAX_PAIRING_RELAYS = 4;
export const MAX_PAIRING_OWN_RELAYS = 4;
export const MAX_PAIRING_ORDER = 8;

const V5_FLAG_PRIORITY = 0x01;
const V5_FLAG_OFFICIAL = 0x02;
const V5_FLAG_COMMUNITY = 0x04;
const V5_SLOT_OFFICIAL = 0x00;
const V5_SLOT_COMMUNITY = 0x01;
const V5_SLOT_OWN_BASE = 0x10;

const KEY_BYTES = 32;
const HEADER_BYTES = 1 + KEY_BYTES + PAIRING_SECRET_BYTES;
const RELAY_ID_BYTES = 16;
const PIN_BYTES = 32;
const MAX_HOST_BYTES = 253;
const MAX_RELAY_BYTES = 255;
const HOST_CHARS_RE = /^[A-Za-z0-9.:_-]+$/;

export const PAIRING_CODE_CONTEXT: Uint8Array = utf8Encode('kettu-link-pair-code/1');

export interface PairingRelay {
  id: string;
  urls: string[];
  pin?: string;
  own?: OwnRelayEndpoint;
  /** From version 5: up to 4 enabled self-hosted own relays in host priority order. */
  owns?: OwnRelayEndpoint[];
  /** From version 5: cloud relay groups actively served by the host. */
  groups?: RelayGroup[];
  /** From version 5: host routing policy (mode and priority slot order). */
  policy?: RelayPolicy;
}

interface EncodedOwnRelay {
  url: string;
  encodedUrl: Uint8Array;
  pin: Uint8Array | null;
}

export interface PairingPayload {
  version: number;
  hostKey: Uint8Array;
  secret: Uint8Array;
  addresses: DirectAddress[];
  relay?: PairingRelay;
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function asciiDecode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function pairingOwnsOf(relay: PairingRelay): OwnRelayEndpoint[] {
  const out: OwnRelayEndpoint[] = [];
  const add = (entry: OwnRelayEndpoint | undefined): void => {
    if (entry === undefined || out.length >= MAX_PAIRING_OWN_RELAYS) {
      return;
    }
    for (let i = 0; i < out.length; i++) {
      if (out[i].url === entry.url) {
        return;
      }
    }
    out.push(entry);
  };
  if (relay.owns !== undefined) {
    for (let i = 0; i < relay.owns.length; i++) {
      add(relay.owns[i]);
    }
  }
  add(relay.own);
  return out;
}

function needsMultiRelayVersion(relay: PairingRelay): boolean {
  const owns = pairingOwnsOf(relay);
  if (owns.length >= 2) {
    return true;
  }
  if (relay.policy !== undefined) {
    return true;
  }
  if (relay.groups !== undefined) {
    return true;
  }
  return false;
}

function isDualRelayPairing(relay: PairingRelay): boolean {
  const own = relay.own ?? (relay.owns !== undefined && relay.owns.length > 0 ? relay.owns[0] : undefined);
  if (own === undefined) {
    return false;
  }
  const count = Math.min(relay.urls.length, MAX_PAIRING_RELAYS);
  return count === 0 || count > 1 || relay.urls[0] !== own.url;
}

function encodeRelayOriginBytes(url: string): Uint8Array {
  if (relayOrigin(url) !== url) {
    throw new RangeError(`"${url}" is not a valid relay origin`);
  }
  const bytes = utf8Encode(url);
  if (bytes.length === 0 || bytes.length > MAX_RELAY_BYTES) {
    throw new RangeError(`"${url}" exceeds maximum relay URL length`);
  }
  return bytes;
}

function encodeRelaySection(relay: PairingRelay, multi: boolean, dual: boolean): Uint8Array {
  const id = relayIdBytes(relay.id);
  if (id === null) {
    throw new RangeError(`"${relay.id}" is not a valid relay id`);
  }
  const encodedUrls: Uint8Array[] = [];
  const limit = Math.min(relay.urls.length, MAX_PAIRING_RELAYS);
  let urlBytesTotal = 0;
  for (let i = 0; i < limit; i++) {
    const bytes = encodeRelayOriginBytes(relay.urls[i]);
    encodedUrls.push(bytes);
    urlBytesTotal += 1 + bytes.length;
  }

  if (multi) {
    const rawOwns = pairingOwnsOf(relay);
    const owns: EncodedOwnRelay[] = [];
    let ownsBytesTotal = 0;
    for (let i = 0; i < rawOwns.length; i++) {
      const entry = rawOwns[i];
      const encodedUrl = encodeRelayOriginBytes(entry.url);
      const decodedPin = entry.pin !== undefined ? decodeBase64Url(entry.pin) : null;
      if (entry.pin !== undefined && (decodedPin === null || decodedPin.length !== PIN_BYTES)) {
        throw new RangeError('A certificate pin must be 32 bytes');
      }
      if (decodedPin !== null && !entry.url.startsWith('https:')) {
        throw new RangeError('Only an https relay may be certificate-pinned');
      }
      owns.push({ url: entry.url, encodedUrl, pin: decodedPin });
      ownsBytesTotal += 1 + encodedUrl.length + 1 + (decodedPin !== null ? PIN_BYTES : 0);
    }

    const groups: RelayGroup[] = relay.groups !== undefined
      ? relay.groups
      : (encodedUrls.length > 0 ? ['community'] : []);
    let flags = 0;
    const mode = relay.policy !== undefined ? relay.policy.mode : 'priority';
    if (mode === 'priority') {
      flags |= V5_FLAG_PRIORITY;
    }
    if (groups.includes('official')) {
      flags |= V5_FLAG_OFFICIAL;
    }
    if (groups.includes('community')) {
      flags |= V5_FLAG_COMMUNITY;
    }

    const orderTokens: number[] = [];
    const policyOrder = relay.policy !== undefined ? relay.policy.order : [];
    for (let i = 0; i < policyOrder.length && orderTokens.length < MAX_PAIRING_ORDER; i++) {
      const slot = policyOrder[i];
      let token = -1;
      if (slot === 'official') {
        token = V5_SLOT_OFFICIAL;
      } else if (slot === 'community') {
        token = V5_SLOT_COMMUNITY;
      } else if (slot.startsWith('own:')) {
        const origin = slot.slice('own:'.length);
        for (let j = 0; j < owns.length; j++) {
          if (owns[j].url === origin) {
            token = V5_SLOT_OWN_BASE + j;
            break;
          }
        }
      }
      if (token >= 0 && !orderTokens.includes(token)) {
        orderTokens.push(token);
      }
    }

    const totalLen =
      RELAY_ID_BYTES +
      1 + // flags
      1 + // officialCount
      urlBytesTotal +
      1 + // ownCount
      ownsBytesTotal +
      1 + // orderCount
      orderTokens.length;

    const out = new Uint8Array(totalLen);
    out.set(id, 0);
    let offset = RELAY_ID_BYTES;
    out[offset++] = flags;
    out[offset++] = encodedUrls.length;
    for (let i = 0; i < encodedUrls.length; i++) {
      const u = encodedUrls[i];
      out[offset] = u.length;
      out.set(u, offset + 1);
      offset += 1 + u.length;
    }
    out[offset++] = owns.length;
    for (let i = 0; i < owns.length; i++) {
      const entry = owns[i];
      out[offset] = entry.encodedUrl.length;
      out.set(entry.encodedUrl, offset + 1);
      offset += 1 + entry.encodedUrl.length;
      out[offset++] = entry.pin !== null ? 1 : 0;
      if (entry.pin !== null) {
        out.set(entry.pin, offset);
        offset += PIN_BYTES;
      }
    }
    out[offset++] = orderTokens.length;
    for (let i = 0; i < orderTokens.length; i++) {
      out[offset++] = orderTokens[i];
    }
    return out;
  }

  if (dual) {
    if (relay.pin !== undefined) {
      throw new RangeError('Dual-relay pairing codes carry pins on relay.own');
    }
    const own = (relay.own ?? (relay.owns !== undefined ? relay.owns[0] : undefined)) as OwnRelayEndpoint;
    const ownUrl = own.url;
    const ownUrlBytes = encodeRelayOriginBytes(ownUrl);
    const ownPin = own.pin !== undefined ? decodeBase64Url(own.pin) : null;
    if (own.pin !== undefined && (ownPin === null || ownPin.length !== PIN_BYTES)) {
      throw new RangeError('A certificate pin must be 32 bytes');
    }
    if (ownPin !== null && !ownUrl.startsWith('https:')) {
      throw new RangeError('Only an https relay may be certificate-pinned');
    }
    const total =
      RELAY_ID_BYTES +
      1 +
      urlBytesTotal +
      1 +
      ownUrlBytes.length +
      1 +
      (ownPin !== null ? ownPin.length : 0);
    const out = new Uint8Array(total);
    out.set(id, 0);
    out[RELAY_ID_BYTES] = encodedUrls.length;
    let offset = RELAY_ID_BYTES + 1;
    for (let i = 0; i < encodedUrls.length; i++) {
      const u = encodedUrls[i];
      out[offset] = u.length;
      out.set(u, offset + 1);
      offset += 1 + u.length;
    }
    out[offset] = ownUrlBytes.length;
    out.set(ownUrlBytes, offset + 1);
    offset += 1 + ownUrlBytes.length;
    out[offset] = ownPin !== null ? 1 : 0;
    offset += 1;
    if (ownPin !== null) {
      out.set(ownPin, offset);
    }
    return out;
  }

  const effectivePin = relay.pin ?? relay.own?.pin ?? (relay.owns !== undefined && relay.owns.length > 0 ? relay.owns[0].pin : undefined);
  const pin = effectivePin !== undefined ? decodeBase64Url(effectivePin) : null;
  if (effectivePin !== undefined && (pin === null || pin.length !== PIN_BYTES)) {
    throw new RangeError('A certificate pin must be 32 bytes');
  }
  if (pin !== null && (relay.urls.length === 0 || !relay.urls[0].startsWith('https:'))) {
    throw new RangeError('Only an https relay may be certificate-pinned');
  }
  const out = new Uint8Array(RELAY_ID_BYTES + 1 + urlBytesTotal + (pin !== null ? pin.length : 0));
  out.set(id, 0);
  out[RELAY_ID_BYTES] = encodedUrls.length;
  let offset = RELAY_ID_BYTES + 1;
  for (let i = 0; i < encodedUrls.length; i++) {
    const u = encodedUrls[i];
    out[offset] = u.length;
    out.set(u, offset + 1);
    offset += 1 + u.length;
  }
  if (pin !== null) {
    out.set(pin, offset);
  }
  return out;
}

export function encodePairing(payload: PairingPayload): string {
  if (payload.hostKey.length !== KEY_BYTES || payload.secret.length !== PAIRING_SECRET_BYTES) {
    throw new RangeError('A pairing code requires a 32-byte host key and a 32-byte secret');
  }
  const multi = payload.relay !== undefined ? needsMultiRelayVersion(payload.relay) : false;
  const dual = !multi && payload.relay !== undefined ? isDualRelayPairing(payload.relay) : false;
  const relaySection = payload.relay !== undefined ? encodeRelaySection(payload.relay, multi, dual) : null;
  const addrCount = Math.min(payload.addresses.length, MAX_PAIRING_ADDRESSES);
  const encodedHosts: Uint8Array[] = [];
  let addrBytesTotal = 0;
  for (let i = 0; i < addrCount; i++) {
    const addr = payload.addresses[i];
    const encoded = utf8Encode(addr.host);
    if (encoded.length === 0 || encoded.length > MAX_HOST_BYTES || !HOST_CHARS_RE.test(addr.host)) {
      throw new RangeError(`"${addr.host}" is not a valid direct host`);
    }
    if (!isValidPort(addr.port)) {
      throw new RangeError(`${addr.port} is not a valid TCP port`);
    }
    encodedHosts.push(encoded);
    addrBytesTotal += 3 + encoded.length;
  }

  const totalLength = HEADER_BYTES + (relaySection !== null ? relaySection.length : 0) + addrBytesTotal;
  const bytes = new Uint8Array(totalLength);
  const effectivePin = payload.relay !== undefined
    ? (payload.relay.pin ?? payload.relay.own?.pin ?? (payload.relay.owns !== undefined && payload.relay.owns.length > 0 ? payload.relay.owns[0].pin : undefined))
    : undefined;
  bytes[0] =
    relaySection === null
      ? DIRECT_PAIRING_VERSION
      : multi
        ? MULTI_RELAY_PAIRING_VERSION
        : dual
          ? DUAL_RELAY_PAIRING_VERSION
          : effectivePin !== undefined
            ? PINNED_PAIRING_VERSION
            : PAIRING_VERSION;
  bytes.set(payload.hostKey, 1);
  bytes.set(payload.secret, 1 + KEY_BYTES);

  let offset = HEADER_BYTES;
  if (relaySection !== null) {
    bytes.set(relaySection, offset);
    offset += relaySection.length;
  }
  for (let i = 0; i < addrCount; i++) {
    const hostBytes = encodedHosts[i];
    const port = payload.addresses[i].port;
    bytes[offset] = hostBytes.length;
    bytes.set(hostBytes, offset + 1);
    offset += 1 + hostBytes.length;
    bytes[offset] = (port >>> 8) & 0xff;
    bytes[offset + 1] = port & 0xff;
    offset += 2;
  }
  return encodeBase64Url(bytes);
}

export function decodePairing(text: string): PairingPayload | null {
  const bytes = decodeBase64Url(text);
  if (bytes === null || bytes.length < HEADER_BYTES) {
    return null;
  }
  const version = bytes[0];
  if (
    version !== DIRECT_PAIRING_VERSION &&
    version !== PAIRING_VERSION &&
    version !== PINNED_PAIRING_VERSION &&
    version !== DUAL_RELAY_PAIRING_VERSION &&
    version !== MULTI_RELAY_PAIRING_VERSION
  ) {
    return null;
  }

  let offset = HEADER_BYTES;
  let relay: PairingRelay | undefined = undefined;
  if (version === MULTI_RELAY_PAIRING_VERSION) {
    if (offset + RELAY_ID_BYTES + 2 > bytes.length) {
      return null;
    }
    const id = encodeBase32(bytes.subarray(offset, offset + RELAY_ID_BYTES));
    offset += RELAY_ID_BYTES;
    const flags = bytes[offset++];
    if ((flags & ~(V5_FLAG_PRIORITY | V5_FLAG_OFFICIAL | V5_FLAG_COMMUNITY)) !== 0) {
      return null;
    }
    const officialCount = bytes[offset++];
    if (officialCount > MAX_PAIRING_RELAYS) {
      return null;
    }
    const urls: string[] = [];
    for (let i = 0; i < officialCount; i++) {
      if (offset >= bytes.length) {
        return null;
      }
      const len = bytes[offset];
      if (len === 0 || offset + 1 + len > bytes.length) {
        return null;
      }
      const url = asciiDecode(bytes.subarray(offset + 1, offset + 1 + len));
      offset += 1 + len;
      if (relayOrigin(url) !== url) {
        return null;
      }
      urls.push(url);
    }
    if (offset >= bytes.length) {
      return null;
    }
    const ownCount = bytes[offset++];
    if (ownCount > MAX_PAIRING_OWN_RELAYS) {
      return null;
    }
    const owns: OwnRelayEndpoint[] = [];
    for (let i = 0; i < ownCount; i++) {
      if (offset >= bytes.length) {
        return null;
      }
      const ownLen = bytes[offset];
      if (ownLen === 0 || offset + 1 + ownLen + 1 > bytes.length) {
        return null;
      }
      const ownUrl = asciiDecode(bytes.subarray(offset + 1, offset + 1 + ownLen));
      offset += 1 + ownLen;
      if (relayOrigin(ownUrl) !== ownUrl) {
        return null;
      }
      const hasPin = bytes[offset++];
      if (hasPin !== 0 && hasPin !== 1) {
        return null;
      }
      const entry: OwnRelayEndpoint = { url: ownUrl };
      if (hasPin === 1) {
        if (offset + PIN_BYTES > bytes.length || !ownUrl.startsWith('https:')) {
          return null;
        }
        entry.pin = encodeBase64Url(bytes.subarray(offset, offset + PIN_BYTES));
        offset += PIN_BYTES;
      }
      owns.push(entry);
    }
    if (offset >= bytes.length) {
      return null;
    }
    const orderCount = bytes[offset++];
    if (orderCount > MAX_PAIRING_ORDER || offset + orderCount > bytes.length) {
      return null;
    }
    const order: string[] = [];
    for (let i = 0; i < orderCount; i++) {
      const token = bytes[offset++];
      let slot: string | null = null;
      if (token === V5_SLOT_OFFICIAL) {
        slot = 'official';
      } else if (token === V5_SLOT_COMMUNITY) {
        slot = 'community';
      } else if (token >= V5_SLOT_OWN_BASE && token < V5_SLOT_OWN_BASE + ownCount) {
        slot = `own:${owns[token - V5_SLOT_OWN_BASE].url}`;
      }
      if (slot === null || order.includes(slot)) {
        return null;
      }
      order.push(slot);
    }
    const groups: RelayGroup[] = [];
    if ((flags & V5_FLAG_OFFICIAL) !== 0) {
      groups.push('official');
    }
    if ((flags & V5_FLAG_COMMUNITY) !== 0) {
      groups.push('community');
    }
    const policy: RelayPolicy = {
      mode: (flags & V5_FLAG_PRIORITY) !== 0 ? 'priority' : 'auto',
      order,
    };
    relay = { id, urls, groups, policy };
    if (owns.length > 0) {
      relay.own = owns[0];
      relay.owns = owns;
    }
  } else if (version !== DIRECT_PAIRING_VERSION) {
    if (offset + RELAY_ID_BYTES + 1 > bytes.length) {
      return null;
    }
    const id = encodeBase32(bytes.subarray(offset, offset + RELAY_ID_BYTES));
    offset += RELAY_ID_BYTES;
    const count = bytes[offset];
    offset += 1;
    if (count > MAX_PAIRING_RELAYS) {
      return null;
    }
    const urls: string[] = [];
    for (let i = 0; i < count; i++) {
      if (offset >= bytes.length) {
        return null;
      }
      const len = bytes[offset];
      if (len === 0 || offset + 1 + len > bytes.length) {
        return null;
      }
      const url = asciiDecode(bytes.subarray(offset + 1, offset + 1 + len));
      offset += 1 + len;
      if (relayOrigin(url) !== url) {
        return null;
      }
      urls.push(url);
    }
    relay = { id, urls };
    if (version === PINNED_PAIRING_VERSION) {
      if (offset + PIN_BYTES > bytes.length || urls.length === 0 || !urls[0].startsWith('https:')) {
        return null;
      }
      relay.pin = encodeBase64Url(bytes.subarray(offset, offset + PIN_BYTES));
      offset += PIN_BYTES;
    } else if (version === DUAL_RELAY_PAIRING_VERSION) {
      if (offset >= bytes.length) {
        return null;
      }
      const ownLen = bytes[offset];
      if (ownLen === 0 || offset + 1 + ownLen > bytes.length) {
        return null;
      }
      const ownUrl = asciiDecode(bytes.subarray(offset + 1, offset + 1 + ownLen));
      offset += 1 + ownLen;
      if (relayOrigin(ownUrl) !== ownUrl) {
        return null;
      }
      if (offset >= bytes.length) {
        return null;
      }
      const hasOwnPin = bytes[offset];
      offset += 1;
      if (hasOwnPin !== 0 && hasOwnPin !== 1) {
        return null;
      }
      const own: OwnRelayEndpoint = { url: ownUrl };
      if (hasOwnPin === 1) {
        if (offset + PIN_BYTES > bytes.length || !ownUrl.startsWith('https:')) {
          return null;
        }
        own.pin = encodeBase64Url(bytes.subarray(offset, offset + PIN_BYTES));
        offset += PIN_BYTES;
      }
      relay.own = own;
    }
  }

  const addresses: DirectAddress[] = [];
  while (offset < bytes.length) {
    const len = bytes[offset];
    if (len === 0 || offset + 1 + len + 2 > bytes.length) {
      return null;
    }
    const host = asciiDecode(bytes.subarray(offset + 1, offset + 1 + len));
    offset += 1 + len;
    const port = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (!HOST_CHARS_RE.test(host) || !isValidPort(port)) {
      return null;
    }
    if (addresses.length === MAX_PAIRING_ADDRESSES) {
      return null;
    }
    addresses.push({ host, port });
  }

  const result: PairingPayload = {
    version,
    hostKey: bytes.slice(1, 1 + KEY_BYTES),
    secret: bytes.slice(1 + KEY_BYTES, HEADER_BYTES),
    addresses,
  };
  if (relay !== undefined) {
    result.relay = relay;
  }
  return result;
}

export function pairingLink(payload: PairingPayload): string {
  return `${PAIRING_URL}#${encodePairing(payload)}`;
}

export function parsePairingLink(link: string): PairingPayload | null {
  const trimmed = link.trim();
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex < 0) {
    return null;
  }
  const base = trimmed.slice(0, hashIndex);
  const fragment = trimmed.slice(hashIndex + 1);
  if (base === PAIRING_URL) {
    return decodePairing(fragment);
  }
  // Also accept browser /pair links from hosted or LAN web clients.
  const match = /^https?:\/\/[^/?#]+(\/pair)$/i.exec(base);
  if (match !== null) {
    return decodePairing(fragment);
  }
  return null;
}

/**
 * Deterministic 6-digit out-of-band verification code from a completed Noise IKpsk1 handshake hash:
 *   digest = SHA-256(UTF8("kettu-link-pair-code/1") || handshakeHash)
 *   code   = String(uint32_be(digest[0..4]) % 1_000_000).padStart(6, "0")
 */
export async function linkPairingCode(handshakeHash: Uint8Array): Promise<string> {
  if (handshakeHash.length !== 32) {
    throw new RangeError('A Noise handshake hash must be 32 bytes');
  }
  const digest = await currentCryptoPrimitives().sha256(
    concatBytes([PAIRING_CODE_CONTEXT, handshakeHash])
  );
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0, false);
  return String(value % 1_000_000).padStart(6, '0');
}

interface ShortPairingRedeemRequest {
  code: string;
}

interface ShortPairingRedeemPayload {
  link?: string;
  expiresAt?: number;
}

export interface ShortPairingRedeemResult {
  ok: boolean;
  link: string;
  expiresAt: number;
  reason: string;
}

/**
 * Normalizes a user-entered 8-character short pairing code into `XXXX-XXXX` format, ignoring
 * case, whitespace, and hyphens, or returns null when invalid.
 */
export function normalizeShortPairingCode(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  let cleaned = '';
  for (let i = 0; i < upper.length; i++) {
    const ch = upper.charAt(i);
    const code = upper.charCodeAt(i);
    if (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\r' ||
      ch === '\n' ||
      ch === '-' ||
      (code >= 0x2010 && code <= 0x2015)
    ) {
      continue;
    }
    if (SHORT_PAIRING_ALPHABET.indexOf(ch) < 0) {
      return null;
    }
    cleaned += ch;
  }
  if (cleaned.length !== SHORT_PAIRING_LENGTH) {
    return null;
  }
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

/** Whether `raw` is a valid 8-character short pairing code. */
export function isShortPairingCode(raw: string): boolean {
  return normalizeShortPairingCode(raw) !== null;
}

/** Exchanges an 8-character short pairing code for its underlying `https://kettu.sh/pair#...` link. */
export async function redeemShortPairingCode(
  rawCode: string,
  transport: AccountTransport
): Promise<ShortPairingRedeemResult> {
  const normalized = normalizeShortPairingCode(rawCode);
  if (normalized === null) {
    return { ok: false, link: '', expiresAt: 0, reason: 'invalid' };
  }
  const reqBody: ShortPairingRedeemRequest = { code: normalized };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const response = await transport.request(
      '/api/v1/pairing-codes/redeem',
      'POST',
      headers,
      JSON.stringify(reqBody)
    );
    if (response.status === 400) {
      return { ok: false, link: '', expiresAt: 0, reason: 'invalid' };
    }
    if (response.status === 404) {
      return { ok: false, link: '', expiresAt: 0, reason: 'not_found' };
    }
    if (response.status === 429) {
      return { ok: false, link: '', expiresAt: 0, reason: 'rate_limited' };
    }
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, link: '', expiresAt: 0, reason: 'unreachable' };
    }
    const parsed = JSON.parse(response.body) as ShortPairingRedeemPayload;
    if (
      typeof parsed.link !== 'string' ||
      parsePairingLink(parsed.link) === null
    ) {
      return { ok: false, link: '', expiresAt: 0, reason: 'unreachable' };
    }
    const expiresAt = typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0;
    return { ok: true, link: parsed.link, expiresAt, reason: '' };
  } catch {
    return { ok: false, link: '', expiresAt: 0, reason: 'unreachable' };
  }
}
