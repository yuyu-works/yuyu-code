// Pure ArkTS X.509 leaf certificate parser, SHA-256 fingerprint formatter/comparator,
// hostname & validity verifier, and trust/change evaluator for company server verification.
// Zero Node/DOM/HarmonyOS platform imports; uses currentCryptoPrimitives() for SHA-256.

import { bytesEqual, encodeHex, utf8Decode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { certificatePin, literalAddress, subjectPublicKeyInfo } from '../protocol/RelayPin';

export type CertificateValidityStatus = 'valid' | 'expired' | 'not_yet_valid';
export type CertificateChangeStatus = 'first_time' | 'unchanged' | 'changed';
export type CertificateHardBlockReason =
  | 'none'
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'managed_certificate_mismatch';
export type FingerprintInputStatus =
  | 'empty'
  | 'incomplete'
  | 'invalid'
  | 'copied_from_server'
  | 'matched'
  | 'mismatched';
export type InstanceTrustMode = 'system' | 'pinned';

export interface ParsedCertificate {
  fingerprintSha256: string;
  spkiPin: string;
  issuer: string;
  issuerCommonName: string;
  issuerOrganization: string;
  subject: string;
  subjectCommonName: string;
  subjectOrganization: string;
  sanDnsNames: string[];
  sanIpAddresses: string[];
  hasSanExtension: boolean;
  notBeforeMs: number;
  notAfterMs: number;
  selfSigned: boolean;
}

export interface TrustedCertificateRecord {
  fingerprintSha256: string;
  spkiPin: string;
  issuer: string;
  subject: string;
  sans: string[];
  notBeforeMs: number;
  notAfterMs: number;
  trustMode: InstanceTrustMode;
  trustedAtMs: number;
  verifiedOutOfBand: boolean;
}

export interface CertificateEvaluationInput {
  certificate: ParsedCertificate;
  hostname: string;
  nowMs: number;
  trustedBySystem: boolean;
  previous: TrustedCertificateRecord | null;
  userEnteredFingerprint: string;
  lockedCertificateSha256?: string | null;
}

export interface CertificateEvaluationResult {
  hostnameValid: boolean;
  validityStatus: CertificateValidityStatus;
  hardBlocked: boolean;
  hardBlockReason: CertificateHardBlockReason;
  changeStatus: CertificateChangeStatus;
  previousFingerprintSha256: string;
  requiresOutOfBandFingerprint: boolean;
  userFingerprintStatus: FingerprintInputStatus;
  canConfirmTrust: boolean;
  resultingTrustMode: InstanceTrustMode;
}

interface DerNode {
  tag: number;
  start: number;
  content: number;
  end: number;
}

interface ParsedDn {
  display: string;
  commonName: string;
  organization: string;
}

interface ParsedSan {
  dnsNames: string[];
  ipAddresses: string[];
}

const SHA256_HEX_RE: RegExp = /^[0-9a-f]{64}$/;
const HEX_ONLY_RE: RegExp = /^[0-9a-f]+$/;
const DNS_LABEL_RE: RegExp = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// OIDs in DER content bytes:
// 2.5.4.3 (CN): 55 04 03
// 2.5.4.6 (C):  55 04 06
// 2.5.4.10 (O): 55 04 0a
// 2.5.4.11 (OU): 55 04 0b
// 2.5.29.17 (SAN): 55 1d 11
function oidMatches(bytes: Uint8Array, start: number, end: number, expected: ReadonlyArray<number>): boolean {
  if (end - start !== expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[start + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

function readDerNode(bytes: Uint8Array, offset: number, limit: number): DerNode | null {
  if (offset < 0 || offset + 2 > limit) {
    return null;
  }
  const tag = bytes[offset];
  const firstLen = bytes[offset + 1];
  let length = firstLen;
  let content = offset + 2;
  if ((firstLen & 0x80) !== 0) {
    const count = firstLen & 0x7f;
    // Reject indefinite length (count === 0) and non-minimal / oversized length encodings.
    if (count < 1 || count > 4 || content + count > limit) {
      return null;
    }
    if (bytes[content] === 0) {
      return null;
    }
    length = 0;
    for (let i = 0; i < count; i++) {
      length = length * 256 + bytes[content + i];
    }
    if (length < 128) {
      return null;
    }
    content += count;
  }
  const end = content + length;
  if (end > limit) {
    return null;
  }
  return { tag, start: offset, content, end };
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw.charAt(i);
    }
  }
  return out.trim();
}

function decodeAsn1String(bytes: Uint8Array, node: DerNode): string {
  const slice = bytes.subarray(node.content, node.end);
  if (node.tag === 0x0c) {
    // UTF8String
    try {
      return stripControlChars(utf8Decode(slice));
    } catch {
      return '';
    }
  }
  if (node.tag === 0x1e) {
    // BMPString (UTF-16BE)
    if (slice.length % 2 !== 0) {
      return '';
    }
    let out = '';
    for (let i = 0; i + 1 < slice.length; i += 2) {
      out += String.fromCharCode((slice[i] << 8) | slice[i + 1]);
    }
    return stripControlChars(out);
  }
  // PrintableString (0x13), IA5String (0x16), TeletexString (0x14), VisibleString (0x1a)
  let out = '';
  for (let i = 0; i < slice.length; i++) {
    out += String.fromCharCode(slice[i]);
  }
  return stripControlChars(out);
}

function parseDistinguishedName(bytes: Uint8Array, seq: DerNode): ParsedDn | null {
  if (seq.tag !== 0x30) {
    return null;
  }
  let commonName = '';
  let organization = '';
  let orgUnit = '';
  let country = '';
  let pos = seq.content;
  while (pos < seq.end) {
    const rdnSet = readDerNode(bytes, pos, seq.end);
    if (rdnSet === null || rdnSet.tag !== 0x31) {
      return null;
    }
    let atvPos = rdnSet.content;
    while (atvPos < rdnSet.end) {
      const atv = readDerNode(bytes, atvPos, rdnSet.end);
      if (atv === null || atv.tag !== 0x30) {
        return null;
      }
      const oid = readDerNode(bytes, atv.content, atv.end);
      if (oid === null || oid.tag !== 0x06) {
        return null;
      }
      const val = readDerNode(bytes, oid.end, atv.end);
      if (val === null || val.end !== atv.end) {
        return null;
      }
      const text = decodeAsn1String(bytes, val);
      if (text.length > 0) {
        if (oidMatches(bytes, oid.content, oid.end, [0x55, 0x04, 0x03]) && commonName.length === 0) {
          commonName = text;
        } else if (oidMatches(bytes, oid.content, oid.end, [0x55, 0x04, 0x0a]) && organization.length === 0) {
          organization = text;
        } else if (oidMatches(bytes, oid.content, oid.end, [0x55, 0x04, 0x0b]) && orgUnit.length === 0) {
          orgUnit = text;
        } else if (oidMatches(bytes, oid.content, oid.end, [0x55, 0x04, 0x06]) && country.length === 0) {
          country = text;
        }
      }
      atvPos = atv.end;
    }
    pos = rdnSet.end;
  }
  const parts: string[] = [];
  if (commonName.length > 0) {
    parts.push(commonName);
  }
  if (organization.length > 0 && organization !== commonName) {
    parts.push(organization);
  }
  if (parts.length === 0 && orgUnit.length > 0) {
    parts.push(orgUnit);
  }
  if (parts.length === 0 && country.length > 0) {
    parts.push(country);
  }
  return {
    display: parts.join(' · '),
    commonName,
    organization,
  };
}

function parseAsciiInt(text: string, start: number, len: number): number {
  let out = 0;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(start + i);
    if (c < 48 || c > 57) {
      return -1;
    }
    out = out * 10 + (c - 48);
  }
  return out;
}

function parseAsn1Time(bytes: Uint8Array, node: DerNode): number | null {
  if (node.tag !== 0x17 && node.tag !== 0x18) {
    return null;
  }
  let text = '';
  for (let i = node.content; i < node.end; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  let year = -1;
  let month = -1;
  let day = -1;
  let hour = -1;
  let minute = -1;
  let second = -1;
  if (node.tag === 0x17) {
    // UTCTime: YYMMDDHHMMSSZ (RFC 5280 requires seconds and trailing Z)
    if (text.length !== 13 || !text.endsWith('Z')) {
      return null;
    }
    const yy = parseAsciiInt(text, 0, 2);
    if (yy < 0) return null;
    year = yy >= 50 ? 1900 + yy : 2000 + yy;
    month = parseAsciiInt(text, 2, 2);
    day = parseAsciiInt(text, 4, 2);
    hour = parseAsciiInt(text, 6, 2);
    minute = parseAsciiInt(text, 8, 2);
    second = parseAsciiInt(text, 10, 2);
  } else {
    // GeneralizedTime: YYYYMMDDHHMMSSZ (RFC 5280)
    if (text.length !== 15 || !text.endsWith('Z')) {
      return null;
    }
    year = parseAsciiInt(text, 0, 4);
    month = parseAsciiInt(text, 4, 2);
    day = parseAsciiInt(text, 6, 2);
    hour = parseAsciiInt(text, 8, 2);
    minute = parseAsciiInt(text, 10, 2);
    second = parseAsciiInt(text, 12, 2);
  }
  if (year < 1950 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 ||
    hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

function formatIpv6Bytes(bytes: Uint8Array, offset: number): string {
  const groups: string[] = [];
  for (let i = 0; i < 8; i++) {
    const val = (bytes[offset + i * 2] << 8) | bytes[offset + i * 2 + 1];
    groups.push(val.toString(16));
  }
  return groups.join(':');
}

function normalizeIpv6(raw: string): string | null {
  const clean = raw.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (clean.length === 0 || clean.includes('%')) {
    return null;
  }
  const halves = clean.split('::');
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0].length > 0 ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1].length > 0 ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) {
    return null;
  }
  if (halves.length === 2 && left.length + right.length >= 8) {
    return null;
  }
  const missing = 8 - left.length - right.length;
  const full: string[] = [];
  for (let i = 0; i < left.length; i++) full.push(left[i]);
  for (let i = 0; i < missing; i++) full.push('0');
  for (let i = 0; i < right.length; i++) full.push(right[i]);
  if (full.length !== 8) {
    return null;
  }
  const normalized: string[] = [];
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(full[i])) {
      return null;
    }
    normalized.push(parseInt(full[i], 16).toString(16));
  }
  return normalized.join(':');
}

