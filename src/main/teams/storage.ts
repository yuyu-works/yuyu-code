// Isolated per-(instance, account, team) local vault, verified chain storage, anti-rollback
// version watermarks, and local-only repository bindings.
//
// Security invariant: team private keys, unwrapped TK/PK keys, invite secrets, and SAS nonces
// are strictly protected by the OS keyring via `IdentityCipher` (`desktopCipher`). When the
// keyring is unavailable (including Linux `basic_text`), writes and reads fail closed.

import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  ActivationTableEntry,
  LocalRepoBindingRecord,
  Method4PreviewConfirmation,
  TeamDetailSnapshot,
  TeamDeviceResetNotice,
  TeamFormRequest,
  TeamPostRemovalChecklist,
  TeamRecoveryMode,
  TeamScopeLockState,
  TeamSummary,
  WithdrawalEntry,
} from '@shared/teams'
import { quarantineFile, readJsonFile, writeFileAtomic } from '../json-file'
import type { IdentityCipher } from '../remote-identity'
import { canProtectSecrets } from '../secret-storage'
import { instanceDataDir, instancesRootDir } from '../instances/storage'
import type { TeamHttpClient, WireObjectRecord, WireRekeyTask } from './http'
import { teamFile } from './sync-scope'

const FILE_MODE = 0o600
const DIR_MODE = 0o700

export class KeyringUnavailableError extends Error {
  readonly code = 'keyring_unavailable' as const
  constructor() {
    super('System keyring is required to protect team keys on this computer.')
  }
}

/** A team file that is there but could not be read. Nothing may be written in its place. */
export class TeamFileUnreadableError extends Error {
  readonly code = 'team_file_unreadable' as const
}

export interface StoredTeamDeviceKey {
  deviceId: string
  kind: 1 | 2
  seedB64: string
  secretB64: string
  signB64: string
  kemB64: string
}

export interface StoredPendingEnrollment {
  requestId: string
  deviceId: string
  kind: 1 | 2
  seedB64: string
  secretB64: string
  signB64: string
  kemB64: string
  deviceNonceB64: string
  /**
   * What another device of this account scans. It holds a secret that goes nowhere but into this
   * code. Absent when only a safety code can tell who approves this computer.
   */
  scanCode?: string
  inviteId?: string
  hasLinkMac: boolean
  lockedApproverDeviceId?: string
  lockedApproverNonceB64?: string
  lockedApproverSignB64?: string
  lockedApproverKemB64?: string
  /** The rest of that check, so that its code shows without the server too. */
  lockedCheck?: {
    instanceUuid: string
    approverAccountId: string
    approverName: string | null
    expiresAt: string
  }
  revealed: boolean
  /** The user has said here that the approver has the same code. */
  codeConfirmed?: boolean
  /** The approval is on the chain, and only the user's word on the code is missing. */
  approvalWaits?: boolean
  /** Whether this approval was for the owner, for the notice if the user declines. */
  ownerDevice?: boolean
  expiresAt: string
  /** Set for method-4 invites so post-approval chain verification can compare against preview. */
  method4Preview?: {
    recovery: TeamRecoveryMode
    companyFingerprint: string | null
  }
  /** Team record entry named by a 4-part invite; the record read after approval must hold it. */
  inviteAnchor?: { seq: number; hashB64: string }
  /** Nothing else tells who approves this computer, so the user has to compare a safety code. */
  safetyCodeOnly?: boolean
}

export interface StoredApproverChallenge {
  nonceCommitB64: string
  approverDeviceId: string
  approverNonceB64: string
  createdAt: number
}

export interface StoredInviteSecret {
  secretVB64: string
  targetAccountId: string
  projectId?: string
  nativeLink: string
  fourPartCode: string
  createdAt: number
}

export interface StoredPendingTransferAccept {
  acceptDeviceId: string
  oldRecoveryDeviceId: string
  /** Only public keys of the new kind-3 recovery identity are retained after seed zeroing. */
  newSignB64: string
  newKemB64: string
  issuedTeamSeq: number
  issuedTeamHashB64: string
  expiresAt: string
}

/** A withdrawal list or activation table as last verified. */
export interface StoredList<T> {
  /** The published versions it was read from, so a newer one is not taken for it. */
  source: string
  entries: T[]
  /** Last verified signed list. An accepted older view must not replace the original. */
  original?: WireObjectRecord
}

