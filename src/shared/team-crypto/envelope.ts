import { CipherSuite, Aes256Gcm, HkdfSha256 } from '@hpke/core'
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519'
import { equalBytes } from '@noble/ciphers/utils.js'
import { concatBytes } from '@noble/hashes/utils.js'
import { check, bytes, fields, encode, ProtocolError, uint } from './cbor'
import { type Scope, message, scopeValues, keyCheck, validKEMKey } from './suite'

export type EnvelopeContext = Scope & { epoch: number; recipient: Uint8Array; check: Uint8Array }
export function envelopeInfo(ctx: EnvelopeContext) {
  return message(
    'envelope',
    encode(
      fields(
        ...scopeValues(ctx),
        uint(ctx.epoch, 1),
        bytes(ctx.recipient, 16),
        bytes(ctx.check, 32),
      ),
    ),
  )
}
const kem = new DhkemX25519HkdfSha256()
const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() })

export async function sealEnvelope(ctx: EnvelopeContext, pk: Uint8Array, key: Uint8Array) {
  const data = Uint8Array.from(key)
  try {
    check(validKEMKey(pk) && equalBytes(keyCheck(ctx, ctx.epoch, data), ctx.check))
    const info = envelopeInfo(ctx)
    const recipientPublicKey = await kem.deserializePublicKey(Uint8Array.from(pk))
    const { enc, ct } = await suite.seal({ recipientPublicKey, info }, data)
    return bytes(concatBytes(new Uint8Array(enc), new Uint8Array(ct)), 80)
  } catch {
    throw new ProtocolError('invalid_envelope')
  } finally {
    data.fill(0)
  }
}
export async function openEnvelope(ctx: EnvelopeContext, secret: Uint8Array, input: Uint8Array) {
  const sk = Uint8Array.from(secret)
  try {
    const sealed = Uint8Array.from(bytes(input, 80))
    const info = envelopeInfo(ctx)
    const snapshot = structuredClone(ctx)
    const recipientKey = await kem.deserializePrivateKey(bytes(sk, 32))
    const key = new Uint8Array(
      await suite.open({ recipientKey, info, enc: sealed.slice(0, 32) }, sealed.slice(32)),
    )
    if (!equalBytes(keyCheck(snapshot, snapshot.epoch, key), snapshot.check)) {
      key.fill(0)
      check(false)
    }
    return key
  } catch {
    throw new ProtocolError('invalid_envelope')
  } finally {
    sk.fill(0)
  }
}