function parseSanExtensionValue(bytes: Uint8Array, start: number, end: number): ParsedSan | null {
  const seq = readDerNode(bytes, start, end);
  if (seq === null || seq.tag !== 0x30 || seq.end !== end) {
    return null;
  }
  const dnsNames: string[] = [];
  const ipAddresses: string[] = [];
  let pos = seq.content;
  while (pos < seq.end) {
    const entry = readDerNode(bytes, pos, seq.end);
    if (entry === null) {
      return null;
    }
    if (entry.tag === 0x82) {
      // [2] dNSName (IA5String)
      let name = '';
      for (let i = entry.content; i < entry.end; i++) {
        name += String.fromCharCode(bytes[i]);
      }
      const clean = stripControlChars(name).toLowerCase().replace(/\.$/, '');
      if (clean.length > 0 && !dnsNames.includes(clean)) {
        dnsNames.push(clean);
      }
    } else if (entry.tag === 0x87) {
      // [7] iPAddress (4 bytes IPv4 or 16 bytes IPv6)
      const len = entry.end - entry.content;
      if (len === 4) {
        const ip = `${bytes[entry.content]}.${bytes[entry.content + 1]}.${bytes[entry.content + 2]}.${bytes[entry.content + 3]}`;
        if (!ipAddresses.includes(ip)) {
          ipAddresses.push(ip);
        }
      } else if (len === 16) {
        const ip = formatIpv6Bytes(bytes, entry.content);
        if (!ipAddresses.includes(ip)) {
          ipAddresses.push(ip);
        }
      }
    }
    pos = entry.end;
  }
  return { dnsNames, ipAddresses };
}