/**
 * The digest can be filled in while absent. Null means the original was unseen before a
 * restore, so the withdrawal must stay tied to its number.
 */
export type StoredWithdrawal = WithdrawalEntry & { digestHex?: string | null }

export interface StoredOfflineTeamCache {
  /** What was last read, without invite links or safety codes. */
  detail: TeamDetailSnapshot
  /** Signed chain sequence by resource digest, including versions no project has activated. */
  resourceHeads?: Record<string, number>
  /** Keyed by `team` or a project id. */
  withdrawals: Record<string, StoredList<StoredWithdrawal>>
  /** Keyed by project id. */
  activations: Record<string, StoredList<ActivationTableEntry>>
}

/** Only device and team keys survive dispatch. Neither recovery seed is needed to resume. */
export interface StoredPendingRecovery {
  /** Only new proposals can be retried. Never store either recovery code. */
  proposal?: {
    parent: string
    body: Parameters<TeamHttpClient['appendTeamChain']>[1]
  }
  seq: number
  hashB64: string
  device: StoredTeamDeviceKey
  teamKeys: Record<string, string>
  recoveryRekeys: WireRekeyTask[]
}

export interface StoredTeamSecrets {
  version: 1
  device: StoredTeamDeviceKey | null
  pendingEnrollment: StoredPendingEnrollment | null
  approverChallenges: Record<string, StoredApproverChallenge>
  inviteSecrets: Record<string, StoredInviteSecret>
  pendingTransferAccept: StoredPendingTransferAccept | null
  /** Only publication fingerprints and opaque draft IDs, never a recovery code or its seed. */
  pendingProject?: {
    projectId: string
    publications: { hash: string; metadata: string; token?: string; attemptId?: string }[]
  }
  /** Local receipts used by other windows that still have the creation draft open. */
  completedProjectAttempts?: Record<string, { projectId: string; tokenHash?: string }>
  /** Highest withdrawal PUT confirmed here, even if its follow-up sync was offline. */
  writtenWithdrawals?: Record<string, number>
  /** Keep the current device intact until a receipt or the verified chain confirms the replacement. */
  pendingRecovery?: StoredPendingRecovery
  /** Saved with the recovered device. Even an empty reply needs a fresh task check. */
  recoveryRekeys?: WireRekeyTask[]
  /** Map of TK epoch (stringified positive integer) -> base64 32-byte TK_e. */
  teamKeys: Record<string, string>
  /** Map of projectId -> (epoch -> base64 32-byte PK_e). */
  projectKeys: Record<string, Record<string, string>>
  /** Per operation and scope, on this account only. */
  keyLimits?: Record<string, number>
  /** Team epochs left after an own-device approval, scoped to its exact enrollment. */
  teamBackfills?: Record<
    string,
    { sender: string; added: number; epochs: number[]; retryAt: number }
  >
  nextBackfillProject?: string
  /** Per project, the team sequence inspected and inclusive epoch ranges still owed by device. */
  projectBackfills?: Record<
    string,
    {
      through: number
      pending: Record<string, Array<[number, number]>>
      /** Only isolated slot conflicts count. Three defers a slot until a confirmed departure. */
      full?: Record<string, Record<string, number>>
      split?: Record<string, { first: number; size: number }>
      limitedUntil?: number
      retryAt?: number
      retryHead?: string
      delay?: number
      page?: { context: string; cursor: number; held: number[]; retryAt: number }
    }
  >
  /** OS-keyring-encrypted read-only cache for offline viewing; wiped atomically on revocation. */
  offlineCache?: StoredOfflineTeamCache
  /**
   * What a list withdrew of versions that the user then went on without, by
   * `<project id or "team">:<digest>`. Here it is written at once with the lists it is taken from.
   */
  withdrawnContent?: Record<
    string,
    Pick<WithdrawalEntry, 'reason' | 'mode'> & {
      /** Earlier caches kept only a digest. A republished list also needs the original number. */
      target?: Pick<WithdrawalEntry, 'scope' | 'resourceId' | 'version'>
    }
  >
}

export interface StoredChainCommit {
  seq: number
  hashB64: string
  bodyB64: string
  signatureB64: string
  receiptB64: string
}

export interface StoredVersionWatermark {
  version: number
  teamSeq: number
  teamHashB64: string
  projectSeq?: number
  projectHashB64?: string
}

