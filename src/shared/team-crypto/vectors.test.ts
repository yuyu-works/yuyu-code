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
import {
  requiredVersions,
  effective,
  type Verified,
  confirmPreview,
  checkVersion,
  mergeWithdrawals,
} from './local'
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
  parseScanCode,
  scanAnswer,
  scanCode,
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
const scans = readFileSync(new URL('./testdata/scan.json', import.meta.url))
const vectors = [source, scans].flatMap((file) => JSON.parse(file.toString('utf8')) as Vector[])
const byName = new Map(vectors.map((v) => [v.name, v]))
it('matches cloud suite 1 byte for byte', () => {
  expect(hex(sha256(source))).toBe(
    '01502d9849aa9984aacb35871b01003ed2b81581d30639ee4ca1d292ec491131',
  )
  expect(hex(sha256(scans))).toBe(
    '636eb18396f5935a420c08822c58c49c0bbeeb127f8a769e490d77660ff1a379',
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
// Replay both chains from genesis, independent of the snapshot cache.
// Project-first fetches the referenced team prefix before each project row.
function histories(input: Data, projectFirst = false) {
  const project: Verified[] = [],
    team: Verified[] = []
  const teamNames = input.teamHistory.split(',')
  const teams: State[] = []
  let state: State | undefined
  function read(name: string, prev?: State, ref?: State) {
    const i = byName.get(name)!.input
    const signed = parseSigned(raw(i.signed))
    const commit = parseCommit(signed.body)
    const before =
      prev ??
      initial(
        {
          instance: raw(i.instance),
          team: raw(i.group),
          project: i.project ? raw(i.project) : undefined,
        },
        i.mode === '1' ? 1 : 2,
      )
    const after = receive(before, signed, raw(i.receipt), [raw(i.server)], ref)
    const author = ref?.devices.get(hex(commit.signer))
    const row: Verified = {
      commit,
      hash: after.head![1],
      account: author?.account ? raw(author.account) : undefined,
    }
    return { after, row }
  }
  function syncTeam(length: number) {
    while (teams.length < length) {
      const { after, row } = read(teamNames[teams.length], teams.at(-1))
      teams.push(after)
      team.push(row)
    }
  }
  if (!projectFirst) syncTeam(teamNames.length)
  for (const name of input.history.split(',')) {
    const i = byName.get(name)!.input
    const ref = teamNames.indexOf(i.team)
    check(ref >= 0, 'sync_required')
    syncTeam(ref + 1)
    const { after, row } = read(name, state, teams[ref])
    state = after
    project.push(row)
    if (
      projectFirst ||
      team.every(({ commit }) =>
        commit.anchors.every(
          (a) => !equalBytes(a.project, row.commit.project!) || a.head[0] < project.length,
        ),
      )
    )
      effective(project, team)
  }
  syncTeam(teamNames.length)
  return { project, team }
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
    case 'scan': {
      const scan = parseScanCode(i.code)
      expect(scanCode(scan.body, scan.secret)).toBe(i.code)
      const answer = scanAnswer(scan, scan.secret, { sign: read('sign'), kem: read('kem') })
      expect(hex(answer)).toBe(o.answer)
      check(equalBytes(answer, read('nonce')), 'invalid_signature')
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
      expect(String(n.recovering)).toBe(o.recovering)
      expect(n.members.size).toBe(Number(o.members))
      expect(hex(encode(n.recipients))).toBe(o.recipients)
      break
    }
    case 'anchors': {
      const commit = parseCommit(parseSigned(raw(byName.get(i.record)!.input.signed)).body)
      if (i.projectHead) {
        const state = snapshot(i.projectHead)
        checkAnchors(commit.anchors, new Map([[hex(state.project!), state.head!]]))
      }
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
      const { project, team } = histories(byName.get(i.source)!.input)
      const selected = effective(project, team).versions.get(
        '5-' + hex(project[0].commit.project!),
      )!
      const rows = new Map(list(decode(read('rows'))).map((row, index) => [index + 1, list(row)]))
      if (i.missing) rows.delete(Number(i.missing))
      const merged = mergeWithdrawals(selected, rows)
      expect(merged).toHaveLength(Number(o.count))
      expect(merged.find((row) => hex(bytes(row[0])) === i.resource)?.[4]).toBe(Number(o.action))
      break
    }
    case 'effective': {
      for (const projectFirst of [true, false]) {
        const { project, team } = histories(i, projectFirst)
        const last = project.at(-1)!
        const teamEnd = team.at(-1)!
        const n = effective(project, team)
        const output: Data = {
          teamHash: hex(teamEnd.hash),
          projectHash: hex(last.hash),
          marked: [...n.marked].join(','),
          paused: String(n.pauseWrites),
        }
        for (const [key, latest] of n.latest) {
          const type = key.split('-')[0]
          const selected = n.versions.get(key) ?? []
          output['selected' + type] = selected.join(',')
          output['required' + type] = requiredVersions(selected, latest).join(',')
        }
        expect(output).toEqual(o)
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
    case 'resume': {
      let state = snapshot(i.prev)
      for (const name of [i.first, i.next, i.done]) {
        const row = byName.get(name)!.input
        state = receive(
          state,
          parseSigned(raw(row.signed)),
          raw(row.receipt),
          [raw(row.server)],
          snapshot(row.team),
        )
        expect(state).toEqual(snapshot(name))
        expect(state.recovering).toBe(name !== i.done)
        state = structuredClone(state)
      }
      expect(hex(state.head![1])).toBe(o.hash)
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
