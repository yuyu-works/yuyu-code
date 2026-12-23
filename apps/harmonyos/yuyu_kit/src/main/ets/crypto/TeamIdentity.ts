// Team key protocol Suite 1 device enrollment, commit-reveal SAS, invite links,
// and recovery code encoding/decoding (protocol sections 4 and 8).
// Pure strict ArkTS with zero Node/DOM globals and explicit cleanup of secret buffers.

import {
  bytesEqual,
  decodeBase64Url,
  encodeBase64Url,
  utf8Encode,
} from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives } from './Primitives';
import {
  checkTeamBytes,
  checkTeamUint,
  decodeTeamCbor,
  encodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
  TeamCryptoError,
} from './TeamCbor';
import { isValidTeamSigningKey, teamEd25519Verify } from './TeamEd25519';
import {
  formatTeamNumericCode,
  isValidTeamKemKey,
  teamDeriveKey,
  teamDomainDigest,
  teamDomainMessage,
} from './TeamHpke';
import {
  checkTeamUuidV4,
  parseTeamDeviceKeys,
  signTeamBody,
} from './TeamSuite';
import type { TeamChainHead, TeamDeviceKeys, TeamSignedRecord } from './TeamSuite';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const DECIMAL_UINT_RE = /^(0|[1-9][0-9]*)$/;
const FIVE_DIGITS_RE = /^[0-9]{5}$/;
const SCAN_PREFIX = 'yuyu-team-enroll:';

export interface TeamApplicant {
  instance: Uint8Array;
  team: Uint8Array;
  account: Uint8Array;
  sign: Uint8Array;
  kem: Uint8Array;
  kind: number;
}

export interface TeamEnrollment extends TeamApplicant {
  request: Uint8Array;
  commitment: Uint8Array;
  invite?: Uint8Array;
  mac?: Uint8Array;
}

/** What a new device shows to another one of the same account: its request, and a secret made for that one alone. */
export interface TeamScanCode {
  body: Uint8Array;
  enrollment: TeamEnrollment;
  secret: Uint8Array;
}

export interface TeamParsedInvite {
  token: Uint8Array;
  method: 3 | 4;
  secret?: Uint8Array;
  anchor?: TeamChainHead;
}

export async function teamNonceCommit(
  nonce: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(nonce, 16);
  return teamDomainDigest('sas-commit', [nonce], primitives);
}

export async function signTeamEnrollment(
  enrollment: TeamEnrollment,
  seed: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamSignedRecord> {
  const fields = TeamCborValue.fields([
    TeamCborValue.bytes(checkTeamBytes(enrollment.instance, 16)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.team, 16)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.account, 16)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.sign, 32)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.kem, 32)),
    TeamCborValue.uint(checkTeamUint(enrollment.kind, 1, 2)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.commitment, 32)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.request, 16)),
    enrollment.invite !== undefined
      ? TeamCborValue.bytes(checkTeamBytes(enrollment.invite, 16))
      : undefined,
    enrollment.mac !== undefined
      ? TeamCborValue.bytes(checkTeamBytes(enrollment.mac, 32))
      : undefined,
  ]);
  const record = await signTeamBody('enroll-request', fields, seed, primitives);
  await verifyTeamEnrollment(record, primitives);
  return record;
}

/** Reads what a device asked for, whoever wrote it. */
export function parseTeamEnrollment(body: Uint8Array): TeamEnrollment {
  const m = decodeTeamCbor(body).asMap([0, 1, 2, 3, 4, 5, 6, 7], [8, 9]);
  teamCryptoCheck(!m.has(9) || m.has(8), 'invalid_format');
  const keys = parseTeamDeviceKeys(m.get(3), m.get(4));
  return {
    instance: (m.get(0) as TeamCborValue).asBytes(16),
    team: (m.get(1) as TeamCborValue).asBytes(16),
    account: (m.get(2) as TeamCborValue).asBytes(16),
    sign: keys.sign,
    kem: keys.kem,
    kind: (m.get(5) as TeamCborValue).asUint(1, 2),
    commitment: (m.get(6) as TeamCborValue).asBytes(32),
    request: checkTeamUuidV4(m.get(7)),
    invite: m.has(8) ? (m.get(8) as TeamCborValue).asBytes(16) : undefined,
    mac: m.has(9) ? (m.get(9) as TeamCborValue).asBytes(32) : undefined,
  };
}