export interface StoredTeamState {
  version: 1
  teamChain: StoredChainCommit[]
  projectChains: Record<string, StoredChainCommit[]>
  /** By `<project id or "team">:<type>:<record id>`. */
  highestVersions: Record<string, StoredVersionWatermark>
  /**
   * What the user agreed to go on with after a restored server had only an older version, by the
   * same names: the newest version known then, and the one that the server had.
   */
  acceptedVersions?: Record<string, { known: number; found: number }>
  lockState: TeamScopeLockState
  projectLockStates: Record<string, TeamScopeLockState>
  method4Confirmation: Method4PreviewConfirmation | null
  deviceResetNotices: TeamDeviceResetNotice[]
  removedInfo: NonNullable<TeamSummary['removedInfo']> | null
  /** A voluntary departure keeps the task run directory but has no removal notice. */
  leftVoluntarily?: true
  /** Written before sending a leave. Null scopes it to the team. No receipt is implied. */
  pendingLeave?: string | null
  /** Missing after a lost reply. A lead's retained keys cannot grant access on their own. */
  unconfirmedProjectLeaves?: string[]
  /** The server confirmed this departure before the local keys could be rewritten. */
  clearingProject?: string
  postRemovalChecklists: TeamPostRemovalChecklist[]
  companyRecoveryNotice: NonNullable<TeamDetailSnapshot['companyRecoveryNotice']> | null
  /** This computer dropped its keys here, so the server may not let it in again on its word. */
  safetyCodeOnly?: boolean
  /** When the server was last being restored and did not have this account in the team, in ms. */
  missingInRestoreAt?: number
  cachedTeamName?: string
  cachedMemberNames?: Record<string, string>
}

export function emptyTeamSecrets(): StoredTeamSecrets {
  return {
    version: 1,
    device: null,
    pendingEnrollment: null,
    approverChallenges: {},
    inviteSecrets: {},
    pendingTransferAccept: null,
    teamKeys: {},
    projectKeys: {},
  }
}

export function emptyTeamState(): StoredTeamState {
  return {
    version: 1,
    teamChain: [],
    projectChains: {},
    highestVersions: {},
    lockState: { level: 'none' },
    projectLockStates: {},
    method4Confirmation: null,
    deviceResetNotices: [],
    removedInfo: null,
    postRemovalChecklists: [],
    companyRecoveryNotice: null,
  }
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  if (process.platform !== 'win32') {
    await chmod(dir, DIR_MODE).catch(() => undefined)
  }
}

function accountStorageKey(accountId: string): string {
  return createHash('sha256').update(accountId, 'utf8').digest('hex').slice(0, 32)
}

function safeTeamIdSegment(teamId: string): string {
  const clean = teamId.trim().toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean)) {
    throw new Error('Invalid teamId for local storage')
  }
  return clean
}

function safeInstanceRoot(userDataPath: string, instanceStorageKey: string): string {
  if (instanceStorageKey === 'official') {
    return join(instancesRootDir(userDataPath), 'official')
  }
  return instanceDataDir(userDataPath, instanceStorageKey)
}

function accountDir(root: string, storageKey: string, accountId: string) {
  return join(safeInstanceRoot(root, storageKey), 'teams', accountStorageKey(accountId))
}

export function teamDirPath(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): string {
  return join(accountDir(userDataPath, instanceStorageKey, accountId), safeTeamIdSegment(teamId))
}

/** Where `../team-tasks/storage` keeps the team's tasks. */
export function teamTasksPath(teamDir: string): string {
  return join(teamDir, 'tasks')
}

/**
 * Which tasks were run on this computer, without a word of what they say. It outlives a removal, as
 * the folders that the runs worked in do: their member can still find them and delete them.
 */
export function teamTaskRunsPath(teamDir: string): string {
  return join(teamDir, 'task-runs')
}

/** Lists locally persisted team UUIDs for an (instance, account) so offline restarts restore cached teams. */
export async function listLocalTeamIds(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
): Promise<string[]> {
  const acctDir = accountDir(userDataPath, instanceStorageKey, accountId)
  try {
    const entries = await readdir(acctDir, { withFileTypes: true })
    return entries
      .filter(
        (e) =>
          e.isDirectory() &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(e.name),
      )
      .map((e) => e.name)
  } catch {
    return []
  }
}

