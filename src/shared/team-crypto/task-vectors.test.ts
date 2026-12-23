import { URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex as hex, concatBytes, hexToBytes as raw } from '@noble/hashes/utils.js'
import { decodeTaskPayload, encodeTaskPayload } from '../teams/task-payloads'
import {
  deviceRequestBody,
  execAuthBody,
  parseDeviceRequest,
  parseExecAuth,
  repoBaselineDigest,
  verifyDeviceRequest,
  verifyExecAuth,
  type RepoBaseline,
} from './attempts'
import {
  bytes,
  check,
  decode,
  encode,
  fields,
  list,
  map,
  ProtocolError,
  uint,
  type Value,
} from './cbor'
import { apply, initial, type State } from './chain'
import { parseCommit } from './commit'
import { encryptObject, objectDigest, wrapAAD, wrapDEK } from './object'
import {
  compare,
  deviceID,
  message,
  parseSigned,
  recipientsHash,
  type Head,
  type Signed,
} from './suite'
import {
  parseTaskEvent,
  receiveTaskEvent,
  taskAuthorStillValid,
  taskEventBody,
  taskEventHash,
  verifyTaskEvent,
  verifyTaskObject,
  verifyTaskReceipt,
  type TaskEvent,
} from './tasks'

type Data = Record<string, string>
type Vector = { name: string; kind: string; input: Data; output?: Data; expect: string }
function load(file: string, checksum: string) {
  const source = readFileSync(new URL('./testdata/' + file, import.meta.url))
  it(`${file} matches cloud byte for byte`, () => {
    expect(hex(sha256(source))).toBe(checksum)
  })
  return JSON.parse(source.toString('utf8')) as Vector[]
}
const tasks = load('tasks.json', 'a25ff1692a8038dfe9ddcfa6862533495292d9d8b0aea36a7098815281f51392')
const attempts = load(
  'attempts.json',
  'e4a7ce0e9029e46ae8e4675bfe82317e728ea57b812eedab9b74426bfe6c606f',
)
const byName = new Map([...tasks, ...attempts].map((v) => [v.name, v]))

// The vectors refer to a team and a project that cloud's tests build from fixed keys. The same
// commits are built here, so a head in a vector only matches if both sides encode them alike.
const id = (n: number) => Uint8Array.of(n, 0, 0, 0, 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, 0)
const repeated = (n: number) => new Uint8Array(32).fill(n)
const device = (n: number) => ({
  sign: ed25519.getPublicKey(repeated(n)),
  kem: x25519.getPublicKey(repeated(n + 100)),
})
const instance = id(1),
  teamID = id(2),
  projectID = id(3)
const sign = (n: number, domain: string, body: Uint8Array): Signed => ({
  body,
  signature: ed25519.sign(message(domain, body), repeated(n)),
})
function add(n: number, account: number, kind: number, method: number) {
  const k = device(n)
  const request = kind <= 2 && method ? id(n + 50) : undefined
  return fields(6, kind <= 2 ? id(account) : undefined, k.sign, k.kem, kind, method, request)
}
function rotate(code: number, epoch: number, ...devices: number[]) {
  const ids = devices.map((n) => deviceID(device(n))).sort(compare)
  return fields(code, epoch, repeated(epoch), recipientsHash(ids))
}
function commit(state: State, signer: number, ops: Value[], team?: State, time = 1700000000) {
  const seq = state.head ? state.head[0] + 1 : 0
  const body = encode(
    fields(
      1,
      team ? 2 : 1,
      instance,
      teamID,
      team ? projectID : undefined,
      seq,
      state.head?.[1],
      deviceID(device(signer)),
      ops,
      team?.head,
      undefined,
      time,
    ),
  )
  return apply(state, sign(signer, 'commit', body), team)
}
let team = initial({ instance, team: teamID }, 2)
team = commit(team, 11, [
  fields(1, 2, 2, id(1)),
  add(11, 1, 1, 0),
  add(21, 0, 3, 0),
  add(22, 0, 5, 0),
  rotate(8, 1, 11, 21, 22),
])
team = commit(team, 11, [
  fields(2, id(2)),
  add(12, 2, 1, 3),
  fields(2, id(3)),
  add(14, 3, 1, 3),
  add(15, 1, 1, 1),
  fields(2, id(4)),
  add(16, 4, 1, 3),
  rotate(8, 2, 11, 12, 14, 15, 16, 21, 22),
])
team = commit(team, 12, [add(13, 2, 2, 1)])
team = commit(team, 11, [
  fields(7, deviceID(device(15)), 4),
  rotate(8, 3, 11, 12, 13, 14, 16, 21, 22),
])
let project = initial({ instance, team: teamID, project: projectID }, 2)
project = commit(
  project,
  11,
  [
    fields(21, id(1)),
    fields(24, device(23).sign, device(23).kem, id(1)),
    rotate(27, 1, 11, 22, 23),
  ],
  team,
)
project = commit(project, 11, [fields(28, 1, projectID, 1, repeated(1))], team)
project = commit(
  project,
  11,
  [fields(22, id(2), 2), fields(22, id(4), 1), rotate(27, 2, 11, 12, 13, 16, 22, 23)],
  team,
)
const demoted = commit(
  project,
  11,
  [fields(22, id(4), 2), rotate(27, 3, 11, 12, 13, 16, 22, 23)],
  team,
  1700001100,
)