/**
 * Parses a leaf X.509 DER certificate given its precomputed SHA-256 fingerprint (64-char hex)
 * and base64url SPKI pin. Rejects truncated, trailing-garbage, or malformed certificates.
 */
export function parseX509CertificateDer(
  der: Uint8Array,
  fingerprintSha256: string,
  spkiPin: string,
): ParsedCertificate | null {
  const cleanFp = fingerprintSha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(cleanFp) || spkiPin.trim().length === 0) {
    return null;
  }
  if (subjectPublicKeyInfo(der) === null) {
    return null;
  }
  const certNode = readDerNode(der, 0, der.length);
  if (certNode === null || certNode.tag !== 0x30 || certNode.end !== der.length) {
    return null;
  }
  const tbs = readDerNode(der, certNode.content, certNode.end);
  if (tbs === null || tbs.tag !== 0x30) {
    return null;
  }
  let pos = tbs.content;
  const maybeVersion = readDerNode(der, pos, tbs.end);
  if (maybeVersion === null) {
    return null;
  }
  if (maybeVersion.tag === 0xa0) {
    pos = maybeVersion.end;
  }
  // serialNumber (INTEGER)
  const serial = readDerNode(der, pos, tbs.end);
  if (serial === null || serial.tag !== 0x02) {
    return null;
  }
  // signature algorithm (SEQUENCE)
  const sigAlg = readDerNode(der, serial.end, tbs.end);
  if (sigAlg === null || sigAlg.tag !== 0x30) {
    return null;
  }
  // issuer (Name SEQUENCE)
  const issuerNode = readDerNode(der, sigAlg.end, tbs.end);
  if (issuerNode === null || issuerNode.tag !== 0x30) {
    return null;
  }
  const issuerDn = parseDistinguishedName(der, issuerNode);
  if (issuerDn === null) {
    return null;
  }
  // validity (SEQUENCE { notBefore, notAfter })
  const validityNode = readDerNode(der, issuerNode.end, tbs.end);
  if (validityNode === null || validityNode.tag !== 0x30) {
    return null;
  }
  const notBeforeNode = readDerNode(der, validityNode.content, validityNode.end);
  if (notBeforeNode === null) {
    return null;
  }
  const notAfterNode = readDerNode(der, notBeforeNode.end, validityNode.end);
  if (notAfterNode === null || notAfterNode.end !== validityNode.end) {
    return null;
  }
  const notBeforeMs = parseAsn1Time(der, notBeforeNode);
  const notAfterMs = parseAsn1Time(der, notAfterNode);
  if (notBeforeMs === null || notAfterMs === null || notAfterMs < notBeforeMs) {
    return null;
  }
  // subject (Name SEQUENCE)
  const subjectNode = readDerNode(der, validityNode.end, tbs.end);
  if (subjectNode === null || subjectNode.tag !== 0x30) {
    return null;
  }
  const subjectDn = parseDistinguishedName(der, subjectNode);
  if (subjectDn === null) {
    return null;
  }
  // subjectPublicKeyInfo (SEQUENCE)
  const spkiNode = readDerNode(der, subjectNode.end, tbs.end);
  if (spkiNode === null || spkiNode.tag !== 0x30) {
    return null;
  }

  let hasSanExtension = false;
  let sanDnsNames: string[] = [];
  let sanIpAddresses: string[] = [];

  // Optional fields: issuerUniqueID [1], subjectUniqueID [2], extensions [3]
  let extPos = spkiNode.end;
  while (extPos < tbs.end) {
    const opt = readDerNode(der, extPos, tbs.end);
    if (opt === null) {
      return null;
    }
    if (opt.tag === 0xa3) {
      const extSeq = readDerNode(der, opt.content, opt.end);
      if (extSeq === null || extSeq.tag !== 0x30 || extSeq.end !== opt.end) {
        return null;
      }
      let itemPos = extSeq.content;
      while (itemPos < extSeq.end) {
        const ext = readDerNode(der, itemPos, extSeq.end);
        if (ext === null || ext.tag !== 0x30) {
          return null;
        }
        const oid = readDerNode(der, ext.content, ext.end);
        if (oid === null || oid.tag !== 0x06) {
          return null;
        }
        let next = readDerNode(der, oid.end, ext.end);
        if (next === null) {
          return null;
        }
        if (next.tag === 0x01) {
          // critical BOOLEAN OPTIONAL
          next = readDerNode(der, next.end, ext.end);
          if (next === null) {
            return null;
          }
        }
        if (next.tag !== 0x04 || next.end !== ext.end) {
          return null;
        }
        if (oidMatches(der, oid.content, oid.end, [0x55, 0x1d, 0x11])) {
          const parsedSan = parseSanExtensionValue(der, next.content, next.end);
          if (parsedSan === null) {
            return null;
          }
          hasSanExtension = true;
          sanDnsNames = parsedSan.dnsNames;
          sanIpAddresses = parsedSan.ipAddresses;
        }
        itemPos = ext.end;
      }
    }
    extPos = opt.end;
  }

  const issuerRaw = der.subarray(issuerNode.start, issuerNode.end);
  const subjectRaw = der.subarray(subjectNode.start, subjectNode.end);
  const selfSigned = bytesEqual(issuerRaw, subjectRaw);

  return {
    fingerprintSha256: cleanFp,
    spkiPin,
    issuer: issuerDn.display,
    issuerCommonName: issuerDn.commonName,
    issuerOrganization: issuerDn.organization,
    subject: subjectDn.display,
    subjectCommonName: subjectDn.commonName,
    subjectOrganization: subjectDn.organization,
    sanDnsNames,
    sanIpAddresses,
    hasSanExtension,
    notBeforeMs,
    notAfterMs,
    selfSigned,
  };
}

