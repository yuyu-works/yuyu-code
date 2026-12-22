// Team key protocol Suite 1 HPKE (RFC 9180 base mode: DHKEM(X25519, HKDF-SHA256),
// HKDF-SHA256, AES-256-GCM), HKDF-SHA256, X25519 key validation, envelopes, domain
// helpers, ISO/IEC 7816-4 padding, and AES-256-GCM object/DEK protection.
// Delegates X25519, SHA-256, HMAC-SHA256, and AES-256-GCM to CryptoPrimitives
// (@kit.CryptoArchitectureKit on HarmonyOS, WebCrypto in Node tests).

import { bytesEqual, concatBytes, decodeHex, utf8Encode } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives, Ed25519KeyPair, X25519KeyPair } from './Primitives';
import {
  checkTeamBytes,
  checkTeamUint,
  compareUnsignedBytes,
  encodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
  TeamCryptoError,
} from './TeamCbor';

const CURVE25519_PRIME_LE: Uint8Array = decodeHex(
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'
);

const EXCLUDED_KEM_KEYS: ReadonlyArray<Uint8Array> = [
  new Uint8Array(32),
  decodeHex('0100000000000000000000000000000000000000000000000000000000000000'),
  decodeHex('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
  decodeHex('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'),
  decodeHex('5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157'),
];

const EMPTY_BYTES: Uint8Array = new Uint8Array(0);
const ZERO_SALT_32: Uint8Array = new Uint8Array(32);

// RFC 9180 constants for DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM.
const HPKE_VERSION: Uint8Array = utf8Encode('HPKE-v1');
const SUITE_ID_KEM: Uint8Array = concatBytes([utf8Encode('KEM'), new Uint8Array([0x00, 0x20])]);
const SUITE_ID_HPKE: Uint8Array = concatBytes([
  utf8Encode('HPKE'),
  new Uint8Array([0x00, 0x20, 0x00, 0x01, 0x00, 0x02]),
]);
const LABEL_EAE_PRK: Uint8Array = utf8Encode('eae_prk');
const LABEL_SHARED_SECRET: Uint8Array = utf8Encode('shared_secret');
const LABEL_PSK_ID_HASH: Uint8Array = utf8Encode('psk_id_hash');
const LABEL_INFO_HASH: Uint8Array = utf8Encode('info_hash');
const LABEL_SECRET: Uint8Array = utf8Encode('secret');
const LABEL_KEY: Uint8Array = utf8Encode('key');
const LABEL_BASE_NONCE: Uint8Array = utf8Encode('base_nonce');
const MODE_BASE_BYTE: Uint8Array = new Uint8Array([0x00]);

const HPKE_NSECRET = 32;
const HPKE_NK = 32; // AES-256 key length
const HPKE_NN = 12; // AES-GCM 96-bit nonce length
const HPKE_NENC = 32; // X25519 encapsulated key length
const GCM_TAG_LEN = 16;
const TEAM_ENVELOPE_LEN = 80; // enc (32B) || ct (32B) || tag (16B)

export interface TeamScope {
  instance: Uint8Array;
  team: Uint8Array;
  project?: Uint8Array;
}

export interface TeamEnvelopeContext {
  instance: Uint8Array;
  team: Uint8Array;
  project?: Uint8Array;
  epoch: number;
  recipient: Uint8Array;
  check: Uint8Array;
}

export interface TeamObjectContext {
  instance: Uint8Array;
  team: Uint8Array;
  project?: Uint8Array;
  type: number;
  id: Uint8Array;
  version: number;
  epoch: number;
}

export interface TeamDerivedRecoveryKeys {
  signSeed: Uint8Array;
  kemSecret: Uint8Array;
  signPublicKey: Uint8Array;
  kemPublicKey: Uint8Array;
}

function isBelowLittleEndian32(value: Uint8Array, limit: Uint8Array): boolean {
  if (value.length !== 32) {
    return false;
  }
  for (let i = 31; i >= 0; i--) {
    if (value[i] !== limit[i]) {
      return value[i] < limit[i];
    }
  }
  return false;
}

/**
 * Validates an X25519 KEM public key per Suite 1 section 1.1:
 * len == 32, high bit clear, little-endian u < 2^255 - 19, and not one of the
 * 5 canonical low-order points on Curve25519 / its quadratic twist.
 */
export function isValidTeamKemKey(publicKey: Uint8Array): boolean {
  if (publicKey.length !== 32) {
    return false;
  }
  if ((publicKey[31] & 0x80) !== 0) {
    return false;
  }
  if (!isBelowLittleEndian32(publicKey, CURVE25519_PRIME_LE)) {
    return false;
  }
  for (let i = 0; i < EXCLUDED_KEM_KEYS.length; i++) {
    if (bytesEqual(publicKey, EXCLUDED_KEM_KEYS[i])) {
      return false;
    }
  }
  return true;
}

/** RFC 5869 HKDF-Extract with SHA-256 via platform HMAC-SHA256. */
export async function hkdfSha256Extract(
  salt: Uint8Array,
  ikm: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const effectiveSalt = salt.length === 0 ? ZERO_SALT_32 : salt;
  return primitives.hmacSha256(effectiveSalt, ikm);
}

/** RFC 5869 HKDF-Expand with SHA-256 via platform HMAC-SHA256. */
export async function hkdfSha256Expand(
  prk: Uint8Array,
  info: Uint8Array,
  length: number,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  teamCryptoCheck(Number.isSafeInteger(length) && length >= 0 && length <= 255 * 32, 'invalid_format');
  if (length === 0) {
    return new Uint8Array(0);
  }
  const blocks = Math.ceil(length / 32);
  const out = new Uint8Array(length);
  let previous: Uint8Array = EMPTY_BYTES;
  let offset = 0;
  try {
    for (let i = 1; i <= blocks; i++) {
      const input = concatBytes([previous, info, new Uint8Array([i])]);
      let block: Uint8Array;
      try {
        block = await primitives.hmacSha256(prk, input);
      } finally {
        input.fill(0);
      }
      const take = Math.min(32, length - offset);
      out.set(block.subarray(0, take), offset);
      offset += take;
      if (previous.length > 0) {
        previous.fill(0);
      }
      previous = block;
    }
    return out;
  } catch (error) {
    out.fill(0);
    throw error as Error;
  } finally {
    if (previous.length > 0) {
      previous.fill(0);
    }
  }
}

/** RFC 5869 HKDF-SHA256 (empty salt maps to 32 zero bytes). */
export async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const prk = await hkdfSha256Extract(salt, ikm, primitives);
  try {
    return await hkdfSha256Expand(prk, info, length, primitives);
  } finally {
    prk.fill(0);
  }
}