const task = id(60),
  reasonID = id(62),
  deliveryID = id(63),
  reviewID = id(64),
  attempt = id(66)
function seal(
  who: number,
  type: number,
  object: Uint8Array,
  version: number,
  plain: Uint8Array,
  epoch = project.epoch,
) {
  const ctx = { instance, team: teamID, project: projectID, type, id: object, version, epoch }
  const nonce = new Uint8Array(12),
    wrapNonce = new Uint8Array(12)
  nonce.set([who, type])
  wrapNonce.set([who, type, 2])
  const dek = repeated(who + 70)
  const body = encode(
    fields(
      1,
      instance,
      teamID,
      projectID,
      type,
      object,
      version,
      epoch,
      deviceID(device(who)),
      team.head,
      project.head,
      nonce,
      wrapNonce,
      wrapDEK(repeated(who + 40), wrapNonce, dek, wrapAAD(ctx)),
    ),
  )
  // `encryptObject` refuses what is too long to send, so those are padded here by hand.
  const ciphertext =
    plain.length < 32768
      ? encryptObject(dek, nonce, body, plain, type)
      : new Uint8Array(Math.ceil((plain.length + 1) / 1024) * 1024 + 16)
  const record = sign(who, 'object-sig', concatBytes(body, sha256(ciphertext)))
  return { record: { body, signature: record.signature }, ciphertext }
}
type Sealed = ReturnType<typeof seal>
const refer = (type: number, object: Uint8Array, version: number, s: Sealed) => ({
  type,
  id: object,
  version,
  digest: objectDigest(s.record.body, s.ciphertext),
})
const plain = (type: number) => raw(byName.get('task_payload_' + type)!.input.raw)
const text = (letter: string, n: number) => new TextEncoder().encode(letter.repeat(n))
const eventOf = (name: string) =>
  parseTaskEvent(parseSigned(raw(byName.get(name)!.input.signed)).body)
const created = eventOf('task_event_create_member_ok')
const assigned = eventOf('task_event_assign_lead_ok')
const delivered = eventOf('task_event_deliver_desktop_ok')
const maker = team.devices.get(hex(created.author))!.account