function secretsPath(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): string {
  return join(teamDirPath(userDataPath, instanceStorageKey, accountId, teamId), 'secrets.enc.json')
}

function statePath(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): string {
  return join(teamDirPath(userDataPath, instanceStorageKey, accountId, teamId), 'state.json')
}

function bindingsPath(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): string {
  return join(
    teamDirPath(userDataPath, instanceStorageKey, accountId, teamId),
    'repo-bindings.json',
  )
}

async function ensureTeamDirHierarchy(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId?: string,
): Promise<string> {
  const root = instancesRootDir(userDataPath)
  await ensurePrivateDir(root)
  const instDir = safeInstanceRoot(userDataPath, instanceStorageKey)
  await ensurePrivateDir(instDir)
  const teamsDir = join(instDir, 'teams')
  await ensurePrivateDir(teamsDir)
  const acctDir = join(teamsDir, accountStorageKey(accountId))
  await ensurePrivateDir(acctDir)
  if (teamId === undefined) return acctDir
  const dir = join(acctDir, safeTeamIdSegment(teamId))
  await ensurePrivateDir(dir)
  return dir
}

/**
 * Reads a team file. One that is damaged is moved aside, so that a later write cannot destroy what
 * is left of it. One that the disk refuses throws: it says nothing about what it holds.
 */
export async function readTeamFile(
  file: string,
  valid: (value: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown> | 'missing' | 'damaged'> {
  const read = await readJsonFile(file)
  if (read.kind === 'missing') return 'missing'
  if (read.kind === 'failed') {
    throw new TeamFileUnreadableError(read.reason)
  }
  if (read.kind === 'ok' && typeof read.value === 'object' && read.value !== null) {
    const value = read.value as Record<string, unknown>
    if (typeof value.version === 'number' && value.version > 1) {
      throw new TeamFileUnreadableError('Written by a newer version of Yuyu Code')
    }
    if (value.version === 1 && valid(value)) return value
  }
  await quarantineFile(file)
  return 'damaged'
}

// Keep an unconfirmed creation beside the team folders. Listing local teams must not
// publish it, even if the app restarts offline. A damaged record is not an empty slot.
export const creationFile = teamFile(
  async (
    root: string,
    storageKey: string,
    accountId: string,
    cipher: IdentityCipher,
    value?: string | null,
  ): Promise<string | null> => {
    const file = join(accountDir(root, storageKey, accountId), 'creating.enc.json')
    if (value === null) {
      await rm(file, { force: true })
      return null
    }
    if (value !== undefined) {
      if (!(await canProtectSecrets(cipher))) throw new KeyringUnavailableError()
      await ensureTeamDirHierarchy(root, storageKey, accountId)
      await seal(file, cipher, value)
      return null
    }
    const read = await readJsonFile(file)
    if (read.kind === 'missing') return null
    const envelope = read.kind === 'ok' ? (read.value as Record<string, unknown>) : null
    if (envelope?.version !== 1 || typeof envelope.ciphertext !== 'string')
      throw new TeamFileUnreadableError('Cannot read team creation')
    return unseal(cipher, envelope.ciphertext)
  },
)

// A draft never rewrites the team's keys or its pending creation. Project drafts share a
// directory so that leaving one project can erase all its unfinished publications at once.
export const clearProjectDrafts = teamFile(
  (root: string, storageKey: string, accountId: string, teamId: string, projectId: string) => {
    const dir = teamDirPath(root, storageKey, accountId, teamId)
    return rm(join(dir, 'drafts', safeTeamIdSegment(projectId)), { recursive: true, force: true })
  },
)

export const formDraftFile = teamFile(
  async (
    root: string,
    storageKey: string,
    accountId: string,
    cipher: IdentityCipher,
    input: TeamFormRequest,
  ): Promise<string | null> => {
    const { teamId, projectId, resourceId, form, values, discard } = input
    const account = accountDir(root, storageKey, accountId)
    const dir = teamId
      ? join(
          account,
          safeTeamIdSegment(teamId),
          'drafts',
          projectId ? safeTeamIdSegment(projectId) : 'team',
        )
      : account
    const file = join(dir, (resourceId ? safeTeamIdSegment(resourceId) : form) + '.enc.json')
    if (values && !discard) {
      if (!(await canProtectSecrets(cipher))) throw new KeyringUnavailableError()
      await ensureTeamDirHierarchy(root, storageKey, accountId, teamId)
      if (teamId) await ensurePrivateDir(dir)
      await seal(file, cipher, JSON.stringify(values))
      return null
    }
    const read = await readTeamFile(file, (entry) => typeof entry.ciphertext === 'string')
    if (read === 'damaged') throw new TeamFileUnreadableError('Damaged team draft')
    if (read === 'missing') return null
    const saved = await unseal(cipher, read.ciphertext as string)
    // A later edit in a reopened form belongs to a different submission.
    if (discard && values && saved === JSON.stringify(values)) await rm(file, { force: true })
    return discard ? null : saved
  },
)

/** Reads encrypted team secrets from disk; fails closed when keyring protection is unavailable. */
export const readTeamSecrets = teamFile(readTeamSecretsOnDisk)

async function readTeamSecretsOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
  cipher: IdentityCipher,
): Promise<StoredTeamSecrets | null> {
  const file = secretsPath(userDataPath, instanceStorageKey, accountId, teamId)
  const envelope = await readTeamFile(file, (value) => typeof value.ciphertext === 'string')
  if (envelope === 'missing' || envelope === 'damaged') return null
  const plain = await unseal(cipher, envelope.ciphertext as string)
  return { ...emptyTeamSecrets(), ...(JSON.parse(plain) as StoredTeamSecrets) }
}

async function unseal(cipher: IdentityCipher, ciphertext: string) {
  if (!(await canProtectSecrets(cipher))) throw new KeyringUnavailableError()
  try {
    return (await cipher.decrypt(Buffer.from(ciphertext, 'base64'))).result
  } catch {
    // A keyring can report support and still refuse this one item.
    throw new KeyringUnavailableError()
  }
}

/**
 * Encrypts and atomically writes team secrets using the OS keyring. Never writes plaintext.
 * `unread` says that the keyring would not open the ones saved before. It may open them later, so
 * they are moved aside.
 */
export const writeTeamSecrets = teamFile(writeTeamSecretsOnDisk)

async function writeTeamSecretsOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
  cipher: IdentityCipher,
  secrets: StoredTeamSecrets,
  unread = false,
): Promise<void> {
  if (!(await canProtectSecrets(cipher))) {
    throw new KeyringUnavailableError()
  }
  await ensureTeamDirHierarchy(userDataPath, instanceStorageKey, accountId, teamId)
  await seal(
    secretsPath(userDataPath, instanceStorageKey, accountId, teamId),
    cipher,
    JSON.stringify(secrets),
    unread,
  )
}

