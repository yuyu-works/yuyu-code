import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { bytes, fields, map, uint, decode, encode, check } from './cbor'
import {
  type Keys,
  type Signed,
  type Head,
  keys,
  uuid,
  verify,
  derive,
  digest,
  message,
  signBody,
} from './suite'

function digits(d: Uint8Array, count: number) {
  const parts: string[] = []
  for (let i = 0; i < count; i++) {
    let n = 0
    for (const v of d.subarray(i * 5, i * 5 + 5)) n = n * 256 + v
    parts.push(String(n % 100000).padStart(5, '0'))
  }
  return parts.join(' ')
}
export function fingerprint(k: Keys) {
  return digits(digest('fingerprint', k.sign, k.kem), 6)
}
export function nonceCommit(n: Uint8Array) {
  return digest('sas-commit', bytes(n, 16))
}

type Applicant = Keys & {
  instance: Uint8Array
  team: Uint8Array
  account: Uint8Array
  kind: number
}
type Enrollment = Applicant & {
  request: Uint8Array
  commitment: Uint8Array
  invite?: Uint8Array
  mac?: Uint8Array
}
export function signEnrollment(e: Enrollment, seed: Uint8Array) {
  const record = signBody(
    'enroll-request',
    fields(
      e.instance,
      e.team,
      e.account,
      e.sign,
      e.kem,
      e.kind,
      e.commitment,
      e.request,
      e.invite,
      e.mac,
    ),
    seed,
  )
  verifyEnrollment(record)
  return record
}
export function verifyEnrollment(record: Signed): Enrollment {
  const m = map(decode(record.body), [0, 1, 2, 3, 4, 5, 6, 7], [8, 9])
  check(!m.has(9) || m.has(8))
  const k = keys(m.get(3), m.get(4))
  check(
    verify(k.sign, message('enroll-request', record.body), record.signature),
    'invalid_signature',
  )
  return {
    ...k,
    instance: bytes(m.get(0), 16),
    team: bytes(m.get(1), 16),
    account: bytes(m.get(2), 16),
    kind: uint(m.get(5), 1, 2),
    commitment: bytes(m.get(6), 32),
    request: uuid(m.get(7)),
    invite: m.has(8) ? bytes(m.get(8), 16) : undefined,
    mac: m.has(9) ? bytes(m.get(9), 32) : undefined,
  }
}
export function safetyCode(
  e: Enrollment,
  reveal: Uint8Array,
  approver: Keys,
  locked: Uint8Array,
  challenge: Uint8Array,
) {
  check(
    equalBytes(nonceCommit(reveal), e.commitment) && equalBytes(bytes(locked, 16), challenge),
    'invalid_signature',
  )
  keys(approver.sign, approver.kem)
  return digits(
    digest(
      'sas',
      encode(
        fields(
          e.instance,
          e.team,
          e.account,
          [e.sign, e.kem, reveal],
          [approver.sign, approver.kem, locked],
        ),
      ),
    ),
    3,
  )
}
export function confirmCode(code: string, groups: string[]) {
  check(
    groups.length === 3 &&
      groups.every((g) => /^[0-9]{5}$/.test(g)) &&
      equalBytes(new TextEncoder().encode(groups.join(' ')), new TextEncoder().encode(code)),
    'invalid_signature',
  )
}
export function enrollMac(e: Applicant, invite: Uint8Array, secret: Uint8Array) {
  const key = derive(bytes(secret, 16), 'enroll-key')
  try {
    return hmac(
      sha256,
      key,
      message(
        'enroll-mac',
        encode(
          fields(
            bytes(e.instance, 16),
            bytes(e.team, 16),
            bytes(invite, 16),
            bytes(e.account, 16),
            bytes(e.sign, 32),
            bytes(e.kem, 32),
            uint(e.kind, 1, 2),
          ),
        ),
      ),
    )
  } finally {
    key.fill(0)
  }
}
export function verifyInvite(
  e: Enrollment,
  invite: Uint8Array,
  target: Uint8Array,
  secret: Uint8Array,
) {
  check(
    e.invite &&
      e.mac &&
      equalBytes(e.invite, invite) &&
      equalBytes(target, e.account) &&
      equalBytes(e.mac, enrollMac(e, invite, secret)),
    'invalid_signature',
  )
}
function base64url(s: string, len: number) {
  check(s.length === Math.ceil((len * 8) / 6) && /^[A-Za-z0-9_-]+$/.test(s))
  const data = atob(
    s.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (s.length % 4)) % 4),
  )
  check(btoa(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') === s)
  return Uint8Array.from(data, (c) => c.charCodeAt(0))
}
// Call only in the native client, with an explicitly selected instance.
export function parseInvite(input: string, instance: string, directed: boolean) {
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(instance))
  const prefix = 'yuyu://team/invite/' + instance + '#'
  const parts = (input.startsWith(prefix) ? input.slice(prefix.length) : input).split('.')
  const token = base64url(parts[0], 32)
  if (parts.length === 1) return { token, method: 4 as const }
  check(directed && parts.length === 4 && /^(0|[1-9][0-9]*)$/.test(parts[2]))
  const anchor: Head = [uint(Number(parts[2])), base64url(parts[3], 32)]
  return { token, method: 3 as const, secret: base64url(parts[1], 16), anchor }
}

export function recovery(seed: Uint8Array, kind: 3 | 4 | 5) {
  const payload = Uint8Array.of(uint(kind, 3, 5))
  const signSeed = derive(bytes(seed, 32), 'recovery/sign', payload),
    secret = derive(seed, 'recovery/kem', payload)
  return {
    signSeed,
    secret,
    sign: ed25519.getPublicKey(signSeed),
    kem: x25519.getPublicKey(secret),
  }
}
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export function recoveryCode(seed: Uint8Array, kind: 3 | 4) {
  const prefix = kind === 3 ? 'YTRK' : 'YPRK'
  const raw = concatBytes(Uint8Array.of(16 + uint(kind, 3, 4)), bytes(seed, 32))
  const data = concatBytes(raw, digest('recovery-code', raw).slice(0, 2))
  let out = prefix,
    bits = 0,
    n = 0
  for (const b of data) {
    n = n * 256 + b
    bits += 8
    while (bits >= 5) {
      bits -= 5
      if (out.length % 5 === 4) out += '-'
      out += alphabet[n >> bits]
      n &= (1 << bits) - 1
    }
  }
  data.fill(0)
  raw.fill(0)
  return out
}
export function decodeCode(input: string, kind: 3 | 4) {
  const s = input.replace(/[\s-]/g, '').replace(/[a-z]/g, (c) => c.toUpperCase())
  check(!s.startsWith('YCRS'), 'offline_only')
  check(s.length === 60 && s.startsWith(kind === 3 ? 'YTRK' : 'YPRK'))
  const data = new Uint8Array(35)
  try {
    let bits = 0,
      n = 0,
      pos = 0
    for (const c of s.slice(4)) {
      const i = alphabet.indexOf(c)
      check(i >= 0)
      n = n * 32 + i
      bits += 5
      if (bits >= 8) {
        bits -= 8
        data[pos++] = n >> bits
        n &= (1 << bits) - 1
      }
    }
    check(
      data[0] === 16 + kind &&
        equalBytes(data.subarray(33), digest('recovery-code', data.subarray(0, 33)).subarray(0, 2)),
    )
    return data.slice(1, 33)
  } finally {
    data.fill(0)
  }
}
