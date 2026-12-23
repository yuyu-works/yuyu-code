import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bytes, decode, type Fields } from '@shared/team-crypto/cbor'
import { newSessionSeed, sessionPublicKey, signSessionProof } from './session-proof'
import vectors from './testdata/session-proof.json'

const seed = Buffer.from(vectors.seed, 'hex')

describe('session proof', () => {
  it('gives the public key in the two forms the server compares', () => {
    expect(sessionPublicKey(seed)).toEqual({
      bindPk: vectors.bind_pk,
      bindPkSha256: vectors.bind_pk_sha256,
    })
    expect(newSessionSeed()).not.toEqual(newSessionSeed())
  })

  it.each(vectors.vectors)('signs byte for byte as the server expects: $name', (vector) => {
    const header = signSessionProof({
      seed,
      instanceId: vectors.instance_id,
      path: vector.path,
      body: Buffer.from(vector.body, 'utf8'),
      time: vector.time,
      nonce: Buffer.from(vector.nonce, 'hex'),
    })
    expect(header).toBe(vector.header)
    const [payload, signature] = header.split('.').map((part) => Buffer.from(part, 'base64'))
    expect(payload!.toString('hex')).toBe(vector.payload)
    expect(signature!.toString('hex')).toBe(vector.signature)
  })

  it('covers the bytes that are sent, escapes included, with a new number each time', () => {
    const body = Buffer.from('bind_pk=a%2Bb%2Fc%3D&code=x+y%25&state=1=2', 'utf8')
    const sign = (): Fields => {
      const header = signSessionProof({
        seed,
        instanceId: vectors.instance_id,
        path: '/api/oauth/token',
        body,
        time: 1,
      })
      return decode(Buffer.from(header.split('.')[0]!, 'base64'), true) as Fields
    }
    const [first, second] = [sign(), sign()]
    const sent = createHash('sha256').update(body).digest('hex')
    expect(Buffer.from(bytes(first.get(3))).toString('hex')).toBe(sent)
    expect(bytes(first.get(5), 16)).not.toEqual(bytes(second.get(5), 16))
  })
})
