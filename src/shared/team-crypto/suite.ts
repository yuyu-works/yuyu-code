import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { concatBytes, hexToBytes, randomBytes } from '@noble/hashes/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { check, encode, fields, bytes, uint, list, map, decode, type Value } from './cbor'

export type Scope = { instance: Uint8Array; team: Uint8Array; project?: Uint8Array }
export type Head = [number, Uint8Array]
export type Keys = { sign: Uint8Array; kem: Uint8Array }
export type Signed = { body: Uint8Array; signature: Uint8Array }
export function scopeValues(s: Scope): [Uint8Array, Uint8Array, Uint8Array | undefined] {
  return [
    bytes(s.instance, 16),
    bytes(s.team, 16),
    s.project === undefined ? undefined : bytes(s.project, 16),
  ]
}
export function head(value: Value | undefined): Head {
  const pair = list(value, 2, 2)
  return [uint(pair[0]), bytes(pair[1], 32)]
}
export function matches(left: Head, right: Head | undefined) {
  return !!right && left[0] === right[0] && equalBytes(left[1], right[1])
}
export function sameScope(a: Scope, b: Scope) {
  return (
    equalBytes(a.instance, b.instance) &&
    equalBytes(a.team, b.team) &&
    (a.project === undefined
      ? b.project === undefined
      : !!b.project && equalBytes(a.project, b.project))
  )
}

export function message(domain: string, ...payload: Uint8Array[]) {
  return concatBytes(new TextEncoder().encode('yuyu-team/v1/' + domain + '\0'), ...payload)
}
export function digest(domain: string, ...payload: Uint8Array[]) {
  return sha256(message(domain, ...payload))
}
export function derive(secret: Uint8Array, domain: string, ...payload: Uint8Array[]) {
  return hkdf(sha256, secret, new Uint8Array(), message(domain, ...payload), 32)
}
export function keyCheck(s: Scope, epoch: number, key: Uint8Array) {
  return derive(bytes(key, 32), 'key-check', encode(fields(...scopeValues(s), uint(epoch, 1))))
}
export function compare(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}
const prime = hexToBytes('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f')
const order = hexToBytes('edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010')
const excluded = [
  new Uint8Array(32),
  Uint8Array.of(1, ...new Uint8Array(31)),
  hexToBytes('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'),
  hexToBytes('e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800'),
  hexToBytes('5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157'),
]
function below(b: Uint8Array, limit: Uint8Array) {
  if (b.length !== 32) return false
  for (let i = 31; i >= 0; i--) if (b[i] !== limit[i]) return b[i] < limit[i]
  return false
}
export function validKEMKey(b: Uint8Array) {
  return below(b, prime) && !excluded.some((x) => equalBytes(b, x))
}
export function validSigningKey(b: Uint8Array) {
  if (b.length !== 32) return false
  try {
    const y = Uint8Array.from(b)
    y[31] &= 127
    if (!below(y, prime)) return false
    const p = ed25519.Point.fromBytes(b, false)
    return !p.is0() && p.isTorsionFree()
  } catch {
    return false
  }
}
export function keys(sign: Value | undefined, kem: Value | undefined): Keys {
  const k = { sign: bytes(sign, 32), kem: bytes(kem, 32) }
  check(validSigningKey(k.sign) && validKEMKey(k.kem))
  return k
}
export function deviceID(k: Keys) {
  return digest('device-id', k.sign, k.kem).slice(0, 16)
}
export function generateDevice() {
  const seed = randomBytes(32),
    secret = randomBytes(32)
  return { seed, secret, sign: ed25519.getPublicKey(seed), kem: x25519.getPublicKey(secret) }
}
export function recipientsHash(ids: Uint8Array[]) {
  const sorted = ids
  sorted.forEach((v, i) => check(bytes(v, 16) && (i === 0 || compare(sorted[i - 1], v) < 0)))
  return digest('recipients', encode(sorted))
}

export function verify(pk: Uint8Array, input: Uint8Array, sig: Uint8Array) {
  if (
    sig.length !== 64 ||
    !below(sig.subarray(32), order) ||
    !validSigningKey(pk) ||
    !validSigningKey(sig.subarray(0, 32))
  )
    return false
  try {
    return ed25519.verify(sig, input, pk, { zip215: false })
  } catch {
    return false
  }
}
export type SignedDomain =
  | 'commit'
  | 'enroll-request'
  | 'transfer-accept'
  | 'rewrap-sig'
  | 'task-event'
  | 'exec-auth'
  | 'request'
export function signBytes(domain: SignedDomain, body: Uint8Array, seed: Uint8Array): Signed {
  return { body, signature: ed25519.sign(message(domain, body), bytes(seed, 32)) }
}
export function signBody(domain: SignedDomain, value: Value, seed: Uint8Array): Signed {
  return signBytes(domain, encode(value), seed)
}
export function parseSigned(raw: Uint8Array): Signed {
  const m = map(decode(raw), [0, 1])
  return { body: bytes(m.get(0)), signature: bytes(m.get(1), 64) }
}
export function verifyReceipt(scope: Scope, h: Head, sig: Uint8Array, publicKeys: Uint8Array[]) {
  const [seq, hash] = head(h)
  const input = message('receipt', encode(fields(...scopeValues(scope), seq, hash)))
  check(
    publicKeys.some((pk) => verify(pk, input, sig)),
    'invalid_receipt',
  )
}
export function uuid(value: Value | undefined) {
  const id = bytes(value, 16)
  check(id[6] >> 4 === 4 && id[8] >> 6 === 2)
  return id
}