async function seal(file: string, cipher: IdentityCipher, value: string, unread = false) {
  const encrypted = await cipher.encrypt(value)
  if (unread) await quarantineFile(file)
  await writeFileAtomic(
    file,
    `${JSON.stringify({ version: 1, ciphertext: encrypted.toString('base64') })}\n`,
    FILE_MODE,
  )
}

export const readTeamState = teamFile(readTeamStateOnDisk)

async function readTeamStateOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): Promise<StoredTeamState> {
  const file = statePath(userDataPath, instanceStorageKey, accountId, teamId)
  const value = await readTeamFile(file, () => true)
  if (value === 'missing') return emptyTeamState()
  if (value === 'damaged') {
    // The verified history and version marks went with it, so nothing is trusted before a resync.
    const locked: StoredTeamState = {
      ...emptyTeamState(),
      safetyCodeOnly: true,
      lockState: { level: 'locked', reasonCode: 'state_damaged' },
    }
    await writeTeamState(userDataPath, instanceStorageKey, accountId, teamId, locked)
    return locked
  }
  const { clearingKeys, ...saved } = value
  const state = { ...emptyTeamState(), ...(saved as Partial<StoredTeamState>) }
  const unfinished = 'clearingKeys' in value && clearingKeys !== false
  if (unfinished) {
    // Keep the marker on disk until every copy is gone, even if cleanup is interrupted again.
    await clearTeamFiles(secretsPath(userDataPath, instanceStorageKey, accountId, teamId))
  }
  const damaged = state.lockState?.reasonCode === 'state_damaged'
  const restrict = unfinished || (damaged && state.safetyCodeOnly !== true)
  if (restrict) state.safetyCodeOnly = true
  const lock = state.lockState
  const legacyAlarm = lock?.level === 'alarm' && !lock.alarmId
  if (legacyAlarm) lock.alarmId = randomUUID()
  if (restrict || legacyAlarm) {
    await writeTeamState(userDataPath, instanceStorageKey, accountId, teamId, state)
  }
  return state
}

