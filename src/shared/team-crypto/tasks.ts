import { equalBytes } from '@noble/ciphers/utils.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { bytes, check, decode, encode, fields, list, map, uint, type Value } from './cbor'
import { active, lead, type State } from './chain'
import { decryptObject, objectDigest, seal, unwrapDEK, wrapAAD, type ObjectContext } from './object'
import {
  digest,
  head,
  matches,
  message,
  sameScope,
  signBytes,
  uuid,
  verify,
  type Head,
  type Scope,
  type Signed,
} from './suite'

export const TaskAction = {
  create: 1,
  updateContent: 2,
  assign: 3,
  claim: 4,
  reject: 5,
  reassign: 6,
  cancel: 7,
  deliver: 8,
  accept: 9,
  return: 10,
  startManual: 11,
  release: 12,
  reconfirm: 13,
  finishManual: 14,
} as const
export const TaskObject = { content: 16, reason: 17, delivery: 18, review: 19 } as const
export type TaskObjectType = (typeof TaskObject)[keyof typeof TaskObject]

export type TaskScope = Scope & { project: Uint8Array }
export type TaskEvent = TaskScope & {
  task: Uint8Array
  seq: number
  previous?: Uint8Array
  action: number
  expectedRevision: number
  assignmentGen: number
  author: Uint8Array
  teamHead: Head
  projectHead: Head
  object?: { type: number; id: Uint8Array; version: number; digest: Uint8Array }
  assignee?: Uint8Array
  reviewer?: Uint8Array
  priority?: number
  confirmDuplicateRisk?: boolean
  time: number
  attempt?: Uint8Array
  delivery?: Uint8Array
  contentDigest?: Uint8Array
}

const maxBody = 4096
const always = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 18]
/** The fields an action has to carry and may carry beside `always`. Any other is refused. */
const rules: Record<number, { need: number[]; may: number[]; object?: TaskObjectType }> = {
  [TaskAction.create]: { need: [13], may: [14, 15, 16], object: TaskObject.content },
  [TaskAction.updateContent]: { need: [13], may: [16], object: TaskObject.content },
  [TaskAction.assign]: { need: [14], may: [13, 15], object: TaskObject.reason },
  [TaskAction.claim]: { need: [14], may: [] },
  [TaskAction.reject]: { need: [], may: [13], object: TaskObject.reason },
  [TaskAction.reassign]: { need: [14], may: [13, 15, 17], object: TaskObject.reason },
  [TaskAction.cancel]: { need: [], may: [13], object: TaskObject.reason },
  [TaskAction.deliver]: { need: [13, 19], may: [], object: TaskObject.delivery },
  [TaskAction.accept]: { need: [13, 20], may: [], object: TaskObject.review },
  [TaskAction.return]: { need: [13, 20], may: [], object: TaskObject.review },
  [TaskAction.startManual]: { need: [19], may: [] },
  [TaskAction.release]: { need: [], may: [13, 17], object: TaskObject.reason },
  [TaskAction.reconfirm]: { need: [21], may: [14, 15] },
  [TaskAction.finishManual]: { need: [19], may: [] },
}

export function nonzero(value: Value | undefined) {
  const id = bytes(value, 16)
  check(id.some((b) => b !== 0))
  return id
}

export function parseTaskEvent(raw: Uint8Array): TaskEvent {
  check(raw.length > 0 && raw.length <= maxBody)
  const v = decode(raw)
  check(v instanceof Map)
  const action = uint(v.get(7), 1, 14)
  const rule = rules[action]
  const first = action === TaskAction.create
  const m = map(v, [...always, ...(first ? [] : [6]), ...rule.need], rule.may)
  const task = uuid(m.get(4))
  let object: TaskEvent['object']
  if (m.has(13)) {
    const ref = list(m.get(13), 4, 4)
    object = {
      type: uint(ref[0]),
      id: uuid(ref[1]),
      version: uint(ref[2], 1),
      digest: bytes(ref[3], 32),
    }
    check(object.type === rule.object)
    if (object.type === TaskObject.content)
      check(equalBytes(object.id, task) && (object.version === 1) === first)
    else check(object.version === 1)
  }
  check(m.get(0) === 1)
  if (m.has(17)) check(m.get(17) === 1)
  return {
    instance: nonzero(m.get(1)),
    team: nonzero(m.get(2)),
    project: nonzero(m.get(3)),
    task,
    seq: first ? uint(m.get(5), 1, 1) : uint(m.get(5), 2),
    previous: first ? undefined : bytes(m.get(6), 32),
    action,
    expectedRevision: first ? uint(m.get(8), 0, 0) : uint(m.get(8), 1),
    assignmentGen: first ? uint(m.get(9), 1, 1) : uint(m.get(9), 1),
    author: nonzero(m.get(10)),
    teamHead: head(m.get(11)),
    projectHead: head(m.get(12)),
    object,
    assignee: m.has(14) ? nonzero(m.get(14)) : undefined,
    reviewer: m.has(15) ? nonzero(m.get(15)) : undefined,
    priority: m.has(16) ? uint(m.get(16), 1, 4) : undefined,
    confirmDuplicateRisk: m.has(17) || undefined,
    time: uint(m.get(18)),
    attempt: m.has(19) ? uuid(m.get(19)) : undefined,
    delivery: m.has(20) ? uuid(m.get(20)) : undefined,
    contentDigest: m.has(21) ? bytes(m.get(21), 32) : undefined,
  }
}
export function taskEventBody(e: TaskEvent) {
  return encode(
    fields(
      1,
      e.instance,
      e.team,
      e.project,
      e.task,
      e.seq,
      e.previous,
      e.action,
      e.expectedRevision,
      e.assignmentGen,
      e.author,
      e.teamHead,
      e.projectHead,
      e.object && [e.object.type, e.object.id, e.object.version, e.object.digest],
      e.assignee,
      e.reviewer,
      e.priority,
      e.confirmDuplicateRisk ? 1 : undefined,
      e.time,
      e.attempt,
      e.delivery,
      e.contentDigest,
    ),
  )
}
export function signTaskEvent(e: TaskEvent, seed: Uint8Array): Signed {
  const body = taskEventBody(e)
  parseTaskEvent(body)
  return signBytes('task-event', body, seed)
}
export function taskEventHash(body: Uint8Array) {
  return digest('task-event', body)
}