export async function verifyTeamEnrollment(
  record: TeamSignedRecord,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamEnrollment> {
  const enrollment = parseTeamEnrollment(record.body);
  const ok = await teamEd25519Verify(
    enrollment.sign,
    teamDomainMessage('enroll-request', [record.body]),
    record.signature,
    primitives
  );
  teamCryptoCheck(ok, 'invalid_signature');
  return enrollment;
}

/** Whether a text is meant to be the code of a new device, also when it is damaged. */
export function isTeamScanCode(text: string): boolean {
  return text.startsWith(SCAN_PREFIX);
}

export function encodeTeamScanCode(body: Uint8Array, secret: Uint8Array): string {
  return `${SCAN_PREFIX}${encodeBase64Url(body)}.${encodeBase64Url(checkTeamBytes(secret, 16))}`;
}

/** Reads a code. It proves nothing before it is compared with the signed request that the server has. */
export function parseTeamScanCode(text: string): TeamScanCode {
  teamCryptoCheck(isTeamScanCode(text), 'invalid_format');
  const parts = text.slice(SCAN_PREFIX.length).split('.');
  teamCryptoCheck(parts.length === 2, 'invalid_format');
  const body = decodeCanonicalBase64Url(parts[0]);
  const secret = decodeCanonicalBase64Url(parts[1], 16);
  return { body, enrollment: parseTeamEnrollment(body), secret };
}

/**
 * What a device of the account answers once it has read the code of a request. The new device can tell by it which
 * one that was.
 */
export async function teamScanAnswer(
  enrollment: TeamEnrollment,
  secret: Uint8Array,
  approver: TeamDeviceKeys,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(secret, 16);
  const key = await teamDeriveKey(secret, 'scan-key', [], primitives);
  try {
    const context = TeamCborValue.fields([
      TeamCborValue.bytes(checkTeamBytes(enrollment.instance, 16)),
      TeamCborValue.bytes(checkTeamBytes(enrollment.team, 16)),
      TeamCborValue.bytes(checkTeamBytes(enrollment.request, 16)),
      TeamCborValue.bytes(checkTeamBytes(enrollment.account, 16)),
      TeamCborValue.array([
        TeamCborValue.bytes(checkTeamBytes(enrollment.sign, 32)),
        TeamCborValue.bytes(checkTeamBytes(enrollment.kem, 32)),
      ]),
      TeamCborValue.array([
        TeamCborValue.bytes(checkTeamBytes(approver.sign, 32)),
        TeamCborValue.bytes(checkTeamBytes(approver.kem, 32)),
      ]),
    ]);
    const mac = await primitives.hmacSha256(key, teamDomainMessage('scan-mac', [encodeTeamCbor(context)]));
    return mac.slice(0, 16);
  } finally {
    key.fill(0);
  }
}

export async function teamSafetyCode(
  enrollment: TeamEnrollment,
  reveal: Uint8Array,
  approver: TeamDeviceKeys,
  locked: Uint8Array,
  challenge: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<string> {
  const computedCommit = await teamNonceCommit(reveal, primitives);
  teamCryptoCheck(
    bytesEqual(computedCommit, enrollment.commitment) &&
      bytesEqual(checkTeamBytes(locked, 16), challenge),
    'invalid_signature'
  );
  teamCryptoCheck(
    approver.sign.length === 32 &&
      approver.kem.length === 32 &&
      isValidTeamSigningKey(approver.sign) &&
      isValidTeamKemKey(approver.kem),
    'invalid_format'
  );
  const context = TeamCborValue.fields([
    TeamCborValue.bytes(checkTeamBytes(enrollment.instance, 16)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.team, 16)),
    TeamCborValue.bytes(checkTeamBytes(enrollment.account, 16)),
    TeamCborValue.array([
      TeamCborValue.bytes(checkTeamBytes(enrollment.sign, 32)),
      TeamCborValue.bytes(checkTeamBytes(enrollment.kem, 32)),
      TeamCborValue.bytes(checkTeamBytes(reveal, 16)),
    ]),
    TeamCborValue.array([
      TeamCborValue.bytes(approver.sign),
      TeamCborValue.bytes(approver.kem),
      TeamCborValue.bytes(locked),
    ]),
  ]);
  const digest = await teamDomainDigest('sas', [encodeTeamCbor(context)], primitives);
  return formatTeamNumericCode(digest, 3);
}

export function confirmTeamSafetyCode(code: string, groups: ReadonlyArray<string>): void {
  teamCryptoCheck(groups.length === 3, 'invalid_signature');
  for (let i = 0; i < groups.length; i++) {
    teamCryptoCheck(FIVE_DIGITS_RE.test(groups[i]), 'invalid_signature');
  }
  const joined = `${groups[0]} ${groups[1]} ${groups[2]}`;
  teamCryptoCheck(bytesEqual(utf8Encode(joined), utf8Encode(code)), 'invalid_signature');
}

export async function teamEnrollMac(
  applicant: TeamApplicant,
  invite: Uint8Array,
  secret: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(secret, 16);
  const key = await teamDeriveKey(secret, 'enroll-key', [], primitives);
  try {
    const context = TeamCborValue.fields([
      TeamCborValue.bytes(checkTeamBytes(applicant.instance, 16)),
      TeamCborValue.bytes(checkTeamBytes(applicant.team, 16)),
      TeamCborValue.bytes(checkTeamBytes(invite, 16)),
      TeamCborValue.bytes(checkTeamBytes(applicant.account, 16)),
      TeamCborValue.bytes(checkTeamBytes(applicant.sign, 32)),
      TeamCborValue.bytes(checkTeamBytes(applicant.kem, 32)),
      TeamCborValue.uint(checkTeamUint(applicant.kind, 1, 2)),
    ]);
    return await primitives.hmacSha256(
      key,
      teamDomainMessage('enroll-mac', [encodeTeamCbor(context)])
    );
  } finally {
    key.fill(0);
  }
}

export async function verifyTeamInvite(
  enrollment: TeamEnrollment,
  invite: Uint8Array,
  target: Uint8Array,
  secret: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<void> {
  teamCryptoCheck(
    enrollment.invite !== undefined &&
      enrollment.mac !== undefined &&
      bytesEqual(enrollment.invite, invite) &&
      bytesEqual(target, enrollment.account),
    'invalid_signature'
  );
  const expectedMac = await teamEnrollMac(enrollment, invite, secret, primitives);
  teamCryptoCheck(bytesEqual(enrollment.mac as Uint8Array, expectedMac), 'invalid_signature');
}

/** Without `expectedBytes` any number of them will do, but there has to be one. */
function decodeCanonicalBase64Url(encoded: string, expectedBytes?: number): Uint8Array {
  teamCryptoCheck(
    BASE64URL_RE.test(encoded) &&
      (expectedBytes === undefined || encoded.length === Math.ceil((expectedBytes * 8) / 6)),
    'invalid_format'
  );
  const decoded = decodeBase64Url(encoded);
  teamCryptoCheck(decoded !== null && encodeBase64Url(decoded) === encoded, 'invalid_format');
  return decoded as Uint8Array;
}

/**
 * Parses a native invite deep link or pasted 1-part / 4-part invite code for an
 * explicitly selected instance UUIDv4.
 */
export function parseTeamInvite(
  input: string,
  instance: string,
  directed: boolean
): TeamParsedInvite {
  teamCryptoCheck(UUID_V4_RE.test(instance), 'invalid_format');
  const prefix = `yuyu://team/invite/${instance}#`;
  return parseTeamInviteCode(input.startsWith(prefix) ? input.slice(prefix.length) : input, directed);
}

/** Parses a 1-part / 4-part invite code, which does not say for which instance it is. */
export function parseTeamInviteCode(code: string, directed: boolean): TeamParsedInvite {
  const parts = code.split('.');
  const token = decodeCanonicalBase64Url(parts[0], 32);
  if (parts.length === 1) {
    return { token, method: 4 };
  }
  teamCryptoCheck(directed && parts.length === 4 && DECIMAL_UINT_RE.test(parts[2]), 'invalid_format');
  const anchor: TeamChainHead = {
    seq: checkTeamUint(Number(parts[2])),
    hash: decodeCanonicalBase64Url(parts[3], 32),
  };
  return {
    token,
    method: 3,
    secret: decodeCanonicalBase64Url(parts[1], 16),
    anchor,
  };
}

export async function encodeTeamRecoveryCode(
  seed: Uint8Array,
  kind: 3 | 4,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<string> {
  checkTeamBytes(seed, 32);
  checkTeamUint(kind, 3, 4);
  const data = new Uint8Array(35);
  let digestInput: Uint8Array | null = null;
  let hash: Uint8Array | null = null;
  try {
    data[0] = 16 + kind;
    data.set(seed, 1);
    digestInput = teamDomainMessage('recovery-code', [data.subarray(0, 33)]);
    hash = await primitives.sha256(digestInput);
    data[33] = hash[0];
    data[34] = hash[1];
    let out = kind === 3 ? 'YTRK' : 'YPRK';
    let bits = 0;
    let acc = 0;
    for (let i = 0; i < data.length; i++) {
      acc = (acc << 8) | data[i];
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        if (out.length % 5 === 4) {
          out += '-';
        }
        out += CROCKFORD_ALPHABET.charAt((acc >>> bits) & 31);
        acc &= (1 << bits) - 1;
      }
    }
    return out;
  } finally {
    data.fill(0);
    if (digestInput !== null) {
      digestInput.fill(0);
    }
    if (hash !== null) {
      hash.fill(0);
    }
  }
}

function isUnicodeSpaceOrDash(code: number): boolean {
  return (
    code === 45 || // '-'
    code === 32 || // ' '
    (code >= 9 && code <= 13) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

export async function decodeTeamRecoveryCode(
  input: string,
  kind: 3 | 4,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamUint(kind, 3, 4);
  const normalized = new Uint8Array(64);
  const data = new Uint8Array(35);
  let digestInput: Uint8Array | null = null;
  let hash: Uint8Array | null = null;
  try {
    let normLen = 0;
    let overflow = false;
    for (let i = 0; i < input.length; i++) {
      let code = input.charCodeAt(i);
      if (isUnicodeSpaceOrDash(code)) {
        continue;
      }
      if (code >= 97 && code <= 122) {
        code -= 32;
      }
      if (normLen < normalized.length) {
        normalized[normLen] = code <= 0x7f ? code : 0xff;
      } else {
        overflow = true;
      }
      normLen += 1;
    }

    // Reject offline company recovery shares (YCRS) immediately before length checks.
    if (
      normLen >= 4 &&
      normalized[0] === 89 && // 'Y'
      normalized[1] === 67 && // 'C'
      normalized[2] === 82 && // 'R'
      normalized[3] === 83 // 'S'
    ) {
      throw new TeamCryptoError('offline_only');
    }

    const expectedSecond = kind === 3 ? 84 : 80; // 'T' or 'P'
    teamCryptoCheck(
      !overflow &&
        normLen === 60 &&
        normalized[0] === 89 && // 'Y'
        normalized[1] === expectedSecond &&
        normalized[2] === 82 && // 'R'
        normalized[3] === 75, // 'K'
      'invalid_format'
    );

    let bits = 0;
    let acc = 0;
    let pos = 0;
    for (let i = 4; i < 60; i++) {
      const idx = CROCKFORD_ALPHABET.indexOf(String.fromCharCode(normalized[i]));
      teamCryptoCheck(idx >= 0, 'invalid_format');
      acc = (acc << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        data[pos++] = (acc >>> bits) & 0xff;
        acc &= (1 << bits) - 1;
      }
    }

    teamCryptoCheck(data[0] === 16 + kind, 'invalid_format');
    digestInput = teamDomainMessage('recovery-code', [data.subarray(0, 33)]);
    hash = await primitives.sha256(digestInput);
    teamCryptoCheck(bytesEqual(data.subarray(33, 35), hash.subarray(0, 2)), 'invalid_format');
    return data.slice(1, 33);
  } finally {
    normalized.fill(0);
    data.fill(0);
    if (digestInput !== null) {
      digestInput.fill(0);
    }
    if (hash !== null) {
      hash.fill(0);
    }
  }
}
