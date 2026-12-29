// Main-process TeamManager orchestrating the v5.1 team key protocol:
// team/project lifecycle, device enrollment (QR, commitment-reveal SAS, 4-part directed links),
// envelope handoff & lazy backfill, automatic shrink-only rekey, YTRK/YPRK recovery & batched
// empty-project recovery, atomic owner transfer, backup restore replay, local repository binding,
// and plain-text resource publishing/activation/withdrawal.

import { equalBytes } from '@noble/ciphers/utils.js'
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js'
import {
  companyFingerprintDigits,
  decodeCanonicalBase64Key32,
  parseNativeTeamInviteDeepLink,
  parseTeamInviteLink,
  type InstanceCompanyRecoveryKey,
} from '@shared/instances'
import {
  decode,
  encode,
  fields,
  list as cborList,
  map as cborMap,
  ProtocolError,
} from '@shared/team-crypto/cbor'
import {
  active,
  initial,
  lead,
  manager as isTeamManager,
  objectKey,
  receive,
  type Publication,
  type State,
} from '@shared/team-crypto/chain'
import { parseCommit } from '@shared/team-crypto/commit'
import { openEnvelope } from '@shared/team-crypto/envelope'
import {
  confirmCode,
  decodeCode,
  enrollMac,
  fingerprint,
  nonceCommit,
  parseInvite,
  parseScanCode,
  recovery,
  recoveryCode,
  safetyCode,
  scanAnswer,
  scanCode,
  signEnrollment,
  verifyInvite,
} from '@shared/team-crypto/identity'
import {
  checkVersion,
  confirmPreview,
  effective,
  mergeWithdrawals,
  requiredVersions,
  type Verified,
} from '@shared/team-crypto/local'
import { decryptObject, objectDigest, sealObject, verifyObject } from '@shared/team-crypto/object'
import { deviceID, digest, generateDevice, type Head, type Keys } from '@shared/team-crypto/suite'
import {
  buildProjectAutoRekeyCommit,
  buildProjectEmptyRecoveryBatchCommit,
  buildProjectGenesisCommits,
  buildProjectMemberGrantOrRoleCommit,
  buildProjectMemberRevokeCommit,
  buildProjectPublishControlCommit,
  buildProjectRecoveryAddOrRotateCommit,
  buildPureRotationCommit,
  buildTeamAddMemberAndDeviceCommit,
  buildTeamAddOwnDeviceCommit,
  buildTeamGenesisCommit,
  buildTeamPublishControlCommit,
  buildTeamRecoveryCommit,
  buildTeamRemoveMemberCommit,
  buildTeamRevokeDeviceCommit,
  buildTeamRoleChangeCommit,
  buildTeamRotateRecoveryCodeCommit,
  buildTeamTransferOwnerCommit,
  bytesToUuid,
  decodeActivationTable,
  decodeProjectMetadata,
  decodeRepoLocator,
  decodeResourceVersion,
  decodeWithdrawalList,
  encodeActivationTable,
  encodeProjectMetadata,
  encodeRepoLocator,
  encodeResourceVersion,
  encodeWithdrawalList,
  fromBase64,
  fromBase64Url,
  generateUuidV4,
  isGitHostAllowed,
  normalizeGitRemoteUrl,
  pickRecoveryVerifyGroups,
  signTransferAccept,
  toBase64,
  toBase64Url,
  uuidToBytes,
  validatePlainTextResource,
  verifyRecoveryGroups,
  type ActivationTableEntry,
  type BuiltRotatedCommitResult,
  type CreateInviteInput,
  type CreateProjectInput,
  type CreateTeamInput,
  type DecryptedResourceVersion,
  type LeaveMembershipInput,
  type LeaveMembershipResult,
  type LocalRepoBindingRecord,
  type MembershipScope,
  type MyPendingEnrollmentView,
  type PreparedRecoveryCode,
  type ProjectRole,
  type PublishResourceInput,
  type RegisterRepoInput,
  type SigningDevice,
  type TeamActionResult,
  type TeamConnection,
  type TeamDetailSnapshot,
  type TeamDeviceKind,
  type TeamDeviceRecord,
  type TeamEnrollmentRequestView,
  type TeamErrorCode,
  type TeamInviteRecord,
  type TeamMemberRecord,
  type TeamPendingTransferAcceptView,
  type TeamPostRemovalChecklist,
  type TeamProjectSummary,
  type TeamRecoveryMode,
  type TeamResourceWithdrawalInfo,
  type TeamRestoreReport,
  type TeamRole,
  type TeamRolledBackItem,
  type TeamSasChallengeView,
  type TeamScopeLockState,
  type TeamsSnapshot,
  type TeamSummary,
  type TeamTaskAccess,
  type UpdateProjectMetadataInput,
  type WithdrawalEntry,
  type WithdrawResourceInput,
} from '@shared/teams'
import type { InstanceFetch } from '../instances/tls'
import type { IdentityCipher } from '../remote-identity'
import { canProtectSecrets } from '../secret-storage'
import { reportAlarm, type RaisedAlarm } from './alarm'
import {
  BACKFILL_BATCH_MAX,
  backfillProjectKeys,
  buildBackfillEnvelopesForDevice,
} from './project-backfill'
import { approvalError, readEnrollment } from './enrollment'
import {
  TeamHttpClient,
  type TeamHttpError,
  type TeamHttpResult,
  type WireChainResponse,
  type WireDeviceRequest,
  type WireDeviceRequestDetail,
  type WireEnvelopeRecord,
  type WireInviteRecord,
  type WireMemberRecord,
  type WireModelOrigin,
  type WireObjectRecord,
  type WireRekeyTask,
  type WireTeamSummary,
  type WireTransferAccept,
} from './http'
import {
  computerRefusal,
  isServerRefusal,
  isShutOut,
  isSignInOver,
  mapDeviceError,
  mapHttpError,
  mapQuotaError,
  whyLeft,
  type TeamFailure,
} from './failures'
import { DepartureCleanup, isRestoring, matchesMembership, withoutProject } from './leave'
import { inspectLocalFolderForRepo } from './repo-binding'
import {
  deleteTeamLocalDirectory,
  emptyTeamSecrets,
  emptyTeamState,
  KeyringUnavailableError,
  listLocalTeamIds,
  readTeamRepoBindings,
  readTeamSecrets,
  readTeamState,
  teamDirPath,
  TeamFileUnreadableError,
  wipeTeamSecretsAndCache,
  writeTeamRepoBindings,
  writeTeamSecrets,
  writeTeamState,
  type StoredChainCommit,
  type StoredList,
  type StoredOfflineTeamCache,
  type StoredPendingEnrollment,
  type StoredTeamDeviceKey,
  type StoredTeamSecrets,
  type StoredTeamState,
  type StoredWithdrawal,
} from './storage'
import { PublishedWraps, resolveStatesForObjectHeader, unwrapObjectDek } from './published-wraps'
import { noOwnRekeys, rememberRemovals, removalStillPending } from './recovery-rekeys'
import {
  checkSeen,
  goOnWith,
  pausesFor,
  RECORD_KINDS,
  recordName,
  resourceRollback,
  restoredLists,
  type VersionPoint,
} from './restored-records'
import { pendingRestoration, sameMembership, unreadProject, withoutCodes } from './sync-detail'
import {
  activeScope,
  currentSync,
  outsideSync,
  sameAccount,
  TeamSyncs,
  type SyncScope,
} from './sync-scope'
import { noteDigests, resourceKey, withdrawalsForPublication, withdrawnBefore } from './withdrawals'

export interface TeamLogger {
  info(message: string, meta?: Record<string, unknown>): void
  warn(message: string, meta?: Record<string, unknown>): void
  error(message: string, meta?: Record<string, unknown>): void
}

/** A saved server and the account last signed in to it, which is all that saved teams need. */
export interface TeamAccountContext {
  /** Registry key (`'official'` or saved instance UUID). */
  instanceId: string
  /** Storage folder key (`'official'` or 32-char hex storageKey). */
  storageKey: string
  origin: string
  name: string
  mode: 'hosted' | 'self-hosted'
  accountId: string
}

export interface TeamAccount extends TeamAccountContext {
  /**
   * `away`: signed in, but the server gives no access until a renewal gets through, which needs
   * nobody. `closed`: signed in, but the space in use does not let the app ask this server.
   */
  access: 'open' | 'away' | 'signed-out' | 'closed'
}

export interface TeamTransportContext extends TeamAccountContext {
  /** Server installation UUIDv4 used in the team key protocol. */
  instanceUuid: string
  egress: 'hosted' | 'internal'
  recovery: 'members-only' | 'company-optional'
  receiptPk?: string
  receiptVerifyKeys?: string[]
  companyRecoveryKey?: InstanceCompanyRecoveryKey
  allowedGitHosts?: string[]
  allowedModelEndpoints?: string[]
  accountName: string | null
  instanceAdmin: boolean
  bearer: string
  fetcher: InstanceFetch
}

/** A project as its tasks need it: both chains as checked here, and what this computer can open. */
export interface TeamProjectScope {
  account: TeamAccount
  /** Null while this computer may not ask the server. */
  ctx: TeamTransportContext | null
  /** Why the chains could not be read on when that was asked for. */
  failed: TeamHttpError | null
  access: Exclude<TeamTaskAccess, 'unsupported'>
  /** The keyring would not open this computer's keys, so nothing can be read or signed. */
  keysUnread: boolean
  /** The states by sequence number. Null while they cannot be checked, or were never read. */
  chains: {
    team: ReadonlyMap<number, State>
    project: ReadonlyMap<number, State>
    newestTeam: State
    newestProject: State
  } | null
  receiptKeys: Uint8Array[]
  device: StoredTeamDeviceKey | null
  /** The version in force, if the saved activation list matches these checked chains. */
  resourcesVersion?: number | null
  /** The project's keys by epoch. */
  keys: Readonly<Record<string, string>>
  /** The members' names by account. */
  names: ReadonlyMap<string, string>
  /** The team as last read. */
  detail: TeamDetailSnapshot | null
  teamDir: string
}

/** One of the shared texts a run of a project loads. */
export interface TeamRunResource {
  entry: ActivationTableEntry
  /** Null when this computer could not read it. */
  resource: DecryptedResourceVersion | null
  withdrawn: TeamResourceWithdrawalInfo | null
  newerVersion: number | null
}
/** The newest versions of the lists that say what a run loads. 0 without any. */
export interface TeamListVersions {
  activations: number
  teamWithdrawals: number
  projectWithdrawals: number
}
/** What a run of a project loads, as its signed lists stand now. */
export interface TeamRunContent {
  policyVersion: number
  /** The version of the activation table in force, which a rollback may have made an older one. */
  table: number
  latest: TeamListVersions
  /** The model services that the team allows, as the server gave them. Null when unread. */
  modelOrigins: WireModelOrigin[] | null
  resources: TeamRunResource[]
  /** All that was withdrawn, by `resourceKey`. */
  withdrawn: ReadonlyMap<string, TeamResourceWithdrawalInfo>
}

/** The keys a server names for its receipts: the one it signs with, and earlier ones. */
export type TeamReceiptKeys = Pick<TeamTransportContext, 'receiptPk' | 'receiptVerifyKeys'>

export interface TeamManagerOptions {
  userDataPath: string
  cipher: IdentityCipher
  resolveTransport: (instanceId: string) => Promise<TeamTransportContext | null>
  /** Asks the server which receipt keys it names now. Null when it could not be asked. */
  readReceiptKeys: (instanceId: string) => Promise<TeamReceiptKeys | null>
  /** Every known account, whether or not its sign-in is still good. */
  listAccounts: () => TeamAccount[]
  changed: (snapshot: TeamsSnapshot) => void
  /** The team's keys and what was saved of it are deleted. */
  wiped?: (teamId: string, teamDir: string) => void
  /** The server no longer lists the project as one of the member's. Said again with every sync. */
  leftProject?: (teamId: string, projectId: string, teamDir: string) => void
  /** Stop and lock runs without discarding tasks while a leave is unconfirmed. */
  holdProject?: (teamDir: string, projectId: string) => void
  log: TeamLogger
  /** Max auto-rekey jitter in ms (default 3000ms per protocol; set 0 in deterministic tests). */
  rekeyJitterMs?: number
  now?: () => number
  /** Waits before another try. */
  wait?: (ms: number) => Promise<void>
  /** Max commits in one request when records are brought back (default 25; fewer in tests). */
  replayBatch?: number
}

interface RecoveryDraft {
  kind: 3 | 4
  seed: Uint8Array
  code: string
  verifyGroups: PreparedRecoveryCode['verifyGroups']
  createdAt: number
}

type ReplaySender = (
  commits: Array<{ body: string; signature: string; receipt: string }>,
) => Promise<TeamHttpResult<{ head: { seq: number }; applied: number }>>

/** How bringing back one record went, with where it ends on the server now. */
interface Replayed {
  applied: number
  failed: TeamHttpError | null
  head?: number
}

type EnvelopePageReader = (
  fromEpoch: number,
) => Promise<TeamHttpResult<{ envelopes: WireEnvelopeRecord[]; nextEpoch?: number }>>

interface VerifiedReplay {
  state: State
  verified: Verified[]
  keyCheckByEpoch: Map<number, Uint8Array>
  statesBySeq: Map<number, State>
  publicationsByVersion: Map<string, Map<number, Publication>>
  hadRevokedAllDevices: Set<string>
  allDevicesResetAccounts: Set<string>
  companyTransferNotice: { fromHex: string; toHex: string; seq: number } | null
}

type ProjectReplay = Pick<
  VerifiedReplay,
  'state' | 'verified' | 'keyCheckByEpoch' | 'statesBySeq' | 'publicationsByVersion'
> & {
  /** What still counts once the team's own changes are taken into account. */
  effective: ReturnType<typeof effective> | null
}

/** What a chain is checked against besides itself. */
interface CheckedAgainst {
  server: string
  receiptKeys: string[]
}

/** The commits of a chain that passed their check in this run. */
interface Passed<T> extends CheckedAgainst {
  commits: StoredChainCommit[]
  replay: T
}

interface PassedProject extends Passed<Omit<ProjectReplay, 'effective'>> {
  /** The last of the team's commits then, since a project's commits refer to those. */
  teamHead: Verified
}

interface PassedTeam extends Passed<VerifiedReplay> {
  projects: Map<string, PassedProject>
}

const DRAFT_TTL_MS = 15 * 60_000
/** Few enough for an answer in time: the server checks each one against the whole record. */
const REPLAY_BATCH_MAX_COMMITS = 25
const REPLAY_BATCH_MAX_BYTES = 1_800_000
/**
 * How long the server's word is not taken for a removal after it was being restored without this
 * account in the team. Its teams come back one by one, and some wait days for a computer.
 */
const RESTORE_MS = 7 * 24 * 60 * 60_000
/** The longest that the server asks to wait when there were too many requests. */
const REPLAY_WAIT_MAX_S = 60
/** How long a safety code check may take, by the server's rule. */
const CHECK_MS = 10 * 60_000
/** How long to wait before a server that could not be reached is asked again. */
const RETRY_MS = 60_000
const RESTORE_RETRY_MS = 10 * 60_000

function isConfirmedServerNotFound(err: TeamHttpError): boolean {
  return (err.fromServer && err.status === 404) || err.errorCode === 'version_rollback'
}

/** Whether time alone may bring what could not be read of a team. */
function needsRetry({ connection, deviceNotAllowed }: TeamSummary): boolean {
  return !deviceNotAllowed && (connection === 'offline' || connection === 'partial')
}

/** A name as the server gives it. Shown to tell people apart, never to prove who someone is. */
function nameIn(value: unknown): string | null {
  return (typeof value === 'string' && value.trim()) || null
}

/** The server's receipt keys could not be read again, which says nothing about its receipts. */
class ReceiptKeysUnreadError extends Error {}

function mapProtocolError(err: unknown): TeamFailure {
  if (err instanceof KeyringUnavailableError) return { ok: false, code: 'keyring_unavailable' }
  if (err instanceof ReceiptKeysUnreadError) return { ok: false, code: 'network' }
  if (err instanceof ProtocolError) {
    if (err.code === 'offline_only') return { ok: false, code: 'offline_only' }
    if (err.code === 'commit_forbidden') return { ok: false, code: 'unauthorized' }
    if (err.code === 'chain_conflict' || err.code === 'sync_required') {
      return { ok: false, code: 'chain_conflict' }
    }
    if (err.code === 'invalid_signature') return { ok: false, code: 'invalid_code' }
    return { ok: false, code: 'validation', message: err.code }
  }
  return {
    ok: false,
    code: 'service',
    message: err instanceof Error ? err.message : String(err),
  }
}

function toSigningDevice(stored: StoredTeamDeviceKey): SigningDevice {
  return {
    seed: fromBase64(stored.seedB64),
    secret: fromBase64(stored.secretB64),
    sign: fromBase64(stored.signB64),
    kem: fromBase64(stored.kemB64),
  }
}

function envelopeMapToWire(
  map: Map<string, Uint8Array>,
): Array<{ deviceId: string; envelope: string }> {
  return [...map.entries()].map(([deviceId, env]) => ({
    deviceId,
    envelope: toBase64(env),
  }))
}

function deviceKindLabel(kind: number): TeamDeviceKind {
  switch (kind) {
    case 1:
      return 'computer'
    case 2:
      return 'phone'
    case 3:
      return 'team-recovery'
    case 4:
      return 'project-recovery'
    default:
      return 'company-recovery'
  }
}

function receiptKeysOf(ctx: TeamTransportContext): Uint8Array[] {
  const out: Uint8Array[] = []
  const candidates = [ctx.receiptPk, ...(ctx.receiptVerifyKeys ?? [])]
  for (const raw of candidates) {
    if (!raw) continue
    const decoded = decodeCanonicalBase64Key32(raw)
    if (decoded) out.push(decoded)
  }
  return out
}

function checkedAgainst(ctx: TeamTransportContext): CheckedAgainst {
  return {
    server: `${ctx.mode} ${ctx.instanceUuid}`,
    receiptKeys: receiptKeysOf(ctx).map(bytesToHex),
  }
}

/**
 * What passed before, if it still counts: on the same server, while that names every receipt key
 * it named then, and with each commit unchanged in its place.
 */
function stillPassed<T extends Passed<unknown>>(
  before: T | undefined,
  { server, receiptKeys }: CheckedAgainst,
  chain: readonly StoredChainCommit[],
): T | undefined {
  if (!before || before.server !== server || before.commits.length > chain.length) return undefined
  if (!before.receiptKeys.every((key) => receiptKeys.includes(key))) return undefined
  const unchanged = before.commits.every((a, i) => {
    const b = chain[i]!
    return (
      a.seq === b.seq &&
      a.hashB64 === b.hashB64 &&
      a.bodyB64 === b.bodyB64 &&
      a.signatureB64 === b.signatureB64 &&
      a.receiptB64 === b.receiptB64
    )
  })
  return unchanged ? before : undefined
}