/** Whether only a project lead may take this step. */
export function leadOnly(e: Pick<TaskEvent, 'action' | 'assignee' | 'reviewer'>) {
  switch (e.action) {
    case TaskAction.create:
      return !!e.assignee || !!e.reviewer
    case TaskAction.assign:
    case TaskAction.reassign:
    case TaskAction.release:
    case TaskAction.cancel:
    case TaskAction.reconfirm:
      return true
    default:
      return false
  }
}
function desktopOnly(action: number) {
  return (
    action === TaskAction.deliver ||
    action === TaskAction.startManual ||
    action === TaskAction.finishManual
  )
}

/** The team's state, once it is known to be the one the project's state goes with. */
function teamOf(state: State, team: State | undefined) {
  check(state.project && !state.recovering, 'commit_forbidden')
  check(
    state.head &&
      state.teamHead &&
      team?.head &&
      !team.project &&
      equalBytes(team.instance, state.instance) &&
      equalBytes(team.team, state.team),
    'chain_conflict',
  )
  return team
}
/** A device whose member may still write in the project. Desktops have kind 1, phones kind 2. */
export function writer(state: State, team: State, id: Uint8Array, desktop: boolean) {
  const d = team.devices.get(hex(id))
  check(
    d && !d.revoked && d.kind <= (desktop ? 1 : 2) && active(state, team, d.account),
    'commit_forbidden',
  )
  return d
}

/**
 * Checks a step against the states of both chains at the heads it names, not the newest ones.
 * `previous` is the step before it, or undefined for the first.
 */
export function verifyTaskEvent(
  state: State,
  team: State | undefined,
  record: Signed,
  previous: Head | undefined,
) {
  const t = teamOf(state, team)
  const event = parseTaskEvent(record.body)
  check(sameScope(event, state))
  check(
    matches(event.teamHead, t.head) &&
      matches(event.projectHead, state.head) &&
      event.teamHead[0] >= state.teamHead![0],
    'chain_conflict',
  )
  check(
    previous
      ? event.previous && event.seq === previous[0] + 1 && equalBytes(event.previous, previous[1])
      : event.action === TaskAction.create,
    'chain_conflict',
  )
  const device = writer(state, t, event.author, desktopOnly(event.action))
  check(!leadOnly(event) || lead(state, t, device.account), 'commit_forbidden')
  check(
    event.action !== TaskAction.claim || hex(event.assignee!) === device.account,
    'commit_forbidden',
  )
  check(
    verify(device.sign, message('task-event', record.body), record.signature),
    'invalid_signature',
  )
  return { event, device }
}

export function verifyTaskReceipt(
  scope: TaskScope,
  task: Uint8Array,
  [seq, hash]: Head,
  signature: Uint8Array,
  publicKeys: Uint8Array[],
) {
  check(seq >= 1, 'invalid_receipt')
  const body = encode(
    fields(
      nonzero(scope.instance),
      nonzero(scope.team),
      nonzero(scope.project),
      uuid(task),
      uint(seq),
      bytes(hash, 32),
    ),
  )
  const input = message('task-receipt', body)
  check(
    publicKeys.some((pk) => verify(pk, input, signature)),
    'invalid_receipt',
  )
}

export function receiveTaskEvent(
  state: State,
  team: State | undefined,
  record: Signed,
  previous: Head | undefined,
  receipt: Uint8Array,
  publicKeys: Uint8Array[],
) {
  const { event, device } = verifyTaskEvent(state, team, record, previous)
  const at: Head = [event.seq, taskEventHash(record.body)]
  verifyTaskReceipt(event, event.task, at, receipt, publicKeys)
  return { event, device, head: at }
}