function i2osp2(value: number): Uint8Array {
  teamCryptoCheck(Number.isSafeInteger(value) && value >= 0 && value <= 0xffff, 'invalid_format');
  return new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
}

async function labeledExtract(
  suiteId: Uint8Array,
  salt: Uint8Array,
  label: Uint8Array,
  ikm: Uint8Array,
  primitives: CryptoPrimitives
): Promise<Uint8Array> {
  const labeledIkm = concatBytes([HPKE_VERSION, suiteId, label, ikm]);
  try {
    return await hkdfSha256Extract(salt, labeledIkm, primitives);
  } finally {
    labeledIkm.fill(0);
  }
}

async function labeledExpand(
  suiteId: Uint8Array,
  prk: Uint8Array,
  label: Uint8Array,
  info: Uint8Array,
  length: number,
  primitives: CryptoPrimitives
): Promise<Uint8Array> {
  const labeledInfo = concatBytes([i2osp2(length), HPKE_VERSION, suiteId, label, info]);
  return hkdfSha256Expand(prk, labeledInfo, length, primitives);
}

async function dhkemExtractAndExpand(
  dh: Uint8Array,
  kemContext: Uint8Array,
  primitives: CryptoPrimitives
): Promise<Uint8Array> {
  const eaePrk = await labeledExtract(SUITE_ID_KEM, EMPTY_BYTES, LABEL_EAE_PRK, dh, primitives);
  try {
    return await labeledExpand(
      SUITE_ID_KEM,
      eaePrk,
      LABEL_SHARED_SECRET,
      kemContext,
      HPKE_NSECRET,
      primitives
    );
  } finally {
    eaePrk.fill(0);
  }
}

