import { URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex as hex, hexToBytes as raw, concatBytes } from '@noble/hashes/utils.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { CipherSuite, HkdfSha256, Aes256Gcm } from '@hpke/core'
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519'
import { combine } from 'shamir-secret-sharing'
import { check, bytes, decode, encode, list, map, uint, ProtocolError } from './cbor'
import {
  parseSigned,
  deviceID,
  digest,
  message,
  validSigningKey,
  validKEMKey,
  verify,
  recipientsHash,
  head,
  verifyReceipt,
  keyCheck,
} from './suite'
import { effective, type Verified, confirmPreview, checkVersion, mergeWithdrawals } from './local'
import { parseCommit } from './commit'
import { type State, initial, receive, checkEnvelopes, checkAnchors } from './chain'
import {
  fingerprint,
  decodeCode,
  recoveryCode,
  recovery,
  verifyEnrollment,
  verifyInvite,
  safetyCode,
  confirmCode,
  parseInvite,
} from './identity'
import { envelopeInfo, openEnvelope, sealEnvelope } from './envelope'
import {
  verifyObject,
  verifyRewrap,
  encryptObject,
  decryptObject,
  unwrapDEK,
  wrapAAD,
  pad7816,
  unpad7816,
  payload,
} from './object'

type Data = Record<string, string>
type Vector = { name: string; kind: string; input: Data; output?: Data; expect: string }
const source = readFileSync(new URL('./testdata/suite1.json', import.meta.url))
const vectors: Vector[] = JSON.parse(source.toString('utf8'))
const byName = new Map(vectors.map((v) => [v.name, v]))
it('matches cloud suite 1 byte for byte', () => {
  expect(hex(sha256(source))).toBe(
    'b3efa5e0487d65bba0a1a5fdb826d64ba5e8a3945de79629a8fc82e5d9649ddc',
  )
  expect(byName.size).toBe(vectors.length)
})
const cache = new Map<string, State>()
function snapshot(name: string): State {
  const existing = cache.get(name)
  if (existing) return existing
  const v = byName.get(name)!
  const i = v.input
  const prev = i.prev
    ? snapshot(i.prev)
    : initial(
        {
          instance: raw(i.instance),
          team: raw(i.group),
          project: i.project ? raw(i.project) : undefined,
        },
        i.mode === '1' ? 1 : 2,
      )
  const next = receive(
    prev,
    parseSigned(raw(i.signed)),
    raw(i.receipt),
    [raw(i.server)],
    i.team ? snapshot(i.team) : undefined,
  )
  cache.set(name, next)
  return next
}
// Fixed ephemeral keys are confined to the test harness.
async function exactSeal(i: Data, plain: Uint8Array, info: Uint8Array) {
  const kem = new DhkemX25519HkdfSha256()
  const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() })
  const ek = raw(i.ek),
    sk = raw(i.sk)
  const ekm = {
    privateKey: await kem.deserializePrivateKey(ek),
    publicKey: await kem.deserializePublicKey(x25519.getPublicKey(ek)),
  }
  const recipientPublicKey = await kem.deserializePublicKey(x25519.getPublicKey(sk))
  const aad = raw(i.aad ?? '')
  const { enc, ct } = await suite.seal({ recipientPublicKey, info, ekm }, plain, aad)
  expect(hex(concatBytes(new Uint8Array(enc), new Uint8Array(ct)))).toBe(i.sealed)
  const recipientKey = await kem.deserializePrivateKey(sk)
  expect(new Uint8Array(await suite.open({ recipientKey, enc, info }, ct, aad))).toEqual(plain)
}
function offlineShare(s: string, id: string) {
  expect(() => decodeCode(s, 3)).toThrow('offline_only')
  check(s.length === 68 && s.startsWith('YCRS'))
  let bits = ''
  for (const c of s.slice(4)) {
    const n = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(c)
    check(n >= 0)
    bits += n.toString(2).padStart(5, '0')
  }
  const b = Uint8Array.from(bits.match(/.{8}/g)!, (x) => parseInt(x, 2))
  check(
    b[0] === 18 &&
      hex(b.slice(1, 5)) === id.slice(0, 8) &&
      equalBytes(b.slice(38), digest('recovery-share', b.slice(0, 38)).slice(0, 2)),
  )
  return b.slice(5, 38)
}
async function run({ name, kind, input: i, output: o = {} }: Vector) {
  const read = (k: string) => raw(i[k])
  const signed = () => parseSigned(read('signed'))
  switch (kind) {
    case 'verify':
      check(verify(read('key'), read('msg'), read('sig')), 'invalid_signature')
      break
    case 'signKey':
      check(validSigningKey(read('key')))
      break
    case 'kem':
      check(validKEMKey(read('key')))
      break
    case 'recipients':
      expect(hex(recipientsHash(list(decode(read('ids'))).map((v) => bytes(v, 16))))).toBe(o.hash)
      break
    case 'cbor':
      decode(read('raw'), i.text === 'true')
      break
    case 'hpke':
      await exactSeal(i, raw(o.plain), read('info'))
      break
    case 'envelope': {
      const ctx = {
        instance: read('instance'),
        team: read('team'),
        project: i.project ? read('project') : undefined,
        epoch: Number(i.epoch),
        recipient: read('recipient'),
        check: read('check'),
      }
      const sk = read('sk'),
        key = await openEnvelope(ctx, sk, read('sealed'))
      expect(hex(key)).toBe(o.plain)
      expect(hex(envelopeInfo(ctx))).toBe(o.info)
      expect(keyCheck(ctx, ctx.epoch, key)).toEqual(ctx.check)
      await exactSeal(i, key, envelopeInfo(ctx))
      const sealed = await sealEnvelope(ctx, x25519.getPublicKey(sk), key)
      expect(await openEnvelope(ctx, sk, sealed)).toEqual(key)
      break
    }
    case 'derive': {
      const k = recovery(read('seed'), Number(i.kind) as 3 | 4 | 5)
      expect({
        sign: hex(k.sign),
        kem: hex(k.kem),
        id: hex(deviceID(k)),
        fingerprint: fingerprint(k),
      }).toEqual(o)
      break
    }
    case 'code': {
      const n = Number(i.kind) as 3 | 4,
        seed = decodeCode(i.code, n)
      expect(hex(seed)).toBe(o.seed)
      expect(recoveryCode(seed, n).replaceAll('-', '')).toBe(o.canonical)
      break
    }
    case 'shares': {
      const seed = await combine([offlineShare(i.a, i.id), offlineShare(i.b, i.id)])
      expect(hex(seed)).toBe(o.seed)
      expect(hex(deviceID(recovery(seed, 5)))).toBe(i.id)
      break
    }
    case 'enroll': {
      const e = verifyEnrollment(signed())
      verifyInvite(e, e.invite!, e.account, read('secret'))
      expect(hex(e.mac!)).toBe(o.mac)
      expect(hex(e.commitment)).toBe(o.commitment)
      break
    }
    case 'sas': {
      const e = verifyEnrollment(parseSigned(raw(byName.get(i.enroll)!.input.signed)))
      verifyInvite(e, e.invite!, e.account, read('secret'))
      const code = safetyCode(
        e,
        read('reveal'),
        { sign: read('sign'), kem: read('kem') },
        read('locked'),
        read('challenge'),
      )
      confirmCode(code, i.groups.split(' '))
      expect(code).toBe(o.code)
      break
    }
    case 'invite': {
      const link = parseInvite(i.uri, i.instance, true)
      expect(hex(link.token)).toBe(o.token)
      expect(link.method).toBe(o.parts === '1' ? 4 : 3)
      break
    }
    case 'accept': {
      const s = signed()
      decode(s.body)
      check(
        verify(read('key'), message('transfer-accept', s.body), s.signature),
        'invalid_signature',
      )
      break
    }
    case 'chain': {
      const n = snapshot(name)
      expect(n.head).toEqual([Number(o.seq), raw(o.hash)])
      expect(n.epoch).toBe(Number(o.epoch))
      expect(hex(encode(n.recipients))).toBe(o.recipients)
      break
    }
    case 'anchors': {
      const commit = parseCommit(parseSigned(raw(byName.get(i.record)!.input.signed)).body)
      checkAnchors(
        commit.anchors,
        new Map(
          list(decode(read('expected'))).map((r) => {
            const [id, seq, h] = list(r)
            return [hex(bytes(id)), head([seq, h])]
          }),
        ),
      )
      break
    }

    case 'preview':
      confirmPreview(
        { recovery: Number(i.preview) },
        { recovery: Number(i.actual) },
        i.confirmed === 'true',
      )
      break
    case 'version':
      checkVersion(
        { version: Number(i.before), team: [Number(i.from), new Uint8Array(32)] },
        { version: Number(i.after), team: [Number(i.to), new Uint8Array(32)] },
      )
      break
    case 'union': {
      const rows = new Map(list(decode(read('rows'))).map((row, index) => [index + 1, list(row)]))
      const selected = Array.from(
        { length: Number(i.end) - Number(i.start) + 1 },
        (_, k) => k + Number(i.start),
      )
      const merged = mergeWithdrawals(selected, rows)
      expect(merged).toHaveLength(1)
      expect(merged[0][4]).toBe(Number(o.action))
      break
    }
    case 'effective': {
      const history = (name: string): Verified => {
        const input = byName.get(name)!.input
        const commit = parseCommit(parseSigned(raw(input.signed)).body)
        const author = input.team ? snapshot(input.team).devices.get(hex(commit.signer)) : undefined
        return {
          commit,
          hash: snapshot(name).head![1],
          account: author?.account ? raw(author.account) : undefined,
        }
      }
      const project = i.history.split(',').map(history)
      const revoke = history(i.revocation)
      const expected = { marked: o.marked, paused: o.paused, versions: o.versions }
      for (const early of [true, false]) {
        if (early) effective(project, [])
        else if (revoke.commit.anchors.length)
          effective(project.slice(0, revoke.commit.anchors[0].head[0] + 1), [revoke])
        const n = effective(project, [revoke])
        const key = '1-' + hex(project[0].commit.project!)
        expect({
          marked: [...n.marked].join(','),
          paused: String(n.pauseWrites),
          versions: (n.versions.get(key) ?? []).join(','),
        }).toEqual(expected)
      }
      break
    }

    case 'receipt': {
      const v = byName.get(i.record)!.input
      receive(snapshot(v.prev), parseSigned(raw(v.signed)), read('proof'), [read('key')])
      break
    }
    case 'collection': {
      const sizes = new Map(
        Object.entries(i)
          .filter(([k]) => k !== 'prev')
          .map(([k, n]) => [k, new Uint8Array(Number(n))]),
      )
      checkEnvelopes(snapshot(i.prev), sizes)
      break
    }
    case 'replay': {
      const source = byName.get(i.record)!.input,
        s = parseSigned(raw(source.signed))
      const prev = i.prev ? snapshot(i.prev) : undefined
      check(i.maintenance === 'true' && prev, 'commit_forbidden')
      const c = parseCommit(s.body),
        hash = digest('commit-hash', s.body)
      verifyReceipt(prev, [c.seq, hash], read('receipt'), [raw(source.server)])
      if (i.stored) check(i.stored === hex(hash) && c.seq <= prev.head![0], 'chain_conflict')
      else
        expect(receive(prev, s, read('receipt'), [raw(source.server)]).head).toEqual(
          snapshot(i.record).head,
        )
      break
    }
    case 'padding': {
      const p = pad7816(new Uint8Array(Number(i.size)), 3)
      expect(p.length).toBe(Number(o.size))
      expect(unpad7816(p, 3).length).toBe(Number(i.size))
      break
    }
    case 'unpad':
      unpad7816(read('data'), 3)
      break
    case 'payload':
      expect(hex(encode(payload(Number(i.type), read('raw')), true))).toBe(i.raw)
      break
    case 'object': {
      const n = snapshot(i.publication)
      const pub = structuredClone([...n.publications.values()][0])
      if (i.case === 'digest') pub.digest[0]++
      if (i.case === 'older') pub.version++
      const s = signed()
      const h = verifyObject(
        snapshot(i.prev),
        i.team ? snapshot(i.team) : undefined,
        s,
        read('ct'),
        i.case === 'absent' ? undefined : pub,
      )
      const dek = unwrapDEK(read('key'), h.wrapNonce, h.wrapped, wrapAAD(h.ctx))
      expect(hex(dek)).toBe(i.dek)
      expect(hex(encryptObject(dek, h.nonce, s.body, read('plain'), h.ctx.type))).toBe(i.ct)
      expect(hex(decryptObject(dek, h.nonce, s.body, read('ct'), h.ctx.type))).toBe(i.plain)
      break
    }
    case 'aad':
      decryptObject(read('dek'), read('nonce'), read('header'), read('ct'), 1)
      break
    case 'rewrap': {
      const m = map(decode(read('original')), [0, 1, 2, 3, 4, 5, 6, 7])
      const h = verifyRewrap(snapshot(i.prev), snapshot(i.team), signed(), {
        instance: bytes(m.get(1)),
        team: bytes(m.get(2)),
        project: bytes(m.get(3)),
        type: uint(m.get(4)),
        id: bytes(m.get(5)),
        version: uint(m.get(6)),
        epoch: uint(m.get(7)),
      })
      expect(hex(unwrapDEK(read('key'), h.wrapNonce, h.wrapped, wrapAAD(h.ctx)))).toBe(o.dek)
      break
    }
    default:
      throw new Error('unknown vector kind ' + kind)
  }
}
it.each(vectors)('$name', async (v) => {
  let reason = 'ok'
  try {
    await run(v)
  } catch (e) {
    if (!(e instanceof ProtocolError)) throw e
    reason = e.code
  }
  expect(reason).toBe(v.expect)
})
