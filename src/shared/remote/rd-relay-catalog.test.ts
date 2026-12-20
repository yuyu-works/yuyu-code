import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import vector from './rd-relay-vectors.json'
import { decodeRelayBytes, encodeRelayBytes, rdNodeToken, rdRelaySession } from './relay'
import { MAX_LISTED_REGIONS, asRelay, parseRegionPayload, verifyRegionList } from './relay-regions'

const main = 'https://main.example.test'
const keys = { [vector.sponsors.key]: vector.regionKey }
const { regionId: id, now, token } = vector
const expiresAt = now + 3_600_000
const decode = (payload: string) =>
  JSON.parse(new TextDecoder().decode(decodeRelayBytes(payload)!)) as Record<string, unknown>
const list = decode(vector.sponsors.payload)
const sponsor = (list.regions as Record<string, unknown>[])[0]!
const marker = sponsor.rd as Record<string, number>
const generation = marker.generation!

describe('the Remote Desktop sponsor marker', () => {
  it('uses the sponsor signature context and keeps the ordinary endpoint separate', async () => {
    const verified = await verifyRegionList(vector.sponsors, main, keys, 'sponsors')
    const region = verified!.regions[0]!
    expect(region.rd).toEqual(marker)
    expect(asRelay(region)).toMatchObject({
      id,
      group: 'community',
      operator: 'sponsor',
      url: sponsor.url,
    })
    expect(asRelay(region)).not.toHaveProperty('rd')
    expect(await verifyRegionList(vector.sponsors, main, keys)).toBeNull()
    expect(
      await verifyRegionList({ ...vector.sponsors, signature: 'AAAA' }, main, keys, 'sponsors'),
    ).toBeNull()
    const ordinary = parseRegionPayload(
      { ...list, regions: [{ ...sponsor, operator: undefined }] },
      main,
    )
    expect(ordinary?.regions[0]?.rd).toBeUndefined()
  })

  it('keeps distinct marked sponsors and excludes conflicting endpoints before truncation', () => {
    const read = (...regions: unknown[]) =>
      parseRegionPayload({ ...list, regions }, main, 'sponsors')!.regions.map((r) => r.rd)
    const other = {
      ...sponsor,
      id: 'other',
      url: 'https://192.0.2.9:34443',
      rd: { ...marker, load: 100 },
    }
    expect(read(sponsor, other)).toEqual([marker, other.rd])
    expect(read(sponsor, { ...other, rd: null })).toEqual([marker, undefined])
    const shared = { ...other, id: 'third', url: 'https://192.0.2.4:43321' }
    expect(read(sponsor, shared)).toEqual([undefined, undefined])
    expect(read(sponsor, { ...shared, rd: { ...marker, port: 34443 } })).toEqual([
      undefined,
      undefined,
    ])
    expect(read(sponsor, other, ...Array(MAX_LISTED_REGIONS).fill(null), shared)).toEqual([
      undefined,
      other.rd,
    ])
  })

  it('counts invalid and truncated entries before normalizing the sponsor list', () => {
    const read = (...regions: unknown[]) =>
      parseRegionPayload({ ...list, regions }, main, 'sponsors')!.regions
    for (const change of [
      { group: 'official' },
      { group: undefined },
      { operator: undefined },
      { state: 'probe' },
      { url: String(sponsor.url) + '/path' },
      { rd: null },
      { rd: '1' },
      ...[
        { v: 2 },
        { load: -1 },
        { load: 101 },
        { load: 0.5 },
        { load: null },
        { load: '7' },
        { port: 1023 },
        { port: 65536 },
        { port: 4500.1 },
        { port: Number(new URL(String(sponsor.url)).port) },
        { generation: 0 },
        { generation: 2 ** 53 },
        { generation: undefined },
        { maxStreams: -1 },
        { maxStreams: 0 },
        { maxStreams: 2 ** 31 },
        { webOrigin: 'https://browser.example.test' },
      ].map((rd) => ({ rd: { ...marker, ...rd } })),
    ]) {
      const kept = read({ ...sponsor, ...change })
      expect(kept[0]?.group).toBe('community')
      expect(kept[0]?.rd).toBeUndefined()
    }
    for (const duplicate of [{ id }, { url: sponsor.url }]) {
      expect(
        read(sponsor, ...Array(MAX_LISTED_REGIONS).fill(null), duplicate)[0]?.rd,
      ).toBeUndefined()
    }
    for (const change of [{ id: 'main' }, { pin: undefined }, { pin: 'bad' }, { url: main }]) {
      expect(read({ ...sponsor, ...change })[0]?.rd).toBeUndefined()
    }
    expect(
      read({ ...sponsor, rd: { ...marker, generation: Number.MAX_SAFE_INTEGER } })[0]?.rd
        ?.generation,
    ).toBe(Number.MAX_SAFE_INTEGER)
  })
})

