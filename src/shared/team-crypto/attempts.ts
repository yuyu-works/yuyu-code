import { equalBytes } from '@noble/ciphers/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { bytes, check, decode, encode, fields, map, uint } from './cbor'
import type { State } from './chain'
import {
  compare,
  digest,
  head,
  message,
  sameScope,
  signBytes,
  uuid,
  verify,
  type Head,
  type Signed,
} from './suite'
import { nonzero, writer, type TaskScope } from './tasks'

const encoder = new TextEncoder()

export type RepoBaseline = { repo: Uint8Array; branch: string; commit: string }
/** What a run starts from, whatever order the task names its repositories in. */
export function repoBaselineDigest(rows: RepoBaseline[]) {
  const sorted = rows.map(({ repo, branch, commit }) => {
    const names = [encoder.encode(branch), encoder.encode(commit)]
    check(names[0].length >= 1 && names[0].length <= 256)
    check(names[1].length >= 40 && names[1].length <= 64)
    return { key: [uuid(repo), ...names], row: [repo, branch, commit] }
  })
  sorted.sort((a, b) => {
    for (let i = 0; i < 3; i++) {
      const order = compare(a.key[i], b.key[i])
      if (order) return order
    }
    return 0
  })
  return digest(
    'repo-baseline',
    encode(
      sorted.map(({ row }) => row),
      true,
    ),
  )
}

/** One member's consent to run one attempt of a task on the computer that signs it. */
export type ExecAuth = TaskScope & {
  task: Uint8Array
  attempt: Uint8Array
  account: Uint8Array
  device: Uint8Array
  eventHead: Head
  contentVersion: number
  contentDigest: Uint8Array
  assignmentGen: number
  revision: number
  baseline: Uint8Array
  /** The version of the active resources the member saw, and the newest one published. */
  confirmedResources: number
  latestResources: number
  policyVersion: number
  /** 1 read, 2 write, 3 commands. */
  permission: number
  manifest: Uint8Array
  nonce: Uint8Array
  /** In seconds. */
  expiresAt: number
}
export function parseExecAuth(raw: Uint8Array): ExecAuth {
  check(raw.length > 0 && raw.length <= 4096)
  const m = map(
    decode(raw),
    Array.from({ length: 21 }, (_, i) => i),
  )
  check(m.get(0) === 1)
  const eventHead = head(m.get(8))
  const latestResources = uint(m.get(15))
  check(eventHead[0] >= 1)
  return {
    instance: nonzero(m.get(1)),
    team: uuid(m.get(2)),
    project: uuid(m.get(3)),
    task: uuid(m.get(4)),
    attempt: uuid(m.get(5)),
    account: nonzero(m.get(6)),
    device: nonzero(m.get(7)),
    eventHead,
    contentVersion: uint(m.get(9), 1),
    contentDigest: bytes(m.get(10), 32),
    assignmentGen: uint(m.get(11), 1),
    revision: uint(m.get(12), 1),
    baseline: bytes(m.get(13), 32),
    confirmedResources: uint(m.get(14), 0, latestResources),
    latestResources,
    policyVersion: uint(m.get(16), 1),
    permission: uint(m.get(17), 1, 3),
    manifest: bytes(m.get(18), 32),
    nonce: bytes(m.get(19), 16),
    expiresAt: uint(m.get(20), 1),
  }
}
export function execAuthBody(e: ExecAuth) {
  return encode(
    fields(
      1,
      e.instance,
      e.team,
      e.project,
      e.task,
      e.attempt,
      e.account,
      e.device,
      e.eventHead,
      e.contentVersion,
      e.contentDigest,
      e.assignmentGen,
      e.revision,
      e.baseline,
      e.confirmedResources,
      e.latestResources,
      e.policyVersion,
      e.permission,
      e.manifest,
      e.nonce,
      e.expiresAt,
    ),
  )
}
export function signExecAuth(e: ExecAuth, seed: Uint8Array): Signed {
  const body = execAuthBody(e)
  parseExecAuth(body)
  return signBytes('exec-auth', body, seed)
}
/** `now` in seconds. A consent is good for two minutes at most. */
export function verifyExecAuth(state: State, team: State, record: Signed, now: number) {
  const auth = parseExecAuth(record.body)
  check(state.project && sameScope(auth, state), 'chain_conflict')
  const device = writer(state, team, auth.device, true)
  check(device.account === hex(auth.account), 'commit_forbidden')
  check(
    verify(device.sign, message('exec-auth', record.body), record.signature),
    'invalid_signature',
  )
  check(auth.expiresAt > now && auth.expiresAt - now <= 120)
  return auth
}

/** Proves to the server that a request comes from this device. */
export type DeviceRequest = {
  instance: Uint8Array
  device: Uint8Array
  method: string
  path: string
  bodyHash: Uint8Array
  /** In seconds. */
  time: number
  nonce: Uint8Array
}
export function parseDeviceRequest(raw: Uint8Array): DeviceRequest {
  check(raw.length > 0 && raw.length <= 1024)
  const m = map(decode(raw, true), [0, 1, 2, 3, 4, 5, 6])
  const method = m.get(2),
    path = m.get(3)
  check(typeof method === 'string' && /^[A-Z]{1,16}$/.test(method))
  check(typeof path === 'string' && path.length <= 512 && /^\/[!-~]*$/.test(path))
  check(!/[?#]/.test(path))
  return {
    instance: nonzero(m.get(0)),
    device: nonzero(m.get(1)),
    method,
    path,
    bodyHash: bytes(m.get(4), 32),
    time: uint(m.get(5)),
    nonce: bytes(m.get(6), 16),
  }
}
export function deviceRequestBody(r: DeviceRequest) {
  return encode(fields(r.instance, r.device, r.method, r.path, r.bodyHash, r.time, r.nonce), true)
}
export function signDeviceRequest(r: DeviceRequest, seed: Uint8Array): Signed {
  const body = deviceRequestBody(r)
  parseDeviceRequest(body)
  return signBytes('request', body, seed)
}
export function verifyDeviceRequest(
  state: State,
  team: State,
  record: Signed,
  request: { method: string; path: string; body: Uint8Array },
  now: number,
) {
  const r = parseDeviceRequest(record.body)
  check(equalBytes(r.instance, state.instance), 'chain_conflict')
  const device = writer(state, team, r.device, true)
  check(verify(device.sign, message('request', record.body), record.signature), 'invalid_signature')
  check(
    r.method === request.method &&
      r.path === request.path &&
      equalBytes(r.bodyHash, sha256(request.body)) &&
      Math.abs(r.time - now) <= 120,
  )
  return r
}