/** Computes SHA-256 fingerprint and SPKI pin and parses the DER leaf certificate. */
export async function inspectCertificateDer(der: Uint8Array): Promise<ParsedCertificate | null> {
  if (der.length === 0 || der.length > 64 * 1024) {
    return null;
  }
  const spkiPin = await certificatePin(der);
  if (spkiPin === null) {
    return null;
  }
  const digest = await currentCryptoPrimitives().sha256(der);
  return parseX509CertificateDer(der, encodeHex(digest), spkiPin);
}

/**
 * Formats a 64-char SHA-256 hex fingerprint into two 8-group rows matching the design mockup:
 * `b1d4 0e97 6c2f 83a5 1c7a 08f2 5db3 e6c1` / `4a90 72ee 3f18 c5d7 b06a 29e4 81fd 570c`.
 */
export function formatFingerprintLines(hex64: string): string[] {
  const clean = hex64.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(clean)) {
    return clean.length > 0 ? [clean] : [];
  }
  const groups: string[] = [];
  for (let i = 0; i < 64; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return [
    groups.slice(0, 8).join(' '),
    groups.slice(8, 16).join(' '),
  ];
}

/**
 * Formats a 64-char SHA-256 hex fingerprint into 16 space-separated groups of four
 * (single string for input display so users can compare group-by-group by eye).
 */