describe('credential scope before disclosure', () => {
  it('agrees with iOS and Android on key IDs and node aliases', () => {
    const file = new URL(
      '../../../apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/rd-token-fields.json',
      import.meta.url,
    )
    const cases = JSON.parse(readFileSync(file, 'utf8')) as {
      name: string
      fields: Record<string, unknown>
      valid: boolean
    }[]
    const signature = encodeRelayBytes(new Uint8Array(64).fill(1))
    expect(cases.length).toBeGreaterThan(0)
    for (const { name, fields, valid } of cases) {
      const claims = { ...fields, n: id, rd: generation, i: now, e: expiresAt }
      const payload = encodeRelayBytes(new TextEncoder().encode(JSON.stringify(claims)))
      const entry = { token: `kr2.${payload}.${signature}`, expiresAt }
      expect(rdNodeToken(entry, id, generation, now) !== null, name).toBe(valid)
    }
  })

  it('checks the generation, node, aliases and both expiry fields of the signed sample', () => {
    const claims = { account: vector.a, family: vector.f }
    const entry = { token, expiresAt }
    expect(rdNodeToken(entry, id, generation, now)).toEqual(claims)
    expect(rdNodeToken(entry, id, generation, expiresAt)).toBeNull()
    expect(rdNodeToken(entry, id, generation + 1, now)).toBeNull()
    expect(rdNodeToken(entry, 'other', generation, now)).toBeNull()
    expect(rdNodeToken({ token, expiresAt: expiresAt + 1 }, id, generation, now)).toBeNull()
    for (const invalid of [
      token.replace('kr2.', 'kr1.'),
      'access',
      vector.ordinary,
      token + '.',
      token.slice(0, -5),
    ]) {
      expect(rdNodeToken({ token: invalid, expiresAt }, id, generation, now)).toBeNull()
    }
  })

  it('keeps all safe integer bits and rejects malformed token claims', () => {
    const [, encoded, signature] = token.split('.')
    const claims = decode(encoded!)
    const change = (fields: object) => ({
      token: `kr2.${encodeRelayBytes(new TextEncoder().encode(JSON.stringify({ ...claims, ...fields })))}.${signature}`,
      expiresAt,
    })
    const large = Number.MAX_SAFE_INTEGER
    expect(rdNodeToken(change({ rd: large }), id, large, now)?.account).toBe(vector.a)
    expect(rdNodeToken(change({ rd: large }), id, large - 1, now)).toBeNull()
    for (const fields of [
      { n: 'other' },
      { rd: String(generation) },
      { rd: undefined },
      { f: '' },
      { a: null },
      { e: expiresAt + 1 },
      { i: now - 1 },
      { i: expiresAt },
      { k: '' },
    ]) {
      expect(rdNodeToken(change(fields), id, generation, now)).toBeNull()
    }
    expect(rdRelaySession(token, vector.a, now)).toBeNull()
  })
})
