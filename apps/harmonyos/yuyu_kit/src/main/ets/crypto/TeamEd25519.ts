// Team key protocol Suite 1 Ed25519 signing, verification, and strict prime-order
// subgroup checks ([L]P = O). Uses the platform CryptoPrimitives (@kit.CryptoArchitectureKit
// on HarmonyOS, WebCrypto in Node tests) for signing/verification while enforcing canonical
// encoding and torsion-free prime-order validation on public inputs in pure ArkTS.

import { encodeHex } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives } from './Primitives';
import { checkTeamBytes } from './TeamCbor';

const ED25519_P: bigint = (1n << 255n) - 19n;
const ED25519_L: bigint = (1n << 252n) + 27742317777372353535851937790883648493n;
// d = -121665 / 121666 mod p
const ED25519_D: bigint =
  37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const ED25519_2D: bigint = (ED25519_D * 2n) % ED25519_P;
// sqrt(-1) = 2^((p - 1) / 4) mod p
const ED25519_SQRT_M1: bigint =
  19681161376707505956807079304988542015446066515923890162744021073123829784752n;
// (p - 5) / 8 for RFC 8032 section 5.1.3 square-root computation
const ED25519_P_MINUS_5_DIV_8: bigint = (ED25519_P - 5n) >> 3n;

// The 5 y-coordinates of the 8 small-order torsion points on Ed25519 (little-endian hex in spec 1.1).
const SMALL_ORDER_Y: ReadonlyArray<bigint> = [
  0n,
  1n,
  ED25519_P - 1n,
  // 0xc7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a (LE)
  0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n,
  // 0x26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05 (LE)
  0x05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826n,
];

interface ExtendedPoint {
  x: bigint;
  y: bigint;
  z: bigint;
  t: bigint;
}

function modP(value: bigint): bigint {
  const rem = value % ED25519_P;
  return rem < 0n ? rem + ED25519_P : rem;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = modP(base);
  let e = exponent;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % modulus;
    }
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function readLittleEndian32(bytes: Uint8Array, maskTopBit: boolean): bigint {
  let acc = 0n;
  for (let i = 31; i >= 0; i--) {
    let byte = bytes[i];
    if (maskTopBit && i === 31) {
      byte &= 0x7f;
    }
    acc = (acc << 8n) | BigInt(byte);
  }
  return acc;
}

function isSmallOrderY(y: bigint): boolean {
  for (let i = 0; i < SMALL_ORDER_Y.length; i++) {
    if (y === SMALL_ORDER_Y[i]) {
      return true;
    }
  }
  return false;
}

function decompressEd25519Point(encoded: Uint8Array): ExtendedPoint | null {
  if (encoded.length !== 32) {
    return null;
  }
  const signBit = (encoded[31] >>> 7) & 1;
  const y = readLittleEndian32(encoded, true);
  if (y >= ED25519_P || isSmallOrderY(y)) {
    return null;
  }

  const y2 = (y * y) % ED25519_P;
  const u = modP(y2 - 1n);
  const v = (ED25519_D * y2 + 1n) % ED25519_P;

  // Candidate x = u * v^3 * (u * v^7)^((p - 5) / 8) mod p (RFC 8032 section 5.1.3).
  const v2 = (v * v) % ED25519_P;
  const v3 = (v2 * v) % ED25519_P;
  const v7 = (v3 * v3 % ED25519_P) * v % ED25519_P;
  const uv3 = (u * v3) % ED25519_P;
  const uv7 = (u * v7) % ED25519_P;
  let x = (uv3 * modPow(uv7, ED25519_P_MINUS_5_DIV_8, ED25519_P)) % ED25519_P;

  const vx2 = (v * ((x * x) % ED25519_P)) % ED25519_P;
  if (vx2 !== u) {
    if (vx2 !== modP(-u)) {
      return null;
    }
    x = (x * ED25519_SQRT_M1) % ED25519_P;
    const check = (v * ((x * x) % ED25519_P)) % ED25519_P;
    if (check !== u) {
      return null;
    }
  }

  if (x === 0n && signBit === 1) {
    return null;
  }
  if ((x & 1n) !== BigInt(signBit)) {
    x = ED25519_P - x;
  }

  return {
    x,
    y,
    z: 1n,
    t: (x * y) % ED25519_P,
  };
}