/** The rows that carry no bytes of their own, or only a part, and what they are made of. */
const objects: Record<string, () => { event: TaskEvent; sealed: Sealed }> = {
  task_object_16_ok: () => ({ event: created, sealed: seal(12, 16, task, 1, plain(16)) }),
  task_object_17_ok: () => ({ event: assigned, sealed: seal(16, 17, reasonID, 1, plain(17)) }),
  task_object_18_max_common_ok: () => ({
    event: delivered,
    sealed: seal(12, 18, deliveryID, 1, text('a', 32000)),
  }),
  task_object_19_ok: () => ({
    event: eventOf('task_event_accept_ok'),
    sealed: seal(11, 19, reviewID, 1, plain(19)),
  }),
  task_object_18_mobile_forbidden: () => ({
    event: eventOf('task_event_deliver_mobile_forbidden'),
    sealed: seal(13, 18, deliveryID, 1, plain(18)),
  }),
  task_object_digest_mismatch: () => {
    const sealed = seal(12, 16, task, 1, plain(16))
    sealed.ciphertext[0] ^= 1
    return { event: created, sealed }
  },
  task_object_bad_sig: () => {
    const sealed = seal(12, 16, task, 1, plain(16))
    sealed.record.signature[0] ^= 1
    return { event: created, sealed }
  },
  task_object_16_oversize: () => {
    const sealed = seal(12, 16, task, 1, text('x', 33000))
    return { event: { ...created, object: refer(16, task, 1, sealed) }, sealed }
  },
  task_object_18_oversize_common: () => {
    const sealed = seal(12, 18, deliveryID, 1, text('y', 33000))
    return { event: { ...delivered, object: refer(18, deliveryID, 1, sealed) }, sealed }
  },
  task_object_20_closed: () => {
    const sealed = seal(11, 20, reasonID, 1, plain(17))
    return { event: { ...assigned, object: refer(20, reasonID, 1, sealed) }, sealed }
  },
  task_object_stale_epoch: () => {
    const sealed = seal(12, 16, task, 1, plain(16), project.epoch - 1)
    return { event: { ...created, object: refer(16, task, 1, sealed) }, sealed }
  },
  task_object_bad_padding: () => {
    const { record } = seal(12, 16, task, 1, plain(16))
    const sealed = { record, ciphertext: new Uint8Array(300 + 16) }
    return { event: { ...created, object: refer(16, task, 1, sealed) }, sealed }
  },
  task_object_author_mismatch: () => {
    const sealed = seal(11, 16, task, 1, plain(16))
    return { event: { ...created, object: refer(16, task, 1, sealed) }, sealed }
  },
}

const baselines: Record<string, RepoBaseline[]> = {
  repo_baseline_canonical: [
    { repo: id(54), branch: 'main', commit: '0123456789abcdef0123456789abcdef01234567' },
    { repo: id(53), branch: 'release/v1', commit: 'fedcba9876543210fedcba9876543210fedcba98' },
  ],
  repo_baseline_empty: [],
}

/** Both chains once the commits a row brings along are applied. */
function continued(i: Data) {
  const commits = (key: string) =>
    (i[key] ? list(decode(raw(i[key]))) : []).map((record) => parseSigned(encode(record)))
  const teams = [team]
  for (const record of commits('teamCommits')) teams.push(apply(teams.at(-1)!, record))
  let state = project
  for (const record of commits('projectCommits')) {
    const [seq] = parseCommit(record.body).teamHead!
    const named = teams.find(({ head }) => head![0] === seq)
    state = apply(state, record, named)
  }
  return { state, newestTeam: teams.at(-1)! }
}

function previous(e: TaskEvent, hash?: string): Head | undefined {
  if (e.seq === 1) return undefined
  const before = e.seq === 2 ? 'task_event_create_member_ok' : 'task_event_assign_lead_ok'
  return [e.seq - 1, raw(hash ?? byName.get(before)!.output!.hash)]
}

