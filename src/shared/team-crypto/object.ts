import { gcm } from '@noble/ciphers/aes.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes, bytesToHex as hex, concatBytes } from '@noble/hashes/utils.js'
import {
  bytes,
  check,
  encode,
  fields,
  ProtocolError,
  uint,
  decode,
  map,
  list,
  type Value,
} from './cbor'
import {
  type Scope,
  message,
  head,
  matches,
  sameScope,
  verify,
  signBody,
  type Head,
  type Signed,
} from './suite'
import { type State, type Publication, validObjectID, manager, lead } from './chain'

export type ObjectContext = Scope & { type: number; id: Uint8Array; version: number; epoch: number }
export function wrapAAD(ctx: ObjectContext) {
  return message(
    'wrap',
    encode(
      fields(1, ctx.instance, ctx.team, ctx.project, ctx.type, ctx.id, ctx.version, ctx.epoch),
    ),
  )
}
export function objectAAD(header: Uint8Array) {
  return message('object', header)
}
export function objectDigest(header: Uint8Array, ciphertext: Uint8Array) {
  return sha256(concatBytes(header, ciphertext))
}
function bucket(size: number) {
  check(Number.isSafeInteger(size) && size > 0)
  if (size <= 4096) return Math.ceil(size / 256) * 256
  if (size <= 65536) return Math.ceil(size / 1024) * 1024
  return Math.ceil(size / 16384) * 16384
}
export function pad7816(plain: Uint8Array, type: number) {
  const length = bucket(plain.length + 1)
  check(length <= (type === 3 ? 256 << 10 : 32 << 10), 'invalid_object')
  const out = new Uint8Array(length)
  out.set(plain)
  out[plain.length] = 0x80
  return out
}
export function unpad7816(padded: Uint8Array, type: number) {
  check(
    padded.length > 0 &&
      padded.length <= (type === 3 ? 256 << 10 : 32 << 10) &&
      padded.length % 256 === 0,
  )
  let i = padded.length - 1
  while (i >= 0 && padded[i] === 0) i--
  check(i >= 0 && padded[i] === 0x80, 'invalid_object')
  const plain = padded.slice(0, i)
  check(bucket(plain.length + 1) === padded.length, 'invalid_object')
  return plain
}
export function wrapDEK(key: Uint8Array, nonce: Uint8Array, dek: Uint8Array, aad: Uint8Array) {
  const cipher = gcm(bytes(key, 32), bytes(nonce, 12), aad)
  return cipher.encrypt(bytes(dek, 32))
}
export function unwrapDEK(
  key: Uint8Array,
  nonce: Uint8Array,
  wrapped: Uint8Array,
  aad: Uint8Array,
) {
  try {
    return gcm(bytes(key, 32), bytes(nonce, 12), aad).decrypt(bytes(wrapped, 48))
  } catch {
    throw new ProtocolError('invalid_object')
  }
}
export function encryptObject(
  dek: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  plain: Uint8Array,
  type: number,
) {
  return gcm(bytes(dek, 32), bytes(nonce, 12), objectAAD(header)).encrypt(pad7816(plain, type))
}
export function decryptObject(
  dek: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  ciphertext: Uint8Array,
  type: number,
) {
  try {
    return unpad7816(
      gcm(bytes(dek, 32), bytes(nonce, 12), objectAAD(header)).decrypt(ciphertext),
      type,
    )
  } catch {
    throw new ProtocolError('invalid_object')
  }
}