// Complete extended twisted Edwards addition for a = -1 (RFC 8032 section 5.1.4).
function addExtended(p1: ExtendedPoint, p2: ExtendedPoint): ExtendedPoint {
  const a = modP((p1.y - p1.x) * (p2.y - p2.x));
  const b = modP((p1.y + p1.x) * (p2.y + p2.x));
  const c = (((p1.t * ED25519_2D) % ED25519_P) * p2.t) % ED25519_P;
  const d = (((p1.z * 2n) % ED25519_P) * p2.z) % ED25519_P;
  const e = modP(b - a);
  const f = modP(d - c);
  const g = modP(d + c);
  const h = modP(b + a);
  return {
    x: (e * f) % ED25519_P,
    y: (g * h) % ED25519_P,
    z: (f * g) % ED25519_P,
    t: (e * h) % ED25519_P,
  };
}

// Extended twisted Edwards doubling for a = -1 (RFC 8032 section 5.1.4).
function doubleExtended(p1: ExtendedPoint): ExtendedPoint {
  const a = (p1.x * p1.x) % ED25519_P;
  const b = (p1.y * p1.y) % ED25519_P;
  const c = (2n * ((p1.z * p1.z) % ED25519_P)) % ED25519_P;
  const h = (a + b) % ED25519_P;
  const xPlusY = (p1.x + p1.y) % ED25519_P;
  const e = modP(h - ((xPlusY * xPlusY) % ED25519_P));
  const g = modP(a - b);
  const f = modP(c + g);
  return {
    x: (e * f) % ED25519_P,
    y: (g * h) % ED25519_P,
    z: (f * g) % ED25519_P,
    t: (e * h) % ED25519_P,
  };
}

function isIdentity(point: ExtendedPoint): boolean {
  return point.x === 0n && point.y === point.z && point.z !== 0n;
}

// Computes [scalar]P for public curve points (used solely for [L]P subgroup membership).
function scalarMultiplyPublic(point: ExtendedPoint, scalar: bigint): ExtendedPoint {
  let acc: ExtendedPoint = { x: 0n, y: 1n, z: 1n, t: 0n };
  let addend: ExtendedPoint = point;
  let k = scalar;
  while (k > 0n) {
    if ((k & 1n) === 1n) {
      acc = addExtended(acc, addend);
    }
    addend = doubleExtended(addend);
    k >>= 1n;
  }
  return acc;
}

/**
 * Validates that a 32-byte Ed25519 public point (signing key A or signature commitment R)
 * is canonically encoded, lies on Ed25519, is not a small-order torsion point, and belongs
 * to the prime-order subgroup ([L]P = O).
 */
function isPrimeOrderPoint(encoded: Uint8Array): boolean {
  const point = decompressEd25519Point(encoded);
  if (point === null) {
    return false;
  }
  const multiple = scalarMultiplyPublic(point, ED25519_L);
  return isIdentity(multiple);
}

const MAX_VALID_KEYS = 1024;

/** The keys that passed. A key signs many things, and checking it takes longer than checking a signature with it. */
const validKeys = new Set<string>();

/** Whether a signing key is a point as above. The answer for a key never changes, so it is only worked out once. */
export function isValidTeamSigningKey(encoded: Uint8Array): boolean {
  const key = encodeHex(encoded);
  if (validKeys.has(key)) {
    return true;
  }
  if (!isPrimeOrderPoint(encoded)) {
    return false;
  }
  if (validKeys.size >= MAX_VALID_KEYS) {
    validKeys.clear();
  }
  validKeys.add(key);
  return true;
}

/** Signs a message with a 32-byte Ed25519 seed via the active platform CryptoPrimitives. */
export async function teamEd25519Sign(
  seed: Uint8Array,
  message: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  checkTeamBytes(seed, 32);
  return primitives.ed25519Sign(seed, message);
}

/**
 * Verifies an Ed25519 signature under Suite 1 prime-order rules:
 * 1. len(A) == 32 and len(sig) == 64;
 * 2. S < L;
 * 3. A and R are canonical, non-small-order points in the prime-order subgroup ([L]A = O, [L]R = O);
 * 4. Platform Ed25519 verification passes.
 */
export async function teamEd25519Verify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) {
    return false;
  }
  const s = readLittleEndian32(signature.subarray(32, 64), false);
  if (s >= ED25519_L) {
    return false;
  }
  if (!isValidTeamSigningKey(publicKey)) {
    return false;
  }
  if (!isPrimeOrderPoint(signature.subarray(0, 32))) {
    return false;
  }
  try {
    return await primitives.ed25519Verify(publicKey, signature, message);
  } catch {
    return false;
  }
}