function run({ name, kind, input: i, output: o = {} }: Vector) {
  const read = (key: string) => raw(i[key])
  const now = Number(i.now ?? '1700005000')
  switch (kind) {
    case 'taskPayload': {
      const value = decodeTaskPayload(Number(i.type) as 16, read('raw'))
      expect(hex(encodeTaskPayload(Number(i.type) as 16, value))).toBe(i.raw)
      break
    }
    case 'taskEvent': {
      const record = parseSigned(read('signed'))
      const state = name === 'task_event_reconfirm_after_demote_ok' ? demoted : project
      let prev: Head | undefined
      try {
        prev = previous(parseTaskEvent(record.body), i.prevHash)
      } catch {
        prev = undefined
      }
      const { event, device: author } = verifyTaskEvent(state, team, record, prev)
      expect(hex(taskEventBody(event))).toBe(hex(record.body))
      if (o.hash) expect(hex(taskEventHash(record.body))).toBe(o.hash)
      if (o.account) expect(author.account).toBe(o.account)
      if (o.kind) expect(author.kind).toBe(Number(o.kind))
      if (o.valid) expect(String(taskAuthorStillValid(state, team, event, maker))).toBe(o.valid)
      break
    }
    case 'taskEventFormat':
      parseTaskEvent(read('raw'))
      break
    case 'taskAuthority': {
      const { state, newestTeam } = continued(i)
      const newest = i.case === 'after_demote' ? demoted : state
      const event = parseTaskEvent(read('event'))
      check(taskAuthorStillValid(newest, newestTeam, event, i.creator ?? maker), 'commit_forbidden')
      break
    }
    case 'taskReceipt': {
      const m = map(decode(read('receipt')), [0, 1, 2, 3, 4, 5])
      const scope = {
        instance: bytes(m.get(0)),
        team: bytes(m.get(1)),
        project: bytes(m.get(2)),
      }
      const head: Head = [uint(m.get(4)), bytes(m.get(5))]
      const wrong = ed25519.getPublicKey(repeated(92))
      verifyTaskReceipt(scope, bytes(m.get(3)), head, read('sig'), [wrong, read('pk')])
      break
    }
    case 'taskReceive':
      receiveTaskEvent(project, team, parseSigned(read('signed')), undefined, read('receipt'), [
        read('pk'),
      ])
      break
    case 'taskObject': {
      const { event, sealed } = objects[name]()
      if (i.event) expect(hex(taskEventBody(event))).toBe(i.event)
      if (i.signed)
        expect(hex(encode(fields(sealed.record.body, sealed.record.signature)))).toBe(i.signed)
      if (i.ct) expect(hex(sealed.ciphertext)).toBe(i.ct)
      if (i.ct_len) expect(sealed.ciphertext.length).toBe(Number(i.ct_len))
      verifyTaskObject(project, team, event, sealed.record, sealed.ciphertext)
      expect(hex(event.object!.digest)).toBe(o.digest)
      break
    }
    case 'repoBaseline': {
      const rows = baselines[name]
      expect(rows.length).toBe(Number(i.count))
      expect(hex(repoBaselineDigest(rows))).toBe(o.digest)
      expect(hex(repoBaselineDigest([...rows].reverse()))).toBe(o.digest)
      break
    }
    case 'execAuth': {
      const record = parseSigned(read('signed'))
      const auth = verifyExecAuth(project, team, record, now)
      expect(hex(execAuthBody(auth))).toBe(hex(record.body))
      if (o.expiresAt) expect(auth.expiresAt).toBe(Number(o.expiresAt))
      break
    }
    case 'execAuthFormat':
      parseExecAuth(read('body'))
      break
    case 'deviceRequest': {
      const record = parseSigned(read('signed'))
      const path = i.path ?? byName.get('device_request_desktop_ok')!.input.path
      const body = i.case === 'body_tamper' ? '{"leaseGen":2}' : '{"leaseGen":1}'
      const request = verifyDeviceRequest(
        project,
        team,
        record,
        { method: i.method ?? 'POST', path, body: new TextEncoder().encode(body) },
        now,
      )
      expect(hex(deviceRequestBody(request))).toBe(hex(record.body))
      break
    }
    case 'deviceRequestFormat':
      parseDeviceRequest(read('body'))
      break
    default:
      throw new Error('unknown vector ' + kind)
  }
}

describe('task vectors shared with cloud', () => {
  it.each([...tasks, ...attempts])('$name', (vector) => {
    let code = 'ok'
    try {
      run(vector)
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error
      code = error.code
    }
    expect(code).toBe(vector.expect)
  })
  it('names every vector once', () => {
    expect(byName.size).toBe(tasks.length + attempts.length)
    expect(attempt.length).toBe(16)
  })
})