interface HpkeKeyScheduleResult {
  key: Uint8Array;
  baseNonce: Uint8Array;
}

async function hpkeKeyScheduleBase(
  sharedSecret: Uint8Array,
  info: Uint8Array,
  primitives: CryptoPrimitives
): Promise<HpkeKeyScheduleResult> {
  const pskIdHash = await labeledExtract(
    SUITE_ID_HPKE,
    EMPTY_BYTES,
    LABEL_PSK_ID_HASH,
    EMPTY_BYTES,
    primitives
  );
  const infoHash = await labeledExtract(SUITE_ID_HPKE, EMPTY_BYTES, LABEL_INFO_HASH, info, primitives);
  const context = concatBytes([MODE_BASE_BYTE, pskIdHash, infoHash]);
  const secret = await labeledExtract(
    SUITE_ID_HPKE,
    sharedSecret,
    LABEL_SECRET,
    EMPTY_BYTES,
    primitives
  );
  try {
    const key = await labeledExpand(SUITE_ID_HPKE, secret, LABEL_KEY, context, HPKE_NK, primitives);
    const baseNonce = await labeledExpand(
      SUITE_ID_HPKE,
      secret,
      LABEL_BASE_NONCE,
      context,
      HPKE_NN,
      primitives
    );
    return { key, baseNonce };
  } finally {
    secret.fill(0);
  }
}

async function hpkeSealWithEphemeral(
  recipientPublicKey: Uint8Array,
  ephemeral: X25519KeyPair,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  primitives: CryptoPrimitives
): Promise<Uint8Array> {
  teamCryptoCheck(isValidTeamKemKey(recipientPublicKey), 'invalid_envelope');
  const dh = await primitives.x25519(ephemeral.privateKey, recipientPublicKey);
  let sharedSecret: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  let nonce: Uint8Array | null = null;
  try {
    const kemContext = concatBytes([ephemeral.publicKey, recipientPublicKey]);
    sharedSecret = await dhkemExtractAndExpand(dh, kemContext, primitives);
    const schedule = await hpkeKeyScheduleBase(sharedSecret, info, primitives);
    key = schedule.key;
    nonce = schedule.baseNonce;
    const cipher = await primitives.aesGcm(key);
    const ct = await cipher.seal(nonce, plaintext, aad);
    return concatBytes([ephemeral.publicKey, ct]);
  } finally {
    dh.fill(0);
    if (sharedSecret !== null) sharedSecret.fill(0);
    if (key !== null) key.fill(0);
    if (nonce !== null) nonce.fill(0);
  }
}

/**
 * Single-shot RFC 9180 HPKE Base Mode Seal using DHKEM(X25519, HKDF-SHA256),
 * HKDF-SHA256, and AES-256-GCM. Returns `enc (32B) || ct || tag (16B)`.
 */
export async function hpkeSealBase(
  recipientPublicKey: Uint8Array,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const ephemeral = await primitives.generateX25519KeyPair();
  try {
    return await hpkeSealWithEphemeral(recipientPublicKey, ephemeral, info, aad, plaintext, primitives);
  } finally {
    ephemeral.privateKey.fill(0);
  }
}

/**
 * Test-only deterministic HPKE Base Mode Seal accepting a fixed 32-byte X25519
 * ephemeral secret to verify RFC 9180 and Suite 1 interoperability test vectors.
 */
