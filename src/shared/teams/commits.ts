// High-level v5.1 commit builders, HPKE envelope sealing, transfer-accept signing,
// and recovery-code confirmation helpers built directly over `@shared/team-crypto`.

import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js'
import { check, fields, type Value } from '../team-crypto/cbor'
import {
  active,
  apply,
  checkEnvelopes,
  initial,
  lead,
  objectKey,
  recipientIDs,
  withRole,
  type State,
} from '../team-crypto/chain'
import { sealEnvelope } from '../team-crypto/envelope'
import { recovery } from '../team-crypto/identity'
import { objectDigest, sealObject } from '../team-crypto/object'
import {
  compare,
  deviceID,
  keyCheck,
  recipientsHash,
  signBody,
  type Head,
  type Keys,
  type Scope,
} from '../team-crypto/suite'
import type { ProjectRole, RecoveryCodeChallengeGroup, TeamRole } from './types'

export interface SigningDevice extends Keys {
  seed: Uint8Array
  secret: Uint8Array
}

export interface ProjectAnchorInput {
  projectId: string
  head: Head
}

export interface BuiltCommitResult {
  body: Uint8Array
  signature: Uint8Array
  nextState: State
  epochKey?: Uint8Array
  /** Map of canonical lowercase device UUID -> 80-byte HPKE envelope. */
  envelopes?: Map<string, Uint8Array>
}

export interface BuiltRotatedCommitResult extends BuiltCommitResult {
  epochKey: Uint8Array
  envelopes: Map<string, Uint8Array>
}

/** Converts a canonical UUID string to 16 big-endian RFC 4122 bytes. */
export function uuidToBytes(id: string): Uint8Array {
  const clean = id.trim().toLowerCase()
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean))
  return hexToBytes(clean.replace(/-/g, ''))
}

/** Converts 16 big-endian RFC 4122 bytes to a canonical lowercase UUID string. */
export function bytesToUuid(raw: Uint8Array): string {
  check(raw.length === 16)
  const h = bytesToHex(raw)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Generates a random RFC 4122 UUIDv4 string. */
export function generateUuidV4(): string {
  const raw = randomBytes(16)
  raw[6] = (raw[6]! & 0x0f) | 0x40
  raw[8] = (raw[8]! & 0x3f) | 0x80
  return bytesToUuid(raw)
}

/** Encodes bytes as canonical standard base64 with `=` padding (protocol JSON wire format). */
export function toBase64(data: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < data.length; i++) bin += String.fromCharCode(data[i]!)
  return btoa(bin)
}

/** Decodes standard base64 into a Uint8Array. */
export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Encodes bytes as unpadded base64url (for URL fragments and QR payloads). */
export function toBase64Url(data: Uint8Array): string {
  return toBase64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** Decodes unpadded base64url into a Uint8Array. */
export function fromBase64Url(b64u: string): Uint8Array {
  const padded =
    b64u.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (b64u.length % 4)) % 4)
  return fromBase64(padded)
}

/** Picks 4 distinct random group indices (1..14) from a formatted `YTRK`/`YPRK` recovery code. */
export function pickRecoveryVerifyGroups(
  formattedCode: string,
  rand: () => number = () => {
    const r = randomBytes(4)
    return (((r[0]! << 24) | (r[1]! << 16) | (r[2]! << 8) | r[3]!) >>> 0) / 0x1_0000_0000
  },
): RecoveryCodeChallengeGroup[] {
  const groups = formattedCode.split('-').slice(1)
  check(groups.length === 14)
  const indices = Array.from({ length: 14 }, (_, i) => i + 1)
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[indices[i], indices[j]] = [indices[j]!, indices[i]!]
  }
  return indices
    .slice(0, 4)
    .sort((a, b) => a - b)
    .map((index) => ({ index, expected: groups[index - 1]! }))
}