export const writeTeamState = teamFile(writeTeamStateOnDisk)

async function writeTeamStateOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
  state: StoredTeamState & { clearingKeys?: true },
): Promise<void> {
  await ensureTeamDirHierarchy(userDataPath, instanceStorageKey, accountId, teamId)
  const file = statePath(userDataPath, instanceStorageKey, accountId, teamId)
  await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, FILE_MODE)
}

export const readTeamRepoBindings = teamFile(readTeamRepoBindingsOnDisk)

async function readTeamRepoBindingsOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): Promise<Record<string, LocalRepoBindingRecord>> {
  const file = bindingsPath(userDataPath, instanceStorageKey, accountId, teamId)
  const raw = await readJsonFile(file)
  if (raw.kind === 'missing') return {}
  if (raw.kind === 'failed') {
    throw new TeamFileUnreadableError(raw.reason)
  }
  if (
    raw.kind === 'ok' &&
    typeof raw.value === 'object' &&
    raw.value !== null &&
    !Array.isArray(raw.value)
  ) {
    return raw.value as Record<string, LocalRepoBindingRecord>
  }
  await quarantineFile(file)
  return {}
}

export const writeTeamRepoBindings = teamFile(writeTeamRepoBindingsOnDisk)

async function writeTeamRepoBindingsOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
  bindings: Record<string, LocalRepoBindingRecord>,
): Promise<void> {
  await ensureTeamDirHierarchy(userDataPath, instanceStorageKey, accountId, teamId)
  const file = bindingsPath(userDataPath, instanceStorageKey, accountId, teamId)
  await writeFileAtomic(file, `${JSON.stringify(bindings, null, 2)}\n`, FILE_MODE)
}

/**
 * Deletes all device keys, unwrapped TK/PK keys, invite secrets, tasks, and decrypted caches for a
 * single team, without touching any other team or instance. After a removal, `removedInfo` and the
 * team's name stay for the notice until the user dismisses the team from their list.
 */
export const wipeTeamSecretsAndCache = teamFile(wipeTeamSecretsAndCacheOnDisk)

async function wipeTeamSecretsAndCacheOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
  removedInfo: StoredTeamState['removedInfo'],
  stopped?: StoredTeamState,
): Promise<StoredTeamState> {
  const path = [userDataPath, instanceStorageKey, accountId, teamId] as const
  const previous = stopped ?? (await readTeamState(...path).catch(() => emptyTeamState()))
  const nextState: StoredTeamState = {
    ...(stopped ?? emptyTeamState()),
    safetyCodeOnly: true,
    // A later membership removal supersedes a notice about just this computer.
    removedInfo:
      removedInfo && previous.removedInfo?.deviceRevoked === removedInfo.deviceRevoked
        ? (previous.removedInfo ?? removedInfo)
        : removedInfo,
    ...(previous.cachedTeamName ? { cachedTeamName: previous.cachedTeamName } : {}),
  }
  await writeTeamState(...path, { ...nextState, clearingKeys: true })
  await clearTeamFiles(secretsPath(...path))
  await writeTeamState(...path, nextState)
  return nextState
}

async function clearTeamFiles(file: string): Promise<void> {
  await rm(file, { force: true })
  // A damaged copy moved aside and an unfinished write hold the same keys.
  for (const name of await readdir(dirname(file))) {
    if (name.startsWith('secrets.enc')) await rm(join(dirname(file), name), { force: true })
  }
  await rm(join(dirname(file), 'drafts'), { recursive: true, force: true })
  await rm(teamTasksPath(dirname(file)), { recursive: true, force: true })
}

/** Completely removes a dismissed team's local directory (secrets, state, and local bindings). */
export const deleteTeamLocalDirectory = teamFile(deleteTeamLocalDirectoryOnDisk)

async function deleteTeamLocalDirectoryOnDisk(
  userDataPath: string,
  instanceStorageKey: string,
  accountId: string,
  teamId: string,
): Promise<void> {
  await rm(teamDirPath(userDataPath, instanceStorageKey, accountId, teamId), {
    recursive: true,
    force: true,
  })
}