export async function hpkeSealBaseDeterministicForTest(
  recipientPublicKey: Uint8Array,
  ephemeralPrivateKey: Uint8Array,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(ephemeralPrivateKey, 32);
  const ephemeral = await primitives.importX25519KeyPair(ephemeralPrivateKey);
  try {
    return await hpkeSealWithEphemeral(recipientPublicKey, ephemeral, info, aad, plaintext, primitives);
  } finally {
    ephemeral.privateKey.fill(0);
  }
}

/**
 * Single-shot RFC 9180 HPKE Base Mode Open using DHKEM(X25519, HKDF-SHA256),
 * HKDF-SHA256, and AES-256-GCM. Expects `enc (32B) || ct || tag (16B)`.
 */
export async function hpkeOpenBase(
  recipientPrivateKey: Uint8Array,
  info: Uint8Array,
  aad: Uint8Array,
  sealed: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  teamCryptoCheck(
    recipientPrivateKey.length === 32 && sealed.length >= HPKE_NENC + GCM_TAG_LEN,
    'invalid_envelope'
  );
  const enc = sealed.subarray(0, HPKE_NENC);
  const ct = sealed.subarray(HPKE_NENC);
  const skCopy = recipientPrivateKey.slice();
  let recipientPair: X25519KeyPair | null = null;
  let dh: Uint8Array | null = null;
  let sharedSecret: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  let nonce: Uint8Array | null = null;
  try {
    recipientPair = await primitives.importX25519KeyPair(skCopy);
    dh = await primitives.x25519(recipientPair.privateKey, enc);
    const kemContext = concatBytes([enc, recipientPair.publicKey]);
    sharedSecret = await dhkemExtractAndExpand(dh, kemContext, primitives);
    const schedule = await hpkeKeyScheduleBase(sharedSecret, info, primitives);
    key = schedule.key;
    nonce = schedule.baseNonce;
    const cipher = await primitives.aesGcm(key);
    return await cipher.open(nonce, ct, aad);
  } catch {
    throw new TeamCryptoError('invalid_envelope');
  } finally {
    skCopy.fill(0);
    if (recipientPair !== null) recipientPair.privateKey.fill(0);
    if (dh !== null) dh.fill(0);
    if (sharedSecret !== null) sharedSecret.fill(0);
    if (key !== null) key.fill(0);
    if (nonce !== null) nonce.fill(0);
  }
}

// ---------- Suite 1 domain helpers, envelopes, and AES-256-GCM objects ----------

export function teamDomainMessage(domain: string, payloadParts: ReadonlyArray<Uint8Array>): Uint8Array {
  const prefix = utf8Encode(`yuyu-team/v1/${domain}\0`);
  const parts: Uint8Array[] = [prefix];
  for (let i = 0; i < payloadParts.length; i++) {
    parts.push(payloadParts[i]);
  }
  return concatBytes(parts);
}

export async function teamDomainDigest(
  domain: string,
  payloadParts: ReadonlyArray<Uint8Array>,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  return primitives.sha256(teamDomainMessage(domain, payloadParts));
}

export async function teamDeriveKey(
  secret: Uint8Array,
  domain: string,
  payloadParts: ReadonlyArray<Uint8Array>,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  return hkdfSha256(secret, EMPTY_BYTES, teamDomainMessage(domain, payloadParts), 32, primitives);
}

function scopeCborValues(scope: TeamScope): ReadonlyArray<TeamCborValue | undefined> {
  return [
    TeamCborValue.bytes(checkTeamBytes(scope.instance, 16)),
    TeamCborValue.bytes(checkTeamBytes(scope.team, 16)),
    scope.project !== undefined
      ? TeamCborValue.bytes(checkTeamBytes(scope.project, 16))
      : undefined,
  ];
}