/** Verifies user-entered recovery code confirmation groups (case-insensitive, trimmed). */
export function verifyRecoveryGroups(
  formattedCode: string,
  answers: ReadonlyArray<{ index: number; value: string }>,
): boolean {
  const groups = formattedCode.split('-').slice(1)
  if (groups.length !== 14 || answers.length < 4) return false
  const seen = new Set<number>()
  for (const ans of answers) {
    if (ans.index < 1 || ans.index > 14 || seen.has(ans.index)) return false
    seen.add(ans.index)
    const clean = ans.value.replace(/[\s-]/g, '').toUpperCase()
    if (clean !== groups[ans.index - 1]) return false
  }
  return seen.size >= 4
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function sortUniqueBytes(items: Uint8Array[]): Uint8Array[] {
  const sorted = [...items].sort(compare)
  return sorted.filter((item, idx) => idx === 0 || compare(sorted[idx - 1]!, item) !== 0)
}

function encodeAnchors(anchors?: readonly ProjectAnchorInput[]): Value[] | undefined {
  if (!anchors || anchors.length === 0) return undefined
  const pairs = anchors.map((a) => ({ id: uuidToBytes(a.projectId), head: a.head }))
  pairs.sort((left, right) => compare(left.id, right.id))
  return pairs.map((p) => [p.id, p.head[0], p.head[1]])
}

function encodeEvents(eventIds?: readonly string[]): Uint8Array[] | undefined {
  if (!eventIds || eventIds.length === 0) return undefined
  return sortUniqueBytes(eventIds.map(uuidToBytes))
}

function buildCommitBody(params: {
  scope: Scope
  seq: number
  previous?: Uint8Array
  signerDeviceId: Uint8Array
  ops: Value[]
  teamHead?: Head
  eventIds?: readonly string[]
  anchors?: readonly ProjectAnchorInput[]
  timeSec?: number
}): Value {
  const isProject = params.scope.project !== undefined
  return fields(
    1,
    isProject ? 2 : 1,
    params.scope.instance,
    params.scope.team,
    params.scope.project,
    params.seq,
    params.seq > 0 ? params.previous : undefined,
    params.signerDeviceId,
    params.ops,
    isProject ? params.teamHead : undefined,
    encodeEvents(params.eventIds),
    params.timeSec ?? nowSeconds(),
    !isProject ? encodeAnchors(params.anchors) : undefined,
  )
}

/** Seals `epochKey` to every recipient in `state.recipients` and checks completeness. */
export async function sealScopeEnvelopes(
  state: State,
  teamState: State,
  epochKey: Uint8Array,
): Promise<Map<string, Uint8Array>> {
  const scope: Scope = state.project
    ? { instance: state.instance, team: state.team, project: state.project }
    : { instance: state.instance, team: state.team }
  const checkBytes = keyCheck(scope, state.epoch, epochKey)
  const envelopesByHex = new Map<string, Uint8Array>()
  const envelopesByUuid = new Map<string, Uint8Array>()

  for (const recipientId of state.recipients) {
    const idHex = bytesToHex(recipientId)
    const dev = teamState.devices.get(idHex) ?? state.devices.get(idHex)
    check(dev && !dev.revoked, 'invalid_recipients')
    const env = await sealEnvelope(
      { ...scope, epoch: state.epoch, recipient: recipientId, check: checkBytes },
      dev.kem,
      epochKey,
    )
    envelopesByHex.set(idHex, env)
    envelopesByUuid.set(bytesToUuid(recipientId), env)
  }
  checkEnvelopes(state, envelopesByHex)
  return envelopesByUuid
}

function computeNextRecipients(
  base: State,
  team: State,
  mutate: (draft: State) => void,
): Uint8Array[] {
  const draft: State = {
    ...base,
    members: new Map(base.members),
    devices: new Map(base.devices),
    publications: new Map(base.publications),
  }
  mutate(draft)
  return recipientIDs(draft, base.project ? team : draft)
}

function rotationOp(
  scope: Scope,
  nextEpoch: number,
  epochKey: Uint8Array,
  recipients: Uint8Array[],
): Value {
  return fields(
    scope.project ? 27 : 8,
    nextEpoch,
    keyCheck(scope, nextEpoch, epochKey),
    recipientsHash(recipients),
  )
}

function signAndVerify(
  baseState: State,
  teamState: State | undefined,
  commitBody: Value,
  signerSeed: Uint8Array,
): { body: Uint8Array; signature: Uint8Array; nextState: State } {
  const signed = signBody('commit', commitBody, signerSeed)
  const nextState = apply(baseState, signed, teamState)
  return { ...signed, nextState }
}

/** Builds a team genesis commit (seq 0) and seals epoch-1 TK envelopes for all initial recipients. */
export async function buildTeamGenesisCommit(params: {
  instanceId: string
  teamId: string
  mode: 1 | 2
  recoveryMode: 1 | 2
  ownerAccountId: string
  ownerDevice: SigningDevice
  ownerDeviceKind: 1 | 2
  teamRecoverySeed: Uint8Array
  companyRecoveryKeys?: Keys
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const scope: Scope = {
    instance: uuidToBytes(params.instanceId),
    team: uuidToBytes(params.teamId),
  }
  const base = initial(scope, params.mode)
  const ownerBytes = uuidToBytes(params.ownerAccountId)
  const ownerDevId = deviceID(params.ownerDevice)
  const kind3 = recovery(params.teamRecoverySeed, 3)
  const kind3Id = deviceID(kind3)
  const recipients: Uint8Array[] = [ownerDevId, kind3Id]
  const ops: Value[] = [
    fields(1, params.mode, params.recoveryMode, ownerBytes),
    fields(
      6,
      ownerBytes,
      params.ownerDevice.sign,
      params.ownerDevice.kem,
      params.ownerDeviceKind,
      0,
    ),
    fields(6, undefined, kind3.sign, kind3.kem, 3, 0),
  ]
  if (params.recoveryMode === 2) {
    check(params.companyRecoveryKeys, 'invalid_commit')
    ops.push(
      fields(6, undefined, params.companyRecoveryKeys.sign, params.companyRecoveryKeys.kem, 5, 0),
    )
    recipients.push(deviceID(params.companyRecoveryKeys))
  }
  recipients.sort(compare)

  const epochKey = randomBytes(32)
  ops.push(rotationOp(scope, 1, epochKey, recipients))
  const bodyValue = buildCommitBody({
    scope,
    seq: 0,
    signerDeviceId: ownerDevId,
    ops,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    base,
    undefined,
    bodyValue,
    params.ownerDevice.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
  kind3.signSeed.fill(0)
  kind3.secret.fill(0)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Builds a commit adding a new member (op 2) + their first device (op 6 method 3 or 4) + rotation (op 8). */
export async function buildTeamAddMemberAndDeviceCommit(params: {
  state: State
  signer: SigningDevice
  memberAccountId: string
  memberDevice: Keys
  memberDeviceKind: 1 | 2
  method: 3 | 4
  requestId: string
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const memberBytes = uuidToBytes(params.memberAccountId)
  const memberHex = bytesToHex(memberBytes)
  const newDevId = deviceID(params.memberDevice)
  const newDevHex = bytesToHex(newDevId)
  const alreadyMember = params.state.members.has(memberHex)
  const ops: Value[] = []
  if (!alreadyMember) {
    ops.push(fields(2, memberBytes))
  }
  ops.push(
    fields(
      6,
      memberBytes,
      params.memberDevice.sign,
      params.memberDevice.kem,
      params.memberDeviceKind,
      params.method,
      uuidToBytes(params.requestId),
    ),
  )

  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const nextEpoch = params.state.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.state, params.state, (draft) => {
    if (!alreadyMember) {
      draft.members.set(memberHex, withRole(draft, undefined, 2, params.state.head![0] + 1))
    }
    draft.devices.set(newDevHex, {
      ...params.memberDevice,
      kind: params.memberDeviceKind,
      account: memberHex,
      added: params.state.head![0] + 1,
      revoked: false,
    })
  })
  ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.state,
    undefined,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Builds a commit adding a member's own additional device (method 1 QR or 2 SAS); does not rotate TK. */
export function buildTeamAddOwnDeviceCommit(params: {
  state: State
  signer: SigningDevice
  accountId: string
  newDevice: Keys
  newDeviceKind: 1 | 2
  method: 1 | 2
  requestId: string
  timeSec?: number
}): BuiltCommitResult {
  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const ops: Value[] = [
    fields(
      6,
      uuidToBytes(params.accountId),
      params.newDevice.sign,
      params.newDevice.kem,
      params.newDeviceKind,
      params.method,
      uuidToBytes(params.requestId),
    ),
  ]
  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    timeSec: params.timeSec,
  })
  return signAndVerify(params.state, undefined, bodyValue, params.signer.seed)
}

const TEAM_REMOVE_REASON: Record<'removed' | 'suspended' | 'disabled' | 'erased', number> = {
  removed: 1,
  suspended: 2,
  disabled: 3,
  erased: 4,
}

/** Builds a team member removal/suspension commit (op 3 + op 7 all active devices + op 8 + field 12 anchors). */
export async function buildTeamRemoveMemberCommit(params: {
  state: State
  signer: SigningDevice
  accountId: string
  reason: 'removed' | 'suspended' | 'disabled' | 'erased'
  eventIds?: readonly string[]
  anchors?: readonly ProjectAnchorInput[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const targetBytes = uuidToBytes(params.accountId)
  const targetHex = bytesToHex(targetBytes)
  const activeDevices = [...params.state.devices.entries()].filter(
    ([, d]) => !d.revoked && d.kind <= 2 && d.account === targetHex,
  )
  const ops: Value[] = [fields(3, targetBytes, TEAM_REMOVE_REASON[params.reason])]
  for (const [devHex] of activeDevices) {
    ops.push(fields(7, hexToBytes(devHex), 2))
  }

  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const nextEpoch = params.state.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.state, params.state, (draft) => {
    draft.members.delete(targetHex)
    for (const [devHex, dev] of activeDevices) {
      draft.devices.set(devHex, { ...dev, revoked: true })
    }
  })
  ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    eventIds: params.eventIds,
    anchors: params.anchors,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.state,
    undefined,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Builds a team role change commit (op 4); rotates TK automatically on demotion to member. */
export async function buildTeamRoleChangeCommit(params: {
  state: State
  signer: SigningDevice
  accountId: string
  newRole: Exclude<TeamRole, 'owner'>
  timeSec?: number
}): Promise<BuiltCommitResult> {
  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const roleCode = params.newRole === 'admin' ? 1 : 2
  const ops: Value[] = [fields(4, uuidToBytes(params.accountId), roleCode)]
  let epochKey: Uint8Array | undefined
  if (roleCode === 2) {
    epochKey = randomBytes(32)
    const recipients = recipientIDs(params.state, params.state)
    ops.push(rotationOp(scope, params.state.epoch + 1, epochKey, recipients))
  }
  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    timeSec: params.timeSec,
  })
  const signed = signAndVerify(params.state, undefined, bodyValue, params.signer.seed)
  if (!epochKey) return signed
  const envelopes = await sealScopeEnvelopes(signed.nextState, signed.nextState, epochKey)
  return { ...signed, epochKey, envelopes }
}

/** Builds a device revocation commit (op 7 + op 8 + optional field 10 events & field 12 anchors). */
export async function buildTeamRevokeDeviceCommit(params: {
  state: State
  signer: SigningDevice
  deviceId: string
  reason: 1 | 2 | 3 | 4 | 5
  eventIds?: readonly string[]
  anchors?: readonly ProjectAnchorInput[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const devBytes = uuidToBytes(params.deviceId)
  const devHex = bytesToHex(devBytes)
  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const nextEpoch = params.state.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.state, params.state, (draft) => {
    const dev = draft.devices.get(devHex)
    if (dev) draft.devices.set(devHex, { ...dev, revoked: true })
  })
  const ops: Value[] = [
    fields(7, devBytes, params.reason),
    rotationOp(scope, nextEpoch, epochKey, recipients),
  ]
  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    eventIds: params.eventIds,
    anchors: params.anchors,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.state,
    undefined,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Signs the `yuyu-team/v1/transfer-accept` pre-authorization on the new owner's device. */
export function signTransferAccept(params: {
  instanceId: string
  teamId: string
  newOwnerAccountId: string
  oldRecoveryDeviceId: string
  newRecoveryKeys: Keys
  acceptDevice: SigningDevice
  issuedTeamHead: Head
}): { body: Uint8Array; signature: Uint8Array } {
  const payload = fields(
    uuidToBytes(params.instanceId),
    uuidToBytes(params.teamId),
    uuidToBytes(params.newOwnerAccountId),
    uuidToBytes(params.oldRecoveryDeviceId),
    params.newRecoveryKeys.sign,
    params.newRecoveryKeys.kem,
    deviceID(params.acceptDevice),
    [params.issuedTeamHead[0], params.issuedTeamHead[1]],
  )
  return signBody('transfer-accept', payload, params.acceptDevice.seed)
}

/** Builds an atomic single-commit owner transfer (`[op 5, op 7 old kind 3, op 6 new kind 3, op 8]`). */
export async function buildTeamTransferOwnerCommit(params: {
  state: State
  signer: SigningDevice
  newOwnerAccountId: string
  acceptDeviceId: string
  acceptSignature: Uint8Array
  newRecoveryKeys: Keys
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const oldKind3Entry = [...params.state.devices.entries()].find(
    ([, d]) => d.kind === 3 && !d.revoked,
  )
  check(oldKind3Entry, 'invalid_commit')
  const [oldKind3Hex, oldKind3] = oldKind3Entry
  const oldKind3Bytes = hexToBytes(oldKind3Hex)
  const newKind3Id = deviceID(params.newRecoveryKeys)
  const newKind3Hex = bytesToHex(newKind3Id)
  const scope: Scope = { instance: params.state.instance, team: params.state.team }
  const nextEpoch = params.state.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.state, params.state, (draft) => {
    draft.devices.set(oldKind3Hex, { ...oldKind3, revoked: true })
    draft.devices.set(newKind3Hex, {
      ...params.newRecoveryKeys,
      kind: 3,
      account: '',
      added: params.state.head![0] + 1,
      revoked: false,
    })
  })
  const ops: Value[] = [
    fields(
      5,
      uuidToBytes(params.newOwnerAccountId),
      uuidToBytes(params.acceptDeviceId),
      params.acceptSignature,
    ),
    fields(7, oldKind3Bytes, 4),
    fields(6, undefined, params.newRecoveryKeys.sign, params.newRecoveryKeys.kem, 3, 5),
    rotationOp(scope, nextEpoch, epochKey, recipients),
  ]
  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.state,
    undefined,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** The anchor query and the two sets of op 7 entries must name exactly the same devices. */
export function teamRecoveryTargets(state: State, previous: Keys) {
  const oldOwnerDevices = [...state.devices].filter(
    ([, d]) => !d.revoked && d.kind <= 2 && d.account === state.owner,
  )
  const oldKind3Id = deviceID(previous)
  const deviceIds = oldOwnerDevices.map(([hex]) => bytesToUuid(hexToBytes(hex)))
  deviceIds.push(bytesToUuid(oldKind3Id))
  return { oldOwnerDevices, oldKind3Id, deviceIds }
}

/** Builds a kind-3 owner recovery commit revoking all old owner devices, adding new device, and rotating YTRK. */
export async function buildTeamRecoveryCommit(params: {
  state: State
  oldRecoverySeed: Uint8Array
  newOwnerDevice: Keys
  newOwnerDeviceKind: 1 | 2
  newRecoverySeed: Uint8Array
  anchors?: readonly ProjectAnchorInput[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const oldKind3 = recovery(params.oldRecoverySeed, 3)
  const newKind3 = recovery(params.newRecoverySeed, 3)
  try {
    const { oldOwnerDevices, oldKind3Id } = teamRecoveryTargets(params.state, oldKind3)
    const oldKind3Hex = bytesToHex(oldKind3Id)
    const newKind3Id = deviceID(newKind3)
    const newKind3Hex = bytesToHex(newKind3Id)
    const ownerBytes = hexToBytes(params.state.owner)
    const ops: Value[] = []
    for (const [devHex] of oldOwnerDevices) {
      ops.push(fields(7, hexToBytes(devHex), 4))
    }
    ops.push(
      fields(
        6,
        ownerBytes,
        params.newOwnerDevice.sign,
        params.newOwnerDevice.kem,
        params.newOwnerDeviceKind,
        5,
        uuidToBytes(generateUuidV4()),
      ),
    )
    ops.push(fields(7, oldKind3Id, 4))
    ops.push(fields(6, undefined, newKind3.sign, newKind3.kem, 3, 5))

    const scope: Scope = { instance: params.state.instance, team: params.state.team }
    const nextEpoch = params.state.epoch + 1
    const epochKey = randomBytes(32)
    const newOwnerDevHex = bytesToHex(deviceID(params.newOwnerDevice))
    const recipients = computeNextRecipients(params.state, params.state, (draft) => {
      for (const [devHex, dev] of oldOwnerDevices) {
        draft.devices.set(devHex, { ...dev, revoked: true })
      }
      const oldRec = draft.devices.get(oldKind3Hex)
      if (oldRec) draft.devices.set(oldKind3Hex, { ...oldRec, revoked: true })
      draft.devices.set(newOwnerDevHex, {
        ...params.newOwnerDevice,
        kind: params.newOwnerDeviceKind,
        account: params.state.owner,
        added: params.state.head![0] + 1,
        revoked: false,
      })
      draft.devices.set(newKind3Hex, {
        sign: newKind3.sign,
        kem: newKind3.kem,
        kind: 3,
        account: '',
        added: params.state.head![0] + 1,
        revoked: false,
      })
    })
    ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

    const bodyValue = buildCommitBody({
      scope,
      seq: params.state.head![0] + 1,
      previous: params.state.head![1],
      signerDeviceId: oldKind3Id,
      ops,
      anchors: params.anchors,
      timeSec: params.timeSec,
    })
    const { body, signature, nextState } = signAndVerify(
      params.state,
      undefined,
      bodyValue,
      oldKind3.signSeed,
    )
    const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
    return { body, signature, nextState, epochKey, envelopes }
  } finally {
    oldKind3.signSeed.fill(0)
    oldKind3.secret.fill(0)
    newKind3.signSeed.fill(0)
    newKind3.secret.fill(0)
  }
}

/** Rotates the team recovery identity (kind 3) using the owner's approved device. */
export async function buildTeamRotateRecoveryCodeCommit(params: {
  state: State
  signer: SigningDevice
  newRecoverySeed: Uint8Array
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const newKind3 = recovery(params.newRecoverySeed, 3)
  try {
    const oldKind3Entry = [...params.state.devices.entries()].find(
      ([, d]) => d.kind === 3 && !d.revoked,
    )
    check(oldKind3Entry, 'invalid_commit')
    const [oldKind3Hex, oldKind3] = oldKind3Entry
    const newKind3Hex = bytesToHex(deviceID(newKind3))
    const scope: Scope = { instance: params.state.instance, team: params.state.team }
    const nextEpoch = params.state.epoch + 1
    const epochKey = randomBytes(32)
    const recipients = computeNextRecipients(params.state, params.state, (draft) => {
      draft.devices.set(oldKind3Hex, { ...oldKind3, revoked: true })
      draft.devices.set(newKind3Hex, {
        sign: newKind3.sign,
        kem: newKind3.kem,
        kind: 3,
        account: '',
        added: params.state.head![0] + 1,
        revoked: false,
      })
    })
    const ops: Value[] = [
      fields(7, hexToBytes(oldKind3Hex), 3),
      fields(6, undefined, newKind3.sign, newKind3.kem, 3, 5),
      rotationOp(scope, nextEpoch, epochKey, recipients),
    ]
    const bodyValue = buildCommitBody({
      scope,
      seq: params.state.head![0] + 1,
      previous: params.state.head![1],
      signerDeviceId: deviceID(params.signer),
      ops,
      timeSec: params.timeSec,
    })
    const { body, signature, nextState } = signAndVerify(
      params.state,
      undefined,
      bodyValue,
      params.signer.seed,
    )
    const envelopes = await sealScopeEnvelopes(nextState, nextState, epochKey)
    return { body, signature, nextState, epochKey, envelopes }
  } finally {
    newKind3.signSeed.fill(0)
    newKind3.secret.fill(0)
  }
}

/** Builds a pure key rotation commit (`[op 8]` or `[op 27]`) for wrap limit, restore, or envelope recovery. */
export async function buildPureRotationCommit(params: {
  state: State
  teamState?: State
  signer: SigningDevice
  eventIds?: readonly string[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const scope: Scope = params.state.project
    ? { instance: params.state.instance, team: params.state.team, project: params.state.project }
    : { instance: params.state.instance, team: params.state.team }
  const team = params.state.project ? params.teamState! : params.state
  const nextEpoch = params.state.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = recipientIDs(params.state, team)
  const ops: Value[] = [rotationOp(scope, nextEpoch, epochKey, recipients)]
  const bodyValue = buildCommitBody({
    scope,
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    teamHead: params.state.project ? team.head : undefined,
    eventIds: params.eventIds,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.state,
    params.state.project ? team : undefined,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, team, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Encrypts and publishes a team control object (type 5 withdrawal list) with `op 9`. */
export function buildTeamPublishControlCommit(params: {
  state: State
  signer: SigningDevice
  epochKey: Uint8Array
  payload: Uint8Array
  timeSec?: number
}): {
  body: Uint8Array
  signature: Uint8Array
  nextState: State
  object: { version: number; header: Uint8Array; ciphertext: Uint8Array; signature: Uint8Array }
} {
  const key = objectKey(5, params.state.team)
  const version = (params.state.publications.get(key)?.version ?? 0) + 1
  const sealed = sealObject(
    {
      instance: params.state.instance,
      team: params.state.team,
      type: 5,
      id: params.state.team,
      version,
      epoch: params.state.epoch,
    },
    params.state,
    undefined,
    deviceID(params.signer),
    params.signer.seed,
    params.epochKey,
    params.payload,
  )
  const digestBytes = objectDigest(sealed.body, sealed.ciphertext)
  const ops: Value[] = [fields(9, 5, params.state.team, version, digestBytes)]
  const bodyValue = buildCommitBody({
    scope: { instance: params.state.instance, team: params.state.team },
    seq: params.state.head![0] + 1,
    previous: params.state.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    timeSec: params.timeSec,
  })
  const signed = signAndVerify(params.state, undefined, bodyValue, params.signer.seed)
  return {
    ...signed,
    object: {
      version,
      header: sealed.body,
      ciphertext: sealed.ciphertext,
      signature: sealed.signature,
    },
  }
}

/**
 * Builds the atomic project genesis pair required by `POST T/projects`:
 * - seq 0: `[op 21, (optional op 24 YPRK), op 27(epoch 1)]` + epoch-1 PK envelopes
 * - seq 1: `[op 28(type 1, project_id, v1, digest)]` + encrypted type-1 v1 metadata object
 */
export async function buildProjectGenesisCommits(params: {
  teamState: State
  projectId: string
  creatorAccountId: string
  signer: SigningDevice
  metadataPayload: Uint8Array
  projectRecoverySeed?: Uint8Array
  timeSec?: number
}): Promise<{
  genesisCommit: { body: Uint8Array; signature: Uint8Array }
  metadataCommit: { body: Uint8Array; signature: Uint8Array }
  metadataObject: { header: Uint8Array; ciphertext: Uint8Array; signature: Uint8Array }
  genesisState: State
  metadataState: State
  epochKey: Uint8Array
  envelopes: Map<string, Uint8Array>
}> {
  const projectBytes = uuidToBytes(params.projectId)
  const creatorBytes = uuidToBytes(params.creatorAccountId)
  const creatorHex = bytesToHex(creatorBytes)
  const scope: Scope = {
    instance: params.teamState.instance,
    team: params.teamState.team,
    project: projectBytes,
  }
  const base = initial(scope, params.teamState.mode as 1 | 2)
  const ops0: Value[] = [fields(21, creatorBytes)]
  let kind4: ReturnType<typeof recovery> | null = null
  if (params.projectRecoverySeed) {
    kind4 = recovery(params.projectRecoverySeed, 4)
    ops0.push(fields(24, kind4.sign, kind4.kem, creatorBytes))
  }
  try {
    const epochKey = randomBytes(32)
    const recipients = computeNextRecipients(base, params.teamState, (draft) => {
      draft.members.set(creatorHex, withRole(draft, undefined, 1, params.teamState.head![0]))
      if (kind4) {
        draft.devices.set(bytesToHex(deviceID(kind4)), {
          sign: kind4.sign,
          kem: kind4.kem,
          kind: 4,
          account: creatorHex,
          added: 0,
          revoked: false,
        })
      }
    })
    ops0.push(rotationOp(scope, 1, epochKey, recipients))
    const body0 = buildCommitBody({
      scope,
      seq: 0,
      signerDeviceId: deviceID(params.signer),
      ops: ops0,
      teamHead: params.teamState.head,
      timeSec: params.timeSec,
    })
    const signed0 = signAndVerify(base, params.teamState, body0, params.signer.seed)
    const envelopes = await sealScopeEnvelopes(signed0.nextState, params.teamState, epochKey)

    const sealedMeta = sealObject(
      {
        instance: scope.instance,
        team: scope.team,
        project: projectBytes,
        type: 1,
        id: projectBytes,
        version: 1,
        epoch: 1,
      },
      signed0.nextState,
      params.teamState,
      deviceID(params.signer),
      params.signer.seed,
      epochKey,
      params.metadataPayload,
    )
    const ops1: Value[] = [
      fields(28, 1, projectBytes, 1, objectDigest(sealedMeta.body, sealedMeta.ciphertext)),
    ]
    const body1 = buildCommitBody({
      scope,
      seq: 1,
      previous: signed0.nextState.head![1],
      signerDeviceId: deviceID(params.signer),
      ops: ops1,
      teamHead: params.teamState.head,
      timeSec: params.timeSec,
    })
    const signed1 = signAndVerify(signed0.nextState, params.teamState, body1, params.signer.seed)

    return {
      genesisCommit: { body: signed0.body, signature: signed0.signature },
      metadataCommit: { body: signed1.body, signature: signed1.signature },
      metadataObject: {
        header: sealedMeta.body,
        ciphertext: sealedMeta.ciphertext,
        signature: sealedMeta.signature,
      },
      genesisState: signed0.nextState,
      metadataState: signed1.nextState,
      epochKey,
      envelopes,
    }
  } finally {
    kind4?.signSeed.fill(0)
    kind4?.secret.fill(0)
  }
}

/** Builds a project member grant or role change commit (op 22; auto-revokes kind 4 if custodian demoted). */
export async function buildProjectMemberGrantOrRoleCommit(params: {
  projectState: State
  teamState: State
  signer: SigningDevice
  accountId: string
  role: ProjectRole
  timeSec?: number
}): Promise<BuiltCommitResult> {
  const targetBytes = uuidToBytes(params.accountId)
  const targetHex = bytesToHex(targetBytes)
  const roleCode = params.role === 'lead' ? 1 : 2
  const existing = params.projectState.members.get(targetHex)
  const scope: Scope = {
    instance: params.projectState.instance,
    team: params.projectState.team,
    project: params.projectState.project,
  }
  const ops: Value[] = [fields(22, targetBytes, roleCode)]
  const activeKind4 = [...params.projectState.devices.entries()].find(
    ([, d]) => d.kind === 4 && !d.revoked,
  )
  const revokeKind4 = Boolean(activeKind4 && roleCode === 2 && activeKind4[1].account === targetHex)
  if (revokeKind4 && activeKind4) {
    ops.push(fields(25, hexToBytes(activeKind4[0])))
  }
  const needsRotate =
    !existing ||
    roleCode === 2 ||
    revokeKind4 ||
    params.projectState.recipients.some(
      (id) => params.teamState.devices.get(bytesToHex(id))?.revoked,
    )

  let epochKey: Uint8Array | undefined
  if (needsRotate) {
    epochKey = randomBytes(32)
    const nextEpoch = params.projectState.epoch + 1
    const recipients = computeNextRecipients(params.projectState, params.teamState, (draft) => {
      draft.members.set(targetHex, withRole(draft, existing, roleCode, params.teamState.head![0]))
      if (revokeKind4 && activeKind4) {
        draft.devices.set(activeKind4[0], { ...activeKind4[1], revoked: true })
      }
    })
    ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))
  }

  const bodyValue = buildCommitBody({
    scope,
    seq: params.projectState.head![0] + 1,
    previous: params.projectState.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    teamHead: params.teamState.head,
    timeSec: params.timeSec,
  })
  const signed = signAndVerify(params.projectState, params.teamState, bodyValue, params.signer.seed)
  if (!epochKey) return signed
  const envelopes = await sealScopeEnvelopes(signed.nextState, params.teamState, epochKey)
  return { ...signed, epochKey, envelopes }
}

const PROJECT_REVOKE_REASON: Record<
  'lead-revoked' | 'team-removed' | 'disabled' | 'erased',
  number
> = {
  'lead-revoked': 1,
  'team-removed': 2,
  disabled: 3,
  erased: 4,
}

/** Builds a project member revoke commit (op 23 + optional custodian op 25 + op 27). */
export async function buildProjectMemberRevokeCommit(params: {
  projectState: State
  teamState: State
  signer: SigningDevice
  accountId: string
  reason: 'lead-revoked' | 'team-removed' | 'disabled' | 'erased'
  eventIds?: readonly string[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const targetBytes = uuidToBytes(params.accountId)
  const targetHex = bytesToHex(targetBytes)
  const scope: Scope = {
    instance: params.projectState.instance,
    team: params.projectState.team,
    project: params.projectState.project,
  }
  const ops: Value[] = [fields(23, targetBytes, PROJECT_REVOKE_REASON[params.reason])]
  const activeKind4 = [...params.projectState.devices.entries()].find(
    ([, d]) => d.kind === 4 && !d.revoked,
  )
  const revokeKind4 = Boolean(
    activeKind4 &&
    (activeKind4[1].account === targetHex ||
      !lead(params.projectState, params.teamState, activeKind4[1].account)),
  )
  if (revokeKind4 && activeKind4) {
    ops.push(fields(25, hexToBytes(activeKind4[0])))
  }
  const nextEpoch = params.projectState.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.projectState, params.teamState, (draft) => {
    draft.members.delete(targetHex)
    if (revokeKind4 && activeKind4) {
      draft.devices.set(activeKind4[0], { ...activeKind4[1], revoked: true })
    }
  })
  ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

  const bodyValue = buildCommitBody({
    scope,
    seq: params.projectState.head![0] + 1,
    previous: params.projectState.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    teamHead: params.teamState.head,
    eventIds: params.eventIds,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.projectState,
    params.teamState,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, params.teamState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/**
 * Builds a project-level automatic rekey commit carrying field 10 (`eventIds`):
 * emits `op 23` for each still-present removed account, auto-revokes an orphaned kind-4
 * custodian (`op 25`), and always ends with `op 27` (`projectOpRotatePK`) + new envelopes.
 */
export async function buildProjectAutoRekeyCommit(params: {
  projectState: State
  teamState: State
  signer: SigningDevice
  removals: ReadonlyArray<{
    accountId: string
    reason: 'lead-revoked' | 'team-removed' | 'disabled' | 'erased'
  }>
  eventIds: readonly string[]
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const scope: Scope = {
    instance: params.projectState.instance,
    team: params.projectState.team,
    project: params.projectState.project,
  }
  const removedHexes = new Set<string>()
  const ops: Value[] = []
  for (const r of params.removals) {
    const targetBytes = uuidToBytes(r.accountId)
    const targetHex = bytesToHex(targetBytes)
    if (removedHexes.has(targetHex)) continue
    if (!params.projectState.members.has(targetHex)) continue
    removedHexes.add(targetHex)
    ops.push(fields(23, targetBytes, PROJECT_REVOKE_REASON[r.reason]))
    if (ops.length >= 62) break
  }

  const activeKind4 = [...params.projectState.devices.entries()].find(
    ([, d]) => d.kind === 4 && !d.revoked,
  )
  const revokeKind4 = Boolean(
    activeKind4 &&
    (removedHexes.has(activeKind4[1].account) ||
      !lead(params.projectState, params.teamState, activeKind4[1].account)),
  )
  if (revokeKind4 && activeKind4) {
    ops.push(fields(25, hexToBytes(activeKind4[0])))
  }

  const nextEpoch = params.projectState.epoch + 1
  const epochKey = randomBytes(32)
  const recipients = computeNextRecipients(params.projectState, params.teamState, (draft) => {
    for (const hexId of removedHexes) draft.members.delete(hexId)
    if (revokeKind4 && activeKind4) {
      draft.devices.set(activeKind4[0], { ...activeKind4[1], revoked: true })
    }
  })
  ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

  const bodyValue = buildCommitBody({
    scope,
    seq: params.projectState.head![0] + 1,
    previous: params.projectState.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    teamHead: params.teamState.head,
    eventIds: params.eventIds,
    timeSec: params.timeSec,
  })
  const { body, signature, nextState } = signAndVerify(
    params.projectState,
    params.teamState,
    bodyValue,
    params.signer.seed,
  )
  const envelopes = await sealScopeEnvelopes(nextState, params.teamState, epochKey)
  return { body, signature, nextState, epochKey, envelopes }
}

/** Adds or rotates a project recovery identity (kind 4) under a current project lead as custodian. */
export async function buildProjectRecoveryAddOrRotateCommit(params: {
  projectState: State
  teamState: State
  signer: SigningDevice
  custodianAccountId: string
  newProjectRecoverySeed: Uint8Array
  timeSec?: number
}): Promise<BuiltRotatedCommitResult> {
  const newKind4 = recovery(params.newProjectRecoverySeed, 4)
  try {
    const scope: Scope = {
      instance: params.projectState.instance,
      team: params.projectState.team,
      project: params.projectState.project,
    }
    const oldKind4 = [...params.projectState.devices.entries()].find(
      ([, d]) => d.kind === 4 && !d.revoked,
    )
    const custodianBytes = uuidToBytes(params.custodianAccountId)
    const custodianHex = bytesToHex(custodianBytes)
    const ops: Value[] = []
    if (oldKind4) ops.push(fields(25, hexToBytes(oldKind4[0])))
    ops.push(fields(24, newKind4.sign, newKind4.kem, custodianBytes))

    const nextEpoch = params.projectState.epoch + 1
    const epochKey = randomBytes(32)
    const recipients = computeNextRecipients(params.projectState, params.teamState, (draft) => {
      if (oldKind4) draft.devices.set(oldKind4[0], { ...oldKind4[1], revoked: true })
      draft.devices.set(bytesToHex(deviceID(newKind4)), {
        sign: newKind4.sign,
        kem: newKind4.kem,
        kind: 4,
        account: custodianHex,
        added: params.projectState.head![0] + 1,
        revoked: false,
      })
    })
    ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

    const bodyValue = buildCommitBody({
      scope,
      seq: params.projectState.head![0] + 1,
      previous: params.projectState.head![1],
      signerDeviceId: deviceID(params.signer),
      ops,
      teamHead: params.teamState.head,
      timeSec: params.timeSec,
    })
    const { body, signature, nextState } = signAndVerify(
      params.projectState,
      params.teamState,
      bodyValue,
      params.signer.seed,
    )
    const envelopes = await sealScopeEnvelopes(nextState, params.teamState, epochKey)
    return { body, signature, nextState, epochKey, envelopes }
  } finally {
    newKind4.signSeed.fill(0)
    newKind4.secret.fill(0)
  }
}

/**
 * Builds the next v5.1 empty-project recovery batch using kind 4 (`YPRK`):
 * - If `N + K > 64`, emits a cleanup-only intermediate batch (`1..64` `op 23`, no rotation/envelopes).
 * - If `N + K <= 64`, emits the final batch (`op 23...`, `op 22(lead)`, `op 25`, `op 27`) + envelopes.
 */
export async function buildProjectEmptyRecoveryBatchCommit(params: {
  projectState: State
  teamState: State
  projectRecoverySeed: Uint8Array
  newLeadAccountId: string
  timeSec?: number
}): Promise<BuiltCommitResult & { isFinal: boolean; remainingBefore: number }> {
  const kind4 = recovery(params.projectRecoverySeed, 4)
  try {
    const scope: Scope = {
      instance: params.projectState.instance,
      team: params.projectState.team,
      project: params.projectState.project,
    }
    const kind4Id = deviceID(kind4)
    const kind4Hex = bytesToHex(kind4Id)
    const departed = [...params.projectState.members.keys()].filter(
      (id) => !active(params.projectState, params.teamState, id),
    )
    const hasKind4 = [...params.projectState.devices.values()].some(
      (d) => d.kind === 4 && !d.revoked,
    )
    const tail = hasKind4 ? 3 : 2

    if (params.projectState.members.size + tail > 64) {
      const chunk = departed.slice(0, 64)
      const ops: Value[] = chunk.map((idHex) => fields(23, hexToBytes(idHex), 2))
      const bodyValue = buildCommitBody({
        scope,
        seq: params.projectState.head![0] + 1,
        previous: params.projectState.head![1],
        signerDeviceId: kind4Id,
        ops,
        teamHead: params.teamState.head,
        timeSec: params.timeSec,
      })
      const signed = signAndVerify(params.projectState, params.teamState, bodyValue, kind4.signSeed)
      return { ...signed, isFinal: false, remainingBefore: departed.length }
    }

    const newLeadBytes = uuidToBytes(params.newLeadAccountId)
    const newLeadHex = bytesToHex(newLeadBytes)
    const ops: Value[] = departed.map((idHex) => fields(23, hexToBytes(idHex), 2))
    ops.push(fields(22, newLeadBytes, 1))
    if (hasKind4) ops.push(fields(25, kind4Id))

    const nextEpoch = params.projectState.epoch + 1
    const epochKey = randomBytes(32)
    const recipients = computeNextRecipients(params.projectState, params.teamState, (draft) => {
      for (const idHex of departed) draft.members.delete(idHex)
      draft.members.set(newLeadHex, withRole(draft, undefined, 1, params.teamState.head![0]))
      const oldRec = draft.devices.get(kind4Hex)
      if (oldRec) draft.devices.set(kind4Hex, { ...oldRec, revoked: true })
    })
    ops.push(rotationOp(scope, nextEpoch, epochKey, recipients))

    const bodyValue = buildCommitBody({
      scope,
      seq: params.projectState.head![0] + 1,
      previous: params.projectState.head![1],
      signerDeviceId: kind4Id,
      ops,
      teamHead: params.teamState.head,
      timeSec: params.timeSec,
    })
    const { body, signature, nextState } = signAndVerify(
      params.projectState,
      params.teamState,
      bodyValue,
      kind4.signSeed,
    )
    const envelopes = await sealScopeEnvelopes(nextState, params.teamState, epochKey)
    return {
      body,
      signature,
      nextState,
      epochKey,
      envelopes,
      isFinal: true,
      remainingBefore: departed.length,
    }
  } finally {
    kind4.signSeed.fill(0)
    kind4.secret.fill(0)
  }
}

/** Encrypts and publishes a project control object (types 1, 2, 4, or 5) anchored by `op 28`. */
export function buildProjectPublishControlCommit(params: {
  projectState: State
  teamState: State
  signer: SigningDevice
  epochKey: Uint8Array
  objectType: 1 | 2 | 4 | 5
  objectId: string
  payload: Uint8Array
  timeSec?: number
}): {
  body: Uint8Array
  signature: Uint8Array
  nextState: State
  object: { version: number; header: Uint8Array; ciphertext: Uint8Array; signature: Uint8Array }
} {
  const objectIdBytes = uuidToBytes(params.objectId)
  const key = objectKey(params.objectType, objectIdBytes)
  const version = (params.projectState.publications.get(key)?.version ?? 0) + 1
  const sealed = sealObject(
    {
      instance: params.projectState.instance,
      team: params.projectState.team,
      project: params.projectState.project,
      type: params.objectType,
      id: objectIdBytes,
      version,
      epoch: params.projectState.epoch,
    },
    params.projectState,
    params.teamState,
    deviceID(params.signer),
    params.signer.seed,
    params.epochKey,
    params.payload,
  )
  const digestBytes = objectDigest(sealed.body, sealed.ciphertext)
  const ops: Value[] = [fields(28, params.objectType, objectIdBytes, version, digestBytes)]
  const bodyValue = buildCommitBody({
    scope: {
      instance: params.projectState.instance,
      team: params.projectState.team,
      project: params.projectState.project,
    },
    seq: params.projectState.head![0] + 1,
    previous: params.projectState.head![1],
    signerDeviceId: deviceID(params.signer),
    ops,
    teamHead: params.teamState.head,
    timeSec: params.timeSec,
  })
  const signed = signAndVerify(params.projectState, params.teamState, bodyValue, params.signer.seed)
  return {
    ...signed,
    object: {
      version,
      header: sealed.body,
      ciphertext: sealed.ciphertext,
      signature: sealed.signature,
    },
  }
}