function allAtOnce<T>(steps: Generator<void, T>): T {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

/** Lets other work of the main process go first after each step, since a long chain has many. */
async function inTurns<T>(steps: Generator<void, T>): Promise<T> {
  let step = steps.next()
  while (!step.done) {
    await new Promise((resolve) => setImmediate(resolve))
    step = steps.next()
  }
  return step.value
}

function encodeEnvelopeJson(commit: { body: Uint8Array; signature: Uint8Array }) {
  return {
    body: toBase64(commit.body),
    signature: toBase64(commit.signature),
  }
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

/** A team's files as read, with what a sync has changed in them since. */
export interface LocalTeam {
  secrets: StoredTeamSecrets | null
  /** The secrets are there and the keyring would not open them. */
  keysUnread: boolean
  localState: StoredTeamState
}

interface SyncOutcome {
  /** Absent for a team that is neither saved here nor known to the server. */
  detail?: TeamDetailSnapshot
  failure?: TeamFailure
  /** One chain refers to a part of another that was not read yet. */
  behind?: boolean
}

/** `requestId` is null when this computer already was in, so nothing was claimed or asked. */
interface Joined {
  teamId: string
  status: 'active' | 'pending'
  requestId: string | null
}

type Contents = Array<{ version: number; plain: Uint8Array }>

/** A published record, checked against the chain that names it. */
interface Published<T> {
  /** Names the publication and its versions in force, to tell a saved copy of them from others. */
  source: string
  latest: number
  /** Absent when it could not be read just now. */
  value?: T
}

/** What a team or project has published, as it counts on this computer. */
interface PublishedRecords {
  state: State
  /** Versions in force by record, for a project whose chain may leave some out. */
  versions?: Map<string, number[]>
  /** By record, the older version that the user agreed to go on with after a restore. */
  accepted: Map<string, number>
}

/** A team or project whose shared content is read: its chain, and the keys that open the content. */
interface ContentScope extends PublishedRecords {
  wraps: PublishedWraps
  heldEpochs?: Set<number>
  listsVerified?: boolean
  projectId?: string
  projectStates?: Map<number, State>
  publications: Map<string, Map<number, Publication>>
  keys: Record<string, string>
  readChain: () => Promise<TeamHttpResult<WireChainResponse>>
}

/** A pause that is checked again: that of the team, or of one project. */
interface Recheck {
  projectId: string | null
  /** What went back and the user agreed to go on with. For the team that takes in its projects. */
  accepted?: TeamRolledBackItem[]
}

type Checking = ReadonlySet<TeamScopeLockState>

/** What one pass over a team has read so far. */
interface SyncPass {
  ctx: TeamTransportContext
  http: TeamHttpClient
  teamId: string
  localState: StoredTeamState
  team: VerifiedReplay
  /** The team as last known, for what cannot be read now. */
  last: TeamDetailSnapshot | null
  names: Map<string, string>
  /** Null while this computer may neither open nor sign anything. */
  secrets: StoredTeamSecrets | null
  tasks: WireRekeyTask[] | null
  recoveryPending?: boolean
  restoring: boolean
  recheck: Recheck | undefined
  /** The alarms being checked again. They stand, and nothing is signed, until that is done. */
  checking: Checking
  /** The chains end where the server's do, and the keys held here could be used. */
  whole: boolean
  /** A chain on the server ends before the one here, so the server has gone back in time. */
  cutShort: boolean
  /** What the server has only in an older version than was published or seen here. */
  rolledBack: TeamRolledBackItem[]
  missing: TeamHttpError[]
  behind: boolean
  scopes: ContentScope[]
  teamScope: ContentScope | null
  lists: Pick<StoredOfflineTeamCache, 'withdrawals' | 'activations'>
  currentTables: number
  resourceHeads: Record<string, number>
  withdrawalHeads: Map<string, number>
  withdrawn: Map<string, TeamResourceWithdrawalInfo>
  /** By project, the resource versions its activation table turns on. */
  activeIn: Map<string, Set<string>>
  resources: DecryptedResourceVersion[]
}

function lockOf(state: StoredTeamState, projectId?: string | null): TeamScopeLockState {
  return projectId ? (state.projectLockStates[projectId] ?? { level: 'none' }) : state.lockState
}

/** `checking`: locks that are being checked again, which do not stand in the way of that. */
function isLocked(state: StoredTeamState, projectId?: string | null, checking?: Checking): boolean {
  return [state.lockState, lockOf(state, projectId)].some(
    (lock) => lock.level !== 'none' && !checking?.has(lock),
  )
}

/**
 * Whether this alarm is one being checked again and ends here: all that was read since came and
 * passed. Another alarm raised on the way takes its place, so it never ends that one.
 */
function hasPassedAgain(pass: SyncPass, projectId?: string): boolean {
  const { localState, checking, whole, behind, missing } = pass
  return (
    checking.has(lockOf(localState, projectId)) &&
    !isLocked(localState, projectId, checking) &&
    whole &&
    !behind &&
    missing.length === 0
  )
}

interface PulledChain {
  chain: StoredChainCommit[]
  head: WireChainResponse['head']
  conflict: boolean
}

/** Whether a chain here ends where the server says that it ends. A shorter one there does not. */
function endsAt(chain: readonly StoredChainCommit[], head: WireChainResponse['head']): boolean {
  const last = chain.at(-1)
  return last !== undefined && last.seq === head.seq && sameBase64(last.hashB64, head.hash)
}

/** A list as read. The server refusing it means nothing in it is ours; null means unread. */
function itemsOf<T, R>(
  res: TeamHttpResult<T>,
  pick: (data: T) => R[],
  missing: TeamHttpError[],
): R[] | null {
  if (res.ok) return pick(res.data)
  if (isServerRefusal(res)) return []
  missing.push(res)
  return null
}

function sameBase64(a: string | undefined, b: string): boolean {
  try {
    return a !== undefined && equalBytes(fromBase64(a), fromBase64(b))
  } catch {
    return false
  }
}

type ApprovalFault =
  'anchor_mismatch' | 'invalid_signature' | 'approver_mismatch' | 'preview_mismatch'

/** How the chain says a device was let in, and the device that signed for it. */
interface Approval {
  requestId?: string
  method: number
  approverDeviceId: string
  signer: Keys
}

function approvalOf(deviceId: string, replay: VerifiedReplay): Approval | null {
  for (const { commit } of replay.verified) {
    for (const op of commit.ops) {
      if (op.code !== 6 || bytesToUuid(deviceID(op.keys)) !== deviceId) continue
      const signer = replay.statesBySeq.get(commit.seq)?.devices.get(bytesToHex(commit.signer))
      if (!signer) return null
      return {
        requestId: op.request && bytesToUuid(op.request),
        method: op.method,
        approverDeviceId: bytesToUuid(commit.signer),
        signer,
      }
    }
  }
  return null
}

/**
 * Whether an approval goes by the safety code, which the user has to confirm on this computer too.
 * An answered scan does not, nor does one for an invite that named an entry of the chain.
 */
function goesByCode({ inviteAnchor }: StoredPendingEnrollment, { method }: Approval): boolean {
  return method !== 1 && !(method === 3 && inviteAnchor)
}

/** Whether `nonce` is the answer of the device with these keys to the code of this request. */
function answersScan(pe: StoredPendingEnrollment, approver: Keys, nonce?: string): boolean {
  if (!pe.scanCode) return false
  const own = parseScanCode(pe.scanCode)
  try {
    return sameBase64(nonce, toBase64(scanAnswer(own, own.secret, approver)))
  } finally {
    own.secret.fill(0)
  }
}

/**
 * The safety code checks that other devices started on this request. One that read the code of this
 * computer keeps its answer in the same place. That starts no check, so nothing is revealed for it.
 */
function safetyChecks(
  pe: StoredPendingEnrollment,
  challenges: WireDeviceRequestDetail['challenges'],
): WireDeviceRequestDetail['challenges'] {
  return challenges.filter((c) => {
    try {
      const approver = { sign: fromBase64(c.signPk), kem: fromBase64(c.kemPk) }
      return !answersScan(pe, approver, c.nonce)
    } catch {
      return true
    }
  })
}

/** The check that this computer has locked, from what it saved of it. */
function lockedChallenge(pe: StoredPendingEnrollment): TeamSasChallengeView | null {
  const { lockedApproverDeviceId, lockedApproverNonceB64, lockedCheck } = pe
  const { lockedApproverSignB64, lockedApproverKemB64 } = pe
  if (!lockedCheck || !lockedApproverDeviceId || !lockedApproverNonceB64) return null
  if (!lockedApproverSignB64 || !lockedApproverKemB64) return null
  return {
    approverAccountId: lockedCheck.approverAccountId,
    approverName: lockedCheck.approverName,
    approverDeviceId: lockedApproverDeviceId,
    approverFingerprint: fingerprint({
      sign: fromBase64(lockedApproverSignB64),
      kem: fromBase64(lockedApproverKemB64),
    }),
    nonceBase64: lockedApproverNonceB64,
    expiresAt: lockedCheck.expiresAt,
  }
}

/** Opens one recipient's key envelopes into `keys`. Returns the epochs that would not open. */
async function openEnvelopes(
  recipient: Uint8Array,
  secret: Uint8Array,
  chain: { state: State; keyCheckByEpoch: Map<number, Uint8Array> },
  envelopes: readonly WireEnvelopeRecord[],
  keys: Record<string, string>,
  heldEpochs?: Set<number>,
): Promise<number[]> {
  const { instance, team, project } = chain.state
  const damaged: number[] = []
  for (const { epoch, envelope } of envelopes) {
    heldEpochs?.add(epoch)
    const check = chain.keyCheckByEpoch.get(epoch)
    if (!check || keys[String(epoch)]) continue
    try {
      const key = await openEnvelope(
        { instance, team, ...(project ? { project } : {}), epoch, recipient, check },
        secret,
        fromBase64(envelope),
      )
      keys[String(epoch)] = toBase64(key)
      key.fill(0)
    } catch {
      damaged.push(epoch)
    }
  }
  return damaged
}

/**
 * What a team or project has published. Where the user agreed to go on with an older version, the
 * newer ones count as never published until another one follows them.
 */
function recordsOf(
  { state, verified }: Pick<VerifiedReplay, 'state' | 'verified'>,
  { acceptedVersions }: StoredTeamState,
  project?: { team: VerifiedReplay; effective: ProjectReplay['effective'] },
): PublishedRecords {
  const accepted = new Map<string, number>()
  const projectId = state.project && bytesToUuid(state.project)
  for (const [key, { type, id, version }] of state.publications) {
    const agreed = acceptedVersions?.[recordName(projectId, type, bytesToUuid(id))]
    if (agreed?.known === version) accepted.set(key, agreed.found)
  }
  if (!project) return { state, accepted }
  if (accepted.size === 0) return { state, accepted, versions: project.effective?.versions }
  const rows = verified.map((row) => {
    const ops = row.commit.ops.filter(
      (op) =>
        op.code !== 28 || op.version <= (accepted.get(objectKey(op.type, op.target)) ?? op.version),
    )
    return { ...row, commit: { ...row.commit, ops } }
  })
  return { state, accepted, versions: effective(rows, project.team.verified).versions }
}

/** A published record and its versions in force, with a name for exactly these. */
function publishedAt(scope: PublishedRecords, type: 1 | 2 | 4 | 5, objectId: string) {
  const key = objectKey(type, uuidToBytes(objectId))
  const newest = scope.state.publications.get(key)
  if (!newest) return null
  const latest = scope.accepted.get(key) ?? newest.version
  const inForce = scope.versions ? (scope.versions.get(key) ?? []) : latest ? [latest] : []
  const source = [latest, bytesToHex(newest.digest), ...inForce].join(':')
  return { key, newest, latest, inForce, source }
}

/** A scope's list as saved: empty when it never published one, null when a newer one is out. */
function entriesInForce<T>(
  saved: StoredList<T> | undefined,
  scope: PublishedRecords,
  type: 4 | 5,
  objectId: string,
): T[] | null {
  const published = publishedAt(scope, type, objectId)
  if (!published) return []
  return saved?.source === published.source ? saved.entries : null
}

/** The content of the newest version in force, or null when none is. */
function newest<T>(read: (plain: Uint8Array) => T) {
  return (contents: Contents) => {
    const last = contents.at(-1)
    return last ? { ...read(last.plain), version: last.version } : null
  }
}

function activationsIn(contents: Contents): ActivationTableEntry[] {
  const last = contents.at(-1)
  return last ? decodeActivationTable(last.plain).entries : []
}

/** What the versions in force withdraw together. */
function withdrawalsIn(contents: Contents): WithdrawalEntry[] {
  const rows = new Map(
    contents.map((c) => [c.version, cborList(cborMap(decode(c.plain, true), [0]).get(0))]),
  )
  const merged = mergeWithdrawals([...rows.keys()], rows)
  return decodeWithdrawalList(encode(fields(merged), true)).entries
}

/** An accepted older list cannot undo withdrawals already known to this computer. */
function withKnown(
  read: Published<WithdrawalEntry[]> | null,
  scope: PublishedRecords,
  saved: StoredList<StoredWithdrawal> | undefined,
  objectId: string,
): Published<WithdrawalEntry[]> | null {
  const accepted = scope.accepted.has(objectKey(5, uuidToBytes(objectId)))
  // Older clients kept number-only withdrawals without marking them after confirmation.
  // Keep them even when a different computer manages to republish first.
  const carried = saved?.entries.filter((e) => accepted || e.digestHex === null) ?? []
  if (!carried.length) return read
  for (const entry of carried) entry.digestHex ??= null
  if (!read?.value) return read
  const known = new Map<string, WithdrawalEntry>()
  for (const entry of [...carried, ...read.value]) {
    const key = resourceKey(entry)
    if (!known.has(key) || entry.mode === 'security-stop') known.set(key, entry)
  }
  return { ...read, value: [...known.values()] }
}

/** Files a list just read. False when one is out that this computer has not read. */
function keepList<T>(
  store: Record<string, StoredList<T>>,
  key: string,
  read: Published<T[]> | null,
): boolean {
  if (!read) delete store[key]
  else if (read.value) store[key] = { source: read.source, entries: read.value }
  return !read || store[key]?.source === read.source
}

/** Notes what a scope's list withdraws. A stop replaces an entry that only blocks new use. */
function addWithdrawn(
  pass: SyncPass,
  from: string,
  entries = pass.lists.withdrawals[from]?.entries ?? [],
): void {
  for (const entry of entries) {
    const number = resourceKey(entry)
    const key = entry.digestHex ? `${number}:${entry.digestHex}` : number
    if (pass.withdrawn.has(key) && entry.mode !== 'security-stop') continue
    const { reason, mode } = entry
    pass.withdrawn.set(key, { reason, mode, fromScope: from === 'team' ? 'team' : 'project' })
  }
}

function addActive(pass: SyncPass, projectId: string): void {
  const entries = pass.lists.activations[projectId]?.entries ?? []
  pass.activeIn.set(projectId, new Set(entries.map((e) => `${resourceKey(e)}:${e.digestHex}`)))
}

/** Nothing counts as in use in a team or project that is paused. */
function applyLocks(detail: TeamDetailSnapshot, state: StoredTeamState): TeamDetailSnapshot {
  return {
    ...detail,
    summary: { ...detail.summary, lockState: state.lockState },
    projects: detail.projects.map((p) => ({
      ...p,
      lockState: state.projectLockStates[p.projectId] ?? { level: 'none' },
    })),
    resources: detail.resources.map((r) => {
      const activeProjectIds = (r.activeProjectIds ?? []).filter((id) => !isLocked(state, id))
      return { ...r, activeProjectIds, active: activeProjectIds.length > 0 }
    }),
  }
}

/**
 * The open invite that a request came of, if it was one, and the project that the invite is for.
 * What this computer kept of a personal invite that it sent counts. Of any other invite there is
 * only the server's word, so whoever approves has to see the project first.
 */
function inviteOf(
  secrets: StoredTeamSecrets | null,
  invites: readonly WireInviteRecord[],
  { accountId, inviteId }: Pick<WireDeviceRequest, 'accountId' | 'inviteId'>,
): { open: WireInviteRecord | undefined; projectId: string | null } {
  const sent = inviteId ? secrets?.inviteSecrets[inviteId] : undefined
  if (sent?.targetAccountId === accountId) {
    return { open: undefined, projectId: sent.projectId ?? null }
  }
  const open = invites.find(
    (row) => !row.accountId && (row.id === inviteId || row.claimedBy === accountId),
  )
  return { open, projectId: open?.projectId ?? null }
}

export class TeamManager {
  private readonly departures: DepartureCleanup
  private readonly syncs: TeamSyncs
  private activeTeamId: string | null = null
  private keyringAvailable = true
  /** Why the alarms that stand were raised, by team and project. */
  private readonly alarms = new Map<string, Set<string | undefined>>()
  private details = new Map<string, TeamDetailSnapshot>()
  private teamLists = new Map<string, 'read' | 'failed'>()
  /** Maps teamId -> owning instanceId for quick command routing. */
  private teamInstances = new Map<string, string>()
  /** Ephemeral in-memory cache of one-time web invite links returned by `POST T/invites`. */
  private recentInviteLinks = new Map<string, string>()
  /** Ephemeral recovery code seeds kept strictly in memory until confirmed or cancelled. */
  private recoveryDrafts = new Map<string, RecoveryDraft>()
  private queues = new Map<string, Promise<unknown>>()
  /** Checking a signature is slow, so a chain that grew only has its new commits checked. */
  private passed = new Map<string, PassedTeam>()
  private knownAccounts?: string
  private restoreRetryAt = new Map<string, number>()
  private retry: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number
  private readonly rekeyJitterMs: number

  constructor(private readonly options: TeamManagerOptions) {
    this.departures = new DepartureCleanup(options)
    this.syncs = new TeamSyncs(() => options.listAccounts())
    this.now = options.now ?? Date.now
    this.rekeyJitterMs = options.rekeyJitterMs ?? 3_000
  }

  private emit(): void {
    outsideSync(() => this.options.changed(this.snapshot()))
  }

  /** Runs one action on a team in its turn. What it throws comes back as a failure. */
  async act<T>(
    teamId: string,
    run: () => Promise<TeamActionResult<T>>,
    account = this.accountOf(teamId),
  ): Promise<TeamActionResult<T>> {
    try {
      return await this.exclusive(teamId, this.syncs.action(account, run))
    } catch (err) {
      return mapProtocolError(err)
    }
  }

  /**
   * Runs one team's work after what is already queued for it. A sync and an action both read the
   * team's files and later write them whole, so side by side one would undo the other, a new device
   * key included. Creating, joining and the full sync take it themselves. Every other method that
   * names a team expects its caller to, through `act`, because taking it twice never ends.
   */
  private exclusive<T>(teamId: string, run: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(teamId) ?? Promise.resolve()).then(run)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    this.queues.set(teamId, settled)
    void settled.then(() => {
      if (this.queues.get(teamId) === settled) this.queues.delete(teamId)
    })
    return result
  }

  snapshot(): TeamsSnapshot {
    const teams: TeamSummary[] = []
    const byTeamId: Record<string, TeamDetailSnapshot> = {}
    for (const [teamId, detail] of this.details.entries()) {
      teams.push(detail.summary)
      byTeamId[teamId] = detail
    }
    teams.sort((a, b) => a.name.localeCompare(b.name))
    return {
      activeTeamId: this.activeTeamId,
      keyringAvailable: this.keyringAvailable,
      isWebShrinkOnly: false,
      teamLists: Object.fromEntries(this.teamLists),
      teams,
      byTeamId,
    }
  }

  setActiveTeam(teamId: string | null): TeamsSnapshot {
    this.activeTeamId = teamId && this.details.has(teamId) ? teamId : null
    const summary = this.activeTeamId && this.details.get(this.activeTeamId)?.summary
    // No timer asks about it, so whoever opens it does.
    if (summary && summary.deviceNotAllowed) {
      const { instanceId, teamId: opened } = summary
      void this.act(opened, () => this.syncTeam(instanceId, opened))
    }
    this.emit()
    return this.snapshot()
  }

  async refreshKeyringStatus(): Promise<boolean> {
    this.keyringAvailable = await canProtectSecrets(this.options.cipher)
    return this.keyringAvailable
  }

  private async ensureKeyring(): Promise<boolean> {
    const ok = await this.refreshKeyringStatus()
    return ok
  }

  private cleanupExpiredDrafts(): void {
    const cutoff = this.now() - DRAFT_TTL_MS
    for (const [token, draft] of this.recoveryDrafts.entries()) {
      if (draft.createdAt < cutoff) {
        draft.seed.fill(0)
        this.recoveryDrafts.delete(token)
      }
    }
  }

  /** Generates a one-time YTRK (kind 3) or YPRK (kind 4) draft and 4 random verification groups. */
  async prepareRecoveryCode(kind: 3 | 4): Promise<TeamActionResult<PreparedRecoveryCode>> {
    this.cleanupExpiredDrafts()
    if (!(await this.ensureKeyring())) {
      return { ok: false, code: 'keyring_unavailable' }
    }
    const seed = randomBytes(32)
    const derived = recovery(seed, kind)
    const fp = fingerprint({ sign: derived.sign, kem: derived.kem })
    derived.signSeed.fill(0)
    derived.secret.fill(0)

    const code = recoveryCode(seed, kind)
    const verifyGroups = pickRecoveryVerifyGroups(code)
    const draftToken = generateUuidV4()
    this.recoveryDrafts.set(draftToken, {
      kind,
      seed,
      code,
      verifyGroups,
      createdAt: this.now(),
    })
    return {
      ok: true,
      data: { code, fingerprint: fp, verifyGroups, draftToken },
    }
  }

  cancelRecoveryDraft(draftToken: string): void {
    const draft = this.recoveryDrafts.get(draftToken)
    if (draft) {
      draft.seed.fill(0)
      this.recoveryDrafts.delete(draftToken)
    }
  }

  private consumeRecoveryDraft(
    draftToken: string,
    expectedKind: 3 | 4,
    confirmedGroups: ReadonlyArray<{ index: number; value: string }>,
  ): { ok: true; seed: Uint8Array } | { ok: false; code: TeamErrorCode } {
    this.cleanupExpiredDrafts()
    const draft = this.recoveryDrafts.get(draftToken)
    if (!draft || draft.kind !== expectedKind) {
      return { ok: false, code: 'invalid_code' }
    }
    if (!verifyRecoveryGroups(draft.code, confirmedGroups)) {
      return { ok: false, code: 'invalid_code' }
    }
    const seedCopy = Uint8Array.from(draft.seed)
    draft.seed.fill(0)
    this.recoveryDrafts.delete(draftToken)
    return { ok: true, seed: seedCopy }
  }

  /** Where this computer keeps what it has of each team it knows. */
  teamDirs(scope?: MembershipScope): string[] {
    const { userDataPath } = this.options
    return [...this.details.keys()].flatMap((teamId) => {
      const account = this.accountOf(teamId)
      if (!account) return []
      if (scope && !matchesMembership(scope, teamId, account)) return []
      return [teamDirPath(userDataPath, account.storageKey, account.accountId, teamId)]
    })
  }

  /** The account a team belongs to, for what needs only the files here. */
  private accountOf(teamId: string): TeamAccount | undefined {
    const instanceId = this.teamInstances.get(teamId)
    return this.options.listAccounts().find((a) => a.instanceId === instanceId)
  }

  private async resolveTeamContext(
    teamId: string,
    explicitInstanceId?: string,
  ): Promise<{ ctx: TeamTransportContext; http: TeamHttpClient } | null> {
    const instanceId = explicitInstanceId ?? this.teamInstances.get(teamId)
    if (!instanceId) return null
    const ctx = await this.options.resolveTransport(instanceId)
    if (!ctx) return null
    return { ctx, http: new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher) }
  }

  /** Reads the server's receipt keys again into `ctx`. True when that names one not known yet. */
  private async renewReceiptKeys(ctx: TeamTransportContext): Promise<boolean> {
    const known = checkedAgainst(ctx).receiptKeys
    const named = await this.options.readReceiptKeys(ctx.instanceId)
    if (!named) throw new ReceiptKeysUnreadError()
    ctx.receiptPk = named.receiptPk
    ctx.receiptVerifyKeys = named.receiptVerifyKeys
    return checkedAgainst(ctx).receiptKeys.some((key) => !known.includes(key))
  }

  /**
   * Runs a check, and runs it again when a receipt did not pass and the server names a key that was
   * not known here: it may have changed keys as planned. Otherwise the receipt is a bad one.
   */
  private async withReceiptKeys<T>(ctx: TeamTransportContext, check: () => Promise<T>): Promise<T> {
    try {
      return await check()
    } catch (err) {
      const badReceipt = err instanceof ProtocolError && err.code === 'invalid_receipt'
      if (!badReceipt || !(await this.renewReceiptKeys(ctx))) throw err
      return check()
    }
  }

  /**
   * What an action needs that signs for a team: a connection, this device, and no pause. `repair`
   * is for rotating keys, which is how a damaged key envelope is replaced. The chains it signs on
   * are checked here, so that the action finds them checked and does not hold up the app.
   */
  private async openToSign(
    teamId: string,
    projectId?: string | null,
    repair = false,
  ): Promise<
    | {
        ok: true
        ctx: TeamTransportContext
        http: TeamHttpClient
        secrets: StoredTeamSecrets & { device: StoredTeamDeviceKey }
        localState: StoredTeamState
      }
    | TeamFailure
  > {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const { secrets, keysUnread, localState } = await this.readLocal(ctx, teamId)
    if (keysUnread) return { ok: false, code: 'keyring_unavailable' }
    const device = secrets?.device
    if (!secrets || !device) return { ok: false, code: 'unauthorized' }
    const repairable = repair && localState.lockState.reasonCode === 'invalid_envelope'
    if (secrets.recoveryRekeys && !repairable) return { ok: false, code: 'rekey_pending' }
    if (localState.method4Confirmation || (isLocked(localState, projectId) && !repairable)) {
      return { ok: false, code: 'scope_locked' }
    }
    try {
      await this.withReceiptKeys(ctx, async () => {
        const team = await this.checkTeamChain(ctx, teamId, localState.teamChain)
        const chain = projectId && localState.projectChains[projectId]
        if (chain) await this.checkProjectChain(ctx, teamId, projectId, chain, team)
      })
    } catch (err) {
      return mapProtocolError(err)
    }
    return { ok: true, ctx, http, secrets: { ...secrets, device }, localState }
  }

  /** Replays stored commits with mandatory receipt verification to derive authoritative chain state. */
  private replayTeamChain(
    ctx: TeamTransportContext,
    teamId: string,
    commits: readonly StoredChainCommit[],
  ): VerifiedReplay {
    return allAtOnce(this.teamSteps(ctx, teamId, commits))
  }

  /** The same without holding up the rest of the app. */
  private checkTeamChain(
    ctx: TeamTransportContext,
    teamId: string,
    commits: readonly StoredChainCommit[],
  ): Promise<VerifiedReplay> {
    return inTurns(this.teamSteps(ctx, teamId, commits))
  }

  private *teamSteps(
    ctx: TeamTransportContext,
    teamId: string,
    commits: readonly StoredChainCommit[],
  ): Generator<void, VerifiedReplay> {
    const mode: 1 | 2 = ctx.mode === 'hosted' ? 1 : 2
    const receiptPks = receiptKeysOf(ctx)
    if (commits.length > 0 && receiptPks.length === 0) {
      throw new ProtocolError('invalid_receipt')
    }
    const against = checkedAgainst(ctx)
    const before = stillPassed(this.passed.get(teamId), against, commits)
    const from = before?.replay
    let state =
      from?.state ??
      initial({ instance: uuidToBytes(ctx.instanceUuid), team: uuidToBytes(teamId) }, mode)
    const verified = [...(from?.verified ?? [])]
    const keyCheckByEpoch = new Map(from?.keyCheckByEpoch)
    const statesBySeq = new Map(from?.statesBySeq)
    const publicationsByVersion = new Map(from?.publicationsByVersion)
    const hadRevokedAllDevices = new Set(from?.hadRevokedAllDevices)
    const allDevicesResetAccounts = new Set(from?.allDevicesResetAccounts)
    let companyTransferNotice = from?.companyTransferNotice ?? null
    const soFar = (): VerifiedReplay => ({
      state,
      verified,
      keyCheckByEpoch,
      statesBySeq,
      publicationsByVersion,
      hadRevokedAllDevices,
      allDevicesResetAccounts,
      companyTransferNotice,
    })

    try {
      for (const row of commits.slice(verified.length)) {
        const rawBody = fromBase64(row.bodyB64)
        const rawSig = fromBase64(row.signatureB64)
        const rawReceipt = fromBase64(row.receiptB64)
        const parsed = parseCommit(rawBody)
        const commitHash = digest('commit-hash', rawBody)
        if (parsed.seq !== row.seq || !equalBytes(fromBase64(row.hashB64), commitHash)) {
          throw new ProtocolError('chain_conflict')
        }
        const signerDev = state.devices.get(bytesToHex(parsed.signer))
        const signerAccount =
          signerDev && signerDev.kind <= 2 && signerDev.account
            ? hexToBytes(signerDev.account)
            : undefined
        const prevOwnerHex = state.owner

        // Enforce discovery mode & recovery consistency at genesis.
        if (parsed.seq === 0 && parsed.ops[0]?.code === 1) {
          if (ctx.mode === 'hosted' && parsed.ops[0].recovery === 2) {
            throw new ProtocolError('commit_forbidden')
          }
        }

        const next = receive(state, { body: rawBody, signature: rawSig }, rawReceipt, receiptPks)

        // Record historical control-object publications keyed by (type, id) -> version -> Publication.
        for (const op of parsed.ops) {
          if (op.code === 9) {
            const pk = objectKey(op.type, op.target)
            const pub = next.publications.get(pk)
            if (pub) {
              const byVer = new Map(publicationsByVersion.get(pk))
              byVer.set(op.version, pub)
              publicationsByVersion.set(pk, byVer)
            }
          }
        }

        // Detect a kind-5 company recovery owner transfer for prominent member notice.
        if (signerDev?.kind === 5) {
          const op5 = parsed.ops.find((o) => o.code === 5)
          if (op5 && op5.code === 5) {
            companyTransferNotice = {
              fromHex: prevOwnerHex,
              toHex: bytesToHex(op5.target),
              seq: parsed.seq,
            }
          }
        }

        // Detect a full device replacement (member had >=1 device, then 0 active devices, then added via 3/4/5).
        for (const op of parsed.ops) {
          if (op.code === 7) {
            const targetDev = state.devices.get(bytesToHex(op.target))
            if (targetDev && targetDev.kind <= 2 && targetDev.account) {
              const remaining = [...next.devices.values()].filter(
                (d) => !d.revoked && d.kind <= 2 && d.account === targetDev.account,
              ).length
              if (remaining === 0) hadRevokedAllDevices.add(targetDev.account)
            }
          }
          if (op.code === 6 && op.kind <= 2 && op.target && [3, 4, 5].includes(op.method)) {
            const acctHex = bytesToHex(op.target)
            if (hadRevokedAllDevices.has(acctHex)) {
              allDevicesResetAccounts.add(acctHex)
            }
          }
        }

        verified.push({ commit: parsed, hash: commitHash, account: signerAccount })
        statesBySeq.set(parsed.seq, next)
        if (next.epoch > 0 && next.check) {
          keyCheckByEpoch.set(next.epoch, next.check)
        }
        state = next
        yield
      }
      return soFar()
    } finally {
      // Also when a later commit did not pass, so that the next check starts at that one.
      if (verified.length > (before?.commits.length ?? 0)) {
        this.passed.set(teamId, {
          ...against,
          commits: commits.slice(0, verified.length),
          replay: soFar(),
          projects: before?.projects ?? new Map(),
        })
      }
    }
  }

  private replayProjectChain(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    commits: readonly StoredChainCommit[],
    team: VerifiedReplay,
  ): ProjectReplay {
    return allAtOnce(this.projectSteps(ctx, teamId, projectId, commits, team))
  }

  private checkProjectChain(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    commits: readonly StoredChainCommit[],
    team: VerifiedReplay,
  ): Promise<ProjectReplay> {
    return inTurns(this.projectSteps(ctx, teamId, projectId, commits, team))
  }

  private *projectSteps(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    commits: readonly StoredChainCommit[],
    team: VerifiedReplay,
  ): Generator<void, ProjectReplay> {
    const mode: 1 | 2 = ctx.mode === 'hosted' ? 1 : 2
    const receiptPks = receiptKeysOf(ctx)
    if (commits.length > 0 && receiptPks.length === 0) {
      throw new ProtocolError('invalid_receipt')
    }
    const against = checkedAgainst(ctx)
    const known = this.passed.get(teamId)?.projects.get(projectId)
    // What passed did so with the team's commits of then, so those have to be the same ones.
    const sameTeam = known && team.verified[known.teamHead.commit.seq] === known.teamHead
    const before = sameTeam ? stillPassed(known, against, commits) : undefined
    const from = before?.replay
    let state =
      from?.state ??
      initial(
        {
          instance: uuidToBytes(ctx.instanceUuid),
          team: uuidToBytes(teamId),
          project: uuidToBytes(projectId),
        },
        mode,
      )
    const verified = [...(from?.verified ?? [])]
    const keyCheckByEpoch = new Map(from?.keyCheckByEpoch)
    const statesBySeq = new Map(from?.statesBySeq)
    const publicationsByVersion = new Map(from?.publicationsByVersion)
    const soFar = () => ({
      state,
      verified,
      keyCheckByEpoch,
      statesBySeq,
      publicationsByVersion,
    })

    try {
      for (const row of commits.slice(verified.length)) {
        const rawBody = fromBase64(row.bodyB64)
        const rawSig = fromBase64(row.signatureB64)
        const rawReceipt = fromBase64(row.receiptB64)
        const parsed = parseCommit(rawBody)
        const commitHash = digest('commit-hash', rawBody)
        if (parsed.seq !== row.seq || !equalBytes(fromBase64(row.hashB64), commitHash)) {
          throw new ProtocolError('chain_conflict')
        }
        const teamRefSeq = parsed.teamHead?.[0]
        if (teamRefSeq === undefined) throw new ProtocolError('chain_conflict')
        const teamSnapshot = team.statesBySeq.get(teamRefSeq)
        if (!teamSnapshot) throw new ProtocolError('sync_required')
        const signerDev =
          teamSnapshot.devices.get(bytesToHex(parsed.signer)) ??
          state.devices.get(bytesToHex(parsed.signer))
        const signerAccount =
          signerDev && signerDev.kind <= 2 && signerDev.account
            ? hexToBytes(signerDev.account)
            : undefined

        const next = receive(
          state,
          { body: rawBody, signature: rawSig },
          rawReceipt,
          receiptPks,
          teamSnapshot,
        )

        for (const op of parsed.ops) {
          if (op.code === 28) {
            const pk = objectKey(op.type, op.target)
            const pub = next.publications.get(pk)
            if (pub) {
              const byVer = new Map(publicationsByVersion.get(pk))
              byVer.set(op.version, pub)
              publicationsByVersion.set(pk, byVer)
            }
          }
        }

        verified.push({
          commit: parsed,
          hash: commitHash,
          account: signerAccount,
        })
        if (next.epoch > 0 && next.check) {
          keyCheckByEpoch.set(next.epoch, next.check)
        }
        statesBySeq.set(row.seq, next)
        state = next
        yield
      }
      return {
        ...soFar(),
        effective: verified.length > 0 ? effective(verified, team.verified) : null,
      }
    } finally {
      const teamHead = team.verified.at(-1)
      if (teamHead && verified.length > (before?.commits.length ?? 0)) {
        this.passed.get(teamId)?.projects.set(projectId, {
          ...against,
          commits: commits.slice(0, verified.length),
          replay: soFar(),
          teamHead,
        })
      }
    }
  }

  /** Reads every envelope of a device, page by page. `failed` is set when a page did not come. */
  private async fetchAllEnvelopes(
    readPage: EnvelopePageReader,
  ): Promise<{ envelopes: WireEnvelopeRecord[]; failed: TeamHttpError | null }> {
    const envelopes: WireEnvelopeRecord[] = []
    let cursor = 1
    while (true) {
      const res = await readPage(cursor)
      if (!res.ok) return { envelopes, failed: res }
      envelopes.push(...res.data.envelopes)
      const next = res.data.nextEpoch
      if (next === undefined || next <= cursor || res.data.envelopes.length === 0) break
      cursor = next
    }
    return { envelopes, failed: null }
  }

  /** Reads a control object using type-specific cloud routes, querying `/versions/{v}` for history. */
  private async fetchControlObjectVersion(
    http: TeamHttpClient,
    teamId: string,
    projectId: string | undefined,
    type: 1 | 2 | 4 | 5,
    objectId: string,
    version: number,
    latestVersion: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const readType = (ver?: number) =>
      this.readControlObject(http, teamId, projectId, type, objectId, ver)
    if (version === latestVersion) {
      const latestRes = await readType(undefined)
      if (!latestRes.ok) return latestRes
      if (latestRes.data.version === version) return latestRes
      if (latestRes.data.version > version) {
        return readType(version)
      }
      // Server returned an older version than the chain's latest publication.
      return { ok: false, status: 409, errorCode: 'version_rollback', fromServer: true }
    }
    return readType(version)
  }

  /** Asks for a published record, its newest version unless one is named. */
  private readControlObject(
    http: TeamHttpClient,
    teamId: string,
    projectId: string | undefined,
    type: 1 | 2 | 4 | 5,
    objectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    if (!projectId) return http.getTeamWithdrawals(teamId, version)
    if (type === 1) return http.getProjectMetadata(teamId, projectId, version)
    if (type === 2) return http.getProjectRepo(teamId, projectId, objectId, version)
    if (type === 4) return http.getProjectActivations(teamId, projectId, version)
    return http.getProjectWithdrawals(teamId, projectId, version)
  }

  /** The newest version of a published record on the server, 0 without any. Null when not known. */
  private async newestVersion(
    ...record: Parameters<TeamManager['readControlObject']>
  ): Promise<number | null> {
    const res = await this.readControlObject(...record)
    if (res.ok) return res.data.version
    return isConfirmedServerNotFound(res) ? 0 : null
  }

  private async raiseScopeAlarm(
    ctx: TeamTransportContext,
    teamId: string,
    localState: StoredTeamState,
    reasonCode: string,
    messageText: string,
    projectId?: string,
    head?: Head,
    rolledBack?: TeamRolledBackItem[],
  ): Promise<void> {
    const alarm = await this.lockForAlarm(ctx, teamId, localState, reasonCode, messageText, {
      projectId,
      head,
      rolledBack,
    })
    if (alarm) reportAlarm(ctx, teamId, alarm)
  }

  /** Raises an alarm here alone. Gives what is left to tell the server, or null for nothing. */
  private async lockForAlarm(
    account: TeamAccountContext,
    teamId: string,
    localState: StoredTeamState,
    reasonCode: string,
    messageText: string,
    options: {
      projectId?: string
      head?: Head
      rolledBack?: TeamRolledBackItem[]
      stopping?: LocalTeam
    },
  ): Promise<RaisedAlarm | null> {
    const { projectId, head, rolledBack, stopping } = options
    const standing = lockOf(localState, projectId)
    const repeated =
      !stopping &&
      standing.level === 'alarm' &&
      standing.reasonCode === reasonCode &&
      standing.message === messageText
    const lock: TeamScopeLockState = {
      level: 'alarm',
      reasonCode,
      message: messageText,
      detectedAt: this.now(),
      ...(rolledBack ? { rolledBack } : {}),
    }
    const isNew = this.isNewAlarm(teamId, projectId, standing, reasonCode)
    if (projectId) {
      localState.projectLockStates[projectId] = lock
    } else {
      lock.alarmId = repeated && standing.alarmId ? standing.alarmId : generateUuidV4()
      localState.lockState = lock
    }
    if (stopping) {
      const pending = stopping.secrets?.pendingEnrollment
      if (reasonCode === 'code_mismatch_approved' && pending?.ownerDevice) {
        lock.ownerDevice = true
      }
      localState.safetyCodeOnly = true
      await this.wipe(account, teamId, false, localState)
      stopping.secrets = null
    } else {
      await this.saveState(account, teamId, localState)
    }
    const shown = this.details.get(teamId)
    if (shown) this.show(applyLocks(shown, localState))
    this.options.log.warn('Team security alarm triggered', {
      teamId,
      projectId,
      reasonCode,
      headSeq: head?.[0],
    })
    if (!isNew) return null
    const chain = projectId ? localState.projectChains[projectId] : localState.teamChain
    const last = chain?.at(-1)
    const checked = last && { seq: last.seq, hash: last.hashB64 }
    return { reason: reasonCode, projectId, head: checked }
  }

  /** An alarm that stands is raised again by every sync, which is no news. */
  private isNewAlarm(
    teamId: string,
    projectId: string | undefined,
    standing: TeamScopeLockState,
    reason: string,
  ): boolean {
    const scope = `${teamId}/${projectId ?? ''}`
    const stands = standing.level === 'alarm'
    const known = (stands && this.alarms.get(scope)) || new Set(stands ? [standing.reasonCode] : [])
    this.alarms.set(scope, known)
    return known.size < known.add(reason).size
  }

  /** Creates a new team with verified 4-group YTRK backup, genesis commit, and epoch-1 envelopes. */
  createTeam(input: CreateTeamInput): Promise<TeamActionResult<{ teamId: string }>> {
    const teamId = generateUuidV4()
    const account = this.syncs.find(input.instanceId)
    return this.act(teamId, () => this.createTeamAs(teamId, input), account)
  }

  private async createTeamAs(
    teamId: string,
    input: CreateTeamInput,
  ): Promise<TeamActionResult<{ teamId: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const name = input.name.trim()
    if (!name || name.length > 100)
      return { ok: false, code: 'validation', message: 'Invalid team name' }

    const ctx = await this.options.resolveTransport(input.instanceId)
    const scope = activeScope()
    if (!ctx || (scope && (!scope.current() || !sameAccount(ctx, scope.account)))) {
      return { ok: false, code: 'unauthorized' }
    }
    if (input.recoveryMode === 'company') {
      if (
        ctx.mode !== 'self-hosted' ||
        ctx.recovery !== 'company-optional' ||
        !ctx.companyRecoveryKey
      ) {
        return {
          ok: false,
          code: 'unauthorized',
          message: 'Company recovery is not available on this server',
        }
      }
      const fromIt = companyFingerprintDigits(input.verifiedCompanyFingerprint ?? '')
      if (!fromIt || fromIt !== companyFingerprintDigits(ctx.companyRecoveryKey.fingerprint)) {
        return { ok: false, code: 'invalid_code', message: 'Company recovery fingerprint mismatch' }
      }
    }

    const draft = this.consumeRecoveryDraft(input.recoveryDraftToken, 3, input.confirmedGroups)
    if (!draft.ok) return draft

    const ownerDevice = generateDevice()
    const ownerDeviceId = bytesToUuid(deviceID(ownerDevice))
    const companyRecoveryKeys: Keys | undefined =
      input.recoveryMode === 'company' && ctx.companyRecoveryKey
        ? {
            sign: fromBase64(ctx.companyRecoveryKey.signPk),
            kem: fromBase64(ctx.companyRecoveryKey.kemPk),
          }
        : undefined

    try {
      const genesis = await buildTeamGenesisCommit({
        instanceId: ctx.instanceUuid,
        teamId,
        mode: ctx.mode === 'hosted' ? 1 : 2,
        recoveryMode: input.recoveryMode === 'company' ? 2 : 1,
        ownerAccountId: ctx.accountId,
        ownerDevice,
        ownerDeviceKind: 1,
        teamRecoverySeed: draft.seed,
        companyRecoveryKeys,
      })

      // Read anew first: a receipt that cannot be checked would leave a new team without its keys.
      await this.renewReceiptKeys(ctx)
      if (receiptKeysOf(ctx).length === 0) {
        return { ok: false, code: 'service' }
      }

      const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      const res = await http.createTeam({
        id: teamId,
        name,
        recovery: input.recoveryMode,
        teamCommit: encodeEnvelopeJson(genesis),
        teamEnvelopes: envelopeMapToWire(genesis.envelopes),
      })
      if (!res.ok) return mapQuotaError(res, 'team_limit')

      const teamChain: StoredChainCommit[] = [
        {
          seq: 0,
          hashB64: toBase64(digest('commit-hash', genesis.body)),
          bodyB64: toBase64(genesis.body),
          signatureB64: toBase64(genesis.signature),
          receiptB64: res.data.receipt,
        },
      ]
      await this.checkTeamChain(ctx, teamId, teamChain)

      const secrets = emptyTeamSecrets()
      secrets.device = {
        deviceId: ownerDeviceId,
        kind: 1,
        seedB64: toBase64(ownerDevice.seed),
        secretB64: toBase64(ownerDevice.secret),
        signB64: toBase64(ownerDevice.sign),
        kemB64: toBase64(ownerDevice.kem),
      }
      secrets.teamKeys['1'] = toBase64(genesis.epochKey)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )

      const localState = await readTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
      )
      localState.teamChain = teamChain
      await writeTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        localState,
      )

      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      this.teamInstances.set(teamId, ctx.instanceId)
      await this.syncTeam(ctx.instanceId, teamId)
      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      this.activeTeamId = teamId
      this.emit()
      return { ok: true, data: { teamId } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      draft.seed.fill(0)
      ownerDevice.seed.fill(0)
      ownerDevice.secret.fill(0)
    }
  }

  captureSync(account: TeamAccount): SyncScope {
    return this.syncs.capture(account)
  }

  noteRestorePending(scope: SyncScope, teamId: string, accountId: string): void {
    const detail = this.details.get(teamId)
    if (scope.current() && detail && sameMembership(detail.summary, scope.account)) {
      this.show(pendingRestoration(detail, accountId))
    }
  }

  /** A new sign-in may reuse the exact same directory. Never let an earlier sync write to it. */
  async invalidateInstance(storageKey: string): Promise<void> {
    await this.syncs.invalidate(storageKey)
    this.departures.forgetInstance(storageKey)
  }

  /** Syncs again when an account was added, left, or signed in or out since the last call. */
  accountsChanged(): void {
    const accounts = this.options.listAccounts()
    const known = accounts
      .map((a) => [a.instanceId, a.storageKey, a.accountId, a.access].join(' '))
      .join('\n')
    if (known === this.knownAccounts) return
    this.knownAccounts = known
    this.teamLists.clear()
    // No other server or keyring read should delay taking an old account off screen.
    const count = this.details.size
    this.dropMissingTeams(accounts)
    if (this.details.size !== count) this.emit()
    void outsideSync(() => this.syncAllTeams())
  }

  /**
   * Asks again in a while, since nothing tells when a server can be reached again. A team that has
   * shut this computer out is left alone: people have to act first, not time.
   */
  private retryLater(): void {
    this.retry ??= setTimeout(() => {
      this.retry = null
      const waiting = new Set<string>()
      for (const [instanceId, state] of this.teamLists) {
        if (state === 'failed') waiting.add(instanceId)
      }
      for (const { summary } of this.details.values()) {
        if (!needsRetry(summary)) continue
        if (this.waitingForRestore(summary.teamId)) this.retryLater()
        else waiting.add(summary.instanceId)
      }
      for (const account of this.options.listAccounts()) {
        const scope = this.syncs.capture(account)
        for (const id of this.departures.pendingFor(account)) {
          void this.exclusive(id, () =>
            this.syncs.run(scope, () => this.departures.readState(account, id)),
          ).catch(() => this.retryLater())
        }
        if (waiting.has(account.instanceId)) void this.syncAccount(account, true)
      }
    }, RETRY_MS)
    this.retry.unref()
  }

  private dropMissingTeams(accounts: TeamAccount[]): void {
    for (const [teamId, { summary }] of this.details) {
      if (!accounts.some((a) => sameMembership(summary, a))) this.forgetTeam(teamId)
    }
  }

  /** Syncs the teams of every known account. One that cannot be reached shows what was saved. */
  async syncAllTeams(): Promise<TeamsSnapshot> {
    await this.refreshKeyringStatus()
    const accounts = this.options.listAccounts()
    this.dropMissingTeams(accounts)
    await Promise.all(accounts.map((account) => this.syncAccount(account)))
    this.emit()
    return this.snapshot()
  }

  private waitingForRestore(teamId: string): boolean {
    return (this.restoreRetryAt.get(teamId) ?? 0) > this.now()
  }

  private async syncAccount(account: TeamAccount, timed = false): Promise<void> {
    const { instanceId, storageKey, accountId } = account
    const scope = this.syncs.capture(account)
    const saved = await listLocalTeamIds(this.options.userDataPath, storageKey, accountId)
    if (!scope.current()) return
    const each = async (teamId: string, run: () => Promise<unknown>) => {
      if (
        timed &&
        (this.waitingForRestore(teamId) || this.details.get(teamId)?.summary.deviceNotAllowed)
      )
        return
      try {
        await this.exclusive(teamId, () => this.syncs.run(scope, run))
      } catch (err) {
        if (this.departures.pendingFor(account).length) this.retryLater()
        this.options.log.warn('Team sync failed', { teamId, error: String(err) })
      }
    }
    const showSaved = (teamId: string, connection: TeamConnection) =>
      each(teamId, async () => {
        const local = await this.readLocal(account, teamId, 'saved')
        if (!scope.current()) return
        if (local.localState.leftVoluntarily) return this.forgetTeam(teamId)
        this.teamInstances.set(teamId, instanceId)
        this.show(this.savedDetail(account, teamId, local, connection))
      })

    // An unreachable server takes long to give up on, so what is saved shows before it is asked.
    const closed = account.access === 'closed'
    for (const teamId of saved) {
      if (this.details.has(teamId) && !closed) continue
      await showSaved(teamId, account.access === 'signed-out' ? 'signed-out' : 'online')
    }
    if (closed || !scope.current()) return
    const ctx = await this.options.resolveTransport(instanceId)
    if (!scope.current() || (ctx && !sameAccount(ctx, account))) return
    const list =
      ctx &&
      (await this.unlessBusy(
        () => new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher).listTeams(),
        REPLAY_WAIT_MAX_S,
      ))
    if (!scope.current()) return
    if (account.access !== 'signed-out') {
      this.teamLists.set(instanceId, list?.ok ? 'read' : 'failed')
      if (!list?.ok) this.retryLater()
    }
    if (list && !list.ok && list.status === 0) {
      for (const teamId of saved) await showSaved(teamId, 'offline')
      return
    }
    const listed = list?.ok ? list.data.teams : null
    for (const teamId of new Set([...(listed ?? []).map((t) => t.id), ...saved])) {
      await each(teamId, () => this.syncTeam(instanceId, teamId, listed, undefined, scope))
    }
  }

  /**
   * Brings one team up to date: its chain first, then this computer's place in it, its keys, and
   * last the content they open. What cannot be read just now stays as it was last known.
   *
   * `listed` is the account's team list when the caller has read it, `null` when it did not come.
   * `recheck` names the pause that goes once its record has been checked again.
   */
  async syncTeam(
    instanceId: string,
    teamId: string,
    listed?: readonly WireTeamSummary[] | null,
    recheck?: Recheck,
    expected: SyncScope | undefined = activeScope(),
  ): Promise<TeamActionResult<TeamDetailSnapshot>> {
    const account = expected?.account ?? this.syncs.find(instanceId)
    if (!account || account.instanceId !== instanceId) return { ok: false, code: 'unauthorized' }
    const scope = expected ?? this.syncs.capture(account)
    if (!scope.current()) return { ok: false, code: 'unauthorized' }
    return this.syncs.run(scope, () => this.syncCurrent(account, teamId, listed, recheck))
  }

  private async syncCurrent(
    account: TeamAccount,
    teamId: string,
    listed?: readonly WireTeamSummary[] | null,
    recheck?: Recheck,
  ): Promise<TeamActionResult<TeamDetailSnapshot>> {
    this.teamInstances.set(teamId, account.instanceId)
    try {
      let outcome = await this.syncPass(account, teamId, listed, recheck)
      // A commit made between two reads leaves one chain referring to more than was read.
      if (outcome.behind && currentSync())
        outcome = await this.syncPass(account, teamId, listed, recheck)
      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      const { detail, failure } = outcome
      if (detail) this.show(detail)
      else this.forgetTeam(teamId)
      if (failure || !detail) return failure ?? { ok: false, code: 'not_found' }
      return { ok: true, data: detail }
    } catch (err) {
      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      // A local read error may leave the previous online snapshot on screen.
      const shown = this.details.get(teamId)
      if (shown?.summary.membersCurrent && sameMembership(shown.summary, account)) {
        this.show({ ...shown, summary: { ...shown.summary, membersCurrent: false } })
      }
      if (err instanceof ReceiptKeysUnreadError) {
        const local = await this.readLocal(account, teamId)
        if (!local.localState.leftVoluntarily)
          this.show(this.savedDetail(account, teamId, local, 'offline'))
      }
      this.options.log.warn('Team sync failed', { teamId, error: String(err) })
      return mapProtocolError(err)
    }
  }

  private async syncPass(
    account: TeamAccount,
    teamId: string,
    listed: readonly WireTeamSummary[] | null | undefined,
    recheck: Recheck | undefined,
  ): Promise<SyncOutcome> {
    const local = await this.readLocal(account, teamId, 'sync')
    if (!currentSync()) return {}
    const { localState } = local
    const asSaved = (connection: TeamConnection, failure?: TeamFailure): SyncOutcome => ({
      detail: localState.leftVoluntarily
        ? undefined
        : this.savedDetail(account, teamId, local, connection),
      failure,
    })
    if (localState.pendingLeave !== undefined) {
      if (account.access === 'open') this.teamLists.set(account.instanceId, 'failed')
      this.retryLater()
      return asSaved('offline', { ok: false, code: 'network' })
    }

    const ctx = await this.options.resolveTransport(account.instanceId)
    if (!ctx || !sameAccount(ctx, account) || !currentSync()) {
      return account.access === 'signed-out'
        ? asSaved('signed-out', { ok: false, code: 'unauthorized' })
        : asSaved('offline', { ok: false, code: 'network' })
    }
    // Without its receipt keys nothing this server says can be checked, which is no failed check.
    if (receiptKeysOf(ctx).length === 0 && !(await this.renewReceiptKeys(ctx))) {
      return asSaved('offline', { ok: false, code: 'service' })
    }

    const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher, true, (send) =>
      this.unlessBusy(send, REPLAY_WAIT_MAX_S),
    )
    const [teams, pulled] = await Promise.all([
      listed === undefined
        ? http.listTeams().then((res) => (res.ok ? res.data.teams : null))
        : listed,
      this.pullChain(localState.teamChain, (seq) => http.getTeamChain(teamId, seq)),
    ])
    if (!currentSync()) return {}
    const meta = teams?.find((t) => t.id === teamId)
    this.restoreRetryAt.delete(teamId)
    if (localState.leftVoluntarily && !pulled.ok) return {}
    if (!pulled.ok) {
      // A refusal alone says nothing about a removal: the account's own list has to agree.
      const paused =
        pulled.fromServer && pulled.status === 409 && pulled.errorCode === 'restore_replay_mode'
      if (paused) this.restoreRetryAt.set(teamId, this.now() + RESTORE_RETRY_MS)
      const out = paused || (isServerRefusal(pulled) && teams !== null && !meta)
      if (!out) {
        const failure = mapHttpError(pulled)
        if (isSignInOver(pulled)) return asSaved('signed-out', failure)
        if (!computerRefusal(pulled)) return asSaved('offline', failure)
        return { detail: this.savedDetail(account, teamId, local, 'partial', true), failure }
      }
      const { secrets, keysUnread } = local
      const saved = secrets || keysUnread || localState.teamChain.length > 0
      if (!saved && !localState.removedInfo) return {}
      const known = await this.withReceiptKeys(ctx, () =>
        this.checkTeamChain(ctx, teamId, localState.teamChain),
      ).then(
        ({ state }) => state,
        () => null,
      )
      if (!this.isJoining(ctx, local, known)) {
        if (localState.removedInfo) return this.leaveTeam(ctx, teamId)
        const me = bytesToHex(uuidToBytes(ctx.accountId))
        const mayBeRemoved = Boolean(known?.owner && known.owner !== me)
        // A server that went back to a backup knows nobody who came after it, so its word counts
        // for no removal until that is over. Without an answer to that it does not either.
        const restoring = paused || (await isRestoring(http))
        if (restoring === null) return asSaved('offline', { ok: false, code: 'network' })
        const now = this.now()
        if (restoring || (localState.missingInRestoreAt ?? 0) > now) {
          localState.missingInRestoreAt = now
          await this.saveState(ctx, teamId, localState)
        }
        const lately = now - (localState.missingInRestoreAt ?? -Infinity) < RESTORE_MS
        if (restoring || (mayBeRemoved && lately)) {
          const saved = this.savedDetail(account, teamId, local, 'partial')
          const summary = { ...saved.summary, restoreReplayMode: true, missingInRestore: true }
          return {
            detail: { ...saved, summary },
            failure: { ok: false, code: 'restore_replay_mode' },
          }
        }
        if (mayBeRemoved) return this.leaveTeam(ctx, teamId)
        // Nobody can remove an owner. The team was dissolved, or the server went back to a time
        // before it, and then the keys held here may be the only ones left.
        if (localState.lockState.reasonCode !== 'team_missing') {
          localState.lockState = {
            level: localState.lockState.level === 'alarm' ? 'alarm' : 'locked',
            reasonCode: 'team_missing',
            detectedAt: this.now(),
          }
          await this.saveState(ctx, teamId, localState)
        }
        // The restore is over without the team, so it is not going to be back by itself.
        const shown = this.savedDetail(account, teamId, local, 'online')
        const summary = { ...shown.summary, restoreReplayMode: false, missingInRestore: false }
        return { detail: { ...shown, summary } }
      }
    }

    const chain = pulled.ok ? pulled.chain : localState.teamChain
    const replay = await this.acceptTeamChain(
      ctx,
      teamId,
      localState,
      pulled.ok ? pulled : { chain, conflict: false },
    )
    if (!replay) return asSaved('online')
    localState.removedInfo = null
    delete localState.leftVoluntarily
    delete localState.missingInRestoreAt
    const checking = new Set(
      recheck
        ? [recheck.projectId, ...(recheck.accepted ?? []).map((item) => item.projectId)]
            .map((projectId) => lockOf(localState, projectId))
            .filter((lock) => lock.level === 'alarm')
        : [],
    )
    const ended = pulled.ok && endsAt(chain, pulled.head)
    let whole = ended
    if (recheck?.projectId === null && localState.lockState.level === 'locked') {
      localState.lockState = { level: 'none' }
    } else if (localState.lockState.reasonCode === 'team_missing') {
      // The server has the team again, so there is no reason left to remove it from this computer.
      localState.lockState = { ...localState.lockState, reasonCode: undefined }
    }
    if (meta) localState.cachedTeamName = meta.name

    const approval = await this.takeApproval(ctx, http, teamId, local, replay)
    if (approval === 'refused') return asSaved('online')
    if (approval !== 'settled') return asSaved('partial', approval)
    if (local.secrets?.device) {
      const own = replay.state.devices.get(bytesToHex(uuidToBytes(local.secrets.device.deviceId)))
      if (own?.revoked) return this.leaveTeam(ctx, teamId)
      // The first read after recovery can still be behind the successful write.
      if (!own && local.secrets.recoveryRekeys) return asSaved('partial')
      if (!own && localState.lockState.level === 'none') {
        // The keys held here prove the record was longer once. One that was cut short is no proof
        // of a removal, and these may be the only keys left.
        localState.lockState = {
          level: 'locked',
          reasonCode: 'device_missing',
          detectedAt: this.now(),
        }
      }
      whole &&= own !== undefined
    }
    await this.saveState(ctx, teamId, localState)
    if (recheck?.accepted) goOnWith(recheck.accepted, local)
    const cutShort = pulled.ok && !ended
    const read = { ctx, http, teamId, local, replay, teams, recheck, checking, whole, cutShort }
    return this.readTeam(read)
  }

  /**
   * Whether this account's last place in a project was that of a plain member, by the checked
   * record. The keys that a lead holds may be the only ones left, and so may those of a project
   * whose record says nothing.
   */
  private async wasOnlyMember(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    localState: StoredTeamState,
  ): Promise<boolean> {
    if (isLocked(localState, projectId)) return false
    const { project } = await this.savedProject(ctx, teamId, projectId, localState)
    if (!project) return false
    const me = bytesToHex(uuidToBytes(ctx.accountId))
    const place = [...project.statesBySeq.values()].findLast((state) => state.members.has(me))
    return place !== undefined && place.members.get(me)!.role !== 1
  }

  async leave(input: LeaveMembershipInput): Promise<LeaveMembershipResult> {
    const { teamId, projectId, instanceId, myAccountId } = input
    const detail = this.details.get(teamId)
    const resolved = await this.resolveTeamContext(teamId)
    if (
      !detail ||
      !resolved ||
      detail.summary.instanceId !== instanceId ||
      detail.summary.myAccountId !== myAccountId ||
      !matchesMembership(input, teamId, resolved.ctx)
    ) {
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved
    const local = projectId === null ? null : await this.readLocal(ctx, teamId)
    if (local?.keysUnread) return { ok: false, code: 'keyring_unavailable' }
    const left = await this.departures.request(ctx, http, input)
    if (!left.ok) {
      const pending = (await this.departures.readState(ctx, teamId)).pendingLeave
      if (pending) this.show(withoutProject(detail, pending))
      // A frozen team can also answer 404. Use the usual restore and membership checks.
      if (pending !== undefined || left.code === 'not_found' || left.code === 'network')
        await this.syncTeam(instanceId, teamId)
      return left
    }
    if (input.confirmedEmptyProjects === null) return left
    const cleaned = await this.departures.confirmed(ctx, teamId, projectId)
    if (!cleaned) this.retryLater()
    if (projectId === null) {
      this.forgetTeam(teamId)
      this.emit()
    } else {
      this.show(withoutProject(detail, projectId))
    }
    return cleaned ? left : { ...left, cleanupPending: true }
  }

  /** Forgets a team this account or computer is no longer in, except for the notice of it. */
  private async leaveTeam(ctx: TeamTransportContext, teamId: string): Promise<SyncOutcome> {
    this.passed.delete(teamId)
    return { detail: this.removedDetail(ctx, teamId, await this.wipe(ctx, teamId, true)) }
  }

  /**
   * Whether this account only asked to join and never was in, so that a refusal ends the request and
   * is no removal. Without the keyring the request itself cannot be read, and one that was stopped
   * here is gone; the chain still tells.
   */
  private isJoining(ctx: TeamTransportContext, local: LocalTeam, known: State | null): boolean {
    const asked = local.secrets
      ? Boolean(local.secrets.pendingEnrollment && !local.secrets.device)
      : local.keysUnread || Boolean(local.localState.safetyCodeOnly)
    if (!asked || local.localState.removedInfo) return false
    return !known?.members.has(bytesToHex(uuidToBytes(ctx.accountId)))
  }

  /**
   * Takes this computer into the team once the device it asked for is on the checked chain. One
   * that goes by a safety code stays as it is until the user has confirmed the code here.
   * `refused` when that approval cannot be trusted: its keys are gone then. A failure when the
   * answer to its code could not be read, which says nothing about the approval yet.
   */
  private async takeApproval(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    local: LocalTeam,
    replay: VerifiedReplay,
  ): Promise<'settled' | 'refused' | TeamFailure> {
    const { secrets, localState } = local
    const pending = secrets?.pendingEnrollment
    if (!secrets || !pending || secrets.device) return 'settled'
    pending.approvalWaits = false
    const entry = replay.state.devices.get(bytesToHex(uuidToBytes(pending.deviceId)))
    if (!entry || entry.revoked) return 'settled'

    const approval = approvalOf(pending.deviceId, replay)
    let fault: ApprovalFault | null = this.approvalFault(pending, replay, approval)
    if (!fault && approval && goesByCode(pending, approval) && !pending.codeConfirmed) {
      // The approver had the code, so it was revealed even if the answer to that got lost.
      pending.revealed = true
      pending.approvalWaits = true
      pending.ownerDevice = replay.state.owner === bytesToHex(uuidToBytes(ctx.accountId))
      return 'settled'
    }
    if (!fault && approval?.method === 1) {
      const res = await http.getDeviceRequest(teamId, pending.requestId)
      // A request that the server no longer has is over, and this computer has to ask again.
      if (!res.ok) return isServerRefusal(res) ? 'settled' : mapHttpError(res)
      const { approverDeviceId, signer } = approval
      const answer = res.data.challenges.find((c) => c.approverDeviceId === approverDeviceId)
      if (!answersScan(pending, signer, answer?.nonce)) fault = 'approver_mismatch'
    }
    if (!fault && pending.safetyCodeOnly) {
      const verifiedRecovery = replay.state.recovery === 2 ? 'company' : 'members-only'
      const kind5 = [...replay.state.devices.values()].find((d) => d.kind === 5 && !d.revoked)
      const verifiedFingerprint = kind5 ? fingerprint({ sign: kind5.sign, kem: kind5.kem }) : null
      // Asked again after a refusal, there was no preview. The user still has to see this first.
      const { recovery: previewRecovery, companyFingerprint } = pending.method4Preview ?? {
        recovery: verifiedRecovery,
        companyFingerprint: verifiedFingerprint,
      }
      const mismatch =
        previewRecovery !== verifiedRecovery || companyFingerprint !== verifiedFingerprint
      localState.method4Confirmation = {
        previewRecovery,
        previewCompanyFingerprint: companyFingerprint,
        verifiedRecovery,
        verifiedCompanyFingerprint: verifiedFingerprint,
        mismatch,
      }
      if (mismatch) fault = 'preview_mismatch'
    }
    if (fault) {
      const message = 'The approval of this computer does not match what was checked before.'
      const alarm = await this.stopRequest(ctx, teamId, local, fault, message, replay.state.head)
      if (alarm) reportAlarm(ctx, teamId, alarm)
      return 'refused'
    }
    const { deviceId, kind, seedB64, secretB64, signB64, kemB64 } = pending
    secrets.device = { deviceId, kind, seedB64, secretB64, signB64, kemB64 }
    secrets.pendingEnrollment = null
    await this.saveSecrets(ctx, teamId, secrets)
    return 'settled'
  }

  /**
   * Ends this computer's request and raises the alarm before clearing its keys. The next one
   * goes by a safety code only. Gives what is left to tell the server.
   */
  private async stopRequest(
    account: TeamAccountContext,
    teamId: string,
    local: LocalTeam,
    reason: string,
    message: string,
    head?: Head,
  ): Promise<RaisedAlarm | null> {
    return this.lockForAlarm(account, teamId, local.localState, reason, message, {
      head,
      stopping: local,
    })
  }

  /**
   * Why the approval on the chain cannot be trusted, or null. The entry the invite named must be on
   * the chain, and an approval by safety code must be signed by the device that code came from. One
   * by scan needs a code to have been shown, and the answer to that code still has to confirm it.
   */
  private approvalFault(
    pending: StoredPendingEnrollment,
    replay: VerifiedReplay,
    approval: Approval | null,
  ): ApprovalFault | null {
    const { inviteAnchor, lockedApproverDeviceId, lockedApproverSignB64 } = pending
    if (inviteAnchor) {
      const named = replay.verified[inviteAnchor.seq]
      if (!named || !equalBytes(named.hash, fromBase64(inviteAnchor.hashB64))) {
        return 'anchor_mismatch'
      }
    }
    if (!approval) return 'invalid_signature'
    const { method, approverDeviceId, signer } = approval
    if (method === 1) return pending.scanCode ? null : 'invalid_signature'
    if (!lockedApproverDeviceId || !lockedApproverSignB64) {
      return inviteAnchor && method === 3 ? null : 'invalid_signature'
    }
    return approverDeviceId === lockedApproverDeviceId &&
      equalBytes(signer.sign, fromBase64(lockedApproverSignB64))
      ? null
      : 'invalid_signature'
  }

  /** Reads what a checked chain leads to: keys, people, requests, projects and shared content. */
  private async readTeam(read: {
    ctx: TeamTransportContext
    http: TeamHttpClient
    teamId: string
    local: LocalTeam
    replay: VerifiedReplay
    teams: readonly WireTeamSummary[] | null
    recheck: Recheck | undefined
    checking: Checking
    whole: boolean
    cutShort: boolean
  }): Promise<SyncOutcome> {
    const { ctx, http, teamId, local, teams, recheck, checking, whole, cutShort } = read
    const { secrets, localState } = local
    let { replay } = read
    const meta = teams?.find((t) => t.id === teamId)
    let last = this.lastDetail(ctx, teamId, secrets)
    const accepted = recheck?.accepted
    if (last && accepted) {
      // The older version may be one that does not open here. The newer one is no copy of it.
      const resources = last.resources.filter((r) => {
        const rollback = resourceRollback(accepted, r.resourceId, r.projectId)
        return !rollback || r.version <= rollback.found
      })
      last = { ...last, resources }
    }
    const missing: TeamHttpError[] = []
    const restoring = teams
      ? Boolean(meta?.restoreReplayMode)
      : (last?.summary.restoreReplayMode ?? false)
    const mayUse = () =>
      Boolean(secrets?.device) &&
      !localState.method4Confirmation &&
      !isLocked(localState, null, checking)
    const maySign = () => mayUse() && !isLocked(localState)

    if (secrets?.device && mayUse()) {
      const { deviceId } = secrets.device
      if (maySign() && !secrets.recoveryRekeys) {
        await this.resignTransferAccept(ctx, http, teamId, replay.state, secrets)
      }
      const damaged = await this.readKeys(
        secrets.device,
        replay,
        secrets.teamKeys,
        missing,
        (fromEpoch) => http.getTeamEnvelopes(teamId, deviceId, fromEpoch),
      )
      const { epoch, head } = replay.state
      if (damaged.includes(epoch) && !secrets.teamKeys[String(epoch)]) {
        await this.raiseScopeAlarm(
          ctx,
          teamId,
          localState,
          'invalid_envelope',
          'Current team key envelope failed verification; rotate keys to recover.',
          undefined,
          head,
        )
      }
    }

    const rekeys = await http.getRekeyTasks(teamId)
    let tasks = itemsOf(rekeys, (data) => data.tasks, missing)
    const recovery = secrets?.recoveryRekeys
    if (secrets && tasks && rememberRemovals(recovery, tasks)) {
      await this.saveSecrets(ctx, teamId, secrets)
    }
    // Drain the initial queue in order. Stop on any failed read or repeated task, and leave
    // concurrent additions for the normal retry instead of spinning in one sync.
    let budget = recovery ? (tasks?.length ?? 0) : 1
    while (secrets && maySign() && !restoring && tasks && budget-- > 0) {
      const first = tasks.find((t) => !t.projectId)
      if (!first || (recovery && (!whole || cutShort))) break
      const { state } = replay
      const done = await this.processTeamRekeyTasks(
        ctx,
        http,
        teamId,
        state,
        secrets,
        localState,
        tasks,
      )
      if (!done) break
      const more = await this.pullChain(localState.teamChain, (seq) =>
        http.getTeamChain(teamId, seq),
      )
      if (!more.ok) {
        missing.push(more)
        break
      }
      const longer = await this.acceptTeamChain(ctx, teamId, localState, more)
      if (!longer) return { detail: this.savedDetail(ctx, teamId, local, 'online') }
      replay = longer
      if (recovery && (!endsAt(more.chain, more.head) || state.epoch >= replay.state.epoch)) break
      const left = await http.getRekeyTasks(teamId)
      if (!left.ok) {
        missing.push(left)
        break
      }
      tasks = left.data.tasks
      if (rememberRemovals(recovery, tasks)) await this.saveSecrets(ctx, teamId, secrets)
      if (tasks.some((task) => task.id === first.id)) break
    }

    if (secrets?.device && recovery) {
      const own = replay.state.devices.get(bytesToHex(uuidToBytes(secrets.device.deviceId)))
      if (!rekeys.ok || !own || removalStillPending(replay.state, recovery, own.added)) {
        tasks = null
      }
    }
    const [membersRes, requestsRes, invitesRes, acceptsRes, projectsRes] = await Promise.all([
      http.listMembers(teamId),
      http.listDeviceRequests(teamId),
      http.listInvites(teamId),
      http.listTransferAccepts(teamId),
      http.listProjects(teamId),
    ])
    if (!currentSync()) return {}
    const memberRows = itemsOf(membersRes, (data) => data.members, missing)
    const requestRows = itemsOf(requestsRes, (data) => data.requests, missing)
    const inviteRows = itemsOf(invitesRes, (data) => data.invites, missing)
    const acceptRows = itemsOf(acceptsRes, (data) => data.accepts, missing)
    const projectRows = itemsOf(projectsRes, (data) => data.projects, missing)

    const names = new Map(Object.entries(localState.cachedMemberNames ?? {}))
    for (const { accountId, displayName } of memberRows ?? []) {
      const name = nameIn(displayName)
      if (name) names.set(accountId, name)
    }
    localState.cachedMemberNames = Object.fromEntries(names)
    this.noteTeamEvents(localState, replay, names)

    const pass: SyncPass = {
      ctx,
      http,
      teamId,
      localState,
      team: replay,
      last,
      names,
      secrets: mayUse() ? secrets : null,
      tasks,
      restoring,
      recheck,
      checking,
      whole: whole && !local.keysUnread && (!secrets?.device || mayUse()),
      cutShort,
      rolledBack: [],
      missing,
      behind: false,
      scopes: [],
      teamScope: null,
      lists: {
        withdrawals: { ...secrets?.offlineCache?.withdrawals },
        activations: { ...secrets?.offlineCache?.activations },
      },
      currentTables: 0,
      resourceHeads: {},
      withdrawalHeads: new Map(),
      withdrawn: new Map(),
      activeIn: new Map(),
      resources: [],
    }

    const asked = secrets?.pendingEnrollment
    let myPendingEnrollment: MyPendingEnrollmentView | null = null
    if (secrets && asked) {
      // An approved request is over for the server, but not here while the user has to answer.
      myPendingEnrollment = asked.approvalWaits
        ? this.pendingView(ctx, teamId, asked, last?.myPendingEnrollment)
        : await this.readOwnRequest(pass, secrets, asked)
    }
    const enrollmentRequests = requestRows
      ? await this.readRequests(pass, secrets, requestRows, inviteRows ?? [])
      : (last?.enrollmentRequests ?? [])
    if (secrets && requestsRes.ok) {
      const open = new Set(requestsRes.data.requests.map((r) => r.requestId))
      for (const id of Object.keys(secrets.approverChallenges)) {
        if (!open.has(id)) delete secrets.approverChallenges[id]
      }
    }

    // The team's own list can withdraw anything in it, so nothing counts as in use without it.
    const teamListRead = await this.readTeamContent(pass)
    let projects = last?.projects ?? []
    if (!isLocked(localState, null, checking)) {
      const { userDataPath } = this.options
      const { storageKey, accountId } = ctx
      const bindings = await readTeamRepoBindings(
        userDataPath,
        storageKey,
        accountId,
        teamId,
      ).catch((error: unknown) => {
        if (error instanceof TeamFileUnreadableError) {
          this.options.log.warn(
            `Could not read local repo bindings for team ${teamId}: ${error.message}`,
          )
          return {} as Record<string, LocalRepoBindingRecord>
        }
        throw error
      })
      const rows = projectRows ?? projects.map((p) => ({ id: p.projectId, code: p.code }))
      projects = []
      for (const row of rows) {
        projects.push(await this.syncProject(pass, row, bindings[row.id] ?? null))
      }
      // A server that went back may lack a project, or not know yet that this account is in it.
      const wentBack = restoring || pass.cutShort
      for (const { projectId: id, code } of last?.projects ?? []) {
        if (!wentBack || !secrets?.projectKeys[id] || rows.some((row) => row.id === id)) continue
        projects.push(this.projectAsBefore(pass, { id, code }, bindings[id] ?? null))
      }
    }
    await this.pauseRolledBack(pass, replay.state)
    if (hasPassedAgain(pass)) localState.lockState = { level: 'none' }
    const locks = [localState.lockState, ...Object.values(localState.projectLockStates)]
    if (locks.some((lock) => checking.has(lock))) {
      const { cutShort: cut } = pass
      const failure: TeamFailure = local.keysUnread
        ? { ok: false, code: 'keyring_unavailable' }
        : missing[0]
          ? mapHttpError(missing[0])
          : { ok: false, code: recheck?.accepted && cut ? 'records_missing' : 'scope_locked' }
      const connection = missing.length > 0 ? 'partial' : 'online'
      const shutOut = missing.some(isShutOut)
      // Nothing of this pass is kept, so nothing of it may show either.
      const saved = await this.readLocal(ctx, teamId)
      const detail = this.savedDetail(ctx, teamId, saved, connection, shutOut)
      return { detail, failure, behind: pass.behind }
    }
    // The record of a project is closed to who was taken out of it, so only the list tells them.
    // A server that is being restored may not have everything again, and `meta` says if it is. One
    // that went back without saying so gives itself away by a record that ends before the one here.
    if (projectsRes.ok && meta && !restoring && !pass.cutShort && !isLocked(localState)) {
      const { userDataPath, leftProject } = this.options
      const dir = teamDirPath(userDataPath, ctx.storageKey, ctx.accountId, teamId)
      const listed = new Set(projectsRes.data.projects.map(({ id }) => id))
      const held = localState.unconfirmedProjectLeaves
      if (held) localState.unconfirmedProjectLeaves = held.filter((id) => !listed.has(id))
      for (const projectId of Object.keys(localState.projectChains)) {
        if (!currentSync()) return {}
        if (listed.has(projectId)) continue
        if (held?.includes(projectId)) {
          this.options.holdProject?.(dir, projectId)
          continue
        }
        leftProject?.(teamId, projectId, dir)
        delete secrets?.projectBackfills?.[projectId]
        const { activations, withdrawals } = pass.lists
        const kept = [secrets?.projectKeys ?? {}, activations, withdrawals]
        if (!kept.some((byProject) => projectId in byProject)) continue
        if (await this.wasOnlyMember(ctx, teamId, projectId, localState)) {
          for (const byProject of kept) delete byProject[projectId]
        }
      }
    }
    let resources = last?.resources ?? []
    if (pass.secrets && !isLocked(localState)) {
      const complete = !!projectRows && pass.currentTables === projects.length
      noteDigests(
        { ...pass.lists, detail: pass, resourceHeads: pass.resourceHeads },
        pass.secrets.offlineCache,
        complete,
        pass.withdrawalHeads,
      )
      for (const from of ['team', ...projects.map((p) => p.projectId)]) {
        addWithdrawn(pass, from)
        addWithdrawn(pass, from, withdrawnBefore(pass.secrets, from, pass.resources))
      }
      resources = pass.resources.map((r) => {
        const key = resourceKey(r)
        const numbered = pass.withdrawn.get(key)
        const exact = pass.withdrawn.get(`${key}:${r.digestHex}`)
        const withdrawn =
          numbered?.mode === 'security-stop' ? numbered : (exact ?? numbered ?? null)
        const activeProjectIds: string[] = []
        for (const [projectId, versions] of pass.activeIn) {
          if (versions.has(`${key}:${r.digestHex}`)) activeProjectIds.push(projectId)
        }
        return {
          ...r,
          withdrawn,
          activeProjectIds: withdrawn || !teamListRead ? [] : activeProjectIds,
        }
      })
    }

    const people = this.peopleOf(pass, memberRows, projects)
    const projectNames = new Map(projects.map((p) => [p.projectId, p.name]))
    if (
      secrets &&
      recovery &&
      projectsRes.ok &&
      noOwnRekeys(pass.tasks, projectsRes.data.projects) &&
      !pass.recoveryPending &&
      pass.whole &&
      !pass.cutShort &&
      !pass.behind &&
      !pass.restoring &&
      !isLocked(localState)
    ) {
      // A restart must never find the gate lifted with the old chains still on disk.
      await this.saveState(ctx, teamId, localState)
      delete secrets.recoveryRekeys
    }
    const rekeyTasks =
      (pass.tasks ?? recovery)?.map((t) => ({
        id: t.id,
        projectId: t.projectId ?? null,
        reason: t.reason,
        targetAccountId: t.targetAccountId ?? null,
        targetDeviceId: t.targetDeviceId ?? null,
        createdAt: t.createdAt,
      })) ??
      last?.rekeyTasks ??
      []
    const teamRekeys = rekeyTasks.filter((t) => !t.projectId)
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    const { state } = replay
    const kind5 = [...state.devices.values()].find((d) => d.kind === 5 && !d.revoked)
    const connection = missing.some(isSignInOver)
      ? 'signed-out'
      : missing.length > 0 || pass.behind || secrets?.recoveryRekeys
        ? 'partial'
        : 'online'
    const base = this.emptyDetail(ctx, teamId, localState)
    const detail: TeamDetailSnapshot = {
      ...base,
      summary: {
        ...base.summary,
        ...this.ownDevice(local),
        name: localState.cachedTeamName ?? last?.summary.name ?? base.summary.name,
        myRole:
          state.owner === myAccountHex
            ? 'owner'
            : state.members.get(myAccountHex)?.role === 1
              ? 'admin'
              : 'member',
        recoveryMode: state.recovery === 2 ? 'company' : 'members-only',
        companyRecoveryFingerprint: kind5
          ? fingerprint({ sign: kind5.sign, kem: kind5.kem })
          : null,
        memberCount: people.members.filter((m) => m.status !== 'removed').length,
        projectCount: projects.length,
        chainSeq: state.head?.[0] ?? 0,
        keyEpoch: state.epoch,
        rekeyPending: Boolean(secrets?.recoveryRekeys) || teamRekeys.length > 0,
        rekeyPendingSince: teamRekeys[0] ? Date.parse(teamRekeys[0].createdAt) : null,
        restoreReplayMode: restoring,
        pendingApprovalsCount: enrollmentRequests.length,
        connection,
        ...(missing.some(isShutOut) ? { deviceNotAllowed: true } : {}),
        syncedAt: connection === 'online' ? this.now() : (last?.summary.syncedAt ?? this.now()),
      },
      members: people.members,
      devices: people.devices.map((d) => ({
        ...d,
        isCurrentDevice: d.deviceId === secrets?.device?.deviceId,
      })),
      invites: inviteRows
        ? this.invitesOf(ctx, teamId, secrets, inviteRows, names, projectNames)
        : (last?.invites ?? []),
      enrollmentRequests,
      myPendingEnrollment,
      transferAccepts: acceptRows
        ? this.transferAcceptsOf(ctx, state, acceptRows, names)
        : (last?.transferAccepts ?? []),
      rekeyTasks,
      restoredLists: restoredLists(localState, teamId, projects),
      projects,
      resources,
    }

    if (secrets) {
      if (!localState.method4Confirmation && !isLocked(localState)) {
        const { resourceHeads } = pass
        const cache = { detail: withoutCodes(detail), resourceHeads, ...pass.lists }
        secrets.offlineCache = cache
      }
      await this.saveSecrets(ctx, teamId, secrets)
    }
    await this.saveState(ctx, teamId, localState)
    if (
      meta &&
      pass.whole &&
      !pass.cutShort &&
      !restoring &&
      !teamRekeys.length &&
      !secrets?.recoveryRekeys &&
      pass.tasks &&
      pass.secrets?.device &&
      !isLocked(localState) &&
      !pass.checking.size
    ) {
      const account = bytesToHex(uuidToBytes(ctx.accountId))
      // Ordinary members can help too, but a cached roster or an unread task list cannot authorize it.
      if (projectsRes.ok && membersRes.ok && rekeys.ok && !pass.behind) {
        await backfillProjectKeys({
          http,
          teamId,
          account,
          sender: pass.secrets.device.deviceId,
          team: replay.state,
          commits: replay.verified,
          members: membersRes.data.members,
          secrets: pass.secrets,
          scopes: pass.scopes.filter(
            (s) =>
              s.projectId &&
              !s.state.recovering &&
              !isLocked(localState, s.projectId) &&
              !localState.unconfirmedProjectLeaves?.includes(s.projectId),
          ),
          save: () => this.saveSecrets(ctx, teamId, pass.secrets!),
        })
      }
      // A cached list can still be displayed when this pass could not verify it.
      const ready = new Set(
        pass.scopes
          .filter(
            (s) => s.listsVerified && !s.state.recovering && !isLocked(localState, s.projectId),
          )
          .map((s) => s.projectId),
      )
      const confirmed = projectsRes.ok && !pass.behind && ready.has(undefined)
      const allVisible = confirmed && projects.every((p) => ready.has(p.projectId))
      for (const phase of ['controls', 'resources'] as const) {
        for (const scope of pass.scopes) {
          const { state, projectId, wraps } = scope
          if (isLocked(localState, projectId) || state.recovering || state.epoch <= 1) continue
          if (projectId ? !lead(state, replay.state, account) : !isTeamManager(state, account))
            continue
          const active =
            phase === 'resources' && (projectId ? confirmed && ready.has(projectId) : allVisible)
              ? resources.filter(
                  (r) =>
                    r.projectId === (projectId ?? null) &&
                    !r.withdrawn &&
                    r.activeProjectIds?.some((id) =>
                      projectId ? id === projectId : ready.has(id),
                    ),
                )
              : []
          if (phase === 'resources' && !active.length) continue
          await wraps
            .rewrapPublished({
              http,
              teamId,
              projectId,
              state,
              team: replay.state,
              device: pass.secrets.device,
              keys: scope.keys,
              teamStates: replay.statesBySeq,
              projectStates: scope.projectStates,
              phase,
              active,
              read: async (id, version) => {
                await this.readResource({ ...pass, missing: [] }, scope, id, version)
              },
            })
            .catch(() => {
              // The next pass retries missing wraps independently of this successful sync.
            })
        }
      }
    }
    // This is evidence from the current response. Never put it in the offline cache.
    const visible = applyLocks(detail, localState)
    visible.summary.membersCurrent = membersRes.ok
    return { detail: visible, behind: pass.behind }
  }

  private async readLocal(
    account: TeamAccountContext,
    teamId: string,
    mode: 'use' | 'saved' | 'sync' = 'use',
  ): Promise<LocalTeam> {
    const local = await this.departures.readLocal(account, teamId, mode)
    if (local.keysUnread) await this.refreshKeyringStatus()
    return local
  }

  /** Saves the team's keys. `unread`: the ones saved before would not open, and are kept aside. */
  private saveSecrets(
    account: TeamAccountContext,
    teamId: string,
    secrets: StoredTeamSecrets,
    unread = false,
  ): Promise<void> {
    const { userDataPath, cipher } = this.options
    const { storageKey, accountId } = account
    return writeTeamSecrets(userDataPath, storageKey, accountId, teamId, cipher, secrets, unread)
  }

  private saveState(
    account: TeamAccountContext,
    teamId: string,
    localState: StoredTeamState,
  ): Promise<void> {
    const { storageKey, accountId } = account
    return writeTeamState(this.options.userDataPath, storageKey, accountId, teamId, localState)
  }

  /** Deletes the team's keys and saved content. After a removal, a notice of it stays. */
  private async wipe(
    { storageKey, accountId }: TeamAccountContext,
    teamId: string,
    removed: boolean,
    stopped?: StoredTeamState,
  ): Promise<StoredTeamState> {
    const { userDataPath, wiped } = this.options
    const notice = removed ? { byName: null, at: this.now(), keysCleared: true } : null
    const state = await wipeTeamSecretsAndCache(
      userDataPath,
      storageKey,
      accountId,
      teamId,
      notice,
      stopped,
    )
    wiped?.(teamId, teamDirPath(userDataPath, storageKey, accountId, teamId))
    return state
  }

  private show(detail: TeamDetailSnapshot): void {
    if (!currentSync()) return
    this.details.set(detail.summary.teamId, detail)
    if (needsRetry(detail.summary)) this.retryLater()
    this.emit()
  }

  private forgetTeam(teamId: string): void {
    this.restoreRetryAt.delete(teamId)
    this.details.delete(teamId)
    this.passed.delete(teamId)
    this.teamInstances.delete(teamId)
    if (this.activeTeamId === teamId) this.activeTeamId = null
  }

  private emptyDetail(
    account: TeamAccountContext,
    teamId: string,
    localState: StoredTeamState,
  ): TeamDetailSnapshot {
    return {
      summary: {
        teamId,
        instanceId: account.instanceId,
        instanceName: account.name,
        instanceOrigin: account.origin,
        company: account.mode === 'self-hosted',
        name: localState.cachedTeamName ?? 'Team',
        myAccountId: account.accountId,
        myRole: 'member',
        recoveryMode: 'members-only',
        companyRecoveryFingerprint: null,
        memberCount: 0,
        projectCount: 0,
        myDeviceId: null,
        myDeviceFingerprint: null,
        myDeviceStatus: 'pending-enroll',
        chainSeq: 0,
        keyEpoch: 0,
        rekeyPending: false,
        rekeyPendingSince: null,
        restoreReplayMode: false,
        lockState: localState.lockState,
        pendingApprovalsCount: 0,
        deviceResetNotices: localState.deviceResetNotices,
        method4Confirmation: localState.method4Confirmation,
        connection: 'online',
        syncedAt: null,
      },
      members: [],
      invites: [],
      devices: [],
      enrollmentRequests: [],
      myPendingEnrollment: null,
      transferAccepts: [],
      rekeyTasks: [],
      projects: [],
      resources: [],
      postRemovalChecklists: localState.postRemovalChecklists,
      companyRecoveryNotice: localState.companyRecoveryNotice,
    }
  }

  private removedDetail(
    account: TeamAccountContext,
    teamId: string,
    localState: StoredTeamState,
  ): TeamDetailSnapshot {
    const detail = this.emptyDetail(account, teamId, localState)
    const removedInfo = localState.removedInfo ?? undefined
    return { ...detail, summary: { ...detail.summary, myDeviceStatus: 'removed', removedInfo } }
  }

  /** The team as last read, in this run or an earlier one. Null when it never was. */
  private lastDetail(
    account: TeamAccountContext,
    teamId: string,
    secrets: StoredTeamSecrets | null,
  ): TeamDetailSnapshot | null {
    const saved = secrets?.offlineCache?.detail ?? null
    const shown = this.details.get(teamId)
    if (!shown || shown.summary.syncedAt === null) return saved
    if (!sameMembership(shown.summary, account)) return saved
    // What was read while the keyring was locked lacks all that the keys open.
    return saved && shown.summary.myDeviceStatus === 'keyring-unavailable' ? saved : shown
  }

  /** This computer's place in the team. */
  private ownDevice({ secrets, keysUnread, localState }: LocalTeam) {
    const own = secrets?.device ?? secrets?.pendingEnrollment
    const myDeviceStatus: TeamSummary['myDeviceStatus'] =
      keysUnread || !this.keyringAvailable
        ? 'keyring-unavailable'
        : localState.method4Confirmation
          ? 'needs-method4-confirm'
          : secrets?.device
            ? 'approved'
            : own
              ? 'waiting-approval'
              : 'pending-enroll'
    return {
      myDeviceId: own?.deviceId ?? null,
      myDeviceFingerprint: own
        ? fingerprint({ sign: fromBase64(own.signB64), kem: fromBase64(own.kemB64) })
        : null,
      myDeviceStatus,
    }
  }

  /** The team as last known, for when the server cannot be asked or its answer not be used. */
  private savedDetail(
    account: TeamAccountContext,
    teamId: string,
    local: LocalTeam,
    connection: TeamConnection,
    deviceNotAllowed = false,
  ): TeamDetailSnapshot {
    const { secrets, localState } = local
    if (localState.removedInfo) return this.removedDetail(account, teamId, localState)
    const cached = localState.pendingLeave
      ? secrets?.offlineCache?.detail
      : this.lastDetail(account, teamId, secrets)
    const last = cached ?? this.emptyDetail(account, teamId, localState)
    const pending = secrets?.pendingEnrollment
    return applyLocks(
      {
        ...last,
        summary: {
          ...last.summary,
          membersCurrent: false,
          ...this.ownDevice(local),
          rekeyPending: Boolean(secrets?.recoveryRekeys) || last.summary.rekeyPending,
          instanceName: account.name,
          method4Confirmation: localState.method4Confirmation,
          connection,
          deviceNotAllowed: deviceNotAllowed || undefined,
        },
        myPendingEnrollment: pending
          ? this.pendingView(account, teamId, pending, last.myPendingEnrollment)
          : null,
        postRemovalChecklists: localState.postRemovalChecklists,
      },
      localState,
    )
  }

  /** This computer's request as saved, with what the server last said of it. */
  private pendingView(
    { accountId }: TeamAccountContext,
    teamId: string,
    pe: StoredPendingEnrollment,
    last?: MyPendingEnrollmentView | null,
  ): MyPendingEnrollmentView {
    const known = last?.requestId === pe.requestId ? last : null
    const locked = lockedChallenge(pe)
    const { lockedCheck } = pe
    // An approval that is there came in time, however late the user confirms the code.
    const mayRunOut = !pe.approvalWaits
    return {
      requestId: pe.requestId,
      deviceId: pe.deviceId,
      fingerprint: fingerprint({ sign: fromBase64(pe.signB64), kem: fromBase64(pe.kemB64) }),
      qrPayload: pe.scanCode ?? null,
      inviteId: pe.inviteId ?? null,
      hasLinkMac: pe.hasLinkMac,
      challenges: locked ? [locked] : (known?.challenges ?? []),
      lockedApproverDeviceId: pe.lockedApproverDeviceId ?? null,
      revealed: pe.revealed,
      safetyCode:
        pe.revealed && lockedCheck && locked
          ? this.applicantCode({ ...lockedCheck, accountId }, teamId, pe, locked.nonceBase64)
          : null,
      codeConfirmed: Boolean(pe.codeConfirmed),
      expired: mayRunOut && (Boolean(known?.expired) || Date.parse(pe.expiresAt) <= this.now()),
      sasTimedOut: mayRunOut && (known?.sasTimedOut ?? false),
      expiresAt: pe.expiresAt,
    }
  }

  /** Reads what a chain has added since `stored`. Nothing is kept before it has been checked. */
  private async pullChain(
    stored: readonly StoredChainCommit[],
    readPage: (fromSeq: number) => Promise<TeamHttpResult<WireChainResponse>>,
  ): Promise<({ ok: true } & PulledChain) | TeamHttpError> {
    const chain = [...stored]
    let conflict = false
    while (true) {
      const res = await readPage(chain.length)
      if (!res.ok) return res
      const before = chain.length
      for (const c of res.data.commits) {
        if (c.seq < chain.length) {
          conflict ||= !sameBase64(chain[c.seq]?.hashB64, c.hash)
          continue
        }
        chain.push({
          seq: c.seq,
          hashB64: c.hash,
          bodyB64: c.body,
          signatureB64: c.signature,
          receiptB64: c.receipt,
        })
      }
      const { head } = res.data
      // Invite pages may carry only the commits, with no separate head.
      const at = head && chain[head.seq]
      conflict ||= !!at && !sameBase64(at.hashB64, head.hash)
      if (conflict || !res.data.hasMore || chain.length === before) {
        return { ok: true, chain, head, conflict }
      }
    }
  }

  /** Checks a team's chain and keeps it. One that fails the check pauses the team instead. */
  private async acceptTeamChain(
    ctx: TeamTransportContext,
    teamId: string,
    localState: StoredTeamState,
    { chain, conflict }: Pick<PulledChain, 'chain' | 'conflict'>,
  ): Promise<VerifiedReplay | null> {
    try {
      if (conflict) throw new ProtocolError('chain_conflict')
      const replay = await this.withReceiptKeys(ctx, () => this.checkTeamChain(ctx, teamId, chain))
      localState.teamChain = chain
      return replay
    } catch (err) {
      if (err instanceof ReceiptKeysUnreadError) throw err
      const reason = err instanceof ProtocolError ? err.code : 'chain_conflict'
      const message = 'Team verification history failed integrity checks.'
      await this.raiseScopeAlarm(ctx, teamId, localState, reason, message)
      return null
    }
  }

  /**
   * Checks a project's chain and keeps it. One that fails the check pauses the project. One that
   * refers to commits not read yet is only behind, and waits for them.
   */
  private async acceptProjectChain(
    pass: Pick<SyncPass, 'ctx' | 'teamId' | 'localState' | 'team' | 'behind'>,
    projectId: string,
    { chain, conflict }: Pick<PulledChain, 'chain' | 'conflict'>,
  ): Promise<ProjectReplay | null> {
    const { ctx, teamId, localState, team } = pass
    try {
      if (conflict) throw new ProtocolError('chain_conflict')
      const replay = await this.withReceiptKeys(ctx, () =>
        this.checkProjectChain(ctx, teamId, projectId, chain, team),
      )
      localState.projectChains[projectId] = chain
      return replay
    } catch (err) {
      if (err instanceof ReceiptKeysUnreadError) throw err
      const reason = err instanceof ProtocolError ? err.code : 'chain_conflict'
      if (reason === 'sync_required') {
        pass.behind = true
        return null
      }
      const message = 'Project verification history failed integrity checks.'
      await this.raiseScopeAlarm(ctx, teamId, localState, reason, message, projectId)
      return null
    }
  }

  /** Opens this device's missing keys of a scope. Returns the epochs whose envelope is damaged. */
  private async readKeys(
    device: StoredTeamDeviceKey,
    chain: { state: State; keyCheckByEpoch: Map<number, Uint8Array> },
    keys: Record<string, string>,
    missing: TeamHttpError[],
    readPage: EnvelopePageReader,
    heldEpochs?: Set<number>,
  ): Promise<number[]> {
    const { envelopes, failed } = await this.fetchAllEnvelopes(readPage)
    if (failed && !isServerRefusal(failed)) missing.push(failed)
    const secret = fromBase64(device.secretB64)
    try {
      // A restored computer can still have keys whose envelopes belong to its previous device.
      return await openEnvelopes(
        uuidToBytes(device.deviceId),
        secret,
        chain,
        envelopes,
        keys,
        failed ? undefined : heldEpochs,
      )
    } finally {
      secret.fill(0)
    }
  }

  /** Re-signs this account's acceptance of a transfer when the team has moved on since. */
  private async resignTransferAccept(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    teamState: State,
    secrets: StoredTeamSecrets,
  ): Promise<void> {
    const pending = secrets.pendingTransferAccept
    if (!secrets.device || pending?.acceptDeviceId !== secrets.device.deviceId) return
    if (!teamState.head || teamState.head[0] === pending.issuedTeamSeq) return
    if (!(Date.parse(pending.expiresAt) > this.now())) return
    const signing = toSigningDevice(secrets.device)
    try {
      const resigned = signTransferAccept({
        instanceId: ctx.instanceUuid,
        teamId,
        newOwnerAccountId: ctx.accountId,
        oldRecoveryDeviceId: pending.oldRecoveryDeviceId,
        newRecoveryKeys: {
          sign: fromBase64(pending.newSignB64),
          kem: fromBase64(pending.newKemB64),
        },
        acceptDevice: signing,
        issuedTeamHead: teamState.head,
      })
      const posted = await http.postTransferAccept(teamId, {
        acceptDeviceId: pending.acceptDeviceId,
        oldRecoveryDeviceId: pending.oldRecoveryDeviceId,
        newSignPk: pending.newSignB64,
        newKemPk: pending.newKemB64,
        issuedTeamHead: { seq: teamState.head[0], hash: toBase64(teamState.head[1]) },
        signature: toBase64(resigned.signature),
      })
      if (!posted.ok) return
      pending.issuedTeamSeq = teamState.head[0]
      pending.issuedTeamHashB64 = toBase64(teamState.head[1])
      await this.saveSecrets(ctx, teamId, secrets)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Notes an owner set by company recovery, and members who had to replace all their devices. */
  private noteTeamEvents(
    localState: StoredTeamState,
    replay: VerifiedReplay,
    names: Map<string, string>,
  ): void {
    const nameOf = (accountId: string) => names.get(accountId) ?? null
    const uuidOf = (hex: string) => bytesToUuid(hexToBytes(hex))
    if (replay.companyTransferNotice) {
      const { fromHex, toHex, seq } = replay.companyTransferNotice
      localState.companyRecoveryNotice = {
        fromOwnerName: nameOf(uuidOf(fromHex)),
        toOwnerName: nameOf(uuidOf(toHex)),
        seq,
      }
    }
    for (const accountId of [...replay.allDevicesResetAccounts].map(uuidOf)) {
      const noted = localState.deviceResetNotices.find((n) => n.accountId === accountId)
      if (noted) {
        noted.displayName = nameOf(accountId) ?? noted.displayName
        continue
      }
      localState.deviceResetNotices.push({
        accountId,
        displayName: nameOf(accountId),
        detectedAt: this.now(),
      })
    }
  }

  /** Whether a check can still be finished. The server's word goes before this computer's clock. */
  private isLive(challenge: { expiresAt: string; expired?: boolean }): boolean {
    return !(challenge.expired ?? Date.parse(challenge.expiresAt) <= this.now())
  }

  /** What the server says of this computer's own request, with the safety code once revealed. */
  private async readOwnRequest(
    pass: SyncPass,
    secrets: StoredTeamSecrets,
    pe: StoredPendingEnrollment,
  ): Promise<MyPendingEnrollmentView> {
    const { ctx, http, teamId, localState, names } = pass
    const res = await http.getDeviceRequest(teamId, pe.requestId)
    if (!res.ok) {
      if (isServerRefusal(res)) return { ...this.pendingView(ctx, teamId, pe), expired: true }
      pass.missing.push(res)
      return this.pendingView(ctx, teamId, pe, pass.last?.myPendingEnrollment)
    }
    const { status, revealedNonce } = res.data
    const challenges = safetyChecks(pe, res.data.challenges)
    // Approved after this pass read the chain. If the next one does not show it either, it is over.
    if (status === 'approved') pass.behind = true
    const expired = status !== 'pending'
    const live = challenges.filter((c) => this.isLive(c))
    const locked = live.find((c) => c.approverDeviceId === pe.lockedApproverDeviceId)

    // The answer to an earlier reveal may have been lost: the server then holds this very nonce.
    if (pe.lockedApproverDeviceId && !pe.revealed && sameBase64(revealedNonce, pe.deviceNonceB64)) {
      pe.revealed = true
      await this.saveSecrets(ctx, teamId, secrets)
    }

    let code: string | null = null
    if (!expired && pe.revealed && locked) {
      try {
        code = this.applicantCode(ctx, teamId, pe, locked.nonce)
      } catch {
        await this.raiseScopeAlarm(
          ctx,
          teamId,
          localState,
          'invalid_signature',
          'Server safety code challenge changed after locking.',
          undefined,
          pass.team.state.head,
        )
      }
    }
    const view = this.pendingView(ctx, teamId, pe)
    return {
      ...view,
      challenges: live.map((c) => {
        const pinned = c.approverDeviceId === pe.lockedApproverDeviceId
        if (pinned && view.challenges[0]) return view.challenges[0]
        // Older requests kept the keys before they also kept the rest of the check.
        const sign = pinned ? pe.lockedApproverSignB64 : c.signPk
        const kem = pinned ? pe.lockedApproverKemB64 : c.kemPk
        return {
          approverAccountId: c.approverAccountId,
          approverName: names.get(c.approverAccountId) ?? nameIn(c.approverDisplayName),
          approverDeviceId: c.approverDeviceId,
          approverFingerprint:
            sign && kem ? fingerprint({ sign: fromBase64(sign), kem: fromBase64(kem) }) : '',
          nonceBase64: c.nonce,
          expiresAt: c.expiresAt,
        }
      }),
      safetyCode: code,
      expired,
      // Each device can check a request only once, so nobody can start over on this one.
      sasTimedOut:
        !expired &&
        (pe.lockedApproverDeviceId ? !locked : challenges.length > 0 && live.length === 0),
    }
  }

  /** The code to compare with the locked approver. Throws when the server's nonce is another. */
  private applicantCode(
    { instanceUuid, accountId }: Pick<TeamTransportContext, 'instanceUuid' | 'accountId'>,
    teamId: string,
    pe: StoredPendingEnrollment,
    serverNonce: string,
  ): string {
    const nonce = fromBase64(pe.deviceNonceB64)
    return safetyCode(
      {
        instance: uuidToBytes(instanceUuid),
        team: uuidToBytes(teamId),
        account: uuidToBytes(accountId),
        sign: fromBase64(pe.signB64),
        kem: fromBase64(pe.kemB64),
        kind: pe.kind,
        request: uuidToBytes(pe.requestId),
        commitment: nonceCommit(nonce),
      },
      nonce,
      { sign: fromBase64(pe.lockedApproverSignB64!), kem: fromBase64(pe.lockedApproverKemB64!) },
      fromBase64(pe.lockedApproverNonceB64!),
      fromBase64(serverNonce),
    )
  }

  /** The requests waiting for an approval. Malformed or wrongly signed ones are left out. */
  private async readRequests(
    pass: SyncPass,
    secrets: StoredTeamSecrets | null,
    rows: readonly WireDeviceRequest[],
    invites: readonly WireInviteRecord[],
  ): Promise<TeamEnrollmentRequestView[]> {
    const { ctx, teamId, names } = pass
    const teamDevices = [...pass.team.state.devices.values()]
    const views: TeamEnrollmentRequestView[] = []
    for (const row of rows) {
      let request: ReturnType<typeof readEnrollment>
      try {
        request = readEnrollment(ctx, teamId, row)
      } catch {
        continue
      }
      const invite = row.inviteId ? secrets?.inviteSecrets[row.inviteId] : undefined
      let linkMacVerified = false
      if (row.inviteId && invite && request.mac) {
        try {
          const target = uuidToBytes(invite.targetAccountId)
          verifyInvite(request, uuidToBytes(row.inviteId), target, fromBase64(invite.secretVB64))
          linkMacVerified = true
        } catch {
          linkMacVerified = false
        }
      }
      const check = await this.readOwnCheck(pass, secrets, row)
      const account = bytesToHex(request.account)
      const theirs = teamDevices.filter((d) => d.kind <= 2 && d.account === account)
      views.push({
        requestId: row.requestId,
        accountId: row.accountId,
        accountName: names.get(row.accountId) ?? nameIn(row.displayName),
        deviceId: row.deviceId,
        kind: request.kind === 2 ? 'phone' : 'computer',
        fingerprint: fingerprint({ sign: request.sign, kem: request.kem }),
        inviteId: row.inviteId ?? null,
        hasLinkMac: Boolean(request.mac),
        linkMacVerified,
        isOwnDevice: row.accountId === ctx.accountId,
        projectId:
          row.accountId === ctx.accountId ? null : inviteOf(secrets, invites, row).projectId,
        isAllDevicesLostReset: theirs.length > 0 && theirs.every((d) => d.revoked),
        ...check,
        expiresAt: row.expiresAt,
      })
    }
    return views
  }

  /** Where the safety code check stands that this device started on a request, if it did. */
  private async readOwnCheck(
    pass: SyncPass,
    secrets: StoredTeamSecrets | null,
    row: WireDeviceRequest,
  ): Promise<
    Pick<TeamEnrollmentRequestView, 'approverChallengeSent' | 'checkTimedOut' | 'revealed'>
  > {
    const { ctx, http, teamId, localState } = pass
    const own = secrets?.device
    const check = secrets?.approverChallenges[row.requestId]
    const none = {
      approverChallengeSent: false,
      checkTimedOut: false,
      revealed: Boolean(row.revealedNonce),
    }
    if (!own || !check) return none
    const res = await http.getDeviceRequest(teamId, row.requestId)
    if (!res.ok) {
      if (!isServerRefusal(res)) pass.missing.push(res)
      const before = pass.last?.enrollmentRequests.find((r) => r.requestId === row.requestId)
      return {
        ...none,
        approverChallengeSent: true,
        checkTimedOut: before?.checkTimedOut ?? false,
      }
    }
    const mine = res.data.challenges.find((c) => c.approverDeviceId === own.deviceId)
    const checkTimedOut = mine ? !this.isLive(mine) : this.now() - check.createdAt > CHECK_MS
    const { revealedNonce } = res.data
    if (revealedNonce) {
      try {
        const nonce = fromBase64(revealedNonce)
        if (!equalBytes(nonceCommit(nonce), fromBase64(check.nonceCommitB64))) {
          throw new ProtocolError('invalid_signature')
        }
      } catch {
        await this.raiseScopeAlarm(
          ctx,
          teamId,
          localState,
          'invalid_signature',
          'The safety code nonces do not match what this device recorded.',
        )
      }
    }
    return {
      approverChallengeSent: Boolean(mine) || checkTimedOut,
      checkTimedOut,
      revealed: Boolean(revealedNonce),
    }
  }

  private peopleOf(
    pass: SyncPass,
    rows: WireMemberRecord[] | null,
    projects: TeamProjectSummary[],
  ): Pick<TeamDetailSnapshot, 'members' | 'devices'> {
    const { names, last } = pass
    const { state } = pass.team
    const nameOf = (accountId: string) => names.get(accountId) ?? null
    const uuidOf = (hex: string) => bytesToUuid(hexToBytes(hex))
    const deviceRows = [...state.devices.entries()]
    const memberIds = new Set([
      ...[...state.members.keys()].map(uuidOf),
      ...(rows ?? last?.members ?? []).map((m) => m.accountId),
    ])
    const members = [...memberIds].map((accountId): TeamMemberRecord => {
      const hex = bytesToHex(uuidToBytes(accountId))
      const onChain = state.members.get(hex)
      const row = rows?.find((m) => m.accountId === accountId)
      const before = rows ? undefined : last?.members.find((m) => m.accountId === accountId)
      const deviceCount = deviceRows.filter(
        ([, d]) => !d.revoked && d.kind <= 2 && d.account === hex,
      ).length
      const accountStatus = (row ?? before)?.accountStatus
      const suspended = (row ?? before)?.status === 'suspended'
      const pending = row?.status === 'pending' || before?.status === 'pending-confirm'
      return {
        accountId,
        displayName: nameOf(accountId),
        ...(accountStatus && { accountStatus }),
        ...(before?.restorePending && { restorePending: true as const }),
        role:
          state.owner === hex
            ? 'owner'
            : onChain
              ? onChain.role === 1
                ? 'admin'
                : 'member'
              : ((row ?? before)?.role ?? 'member'),
        status: suspended
          ? 'suspended'
          : pending
            ? 'pending-confirm'
            : onChain && deviceCount > 0
              ? 'active'
              : 'waiting-key',
        deviceCount,
        projectIds: projects
          .filter((p) => p.members.some((m) => m.accountId === accountId))
          .map((p) => p.projectId),
        joinedAt: row?.joinedAt ? Date.parse(row.joinedAt) : (before?.joinedAt ?? null),
      }
    })
    const devices = deviceRows.map(([hex, d]): TeamDeviceRecord => {
      const accountId = d.account ? uuidOf(d.account) : null
      return {
        deviceId: uuidOf(hex),
        accountId,
        ownerName: accountId ? nameOf(accountId) : null,
        kind: deviceKindLabel(d.kind),
        fingerprint: fingerprint({ sign: d.sign, kem: d.kem }),
        addedSeq: d.added,
        revoked: d.revoked,
        isCurrentDevice: false,
      }
    })
    return { members, devices }
  }

  /** The open invites. Directed links hold a secret that only this computer has. */
  private invitesOf(
    ctx: TeamTransportContext,
    teamId: string,
    secrets: StoredTeamSecrets | null,
    rows: WireInviteRecord[],
    names: Map<string, string>,
    projectNames: Map<string, string | null>,
  ): TeamInviteRecord[] {
    return rows.map((row) => {
      const local = secrets?.inviteSecrets[row.id]
      const claimedBy = row.claimedBy ?? null
      const target = row.accountId ?? claimedBy
      const token = local?.fourPartCode.split('.')[0]
      return {
        inviteId: row.id,
        teamId,
        inviterId: row.inviterId ?? null,
        targetAccountId: row.accountId ?? null,
        targetLabel: target ? (names.get(target) ?? nameIn(row.claimantDisplayName)) : null,
        claimedBy,
        projectId: row.projectId ?? null,
        projectName: row.projectId ? (projectNames.get(row.projectId) ?? null) : null,
        status: claimedBy ? 'pending' : 'open',
        webLink:
          this.recentInviteLinks.get(row.id) ?? (token ? `${ctx.origin}/team/invite#${token}` : ''),
        nativeLink: local?.nativeLink ?? null,
        fourPartCode: local?.fourPartCode ?? null,
        expiresAt: row.expiresAt,
        createdAt: local ? new Date(local.createdAt).toISOString() : '',
      }
    })
  }

  private transferAcceptsOf(
    ctx: TeamTransportContext,
    state: State,
    rows: WireTransferAccept[],
    names: Map<string, string>,
  ): TeamPendingTransferAcceptView[] {
    return rows.map((a) => {
      const device = state.devices.get(bytesToHex(uuidToBytes(a.acceptDeviceId)))
      return {
        accountId: a.accountId,
        accountName: names.get(a.accountId) ?? null,
        acceptDeviceId: a.acceptDeviceId,
        acceptDeviceFingerprint: device
          ? fingerprint({ sign: device.sign, kem: device.kem })
          : null,
        oldRecoveryDeviceId: a.oldRecoveryDeviceId,
        newRecoveryFingerprint: fingerprint({
          sign: fromBase64(a.newSignPk),
          kem: fromBase64(a.newKemPk),
        }),
        issuedTeamSeq: a.issuedTeamHead.seq,
        issuedTeamHeadStale: a.issuedTeamHead.seq !== state.head?.[0],
        expiresAt: a.expiresAt,
        isMyAcceptance: a.accountId === ctx.accountId,
      }
    })
  }

  /** Reads what the whole team shares. False when it is not known what the team has withdrawn. */
  private async readTeamContent(pass: SyncPass): Promise<boolean> {
    const { http, teamId, localState, team, lists, secrets } = pass
    if (!secrets) return false
    await this.dropAccepted(pass)
    const scope: ContentScope = {
      ...recordsOf(team, localState),
      wraps: new PublishedWraps(),
      publications: team.publicationsByVersion,
      keys: secrets.teamKeys,
      readChain: () => http.getTeamChain(teamId, localState.teamChain.length),
    }
    pass.teamScope = scope
    pass.scopes.push(scope)
    const read = await this.readPublished(pass, scope, 5, teamId, withdrawalsIn)
    const current = keepList(
      lists.withdrawals,
      'team',
      withKnown(read, scope, lists.withdrawals.team, teamId),
    )
    scope.listsVerified = current && (!read || !!read.value)
    const kept = pass.last?.resources.filter((r) => r.scope === 'team') ?? []
    pass.resources.push(...(await this.readResources(pass, scope, kept)))
    return current
  }

  /** Goes on with no older version once the server has a newer one again. */
  private async dropAccepted({ http, teamId, localState }: SyncPass, projectId?: string) {
    const { acceptedVersions } = localState
    for (const [name, choice] of Object.entries(acceptedVersions ?? {})) {
      if (!choice) {
        delete acceptedVersions![name]
        continue
      }
      const { found } = choice
      const [scope, type, id] = name.split(':') as [string, string, string]
      if (scope !== (projectId ?? 'team') || type === '3') continue
      const kind = Number(type) as 1 | 2 | 4 | 5
      const newest = await this.newestVersion(http, teamId, projectId, kind, id)
      if (newest !== null && newest > found) delete acceptedVersions![name]
    }
  }

  /** Pauses a team or project of which the server has only older content, with all of it named. */
  private async pauseRolledBack(pass: SyncPass, state: State, projectId?: string): Promise<void> {
    const items = pass.rolledBack.filter((item) => item.projectId === (projectId ?? null))
    if (!items.some(pausesFor) || isLocked(pass.localState, projectId, pass.checking)) return
    await this.raiseScopeAlarm(
      pass.ctx,
      pass.teamId,
      pass.localState,
      'content_rolled_back',
      'The server has older versions than were published or seen here.',
      projectId,
      state.head,
      items,
    )
  }

  /**
   * Reads the versions of a published record that are in force, oldest first, and checks each
   * against the entry that published it. A version the server does not have, or one that fails its
   * check, pauses the scope. One that did not come, or whose key is not here yet, is only unread.
   * So is one that the server went back from, which is noted for a pause of its own.
   */
  private async readPublished<T>(
    pass: SyncPass,
    scope: ContentScope,
    type: 1 | 2 | 4 | 5,
    objectId: string,
    read: (contents: Contents) => T,
  ): Promise<Published<T> | null> {
    const { ctx, http, teamId, localState } = pass
    const { projectId } = scope
    const published = publishedAt(scope, type, objectId)
    if (!published) return null
    const { key, newest, latest, inForce, source } = published
    const unread: Published<T> = { source, latest }
    if (isLocked(localState, projectId, pass.checking)) return unread
    const alarm = async (reason: string, message: string) => {
      const { head } = scope.state
      await this.raiseScopeAlarm(ctx, teamId, localState, reason, message, projectId, head)
      return unread
    }
    const contents: Contents = []
    let complete = true
    let before: VersionPoint | null = null
    const versions = latest ? requiredVersions(inForce, latest).sort((a, b) => a - b) : []
    for (const version of versions) {
      const res = await this.fetchControlObjectVersion(
        http,
        teamId,
        projectId,
        type,
        objectId,
        version,
        latest,
      )
      if (!res.ok) {
        // Someone who has just lost access is told "not found" too, and then for the chain as well.
        if (isConfirmedServerNotFound(res) && (await scope.readChain()).ok) {
          // Asked once more, since a cache on the way can answer with an old version once.
          const found = await this.newestVersion(http, teamId, projectId, type, objectId)
          if (found !== null && found >= latest) {
            return alarm('invalid_object', 'A published record is missing from the server.')
          }
          if (found !== null) {
            pass.rolledBack.push({
              kind: RECORD_KINDS[type - 1]!,
              id: objectId,
              projectId: projectId ?? null,
              known: newest.version,
              found,
            })
            return unread
          }
        }
        pass.missing.push(res)
        return unread
      }
      const publication =
        scope.publications.get(key)?.get(version) ??
        (version === newest.version ? newest : undefined)
      if (!publication) return alarm('invalid_object', 'A record in force was never published.')
      const object = this.verifyAndDecryptObject(
        pass.team.statesBySeq,
        scope.projectStates,
        res.data,
        scope.keys,
        localState,
        projectId,
        publication,
        version === latest,
      )
      if (!object.ok && object.reason === 'invalid') {
        return alarm('invalid_object', 'A published record failed verification.')
      }
      if (object.ok) scope.wraps.add(object.verified, res.data)
      if (object.versionPoint) {
        try {
          if (before) checkVersion(before, object.versionPoint)
        } catch {
          return alarm('chain_conflict', 'A published record refers to an older chain head.')
        }
        before = object.versionPoint
      }
      if (!inForce.includes(version)) continue
      if (object.ok) contents.push({ version, plain: object.plain })
      else complete = false
    }
    if (!complete) return unread
    try {
      return { ...unread, value: read(contents) }
    } catch {
      return alarm('invalid_object', 'A published record could not be decoded.')
    }
  }

  /** The latest version of each resource in a scope. What did not come is the copy last read. */
  private async readResources(
    pass: SyncPass,
    scope: ContentScope,
    kept: DecryptedResourceVersion[],
  ): Promise<DecryptedResourceVersion[]> {
    const { http, teamId, localState } = pass
    const { projectId } = scope
    if (isLocked(localState, projectId, pass.checking)) return kept
    // A list can carry earlier stops. Use the first publication since our last verified list.
    const from = projectId ?? 'team'
    const saved = pass.secrets?.offlineCache?.withdrawals?.[from]
    const first = Number(saved?.source.split(':')[0] ?? 0) + 1
    const key = objectKey(5, uuidToBytes(projectId ?? teamId))
    const stop = scope.accepted.has(key) ? undefined : scope.publications.get(key)?.get(first)
    if (stop) pass.withdrawalHeads.set(from, stop.previous[0])
    const res = projectId
      ? await http.listProjectResources(teamId, projectId)
      : await http.listTeamResources(teamId)
    const rows = itemsOf(res, (data) => data.resources, pass.missing)
    if (!rows) return kept
    // Nothing deletes a resource, so one that was seen here and is not listed went with a restore.
    const listed = new Set(res.ok ? rows.map(({ id }) => recordName(projectId, 3, id)) : [])
    for (const [name, { version }] of res.ok ? Object.entries(localState.highestVersions) : []) {
      if (!name.startsWith(recordName(projectId, 3, '')) || listed.has(name)) continue
      const id = name.slice(name.lastIndexOf(':') + 1)
      const item = { kind: 'resource', id, projectId: projectId ?? null } as const
      pass.rolledBack.push({ ...item, known: version, found: 0 })
    }
    const out: DecryptedResourceVersion[] = []
    for (const { id } of rows) {
      const read = await this.readResource(pass, scope, id)
      if (isLocked(localState, projectId, pass.checking)) return kept
      const copy = read ?? kept.find((r) => r.resourceId === id)
      if (copy) out.push(copy)
    }
    return out
  }

  /** Reads one resource, its latest version unless one is named. Null when it cannot be opened. */
  private async readResource(
    pass: SyncPass,
    scope: ContentScope,
    resourceId: string,
    version?: number,
  ): Promise<DecryptedResourceVersion | null> {
    const { ctx, http, teamId, localState } = pass
    const { projectId } = scope
    const read = async () => {
      const res = projectId
        ? await http.getProjectResourceVersion(teamId, projectId, resourceId, version)
        : await http.getTeamResourceVersion(teamId, resourceId, version)
      if (!res.ok) {
        pass.missing.push(res)
        return null
      }
      return this.tryDecryptResourceVersion(
        pass,
        scope,
        resourceId,
        res.data,
        scope.keys,
        projectId ? 'project' : 'team',
        projectId ?? null,
        version === undefined,
      )
    }
    // A cache on the way can answer with an old version once. A server that keeps doing so has
    // gone back.
    let resource = await read()
    if (resource && 'seen' in resource) resource = await read()
    if (!resource || !('seen' in resource)) return resource
    const { seen: known, found } = resource
    if (found < known) {
      const item = { kind: 'resource', id: resourceId, projectId: projectId ?? null } as const
      pass.rolledBack.push({ ...item, known, found })
      return null
    }
    await this.raiseScopeAlarm(
      ctx,
      teamId,
      localState,
      'chain_conflict',
      'A version of a resource refers to an older chain head than the one seen before.',
      projectId,
      scope.state.head,
    )
    return null
  }

  /** A project as it was last read, for one that cannot be read now. */
  private projectAsBefore(
    pass: SyncPass,
    { id, code }: { id: string; code: string },
    localBinding: LocalRepoBindingRecord | null,
  ): TeamProjectSummary {
    const { last, teamId } = pass
    pass.resources.push(...(last?.resources.filter((r) => r.projectId === id) ?? []))
    addActive(pass, id)
    const before = last?.projects.find((p) => p.projectId === id) ?? unreadProject(teamId, id)
    return { ...before, code, localBinding, writesPaused: true }
  }

  /** Brings one project up to date. One that cannot be read just now stays as last known. */
  private async syncProject(
    pass: SyncPass,
    row: { id: string; code: string },
    localBinding: LocalRepoBindingRecord | null,
  ): Promise<TeamProjectSummary> {
    const { ctx, http, teamId, localState, team, names, secrets, lists } = pass
    const projectId = row.id
    const before = pass.last?.projects.find((p) => p.projectId === projectId)
    const kept = pass.last?.resources.filter((r) => r.projectId === projectId) ?? []
    const asBefore = () => {
      if (secrets?.recoveryRekeys?.some((t) => t.projectId === projectId)) {
        pass.recoveryPending = true
      }
      return this.projectAsBefore(pass, row, localBinding)
    }
    const pull = (stored: readonly StoredChainCommit[]) =>
      this.pullChain(stored, (seq) => http.getProjectChain(teamId, projectId, seq))

    const pulled = await pull(localState.projectChains[projectId] ?? [])
    if (!pulled.ok) {
      pass.missing.push(pulled)
      return asBefore()
    }
    let project = await this.acceptProjectChain(pass, projectId, pulled)
    if (!project) return asBefore()
    const ended = endsAt(pulled.chain, pulled.head)
    pass.cutShort ||= !ended
    if ([localState.lockState, lockOf(localState, projectId)].some((l) => pass.checking.has(l))) {
      pass.whole &&= ended
    }
    if (
      pass.recheck?.projectId === projectId &&
      localState.projectLockStates[projectId]?.level === 'locked'
    ) {
      delete localState.projectLockStates[projectId]
    }

    let tasks = pass.tasks?.filter((t) => t.projectId === projectId)
    const device = isLocked(localState, projectId, pass.checking) ? null : secrets?.device
    const teamRolledBack = pass.rolledBack.some((item) => !item.projectId && pausesFor(item))
    const maySign = !isLocked(localState, projectId) && !pass.restoring && !teamRolledBack
    const teamReady =
      !secrets?.recoveryRekeys ||
      (pass.whole && !pass.cutShort && !pass.tasks?.some((t) => !t.projectId))
    if (secrets && device && tasks?.length && maySign && teamReady && !project.state.recovering) {
      const rotated = await this.processProjectRekeyTasks(
        ctx,
        http,
        teamId,
        projectId,
        team.state,
        project.state,
        secrets,
        tasks,
      )
      if (rotated) {
        const more = await pull(pulled.chain)
        if (more.ok) {
          project = await this.acceptProjectChain(pass, projectId, more)
          if (!project) return asBefore()
        } else {
          pass.missing.push(more)
        }
        if (more.ok && endsAt(more.chain, more.head)) {
          const left = await http.getRekeyTasks(teamId)
          if (left.ok) {
            tasks = left.data.tasks.filter((t) => t.projectId === projectId)
            if (secrets.recoveryRekeys) {
              pass.tasks = left.data.tasks
              // A new task may concern a project we already checked this time.
              if (rememberRemovals(secrets.recoveryRekeys, pass.tasks)) {
                pass.recoveryPending = true
                await this.saveSecrets(ctx, teamId, secrets)
              }
            }
          } else pass.missing.push(left)
        }
      }
    }

    if (secrets?.device && secrets.recoveryRekeys) {
      const own = team.state.devices.get(bytesToHex(uuidToBytes(secrets.device.deviceId)))
      if (
        !own ||
        removalStillPending(project.state, secrets.recoveryRekeys, own.added, projectId)
      ) {
        pass.recoveryPending = true
      }
    }
    let name = before?.name ?? null
    let description = before?.description ?? null
    let repo = before?.repo ?? null
    if (secrets && device) {
      const keys = (secrets.projectKeys[projectId] ??= {})
      const heldEpochs = new Set<number>()
      await this.readKeys(
        device,
        project,
        keys,
        pass.missing,
        (fromEpoch) => http.getProjectEnvelopes(teamId, projectId, device.deviceId, fromEpoch),
        heldEpochs,
      )
      await this.dropAccepted(pass, projectId)
      const { effective: counted } = project
      const scope: ContentScope = {
        ...recordsOf(project, localState, { team, effective: counted }),
        heldEpochs,
        wraps: new PublishedWraps(),
        projectId,
        projectStates: project.statesBySeq,
        publications: project.publicationsByVersion,
        keys,
        readChain: () =>
          http.getProjectChain(teamId, projectId, localState.projectChains[projectId]!.length),
      }
      if (!counted?.pauseWrites && !tasks?.length) pass.scopes.push(scope)
      const about = await this.readPublished(
        pass,
        scope,
        1,
        projectId,
        newest(decodeProjectMetadata),
      )
      if (about?.value) {
        name = about.value.name
        description = about.value.description ?? null
      }
      const repoRecord = [...project.state.publications.values()].find((p) => p.type === 2)
      if (repoRecord) {
        const repoId = bytesToUuid(repoRecord.id)
        const at = await this.readPublished(pass, scope, 2, repoId, newest(decodeRepoLocator))
        if (at?.value) repo = { ...at.value, repoId, marked: at.value.version !== at.latest }
        else if (at?.value === null) repo = null
      } else {
        repo = null
      }

      const table = await this.readPublished(pass, scope, 4, projectId, activationsIn)
      const olderTable = scope.accepted.has(objectKey(4, uuidToBytes(projectId)))
      const prior = lists.activations[projectId]
      if (olderTable && prior && table?.value) {
        // Accepting an earlier version of an active skill is different from turning a disabled
        // skill back on. Carry this choice through rereads until a new table is published.
        const enabled = new Set(prior.entries.map((e) => e.scope + ':' + e.resourceId))
        table.value = table.value.filter((e) => enabled.has(e.scope + ':' + e.resourceId))
      }
      if (!table || (table.value && !olderTable)) pass.currentTables++
      const tableRead = keepList(lists.activations, projectId, table)
      const withdrawals = await this.readPublished(pass, scope, 5, projectId, withdrawalsIn)
      const withdrawalsRead = keepList(
        lists.withdrawals,
        projectId,
        withKnown(withdrawals, scope, lists.withdrawals[projectId], projectId),
      )
      scope.listsVerified =
        tableRead &&
        withdrawalsRead &&
        (!table || !!table.value) &&
        (!withdrawals || !!withdrawals.value)
      if (tableRead && withdrawalsRead) addActive(pass, projectId)

      pass.resources.push(...(await this.readResources(pass, scope, kept)))
      // Keep older active bodies available, but never request a lost version just because
      // the pre-restore table is still cached while the accepted one cannot be opened.
      const activeTable = tableRead ? lists.activations[projectId] : undefined
      for (const entry of activeTable?.entries ?? []) {
        const same = (r: DecryptedResourceVersion) =>
          resourceKey(r) === resourceKey(entry) && r.digestHex === entry.digestHex
        const from = entry.scope === 'team' ? pass.teamScope : scope
        if (!from || pass.resources.some(same)) continue
        const copy =
          pass.last?.resources.find(same) ??
          (await this.readResource(pass, from, entry.resourceId, entry.version))
        if (copy && same(copy)) pass.resources.push(copy)
      }
    } else {
      pass.resources.push(...kept)
    }
    await this.pauseRolledBack(pass, project.state, projectId)
    if (lockOf(localState, projectId).reasonCode === 'content_rolled_back') {
      // What is gone from the server stays to read, and to name, until the user has decided.
      const read = new Set(pass.resources.map((r) => r.resourceId))
      pass.resources.push(...kept.filter((r) => !read.has(r.resourceId)))
    }
    if (hasPassedAgain(pass, projectId)) delete localState.projectLockStates[projectId]

    const { state, effective: inForce } = project
    const memberHexes = [...state.members.keys()].filter((hex) => active(state, team.state, hex))
    const leads = memberHexes.filter((hex) => lead(state, team.state, hex))
    const roleOf = (hex: string): ProjectRole =>
      state.members.get(hex)?.role === 1 ? 'lead' : 'member'
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    const kind4 = [...state.devices.values()].find((d) => d.kind === 4 && !d.revoked)
    const custodianId = kind4?.account ? bytesToUuid(hexToBytes(kind4.account)) : null
    const rekeyPending = tasks ? tasks.length > 0 : (before?.rekeyPending ?? false)
    return {
      projectId,
      teamId,
      code: row.code,
      name,
      description,
      myRole: memberHexes.includes(myAccountHex) ? roleOf(myAccountHex) : null,
      leadCount: leads.length,
      memberCount: memberHexes.length,
      leaderless: memberHexes.length > 0 && leads.length === 0,
      empty: memberHexes.length === 0,
      members: memberHexes.map((hex) => {
        const accountId = bytesToUuid(hexToBytes(hex))
        return {
          accountId,
          displayName: names.get(accountId) ?? null,
          role: roleOf(hex),
          unconfirmed: inForce?.unconfirmed.has(hex) ?? false,
          blocked: inForce?.blocked.has(hex) ?? false,
        }
      }),
      hasProjectRecovery: Boolean(kind4),
      projectRecoveryCustodianId: custodianId,
      projectRecoveryCustodianName: custodianId ? (names.get(custodianId) ?? null) : null,
      chainSeq: state.head?.[0] ?? 0,
      keyEpoch: state.epoch,
      rekeyPending,
      recovering: state.recovering,
      writesPaused: Boolean(inForce?.pauseWrites) || rekeyPending || state.recovering,
      markedPublicationsCount: inForce?.marked.size ?? 0,
      repo,
      localBinding,
      activeResourcesCount: secrets
        ? (pass.activeIn.get(projectId)?.size ?? 0)
        : (before?.activeResourcesCount ?? 0),
      lockState: { level: 'none' },
    }
  }

  /**
   * Executes pending shrink-only `team_rekey` tasks automatically after strict safety checks.
   * Refuses and raises a security alarm if any task attempts to remove the owner, revoke an owner
   * device, revoke a recovery identity, or perform an unauthorized action.
   */
  private async processTeamRekeyTasks(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    teamState: State,
    secrets: StoredTeamSecrets,
    localState: StoredTeamState,
    tasks: readonly WireRekeyTask[],
  ): Promise<boolean> {
    if (!secrets.device) return false
    const teamTasks = tasks.filter((t) => !t.projectId)
    if (teamTasks.length === 0) return false

    const ownerUuid = bytesToUuid(hexToBytes(teamState.owner))
    for (const task of teamTasks) {
      if (
        (task.reason === 'member_removed' ||
          task.reason === 'member_suspended' ||
          task.reason === 'account_disabled' ||
          task.reason === 'account_erased') &&
        task.targetAccountId === ownerUuid
      ) {
        await this.raiseScopeAlarm(
          ctx,
          teamId,
          localState,
          'commit_forbidden',
          'Refused unsafe key update targeting the team owner.',
          undefined,
          teamState.head,
        )
        return false
      }
      if (task.reason === 'device_revoked' && task.targetDeviceId) {
        const dev = teamState.devices.get(bytesToHex(uuidToBytes(task.targetDeviceId)))
        if (dev && (dev.kind >= 3 || dev.account === teamState.owner)) {
          await this.raiseScopeAlarm(
            ctx,
            teamId,
            localState,
            'commit_forbidden',
            'Refused unsafe key update targeting a protected device.',
            undefined,
            teamState.head,
          )
          return false
        }
      }
    }

    if (this.rekeyJitterMs > 0) {
      const jitter = Math.floor(Math.random() * this.rekeyJitterMs)
      await sleep(jitter)
    }

    const signing = toSigningDevice(secrets.device)
    try {
      const first = teamTasks[0]!
      const anchors = (first.projectAnchors ?? []).map((a) => ({
        projectId: a.projectId,
        head: [a.seq, fromBase64(a.hash)] as Head,
      }))

      let built: BuiltRotatedCommitResult
      if (
        (first.reason === 'member_removed' ||
          first.reason === 'member_suspended' ||
          first.reason === 'account_disabled' ||
          first.reason === 'account_erased') &&
        first.targetAccountId
      ) {
        const reasonMap = {
          member_removed: 'removed',
          member_suspended: 'suspended',
          account_disabled: 'disabled',
          account_erased: 'erased',
        } as const
        built = await buildTeamRemoveMemberCommit({
          state: teamState,
          signer: signing,
          accountId: first.targetAccountId,
          reason: reasonMap[first.reason],
          eventIds: [first.id],
          anchors,
        })
      } else if (first.reason === 'device_revoked' && first.targetDeviceId) {
        built = await buildTeamRevokeDeviceCommit({
          state: teamState,
          signer: signing,
          deviceId: first.targetDeviceId,
          reason: 1,
          eventIds: [first.id],
          anchors,
        })
      } else if (first.reason === 'wrap_limit' || first.reason === 'restore') {
        built = await buildPureRotationCommit({
          state: teamState,
          signer: signing,
          eventIds: [first.id],
        })
      } else return false

      const res = await http.appendTeamChain(teamId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return false
      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await this.saveSecrets(ctx, teamId, secrets)
      return true
    } catch {
      // Conflicts or transient errors will retry on next sync.
      return false
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /**
   * Executes pending project-scoped `team_rekey` tasks automatically:
   * removes departed/revoked project members (`op 23`), revokes orphaned kind-4 custodian (`op 25`),
   * and rotates PK (`op 27`) carrying field 10 (`eventIds`).
   */
  private async processProjectRekeyTasks(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    projectId: string,
    teamState: State,
    projState: State,
    secrets: StoredTeamSecrets,
    tasks: readonly WireRekeyTask[],
  ): Promise<boolean> {
    if (!secrets.device || projState.recovering) return false
    const projTasks = tasks.filter((t) => t.projectId === projectId)
    if (projTasks.length === 0) return false
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    if (!active(projState, teamState, myAccountHex)) return false

    const removals: Array<{
      accountId: string
      reason: 'lead-revoked' | 'team-removed' | 'disabled' | 'erased'
    }> = []
    const eventIds: string[] = []
    for (const task of projTasks) {
      // A commit holds 64 steps, and revoking the recovery device and rotating take two of them.
      if (eventIds.length >= 62) break
      if (
        task.reason === 'project_member_removed' ||
        task.reason === 'member_removed' ||
        task.reason === 'member_suspended' ||
        task.reason === 'account_disabled' ||
        task.reason === 'account_erased'
      ) {
        if (!task.targetAccountId) continue
        const targetHex = bytesToHex(uuidToBytes(task.targetAccountId))
        if (targetHex === myAccountHex) continue
        const mapped =
          task.reason === 'project_member_removed'
            ? 'lead-revoked'
            : task.reason === 'account_disabled'
              ? 'disabled'
              : task.reason === 'account_erased'
                ? 'erased'
                : 'team-removed'
        if (projState.members.has(targetHex)) {
          removals.push({ accountId: task.targetAccountId, reason: mapped })
        }
        eventIds.push(task.id)
      } else if (
        task.reason === 'device_revoked' ||
        task.reason === 'company_key_rotated' ||
        task.reason === 'wrap_limit' ||
        task.reason === 'restore'
      ) {
        eventIds.push(task.id)
      }
    }
    if (eventIds.length === 0) return false

    if (this.rekeyJitterMs > 0) {
      const jitter = Math.floor(Math.random() * this.rekeyJitterMs)
      await sleep(jitter)
    }

    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildProjectAutoRekeyCommit({
        projectState: projState,
        teamState,
        signer: signing,
        removals,
        eventIds,
      })
      const res = await http.appendProjectChain(teamId, projectId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return false
      secrets.projectKeys[projectId] = {
        ...(secrets.projectKeys[projectId] ?? {}),
        [String(built.nextState.epoch)]: toBase64(built.epochKey),
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
      return true
    } catch {
      return false
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  private verifyAndDecryptObject(
    teamStatesBySeq: Map<number, State>,
    projStatesBySeq: Map<number, State> | undefined,
    record: WireObjectRecord,
    keysByEpoch: Record<string, string>,
    localState: StoredTeamState,
    projectId: string | undefined,
    pub?: Publication,
    enforceWatermark = true,
  ):
    | {
        ok: true
        plain: Uint8Array
        versionPoint: VersionPoint
        verified: ReturnType<typeof verifyObject>
      }
    | { ok: false; reason: 'invalid' | 'no_key'; versionPoint?: VersionPoint } {
    try {
      const header = fromBase64(record.header)
      const ciphertext = fromBase64(record.ciphertext)
      const signature = fromBase64(record.signature)
      const resolved = resolveStatesForObjectHeader(header, teamStatesBySeq, projStatesBySeq)
      if (!resolved) return { ok: false, reason: 'invalid' }
      const verified = verifyObject(
        resolved.scopeState,
        resolved.teamState,
        { body: header, signature },
        ciphertext,
        pub,
      )
      const versionPoint: VersionPoint = {
        version: verified.ctx.version,
        team: resolved.teamHead,
        ...(resolved.projectHead ? { project: resolved.projectHead } : {}),
      }
      if (enforceWatermark) {
        const name = recordName(projectId, verified.ctx.type, bytesToUuid(verified.ctx.id))
        if (checkSeen(localState, name, versionPoint) !== null) {
          return { ok: false, reason: 'invalid' }
        }
      }
      const dek = unwrapObjectDek(teamStatesBySeq, projStatesBySeq, verified, record, keysByEpoch)
      if (!dek) return { ok: false, reason: 'no_key', versionPoint }
      try {
        const plain = decryptObject(dek, verified.nonce, header, ciphertext, verified.ctx.type)
        return { ok: true, plain, versionPoint, verified }
      } finally {
        dek.fill(0)
      }
    } catch {
      return { ok: false, reason: 'invalid' }
    }
  }

  private tryDecryptResourceVersion(
    pass: SyncPass,
    content: ContentScope,
    resourceId: string,
    item: WireObjectRecord,
    keysByEpoch: Record<string, string>,
    scope: 'team' | 'project',
    projectId: string | null,
    enforceWatermark: boolean,
  ): DecryptedResourceVersion | { seen: number; found: number } | null {
    const { localState, team } = pass
    const teamStatesBySeq = team.statesBySeq
    const projStatesBySeq = content.projectStates
    try {
      const header = fromBase64(item.header)
      const ciphertext = fromBase64(item.ciphertext)
      const signature = fromBase64(item.signature)
      const resolved = resolveStatesForObjectHeader(header, teamStatesBySeq, projStatesBySeq)
      if (!resolved) return null
      const verified = verifyObject(
        resolved.scopeState,
        resolved.teamState,
        { body: header, signature },
        ciphertext,
      )
      if (verified.ctx.type !== 3 || bytesToUuid(verified.ctx.id) !== resourceId) return null
      if (enforceWatermark) {
        const { version: found } = verified.ctx
        const seen = checkSeen(localState, recordName(projectId, 3, resourceId), {
          version: found,
          team: resolved.teamHead,
          ...(resolved.projectHead ? { project: resolved.projectHead } : {}),
        })
        if (seen !== null) return { seen, found }
      }
      const dek = unwrapObjectDek(teamStatesBySeq, projStatesBySeq, verified, item, keysByEpoch)
      if (!dek) return null
      let plain: Uint8Array
      try {
        plain = decryptObject(dek, verified.nonce, header, ciphertext, verified.ctx.type)
      } finally {
        dek.fill(0)
      }
      const decoded = decodeResourceVersion(plain)
      const digestHex = bytesToHex(objectDigest(header, ciphertext))
      content.wraps.add(verified, item, digestHex)
      pass.resourceHeads[digestHex] = (resolved.projectHead ?? resolved.teamHead)[0]
      return {
        resourceId,
        scope,
        projectId,
        kind: decoded.kind,
        name: decoded.name,
        body: decoded.body,
        summary: decoded.summary ?? null,
        version: verified.ctx.version,
        digestHex,
        authorDeviceId: bytesToUuid(verified.signer),
        createdAt: item.createdAt ?? new Date().toISOString(),
        active: false,
        activeProjectIds: [],
        withdrawn: null,
        marked: false,
      }
    } catch {
      return null
    }
  }

  /** Sends once more after the seconds that the server asks for when it was only busy. */
  private async unlessBusy<R extends { ok: true } | TeamHttpError>(
    send: () => Promise<R>,
    maxSeconds = 1,
  ): Promise<R> {
    const res = await send()
    const seconds =
      !res.ok && res.status === 429 && res.fromServer && res.errorCode === 'rate_limited'
        ? Number(res.body?.retryAfter)
        : NaN
    if (!(seconds >= 1 && seconds <= maxSeconds)) return res
    await (this.options.wait ?? sleep)(seconds * 1_000)
    return send()
  }

  /** Creates a single-use team invite; for directed invites, keeps verification secret `v` strictly local. */
  async createInvite(input: CreateInviteInput): Promise<TeamActionResult<TeamInviteRecord>> {
    const team = await this.openToSign(input.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    const res = await this.unlessBusy(() =>
      http.createInvite(input.teamId, {
        ...(input.targetAccountId ? { accountId: input.targetAccountId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
      }),
    )
    if (!res.ok) return mapHttpError(res)

    const inviteId = res.data.id
    this.recentInviteLinks.set(inviteId, res.data.link)
    let nativeLink: string | null = null
    let fourPartCode: string | null = null
    const parsedWeb = parseTeamInviteLink(res.data.link, { allowLoopbackHttp: true })
    if (input.targetAccountId && parsedWeb) {
      // Directed invite: generate 16B local secret `v`, never put `v` in https:// link.
      const secretV = randomBytes(16)
      const head = localState.teamChain.at(-1)!
      const hashUrl = toBase64Url(fromBase64(head.hashB64))
      const vUrl = toBase64Url(secretV)
      fourPartCode = `${parsedWeb.token}.${vUrl}.${head.seq}.${hashUrl}`
      nativeLink = `yuyu://team/invite/${ctx.instanceUuid}#${fourPartCode}`
      secrets.inviteSecrets[inviteId] = {
        secretVB64: toBase64(secretV),
        targetAccountId: input.targetAccountId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        nativeLink,
        fourPartCode,
        createdAt: this.now(),
      }
      secretV.fill(0)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        input.teamId,
        this.options.cipher,
        secrets,
      )
    }

    await this.syncTeam(ctx.instanceId, input.teamId)
    return {
      ok: true,
      data: {
        inviteId,
        teamId: input.teamId,
        inviterId: ctx.accountId,
        targetAccountId: input.targetAccountId ?? null,
        targetLabel: input.targetLabel ?? null,
        claimedBy: null,
        projectId: input.projectId ?? null,
        projectName: null,
        status: 'open',
        webLink: res.data.link,
        nativeLink,
        fourPartCode,
        expiresAt: res.data.expiresAt,
        createdAt: new Date().toISOString(),
      },
    }
  }

  /** Withdraws an invite and immediately deletes any local verification secret `v`. */
  async revokeInvite(teamId: string, inviteId: string): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const res = await resolved.http.revokeInvite(teamId, inviteId)
    if (!res.ok) return mapHttpError(res)
    this.recentInviteLinks.delete(inviteId)
    try {
      const secrets = await readTeamSecrets(
        this.options.userDataPath,
        resolved.ctx.storageKey,
        resolved.ctx.accountId,
        teamId,
        this.options.cipher,
      )
      if (secrets && secrets.inviteSecrets[inviteId]) {
        delete secrets.inviteSecrets[inviteId]
        await writeTeamSecrets(
          this.options.userDataPath,
          resolved.ctx.storageKey,
          resolved.ctx.accountId,
          teamId,
          this.options.cipher,
          secrets,
        )
      }
    } catch {
      // Ignore keyring read failure when clearing local invite secret.
    }
    await this.syncTeam(resolved.ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  private async resolveInviteInput(
    rawInput: string,
    explicitInstanceId?: string,
  ): Promise<
    | {
        ok: true
        ctx: TeamTransportContext
        http: TeamHttpClient
        token: string
        secretV?: Uint8Array
        anchor?: Head
      }
    | { ok: false; code: TeamErrorCode; message?: string }
  > {
    const trimmed = rawInput.trim()
    // 1. Native deep link: `yuyu://team/invite/<instanceId>#<token>[.<v>.<seq>.<hash>]`
    const native = parseNativeTeamInviteDeepLink(trimmed)
    if (native) {
      const ctx = await this.findTransportByInstanceUuid(native.instanceId)
      if (!ctx) return { ok: false, code: 'needs_server' }
      return {
        ok: true,
        ctx,
        http: new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher),
        token: native.token,
        ...(native.method === 3 &&
        native.secret &&
        native.hash !== undefined &&
        native.seq !== undefined
          ? {
              secretV: fromBase64Url(native.secret),
              anchor: [native.seq, fromBase64Url(native.hash)] as Head,
            }
          : {}),
      }
    }

    // 2. HTTPS web invite link (always 1-part -> method 4!)
    const web = parseTeamInviteLink(trimmed, { allowLoopbackHttp: true })
    if (web) {
      const ctx = await this.findTransportByOrigin(web.origin)
      if (!ctx) return { ok: false, code: 'needs_server' }
      return {
        ok: true,
        ctx,
        http: new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher),
        token: web.token,
      }
    }

    // 3. Pasted 4-part or 1-part invite code: REQUIRES explicit instanceId (never probe multiple instances!).
    if (!explicitInstanceId) {
      return {
        ok: false,
        code: 'validation',
        message: 'Select a server before checking an invite code',
      }
    }
    const ctx = await this.options.resolveTransport(explicitInstanceId)
    if (!ctx) return { ok: false, code: 'unauthorized' }
    try {
      const parts = trimmed.split('.')
      const parsed = parseInvite(trimmed, ctx.instanceUuid, parts.length === 4)
      return {
        ok: true,
        ctx,
        http: new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher),
        token: parts[0]!,
        ...(parsed.method === 3 ? { secretV: parsed.secret, anchor: parsed.anchor } : {}),
      }
    } catch {
      return { ok: false, code: 'invalid_code' }
    }
  }

  private async findTransportByInstanceUuid(uuid: string): Promise<TeamTransportContext | null> {
    for (const { instanceId } of this.options.listAccounts()) {
      const ctx = await this.options.resolveTransport(instanceId)
      if (ctx && ctx.instanceUuid === uuid) return ctx
    }
    return null
  }

  private async findTransportByOrigin(origin: string): Promise<TeamTransportContext | null> {
    for (const { instanceId } of this.options.listAccounts()) {
      const ctx = await this.options.resolveTransport(instanceId)
      if (ctx && ctx.origin === origin) return ctx
    }
    return null
  }

  /**
   * Previews an invite before joining, fetching and verifying the team chain:
   * - Method 3 (4-part directed): verifies `chain[anchor.seq].hash === anchor.hash` (mismatch -> error).
   * - Method 4 (1-part / web / open): returns `anchorVerified: false` and NEVER stores chain as trust anchor.
   */
  async previewInviteWithChain(
    rawInput: string,
    explicitInstanceId?: string,
  ): Promise<
    TeamActionResult<{
      instanceId: string
      instanceName: string
      origin: string
      teamId: string
      teamName: string
      inviterId: string
      inviterName: string | null
      projectId: string | null
      projectCode: string | null
      recoveryMode: TeamRecoveryMode
      companyRecoveryFingerprint: string | null
      method: 3 | 4
      anchorVerified: boolean
      expiresAt: string
    }>
  > {
    const resolved = await this.resolveInviteInput(rawInput, explicitInstanceId)
    if (!resolved.ok) return resolved
    const { ctx, http, token, anchor } = resolved

    const previewRes = await http.previewInvite(token)
    if (!previewRes.ok) return mapHttpError(previewRes)
    const p = previewRes.data

    let chainTeamId: string | undefined = p.teamId
    const pulled = await this.pullChain([], async (fromSeq) => {
      const page = await http.fetchInviteChain(token, fromSeq)
      if (page.ok) chainTeamId ||= page.data.teamId
      return page
    })
    if (!pulled.ok) return mapHttpError(pulled)
    const commits = pulled.chain
    if (!chainTeamId) return { ok: false, code: 'service' }
    const teamId = chainTeamId

    try {
      const replay = await this.withReceiptKeys(ctx, () =>
        this.checkTeamChain(ctx, teamId, commits),
      )
      const isDirected = p.requiresConfirmation === false
      if (anchor) {
        // Only a directed invite has a link that names an entry of the record.
        const anchoredRow = isDirected ? replay.verified[anchor[0]] : undefined
        if (!anchoredRow || !equalBytes(anchoredRow.hash, anchor[1])) {
          return {
            ok: false,
            code: 'anchor_mismatch',
          }
        }
      }
      const kind5 = [...replay.state.devices.values()].find((d) => d.kind === 5 && !d.revoked)
      const recoveryMode: TeamRecoveryMode =
        replay.state.recovery === 2 ? 'company' : 'members-only'
      return {
        ok: true,
        data: {
          instanceId: ctx.instanceId,
          instanceName: ctx.name,
          origin: ctx.origin,
          teamId,
          teamName: p.name,
          inviterId: p.inviterId,
          inviterName: nameIn(p.inviterDisplayName),
          projectId: null,
          projectCode: p.projectCode ?? null,
          recoveryMode,
          companyRecoveryFingerprint: kind5
            ? fingerprint({ sign: kind5.sign, kem: kind5.kem })
            : null,
          method: anchor ? 3 : 4,
          anchorVerified: Boolean(anchor),
          expiresAt: p.expiresAt ?? '',
        },
      }
    } catch (err) {
      return mapProtocolError(err)
    }
  }

  /** Claims a verified invite and immediately submits a signed device enrollment request. */
  async joinAndEnrollFromInvite(
    rawInput: string,
    explicitInstanceId?: string,
    acknowledgedAlarmId?: string,
  ): Promise<TeamActionResult<Joined>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const preview = await this.previewInviteWithChain(rawInput, explicitInstanceId)
    if (!preview.ok) return preview
    const resolved = await this.resolveInviteInput(rawInput, explicitInstanceId)
    if (!resolved.ok) return resolved
    const { ctx, http, token, secretV, anchor } = resolved
    const { anchorVerified, recoveryMode, companyRecoveryFingerprint, teamId, teamName } =
      preview.data

    const join = async (): Promise<TeamActionResult<Joined>> => {
      const held = await this.takeStock(ctx, teamId, acknowledgedAlarmId)
      if (!held.ok) return held
      if (held.device) return { ok: true, data: { teamId, status: 'active', requestId: null } }
      if (held.waiting) {
        return { ok: true, data: { teamId, status: 'pending', requestId: held.waiting.requestId } }
      }

      const claimRes = await http.claimInvite(token)
      if (!claimRes.ok) return mapHttpError(claimRes)
      const { inviteId, status } = claimRes.data
      if (claimRes.data.teamId !== teamId) return { ok: false, code: 'service' }
      this.teamInstances.set(teamId, ctx.instanceId)
      const enrolled = await this.createDeviceEnrollmentInternal({
        acknowledgedAlarmId,
        ctx,
        http,
        teamId,
        teamName,
        inviteId,
        ...(anchorVerified && anchor
          ? { secretV, inviteAnchor: { seq: anchor[0], hashB64: toBase64(anchor[1]) } }
          : {
              method4Preview: {
                recovery: recoveryMode,
                companyFingerprint: companyRecoveryFingerprint,
              },
            }),
      })
      if (!enrolled.ok) return enrolled
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: true, data: { teamId, status, requestId: enrolled.data.requestId } }
    }
    return this.act(teamId, join, this.syncs.find(ctx.instanceId))
  }

  /** Asks for this computer to be approved, again when an earlier request ran out. */
  async startOwnDeviceEnrollment(
    teamId: string,
    explicitInstanceId?: string,
    acknowledgedAlarmId?: string,
  ): Promise<TeamActionResult<{ requestId: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId, explicitInstanceId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const held = await this.takeStock(ctx, teamId, acknowledgedAlarmId)
    if (!held.ok) return held
    const { asked, device, waiting } = held
    if (waiting) return { ok: true, data: { requestId: waiting.requestId } }
    if (device) {
      return asked?.deviceId === device.deviceId
        ? { ok: true, data: { requestId: asked.requestId } }
        : { ok: false, code: 'validation' }
    }
    const res = await this.createDeviceEnrollmentInternal({
      acknowledgedAlarmId,
      ctx,
      http,
      teamId,
      ...(asked?.method4Preview ? { method4Preview: asked.method4Preview } : {}),
      ...(asked?.inviteAnchor ? { inviteAnchor: asked.inviteAnchor } : {}),
    })
    if (!res.ok) return res
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { requestId: res.data.requestId } }
  }

  /** Check the alarm that was actually shown, including after a sync or invite claim. */
  private async enrollmentState(ctx: TeamTransportContext, teamId: string, alarmId?: string) {
    const local = await this.readLocal(ctx, teamId)
    const lock = local.localState.lockState
    if (lock.level !== 'alarm' || (alarmId && alarmId === lock.alarmId)) return local
    const connection = this.details.get(teamId)?.summary.connection ?? 'offline'
    this.show(this.savedDetail(ctx, teamId, local, connection))
    return null
  }

  /**
   * What this computer holds of a team before it asks for approval. The server is asked first: a
   * request about to be replaced may just have been approved, and its keys are only here; a device
   * from before may have been revoked since. `waiting`: that approval waits for the user's word on
   * the code, so the request is not replaced.
   */
  private async takeStock(
    ctx: TeamTransportContext,
    teamId: string,
    acknowledgedAlarmId?: string,
  ): Promise<
    | {
        ok: true
        device: StoredTeamDeviceKey | null
        asked: StoredPendingEnrollment | null
        waiting: StoredPendingEnrollment | null
      }
    | TeamFailure
  > {
    const before = await this.enrollmentState(ctx, teamId, acknowledgedAlarmId)
    if (!before) return { ok: false, code: 'scope_locked' }
    const asked = before.secrets?.pendingEnrollment ?? null
    if (!asked && !before.secrets?.device) return { ok: true, device: null, asked, waiting: null }
    const synced = await this.syncTeam(ctx.instanceId, teamId)
    if (!synced.ok) return synced
    const after = await this.enrollmentState(ctx, teamId, acknowledgedAlarmId)
    if (!after) return { ok: false, code: 'scope_locked' }
    const { secrets, localState } = after
    const pending = secrets?.pendingEnrollment
    const waiting = pending?.approvalWaits ? pending : null
    if (!secrets?.device) return { ok: true, device: null, asked, waiting }
    if (isLocked(localState)) return { ok: false, code: 'scope_locked' }
    return { ok: true, device: secrets.device, asked, waiting }
  }

  private async createDeviceEnrollmentInternal(params: {
    acknowledgedAlarmId?: string
    ctx: TeamTransportContext
    http: TeamHttpClient
    teamId: string
    teamName?: string
    inviteId?: string
    secretV?: Uint8Array
    method4Preview?: StoredPendingEnrollment['method4Preview']
    inviteAnchor?: StoredPendingEnrollment['inviteAnchor']
  }): Promise<TeamActionResult<{ requestId: string; deviceId: string }>> {
    const { ctx, http, teamId, inviteId, secretV, method4Preview, inviteAnchor } = params
    const local = await this.enrollmentState(ctx, teamId, params.acknowledgedAlarmId)
    if (!local) return { ok: false, code: 'scope_locked' }
    const { secrets, keysUnread, localState } = local
    if (secrets?.device) return { ok: false, code: 'validation' }
    // Keys that were dropped or do not open leave nothing to go by, now or when asked again.
    const safetyCodeOnly =
      localState.safetyCodeOnly || keysUnread || localState.lockState.level === 'alarm'
    const dev = generateDevice()
    const deviceNonce = randomBytes(16)
    const scanSecret = randomBytes(16)
    const requestId = generateUuidV4()
    const devId = bytesToUuid(deviceID(dev))
    try {
      const commitment = nonceCommit(deviceNonce)
      const mac =
        inviteId && secretV
          ? enrollMac(
              {
                instance: uuidToBytes(ctx.instanceUuid),
                team: uuidToBytes(teamId),
                account: uuidToBytes(ctx.accountId),
                sign: dev.sign,
                kem: dev.kem,
                kind: 1,
              },
              uuidToBytes(inviteId),
              secretV,
            )
          : undefined
      const signed = signEnrollment(
        {
          instance: uuidToBytes(ctx.instanceUuid),
          team: uuidToBytes(teamId),
          account: uuidToBytes(ctx.accountId),
          sign: dev.sign,
          kem: dev.kem,
          kind: 1,
          commitment,
          request: uuidToBytes(requestId),
          ...(inviteId ? { invite: uuidToBytes(inviteId) } : {}),
          ...(mac ? { mac } : {}),
        },
        dev.seed,
      )
      const res = await http.createDeviceRequest(teamId, {
        body: toBase64(signed.body),
        signature: toBase64(signed.signature),
      })
      if (!res.ok) return mapDeviceError(res)

      // Without a device of its own nothing saved here is trusted yet, a pause after a refused
      // approval included, so a new request starts from an empty record. Keys that would not open
      // may still belong to a device that is in.
      const cachedTeamName = params.teamName ?? localState.cachedTeamName
      await this.saveState(ctx, teamId, {
        ...(keysUnread ? localState : emptyTeamState()),
        ...(safetyCodeOnly ? { safetyCodeOnly } : {}),
        ...(cachedTeamName ? { cachedTeamName } : {}),
      })
      const existing = secrets ?? emptyTeamSecrets()
      existing.pendingEnrollment = {
        requestId,
        deviceId: devId,
        kind: 1,
        seedB64: toBase64(dev.seed),
        secretB64: toBase64(dev.secret),
        signB64: toBase64(dev.sign),
        kemB64: toBase64(dev.kem),
        deviceNonceB64: toBase64(deviceNonce),
        ...(method4Preview || safetyCodeOnly
          ? {}
          : { scanCode: scanCode(signed.body, scanSecret) }),
        ...(inviteId ? { inviteId } : {}),
        hasLinkMac: Boolean(mac),
        revealed: false,
        expiresAt: res.data.expiresAt,
        ...(method4Preview ? { method4Preview } : {}),
        ...(inviteAnchor
          ? { inviteAnchor }
          : method4Preview || safetyCodeOnly
            ? { safetyCodeOnly: true }
            : {}),
      }
      await this.saveSecrets(ctx, teamId, existing, keysUnread)
      return { ok: true, data: { requestId, deviceId: devId } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      dev.seed.fill(0)
      dev.secret.fill(0)
      deviceNonce.fill(0)
      scanSecret.fill(0)
    }
  }

  /** Reads one open request from the server and checks what it says of itself. */
  private async readRequest(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    requestId: string,
  ): Promise<
    | { ok: true; wire: WireDeviceRequestDetail; request: ReturnType<typeof readEnrollment> }
    | TeamFailure
  > {
    const res = await http.getDeviceRequest(teamId, requestId)
    if (!res.ok) {
      return isServerRefusal(res) ? { ok: false, code: 'request_expired' } : mapHttpError(res)
    }
    const wire = res.data
    if (wire.requestId !== requestId) return { ok: false, code: 'service' }
    if (wire.status !== 'pending' && wire.status !== 'approved') {
      return { ok: false, code: 'request_expired' }
    }
    try {
      const request = readEnrollment(ctx, teamId, wire)
      if (wire.status === 'pending') return { ok: true, wire, request }

      // Only the signed addition of this device for this request can settle a lost reply.
      const synced = await this.syncTeam(ctx.instanceId, teamId)
      if (!synced.ok) return synced
      const { localState } = await this.readLocal(ctx, teamId)
      const replay = this.replayTeamChain(ctx, teamId, localState.teamChain)
      const device = replay.state.devices.get(bytesToHex(deviceID(request)))
      const approved =
        device &&
        !device.revoked &&
        device.account === bytesToHex(request.account) &&
        approvalOf(wire.deviceId, replay)?.requestId === requestId
      return { ok: false, code: approved ? 'already_approved' : 'request_expired' }
    } catch {
      return { ok: false, code: 'service' }
    }
  }

  /** Step 2 of commitment-reveal SAS: approver sends sticky 16B challenge nonce. */
  async startSasChallenge(
    teamId: string,
    requestId: string,
  ): Promise<TeamActionResult<{ expiresAt: string }>> {
    const team = await this.openToSign(teamId)
    if (!team.ok) return team
    const { ctx, http, secrets } = team
    const read = await this.readRequest(ctx, http, teamId, requestId)
    if (!read.ok) return read
    const { state } = this.replayTeamChain(ctx, teamId, team.localState.teamChain)
    const actor = bytesToHex(uuidToBytes(ctx.accountId))
    const target = bytesToHex(read.request.account)
    const denied = approvalError(state, actor, target, actor === target ? 'own-sas' : 'admin-sas')
    if (denied) return { ok: false, code: denied }
    const { deviceId } = secrets.device
    const mine = read.wire.challenges.find((c) => c.approverDeviceId === deviceId)
    let check = secrets.approverChallenges[requestId]
    if (mine && !check && read.wire.accountId === ctx.accountId && !read.wire.revealedNonce) {
      return { ok: false, code: 'scan_answered' }
    }
    // A device checks a request once. When that has run out, or its nonce is lost, or the new
    // device already compares with someone else, only a new request can be checked.
    const over = mine ? !check || !this.isLive(mine) : Boolean(read.wire.revealedNonce)
    if (over) return { ok: false, code: 'sas_expired' }

    if (!check) {
      // Kept before it is sent, and sent again as it is (never overwritten).
      check = {
        nonceCommitB64: toBase64(read.request.commitment),
        approverDeviceId: deviceId,
        approverNonceB64: toBase64(randomBytes(16)),
        createdAt: this.now(),
      }
      secrets.approverChallenges[requestId] = check
      await this.saveSecrets(ctx, teamId, secrets)
    }
    const res = await http.postSasChallenge(teamId, requestId, {
      approverDeviceId: check.approverDeviceId,
      nonce: check.approverNonceB64,
    })
    if (!res.ok) {
      return res.fromServer && res.status === 409
        ? { ok: false, code: 'sas_expired' }
        : mapHttpError(res)
    }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { expiresAt: res.data.expiresAt } }
  }

  /** Step 3 of commitment-reveal SAS: applicant locks single approver challenge, then reveals nonce. */
  async lockAndRevealSas(
    teamId: string,
    approverDeviceId: string,
  ): Promise<TeamActionResult<{ safetyCode: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const { secrets, localState } = await this.readLocal(ctx, teamId)
    const pe = secrets?.pendingEnrollment
    if (!secrets || !pe) return { ok: false, code: 'not_found' }
    if (isLocked(localState)) return { ok: false, code: 'scope_locked' }
    // A reveal may have gone out as soon as one was locked, so it is never given to a second.
    if (pe.lockedApproverDeviceId && pe.lockedApproverDeviceId !== approverDeviceId) {
      return {
        ok: false,
        code: 'validation',
        message: 'Start a new device request to verify with a different approver.',
      }
    }

    const read = await http.getDeviceRequest(teamId, pe.requestId)
    if (!read.ok) {
      return isServerRefusal(read) ? { ok: false, code: 'request_expired' } : mapHttpError(read)
    }
    if (read.data.status !== 'pending') {
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: false, code: 'request_expired' }
    }
    const chosen = safetyChecks(pe, read.data.challenges).find(
      (c) => c.approverDeviceId === approverDeviceId,
    )
    if (!chosen || !this.isLive(chosen)) return { ok: false, code: 'sas_expired' }

    // Persist locked approver BEFORE sending /reveal!
    if (!pe.lockedApproverDeviceId) {
      pe.lockedApproverDeviceId = chosen.approverDeviceId
      pe.lockedApproverNonceB64 = chosen.nonce
      pe.lockedApproverSignB64 = chosen.signPk
      pe.lockedApproverKemB64 = chosen.kemPk
      const { approverAccountId } = chosen
      pe.lockedCheck = {
        instanceUuid: ctx.instanceUuid,
        approverAccountId,
        approverName:
          localState.cachedMemberNames?.[approverAccountId] ?? nameIn(chosen.approverDisplayName),
        expiresAt: chosen.expiresAt,
      }
      await this.saveSecrets(ctx, teamId, secrets)
    }
    let code: string
    try {
      code = this.applicantCode(ctx, teamId, pe, chosen.nonce)
    } catch {
      await this.raiseScopeAlarm(
        ctx,
        teamId,
        localState,
        'invalid_signature',
        'Server safety code challenge changed after locking.',
      )
      return { ok: false, code: 'sas_mismatch' }
    }

    if (!pe.revealed) {
      if (!sameBase64(read.data.revealedNonce, pe.deviceNonceB64)) {
        const sent = await http.revealSasNonce(teamId, pe.requestId, pe.deviceNonceB64)
        if (!sent.ok) {
          // The answer may have been lost on the way: the server then holds this very nonce.
          const again = await http.getDeviceRequest(teamId, pe.requestId)
          if (!again.ok || !sameBase64(again.data.revealedNonce, pe.deviceNonceB64)) {
            if (isServerRefusal(sent)) return { ok: false, code: 'request_expired' }
            return sent.fromServer && sent.status === 409
              ? { ok: false, code: 'sas_expired' }
              : mapHttpError(sent)
          }
        }
      }
      pe.revealed = true
      await this.saveSecrets(ctx, teamId, secrets)
    }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { safetyCode: code } }
  }

  /**
   * Whether the approver has the code that this computer shows, in the user's words. An approval by
   * that device counts only after a yes. A no ends the request. Both stand without the server.
   */
  async answerSafetyCode(
    teamId: string,
    requestId: string,
    matches: boolean,
  ): Promise<TeamActionResult<void>> {
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    const local = await this.readLocal(account, teamId)
    if (local.keysUnread) return { ok: false, code: 'keyring_unavailable' }
    if (isLocked(local.localState)) return { ok: false, code: 'scope_locked' }
    const { secrets } = local
    const pending = secrets?.pendingEnrollment
    if (!secrets || pending?.requestId !== requestId || !pending.revealed) {
      return { ok: false, code: 'not_found' }
    }
    let alarm: RaisedAlarm | null = null
    if (matches) {
      pending.codeConfirmed = true
      await this.saveSecrets(account, teamId, secrets)
    } else {
      const message = 'The user said that the approver has another safety code.'
      const reason = pending.approvalWaits ? 'code_mismatch_approved' : 'code_mismatch'
      alarm = await this.stopRequest(account, teamId, local, reason, message)
    }
    // Shown before the server is asked, which may take long to give up on.
    const connection = this.details.get(teamId)?.summary.connection ?? 'offline'
    this.show(this.savedDetail(account, teamId, local, connection))
    if (alarm) {
      const ctx = await this.options.resolveTransport(account.instanceId)
      if (ctx?.accountId === account.accountId) reportAlarm(ctx, teamId, alarm)
    }
    await this.syncTeam(account.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /**
   * Answers the code of a new computer, which has to be done before the approval is signed. The
   * server keeps one entry of each device in a request and never replaces it. This answer is always
   * the same, so one that is there already will do, even when its time is up.
   */
  private async answerScan(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    device: StoredTeamDeviceKey,
    scan: ReturnType<typeof parseScanCode>,
  ): Promise<TeamActionResult<void>> {
    const requestId = bytesToUuid(scan.request)
    const own = { sign: fromBase64(device.signB64), kem: fromBase64(device.kemB64) }
    const nonce = toBase64(scanAnswer(scan, scan.secret, own))
    scan.secret.fill(0)
    const { deviceId } = device
    const sent = await http.postSasChallenge(teamId, requestId, {
      approverDeviceId: deviceId,
      nonce,
    })
    if (sent.ok) return { ok: true, data: undefined }
    if (!sent.fromServer || sent.status !== 409) return mapHttpError(sent)
    const read = await this.readRequest(ctx, http, teamId, requestId)
    if (!read.ok) return read
    const kept = read.wire.challenges.find((c) => c.approverDeviceId === deviceId)
    if (sameBase64(kept?.nonce, nonce)) return { ok: true, data: undefined }
    return sent.errorCode === 'team_conflict'
      ? { ok: false, code: 'check_started' }
      : mapHttpError(sent)
  }

  /**
   * Approves a pending device enrollment request on an already-approved device.
   * - `invite-link`: verifies local `enroll-mac` against saved `v`, then deletes `v`.
   * - `own-qr`: verifies scanned `yuyu-team-enroll:...` against `GET T/devices/requests/{id}`, and
   *   answers it so that the new computer can check which device approves it.
   * - `own-sas` / `admin-sas`: requires all 3 groups of the commitment-reveal safety code (no skip!).
   * - Open-invite claimants are admitted via `POST T/invites/{id}/confirm` with optional project grant.
   */
  async approveDeviceRequest(params: {
    teamId: string
    requestId: string
    method: 'own-qr' | 'own-sas' | 'invite-link' | 'admin-sas'
    projectId?: string | null
    scannedQrPayload?: string
    confirmedSafetyCodeGroups?: string[]
  }): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(params.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    // Fetch exact device request detail directly (`GET T/devices/requests/{id}`).
    const read = await this.readRequest(ctx, http, params.teamId, params.requestId)
    if (!read.ok) return read
    const { wire, request: parsedReq } = read
    const rawReqBody = fromBase64(wire.body)
    const {
      accountId: reqAccountId,
      deviceId: reqDeviceId,
      inviteId: reqInviteId,
      revealedNonce: reqRevealedNonce,
    } = wire
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const teamState = teamReplay.state
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    const targetHex = bytesToHex(uuidToBytes(reqAccountId))
    const denied = approvalError(teamState, myAccountHex, targetHex, params.method)
    if (denied) return { ok: false, code: denied }
    const isNewMember = myAccountHex !== targetHex

    // Method-specific verification (zero bypass!).
    if (params.method === 'own-qr') {
      let scan: ReturnType<typeof parseScanCode>
      try {
        scan = parseScanCode(params.scannedQrPayload?.trim() ?? '')
      } catch {
        return { ok: false, code: 'invalid_code' }
      }
      if (
        bytesToUuid(scan.instance) !== ctx.instanceUuid ||
        bytesToUuid(scan.team) !== params.teamId ||
        bytesToUuid(scan.account) !== ctx.accountId
      ) {
        return { ok: false, code: 'invalid_code' }
      }
      // Different requestId means the user pasted the approval code of another pending device;
      // reject cleanly without locking the team. Alarm only when the SAME requestId differs.
      const scannedRequestId = bytesToUuid(scan.request)
      if (scannedRequestId !== params.requestId) {
        return { ok: false, code: 'wrong_device_code', requestId: scannedRequestId }
      }
      if (!equalBytes(scan.body, rawReqBody)) {
        await this.raiseScopeAlarm(
          ctx,
          params.teamId,
          localState,
          'invalid_signature',
          'Scanned device QR payload did not match server enrollment request.',
        )
        return { ok: false, code: 'invalid_code' }
      }
      const answered = await this.answerScan(ctx, http, params.teamId, secrets.device, scan)
      if (!answered.ok) return answered
    } else if (params.method === 'invite-link') {
      const inviteId = reqInviteId
      const localSecret = inviteId ? secrets.inviteSecrets[inviteId] : undefined
      if (!inviteId || !localSecret) {
        return { ok: false, code: 'invalid_code' }
      }
      try {
        verifyInvite(
          parsedReq,
          uuidToBytes(inviteId),
          uuidToBytes(localSecret.targetAccountId),
          fromBase64(localSecret.secretVB64),
        )
      } catch {
        await this.raiseScopeAlarm(
          ctx,
          params.teamId,
          localState,
          'invalid_signature',
          'Invite link verification MAC failed.',
        )
        return { ok: false, code: 'invalid_code' }
      }
    } else {
      // Commitment-reveal SAS (`own-sas` or `admin-sas`): verify locked nonce vs server challenge & all 3 groups!
      const challenge = secrets.approverChallenges[params.requestId]
      const myServerChallenge = wire.challenges.find(
        (c) => c.approverDeviceId === secrets.device.deviceId,
      )
      if (!challenge) {
        return { ok: false, code: 'validation' }
      }
      if (!myServerChallenge || !this.isLive(myServerChallenge)) {
        return { ok: false, code: 'sas_expired' }
      }
      if (!reqRevealedNonce) {
        return { ok: false, code: 'validation' }
      }
      const revealed = fromBase64(reqRevealedNonce)
      if (!equalBytes(nonceCommit(revealed), fromBase64(challenge.nonceCommitB64))) {
        await this.raiseScopeAlarm(
          ctx,
          params.teamId,
          localState,
          'invalid_signature',
          'Safety code commitment mismatch.',
        )
        return { ok: false, code: 'sas_mismatch' }
      }
      let expectedCode: string
      try {
        expectedCode = safetyCode(
          parsedReq,
          revealed,
          { sign: fromBase64(secrets.device.signB64), kem: fromBase64(secrets.device.kemB64) },
          fromBase64(challenge.approverNonceB64),
          fromBase64(myServerChallenge.nonce),
        )
      } catch {
        await this.raiseScopeAlarm(
          ctx,
          params.teamId,
          localState,
          'invalid_signature',
          'Server safety code challenge did not match local locked nonce.',
        )
        return { ok: false, code: 'sas_mismatch' }
      }
      try {
        confirmCode(expectedCode, params.confirmedSafetyCodeGroups ?? [])
      } catch {
        return { ok: false, code: 'sas_mismatch' }
      }
    }

    const signing = toSigningDevice(secrets.device)
    try {
      if (!isNewMember) {
        // Own additional device (method 1 or 2): no rotation, lazy backfill TK and all project PKs.
        const built = buildTeamAddOwnDeviceCommit({
          state: teamState,
          signer: signing,
          accountId: reqAccountId,
          newDevice: { sign: parsedReq.sign, kem: parsedReq.kem },
          newDeviceKind: parsedReq.kind as 1 | 2,
          method: params.method === 'own-qr' ? 1 : 2,
          requestId: params.requestId,
        })
        const teamBackfill = await buildBackfillEnvelopesForDevice(
          teamState,
          reqDeviceId,
          parsedReq.kem,
          secrets.teamKeys,
          teamState.members.get(targetHex)?.epoch ?? 1,
        )
        const res = await http.approveDeviceRequest(params.teamId, params.requestId, {
          teamCommit: encodeEnvelopeJson(built),
          backfillEnvelopes: teamBackfill.slice(0, BACKFILL_BATCH_MAX),
        })
        if (!res.ok) {
          if (res.fromServer && res.status === 409 && res.errorCode === 'team_conflict') {
            const current = await this.readRequest(ctx, http, params.teamId, params.requestId)
            if (!current.ok) return current
          }
          return mapDeviceError(res)
        }

        // Upload any remaining team backfill batches (> 500 epochs) via POST T/envelopes.
        for (let i = BACKFILL_BATCH_MAX; i < teamBackfill.length; i += BACKFILL_BATCH_MAX) {
          await http.postTeamEnvelopes(params.teamId, {
            senderDeviceId: secrets.device.deviceId,
            envelopes: teamBackfill.slice(i, i + BACKFILL_BATCH_MAX),
          })
        }

        // The following sync handles project keys for both own and peer approvals.
      } else {
        // New member or all-devices-lost reset (method 3 or 4): rotate TK!
        const invitesRes = await http.listInvites(params.teamId)
        if (!invitesRes.ok) return mapHttpError(invitesRes)
        const { open: matchingOpenInvite, projectId: attachedProjectId } = inviteOf(
          secrets,
          invitesRes.data.invites,
          wire,
        )
        if (attachedProjectId !== (params.projectId ?? null)) {
          await this.syncTeam(ctx.instanceId, params.teamId)
          return { ok: false, code: 'project_changed' }
        }
        const built = await buildTeamAddMemberAndDeviceCommit({
          state: teamState,
          signer: signing,
          memberAccountId: reqAccountId,
          memberDevice: { sign: parsedReq.sign, kem: parsedReq.kem },
          memberDeviceKind: parsedReq.kind as 1 | 2,
          method: params.method === 'invite-link' ? 3 : 4,
          requestId: params.requestId,
        })

        let projectGrant:
          | {
              projectId: string
              commit: { body: string; signature: string }
              envelopes: Array<{ deviceId: string; envelope: string }>
              epoch: number
              epochKey: Uint8Array
            }
          | undefined
        if (attachedProjectId && localState.projectChains[attachedProjectId]?.length) {
          try {
            const projReplay = await this.checkProjectChain(
              ctx,
              params.teamId,
              attachedProjectId,
              localState.projectChains[attachedProjectId]!,
              teamReplay,
            )
            if (
              lead(projReplay.state, built.nextState, myAccountHex) &&
              !projReplay.state.members.has(targetHex)
            ) {
              const builtProj = await buildProjectMemberGrantOrRoleCommit({
                projectState: projReplay.state,
                teamState: built.nextState,
                signer: signing,
                accountId: reqAccountId,
                role: 'member',
              })
              if (builtProj.envelopes && builtProj.epochKey) {
                projectGrant = {
                  projectId: attachedProjectId,
                  commit: encodeEnvelopeJson(builtProj),
                  envelopes: envelopeMapToWire(builtProj.envelopes),
                  epoch: builtProj.nextState.epoch,
                  epochKey: builtProj.epochKey,
                }
              }
            }
          } catch {
            // If project chain isn't ready, server will reject or allow manual grant after sync.
          }
        }

        if (matchingOpenInvite) {
          if (params.method !== 'admin-sas') {
            return { ok: false, code: 'unauthorized' }
          }
          const confirmRes = await this.unlessBusy(() =>
            http.confirmOpenInvite(params.teamId, matchingOpenInvite.id, {
              accountId: reqAccountId,
              teamCommit: encodeEnvelopeJson(built),
              teamEnvelopes: envelopeMapToWire(built.envelopes),
              ...(projectGrant
                ? {
                    projectCommit: projectGrant.commit,
                    projectEnvelopes: projectGrant.envelopes,
                  }
                : {}),
            }),
          )
          if (!confirmRes.ok) return mapQuotaError(confirmRes, 'device_limit')
        } else {
          const res = await http.approveDeviceRequest(params.teamId, params.requestId, {
            teamCommit: encodeEnvelopeJson(built),
            teamEnvelopes: envelopeMapToWire(built.envelopes),
            ...(projectGrant
              ? {
                  projectCommit: projectGrant.commit,
                  projectEnvelopes: projectGrant.envelopes,
                }
              : {}),
          })
          if (!res.ok) return mapDeviceError(res)
        }

        secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
        if (projectGrant) {
          secrets.projectKeys[projectGrant.projectId] = {
            ...(secrets.projectKeys[projectGrant.projectId] ?? {}),
            [String(projectGrant.epoch)]: toBase64(projectGrant.epochKey),
          }
          projectGrant.epochKey.fill(0)
        }
      }

      // Immediately erase invite verification secret `v` and SAS challenge after approval!
      if (reqInviteId) {
        delete secrets.inviteSecrets[reqInviteId]
        this.recentInviteLinks.delete(reqInviteId)
      }
      delete secrets.approverChallenges[params.requestId]
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Completes the method-4 secondary confirmation after the team chain is anchored. */
  async confirmMethod4Join(teamId: string, accept: boolean): Promise<TeamActionResult<void>> {
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    const { localState } = await this.readLocal(account, teamId)
    const pending = localState.method4Confirmation
    if (!pending) return { ok: true, data: undefined }
    if (!accept || pending.mismatch) {
      await this.wipe(account, teamId, false)
      await this.syncTeam(account.instanceId, teamId)
      return accept ? { ok: false, code: 'preview_mismatch' } : { ok: true, data: undefined }
    }
    try {
      confirmPreview(
        {
          recovery: pending.previewRecovery === 'company' ? 2 : 1,
          fingerprint: pending.previewCompanyFingerprint ?? undefined,
        },
        {
          recovery: pending.verifiedRecovery === 'company' ? 2 : 1,
          fingerprint: pending.verifiedCompanyFingerprint ?? undefined,
        },
        true,
      )
    } catch {
      return { ok: false, code: 'preview_mismatch' }
    }
    localState.method4Confirmation = null
    await this.saveState(account, teamId, localState)
    await this.syncTeam(account.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /** Changes a member's team role (owner only; demoting admin rotates TK). */
  async changeMemberRole(
    teamId: string,
    accountId: string,
    newRole: Exclude<TeamRole, 'owner'>,
  ): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamState = this.replayTeamChain(ctx, teamId, localState.teamChain).state
    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildTeamRoleChangeCommit({
        state: teamState,
        signer: signing,
        accountId,
        newRole,
      })
      const res = await http.patchMember(teamId, accountId, {
        role: newRole,
        teamCommit: encodeEnvelopeJson(built),
        ...(built.envelopes ? { teamEnvelopes: envelopeMapToWire(built.envelopes) } : {}),
      })
      if (!res.ok) return mapHttpError(res)
      if (built.epochKey) {
        secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
        await writeTeamSecrets(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
          teamId,
          this.options.cipher,
          secrets,
        )
      }
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Removes or suspends a member, anchoring affected projects (field 12) and creating a post-removal checklist. */
  async removeOrSuspendMember(params: {
    teamId: string
    accountId: string
    action: 'remove' | 'suspend'
    force?: boolean
  }): Promise<TeamActionResult<TeamPostRemovalChecklist | null>> {
    const team = await this.openToSign(params.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamState = this.replayTeamChain(ctx, params.teamId, localState.teamChain).state
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    if (params.force && teamState.owner !== myAccountHex) {
      return { ok: false, code: 'unauthorized' }
    }
    const anchorsRes = await http.getTeamAnchors(params.teamId, { accountIds: [params.accountId] })
    if (!anchorsRes.ok) return mapHttpError(anchorsRes)
    const anchors = anchorsRes.data.anchors.map((a) => ({
      projectId: a.projectId,
      head: [a.seq, fromBase64(a.hash)] as Head,
    }))

    const signing = toSigningDevice(secrets.device)
    try {
      const targetHex = bytesToHex(uuidToBytes(params.accountId))
      const revokedCount = [...teamState.devices.values()].filter(
        (d) => !d.revoked && d.kind <= 2 && d.account === targetHex,
      ).length
      const built = await buildTeamRemoveMemberCommit({
        state: teamState,
        signer: signing,
        accountId: params.accountId,
        reason: params.action === 'suspend' ? 'suspended' : 'removed',
        anchors,
      })
      const res = await http.patchMember(params.teamId, params.accountId, {
        status: params.action === 'suspend' ? 'suspended' : 'removed',
        ...(params.force ? { force: true } : {}),
        teamCommit: encodeEnvelopeJson(built),
        teamEnvelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return mapHttpError(res)

      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )

      // Build Frame B6 post-removal checklist (external Git & model hosts must be revoked outside Yuyu Code).
      const detail = this.details.get(params.teamId)
      const memberName =
        detail?.members.find((m) => m.accountId === params.accountId)?.displayName ?? null
      const checklist: TeamPostRemovalChecklist = {
        memberAccountId: params.accountId,
        memberName,
        removedAt: this.now(),
        revokedDeviceCount: revokedCount,
        rotatedProjects: (detail?.projects ?? [])
          .filter((p) => p.members.some((m) => m.accountId === params.accountId))
          .map((p) => ({
            projectId: p.projectId,
            projectName: p.name ?? p.code,
            status: p.memberCount <= 1 ? 'empty-needs-recovery' : 'pending',
            recipientCount: Math.max(0, p.memberCount - 1),
          })),
        externalItems: [
          ...(ctx.allowedGitHosts ?? []).map((host, i) => ({
            id: `git-${i}`,
            kind: 'git' as const,
            host,
            markedDone: false,
          })),
          ...(ctx.allowedModelEndpoints ?? []).map((host, i) => ({
            id: `model-${i}`,
            kind: 'model' as const,
            host,
            markedDone: false,
          })),
        ],
      }
      localState.postRemovalChecklists = [
        checklist,
        ...localState.postRemovalChecklists.slice(0, 4),
      ]
      await writeTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        localState,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: checklist }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  async togglePostRemovalExternalItem(
    teamId: string,
    memberAccountId: string,
    itemId: string,
  ): Promise<TeamActionResult<void>> {
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    const { localState } = await this.readLocal(account, teamId)
    const cl = localState.postRemovalChecklists.find((c) => c.memberAccountId === memberAccountId)
    const item = cl?.externalItems.find((i) => i.id === itemId)
    if (item) {
      item.markedDone = !item.markedDone
      await this.saveState(account, teamId, localState)
      const shown = this.details.get(teamId)
      const { postRemovalChecklists } = localState
      if (shown) this.show({ ...shown, postRemovalChecklists })
    }
    return { ok: true, data: undefined }
  }

  /** Revokes a member's device (op 7 + op 8 + field 12 anchors). */
  async revokeDevice(teamId: string, deviceId: string): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamState = this.replayTeamChain(ctx, teamId, localState.teamChain).state
    const anchorsRes = await http.getTeamAnchors(teamId, { deviceIds: [deviceId] })
    if (!anchorsRes.ok) return mapHttpError(anchorsRes)
    const anchors = anchorsRes.data.anchors.map((a) => ({
      projectId: a.projectId,
      head: [a.seq, fromBase64(a.hash)] as Head,
    }))
    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildTeamRevokeDeviceCommit({
        state: teamState,
        signer: signing,
        deviceId,
        reason: 1,
        anchors,
      })
      const res = await http.appendTeamChain(teamId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return mapHttpError(res)
      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Triggers a manual or garbage-envelope recovery pure rotation (`[op 8]` / `[op 27]`). */
  async rotateScopeKeys(
    teamId: string,
    projectId?: string | null,
  ): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(teamId, projectId, true)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
    const signing = toSigningDevice(secrets.device)
    try {
      if (!projectId) {
        const built = await buildPureRotationCommit({
          state: teamReplay.state,
          signer: signing,
        })
        const res = await http.appendTeamChain(teamId, {
          commit: encodeEnvelopeJson(built),
          envelopes: envelopeMapToWire(built.envelopes),
        })
        if (!res.ok) return mapHttpError(res)
        secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
        // Only clear an envelope-corruption lock; preserve fork/rollback/signature alarms.
        if (localState.lockState.reasonCode === 'invalid_envelope') {
          localState.lockState = { level: 'none' }
        }
      } else {
        const projReplay = this.replayProjectChain(
          ctx,
          teamId,
          projectId,
          localState.projectChains[projectId] ?? [],
          teamReplay,
        )
        const rekeyRes = await http.getRekeyTasks(teamId)
        const openProjTasks = rekeyRes.ok
          ? rekeyRes.data.tasks.filter((t) => t.projectId === projectId)
          : []
        if (openProjTasks.length > 0) {
          const handled = await this.processProjectRekeyTasks(
            ctx,
            http,
            teamId,
            projectId,
            teamReplay.state,
            projReplay.state,
            secrets,
            openProjTasks,
          )
          if (handled) {
            await this.syncTeam(ctx.instanceId, teamId)
            return { ok: true, data: undefined }
          }
        }
        const built = await buildPureRotationCommit({
          state: projReplay.state,
          teamState: teamReplay.state,
          signer: signing,
        })
        const res = await http.appendProjectChain(teamId, projectId, {
          commit: encodeEnvelopeJson(built),
          envelopes: envelopeMapToWire(built.envelopes),
        })
        if (!res.ok) return mapHttpError(res)
        secrets.projectKeys[projectId] = {
          ...(secrets.projectKeys[projectId] ?? {}),
          [String(built.nextState.epoch)]: toBase64(built.epochKey),
        }
        if (localState.projectLockStates[projectId]?.reasonCode === 'invalid_envelope') {
          localState.projectLockStates[projectId] = { level: 'none' }
        }
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
      await writeTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        localState,
      )
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Recovers team ownership access using `YTRK`. Immediately rejects `YCRS` with `offline_only`. */
  async recoverTeamWithCode(params: {
    teamId: string
    recoveryCode: string
    newRecoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>> {
    // Strictly reject YCRS company recovery shares before touching keyring or network.
    const normalized = params.recoveryCode.replace(/[\s-]/g, '').toUpperCase()
    if (normalized.startsWith('YCRS')) {
      return {
        ok: false,
        code: 'offline_only',
        message: 'Company recovery shares can only be used in the offline Company Recovery Tool.',
      }
    }
    let oldSeed: Uint8Array
    try {
      oldSeed = decodeCode(params.recoveryCode, 3)
    } catch (err) {
      return mapProtocolError(err)
    }

    if (!(await this.ensureKeyring())) {
      oldSeed.fill(0)
      return { ok: false, code: 'keyring_unavailable' }
    }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) {
      oldSeed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved

    // The old code ends here, so the owner needs a new one that they wrote down.
    const consumed = this.consumeRecoveryDraft(
      params.newRecoveryDraftToken,
      3,
      params.confirmedGroups,
    )
    if (!consumed.ok) {
      oldSeed.fill(0)
      return consumed
    }
    const newSeed = consumed.seed

    const newDevice = generateDevice()
    const oldKind3 = recovery(oldSeed, 3)
    const newKind3 = recovery(newSeed, 3)
    try {
      const held = await this.readLocal(ctx, params.teamId)
      const { localState } = held
      if (held.secrets?.recoveryRekeys) return { ok: false, code: 'rekey_pending' }
      if (isLocked(localState)) return { ok: false, code: 'scope_locked' }
      const teamReplay = await this.withReceiptKeys(ctx, () =>
        this.checkTeamChain(ctx, params.teamId, localState.teamChain),
      )
      const teamState = teamReplay.state
      const oldKind3Id = bytesToUuid(deviceID(oldKind3))
      const onChain = teamState.devices.get(bytesToHex(deviceID(oldKind3)))
      if (!onChain || onChain.revoked || onChain.kind !== 3) {
        return { ok: false, code: 'invalid_code' }
      }

      // Pull & unwrap all historical TK envelopes held by old kind 3 with pagination.
      const history = await this.fetchAllEnvelopes((fromEpoch) =>
        http.getTeamEnvelopes(params.teamId, oldKind3Id, fromEpoch),
      )
      if (history.failed) return mapHttpError(history.failed)
      const historicalTks: Record<string, string> = {}
      const { secret } = oldKind3
      await openEnvelopes(deviceID(oldKind3), secret, teamReplay, history.envelopes, historicalTks)

      const anchorsRes = await http.getTeamAnchors(params.teamId, { accountIds: [ctx.accountId] })
      if (!anchorsRes.ok) return mapHttpError(anchorsRes)
      const anchors = anchorsRes.data.anchors.map((a) => ({
        projectId: a.projectId,
        head: [a.seq, fromBase64(a.hash)] as Head,
      }))

      const built = await buildTeamRecoveryCommit({
        state: teamState,
        oldRecoverySeed: oldSeed,
        newOwnerDevice: newDevice,
        newOwnerDeviceKind: 1,
        newRecoverySeed: newSeed,
        anchors,
      })

      const newKind3Id = bytesToUuid(deviceID(newKind3))
      const newDevId = bytesToUuid(deviceID(newDevice))
      const backfill = [
        ...(await buildBackfillEnvelopesForDevice(
          teamState,
          newKind3Id,
          newKind3.kem,
          historicalTks,
          1,
        )),
        ...(await buildBackfillEnvelopesForDevice(
          teamState,
          newDevId,
          newDevice.kem,
          historicalTks,
          teamState.members.get(teamState.owner)?.epoch ?? 1,
        )),
      ]

      const res = await http.appendTeamChain(params.teamId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
        backfillEnvelopes: backfill,
      })
      if (!res.ok) return mapHttpError(res)

      // The old device is out with its requests and checks. Its keys still open project content that
      // the recovery code says nothing about.
      const secrets: StoredTeamSecrets = {
        ...(held.secrets ?? emptyTeamSecrets()),
        recoveryRekeys: res.data.pendingRekeys ?? [],
        pendingEnrollment: null,
        approverChallenges: {},
        pendingTransferAccept: null,
      }
      secrets.device = {
        deviceId: newDevId,
        kind: 1,
        seedB64: toBase64(newDevice.seed),
        secretB64: toBase64(newDevice.secret),
        signB64: toBase64(newDevice.sign),
        kemB64: toBase64(newDevice.kem),
      }
      secrets.teamKeys = {
        ...secrets.teamKeys,
        ...historicalTks,
        [String(built.nextState.epoch)]: toBase64(built.epochKey),
      }
      await this.saveSecrets(ctx, params.teamId, secrets, held.keysUnread)
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      oldSeed.fill(0)
      newSeed.fill(0)
      newDevice.seed.fill(0)
      newDevice.secret.fill(0)
      oldKind3.signSeed.fill(0)
      oldKind3.secret.fill(0)
      newKind3.signSeed.fill(0)
      newKind3.secret.fill(0)
    }
  }

  /** Rotates the team's `YTRK` using the owner's approved device after 4-group confirmation. */
  async rotateTeamRecoveryCode(params: {
    teamId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(params.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 3, params.confirmedGroups)
    if (!draft.ok) return draft
    const teamState = this.replayTeamChain(ctx, params.teamId, localState.teamChain).state
    const signing = toSigningDevice(secrets.device)
    const newKind3 = recovery(draft.seed, 3)
    try {
      const built = await buildTeamRotateRecoveryCodeCommit({
        state: teamState,
        signer: signing,
        newRecoverySeed: draft.seed,
      })
      const backfill = await buildBackfillEnvelopesForDevice(
        teamState,
        bytesToUuid(deviceID(newKind3)),
        newKind3.kem,
        secrets.teamKeys,
        1,
      )
      const res = await http.appendTeamChain(params.teamId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
        backfillEnvelopes: backfill,
      })
      if (!res.ok) return mapHttpError(res)
      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      draft.seed.fill(0)
      signing.seed.fill(0)
      signing.secret.fill(0)
      newKind3.signSeed.fill(0)
      newKind3.secret.fill(0)
    }
  }

  /** Recovers an empty members-only project using `YPRK` (automatically handles >64-member batches). */
  async recoverEmptyProjectWithCode(params: {
    teamId: string
    projectId: string
    recoveryCode: string
    newLeadAccountId: string
  }): Promise<TeamActionResult<{ batchesSubmitted: number }>> {
    const normalized = params.recoveryCode.replace(/[\s-]/g, '').toUpperCase()
    if (normalized.startsWith('YCRS')) {
      return {
        ok: false,
        code: 'offline_only',
        message: 'Company recovery shares can only be used in the offline Company Recovery Tool.',
      }
    }
    let yprkSeed: Uint8Array
    try {
      yprkSeed = decodeCode(params.recoveryCode, 4)
    } catch (err) {
      return mapProtocolError(err)
    }

    if (!(await this.ensureKeyring())) {
      yprkSeed.fill(0)
      return { ok: false, code: 'keyring_unavailable' }
    }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) {
      yprkSeed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved
    const kind4 = recovery(yprkSeed, 4)
    try {
      const { localState, secrets } = await this.readLocal(ctx, params.teamId)
      if (secrets?.recoveryRekeys) return { ok: false, code: 'rekey_pending' }
      if (isLocked(localState, params.projectId)) return { ok: false, code: 'scope_locked' }
      const teamReplay = await this.withReceiptKeys(ctx, () =>
        this.checkTeamChain(ctx, params.teamId, localState.teamChain),
      )
      // Ensure local project chain is up to date (owner may not be a project member yet!).
      const pulled = await this.pullChain(
        localState.projectChains[params.projectId] ?? [],
        (fromSeq) => http.getProjectChain(params.teamId, params.projectId, fromSeq),
      )
      if (!pulled.ok) return mapHttpError(pulled)
      if (pulled.conflict) {
        await this.raiseScopeAlarm(
          ctx,
          params.teamId,
          localState,
          'chain_conflict',
          'Project history differs.',
          params.projectId,
        )
        return { ok: false, code: 'chain_conflict' }
      }
      const projReplay = await this.withReceiptKeys(ctx, () =>
        this.checkProjectChain(ctx, params.teamId, params.projectId, pulled.chain, teamReplay),
      )
      let projState = projReplay.state

      // Pull & unwrap all historical PK envelopes held by kind 4 so final batch backfills them to the new lead.
      const kind4Id = bytesToUuid(deviceID(kind4))
      const history = await this.fetchAllEnvelopes((fromEpoch) =>
        http.getProjectEnvelopes(params.teamId, params.projectId, kind4Id, fromEpoch),
      )
      if (history.failed) return mapHttpError(history.failed)
      const historicalPks: Record<string, string> = {}
      const { secret } = kind4
      await openEnvelopes(deviceID(kind4), secret, projReplay, history.envelopes, historicalPks)

      const newLeadHex = bytesToHex(uuidToBytes(params.newLeadAccountId))
      const newLeadDevices = [...teamReplay.state.devices.entries()].filter(
        ([, d]) => !d.revoked && d.kind <= 2 && d.account === newLeadHex,
      )

      let batches = 0
      while (true) {
        const batch = await buildProjectEmptyRecoveryBatchCommit({
          projectState: projState,
          teamState: teamReplay.state,
          projectRecoverySeed: yprkSeed,
          newLeadAccountId: params.newLeadAccountId,
        })
        let backfillEnvelopes:
          Array<{ epoch: number; deviceId: string; envelope: string }> | undefined
        if (batch.isFinal && Object.keys(historicalPks).length > 0 && newLeadDevices.length > 0) {
          backfillEnvelopes = []
          for (const [devHex, dev] of newLeadDevices) {
            const devUuid = bytesToUuid(hexToBytes(devHex))
            const sealed = await buildBackfillEnvelopesForDevice(
              projState,
              devUuid,
              dev.kem,
              historicalPks,
              1,
            )
            backfillEnvelopes.push(...sealed)
          }
        }
        const res = await http.appendProjectChain(params.teamId, params.projectId, {
          commit: encodeEnvelopeJson(batch),
          ...(batch.envelopes ? { envelopes: envelopeMapToWire(batch.envelopes) } : {}),
          ...(backfillEnvelopes && backfillEnvelopes.length > 0 ? { backfillEnvelopes } : {}),
        })
        if (!res.ok) return mapHttpError(res)
        projState = batch.nextState
        batches++
        if (batch.isFinal) break
      }
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: { batchesSubmitted: batches } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      yprkSeed.fill(0)
      kind4.signSeed.fill(0)
      kind4.secret.fill(0)
    }
  }

  /** Step 1 of atomic owner transfer: new owner confirms new YTRK & pre-signs transfer-accept. */
  async prepareTransferAccept(params: {
    teamId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<{ expiresAt: string }>> {
    const team = await this.openToSign(params.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 3, params.confirmedGroups)
    if (!draft.ok) return draft
    const teamState = this.replayTeamChain(ctx, params.teamId, localState.teamChain).state
    const oldKind3 = [...teamState.devices.entries()].find(([, d]) => d.kind === 3 && !d.revoked)
    if (!oldKind3 || !teamState.head) {
      draft.seed.fill(0)
      return { ok: false, code: 'validation' }
    }
    const oldKind3Uuid = bytesToUuid(hexToBytes(oldKind3[0]))
    const newKind3 = recovery(draft.seed, 3)
    const signing = toSigningDevice(secrets.device)
    try {
      const signed = signTransferAccept({
        instanceId: ctx.instanceUuid,
        teamId: params.teamId,
        newOwnerAccountId: ctx.accountId,
        oldRecoveryDeviceId: oldKind3Uuid,
        newRecoveryKeys: { sign: newKind3.sign, kem: newKind3.kem },
        acceptDevice: signing,
        issuedTeamHead: teamState.head,
      })
      const postRes = await http.postTransferAccept(params.teamId, {
        acceptDeviceId: secrets.device.deviceId,
        oldRecoveryDeviceId: oldKind3Uuid,
        newSignPk: toBase64(newKind3.sign),
        newKemPk: toBase64(newKind3.kem),
        issuedTeamHead: { seq: teamState.head[0], hash: toBase64(teamState.head[1]) },
        signature: toBase64(signed.signature),
      })
      if (!postRes.ok) return mapHttpError(postRes)

      // Retain ONLY the public keys of the new kind-3 recovery identity (seed is immediately zeroed!).
      secrets.pendingTransferAccept = {
        acceptDeviceId: secrets.device.deviceId,
        oldRecoveryDeviceId: oldKind3Uuid,
        newSignB64: toBase64(newKind3.sign),
        newKemB64: toBase64(newKind3.kem),
        issuedTeamSeq: teamState.head[0],
        issuedTeamHashB64: toBase64(teamState.head[1]),
        expiresAt: postRes.data.expiresAt,
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: { expiresAt: postRes.data.expiresAt } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      draft.seed.fill(0)
      newKind3.signSeed.fill(0)
      newKind3.secret.fill(0)
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  async revokeTransferAccept(teamId: string): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const res = await resolved.http.deleteTransferAccept(teamId)
    if (!res.ok) return mapHttpError(res)
    try {
      const secrets = await readTeamSecrets(
        this.options.userDataPath,
        resolved.ctx.storageKey,
        resolved.ctx.accountId,
        teamId,
        this.options.cipher,
      )
      if (secrets && secrets.pendingTransferAccept) {
        secrets.pendingTransferAccept = null
        await writeTeamSecrets(
          this.options.userDataPath,
          resolved.ctx.storageKey,
          resolved.ctx.accountId,
          teamId,
          this.options.cipher,
          secrets,
        )
      }
    } catch {
      // Ignore keyring error during cancel.
    }
    await this.syncTeam(resolved.ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /** Step 2 of atomic owner transfer: original owner submits `[op 5, op 7, op 6, op 8]` + envelopes. */
  async executeOwnerTransfer(params: {
    teamId: string
    newOwnerAccountId: string
    oldRecoveryCode?: string
  }): Promise<TeamActionResult<{ missingHistoryEpochs: number[] }>> {
    if (params.oldRecoveryCode) {
      const norm = params.oldRecoveryCode.replace(/[\s-]/g, '').toUpperCase()
      if (norm.startsWith('YCRS')) return { ok: false, code: 'offline_only' }
    }
    const team = await this.openToSign(params.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    const acceptsRes = await http.listTransferAccepts(params.teamId)
    if (!acceptsRes.ok) return mapHttpError(acceptsRes)
    const targetAccept = acceptsRes.data.accepts.find(
      (a) => a.accountId === params.newOwnerAccountId,
    )
    if (!targetAccept) return { ok: false, code: 'not_found' }

    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const teamState = teamReplay.state
    const newRecoveryKeys: Keys = {
      sign: fromBase64(targetAccept.newSignPk),
      kem: fromBase64(targetAccept.newKemPk),
    }

    const signing = toSigningDevice(secrets.device)
    let oldKind3Seed: Uint8Array | null = null
    let oldKind3Derived: ReturnType<typeof recovery> | null = null
    try {
      const backfillKeys: Record<string, string> = { ...secrets.teamKeys }
      let commitSigner: SigningDevice = signing
      if (params.oldRecoveryCode) {
        oldKind3Seed = decodeCode(params.oldRecoveryCode, 3)
        oldKind3Derived = recovery(oldKind3Seed, 3)
        const oldKind3Id = bytesToUuid(deviceID(oldKind3Derived))
        const onChainOld = teamState.devices.get(bytesToHex(deviceID(oldKind3Derived)))
        if (!onChainOld || onChainOld.revoked || onChainOld.kind !== 3) {
          return { ok: false, code: 'invalid_code' }
        }
        // Pull old kind-3 historical TK envelopes with pagination so new kind-3 gets full team history.
        const history = await this.fetchAllEnvelopes((fromEpoch) =>
          http.getTeamEnvelopes(params.teamId, oldKind3Id, fromEpoch),
        )
        if (history.failed) return mapHttpError(history.failed)
        await openEnvelopes(
          deviceID(oldKind3Derived),
          oldKind3Derived.secret,
          teamReplay,
          history.envelopes,
          backfillKeys,
        )
        commitSigner = {
          seed: oldKind3Derived.signSeed,
          secret: oldKind3Derived.secret,
          sign: oldKind3Derived.sign,
          kem: oldKind3Derived.kem,
        }
      }
      const built = await buildTeamTransferOwnerCommit({
        state: teamState,
        signer: commitSigner,
        newOwnerAccountId: params.newOwnerAccountId,
        acceptDeviceId: targetAccept.acceptDeviceId,
        acceptSignature: fromBase64(targetAccept.signature),
        newRecoveryKeys,
      })

      const newKind3Id = bytesToUuid(deviceID(newRecoveryKeys))
      const backfill = await buildBackfillEnvelopesForDevice(
        teamState,
        newKind3Id,
        newRecoveryKeys.kem,
        backfillKeys,
        1,
      )
      const coveredEpochs = new Set(backfill.map((b) => b.epoch))
      const missingHistoryEpochs: number[] = []
      for (let e = 1; e <= teamState.epoch; e++) {
        if (!coveredEpochs.has(e)) missingHistoryEpochs.push(e)
      }

      const res = await http.executeTransfer(params.teamId, {
        accountId: params.newOwnerAccountId,
        teamCommit: encodeEnvelopeJson(built),
        teamEnvelopes: envelopeMapToWire(built.envelopes),
        backfillEnvelopes: backfill,
      })
      if (!res.ok) return mapQuotaError(res, 'new_owner_limit')

      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: { missingHistoryEpochs } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
      oldKind3Seed?.fill(0)
      oldKind3Derived?.signSeed.fill(0)
      oldKind3Derived?.secret.fill(0)
    }
  }

  /**
   * Compares the records of the team and of this account's projects with the server's after a
   * restore from a backup, and brings back what the server lost of them, as far as this computer
   * has it. The team goes first, since the commits of a project refer to those of the team.
   */
  async replayRestoreHistory(teamId: string): Promise<TeamActionResult<TeamRestoreReport>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const { secrets, localState } = await this.readLocal(ctx, teamId)
    const report: TeamRestoreReport = { applied: 0, left: [] }
    const replayed = this.replayAll(ctx, http, teamId, secrets, localState, report)
    const failure = await replayed.catch(mapProtocolError)
    // What went back is read again, now that the server lists every project it has again.
    const rolledBack = localState.lockState.reasonCode === 'content_rolled_back'
    const recheck = rolledBack ? { projectId: null } : undefined
    await this.syncTeam(ctx.instanceId, teamId, undefined, recheck)
    return failure ?? { ok: true, data: report }
  }

  /** Fills in `report`. Returns what broke this off, if anything did. */
  private async replayAll(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    secrets: StoredTeamSecrets | null,
    localState: StoredTeamState,
    report: TeamRestoreReport,
  ): Promise<TeamFailure | null> {
    const patient = <R extends { ok: true } | TeamHttpError>(send: () => Promise<R>) =>
      this.unlessBusy(send, REPLAY_WAIT_MAX_S)
    /** A record that the server does not take is only noted, and the next one gets its turn. */
    const compare = async <T>(
      projectId: string | null,
      readPage: (fromSeq: number) => Promise<TeamHttpResult<WireChainResponse>>,
      accept: (chain: PulledChain) => Promise<T | null>,
      send: ReplaySender,
    ): Promise<{ replay: T | null; stopped: TeamFailure | null }> => {
      const own = () =>
        projectId ? (localState.projectChains[projectId] ?? []) : localState.teamChain
      const pulled = await patient(() => this.pullChain(own(), readPage))
      const replay = pulled.ok ? await accept(pulled) : null
      if (pulled.ok && !replay) {
        report.left.push({ projectId, reason: 'conflict' })
        return { replay, stopped: null }
      }
      const replayed: Replayed = pulled.ok
        ? await this.replayChain(own(), pulled.head.seq, (commits) => patient(() => send(commits)))
        : { applied: 0, failed: pulled }
      const { applied, failed, head } = replayed
      report.applied += applied
      const reason = failed ? whyLeft(failed) : replay ? null : 'conflict'
      if (reason) report.left.push({ projectId, reason })
      else if (failed) return { replay, stopped: mapHttpError(failed) }
      // Another computer has brought back more in the meantime, which this one has not seen yet.
      const more = head !== undefined && head >= own().length
      return { replay, stopped: more ? { ok: false, code: 'chain_conflict' } : null }
    }

    const { replay: team, stopped: teamStopped } = await compare(
      null,
      (seq) => http.getTeamChain(teamId, seq),
      (chain) => this.acceptTeamChain(ctx, teamId, localState, chain),
      (commits) => http.replayTeamChain(teamId, commits),
    )
    if (teamStopped || !team || report.left.length > 0) return teamStopped

    const listed = await patient(() => http.listProjects(teamId))
    if (!listed.ok) return mapHttpError(listed)
    const pass = { ctx, teamId, localState, team, behind: false }
    const projectIds = listed.data.projects.map(({ id }) => id)
    for (const projectId of projectIds) {
      const { stopped } = await compare(
        projectId,
        (seq) => http.getProjectChain(teamId, projectId, seq),
        (chain) => this.acceptProjectChain(pass, projectId, chain),
        (commits) => http.replayProjectChain(teamId, projectId, commits),
      )
      if (stopped) return stopped
      // Another computer has brought back more of the team in the meantime.
      if (pass.behind) return { ok: false, code: 'chain_conflict' }
    }

    // The server does not have these, or does not know yet that this account is in them. One that
    // is not shown any more was left earlier, even if its keys and an older record are still here.
    const me = bytesToHex(uuidToBytes(ctx.accountId))
    for (const { projectId } of this.lastDetail(ctx, teamId, secrets)?.projects ?? []) {
      if (projectIds.includes(projectId) || !secrets?.projectKeys[projectId]) continue
      const saved = await this.savedProject(ctx, teamId, projectId, localState)
      if (saved.project && saved.team && active(saved.project.state, saved.team.state, me)) {
        report.left.push({ projectId, reason: 'absent' })
      }
    }
    return null
  }

  /**
   * Shows the server the end of a record, and then sends what it lacks, unless that was all. The
   * end goes first and alone: the server notes how far the record went even when it cannot add
   * that commit yet, so if the rest breaks off half-way nobody takes the record for whole.
   * `known` is the last commit that the server has. It goes along to be compared, and as each one
   * names the one before it, that is enough for all of them.
   */
  private async replayChain(
    chain: readonly StoredChainCommit[],
    known: number,
    send: ReplaySender,
  ): Promise<Replayed> {
    const rows = chain.map((c) => ({
      body: c.bodyB64,
      signature: c.signatureB64,
      receipt: c.receiptB64,
    }))
    if (rows.length === 0) return { applied: 0, failed: null }
    const newest = await send(rows.slice(-1))
    if (newest.ok) {
      return { applied: newest.data.applied, failed: null, head: newest.data.head.seq }
    }
    if (newest.errorCode !== 'chain_conflict') return { applied: 0, failed: newest }
    const most = this.options.replayBatch ?? REPLAY_BATCH_MAX_COMMITS
    let applied = 0
    let head: number | undefined
    const start = chain.findIndex((c) => c.seq === known)
    for (let from = Math.max(0, start); from < rows.length;) {
      let to = from
      let bytes = 0
      while (to < rows.length && to - from < most) {
        const { body, signature, receipt } = rows[to]!
        bytes += body.length + signature.length + receipt.length + 64
        if (to > from && bytes > REPLAY_BATCH_MAX_BYTES) break
        to++
      }
      const res = await send(rows.slice(from, to))
      if (!res.ok) return { applied, failed: res }
      applied += res.data.applied
      head = res.data.head.seq
      from = to
    }
    return { applied, failed: null, head }
  }

  /** Creates a new project atomically (seq 0 genesis + seq 1 type 1 metadata + optional YPRK). */
  async createProject(input: CreateProjectInput): Promise<TeamActionResult<{ projectId: string }>> {
    const name = input.name.trim()
    if (!name || name.length > 128) return { ok: false, code: 'validation' }
    const team = await this.openToSign(input.teamId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    let projectRecoverySeed: Uint8Array | undefined
    if (input.enableProjectRecovery) {
      if (!input.recoveryDraftToken || !input.confirmedGroups) {
        return { ok: false, code: 'invalid_code' }
      }
      const consumed = this.consumeRecoveryDraft(input.recoveryDraftToken, 4, input.confirmedGroups)
      if (!consumed.ok) return consumed
      projectRecoverySeed = consumed.seed
    }

    const projectId = generateUuidV4()
    const teamState = this.replayTeamChain(ctx, input.teamId, localState.teamChain).state
    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildProjectGenesisCommits({
        teamState,
        projectId,
        creatorAccountId: ctx.accountId,
        signer: signing,
        metadataPayload: encodeProjectMetadata({ name, description: input.description }),
        projectRecoverySeed,
      })
      const res = await http.createProject(input.teamId, {
        id: projectId,
        header: toBase64(built.metadataObject.header),
        ciphertext: toBase64(built.metadataObject.ciphertext),
        signature: toBase64(built.metadataObject.signature),
        genesisCommit: encodeEnvelopeJson(built.genesisCommit),
        projectEnvelopes: envelopeMapToWire(built.envelopes),
        publishCommit: encodeEnvelopeJson(built.metadataCommit),
      })
      if (!res.ok) return mapQuotaError(res, 'project_limit')

      secrets.projectKeys[projectId] = { '1': toBase64(built.epochKey) }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        input.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, input.teamId)
      return { ok: true, data: { projectId } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      projectRecoverySeed?.fill(0)
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Grants or updates a project member's role (also supports leaderless owner promotion). */
  async setProjectMemberRole(params: {
    teamId: string
    projectId: string
    accountId: string
    role: ProjectRole
  }): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(params.teamId, params.projectId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay,
    ).state

    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildProjectMemberGrantOrRoleCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        accountId: params.accountId,
        role: params.role,
      })
      const res = await http.putProjectMember(params.teamId, params.projectId, params.accountId, {
        role: params.role,
        projectCommit: encodeEnvelopeJson(built),
        ...(built.envelopes ? { projectEnvelopes: envelopeMapToWire(built.envelopes) } : {}),
      })
      if (!res.ok) return mapHttpError(res)
      if (built.epochKey) {
        secrets.projectKeys[params.projectId] = {
          ...(secrets.projectKeys[params.projectId] ?? {}),
          [String(built.nextState.epoch)]: toBase64(built.epochKey),
        }
        await writeTeamSecrets(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
          params.teamId,
          this.options.cipher,
          secrets,
        )
      }
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Removes a project member and rotates PK (auto-revoking kind 4 if custodian removed). */
  async removeProjectMember(
    teamId: string,
    projectId: string,
    accountId: string,
  ): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(teamId, projectId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      teamId,
      projectId,
      localState.projectChains[projectId] ?? [],
      teamReplay,
    ).state

    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildProjectMemberRevokeCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        accountId,
        reason: 'lead-revoked',
      })
      const res = await http.deleteProjectMember(teamId, projectId, accountId, {
        projectCommit: encodeEnvelopeJson(built),
        projectEnvelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return mapHttpError(res)
      secrets.projectKeys[projectId] = {
        ...(secrets.projectKeys[projectId] ?? {}),
        [String(built.nextState.epoch)]: toBase64(built.epochKey),
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** Adds or rotates a project's `YPRK` (lead only, requires 4-group confirmation). */
  async rotateProjectRecoveryCode(params: {
    teamId: string
    projectId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(params.teamId, params.projectId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 4, params.confirmedGroups)
    if (!draft.ok) return draft
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay,
    ).state

    const signing = toSigningDevice(secrets.device)
    const newKind4 = recovery(draft.seed, 4)
    try {
      const built = await buildProjectRecoveryAddOrRotateCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        custodianAccountId: ctx.accountId,
        newProjectRecoverySeed: draft.seed,
      })
      const backfill = await buildBackfillEnvelopesForDevice(
        projState,
        bytesToUuid(deviceID(newKind4)),
        newKind4.kem,
        secrets.projectKeys[params.projectId] ?? {},
        1,
      )
      const res = await http.appendProjectChain(params.teamId, params.projectId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
        backfillEnvelopes: backfill,
      })
      if (!res.ok) return mapHttpError(res)
      secrets.projectKeys[params.projectId] = {
        ...(secrets.projectKeys[params.projectId] ?? {}),
        [String(built.nextState.epoch)]: toBase64(built.epochKey),
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
        this.options.cipher,
        secrets,
      )
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      draft.seed.fill(0)
      signing.seed.fill(0)
      signing.secret.fill(0)
      newKind4.signSeed.fill(0)
      newKind4.secret.fill(0)
    }
  }

  /** Refresh a competing publication before the user retries. Never sign over an unseen edit. */
  private async publishError(
    ctx: TeamTransportContext,
    err: TeamHttpError,
    { state, accepted }: PublishedRecords,
    type: 1 | 2 | 4 | 5,
    objectId: string,
  ): Promise<TeamFailure> {
    const wentBack = accepted.has(objectKey(type, uuidToBytes(objectId)))
    if (err.fromServer && err.errorCode === 'version_conflict') {
      const read = await this.syncTeam(ctx.instanceId, bytesToUuid(state.team))
      if (!read.ok) return read
      const projectId = state.project && bytesToUuid(state.project)
      const fresh = projectId
        ? read.data.projects.find((p) => p.projectId === projectId)
        : read.data.summary
      if (!wentBack || fresh?.chainSeq !== state.head?.[0]) {
        return { ok: false, code: 'chain_conflict' }
      }
      // An older server still counts bodies rather than publications after a restore.
      return { ok: false, code: 'list_rolled_back' }
    }
    if (wentBack && isConfirmedServerNotFound(err)) return { ok: false, code: 'list_rolled_back' }
    return mapHttpError(err)
  }

  /** Registers or updates a project's signed Git repository locator (type 2 + op 28). */
  async registerProjectRepo(
    input: RegisterRepoInput,
  ): Promise<TeamActionResult<{ repoId: string }>> {
    const normalized = normalizeGitRemoteUrl(input.remoteUrl)
    if (!normalized)
      return { ok: false, code: 'validation', message: 'Invalid Git repository address' }

    const team = await this.openToSign(input.teamId, input.projectId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team
    if (!isGitHostAllowed(normalized.host, ctx.allowedGitHosts)) {
      return {
        ok: false,
        code: 'validation',
        message: 'This Git host is not allowed by your company settings.',
      }
    }

    const teamReplay = this.replayTeamChain(ctx, input.teamId, localState.teamChain)
    const project = this.replayProjectChain(
      ctx,
      input.teamId,
      input.projectId,
      localState.projectChains[input.projectId] ?? [],
      teamReplay,
    )
    if (project.effective?.pauseWrites) return { ok: false, code: 'scope_locked' }
    const projState = project.state

    const pkB64 = secrets.projectKeys[input.projectId]?.[String(projState.epoch)]
    if (!pkB64) return { ok: false, code: 'unauthorized' }
    const existingRepoPub = [...projState.publications.values()].find((p) => p.type === 2)
    const repoId = existingRepoPub
      ? bytesToUuid(existingRepoPub.id)
      : (input.repoId ?? generateUuidV4())

    const signing = toSigningDevice(secrets.device)
    const pk = fromBase64(pkB64)
    try {
      const built = buildProjectPublishControlCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        epochKey: pk,
        objectType: 2,
        objectId: repoId,
        payload: encodeRepoLocator({
          hostType: input.hostType,
          canonicalUrl: normalized.canonicalUrl,
          immutableRepoId: input.immutableRepoId,
          defaultBranch: input.defaultBranch,
          displayName: input.displayName ?? `${normalized.namespace}/${normalized.repoName}`,
        }),
      })
      const commitWire = encodeEnvelopeJson(built)
      const headerB64 = toBase64(built.object.header)
      const ciphertextB64 = toBase64(built.object.ciphertext)
      const signatureB64 = toBase64(built.object.signature)
      const res = existingRepoPub
        ? await http.updateProjectRepo(input.teamId, input.projectId, repoId, {
            header: headerB64,
            ciphertext: ciphertextB64,
            signature: signatureB64,
            commit: commitWire,
          })
        : await http.registerProjectRepo(input.teamId, input.projectId, {
            id: repoId,
            header: headerB64,
            ciphertext: ciphertextB64,
            signature: signatureB64,
            commit: commitWire,
          })
      if (!res.ok) return this.publishError(ctx, res, recordsOf(project, localState), 2, repoId)
      await this.syncTeam(ctx.instanceId, input.teamId)
      return { ok: true, data: { repoId } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
      pk.fill(0)
    }
  }

  /** Inspects a user-chosen local folder against the project's signed repository locator. */
  async inspectLocalRepoFolder(
    teamId: string,
    projectId: string,
    folderPath: string,
  ): Promise<TeamActionResult<LocalRepoBindingRecord>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const detail = this.details.get(teamId)
    const proj = detail?.projects.find((p) => p.projectId === projectId)
    if (!proj?.repo) return { ok: false, code: 'not_found' }
    const inspected = await inspectLocalFolderForRepo(folderPath, proj.repo, {
      allowedGitHosts: resolved.ctx.allowedGitHosts,
    })
    return { ok: true, data: { projectId, ...inspected } }
  }

  /** Binds a verified local folder to a project repository (stored strictly on this computer). */
  async bindLocalRepoFolder(
    teamId: string,
    projectId: string,
    folderPath: string,
  ): Promise<TeamActionResult<LocalRepoBindingRecord>> {
    const inspected = await this.inspectLocalRepoFolder(teamId, projectId, folderPath)
    if (!inspected.ok) return inspected
    if (inspected.data.status !== 'bound' && inspected.data.status !== 'needs-sync') {
      return {
        ok: false,
        code: 'validation',
        message: inspected.data.statusDetail ?? 'Folder does not match this project repository',
      }
    }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const bindings = await readTeamRepoBindings(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
    )
    bindings[projectId] = inspected.data
    await writeTeamRepoBindings(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
      bindings,
    )
    await this.syncTeam(resolved.ctx.instanceId, teamId)
    return { ok: true, data: inspected.data }
  }

  async unbindLocalRepoFolder(teamId: string, projectId: string): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const bindings = await readTeamRepoBindings(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
    )
    delete bindings[projectId]
    await writeTeamRepoBindings(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
      bindings,
    )
    await this.syncTeam(resolved.ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /** Publishes an encrypted plain-text skill or prompt version (type 3; does NOT auto-activate). */
  async publishResourceVersion(
    input: PublishResourceInput,
  ): Promise<TeamActionResult<{ resourceId: string; version: number; digestHex: string }>> {
    const checkPlain = validatePlainTextResource({
      kind: input.kind,
      name: input.name,
      body: input.body,
      summary: input.summary,
    })
    if (!checkPlain.ok) {
      return { ok: false, code: 'validation', message: checkPlain.reason }
    }

    const team = await this.openToSign(
      input.teamId,
      input.scope === 'project' ? input.projectId : null,
    )
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    const teamReplay = this.replayTeamChain(ctx, input.teamId, localState.teamChain)
    const detail = this.details.get(input.teamId)
    const resourceId = input.resourceId ?? generateUuidV4()
    const existingVersions = (detail?.resources ?? []).filter(
      (r) => r.scope === input.scope && r.resourceId === resourceId,
    )
    const nextVersion =
      existingVersions.length > 0 ? Math.max(...existingVersions.map((v) => v.version)) + 1 : 1
    const isNew = existingVersions.length === 0

    const signing = toSigningDevice(secrets.device)
    const rawPayload = encodeResourceVersion({
      kind: input.kind,
      name: input.name,
      body: input.body,
      summary: input.summary,
    })

    let scopeKey: Uint8Array | null = null
    try {
      if (input.scope === 'team') {
        const tkB64 = secrets.teamKeys[String(teamReplay.state.epoch)]
        if (!tkB64) return { ok: false, code: 'unauthorized' }
        scopeKey = fromBase64(tkB64)
        const sealed = sealObject(
          {
            instance: teamReplay.state.instance,
            team: teamReplay.state.team,
            type: 3,
            id: uuidToBytes(resourceId),
            version: nextVersion,
            epoch: teamReplay.state.epoch,
          },
          teamReplay.state,
          undefined,
          deviceID(signing),
          signing.seed,
          scopeKey,
          rawPayload,
        )
        const kindCode: 1 | 2 = input.kind === 'skill' ? 1 : 2
        const res = isNew
          ? await http.createTeamResource(input.teamId, {
              id: resourceId,
              kind: kindCode,
              header: toBase64(sealed.body),
              ciphertext: toBase64(sealed.ciphertext),
              signature: toBase64(sealed.signature),
            })
          : await http.updateTeamResource(input.teamId, resourceId, {
              header: toBase64(sealed.body),
              ciphertext: toBase64(sealed.ciphertext),
              signature: toBase64(sealed.signature),
            })
        if (!res.ok) return mapHttpError(res)
        await this.syncTeam(ctx.instanceId, input.teamId)
        return {
          ok: true,
          data: {
            resourceId,
            version: nextVersion,
            digestHex: bytesToHex(objectDigest(sealed.body, sealed.ciphertext)),
          },
        }
      }

      if (!input.projectId) return { ok: false, code: 'validation' }
      const project = this.replayProjectChain(
        ctx,
        input.teamId,
        input.projectId,
        localState.projectChains[input.projectId] ?? [],
        teamReplay,
      )
      if (project.effective?.pauseWrites) return { ok: false, code: 'scope_locked' }
      const projState = project.state
      const pkB64 = secrets.projectKeys[input.projectId]?.[String(projState.epoch)]
      if (!pkB64) return { ok: false, code: 'unauthorized' }
      scopeKey = fromBase64(pkB64)
      const sealed = sealObject(
        {
          instance: projState.instance,
          team: projState.team,
          project: projState.project,
          type: 3,
          id: uuidToBytes(resourceId),
          version: nextVersion,
          epoch: projState.epoch,
        },
        projState,
        teamReplay.state,
        deviceID(signing),
        signing.seed,
        scopeKey,
        rawPayload,
      )
      const kindCode: 1 | 2 = input.kind === 'skill' ? 1 : 2
      const res = isNew
        ? await http.createProjectResource(input.teamId, input.projectId, {
            id: resourceId,
            kind: kindCode,
            header: toBase64(sealed.body),
            ciphertext: toBase64(sealed.ciphertext),
            signature: toBase64(sealed.signature),
          })
        : await http.updateProjectResource(input.teamId, input.projectId, resourceId, {
            header: toBase64(sealed.body),
            ciphertext: toBase64(sealed.ciphertext),
            signature: toBase64(sealed.signature),
          })
      if (!res.ok) return mapHttpError(res)
      await this.syncTeam(ctx.instanceId, input.teamId)
      return {
        ok: true,
        data: {
          resourceId,
          version: nextVersion,
          digestHex: bytesToHex(objectDigest(sealed.body, sealed.ciphertext)),
        },
      }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
      scopeKey?.fill(0)
    }
  }

  updateProjectMetadata(input: UpdateProjectMetadataInput): Promise<TeamActionResult<void>> {
    return this.publishProjectRecord(input)
  }

  /** Do not require a second edit to publish a restored list, even when it is empty. */
  async republishRestoredList(
    teamId: string,
    projectId: string | null,
    kind: 'activations' | 'withdrawals',
  ): Promise<TeamActionResult<void>> {
    if (kind === 'activations') {
      if (!projectId) return { ok: false, code: 'validation' }
      return this.publishProjectRecord({ teamId, projectId, entries: null })
    }
    return this.publishWithdrawals({ teamId, projectId, scope: projectId ? 'project' : 'team' })
  }

  activateProjectResources(params: {
    teamId: string
    projectId: string
    entries: ActivationTableEntry[]
  }): Promise<TeamActionResult<void>> {
    return this.publishProjectRecord(params)
  }

  /** A confirmed older body may supply content, but the signed chain determines the next number. */
  private async publishProjectRecord(
    params:
      | UpdateProjectMetadataInput
      | { teamId: string; projectId: string; entries: ActivationTableEntry[] | null },
  ): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(params.teamId, params.projectId)
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const project = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay,
    )
    if (project.effective?.pauseWrites) return { ok: false, code: 'scope_locked' }
    const projState = project.state
    const { effective: counted } = project
    const records = recordsOf(project, localState, { team: teamReplay, effective: counted })
    const pkB64 = secrets.projectKeys[params.projectId]?.[String(projState.epoch)]
    if (!pkB64) return { ok: false, code: 'unauthorized' }

    const signing = toSigningDevice(secrets.device)
    const pk = fromBase64(pkB64)
    try {
      let payload: Uint8Array
      const objectType = 'entries' in params ? 4 : 1
      if ('entries' in params) {
        const inUse = entriesInForce(
          secrets.offlineCache?.activations[params.projectId],
          records,
          4,
          params.projectId,
        )
        if (!inUse) return { ok: false, code: 'network' }
        let entries = inUse
        if (params.entries) {
          // The table is written whole. Keep any entries the editor could not show.
          const shown = this.details.get(params.teamId)?.resources ?? []
          const known = new Set([...shown, ...params.entries].map(resourceKey))
          entries = [...params.entries, ...inUse.filter((e) => !known.has(resourceKey(e)))]
        } else if (!records.accepted.has(objectKey(4, uuidToBytes(params.projectId)))) {
          return { ok: false, code: 'rolled_back_changed' }
        }
        payload = encodeActivationTable({ entries })
      } else {
        payload = encodeProjectMetadata(params)
      }
      const built = buildProjectPublishControlCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        epochKey: pk,
        objectType,
        objectId: params.projectId,
        payload,
      })
      const body = {
        header: toBase64(built.object.header),
        ciphertext: toBase64(built.object.ciphertext),
        signature: toBase64(built.object.signature),
        commit: encodeEnvelopeJson(built),
      }
      const res =
        objectType === 1
          ? await http.updateProjectMetadata(params.teamId, params.projectId, body)
          : await http.putProjectActivations(params.teamId, params.projectId, body)
      if (!res.ok) return this.publishError(ctx, res, records, objectType, params.projectId)
      await this.syncTeam(ctx.instanceId, params.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
      pk.fill(0)
    }
  }

  /** Appends a withdrawal entry to the team (op 9) or project (op 28) withdrawal list (type 5). */
  withdrawResourceVersion(input: WithdrawResourceInput): Promise<TeamActionResult<void>> {
    return this.publishWithdrawals(input)
  }

  private async publishWithdrawals(
    input: WithdrawResourceInput | Pick<WithdrawResourceInput, 'teamId' | 'scope' | 'projectId'>,
  ): Promise<TeamActionResult<void>> {
    const team = await this.openToSign(
      input.teamId,
      input.scope === 'project' ? input.projectId : null,
    )
    if (!team.ok) return team
    const { ctx, http, secrets, localState } = team

    const teamReplay = this.replayTeamChain(ctx, input.teamId, localState.teamChain)
    const signing = toSigningDevice(secrets.device)
    let scopeKey: Uint8Array | null = null
    try {
      const target =
        'resourceId' in input
          ? {
              resourceId: input.resourceId,
              scope: input.resourceScope,
              version: input.version,
              reason: input.reason,
              mode: input.mode,
            }
          : null
      // The list is written whole. Building on one that is not the current one would undo what
      // others withdrew, so without it nothing is written.
      const withTarget = (from: string, entries: WithdrawalEntry[]) =>
        withdrawalsForPublication(
          from,
          entries,
          target,
          secrets.withdrawnContent,
          secrets.offlineCache?.detail?.resources ?? [],
          secrets.offlineCache?.activations,
        )
      const saved = secrets.offlineCache?.withdrawals

      if (input.scope === 'team') {
        const records = recordsOf(teamReplay, localState)
        if (!target && !records.accepted.has(objectKey(5, uuidToBytes(input.teamId)))) {
          return { ok: false, code: 'rolled_back_changed' }
        }
        const entries = entriesInForce(saved?.team, records, 5, input.teamId)
        if (!entries) return { ok: false, code: 'network' }
        const tkB64 = secrets.teamKeys[String(teamReplay.state.epoch)]
        if (!tkB64) return { ok: false, code: 'unauthorized' }
        scopeKey = fromBase64(tkB64)
        const built = buildTeamPublishControlCommit({
          state: teamReplay.state,
          signer: signing,
          epochKey: scopeKey,
          payload: encodeWithdrawalList({ entries: withTarget('team', entries) }),
        })
        const res = await http.putTeamWithdrawals(input.teamId, {
          header: toBase64(built.object.header),
          ciphertext: toBase64(built.object.ciphertext),
          signature: toBase64(built.object.signature),
          commit: encodeEnvelopeJson(built),
        })
        if (!res.ok) return this.publishError(ctx, res, records, 5, input.teamId)
      } else {
        if (!input.projectId) return { ok: false, code: 'validation' }
        const project = this.replayProjectChain(
          ctx,
          input.teamId,
          input.projectId,
          localState.projectChains[input.projectId] ?? [],
          teamReplay,
        )
        const { state: projState, effective: counted } = project
        const records = recordsOf(project, localState, { team: teamReplay, effective: counted })
        if (!target && !records.accepted.has(objectKey(5, uuidToBytes(input.projectId)))) {
          return { ok: false, code: 'rolled_back_changed' }
        }
        const entries = entriesInForce(saved?.[input.projectId], records, 5, input.projectId)
        if (!entries) return { ok: false, code: 'network' }
        const pkB64 = secrets.projectKeys[input.projectId]?.[String(projState.epoch)]
        if (!pkB64) return { ok: false, code: 'unauthorized' }
        scopeKey = fromBase64(pkB64)
        const built = buildProjectPublishControlCommit({
          projectState: projState,
          teamState: teamReplay.state,
          signer: signing,
          epochKey: scopeKey,
          objectType: 5,
          objectId: input.projectId,
          payload: encodeWithdrawalList({ entries: withTarget(input.projectId, entries) }),
        })
        const res = await http.putProjectWithdrawals(input.teamId, input.projectId, {
          header: toBase64(built.object.header),
          ciphertext: toBase64(built.object.ciphertext),
          signature: toBase64(built.object.signature),
          commit: encodeEnvelopeJson(built),
        })
        if (!res.ok) return this.publishError(ctx, res, records, 5, input.projectId)
      }
      await this.syncTeam(ctx.instanceId, input.teamId)
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
      scopeKey?.fill(0)
    }
  }

  /**
   * Checks a paused team or project again, from the start of its record. The pause ends once that
   * has passed, and an alarm only when all that the scope shares has come and passed as well. The
   * verified history held here stays, so a shorter or another one on the server still fails.
   */
  resyncScope(teamId: string, projectId?: string | null): Promise<TeamActionResult<void>> {
    return this.checkAgain(teamId, { projectId: projectId ?? null })
  }

  /**
   * Goes on with what the server has left of the shared content after a restore. The user has to
   * have seen all that went back in the team or project, so another list than the one that stands
   * now is not taken. The records have to be whole again first, or more could be missing.
   */
  async acceptRolledBack(
    teamId: string,
    shown: TeamRolledBackItem[],
  ): Promise<TeamActionResult<void>> {
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    const { localState } = await this.readLocal(account, teamId)
    const scopes = [...new Set(shown.map((item) => item.projectId))]
    const standing = scopes.flatMap((projectId) => lockOf(localState, projectId).rolledBack ?? [])
    const lines = (items: readonly TeamRolledBackItem[]) =>
      items.map((i) => [i.projectId, i.kind, i.id, i.known, i.found].join(' ')).sort()
    if (scopes.length === 0 || lines(shown).join('\n') !== lines(standing).join('\n')) {
      return { ok: false, code: 'rolled_back_changed' }
    }
    const projectId = scopes.includes(null) ? null : scopes[0]!
    return this.checkAgain(teamId, { projectId, accepted: standing })
  }

  private async checkAgain(teamId: string, recheck: Recheck): Promise<TeamActionResult<void>> {
    const { projectId } = recheck
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    const saved = async () => (await this.readLocal(account, teamId)).localState
    const wasAlarm = lockOf(await saved(), projectId).level === 'alarm'
    this.passed.delete(teamId)
    const synced = await this.syncTeam(account.instanceId, teamId, undefined, recheck)
    if (!synced.ok) return synced
    let paused = isLocked(await saved(), projectId)
    if (wasAlarm && !paused) {
      // Nothing was signed while it was checked. What waited for that now gets checks of its own.
      await this.syncTeam(account.instanceId, teamId)
      paused = isLocked(await saved(), projectId)
    }
    return paused ? { ok: false, code: 'scope_locked' } : { ok: true, data: undefined }
  }

  /**
   * What tasks need of a project. With `pull` its chains are read on first, in the team's turn.
   * Without it only files are read, so that a page does not wait for a sync or a slow server.
   * `renewReceiptKeys` is for when a task did not check out: the server may have changed those keys
   * as planned, which nothing in the chains has to say. Null for a team this computer does not know.
   */
  openProject(
    teamId: string,
    projectId: string,
    pull = false,
    renewReceiptKeys = false,
  ): Promise<TeamProjectScope | null> {
    const run = this.syncs.project(this.accountOf(teamId), () =>
      this.readProjectScope(teamId, projectId, pull, renewReceiptKeys),
    )
    return pull ? this.exclusive(teamId, run) : run()
  }

  private async readProjectScope(
    teamId: string,
    projectId: string,
    pull: boolean,
    renewReceiptKeys: boolean,
  ): Promise<TeamProjectScope | null> {
    const account = this.accountOf(teamId)
    if (!account) return null
    const { secrets, keysUnread, localState } = await this.readLocal(account, teamId, 'saved')
    if (localState.pendingLeave === null || localState.pendingLeave === projectId) return null
    if (localState.unconfirmedProjectLeaves?.includes(projectId)) return null
    if (localState.pendingLeave) pull = false
    const resolved = await this.resolveTeamContext(teamId)
    const open = resolved?.ctx.accountId === account.accountId ? resolved : null
    const device = secrets?.device ?? null
    const detail =
      (localState.pendingLeave ? secrets?.offlineCache?.detail : this.details.get(teamId)) ?? null
    const scope: TeamProjectScope = {
      account,
      ctx: open?.ctx ?? null,
      failed: null,
      access: 'ready',
      keysUnread,
      chains: null,
      receiptKeys: open ? receiptKeysOf(open.ctx) : [],
      device,
      keys: secrets?.projectKeys[projectId] ?? {},
      names: new Map(Object.entries(localState.cachedMemberNames ?? {})),
      detail,
      teamDir: teamDirPath(
        this.options.userDataPath,
        account.storageKey,
        account.accountId,
        teamId,
      ),
    }
    if (localState.removedInfo) return { ...scope, access: 'no_access' }
    if (secrets?.recoveryRekeys) return { ...scope, access: 'rekey_pending' }
    if (isLocked(localState, projectId)) return { ...scope, access: 'locked' }
    if (!device || localState.method4Confirmation) return { ...scope, access: 'waiting_key' }
    if (!open || scope.receiptKeys.length === 0) return scope

    const { ctx, http } = open
    const read = pull
      ? await this.pullProject(ctx, http, teamId, projectId, localState, renewReceiptKeys)
      : await this.savedProject(ctx, teamId, projectId, localState)
    if (isLocked(localState, projectId)) return { ...scope, access: 'locked' }
    scope.failed = read.failed
    if (read.failed && isServerRefusal(read.failed)) scope.access = 'no_access'
    if (!read.team || !read.project) return scope
    const { team, project } = read
    // Checking the chains may have brought in new ones.
    scope.receiptKeys = receiptKeysOf(ctx)
    scope.chains = {
      team: team.statesBySeq,
      project: project.statesBySeq,
      newestTeam: team.state,
      newestProject: project.state,
    }
    const own = team.state.devices.get(bytesToHex(uuidToBytes(device.deviceId)))
    const me = bytesToHex(uuidToBytes(account.accountId))
    if (!own || own.revoked || !active(project.state, team.state, me)) {
      return { ...scope, access: 'no_access' }
    }
    // Task creation already pulled this project. A stale or absent list is not a reason
    // to wait for a second sync, and the latest version need not be in force.
    const saved = secrets?.offlineCache?.activations[projectId]
    if (pull && saved) {
      const records = recordsOf(project, localState, { team, effective: project.effective })
      const table = publishedAt(records, 4, projectId)
      if (table && saved.source === table.source) {
        scope.resourcesVersion = Math.max(0, ...table.inForce) || null
      }
    }
    const { epoch, recovering } = project.state
    if (secrets && pull && !scope.keys[String(epoch)]) {
      const keys = (secrets.projectKeys[projectId] ??= {})
      const missing: TeamHttpError[] = []
      await this.readKeys(device, project, keys, missing, (fromEpoch) =>
        http.getProjectEnvelopes(teamId, projectId, device.deviceId, fromEpoch),
      )
      scope.keys = keys
      if (keys[String(epoch)]) await this.saveSecrets(account, teamId, secrets)
    }
    const shown = detail?.projects.find((p) => p.projectId === projectId)
    if (!scope.keys[String(epoch)]) scope.access = 'waiting_key'
    else if (recovering || project.effective?.pauseWrites || detail?.summary.restoreReplayMode)
      scope.access = 'writes_paused'
    // Renewed keys come with a new epoch, so what was read of an older one says nothing.
    else if (shown?.rekeyPending && shown.keyEpoch === epoch) scope.access = 'rekey_pending'
    return scope
  }

  /**
   * Reads what a run of a project loads. Null when any part of it is not known to be the newest:
   * without a list just checked nobody can say that nothing in it was withdrawn.
   */
  runContent(teamId: string, projectId: string): Promise<TeamRunContent | null> {
    const run = this.syncs.project<TeamRunContent>(this.accountOf(teamId), async () => {
      const account = this.accountOf(teamId)
      const open = await this.resolveTeamContext(teamId)
      if (!account || open?.ctx.accountId !== account.accountId) return null
      const { ctx, http } = open
      const listed = await http.listTeams()
      if (!listed.ok) return null
      const { teams } = listed.data
      const listedVersion = teams.find((team) => team.id === teamId)?.policyVersion
      if (!listedVersion) return null
      const allowed = await http.getModelOrigins(teamId)
      const synced = await this.syncTeam(account.instanceId, teamId, teams)
      if (!synced.ok) return null
      const { secrets, localState } = await this.readLocal(account, teamId)
      if (secrets?.recoveryRekeys) return null
      const lists = secrets?.offlineCache
      const read = await this.pullProject(ctx, http, teamId, projectId, localState)
      if (!lists || !read.team || !read.project || isLocked(localState, projectId)) return null
      const team = recordsOf(read.team, localState)
      const { effective: counted } = read.project
      const project = recordsOf(read.project, localState, { team: read.team, effective: counted })
      const active = entriesInForce(lists.activations[projectId], project, 4, projectId)
      const byTeam = entriesInForce(lists.withdrawals.team, team, 5, teamId)
      const byProject = entriesInForce(lists.withdrawals[projectId], project, 5, projectId)
      if (!active || !byTeam || !byProject) return null

      const withdrawn = new Map<string, TeamResourceWithdrawalInfo>()
      for (const [entries, fromScope] of [
        [byTeam, 'team'],
        [withdrawnBefore(secrets, 'team', active), 'team'],
        [byProject, 'project'],
        [withdrawnBefore(secrets, projectId, active), 'project'],
      ] as const) {
        for (const { reason, mode, ...version } of entries) {
          const key = resourceKey(version)
          if (withdrawn.has(key) && mode !== 'security-stop') continue
          withdrawn.set(key, { reason, mode, fromScope })
        }
      }
      const table = publishedAt(project, 4, projectId)
      return {
        policyVersion: allowed.ok ? allowed.data.policyVersion : listedVersion,
        modelOrigins: allowed.ok ? allowed.data.modelOrigins : null,
        table: Math.max(0, ...(table?.inForce ?? [])),
        latest: {
          activations: table?.latest ?? 0,
          teamWithdrawals: publishedAt(team, 5, teamId)?.latest ?? 0,
          projectWithdrawals: publishedAt(project, 5, projectId)?.latest ?? 0,
        },
        withdrawn,
        resources: active.map((entry) => {
          const versions = synced.data.resources.filter(
            (r) => r.scope === entry.scope && r.resourceId === entry.resourceId,
          )
          const newest = Math.max(0, ...versions.map((r) => r.version))
          return {
            entry,
            resource:
              versions.find(
                (r) => r.version === entry.version && r.digestHex === entry.digestHex,
              ) ?? null,
            withdrawn: withdrawn.get(resourceKey(entry)) ?? null,
            newerVersion: newest > entry.version ? newest : null,
          }
        }),
      }
    })
    return this.exclusive(teamId, run)
  }

  /** The chains as saved. One that no longer checks out is left to the next sync to report. */
  private async savedProject(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    localState: StoredTeamState,
  ): Promise<{ failed: null; team?: VerifiedReplay; project?: ProjectReplay }> {
    const { teamChain } = localState
    const projectChain = localState.projectChains[projectId] ?? []
    if (!teamChain.length || !projectChain.length) return { failed: null }
    try {
      const team = await this.checkTeamChain(ctx, teamId, teamChain)
      const project = await this.checkProjectChain(ctx, teamId, projectId, projectChain, team)
      return { failed: null, team, project }
    } catch {
      return { failed: null }
    }
  }

  private async pullProject(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    projectId: string,
    localState: StoredTeamState,
    renewReceiptKeys = false,
  ): Promise<{ failed: TeamHttpError | null; team?: VerifiedReplay; project?: ProjectReplay }> {
    const had = [localState.teamChain.length, localState.projectChains[projectId]?.length ?? 0]
    try {
      if (renewReceiptKeys) await this.renewReceiptKeys(ctx)
      // Without any of them nothing can be checked, which is no failed check.
      if (receiptKeysOf(ctx).length === 0) throw new ReceiptKeysUnreadError()
      // A commit made between the two reads leaves the project referring to more than was read.
      for (let attempt = 0; attempt < 2; attempt++) {
        const teamRead = await this.pullChain(localState.teamChain, (seq) =>
          http.getTeamChain(teamId, seq),
        )
        if (!teamRead.ok) return { failed: teamRead }
        const projectRead = await this.pullChain(localState.projectChains[projectId] ?? [], (seq) =>
          http.getProjectChain(teamId, projectId, seq),
        )
        const team = await this.acceptTeamChain(ctx, teamId, localState, teamRead)
        if (!team) return { failed: null }
        if (!projectRead.ok) return { failed: projectRead }
        const pass = { ctx, teamId, localState, team, behind: false }
        const project = await this.acceptProjectChain(pass, projectId, projectRead)
        if (!project) {
          if (pass.behind) continue
          return { failed: null }
        }
        if (had[0] !== teamRead.chain.length || had[1] !== projectRead.chain.length) {
          await this.saveState(ctx, teamId, localState)
        }
        return { failed: null, team, project }
      }
    } catch (err) {
      if (!(err instanceof ReceiptKeysUnreadError)) throw err
      return { failed: { ok: false, status: 0, errorCode: 'network', fromServer: false } }
    }
    return { failed: null }
  }

  /**
   * Takes a team off this computer: one the user was removed from, or one that the server does not
   * have. This deletes its folder, and in the second case the keys in it.
   */
  async dismissRemovedTeam(teamId: string): Promise<TeamActionResult<void>> {
    const account = this.accountOf(teamId)
    if (!account) return { ok: false, code: 'unauthorized' }
    let { localState } = await this.readLocal(account, teamId)
    if (localState.lockState.reasonCode === 'team_missing') {
      // The server may have it again by now, or is being restored and may get it back.
      const synced = await this.syncTeam(account.instanceId, teamId)
      if (!synced.ok && synced.code === 'restore_replay_mode') return synced
      localState = (await this.readLocal(account, teamId)).localState
    }
    if (!localState.removedInfo && localState.lockState.reasonCode !== 'team_missing') {
      return { ok: false, code: 'validation' }
    }
    const { storageKey, accountId } = account
    const { userDataPath, wiped } = this.options
    await deleteTeamLocalDirectory(userDataPath, storageKey, accountId, teamId)
    if (!currentSync()) return { ok: false, code: 'unauthorized' }
    this.forgetTeam(teamId)
    wiped?.(teamId, teamDirPath(userDataPath, storageKey, accountId, teamId))
    this.emit()
    return { ok: true, data: undefined }
  }

  stop(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    for (const draft of this.recoveryDrafts.values()) {
      draft.seed.fill(0)
    }
    this.restoreRetryAt.clear()
    this.recoveryDrafts.clear()
    this.passed.clear()
  }
}

export { isTeamManager, resourceKey }