export function formatFingerprintGroupsText(hex64: string): string {
  const clean = hex64.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(clean)) {
    return clean;
  }
  const groups: string[] = [];
  for (let i = 0; i < 64; i += 4) {
    groups.push(clean.slice(i, i + 4));
  }
  return groups.join(' ');
}

/** The same on every client, so that text copied on one is known on another. */
const COPIED_FINGERPRINT_MARK: string = 'yuyu-code:fingerprint-from-server';

/**
 * Ends the text "Copy details" puts on the clipboard while the fingerprint in it was not compared with one from IT.
 * Pasted back as the one from IT, that text would match whoever the server is.
 */
export const UNCHECKED_FINGERPRINT_NOTE: string = `Sent by the server, not checked yet [${COPIED_FINGERPRINT_MARK}]`;

export function isCopiedServerFingerprint(raw: string): boolean {
  return raw.toLowerCase().includes(COPIED_FINGERPRINT_MARK);
}

function stripFingerprintLabel(text: string): string {
  let s = text.trim();
  // Strip common labels such as "SHA256 Fingerprint=", "SHA-256:", "Fingerprint=", "sha256=".
  const labelMatch = /^(?:sha-?256(?:\s+fingerprint)?|fingerprint)\s*[:=]\s*/i.exec(s);
  if (labelMatch !== null) {
    s = s.slice(labelMatch[0].length).trim();
  }
  return s;
}

