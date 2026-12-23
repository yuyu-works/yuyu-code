// What proves to a company server that a request comes from the app that signed in: a signature
// over its exact bytes, by an Ed25519 key made for that one sign-in and never sent anywhere.

import { createHash, randomBytes } from 'node:crypto'
import { ed25519 } from '@noble/curves/ed25519.js'
import { encode, fields } from '@shared/team-crypto/cbor'

export const SESSION_PROOF_HEADER = 'yuyu-session-proof'

const DOMAIN = Buffer.from('yuyu-instance/v1/session-proof\0', 'utf8')
export const SEED_BYTES = 32
const NONCE_BYTES = 16

/** The private key of a new sign-in, as its 32-byte seed. */
export function newSessionSeed(): Uint8Array {
  return randomBytes(SEED_BYTES)
}

/** The public key as the token request carries it, and its hash as the sign-in address does. */
export function sessionPublicKey(seed: Uint8Array): { bindPk: string; bindPkSha256: string } {
  const key = ed25519.getPublicKey(seed)
  return {
    bindPk: Buffer.from(key).toString('base64'),
    bindPkSha256: createHash('sha256').update(key).digest('base64url'),
  }
}

/** The header that proves a POST of exactly `body` to `path`. Every request needs a new one. */
export function signSessionProof(request: {
  seed: Uint8Array
  instanceId: string
  path: string
  body: Uint8Array
  /** Unix seconds by the server's clock. */
  time: number
  nonce?: Uint8Array
}): string {
  const payload = encode(
    fields(
      Buffer.from(request.instanceId.replaceAll('-', ''), 'hex'),
      'POST',
      request.path,
      createHash('sha256').update(request.body).digest(),
      request.time,
      request.nonce ?? randomBytes(NONCE_BYTES),
    ),
    true,
  )
  const signature = ed25519.sign(Buffer.concat([DOMAIN, payload]), request.seed)
  return `${Buffer.from(payload).toString('base64')}.${Buffer.from(signature).toString('base64')}`
}