/**
 * Whether whoever took a verified step has kept the right to it ever since the heads it names, up to
 * the newest states of both chains: the device, the same stay in the team and the project and, for
 * what only a lead may do, the same time as lead. `creator` is the account that made the task: it
 * writes the content without leading.
 */
export function taskAuthorStillValid(state: State, team: State, event: TaskEvent, creator: string) {
  if (
    !state.project ||
    state.recovering ||
    team.project ||
    !equalBytes(team.instance, state.instance) ||
    !equalBytes(team.team, state.team)
  )
    return false
  const [teamSeq] = event.teamHead
  const [seq] = event.projectHead
  const d = team.devices.get(hex(event.author))
  if (!d || d.revoked || d.kind > (desktopOnly(event.action) ? 1 : 2) || d.added > teamSeq)
    return false
  if (!active(state, team, d.account)) return false
  const { role, added, roleSeq } = state.members.get(d.account)!
  if (team.members.get(d.account)!.since > teamSeq || added > seq) return false
  const asLead =
    leadOnly(event) || (event.action === TaskAction.updateContent && d.account !== creator)
  return !asLead || (role === 1 && roleSeq <= seq)
}

function parseTaskHeader(raw: Uint8Array) {
  check(raw.length > 0 && raw.length <= 512)
  const m = map(decode(raw), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
  check(m.get(0) === 1)
  return {
    ctx: {
      instance: bytes(m.get(1), 16),
      team: bytes(m.get(2), 16),
      project: bytes(m.get(3), 16),
      type: uint(m.get(4)),
      id: uuid(m.get(5)),
      version: uint(m.get(6), 1),
      epoch: uint(m.get(7), 1),
    },
    author: bytes(m.get(8), 16),
    teamHead: head(m.get(9)),
    projectHead: head(m.get(10)),
    nonce: bytes(m.get(11), 12),
    wrapNonce: bytes(m.get(12), 12),
    wrapped: bytes(m.get(13), 48),
  }
}
function validSize(type: number, ciphertext: Uint8Array) {
  const n = ciphertext.length - 16
  return (
    type >= TaskObject.content &&
    type <= TaskObject.review &&
    n > 0 &&
    n <= 32 << 10 &&
    n % 256 === 0 &&
    (n <= 4096 || n % 1024 === 0)
  )
}

/** Checks the text a verified step points to, with the same states as the step. */
export function verifyTaskObject(
  state: State,
  team: State | undefined,
  event: TaskEvent,
  record: Signed,
  ciphertext: Uint8Array,
) {
  const t = teamOf(state, team)
  const ref = event.object
  check(ref, 'invalid_object')
  const h = parseTaskHeader(record.body)
  check(sameScope(h.ctx, state))
  check(validSize(h.ctx.type, ciphertext), 'invalid_object')
  check(
    matches(h.teamHead, t.head) &&
      matches(h.projectHead, state.head) &&
      h.teamHead[0] >= state.teamHead![0] &&
      matches(h.teamHead, event.teamHead) &&
      matches(h.projectHead, event.projectHead),
    'chain_conflict',
  )
  check(h.ctx.epoch === state.epoch, 'stale_epoch')
  check(
    equalBytes(h.author, event.author) &&
      h.ctx.type === ref.type &&
      equalBytes(h.ctx.id, ref.id) &&
      h.ctx.version === ref.version &&
      equalBytes(ref.digest, objectDigest(record.body, ciphertext)),
    'invalid_object',
  )
  const device = writer(state, t, h.author, h.ctx.type === TaskObject.delivery)
  check(
    verify(device.sign, message('object-sig', record.body, sha256(ciphertext)), record.signature),
    'invalid_signature',
  )
  return h
}

/**
 * Opens a text that `verifyTaskObject` has accepted, now or before it was saved. Undefined without
 * the project's key of its epoch.
 */
export function openTaskObject(
  header: Uint8Array,
  ciphertext: Uint8Array,
  keyOf: (epoch: number) => Uint8Array | undefined,
) {
  const h = parseTaskHeader(header)
  const key = keyOf(h.ctx.epoch)
  if (!key) return undefined
  const dek = unwrapDEK(key, h.wrapNonce, h.wrapped, wrapAAD(h.ctx))
  try {
    return decryptObject(dek, h.nonce, header, ciphertext, h.ctx.type)
  } finally {
    dek.fill(0)
  }
}

/** Encrypts and signs a text at the newest heads. `plain` comes from `encodeTaskPayload`. */
export function sealTaskObject(
  ref: { type: TaskObjectType; id: Uint8Array; version: number },
  state: State,
  team: State,
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  plain: Uint8Array,
) {
  const t = teamOf(state, team)
  const device = writer(state, t, signer, ref.type === TaskObject.delivery)
  check(equalBytes(device.sign, ed25519.getPublicKey(seed)), 'commit_forbidden')
  const ctx: ObjectContext = {
    instance: state.instance,
    team: state.team,
    project: state.project,
    ...ref,
    epoch: state.epoch,
  }
  return seal(ctx, { team: t.head, project: state.head }, signer, seed, key, plain)
}