function stripFingerprintSeparators(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ':' || ch === '-' || ch === '_') {
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Strips whitespace, colons, hyphens, and common `SHA256 Fingerprint=` / `SHA-256:` prefixes from
 * a plain fingerprint string. Returns a 64-char lowercase hex string iff valid, otherwise null.
 */
export function normalizeFingerprintInput(raw: string): string | null {
  const withoutLabel = stripFingerprintLabel(raw).toLowerCase();
  const stripped = stripFingerprintSeparators(withoutLabel);
  if (!SHA256_HEX_RE.test(stripped)) {
    return null;
  }
  return stripped;
}

/**
 * Extracts a 64-char lowercase SHA-256 hex fingerprint from user-pasted or scanned IT text:
 * supports plain hex, space/colon/hyphen groups, `SHA256 Fingerprint=...` / `SHA-256:...` output,
 * JSON setup payloads (`{"fingerprint":"..."}`), `yuyu://` query payloads when explicitly pasted
 * into the IT verification field, or multi-line IT ticket text containing a labeled fingerprint.
 * Text copied from the app's own pages is refused. Never auto-trusts: caller still compares the
 * extracted fingerprint against the server leaf cert.
 */
export function extractFingerprintFromUserInput(raw: string): string | null {
  if (isCopiedServerFingerprint(raw)) {
    return null;
  }
  const direct = normalizeFingerprintInput(raw);
  if (direct !== null) {
    return direct;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  // 1. JSON setup object pasted or scanned from IT
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, Object>;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys: string[] = ['fingerprint', 'sha256', 'certificateSha256', 'certFingerprint', 'fingerprintSha256'];
        for (let i = 0; i < keys.length; i++) {
          const val = parsed[keys[i]];
          if (typeof val === 'string') {
            const norm = normalizeFingerprintInput(val);
            if (norm !== null) {
              return norm;
            }
          }
        }
      }
    } catch {
      // Not valid JSON; continue to other extractors.
    }
  }
  // 2. Query-string payload explicitly scanned/pasted into the fingerprint box
  const qIdx = trimmed.indexOf('?');
  if (qIdx >= 0 && trimmed.indexOf('=') > qIdx) {
    const pairs = trimmed.slice(qIdx + 1).split('&');
    for (let i = 0; i < pairs.length; i++) {
      const eq = pairs[i].indexOf('=');
      if (eq < 1) continue;
      try {
        const k = decodeURIComponent(pairs[i].slice(0, eq)).trim().toLowerCase();
        if (k === 'fingerprint' || k === 'sha256' || k === 'certfingerprint' || k === 'certificatesha256') {
          const v = decodeURIComponent(pairs[i].slice(eq + 1).replace(/\+/g, ' '));
          const norm = normalizeFingerprintInput(v);
          if (norm !== null) {
            return norm;
          }
        }
      } catch {
        // Ignore malformed percent-encoding.
      }
    }
  }
  // 3. Multi-line text (e.g. OpenSSL x509 output or IT ticket snippet)
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const normLine = normalizeFingerprintInput(lines[i]);
    if (normLine !== null) {
      return normLine;
    }
    const eqIdx = lines[i].indexOf('=');
    if (eqIdx >= 0) {
      const normAfterEq = normalizeFingerprintInput(lines[i].slice(eqIdx + 1));
      if (normAfterEq !== null) {
        return normAfterEq;
      }
    }
  }
  // 4. Embedded 64-hex token with optional colons/spaces/hyphens between hex pairs or quads
  const embedded = /(?:^|[^0-9a-fA-F])((?:[0-9a-fA-F]{2}[:\-\s]?){31}[0-9a-fA-F]{2})(?:$|[^0-9a-fA-F])/.exec(trimmed);
  if (embedded !== null) {
    return normalizeFingerprintInput(embedded[1]);
  }
  return null;
}

/** Classifies raw user input in the IT fingerprint verification box. */
export function classifyFingerprintInput(raw: string, expectedHex64: string): FingerprintInputStatus {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return 'empty';
  }
  if (isCopiedServerFingerprint(trimmed)) {
    return 'copied_from_server';
  }
  const extracted = extractFingerprintFromUserInput(trimmed);
  if (extracted !== null) {
    return constantTimeHexEqual(extracted, expectedHex64.trim().toLowerCase()) ? 'matched' : 'mismatched';
  }
  const withoutLabel = stripFingerprintLabel(trimmed).toLowerCase();
  const stripped = stripFingerprintSeparators(withoutLabel);
  if (stripped.length === 0) {
    return 'empty';
  }
  if (!HEX_ONLY_RE.test(stripped) || stripped.length > 64) {
    return 'invalid';
  }
  return 'incomplete';
}

/** Constant-time equality over lowercase hex strings. */
export function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function matchDnsPattern(pattern: string, hostname: string): boolean {
  const cleanPattern = pattern.trim().toLowerCase().replace(/\.$/, '');
  const cleanHost = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (cleanPattern.length === 0 || cleanHost.length === 0) {
    return false;
  }
  if (cleanPattern === cleanHost) {
    return true;
  }
  if (!cleanPattern.startsWith('*.')) {
    return false;
  }
  const suffix = cleanPattern.slice(2);
  // Wildcard must cover at least two labels after `*.` (never `*.com` or `*`).
  if (suffix.length === 0 || !suffix.includes('.') || suffix.includes('*')) {
    return false;
  }
  const dotIdx = cleanHost.indexOf('.');
  if (dotIdx <= 0) {
    return false;
  }
  const hostFirst = cleanHost.slice(0, dotIdx);
  const hostRest = cleanHost.slice(dotIdx + 1);
  if (!DNS_LABEL_RE.test(hostFirst)) {
    return false;
  }
  return hostRest === suffix;
}