export async function teamKeyCheck(
  scope: TeamScope,
  epoch: number,
  key: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(key, 32);
  const scopeParts = scopeCborValues(scope);
  const fields = TeamCborValue.fields([
    scopeParts[0],
    scopeParts[1],
    scopeParts[2],
    TeamCborValue.uint(checkTeamUint(epoch, 1)),
  ]);
  return teamDeriveKey(key, 'key-check', [encodeTeamCbor(fields)], primitives);
}

export function teamEnvelopeInfo(ctx: TeamEnvelopeContext): Uint8Array {
  const scopeParts = scopeCborValues({
    instance: ctx.instance,
    team: ctx.team,
    project: ctx.project,
  });
  const fields = TeamCborValue.fields([
    scopeParts[0],
    scopeParts[1],
    scopeParts[2],
    TeamCborValue.uint(checkTeamUint(ctx.epoch, 1)),
    TeamCborValue.bytes(checkTeamBytes(ctx.recipient, 16)),
    TeamCborValue.bytes(checkTeamBytes(ctx.check, 32)),
  ]);
  return teamDomainMessage('envelope', [encodeTeamCbor(fields)]);
}

/** Seals a 32-byte TK_e or PK_e into a fixed 80-byte Suite 1 HPKE envelope. */
export async function sealTeamEnvelope(
  ctx: TeamEnvelopeContext,
  recipientKemPublicKey: Uint8Array,
  key: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const keyCopy = key.slice();
  try {
    teamCryptoCheck(isValidTeamKemKey(recipientKemPublicKey), 'invalid_envelope');
    const computedCheck = await teamKeyCheck(
      { instance: ctx.instance, team: ctx.team, project: ctx.project },
      ctx.epoch,
      keyCopy,
      primitives
    );
    teamCryptoCheck(bytesEqual(computedCheck, ctx.check), 'invalid_envelope');
    const info = teamEnvelopeInfo(ctx);
    const sealed = await hpkeSealBase(recipientKemPublicKey, info, EMPTY_BYTES, keyCopy, primitives);
    teamCryptoCheck(sealed.length === TEAM_ENVELOPE_LEN, 'invalid_envelope');
    return sealed;
  } catch {
    throw new TeamCryptoError('invalid_envelope');
  } finally {
    keyCopy.fill(0);
  }
}

/** Opens a fixed 80-byte Suite 1 HPKE envelope and verifies `key_check`. */
export async function openTeamEnvelope(
  ctx: TeamEnvelopeContext,
  recipientKemPrivateKey: Uint8Array,
  sealed: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const skCopy = recipientKemPrivateKey.slice();
  try {
    teamCryptoCheck(sealed.length === TEAM_ENVELOPE_LEN, 'invalid_envelope');
    const instanceSnap = ctx.instance.slice();
    const teamSnap = ctx.team.slice();
    const projectSnap = ctx.project !== undefined ? ctx.project.slice() : undefined;
    const recipientSnap = ctx.recipient.slice();
    const checkSnap = ctx.check.slice();
    const epochSnap = ctx.epoch;
    const info = teamEnvelopeInfo({
      instance: instanceSnap,
      team: teamSnap,
      project: projectSnap,
      epoch: epochSnap,
      recipient: recipientSnap,
      check: checkSnap,
    });
    const key = await hpkeOpenBase(skCopy, info, EMPTY_BYTES, sealed, primitives);
    if (key.length !== 32) {
      key.fill(0);
      throw new TeamCryptoError('invalid_envelope');
    }
    const computed = await teamKeyCheck(
      { instance: instanceSnap, team: teamSnap, project: projectSnap },
      epochSnap,
      key,
      primitives
    );
    if (!bytesEqual(computed, checkSnap)) {
      key.fill(0);
      throw new TeamCryptoError('invalid_envelope');
    }
    return key;
  } catch {
    throw new TeamCryptoError('invalid_envelope');
  } finally {
    skCopy.fill(0);
  }
}