export function payload(type: number, raw: Uint8Array) {
  const v = decode(raw, true)
  function text(item: Value | undefined, min: number, max: number) {
    check(typeof item === 'string')
    const size = new TextEncoder().encode(item).length
    check(size >= min && size <= max)
    return item
  }
  if (type === 1) {
    const m = map(v, [0], [1])
    text(m.get(0), 1, 128)
    if (m.has(1)) text(m.get(1), 0, 2048)
  } else if (type === 2) {
    const m = map(v, [0, 1], [2, 3, 4])
    uint(m.get(0), 1, 4)
    const url = text(m.get(1), 1, 1024)
    check(!/[?#@]/.test(url))
    for (const k of [2, 3, 4]) if (m.has(k)) text(m.get(k), 1, k === 4 ? 128 : 256)
  } else if (type === 3) {
    const m = map(v, [0, 1, 2], [3])
    uint(m.get(0), 1, 2)
    text(m.get(1), 1, 128)
    text(m.get(2), 0, 256 << 10)
    if (m.has(3)) text(m.get(3), 0, 512)
  } else {
    check(type === 4 || type === 5)
    for (const entry of list(map(v, [0]).get(0))) {
      const row = list(entry, type, type)
      bytes(row[0], 16)
      uint(row[1], 1, 2)
      uint(row[2], 1)
      if (type === 4) bytes(row[3], 32)
      else {
        uint(row[3], 1, 4)
        uint(row[4], 1, 2)
      }
    }
  }
  return v
}

function author(state: State, team: State | undefined, record: Signed, rewrap: boolean) {
  check(!state.recovering, 'commit_forbidden')
  const m = map(
    decode(record.body),
    [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, ...(rewrap ? [] : [13])],
    [3, 10],
  )
  const ctx = {
    instance: bytes(m.get(1), 16),
    team: bytes(m.get(2), 16),
    project: m.has(3) ? bytes(m.get(3), 16) : undefined,
    type: uint(m.get(4), 1, 5),
    id: bytes(m.get(5), 16),
    version: uint(m.get(6), 1),
    epoch: uint(m.get(7), 1),
  }
  check(
    m.get(0) === 1 &&
      sameScope(ctx, state) &&
      validObjectID(state, ctx.type, ctx.id) &&
      !!ctx.project === m.has(10),
  )
  const th = head(m.get(9)),
    ph = m.has(10) ? head(m.get(10)) : undefined
  const t = state.project ? team : state
  check(
    t &&
      !t.project &&
      equalBytes(t.instance, state.instance) &&
      equalBytes(t.team, state.team) &&
      matches(th, t.head) &&
      (!state.project ||
        (ph && matches(ph, state.head) && state.teamHead && th[0] >= state.teamHead[0])),
    'chain_conflict',
  )
  check(state.epoch === ctx.epoch, 'stale_epoch')
  const signer = bytes(m.get(8), 16),
    d = t.devices.get(hex(signer))
  check(
    d &&
      !d.revoked &&
      d.kind <= 2 &&
      (state.project ? lead(state, t, d.account) : manager(t, d.account)),
    'commit_forbidden',
  )
  return {
    ctx,
    signer,
    pk: d.sign,
    th,
    ph,
    nonce: bytes(m.get(11), 12),
    wrapNonce: bytes(m.get(rewrap ? 11 : 12), 12),
    wrapped: bytes(m.get(rewrap ? 12 : 13), 48),
  }
}
export function verifyObject(
  state: State,
  team: State | undefined,
  record: Signed,
  ct: Uint8Array,
  pub?: Publication,
) {
  const h = author(state, team, record, false)
  const n = ct.length - 16
  check(
    n > 0 && n <= (h.ctx.type === 3 ? 256 << 10 : 32 << 10) && n === bucket(n),
    'invalid_object',
  )
  if (h.ctx.type !== 3)
    check(
      pub &&
        pub.version === h.ctx.version &&
        pub.type === h.ctx.type &&
        equalBytes(pub.id, h.ctx.id) &&
        equalBytes(pub.signer, h.signer) &&
        matches(pub.previous, state.head) &&
        matches(pub.team, h.th) &&
        equalBytes(pub.digest, objectDigest(record.body, ct)),
      'invalid_object',
    )
  check(
    verify(h.pk, message('object-sig', record.body, sha256(ct)), record.signature),
    'invalid_signature',
  )
  return h
}
export function verifyRewrap(
  state: State,
  team: State | undefined,
  record: Signed,
  original: ObjectContext,
) {
  const h = author(state, team, record, true)
  check(
    sameScope(h.ctx, original) &&
      h.ctx.type === original.type &&
      equalBytes(h.ctx.id, original.id) &&
      h.ctx.version === original.version,
  )
  check(h.ctx.epoch > original.epoch, 'stale_epoch')
  check(verify(h.pk, message('rewrap-sig', record.body), record.signature), 'invalid_signature')
  return h
}
/** Encrypts with a fresh key, which `key` wraps, and signs. Whether `signer` may is not checked. */
export function seal(
  ctx: ObjectContext,
  heads: { team: Head | undefined; project: Head | undefined },
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  plain: Uint8Array,
) {
  const nonce = randomBytes(12),
    wrapNonce = randomBytes(12),
    dek = randomBytes(32)
  try {
    const body = encode(
      fields(
        1,
        ctx.instance,
        ctx.team,
        ctx.project,
        ctx.type,
        ctx.id,
        ctx.version,
        ctx.epoch,
        signer,
        heads.team,
        heads.project,
        nonce,
        wrapNonce,
        wrapDEK(key, wrapNonce, dek, wrapAAD(ctx)),
      ),
    )
    const ciphertext = encryptObject(dek, nonce, body, plain, ctx.type)
    const signature = ed25519.sign(message('object-sig', body, sha256(ciphertext)), bytes(seed, 32))
    return { body, ciphertext, signature }
  } finally {
    dek.fill(0)
  }
}
export function sealObject(
  ctx: ObjectContext,
  state: State,
  team: State | undefined,
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  plain: Uint8Array,
) {
  payload(ctx.type, plain)
  const heads = { team: (team ?? state).head, project: ctx.project ? state.head : undefined }
  const sealed = seal(ctx, heads, signer, seed, key, plain)
  const h = author(state, team, sealed, false)
  check(equalBytes(h.pk, ed25519.getPublicKey(seed)), 'commit_forbidden')
  return sealed
}
export function rewrap(
  ctx: ObjectContext,
  state: State,
  team: State | undefined,
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  dek: Uint8Array,
) {
  const nonce = randomBytes(12)
  const wrapped = wrapDEK(key, nonce, dek, wrapAAD({ ...ctx, epoch: state.epoch }))
  const result = signBody(
    'rewrap-sig',
    fields(
      1,
      ctx.instance,
      ctx.team,
      ctx.project,
      ctx.type,
      ctx.id,
      ctx.version,
      state.epoch,
      signer,
      (team ?? state).head,
      ctx.project ? state.head : undefined,
      nonce,
      wrapped,
    ),
    seed,
  )
  verifyRewrap(state, team, result, ctx)
  return result
}