/**
 * Verifies whether `cert` is valid for `hostname` per RFC 6125:
 * - IP literals match SAN iPAddress entries only (never wildcards or CN).
 * - If SAN extension is present, matches SAN dNSName entries only (never falls back to CN).
 * - Only when SAN extension is absent does it check Subject CN.
 */
export function certificateMatchesHostname(cert: ParsedCertificate, hostname: string): boolean {
  const raw = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (raw.length === 0) {
    return false;
  }
  const unwrapped = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, raw.length - 1) : raw;
  if (literalAddress(unwrapped)) {
    const targetIp = unwrapped.includes(':') ? normalizeIpv6(unwrapped) : unwrapped;
    if (targetIp === null) {
      return false;
    }
    for (let i = 0; i < cert.sanIpAddresses.length; i++) {
      const candidate = cert.sanIpAddresses[i];
      const normalized = candidate.includes(':') ? normalizeIpv6(candidate) : candidate;
      if (normalized !== null && normalized === targetIp) {
        return true;
      }
    }
    return false;
  }
  if (cert.hasSanExtension) {
    for (let i = 0; i < cert.sanDnsNames.length; i++) {
      if (matchDnsPattern(cert.sanDnsNames[i], unwrapped)) {
        return true;
      }
    }
    return false;
  }
  if (cert.subjectCommonName.length === 0) {
    return false;
  }
  return matchDnsPattern(cert.subjectCommonName, unwrapped);
}

/** Checks whether `nowMs` falls within `[notBeforeMs, notAfterMs]`. */
export function evaluateCertificateValidity(cert: ParsedCertificate, nowMs: number): CertificateValidityStatus {
  if (!Number.isFinite(nowMs)) {
    return 'expired';
  }
  if (nowMs < cert.notBeforeMs) {
    return 'not_yet_valid';
  }
  if (nowMs > cert.notAfterMs) {
    return 'expired';
  }
  return 'valid';
}

/**
 * Evaluates a server certificate against hostname, validity window, OS CA trust, any previously
 * trusted certificate for this server, and the user's out-of-band IT fingerprint input.
 *
 * Security invariants:
 * - Hostname mismatch, expired, or not-yet-valid certificates are HARD BLOCKED (never trustable).
 * - Any change in leaf SHA-256 fingerprint or SPKI pin vs previous trust is flagged as `changed`
 *   and requires explicit out-of-band IT fingerprint confirmation.
 * - Untrusted/self-signed certificates always require out-of-band IT fingerprint match.
 * - If the user types any fingerprint even for a system-CA cert, a mismatch blocks confirmation.
 */
export function evaluateCertificateTrust(input: CertificateEvaluationInput): CertificateEvaluationResult {
  const hostnameValid = certificateMatchesHostname(input.certificate, input.hostname);
  const validityStatus = evaluateCertificateValidity(input.certificate, input.nowMs);
  let hardBlockReason: CertificateHardBlockReason = 'none';
  const rawLockedFp = input.lockedCertificateSha256 !== undefined && input.lockedCertificateSha256 !== null
    ? input.lockedCertificateSha256.trim()
    : '';
  const hasLockedFp = rawLockedFp.length > 0;
  const lockedFp = hasLockedFp ? normalizeFingerprintInput(rawLockedFp) : null;
  if (!hostnameValid) {
    hardBlockReason = 'hostname_mismatch';
  } else if (validityStatus === 'expired') {
    hardBlockReason = 'expired';
  } else if (validityStatus === 'not_yet_valid') {
    hardBlockReason = 'not_yet_valid';
  } else if (hasLockedFp && (lockedFp === null || !constantTimeHexEqual(input.certificate.fingerprintSha256, lockedFp))) {
    hardBlockReason = 'managed_certificate_mismatch';
  }
  const hardBlocked = hardBlockReason !== 'none';

  let changeStatus: CertificateChangeStatus = 'first_time';
  let previousFingerprintSha256 = '';
  if (input.previous !== null) {
    previousFingerprintSha256 = input.previous.fingerprintSha256.trim().toLowerCase();
    const sameFp = constantTimeHexEqual(previousFingerprintSha256, input.certificate.fingerprintSha256);
    const samePin = input.previous.spkiPin.length > 0 && input.previous.spkiPin === input.certificate.spkiPin;
    changeStatus = sameFp && samePin ? 'unchanged' : 'changed';
  }

  const requiresOutOfBandFingerprint = !input.trustedBySystem || changeStatus === 'changed';
  const userFingerprintStatus = classifyFingerprintInput(
    input.userEnteredFingerprint,
    input.certificate.fingerprintSha256,
  );

  let canConfirmTrust = false;
  if (!hardBlocked) {
    if (requiresOutOfBandFingerprint) {
      canConfirmTrust = userFingerprintStatus === 'matched';
    } else {
      canConfirmTrust = userFingerprintStatus === 'empty' || userFingerprintStatus === 'matched';
    }
  }

  const resultingTrustMode: InstanceTrustMode =
    lockedFp !== null ? 'pinned' : (input.trustedBySystem && changeStatus !== 'changed' ? 'system' : 'pinned');

  return {
    hostnameValid,
    validityStatus,
    hardBlocked,
    hardBlockReason,
    changeStatus,
    previousFingerprintSha256,
    requiresOutOfBandFingerprint,
    userFingerprintStatus,
    canConfirmTrust,
    resultingTrustMode,
  };
}