export async function teamRecipientsHash(
  deviceIds: ReadonlyArray<Uint8Array>,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  const cborItems: TeamCborValue[] = [];
  for (let i = 0; i < deviceIds.length; i++) {
    const id = checkTeamBytes(deviceIds[i], 16);
    if (i > 0) {
      teamCryptoCheck(compareUnsignedBytes(deviceIds[i - 1], id) < 0, 'invalid_format');
    }
    cborItems.push(TeamCborValue.bytes(id));
  }
  return teamDomainDigest('recipients', [encodeTeamCbor(TeamCborValue.array(cborItems))], primitives);
}

export async function teamDeviceId(
  signPublicKey: Uint8Array,
  kemPublicKey: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(signPublicKey, 32);
  checkTeamBytes(kemPublicKey, 32);
  const full = await teamDomainDigest('device-id', [signPublicKey, kemPublicKey], primitives);
  return full.slice(0, 16);
}

export function formatTeamNumericCode(hash32: Uint8Array, groups: number): string {
  checkTeamBytes(hash32, 32);
  teamCryptoCheck(groups >= 1 && groups <= 6, 'invalid_format');
  const parts: string[] = [];
  for (let i = 0; i < groups; i++) {
    const off = i * 5;
    let value = 0;
    for (let j = 0; j < 5; j++) {
      value = value * 256 + hash32[off + j];
    }
    parts.push(String(value % 100000).padStart(5, '0'));
  }
  return parts.join(' ');
}