/** Builds a persistable `TrustedCertificateRecord` from a verified certificate. */
export function buildTrustedCertificateRecord(
  cert: ParsedCertificate,
  trustMode: InstanceTrustMode,
  verifiedOutOfBand: boolean,
  nowMs: number,
): TrustedCertificateRecord {
  const sans: string[] = [];
  for (let i = 0; i < cert.sanDnsNames.length; i++) {
    sans.push(cert.sanDnsNames[i]);
  }
  for (let i = 0; i < cert.sanIpAddresses.length; i++) {
    sans.push(cert.sanIpAddresses[i]);
  }
  return {
    fingerprintSha256: cert.fingerprintSha256,
    spkiPin: cert.spkiPin,
    issuer: cert.issuer,
    subject: cert.subject,
    sans,
    notBeforeMs: cert.notBeforeMs,
    notAfterMs: cert.notAfterMs,
    trustMode,
    trustedAtMs: nowMs,
    verifiedOutOfBand,
  };
}

export type CertificateRuntimeMismatchReason =
  | 'hostname_mismatch'
  | 'expired'
  | 'not_yet_valid'
  | 'certificate_changed';

export interface CertificateRuntimeMatchOk {
  ok: true;
}

export interface CertificateRuntimeMatchFail {
  ok: false;
  reason: CertificateRuntimeMismatchReason;
}

export type CertificateRuntimeMatchResult = CertificateRuntimeMatchOk | CertificateRuntimeMatchFail;

/** Verifies an observed runtime certificate against a saved trusted record (and optional managed pin) before sending credentials. */
export function verifyObservedCertificateAgainstTrust(
  observed: ParsedCertificate,
  trusted: TrustedCertificateRecord,
  hostname: string,
  nowMs: number,
  lockedCertificateSha256?: string | null,
): CertificateRuntimeMatchResult {
  if (!certificateMatchesHostname(observed, hostname)) {
    return { ok: false, reason: 'hostname_mismatch' };
  }
  const validity = evaluateCertificateValidity(observed, nowMs);
  if (validity === 'expired') {
    return { ok: false, reason: 'expired' };
  }
  if (validity === 'not_yet_valid') {
    return { ok: false, reason: 'not_yet_valid' };
  }
  if (lockedCertificateSha256 !== undefined && lockedCertificateSha256 !== null && lockedCertificateSha256.trim().length > 0) {
    const normalizedLocked = normalizeFingerprintInput(lockedCertificateSha256);
    if (normalizedLocked === null || !constantTimeHexEqual(observed.fingerprintSha256, normalizedLocked)) {
      return { ok: false, reason: 'certificate_changed' };
    }
  }
  const sameFp = constantTimeHexEqual(
    observed.fingerprintSha256,
    trusted.fingerprintSha256.trim().toLowerCase(),
  );
  const samePin = trusted.spkiPin.length > 0 && observed.spkiPin === trusted.spkiPin;
  if (!sameFp || !samePin) {
    return { ok: false, reason: 'certificate_changed' };
  }
  return { ok: true };
}

const EN_MONTHS: string[] = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Formats a certificate validity date in UTC for human verification. */
export function formatCertificateDate(timestampMs: number, zh: boolean): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '';
  }
  const d = new Date(timestampMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  if (zh) {
    return `${y} 年 ${m + 1} 月 ${day} 日`;
  }
  return `${EN_MONTHS[m] ?? `${m + 1}`} ${day}, ${y}`;
}