export async function teamFingerprint(
  signPublicKey: Uint8Array,
  kemPublicKey: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<string> {
  checkTeamBytes(signPublicKey, 32);
  checkTeamBytes(kemPublicKey, 32);
  const hash = await teamDomainDigest('fingerprint', [signPublicKey, kemPublicKey], primitives);
  return formatTeamNumericCode(hash, 6);
}

export async function deriveTeamRecoveryKeys(
  seed: Uint8Array,
  kind: number,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamDerivedRecoveryKeys> {
  checkTeamBytes(seed, 32);
  checkTeamUint(kind, 3, 5);
  const seedCopy = seed.slice();
  const kindByte = new Uint8Array([kind]);
  let signSeed: Uint8Array | null = null;
  let kemSecret: Uint8Array | null = null;
  let signPair: Ed25519KeyPair | null = null;
  let kemPair: X25519KeyPair | null = null;
  try {
    signSeed = await teamDeriveKey(seedCopy, 'recovery/sign', [kindByte], primitives);
    kemSecret = await teamDeriveKey(seedCopy, 'recovery/kem', [kindByte], primitives);
    signPair = await primitives.importEd25519KeyPair(signSeed);
    kemPair = await primitives.importX25519KeyPair(kemSecret);
    return {
      signSeed,
      kemSecret,
      signPublicKey: signPair.publicKey,
      kemPublicKey: kemPair.publicKey,
    };
  } catch (error) {
    if (signSeed !== null) signSeed.fill(0);
    if (kemSecret !== null) kemSecret.fill(0);
    throw error as Error;
  } finally {
    seedCopy.fill(0);
    if (signPair !== null) signPair.seed.fill(0);
    if (kemPair !== null) kemPair.privateKey.fill(0);
  }
}

// ---------- ISO/IEC 7816-4 padding and AES-256-GCM object / DEK primitives ----------

function objectMaxPaddedLength(objectType: number): number {
  checkTeamUint(objectType, 1, 5);
  return objectType === 3 ? 256 * 1024 : 32 * 1024;
}

function iso7816Bucket(size: number): number {
  teamCryptoCheck(Number.isSafeInteger(size) && size > 0, 'invalid_format');
  if (size <= 4096) {
    return Math.ceil(size / 256) * 256;
  }
  if (size <= 65536) {
    return Math.ceil(size / 1024) * 1024;
  }
  return Math.ceil(size / 16384) * 16384;
}

export function padIso7816(plaintext: Uint8Array, objectType: number): Uint8Array {
  const maxLen = objectMaxPaddedLength(objectType);
  const paddedLen = iso7816Bucket(plaintext.length + 1);
  teamCryptoCheck(paddedLen <= maxLen, 'invalid_object');
  const out = new Uint8Array(paddedLen);
  out.set(plaintext, 0);
  out[plaintext.length] = 0x80;
  return out;
}

export function unpadIso7816(padded: Uint8Array, objectType: number): Uint8Array {
  const maxLen = objectMaxPaddedLength(objectType);
  teamCryptoCheck(
    padded.length > 0 &&
      padded.length <= maxLen &&
      padded.length % 256 === 0,
    'invalid_object'
  );
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0) {
    i -= 1;
  }
  teamCryptoCheck(i >= 0 && padded[i] === 0x80, 'invalid_object');
  const plain = padded.slice(0, i);
  teamCryptoCheck(iso7816Bucket(plain.length + 1) === padded.length, 'invalid_object');
  return plain;
}

export function teamWrapAad(ctx: TeamObjectContext): Uint8Array {
  const fields = TeamCborValue.fields([
    TeamCborValue.uint(1),
    TeamCborValue.bytes(checkTeamBytes(ctx.instance, 16)),
    TeamCborValue.bytes(checkTeamBytes(ctx.team, 16)),
    ctx.project !== undefined ? TeamCborValue.bytes(checkTeamBytes(ctx.project, 16)) : undefined,
    TeamCborValue.uint(checkTeamUint(ctx.type, 1, 5)),
    TeamCborValue.bytes(checkTeamBytes(ctx.id, 16)),
    TeamCborValue.uint(checkTeamUint(ctx.version, 1)),
    TeamCborValue.uint(checkTeamUint(ctx.epoch, 1)),
  ]);
  return teamDomainMessage('wrap', [encodeTeamCbor(fields)]);
}

export function teamObjectAad(header: Uint8Array): Uint8Array {
  return teamDomainMessage('object', [header]);
}

export async function wrapTeamDek(
  key: Uint8Array,
  nonce: Uint8Array,
  dek: Uint8Array,
  aad: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(key, 32);
  checkTeamBytes(nonce, 12);
  checkTeamBytes(dek, 32);
  const cipher = await primitives.aesGcm(key);
  return cipher.seal(nonce, dek, aad);
}

export async function unwrapTeamDek(
  key: Uint8Array,
  nonce: Uint8Array,
  wrapped: Uint8Array,
  aad: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  try {
    checkTeamBytes(key, 32);
    checkTeamBytes(nonce, 12);
    checkTeamBytes(wrapped, 48);
    const cipher = await primitives.aesGcm(key);
    return await cipher.open(nonce, wrapped, aad);
  } catch {
    throw new TeamCryptoError('invalid_object');
  }
}

export async function encryptTeamObject(
  dek: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  plaintext: Uint8Array,
  objectType: number,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(dek, 32);
  checkTeamBytes(nonce, 12);
  checkTeamUint(objectType, 1, 5);
  const padded = padIso7816(plaintext, objectType);
  try {
    const cipher = await primitives.aesGcm(dek);
    return await cipher.seal(nonce, padded, teamObjectAad(header));
  } finally {
    padded.fill(0);
  }
}

export async function decryptTeamObject(
  dek: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  ciphertext: Uint8Array,
  objectType: number,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  let padded: Uint8Array | null = null;
  try {
    checkTeamBytes(dek, 32);
    checkTeamBytes(nonce, 12);
    checkTeamUint(objectType, 1, 5);
    const cipher = await primitives.aesGcm(dek);
    padded = await cipher.open(nonce, ciphertext, teamObjectAad(header));
    return unpadIso7816(padded, objectType);
  } catch {
    throw new TeamCryptoError('invalid_object');
  } finally {
    if (padded !== null) padded.fill(0);
  }
}
