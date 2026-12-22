// Main-process TeamManager orchestrating the v5.1 team key protocol:
// team/project lifecycle, device enrollment (QR, commitment-reveal SAS, 4-part directed links),
// envelope handoff & lazy backfill, automatic shrink-only rekey, YTRK/YPRK recovery & batched
// empty-project recovery, atomic owner transfer, backup restore replay, local repository binding,
// and plain-text resource publishing/activation/withdrawal.

import { equalBytes } from '@noble/ciphers/utils.js'
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js'
import {
  decodeCanonicalBase64Key32,
  parseNativeTeamInviteDeepLink,
  parseTeamInviteLink,
  type InstanceCompanyRecoveryKey,
} from '@shared/instances'
import { bytes as cborBytes, decode, map as cborMap, ProtocolError } from '@shared/team-crypto/cbor'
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
import { openEnvelope, sealEnvelope } from '@shared/team-crypto/envelope'
import {
  confirmCode,
  decodeCode,
  enrollMac,
  fingerprint,
  nonceCommit,
  parseInvite,
  recovery,
  recoveryCode,
  safetyCode,
  signEnrollment,
  verifyEnrollment,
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
import {
  decryptObject,
  objectDigest,
  rewrap,
  sealObject,
  unwrapDEK,
  verifyObject,
  verifyRewrap,
  wrapAAD,
} from '@shared/team-crypto/object'
import {
  deviceID,
  digest,
  generateDevice,
  head as parseHead,
  keyCheck,
  type Head,
  type Keys,
} from '@shared/team-crypto/suite'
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
  type CreateInviteInput,
  type CreateProjectInput,
  type CreateTeamInput,
  type DecryptedRepoLocator,
  type DecryptedResourceVersion,
  type LocalRepoBindingRecord,
  type LocalRepoCandidate,
  type MyPendingEnrollmentView,
  type PreparedRecoveryCode,
  type ProjectRole,
  type PublishResourceInput,
  type RegisterRepoInput,
  type SigningDevice,
  type TeamActionResult,
  type TeamDetailSnapshot,
  type TeamDeviceKind,
  type TeamDeviceRecord,
  type TeamEnrollmentRequestView,
  type TeamErrorCode,
  type TeamInviteRecord,
  type TeamMemberRecord,
  type TeamPendingTransferAcceptView,
  type TeamPostRemovalChecklist,
  type TeamProjectMemberRecord,
  type TeamProjectSummary,
  type TeamRecoveryMode,
  type TeamRole,
  type TeamScopeLockState,
  type TeamsSnapshot,
  type TeamSummary,
  type WithdrawResourceInput,
} from '@shared/teams'
import type { InstanceFetch } from '../instances/tls'
import type { IdentityCipher } from '../remote-identity'
import { canProtectSecrets } from '../secret-storage'
import {
  TeamHttpClient,
  type TeamHttpError,
  type WireEnvelopeRecord,
  type WireObjectRecord,
  type WireRekeyTask,
  type WireTeamSummary,
} from './http'
import { inspectLocalFolderForRepo, scanCandidateFoldersForRepo } from './repo-binding'
import {
  deleteTeamLocalDirectory,
  emptyTeamSecrets,
  KeyringUnavailableError,
  listLocalTeamIds,
  readTeamRepoBindings,
  readTeamSecrets,
  readTeamState,
  wipeTeamSecretsAndCache,
  writeTeamRepoBindings,
  writeTeamSecrets,
  writeTeamState,
  type StoredChainCommit,
  type StoredTeamDeviceKey,
  type StoredTeamSecrets,
  type StoredTeamState,
} from './storage'

export interface TeamLogger {
  info(message: string, meta?: Record<string, unknown>): void
  warn(message: string, meta?: Record<string, unknown>): void
  error(message: string, meta?: Record<string, unknown>): void
}

export interface TeamTransportContext {
  /** Registry key (`'official'` or saved instance UUID). */
  instanceId: string
  /** Server installation UUIDv4 used in the team key protocol. */
  instanceUuid: string
  /** Storage folder key (`'official'` or 32-char hex storageKey). */
  storageKey: string
  origin: string
  name: string
  mode: 'hosted' | 'self-hosted'
  egress: 'hosted' | 'internal'
  recovery: 'members-only' | 'company-optional'
  receiptPk?: string
  receiptVerifyKeys?: string[]
  companyRecoveryKey?: InstanceCompanyRecoveryKey
  allowedGitHosts?: string[]
  allowedModelEndpoints?: string[]
  accountId: string
  accountName: string | null
  instanceAdmin: boolean
  bearer: string
  fetcher: InstanceFetch
}

export interface TeamManagerOptions {
  userDataPath: string
  cipher: IdentityCipher
  resolveTransport: (instanceId: string) => Promise<TeamTransportContext | null>
  listSignedInInstanceIds: () => string[]
  changed: (snapshot: TeamsSnapshot) => void
  log: TeamLogger
  /** Max auto-rekey jitter in ms (default 3000ms per protocol; set 0 in deterministic tests). */
  rekeyJitterMs?: number
  now?: () => number
}

interface RecoveryDraft {
  kind: 3 | 4
  seed: Uint8Array
  code: string
  verifyGroups: PreparedRecoveryCode['verifyGroups']
  createdAt: number
}

interface VerifiedReplay {
  state: State
  verified: Verified[]
  accountBySeq: Map<number, Uint8Array | undefined>
  keyCheckByEpoch: Map<number, Uint8Array>
  statesBySeq: Map<number, State>
  publicationsByVersion: Map<string, Map<number, Publication>>
  allDevicesResetAccounts: Set<string>
  companyTransferNotice: { fromHex: string; toHex: string; seq: number } | null
}

const DRAFT_TTL_MS = 15 * 60_000
const REPLAY_BATCH_MAX_COMMITS = 500
const REPLAY_BATCH_MAX_BYTES = 1_800_000
const BACKFILL_BATCH_MAX = 500

function isConfirmedServerNotFound(err: TeamHttpError): boolean {
  return (err.fromServer && err.status === 404) || err.errorCode === 'version_rollback'
}

function mapHttpError(err: TeamHttpError): TeamActionResult<never> {
  if (err.errorCode === 'rekey_pending')
    return { ok: false, code: 'rekey_pending', message: err.message }
  if (err.errorCode === 'restore_replay_mode') {
    return { ok: false, code: 'restore_replay_mode', message: err.message }
  }
  if (err.errorCode === 'chain_conflict')
    return { ok: false, code: 'chain_conflict', message: err.message }
  if (err.errorCode === 'last_lead') {
    return { ok: false, code: 'last_lead', projectIds: err.projectIds, message: err.message }
  }
  if (err.status === 401 || err.status === 403 || err.errorCode === 'commit_forbidden') {
    return { ok: false, code: 'unauthorized', message: err.message }
  }
  if (err.status === 404) return { ok: false, code: 'not_found', message: err.message }
  if (err.status === 0 || err.errorCode === 'network') {
    return { ok: false, code: 'network', message: err.message }
  }
  return { ok: false, code: 'service', message: err.message ?? err.errorCode }
}

function mapProtocolError(err: unknown): TeamActionResult<never> {
  if (err instanceof KeyringUnavailableError) return { ok: false, code: 'keyring_unavailable' }
  if (err instanceof ProtocolError) {
    if (err.code === 'offline_only') return { ok: false, code: 'offline_only' }
    if (err.code === 'commit_forbidden') return { ok: false, code: 'unauthorized' }
    if (err.code === 'chain_conflict') return { ok: false, code: 'chain_conflict' }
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

function encodeEnvelopeJson(commit: { body: Uint8Array; signature: Uint8Array }) {
  return {
    body: toBase64(commit.body),
    signature: toBase64(commit.signature),
  }
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

export class TeamManager {
  private activeTeamId: string | null = null
  private keyringAvailable = true
  private details = new Map<string, TeamDetailSnapshot>()
  /** Maps teamId -> owning instanceId for quick command routing. */
  private teamInstances = new Map<string, string>()
  /** Ephemeral in-memory cache of one-time web invite links returned by `POST T/invites`. */
  private recentInviteLinks = new Map<string, string>()
  /** Ephemeral recovery code seeds kept strictly in memory until confirmed or cancelled. */
  private recoveryDrafts = new Map<string, RecoveryDraft>()
  private readonly now: () => number
  private readonly rekeyJitterMs: number

  constructor(private readonly options: TeamManagerOptions) {
    this.now = options.now ?? Date.now
    this.rekeyJitterMs = options.rekeyJitterMs ?? 3_000
  }

  private emit(): void {
    this.options.changed(this.snapshot())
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
      teams,
      byTeamId,
    }
  }

  setActiveTeam(teamId: string | null): TeamsSnapshot {
    this.activeTeamId = teamId && this.details.has(teamId) ? teamId : null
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

  /** Replays stored commits with mandatory receipt verification to derive authoritative chain state. */
  private replayTeamChain(
    ctx: TeamTransportContext,
    teamId: string,
    commits: readonly StoredChainCommit[],
  ): VerifiedReplay {
    const mode: 1 | 2 = ctx.mode === 'hosted' ? 1 : 2
    const receiptPks = receiptKeysOf(ctx)
    if (commits.length > 0 && receiptPks.length === 0) {
      throw new ProtocolError('invalid_receipt')
    }
    let state = initial(
      { instance: uuidToBytes(ctx.instanceUuid), team: uuidToBytes(teamId) },
      mode,
    )
    const verified: Verified[] = []
    const accountBySeq = new Map<number, Uint8Array | undefined>()
    const keyCheckByEpoch = new Map<number, Uint8Array>()
    const statesBySeq = new Map<number, State>()
    const publicationsByVersion = new Map<string, Map<number, Publication>>()
    const hadRevokedAllDevices = new Set<string>()
    const allDevicesResetAccounts = new Set<string>()
    let companyTransferNotice: VerifiedReplay['companyTransferNotice'] = null

    for (const row of commits) {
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

      // Enforce discovery mode & recovery consistency at genesis (§8.5).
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
            const byVer = publicationsByVersion.get(pk) ?? new Map<number, Publication>()
            byVer.set(op.version, pub)
            publicationsByVersion.set(pk, byVer)
          }
        }
      }

      // Detect §8.4 kind-5 company recovery owner transfer for prominent member notice.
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

      // Detect §4.5 full device replacement (member had >=1 device, then 0 active devices, then added via 3/4/5).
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
      accountBySeq.set(parsed.seq, signerAccount)
      statesBySeq.set(parsed.seq, next)
      if (next.epoch > 0 && next.check) {
        keyCheckByEpoch.set(next.epoch, next.check)
      }
      state = next
    }

    return {
      state,
      verified,
      accountBySeq,
      keyCheckByEpoch,
      statesBySeq,
      publicationsByVersion,
      allDevicesResetAccounts,
      companyTransferNotice,
    }
  }

  private replayProjectChain(
    ctx: TeamTransportContext,
    teamId: string,
    projectId: string,
    commits: readonly StoredChainCommit[],
    teamStatesBySeq: Map<number, State>,
    teamVerified: Verified[],
  ): {
    state: State
    verified: Verified[]
    keyCheckByEpoch: Map<number, Uint8Array>
    statesBySeq: Map<number, State>
    publicationsByVersion: Map<string, Map<number, Publication>>
  } {
    const mode: 1 | 2 = ctx.mode === 'hosted' ? 1 : 2
    const receiptPks = receiptKeysOf(ctx)
    if (commits.length > 0 && receiptPks.length === 0) {
      throw new ProtocolError('invalid_receipt')
    }
    let state = initial(
      {
        instance: uuidToBytes(ctx.instanceUuid),
        team: uuidToBytes(teamId),
        project: uuidToBytes(projectId),
      },
      mode,
    )
    const verified: Verified[] = []
    const keyCheckByEpoch = new Map<number, Uint8Array>()
    const statesBySeq = new Map<number, State>()
    const publicationsByVersion = new Map<string, Map<number, Publication>>()

    for (const row of commits) {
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
      const teamSnapshot = teamStatesBySeq.get(teamRefSeq)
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
            const byVer = publicationsByVersion.get(pk) ?? new Map<number, Publication>()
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
    }

    // Touch teamVerified length to keep signature clear for callers computing effective().
    void teamVerified
    return { state, verified, keyCheckByEpoch, statesBySeq, publicationsByVersion }
  }

  /** Fetches all team envelopes for a device by following `nextEpoch` pagination. */
  private async fetchAllTeamEnvelopes(
    http: TeamHttpClient,
    teamId: string,
    deviceId: string,
    startEpoch = 1,
  ): Promise<WireEnvelopeRecord[]> {
    const out: WireEnvelopeRecord[] = []
    let cursor = startEpoch
    while (true) {
      const res = await http.getTeamEnvelopes(teamId, deviceId, cursor)
      if (!res.ok) break
      out.push(...res.data.envelopes)
      const next = res.data.nextEpoch
      if (next === undefined || next <= cursor || res.data.envelopes.length === 0) break
      cursor = next
    }
    return out
  }

  /** Fetches all project envelopes for a device by following `nextEpoch` pagination. */
  private async fetchAllProjectEnvelopes(
    http: TeamHttpClient,
    teamId: string,
    projectId: string,
    deviceId: string,
    startEpoch = 1,
  ): Promise<WireEnvelopeRecord[]> {
    const out: WireEnvelopeRecord[] = []
    let cursor = startEpoch
    while (true) {
      const res = await http.getProjectEnvelopes(teamId, projectId, deviceId, cursor)
      if (!res.ok) break
      out.push(...res.data.envelopes)
      const next = res.data.nextEpoch
      if (next === undefined || next <= cursor || res.data.envelopes.length === 0) break
      cursor = next
    }
    return out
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
  ): Promise<import('./http').TeamHttpResult<WireObjectRecord>> {
    const readType = (ver?: number) => {
      if (type === 5 && !projectId) return http.getTeamWithdrawals(teamId, ver)
      if (!projectId) return http.getTeamWithdrawals(teamId, ver)
      if (type === 1) return http.getProjectMetadata(teamId, projectId, ver)
      if (type === 2) return http.getProjectRepo(teamId, projectId, objectId, ver)
      if (type === 4) return http.getProjectActivations(teamId, projectId, ver)
      return http.getProjectWithdrawals(teamId, projectId, ver)
    }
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

  private async raiseScopeAlarm(
    ctx: TeamTransportContext,
    _http: TeamHttpClient,
    teamId: string,
    localState: StoredTeamState,
    reasonCode: string,
    messageText: string,
    projectId?: string,
    head?: Head,
  ): Promise<void> {
    const lock: TeamScopeLockState = {
      level: 'alarm',
      reasonCode,
      message: messageText,
      detectedAt: this.now(),
    }
    if (projectId) {
      localState.projectLockStates[projectId] = lock
    } else {
      localState.lockState = lock
    }
    await writeTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      localState,
    )
    const existingDetail = this.details.get(teamId)
    if (existingDetail) {
      if (projectId) {
        const nextProjects = existingDetail.projects.map((p) =>
          p.projectId === projectId ? { ...p, lockState: lock } : p,
        )
        this.details.set(teamId, { ...existingDetail, projects: nextProjects })
      } else {
        const nextSummary = { ...existingDetail.summary, lockState: lock }
        this.details.set(teamId, { ...existingDetail, summary: nextSummary })
      }
      this.emit()
    }
    this.options.log.warn('Team security alarm triggered', {
      teamId,
      projectId,
      reasonCode,
      headSeq: head?.[0],
    })
  }

  /** Creates a new team with verified 4-group YTRK backup, genesis commit, and epoch-1 envelopes. */
  async createTeam(input: CreateTeamInput): Promise<TeamActionResult<{ teamId: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const name = input.name.trim()
    if (!name || name.length > 100)
      return { ok: false, code: 'validation', message: 'Invalid team name' }

    const ctx = await this.options.resolveTransport(input.instanceId)
    if (!ctx) return { ok: false, code: 'unauthorized' }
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
      if (input.verifiedCompanyFingerprint?.trim() !== ctx.companyRecoveryKey.fingerprint) {
        return { ok: false, code: 'invalid_code', message: 'Company recovery fingerprint mismatch' }
      }
    }

    const draft = this.consumeRecoveryDraft(input.recoveryDraftToken, 3, input.confirmedGroups)
    if (!draft.ok) return draft

    const teamId = generateUuidV4()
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

      const receiptPks = receiptKeysOf(ctx)
      if (receiptPks.length === 0) {
        return { ok: false, code: 'service' }
      }

      const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
      const res = await http.createTeam({
        id: teamId,
        name,
        recovery: input.recoveryMode,
        teamCommit: encodeEnvelopeJson(genesis),
        teamEnvelopes: envelopeMapToWire(genesis.envelopes),
      })
      if (!res.ok) return mapHttpError(res)

      const commitHash = digest('commit-hash', genesis.body)
      receive(
        initial(
          { instance: uuidToBytes(ctx.instanceUuid), team: uuidToBytes(teamId) },
          ctx.mode === 'hosted' ? 1 : 2,
        ),
        { body: genesis.body, signature: genesis.signature },
        fromBase64(res.data.receipt),
        receiptPks,
      )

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
      localState.teamChain = [
        {
          seq: 0,
          hashB64: toBase64(commitHash),
          bodyB64: toBase64(genesis.body),
          signatureB64: toBase64(genesis.signature),
          receiptB64: res.data.receipt,
        },
      ]
      await writeTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        localState,
      )

      this.teamInstances.set(teamId, ctx.instanceId)
      await this.syncTeam(ctx.instanceId, teamId)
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

  /** Syncs all teams across every currently signed-in instance (falls back to saved local teams when offline). */
  async syncAllTeams(): Promise<TeamsSnapshot> {
    await this.refreshKeyringStatus()
    const instanceIds = this.options.listSignedInInstanceIds()
    for (const instanceId of instanceIds) {
      const ctx = await this.options.resolveTransport(instanceId)
      if (!ctx) continue
      const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
      const listRes = await http.listTeams()
      if (listRes.ok && Array.isArray(listRes.data.teams)) {
        for (const team of listRes.data.teams) {
          this.teamInstances.set(team.id, instanceId)
          await this.syncTeam(instanceId, team.id, team)
        }
      } else {
        const localIds = await listLocalTeamIds(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
        )
        for (const tid of localIds) {
          this.teamInstances.set(tid, instanceId)
          await this.syncTeam(instanceId, tid)
        }
      }
    }
    this.emit()
    return this.snapshot()
  }

  /**
   * Synchronizes one team strictly in the protocol §10 order:
   * 1. Team chain + receipt verification + self-revocation wipe
   * 2. Pending transfer-accept auto-resign + method-4 post-approval anchor verification
   * 3. Auto-rekey (strict shrink-only whitelist)
   * 4. Team envelopes & unwrapped TK_e
   * 5. Project chains + local `effective()` + project envelopes + verified control objects & resources
   */
  async syncTeam(
    instanceId: string,
    teamId: string,
    knownMeta?: WireTeamSummary,
  ): Promise<TeamActionResult<TeamDetailSnapshot>> {
    const ctx = await this.options.resolveTransport(instanceId)
    if (!ctx) return { ok: false, code: 'unauthorized' }
    this.teamInstances.set(teamId, instanceId)
    const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)

    let secrets: StoredTeamSecrets | null = null
    try {
      secrets = await readTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
      )
      this.keyringAvailable = true
    } catch (err) {
      if (err instanceof KeyringUnavailableError) {
        this.keyringAvailable = false
      }
    }
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )

    let teamMeta = knownMeta
    let teamListFetched = false
    let listedInTeamList = Boolean(knownMeta)
    if (!teamMeta) {
      const teamsRes = await http.listTeams()
      if (teamsRes.ok && Array.isArray(teamsRes.data.teams)) {
        teamListFetched = true
        teamMeta = teamsRes.data.teams.find((t) => t.id === teamId)
        listedInTeamList = Boolean(teamMeta)
      }
    }

    // 1. Fetch missing team chain commits from local head + 1.
    let fromSeq = localState.teamChain.length
    let hasMore = true
    while (hasMore) {
      const chainRes = await http.getTeamChain(teamId, fromSeq)
      if (!chainRes.ok) {
        // Only treat 403/404 as confirmed removal when the team server itself answered with a
        // structured error AND a fresh GET /api/v1/teams confirms this team is absent.
        // Gateway/maintenance HTML 403/404 or transient errors must never wipe local team keys.
        const isPendingOpenJoin = Boolean(secrets?.pendingEnrollment && !secrets.device)
        if (
          !isPendingOpenJoin &&
          chainRes.fromServer &&
          (chainRes.status === 404 || chainRes.status === 403)
        ) {
          let confirmedAbsent = teamListFetched && !listedInTeamList
          if (!teamListFetched) {
            const verifyList = await http.listTeams()
            if (verifyList.ok && Array.isArray(verifyList.data.teams)) {
              confirmedAbsent = !verifyList.data.teams.some((t) => t.id === teamId)
            }
          }
          if (confirmedAbsent) {
            // Account was confirmed removed from this team -> wipe keys & cache (§6.4).
            if (secrets) {
              await wipeTeamSecretsAndCache(
                this.options.userDataPath,
                ctx.storageKey,
                ctx.accountId,
                teamId,
                { byName: null, at: this.now(), keysCleared: true },
              )
              secrets = null
            }
            const wipedState = await readTeamState(
              this.options.userDataPath,
              ctx.storageKey,
              ctx.accountId,
              teamId,
            )
            const removedSnap = this.buildRemovedTeamSnapshot(
              ctx,
              teamId,
              teamMeta?.name ?? 'Team',
              wipedState,
            )
            this.details.set(teamId, removedSnap)
            this.emit()
            return { ok: true, data: removedSnap }
          }
        }
        break
      }
      for (const c of chainRes.data.commits) {
        if (c.seq < localState.teamChain.length) continue
        localState.teamChain.push({
          seq: c.seq,
          hashB64: c.hash,
          bodyB64: c.body,
          signatureB64: c.signature,
          receiptB64: c.receipt,
        })
      }
      fromSeq = localState.teamChain.length
      hasMore = chainRes.data.hasMore && chainRes.data.commits.length > 0
    }

    let teamReplay: VerifiedReplay
    try {
      teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
    } catch (err) {
      const reason = err instanceof ProtocolError ? err.code : 'chain_conflict'
      await this.raiseScopeAlarm(
        ctx,
        http,
        teamId,
        localState,
        reason,
        'Team verification history failed integrity checks.',
      )
      const lockedSnap = this.buildLockedTeamSnapshot(
        ctx,
        teamId,
        teamMeta?.name ?? 'Team',
        localState,
      )
      this.details.set(teamId, lockedSnap)
      this.emit()
      return { ok: true, data: lockedSnap }
    }
    await writeTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      localState,
    )

    let teamState = teamReplay.state
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))

    // Promote pending enrollment to active device if it appeared on the verified team chain!
    if (secrets?.pendingEnrollment && !secrets.device) {
      const pendingHex = bytesToHex(uuidToBytes(secrets.pendingEnrollment.deviceId))
      const onChain = teamState.devices.get(pendingHex)
      if (onChain && !onChain.revoked) {
        // Verify SAS-locked approver actually signed the op 6 commit adding this device (§4.4).
        if (
          secrets.pendingEnrollment.lockedApproverDeviceId &&
          secrets.pendingEnrollment.lockedApproverSignB64
        ) {
          const expectedSignerId = secrets.pendingEnrollment.lockedApproverDeviceId
          const expectedSignerSign = fromBase64(secrets.pendingEnrollment.lockedApproverSignB64)
          const enrollCommit = teamReplay.verified.find((v) =>
            v.commit.ops.some(
              (op) => op.code === 6 && op.kind <= 2 && bytesToHex(deviceID(op.keys)) === pendingHex,
            ),
          )
          const signerHex = enrollCommit ? bytesToHex(enrollCommit.commit.signer) : ''
          const signerDev = enrollCommit
            ? (teamReplay.statesBySeq.get(enrollCommit.commit.seq)?.devices.get(signerHex) ??
              teamState.devices.get(signerHex))
            : undefined
          const signerMatches =
            Boolean(enrollCommit) &&
            bytesToUuid(enrollCommit!.commit.signer) === expectedSignerId &&
            Boolean(signerDev && equalBytes(signerDev.sign, expectedSignerSign))
          if (!signerMatches) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_signature',
              'Device enrollment commit signer did not match the verified approver.',
              undefined,
              teamState.head,
            )
            await wipeTeamSecretsAndCache(
              this.options.userDataPath,
              ctx.storageKey,
              ctx.accountId,
              teamId,
              { byName: null, at: this.now(), keysCleared: true },
            )
            secrets = null
            const lockedSnap = this.buildLockedTeamSnapshot(
              ctx,
              teamId,
              teamMeta?.name ?? 'Team',
              localState,
            )
            this.details.set(teamId, lockedSnap)
            this.emit()
            return { ok: true, data: lockedSnap }
          }
        }
        secrets.device = {
          deviceId: secrets.pendingEnrollment.deviceId,
          kind: secrets.pendingEnrollment.kind,
          seedB64: secrets.pendingEnrollment.seedB64,
          secretB64: secrets.pendingEnrollment.secretB64,
          signB64: secrets.pendingEnrollment.signB64,
          kemB64: secrets.pendingEnrollment.kemB64,
        }
        // Check §4.4 method-4 preview vs verified chain recovery & company fingerprint!
        if (secrets.pendingEnrollment.method4Preview) {
          const verifiedRecovery: TeamRecoveryMode =
            teamState.recovery === 2 ? 'company' : 'members-only'
          const kind5 = [...teamState.devices.values()].find((d) => d.kind === 5 && !d.revoked)
          const verifiedCompanyFp = kind5 ? fingerprint({ sign: kind5.sign, kem: kind5.kem }) : null
          const prev = secrets.pendingEnrollment.method4Preview
          const mismatch =
            prev.recovery !== verifiedRecovery || prev.companyFingerprint !== verifiedCompanyFp
          localState.method4Confirmation = {
            previewRecovery: prev.recovery,
            previewCompanyFingerprint: prev.companyFingerprint,
            verifiedRecovery,
            verifiedCompanyFingerprint: verifiedCompanyFp,
            mismatch,
          }
          if (mismatch) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'preview_mismatch',
              'Verified team recovery policy did not match the invite preview.',
              undefined,
              teamState.head,
            )
            await wipeTeamSecretsAndCache(
              this.options.userDataPath,
              ctx.storageKey,
              ctx.accountId,
              teamId,
              { byName: null, at: this.now(), keysCleared: true },
            )
            secrets = null
          }
        }
        if (secrets) {
          secrets.pendingEnrollment = null
          await writeTeamSecrets(
            this.options.userDataPath,
            ctx.storageKey,
            ctx.accountId,
            teamId,
            this.options.cipher,
            secrets,
          )
        }
      }
    }

    // Check self-revocation / removal (§6.4): wipe keys immediately if our approved device was revoked or removed.
    if (secrets?.device) {
      const myDevHex = bytesToHex(uuidToBytes(secrets.device.deviceId))
      const devEntry = teamState.devices.get(myDevHex)
      if (!teamState.members.has(myAccountHex) || !devEntry || devEntry.revoked) {
        await wipeTeamSecretsAndCache(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
          teamId,
          { byName: null, at: this.now(), keysCleared: true },
        )
        const wipedState = await readTeamState(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
          teamId,
        )
        const removedSnap = this.buildRemovedTeamSnapshot(
          ctx,
          teamId,
          teamMeta?.name ?? 'Team',
          wipedState,
        )
        this.details.set(teamId, removedSnap)
        this.emit()
        return { ok: true, data: removedSnap }
      }
    }

    // Record §8.4 kind-5 transfer notice & §4.5 full-device-replacement notices.
    const membersRes = await http.listMembers(teamId)
    const memberNameById = new Map<string, string>()
    for (const [acctId, displayName] of Object.entries(localState.cachedMemberNames ?? {})) {
      if (displayName) memberNameById.set(acctId, displayName)
    }
    for (const [acctId, displayName] of Object.entries(secrets?.offlineCache?.memberNames ?? {})) {
      if (displayName) memberNameById.set(acctId, displayName)
    }
    if (membersRes.ok && Array.isArray(membersRes.data.members)) {
      for (const m of membersRes.data.members) {
        memberNameById.set(m.accountId, m.displayName?.trim() || m.accountId.slice(0, 8))
      }
      localState.cachedMemberNames = Object.fromEntries(memberNameById)
    }
    if (teamReplay.companyTransferNotice) {
      const fromUuid = bytesToUuid(hexToBytes(teamReplay.companyTransferNotice.fromHex))
      const toUuid = bytesToUuid(hexToBytes(teamReplay.companyTransferNotice.toHex))
      localState.companyRecoveryNotice = {
        fromOwnerName: memberNameById.get(fromUuid) ?? fromUuid.slice(0, 8),
        toOwnerName: memberNameById.get(toUuid) ?? toUuid.slice(0, 8),
        seq: teamReplay.companyTransferNotice.seq,
      }
    }
    for (const acctHex of teamReplay.allDevicesResetAccounts) {
      const acctUuid = bytesToUuid(hexToBytes(acctHex))
      if (!localState.deviceResetNotices.some((n) => n.accountId === acctUuid)) {
        localState.deviceResetNotices.push({
          accountId: acctUuid,
          displayName: memberNameById.get(acctUuid) ?? acctUuid.slice(0, 8),
          detectedAt: this.now(),
        })
      }
    }

    // §7.3 Check local pending transfer acceptance: if chain head moved within 24h, auto-resign!
    if (
      secrets?.device &&
      secrets.pendingTransferAccept &&
      secrets.pendingTransferAccept.acceptDeviceId === secrets.device.deviceId &&
      teamState.head
    ) {
      const pending = secrets.pendingTransferAccept
      const expiresMs = Date.parse(pending.expiresAt)
      if (Number.isFinite(expiresMs) && expiresMs > this.now()) {
        if (teamState.head[0] !== pending.issuedTeamSeq) {
          const signing = toSigningDevice(secrets.device)
          try {
            const newSign = fromBase64(pending.newSignB64)
            const newKem = fromBase64(pending.newKemB64)
            const resigned = signTransferAccept({
              instanceId: ctx.instanceUuid,
              teamId,
              newOwnerAccountId: ctx.accountId,
              oldRecoveryDeviceId: pending.oldRecoveryDeviceId,
              newRecoveryKeys: { sign: newSign, kem: newKem },
              acceptDevice: signing,
              issuedTeamHead: teamState.head,
            })
            const postRes = await http.postTransferAccept(teamId, {
              acceptDeviceId: pending.acceptDeviceId,
              oldRecoveryDeviceId: pending.oldRecoveryDeviceId,
              newSignPk: pending.newSignB64,
              newKemPk: pending.newKemB64,
              issuedTeamHead: { seq: teamState.head[0], hash: toBase64(teamState.head[1]) },
              signature: toBase64(resigned.signature),
            })
            if (postRes.ok) {
              pending.issuedTeamSeq = teamState.head[0]
              pending.issuedTeamHashB64 = toBase64(teamState.head[1])
              await writeTeamSecrets(
                this.options.userDataPath,
                ctx.storageKey,
                ctx.accountId,
                teamId,
                this.options.cipher,
                secrets,
              )
            }
          } finally {
            signing.seed.fill(0)
            signing.secret.fill(0)
          }
        }
      }
    }

    // Fetch & unwrap missing team envelopes if our device is approved and method-4 confirmed.
    const needsMethod4Confirm = Boolean(localState.method4Confirmation)
    if (secrets?.device && !needsMethod4Confirm && localState.lockState.level === 'none') {
      await this.syncTeamEnvelopes(
        ctx,
        http,
        teamId,
        teamState,
        teamReplay.keyCheckByEpoch,
        secrets,
        localState,
      )
    }

    // Fetch & process automatic shrink-only rekey tasks (§6.2).
    const rekeyRes = await http.getRekeyTasks(teamId)
    let rekeyTasks = rekeyRes.ok ? rekeyRes.data.tasks : []
    if (
      secrets?.device &&
      !needsMethod4Confirm &&
      localState.lockState.level === 'none' &&
      !teamMeta?.restoreReplayMode &&
      rekeyTasks.some((t) => !t.projectId)
    ) {
      const rotated = await this.processTeamRekeyTasks(
        ctx,
        http,
        teamId,
        teamState,
        secrets,
        localState,
        rekeyTasks,
      )
      if (rotated) {
        // Re-fetch newly committed team head & refreshed rekey task queue so projects use latest team head.
        let refreshSeq = localState.teamChain.length
        let refreshMore = true
        while (refreshMore) {
          const rChain = await http.getTeamChain(teamId, refreshSeq)
          if (!rChain.ok) break
          for (const c of rChain.data.commits) {
            if (c.seq < localState.teamChain.length) continue
            localState.teamChain.push({
              seq: c.seq,
              hashB64: c.hash,
              bodyB64: c.body,
              signatureB64: c.signature,
              receiptB64: c.receipt,
            })
          }
          refreshSeq = localState.teamChain.length
          refreshMore = rChain.data.hasMore && rChain.data.commits.length > 0
        }
        teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
        teamState = teamReplay.state
        const refreshedRekey = await http.getRekeyTasks(teamId)
        if (refreshedRekey.ok) rekeyTasks = refreshedRekey.data.tasks
      }
    }

    // Fetch device enrollment requests, invites, and transfer accepts.
    const [reqsRes, invitesRes, acceptsRes, projectsRes] = await Promise.all([
      http.listDeviceRequests(teamId),
      http.listInvites(teamId),
      http.listTransferAccepts(teamId),
      http.listProjects(teamId),
    ])

    // Refresh applicant's own pending enrollment challenges if waiting for approval.
    let myPendingEnrollment: MyPendingEnrollmentView | null = null
    if (secrets?.pendingEnrollment) {
      const pe = secrets.pendingEnrollment
      const detailRes = await http.getDeviceRequest(teamId, pe.requestId)
      const challenges = detailRes.ok
        ? detailRes.data.challenges.map((c) => {
            const sign = fromBase64(c.signPk)
            const kem = fromBase64(c.kemPk)
            return {
              approverAccountId: c.approverAccountId,
              approverName: memberNameById.get(c.approverAccountId) ?? null,
              approverDeviceId: c.approverDeviceId,
              approverFingerprint: fingerprint({ sign, kem }),
              nonceBase64: c.nonce,
              expiresAt: c.expiresAt,
            }
          })
        : []

      const expiresMs = Date.parse(
        (detailRes.ok ? detailRes.data.expiresAt : undefined) ?? pe.expiresAt,
      )
      const requestExpired =
        (Number.isFinite(expiresMs) && expiresMs <= this.now()) ||
        (!detailRes.ok && isConfirmedServerNotFound(detailRes)) ||
        (detailRes.ok &&
          (detailRes.data.status === 'expired' ||
            detailRes.data.status === 'rejected' ||
            detailRes.data.status === 'withdrawn'))

      // Reconcile lost /reveal HTTP response: if the server already recorded our exact
      // committed nonce after we locked an approver, mark revealed and render the code.
      if (
        !requestExpired &&
        !pe.revealed &&
        pe.lockedApproverDeviceId &&
        detailRes.ok &&
        typeof detailRes.data.revealedNonce === 'string' &&
        detailRes.data.revealedNonce.length > 0
      ) {
        try {
          if (equalBytes(fromBase64(detailRes.data.revealedNonce), fromBase64(pe.deviceNonceB64))) {
            pe.revealed = true
            await writeTeamSecrets(
              this.options.userDataPath,
              ctx.storageKey,
              ctx.accountId,
              teamId,
              this.options.cipher,
              secrets,
            )
          }
        } catch {
          // Ignore malformed server revealedNonce; do not flip local state.
        }
      }

      let computedSas: string | null = null
      let sasTimedOut = false
      if (
        !requestExpired &&
        pe.revealed &&
        pe.lockedApproverDeviceId &&
        pe.lockedApproverNonceB64 &&
        pe.lockedApproverSignB64 &&
        pe.lockedApproverKemB64
      ) {
        const serverChallenge = challenges.find(
          (c) => c.approverDeviceId === pe.lockedApproverDeviceId,
        )
        const challengeExpired =
          serverChallenge &&
          Number.isFinite(Date.parse(serverChallenge.expiresAt)) &&
          Date.parse(serverChallenge.expiresAt) <= this.now()
        if (detailRes.ok && (!serverChallenge || challengeExpired)) {
          sasTimedOut = true
        } else if (serverChallenge) {
          try {
            const enrolled = {
              instance: uuidToBytes(ctx.instanceUuid),
              team: uuidToBytes(teamId),
              account: uuidToBytes(ctx.accountId),
              sign: fromBase64(pe.signB64),
              kem: fromBase64(pe.kemB64),
              kind: pe.kind,
              request: uuidToBytes(pe.requestId),
              commitment: nonceCommit(fromBase64(pe.deviceNonceB64)),
            }
            // Compare locally locked approver nonce against fresh server challenge nonce.
            computedSas = safetyCode(
              enrolled,
              fromBase64(pe.deviceNonceB64),
              {
                sign: fromBase64(pe.lockedApproverSignB64),
                kem: fromBase64(pe.lockedApproverKemB64),
              },
              fromBase64(pe.lockedApproverNonceB64),
              fromBase64(serverChallenge.nonceBase64),
            )
          } catch {
            computedSas = null
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_signature',
              'Server safety code challenge changed after locking.',
              undefined,
              teamState.head,
            )
          }
        }
      }

      myPendingEnrollment = {
        requestId: pe.requestId,
        deviceId: pe.deviceId,
        fingerprint: fingerprint({ sign: fromBase64(pe.signB64), kem: fromBase64(pe.kemB64) }),
        qrPayload: pe.qrPayload,
        inviteId: pe.inviteId ?? null,
        hasLinkMac: pe.hasLinkMac,
        challenges,
        lockedApproverDeviceId: pe.lockedApproverDeviceId ?? null,
        revealed: pe.revealed,
        safetyCode: computedSas,
        expired: requestExpired,
        sasTimedOut,
        expiresAt: pe.expiresAt,
      }
    }

    // Parse pending enrollment requests visible to approvers (verify self-sig, link MAC, and revealed SAS!).
    const enrollmentRequests: TeamEnrollmentRequestView[] = []
    if (reqsRes.ok) {
      for (const req of reqsRes.data.requests) {
        try {
          const parsedReq = verifyEnrollment({
            body: fromBase64(req.body),
            signature: fromBase64(req.signature),
          })
          const fp = fingerprint({ sign: parsedReq.sign, kem: parsedReq.kem })
          let linkMacVerified = false
          const inviteSec = req.inviteId ? secrets?.inviteSecrets[req.inviteId] : undefined
          if (inviteSec && parsedReq.invite && parsedReq.mac) {
            try {
              verifyInvite(
                parsedReq,
                uuidToBytes(req.inviteId!),
                uuidToBytes(inviteSec.targetAccountId),
                fromBase64(inviteSec.secretVB64),
              )
              linkMacVerified = true
            } catch {
              linkMacVerified = false
            }
          }
          const challenge = secrets?.approverChallenges[req.requestId]
          let approverSas: string | null = null
          if (challenge && req.revealedNonce && secrets?.device) {
            const detailRes = await http.getDeviceRequest(teamId, req.requestId)
            const myServerChallenge = detailRes.ok
              ? detailRes.data.challenges.find(
                  (c) => c.approverDeviceId === secrets.device!.deviceId,
                )
              : undefined
            const revealedBytes = fromBase64(req.revealedNonce)
            if (
              myServerChallenge &&
              equalBytes(nonceCommit(revealedBytes), fromBase64(challenge.nonceCommitB64))
            ) {
              try {
                approverSas = safetyCode(
                  parsedReq,
                  revealedBytes,
                  {
                    sign: fromBase64(secrets.device.signB64),
                    kem: fromBase64(secrets.device.kemB64),
                  },
                  fromBase64(challenge.approverNonceB64),
                  fromBase64(myServerChallenge.nonce),
                )
              } catch {
                await this.raiseScopeAlarm(
                  ctx,
                  http,
                  teamId,
                  localState,
                  'invalid_signature',
                  'Server safety code challenge did not match local locked nonce.',
                )
              }
            } else if (
              !equalBytes(nonceCommit(revealedBytes), fromBase64(challenge.nonceCommitB64))
            ) {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_signature',
                'Revealed safety code nonce did not match commitment.',
              )
            }
          }
          const acctHex = bytesToHex(uuidToBytes(req.accountId))
          const activeDevsForAcct = [...teamState.devices.values()].filter(
            (d) => !d.revoked && d.kind <= 2 && d.account === acctHex,
          ).length
          const hadAnyDevBefore = [...teamState.devices.values()].some(
            (d) => d.kind <= 2 && d.account === acctHex,
          )
          enrollmentRequests.push({
            requestId: req.requestId,
            accountId: req.accountId,
            accountName: memberNameById.get(req.accountId) ?? null,
            deviceId: req.deviceId,
            kind: parsedReq.kind === 2 ? 'phone' : 'computer',
            fingerprint: fp,
            inviteId: req.inviteId ?? null,
            hasLinkMac: Boolean(parsedReq.mac),
            linkMacVerified,
            isOwnDevice: req.accountId === ctx.accountId,
            isAllDevicesLostReset: hadAnyDevBefore && activeDevsForAcct === 0,
            revealed: Boolean(req.revealedNonce),
            safetyCode: approverSas,
            approverChallengeSent: Boolean(challenge),
            expiresAt: req.expiresAt,
          })
        } catch {
          // Drop malformed or invalidly signed enrollment requests.
        }
      }
    }

    // Build team withdrawals map (type 5) & team resources (type 3).
    const teamStatesBySeq = teamReplay.statesBySeq
    const withdrawals = new Map<
      string,
      {
        reason: 'superseded' | 'security' | 'policy' | 'other'
        mode: 'block-new' | 'security-stop'
        fromScope: 'team' | 'project'
      }
    >()
    const prevCachedDetail = this.details.get(teamId)
    const cachedResources = prevCachedDetail?.resources ?? secrets?.offlineCache?.resources ?? []
    const cachedProjects = prevCachedDetail?.projects ?? secrets?.offlineCache?.projects ?? []
    const allResources: DecryptedResourceVersion[] = []
    if (secrets?.device && !needsMethod4Confirm && localState.lockState.level === 'none') {
      const teamWKey = objectKey(5, teamState.team)
      const teamWPub = teamState.publications.get(teamWKey)
      if (teamWPub) {
        const wObj = await this.fetchControlObjectVersion(
          http,
          teamId,
          undefined,
          5,
          teamId,
          teamWPub.version,
          teamWPub.version,
        )
        if (!wObj.ok) {
          // Alarm only when the team server itself explicitly reports 404 for a published
          // withdrawal list; network, 429, 5xx, and gateway responses are treated as offline (§10).
          if (isConfirmedServerNotFound(wObj)) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_object',
              'Expected team withdrawal list could not be fetched from the server.',
              undefined,
              teamState.head,
            )
          }
        } else {
          const verified = this.verifyAndDecryptObject(
            teamStatesBySeq,
            undefined,
            wObj.data,
            secrets.teamKeys,
            localState,
            undefined,
            teamWPub,
            true,
          )
          if (!verified.ok) {
            if (verified.reason === 'invalid') {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_object',
                'Team withdrawal list failed verification.',
                undefined,
                teamState.head,
              )
            }
          } else {
            const decoded = decodeWithdrawalList(verified.plain)
            for (const entry of decoded.entries) {
              const k = `${entry.scope}:${entry.resourceId}:${entry.version}`
              withdrawals.set(k, {
                reason: entry.reason,
                mode: entry.mode,
                fromScope: 'team',
              })
            }
          }
        }
      }

      if (localState.lockState.level === 'none') {
        const teamResList = await http.listTeamResources(teamId)
        if (teamResList.ok && Array.isArray(teamResList.data.resources)) {
          for (const item of teamResList.data.resources) {
            const objRes = await http.getTeamResourceVersion(teamId, item.id)
            if (!objRes.ok) {
              const fallback = cachedResources.find(
                (r) => r.scope === 'team' && r.resourceId === item.id,
              )
              if (fallback) allResources.push({ ...fallback })
              continue
            }
            const decrypted = this.tryDecryptResourceVersion(
              teamStatesBySeq,
              undefined,
              item.id,
              objRes.data,
              secrets.teamKeys,
              localState,
              'team',
              null,
              true,
            )
            if (decrypted === 'rollback') {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'chain_conflict',
                'Team resource version rollback detected.',
                undefined,
                teamState.head,
              )
              break
            }
            if (decrypted) allResources.push(decrypted)
          }
        } else {
          // Offline / transient list failure: preserve read-only cached team resources (§10).
          for (const r of cachedResources) {
            if (r.scope === 'team') allResources.push({ ...r })
          }
        }
      }
    }

    // Sync projects, bindings, activations, withdrawals, and project resources.
    const repoBindings = await readTeamRepoBindings(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    const projects: TeamProjectSummary[] = []
    const projectMap = new Map<string, string>()
    if (localState.lockState.level === 'none') {
      if (projectsRes.ok && Array.isArray(projectsRes.data.projects)) {
        for (const p of projectsRes.data.projects) {
          const summary = await this.syncOneProject({
            ctx,
            http,
            teamId,
            projectId: p.id,
            projectCode: p.code,
            teamState,
            teamStatesBySeq,
            teamVerified: teamReplay.verified,
            secrets: needsMethod4Confirm ? null : secrets,
            localState,
            memberNameById,
            repoBinding: repoBindings[p.id] ?? null,
            teamWithdrawals: withdrawals,
            allResources,
            cachedResources,
            cachedProject: cachedProjects.find((cp) => cp.projectId === p.id) ?? null,
            rekeyTasks,
            restoreReplayMode: Boolean(teamMeta?.restoreReplayMode),
          })
          projects.push(summary)
          if (summary.name) projectMap.set(p.id, summary.name)
        }
      } else if (secrets?.device && !needsMethod4Confirm) {
        // Offline / transient list failure: keep saved projects and project resources read-only (§10).
        for (const cp of cachedProjects) {
          const restored: TeamProjectSummary = {
            ...cp,
            localBinding: repoBindings[cp.projectId] ?? cp.localBinding,
            lockState: localState.projectLockStates[cp.projectId] ?? cp.lockState,
          }
          projects.push(restored)
          if (restored.name) projectMap.set(restored.projectId, restored.name)
        }
        for (const r of cachedResources) {
          if (r.scope === 'project') allResources.push({ ...r })
        }
      }
    }

    // Apply merged withdrawals onto all decrypted resources (withdrawal always overrides activation).
    for (const res of allResources) {
      const k = `${res.scope}:${res.resourceId}:${res.version}`
      const w = withdrawals.get(k)
      if (w) {
        res.withdrawn = w
        res.active = false
        res.activeProjectIds = []
      }
    }

    // Build member list (joining DB view with authoritative chain roles).
    const members: TeamMemberRecord[] = []
    const memberIds = new Set<string>([
      ...[...teamState.members.keys()].map((h) => bytesToUuid(hexToBytes(h))),
      ...(membersRes.ok ? membersRes.data.members.map((m) => m.accountId) : []),
    ])
    for (const acctId of memberIds) {
      const acctHex = bytesToHex(uuidToBytes(acctId))
      const chainMember = teamState.members.get(acctHex)
      const dbMember = membersRes.ok
        ? membersRes.data.members.find((m) => m.accountId === acctId)
        : undefined
      const devCount = [...teamState.devices.values()].filter(
        (d) => !d.revoked && d.kind <= 2 && d.account === acctHex,
      ).length
      const role: TeamRole =
        teamState.owner === acctHex
          ? 'owner'
          : chainMember?.role === 1
            ? 'admin'
            : (dbMember?.role ?? 'member')
      const status: TeamMemberRecord['status'] =
        dbMember?.status === 'suspended'
          ? 'suspended'
          : dbMember?.status === 'pending'
            ? 'pending-confirm'
            : chainMember && devCount > 0
              ? 'active'
              : 'waiting-key'
      const memberProjectIds = projects
        .filter((p) => p.members.some((pm) => pm.accountId === acctId))
        .map((p) => p.projectId)
      members.push({
        accountId: acctId,
        displayName: memberNameById.get(acctId) ?? acctId.slice(0, 8),
        role,
        status,
        deviceCount: devCount,
        projectIds: memberProjectIds,
        joinedAt: dbMember?.joinedAt ? Date.parse(dbMember.joinedAt) : null,
      })
    }

    // Build device list from verified team chain.
    const devices: TeamDeviceRecord[] = [...teamState.devices.entries()].map(([devHex, d]) => {
      const devUuid = bytesToUuid(hexToBytes(devHex))
      const acctUuid = d.account ? bytesToUuid(hexToBytes(d.account)) : null
      return {
        deviceId: devUuid,
        accountId: acctUuid,
        ownerName: acctUuid ? (memberNameById.get(acctUuid) ?? acctUuid.slice(0, 8)) : null,
        kind: deviceKindLabel(d.kind),
        fingerprint: fingerprint({ sign: d.sign, kem: d.kem }),
        addedSeq: d.added,
        revoked: d.revoked,
        isCurrentDevice: secrets?.device?.deviceId === devUuid,
      }
    })

    // Build invites list merging local directed native links (kept off server!).
    const invites: TeamInviteRecord[] = (invitesRes.ok ? invitesRes.data.invites : []).map(
      (inv) => {
        const localSecret = secrets?.inviteSecrets[inv.id]
        const targetAccountId = inv.accountId ?? null
        const claimedBy = inv.claimedBy ?? null
        const status: TeamInviteRecord['status'] = claimedBy ? 'pending' : 'open'
        return {
          inviteId: inv.id,
          teamId,
          inviterId: inv.inviterId ?? null,
          targetAccountId,
          targetLabel: targetAccountId
            ? (memberNameById.get(targetAccountId) ?? targetAccountId.slice(0, 8))
            : claimedBy
              ? (memberNameById.get(claimedBy) ?? claimedBy.slice(0, 8))
              : null,
          claimedBy,
          projectId: inv.projectId ?? null,
          projectName: inv.projectId ? (projectMap.get(inv.projectId) ?? null) : null,
          status,
          webLink:
            this.recentInviteLinks.get(inv.id) ??
            (localSecret
              ? `${ctx.origin}/team/invite#${localSecret.fourPartCode.split('.')[0]}`
              : ''),
          nativeLink: localSecret?.nativeLink ?? null,
          fourPartCode: localSecret?.fourPartCode ?? null,
          expiresAt: inv.expiresAt,
          createdAt: localSecret ? new Date(localSecret.createdAt).toISOString() : '',
        }
      },
    )

    // Build transfer accept list.
    const transferAccepts: TeamPendingTransferAcceptView[] = (
      acceptsRes.ok ? acceptsRes.data.accepts : []
    ).map((a) => {
      const newFp = fingerprint({ sign: fromBase64(a.newSignPk), kem: fromBase64(a.newKemPk) })
      const devEntry = teamState.devices.get(bytesToHex(uuidToBytes(a.acceptDeviceId)))
      return {
        accountId: a.accountId,
        accountName: memberNameById.get(a.accountId) ?? a.accountId.slice(0, 8),
        acceptDeviceId: a.acceptDeviceId,
        acceptDeviceFingerprint: devEntry
          ? fingerprint({ sign: devEntry.sign, kem: devEntry.kem })
          : null,
        oldRecoveryDeviceId: a.oldRecoveryDeviceId,
        newRecoveryFingerprint: newFp,
        issuedTeamSeq: a.issuedTeamHead.seq,
        issuedTeamHeadStale: teamState.head ? a.issuedTeamHead.seq !== teamState.head[0] : true,
        expiresAt: a.expiresAt,
        isMyAcceptance: a.accountId === ctx.accountId,
      }
    })

    const myChainRole: TeamRole =
      teamState.owner === myAccountHex
        ? 'owner'
        : teamState.members.get(myAccountHex)?.role === 1
          ? 'admin'
          : 'member'
    const kind5 = [...teamState.devices.values()].find((d) => d.kind === 5 && !d.revoked)
    const myDeviceStatus: TeamSummary['myDeviceStatus'] = !this.keyringAvailable
      ? 'keyring-unavailable'
      : localState.method4Confirmation
        ? 'needs-method4-confirm'
        : secrets?.device
          ? 'approved'
          : secrets?.pendingEnrollment
            ? 'waiting-approval'
            : 'pending-enroll'

    const resolvedTeamName =
      teamMeta?.name ??
      this.details.get(teamId)?.summary.name ??
      secrets?.offlineCache?.teamName ??
      localState.cachedTeamName ??
      'Team'
    if (teamMeta?.name) {
      localState.cachedTeamName = teamMeta.name
    }

    const teamRekeys = rekeyTasks.filter((t) => !t.projectId)
    const summary: TeamSummary = {
      teamId,
      instanceId: ctx.instanceId,
      instanceName: ctx.name,
      instanceOrigin: ctx.origin,
      company: ctx.mode === 'self-hosted',
      name: resolvedTeamName,
      myAccountId: ctx.accountId,
      myRole: myChainRole,
      recoveryMode: teamState.recovery === 2 ? 'company' : 'members-only',
      companyRecoveryFingerprint: kind5 ? fingerprint({ sign: kind5.sign, kem: kind5.kem }) : null,
      memberCount: members.filter((m) => m.status !== 'removed').length,
      projectCount: projects.length,
      myDeviceId: secrets?.device?.deviceId ?? secrets?.pendingEnrollment?.deviceId ?? null,
      myDeviceFingerprint: secrets?.device
        ? fingerprint({
            sign: fromBase64(secrets.device.signB64),
            kem: fromBase64(secrets.device.kemB64),
          })
        : (myPendingEnrollment?.fingerprint ?? null),
      myDeviceStatus,
      chainSeq: teamState.head?.[0] ?? 0,
      keyEpoch: teamState.epoch,
      rekeyPending: teamRekeys.length > 0,
      rekeyPendingSince: teamRekeys[0] ? Date.parse(teamRekeys[0].createdAt) : null,
      restoreReplayMode: Boolean(teamMeta?.restoreReplayMode),
      lockState: localState.lockState,
      pendingApprovalsCount: enrollmentRequests.length,
      deviceResetNotices: localState.deviceResetNotices,
      method4Confirmation: localState.method4Confirmation,
    }

    if (
      secrets?.device &&
      this.keyringAvailable &&
      !needsMethod4Confirm &&
      localState.lockState.level === 'none' &&
      (Boolean(teamMeta) || membersRes.ok || projectsRes.ok)
    ) {
      secrets.offlineCache = {
        teamName: resolvedTeamName,
        memberNames: Object.fromEntries(memberNameById),
        projects,
        resources: allResources,
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
    }

    await writeTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      localState,
    )

    const detail: TeamDetailSnapshot = {
      summary,
      members,
      invites,
      devices,
      enrollmentRequests,
      myPendingEnrollment,
      transferAccepts,
      rekeyTasks: rekeyTasks.map((t) => ({
        id: t.id,
        projectId: t.projectId ?? null,
        reason: t.reason,
        targetAccountId: t.targetAccountId ?? null,
        targetDeviceId: t.targetDeviceId ?? null,
        createdAt: t.createdAt,
      })),
      projects,
      resources: allResources,
      postRemovalChecklists: localState.postRemovalChecklists,
      companyRecoveryNotice: localState.companyRecoveryNotice,
    }
    this.details.set(teamId, detail)
    this.emit()
    return { ok: true, data: detail }
  }

  private async syncTeamEnvelopes(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    teamState: State,
    keyCheckByEpoch: Map<number, Uint8Array>,
    secrets: StoredTeamSecrets,
    localState: StoredTeamState,
  ): Promise<void> {
    if (!secrets.device) return
    const envelopes = await this.fetchAllTeamEnvelopes(http, teamId, secrets.device.deviceId, 1)
    if (envelopes.length === 0) return
    const devSecret = fromBase64(secrets.device.secretB64)
    const devIdBytes = uuidToBytes(secrets.device.deviceId)
    let changed = false
    let openedCurrent = Boolean(secrets.teamKeys[String(teamState.epoch)])
    let hadCorruptCurrent = false
    try {
      for (const env of envelopes) {
        if (secrets.teamKeys[String(env.epoch)]) continue
        const checkBytes = keyCheckByEpoch.get(env.epoch)
        if (!checkBytes) continue
        try {
          const key = await openEnvelope(
            {
              instance: teamState.instance,
              team: teamState.team,
              epoch: env.epoch,
              recipient: devIdBytes,
              check: checkBytes,
            },
            devSecret,
            fromBase64(env.envelope),
          )
          secrets.teamKeys[String(env.epoch)] = toBase64(key)
          key.fill(0)
          changed = true
          if (env.epoch === teamState.epoch) openedCurrent = true
        } catch {
          if (env.epoch === teamState.epoch) hadCorruptCurrent = true
        }
      }
    } finally {
      devSecret.fill(0)
    }
    if (changed) {
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
    }
    if (!openedCurrent && hadCorruptCurrent) {
      await this.raiseScopeAlarm(
        ctx,
        http,
        teamId,
        localState,
        'invalid_envelope',
        'Current team key envelope failed verification; rotate keys to recover.',
        undefined,
        teamState.head,
      )
    }
  }

  /**
   * Executes pending shrink-only `team_rekey` tasks automatically after strict §6.2 safety checks.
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
          http,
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
            http,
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
        const built = await buildTeamRemoveMemberCommit({
          state: teamState,
          signer: signing,
          accountId: first.targetAccountId,
          reason: reasonMap[first.reason],
          eventIds: [first.id],
          anchors,
        })
        const res = await http.appendTeamChain(teamId, {
          commit: encodeEnvelopeJson(built),
          envelopes: envelopeMapToWire(built.envelopes),
        })
        if (res.ok) {
          secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
          await writeTeamSecrets(
            this.options.userDataPath,
            ctx.storageKey,
            ctx.accountId,
            teamId,
            this.options.cipher,
            secrets,
          )
          return true
        }
      } else if (first.reason === 'device_revoked' && first.targetDeviceId) {
        const built = await buildTeamRevokeDeviceCommit({
          state: teamState,
          signer: signing,
          deviceId: first.targetDeviceId,
          reason: 1,
          eventIds: [first.id],
          anchors,
        })
        const res = await http.appendTeamChain(teamId, {
          commit: encodeEnvelopeJson(built),
          envelopes: envelopeMapToWire(built.envelopes),
        })
        if (res.ok) {
          secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
          await writeTeamSecrets(
            this.options.userDataPath,
            ctx.storageKey,
            ctx.accountId,
            teamId,
            this.options.cipher,
            secrets,
          )
          return true
        }
      } else if (first.reason === 'wrap_limit' || first.reason === 'restore') {
        const built = await buildPureRotationCommit({
          state: teamState,
          signer: signing,
          eventIds: [first.id],
        })
        const res = await http.appendTeamChain(teamId, {
          commit: encodeEnvelopeJson(built),
          envelopes: envelopeMapToWire(built.envelopes),
        })
        if (res.ok) {
          secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
          await writeTeamSecrets(
            this.options.userDataPath,
            ctx.storageKey,
            ctx.accountId,
            teamId,
            this.options.cipher,
            secrets,
          )
          return true
        }
      }
      return false
    } catch {
      // Conflicts or transient errors will retry on next sync.
      return false
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /**
   * Executes pending project-scoped `team_rekey` tasks automatically (§6.2):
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
      if (eventIds.length >= 64) break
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

  private async syncOneProject(params: {
    ctx: TeamTransportContext
    http: TeamHttpClient
    teamId: string
    projectId: string
    projectCode: string
    teamState: State
    teamStatesBySeq: Map<number, State>
    teamVerified: Verified[]
    secrets: StoredTeamSecrets | null
    localState: StoredTeamState
    memberNameById: Map<string, string>
    repoBinding: LocalRepoBindingRecord | null
    teamWithdrawals: Map<
      string,
      {
        reason: 'superseded' | 'security' | 'policy' | 'other'
        mode: 'block-new' | 'security-stop'
        fromScope: 'team' | 'project'
      }
    >
    allResources: DecryptedResourceVersion[]
    cachedResources: DecryptedResourceVersion[]
    cachedProject: TeamProjectSummary | null
    rekeyTasks: readonly WireRekeyTask[]
    restoreReplayMode: boolean
  }): Promise<TeamProjectSummary> {
    const {
      ctx,
      http,
      teamId,
      projectId,
      projectCode,
      teamState,
      teamStatesBySeq,
      teamVerified,
      secrets,
      localState,
      memberNameById,
      repoBinding,
      teamWithdrawals,
      allResources,
      cachedResources,
      cachedProject,
      rekeyTasks,
      restoreReplayMode,
    } = params

    const storedChain = localState.projectChains[projectId] ?? []
    const pullProjectCommits = async () => {
      let fromSeq = storedChain.length
      let hasMore = true
      while (hasMore) {
        const chainRes = await http.getProjectChain(teamId, projectId, fromSeq)
        if (!chainRes.ok) break
        for (const c of chainRes.data.commits) {
          if (c.seq < storedChain.length) continue
          storedChain.push({
            seq: c.seq,
            hashB64: c.hash,
            bodyB64: c.body,
            signatureB64: c.signature,
            receiptB64: c.receipt,
          })
        }
        fromSeq = storedChain.length
        hasMore = chainRes.data.hasMore && chainRes.data.commits.length > 0
      }
      localState.projectChains[projectId] = storedChain
    }
    await pullProjectCommits()

    let projState: State
    let projVerified: Verified[]
    let projKeyChecks: Map<number, Uint8Array>
    let projStatesBySeq: Map<number, State>
    let projPubsByVer: Map<string, Map<number, Publication>>
    try {
      const replayed = this.replayProjectChain(
        ctx,
        teamId,
        projectId,
        storedChain,
        teamStatesBySeq,
        teamVerified,
      )
      projState = replayed.state
      projVerified = replayed.verified
      projKeyChecks = replayed.keyCheckByEpoch
      projStatesBySeq = replayed.statesBySeq
      projPubsByVer = replayed.publicationsByVersion
    } catch (err) {
      const reason = err instanceof ProtocolError ? err.code : 'chain_conflict'
      await this.raiseScopeAlarm(
        ctx,
        http,
        teamId,
        localState,
        reason,
        'Project verification history failed integrity checks.',
        projectId,
      )
      const cached = localState.decryptedProjectNames[projectId]
      return {
        projectId,
        teamId,
        code: projectCode,
        name: cached?.name ?? null,
        description: cached?.description ?? null,
        myRole: null,
        leadCount: 0,
        memberCount: 0,
        leaderless: false,
        empty: false,
        members: [],
        hasProjectRecovery: false,
        projectRecoveryCustodianId: null,
        projectRecoveryCustodianName: null,
        chainSeq: storedChain.length > 0 ? storedChain.length - 1 : 0,
        keyEpoch: 0,
        rekeyPending: false,
        recovering: false,
        writesPaused: true,
        markedPublicationsCount: 0,
        repo: null,
        localBinding: repoBinding,
        activeResourcesCount: 0,
        lockState: localState.projectLockStates[projectId] ?? {
          level: 'locked',
          reasonCode: reason,
        },
      }
    }

    // Execute pending project-level automatic rekey tasks so departed members unfreeze projects.
    let projRekeys = rekeyTasks.filter((t) => t.projectId === projectId)
    if (
      secrets?.device &&
      (localState.projectLockStates[projectId]?.level ?? 'none') === 'none' &&
      !restoreReplayMode &&
      !projState.recovering &&
      projRekeys.length > 0
    ) {
      const rotatedProj = await this.processProjectRekeyTasks(
        ctx,
        http,
        teamId,
        projectId,
        teamState,
        projState,
        secrets,
        projRekeys,
      )
      if (rotatedProj) {
        await pullProjectCommits()
        const replayed = this.replayProjectChain(
          ctx,
          teamId,
          projectId,
          storedChain,
          teamStatesBySeq,
          teamVerified,
        )
        projState = replayed.state
        projVerified = replayed.verified
        projKeyChecks = replayed.keyCheckByEpoch
        projStatesBySeq = replayed.statesBySeq
        projPubsByVer = replayed.publicationsByVersion
        const refreshedTasks = await http.getRekeyTasks(teamId)
        if (refreshedTasks.ok) {
          projRekeys = refreshedTasks.data.tasks.filter((t) => t.projectId === projectId)
        }
      }
    }

    // Recompute local §3.7 effective publication & confirmation state.
    let eff: ReturnType<typeof effective> | null = null
    if (projVerified.length > 0 && teamVerified.length > 0) {
      try {
        eff = effective(projVerified, teamVerified)
      } catch (err) {
        const reason = err instanceof ProtocolError ? err.code : 'chain_conflict'
        if (reason !== 'sync_required') {
          await this.raiseScopeAlarm(
            ctx,
            http,
            teamId,
            localState,
            reason,
            'Cross-chain anchor verification failed.',
            projectId,
            projState.head,
          )
        }
      }
    }

    // Fetch & unwrap missing project envelopes (following `nextEpoch` pagination).
    const projKeys = secrets?.projectKeys[projectId] ?? {}
    if (secrets?.device && (localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
      const envelopes = await this.fetchAllProjectEnvelopes(
        http,
        teamId,
        projectId,
        secrets.device.deviceId,
        1,
      )
      if (envelopes.length > 0) {
        const devSecret = fromBase64(secrets.device.secretB64)
        const devIdBytes = uuidToBytes(secrets.device.deviceId)
        let changed = false
        try {
          for (const env of envelopes) {
            if (projKeys[String(env.epoch)]) continue
            const checkBytes = projKeyChecks.get(env.epoch)
            if (!checkBytes) continue
            try {
              const key = await openEnvelope(
                {
                  instance: projState.instance,
                  team: projState.team,
                  project: projState.project,
                  epoch: env.epoch,
                  recipient: devIdBytes,
                  check: checkBytes,
                },
                devSecret,
                fromBase64(env.envelope),
              )
              projKeys[String(env.epoch)] = toBase64(key)
              key.fill(0)
              changed = true
            } catch {
              // Bad envelope ignored; logged/handled if current epoch fails.
            }
          }
        } finally {
          devSecret.fill(0)
        }
        if (changed) {
          secrets.projectKeys[projectId] = projKeys
          await writeTeamSecrets(
            this.options.userDataPath,
            ctx.storageKey,
            ctx.accountId,
            teamId,
            this.options.cipher,
            secrets,
          )
        }
      }
    }

    // Decrypt verified control objects (types 1, 2, 4, 5) strictly respecting `effective()`.
    let name: string | null =
      localState.decryptedProjectNames[projectId]?.name ?? cachedProject?.name ?? null
    let description: string | null =
      localState.decryptedProjectNames[projectId]?.description ?? cachedProject?.description ?? null
    let repo: DecryptedRepoLocator | null = cachedProject?.repo ?? null
    const activeSet = new Set<string>()
    const activatedEntries: ActivationTableEntry[] = []
    const projBytes = uuidToBytes(projectId)

    if (secrets?.device && (localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
      // Helper to resolve the effective version of a control object (types 1, 2, 4) per §5.4.
      const fetchVerifiedControl = async (type: 1 | 2 | 4, objId: string) => {
        const key = objectKey(type, uuidToBytes(objId))
        const latestPub = projState.publications.get(key)
        if (!latestPub) return null
        const selectedVersions = eff ? (eff.versions.get(key) ?? []) : [latestPub.version]
        const required = requiredVersions(selectedVersions, latestPub.version).sort((a, b) => a - b)
        let selectedPlain: { plain: Uint8Array; version: number; marked: boolean } | null = null
        let prevVerCheck: { version: number; team: Head; project?: Head } | null = null
        for (const ver of required) {
          const objRes = await this.fetchControlObjectVersion(
            http,
            teamId,
            projectId,
            type,
            objId,
            ver,
            latestPub.version,
          )
          if (!objRes.ok) {
            // Alarm only when the team server itself explicitly reports 404 for a chain-published
            // control object; network, 429, 5xx, and gateway failures fall back to offline cache (§10).
            if (isConfirmedServerNotFound(objRes)) {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_object',
                'Expected signed project record was missing from the server.',
                projectId,
                projState.head,
              )
            }
            return null
          }
          const pub =
            projPubsByVer.get(key)?.get(ver) ?? (ver === latestPub.version ? latestPub : undefined)
          if (!pub) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_object',
              'Control object publication anchor was missing from the project chain.',
              projectId,
              projState.head,
            )
            return null
          }
          const isLatest = ver === latestPub.version
          const verifiedObj = this.verifyAndDecryptObject(
            teamStatesBySeq,
            projStatesBySeq,
            objRes.data,
            projKeys,
            localState,
            projectId,
            pub,
            isLatest,
          )
          if (!verifiedObj.ok) {
            if (verifiedObj.reason === 'invalid') {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_object',
                'Signed project record failed verification.',
                projectId,
                projState.head,
              )
              return null
            }
            // Valid signed object from a prior epoch before our grant_epoch awaiting rewrap (§5.3/§5.5).
            if (prevVerCheck && verifiedObj.versionPoint) {
              try {
                checkVersion(prevVerCheck, verifiedObj.versionPoint)
              } catch {
                await this.raiseScopeAlarm(
                  ctx,
                  http,
                  teamId,
                  localState,
                  'chain_conflict',
                  'Signed project record referenced a regressed chain head.',
                  projectId,
                  projState.head,
                )
                return null
              }
            }
            if (verifiedObj.versionPoint) prevVerCheck = verifiedObj.versionPoint
            continue
          }
          if (prevVerCheck) {
            try {
              checkVersion(prevVerCheck, verifiedObj.versionPoint)
            } catch {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'chain_conflict',
                'Signed project record referenced a regressed chain head.',
                projectId,
                projState.head,
              )
              return null
            }
          }
          prevVerCheck = verifiedObj.versionPoint
          if (selectedVersions.includes(ver)) {
            selectedPlain = {
              plain: verifiedObj.plain,
              version: ver,
              marked: ver !== latestPub.version,
            }
          }
        }
        return selectedPlain
      }

      // Type 1: Project metadata
      const meta = await fetchVerifiedControl(1, projectId)
      if (meta) {
        const parsedMeta = decodeProjectMetadata(meta.plain)
        name = parsedMeta.name
        description = parsedMeta.description ?? null
        localState.decryptedProjectNames[projectId] = { name, description }
      }

      // Type 2: Repository locator (single repo in Phase 1)
      const repoPub = [...projState.publications.values()].find((p) => p.type === 2)
      if (repoPub && (localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
        const repoId = bytesToUuid(repoPub.id)
        const repoDec = await fetchVerifiedControl(2, repoId)
        if (repoDec) {
          const parsedRepo = decodeRepoLocator(repoDec.plain)
          repo = {
            repoId,
            ...parsedRepo,
            version: repoDec.version,
            marked: repoDec.marked,
          }
        }
      }

      // Type 4: Activation table
      if ((localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
        const actDec = await fetchVerifiedControl(4, projectId)
        if (actDec) {
          const parsedAct = decodeActivationTable(actDec.plain)
          for (const e of parsedAct.entries) {
            activeSet.add(`${e.scope}:${e.resourceId}:${e.version}:${e.digestHex}`)
            activatedEntries.push(e)
          }
        }
      }

      // Type 5: Project withdrawal list (union from baseline through all subsequent versions per §5.4).
      // Fail-closed: missing or invalid withdrawal version raises an alarm and locks the project!
      const wKey = objectKey(5, projBytes)
      const wLatestPub = projState.publications.get(wKey)
      if (wLatestPub && (localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
        const selected = eff ? (eff.versions.get(wKey) ?? []) : [wLatestPub.version]
        const rawCborRows = new Map<number, unknown[]>()
        const reqVers = requiredVersions(selected, wLatestPub.version).sort((a, b) => a - b)
        let prevWCheck: { version: number; team: Head; project?: Head } | null = null
        let withdrawalFailed = false
        for (const ver of reqVers) {
          const objRes = await this.fetchControlObjectVersion(
            http,
            teamId,
            projectId,
            5,
            projectId,
            ver,
            wLatestPub.version,
          )
          if (!objRes.ok) {
            // Alarm only when the team server itself explicitly reports 404 for a chain-published
            // withdrawal list; network, 429, 5xx, and gateway failures are treated as offline (§10).
            if (isConfirmedServerNotFound(objRes)) {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_object',
                'Expected project withdrawal list version was missing from the server.',
                projectId,
                projState.head,
              )
            }
            withdrawalFailed = true
            break
          }
          const pub =
            projPubsByVer.get(wKey)?.get(ver) ??
            (ver === wLatestPub.version ? wLatestPub : undefined)
          if (!pub) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_object',
              'Withdrawal list publication anchor was missing from the project chain.',
              projectId,
              projState.head,
            )
            withdrawalFailed = true
            break
          }
          const verifiedW = this.verifyAndDecryptObject(
            teamStatesBySeq,
            projStatesBySeq,
            objRes.data,
            projKeys,
            localState,
            projectId,
            pub,
            ver === wLatestPub.version,
          )
          if (!verifiedW.ok) {
            if (verifiedW.reason === 'invalid') {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'invalid_object',
                'Project withdrawal list failed verification.',
                projectId,
                projState.head,
              )
              withdrawalFailed = true
              break
            }
            if (prevWCheck && verifiedW.versionPoint) {
              try {
                checkVersion(prevWCheck, verifiedW.versionPoint)
              } catch {
                await this.raiseScopeAlarm(
                  ctx,
                  http,
                  teamId,
                  localState,
                  'chain_conflict',
                  'Project withdrawal list referenced a regressed chain head.',
                  projectId,
                  projState.head,
                )
                withdrawalFailed = true
                break
              }
            }
            if (verifiedW.versionPoint) prevWCheck = verifiedW.versionPoint
            continue
          }
          if (prevWCheck) {
            try {
              checkVersion(prevWCheck, verifiedW.versionPoint)
            } catch {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'chain_conflict',
                'Project withdrawal list referenced a regressed chain head.',
                projectId,
                projState.head,
              )
              withdrawalFailed = true
              break
            }
          }
          prevWCheck = verifiedW.versionPoint
          const decoded = decodeWithdrawalList(verifiedW.plain)
          rawCborRows.set(
            ver,
            decoded.entries.map((e) => [
              uuidToBytes(e.resourceId),
              e.scope === 'team' ? 1 : 2,
              e.version,
              e.reason === 'superseded'
                ? 1
                : e.reason === 'security'
                  ? 2
                  : e.reason === 'policy'
                    ? 3
                    : 4,
              e.mode === 'security-stop' ? 2 : 1,
            ]),
          )
        }
        if (!withdrawalFailed && selected.length > 0) {
          if (!selected.every((v) => rawCborRows.has(v))) {
            await this.raiseScopeAlarm(
              ctx,
              http,
              teamId,
              localState,
              'invalid_object',
              'Incomplete project withdrawal list history.',
              projectId,
              projState.head,
            )
          } else {
            // Use protocol `mergeWithdrawals` so mode-2 security withdrawals strictly override mode-1.
            const merged = mergeWithdrawals(
              selected,
              rawCborRows as unknown as Map<number, import('@shared/team-crypto/cbor').Value[]>,
            )
            for (const row of merged) {
              const rId = bytesToUuid(row[0] as Uint8Array)
              const rScope = (row[1] as number) === 1 ? 'team' : 'project'
              const rVer = row[2] as number
              const rReasonCode = row[3] as number
              const rModeCode = row[4] as number
              const k = `${rScope}:${rId}:${rVer}`
              const existing = teamWithdrawals.get(k)
              const nextMode = rModeCode === 2 ? 'security-stop' : 'block-new'
              if (!existing || nextMode === 'security-stop') {
                teamWithdrawals.set(k, {
                  reason:
                    rReasonCode === 1
                      ? 'superseded'
                      : rReasonCode === 2
                        ? 'security'
                        : rReasonCode === 3
                          ? 'policy'
                          : 'other',
                  mode: nextMode,
                  fromScope: 'project',
                })
              }
            }
          }
        }
      }

      // Type 3: Project resources (fetch metadata list then encrypted latest object per resource).
      if ((localState.projectLockStates[projectId]?.level ?? 'none') === 'none') {
        const seenProjRes = new Set<string>()
        const projResList = await http.listProjectResources(teamId, projectId)
        if (projResList.ok && Array.isArray(projResList.data.resources)) {
          for (const item of projResList.data.resources) {
            const objRes = await http.getProjectResourceVersion(teamId, projectId, item.id)
            if (!objRes.ok) {
              const fallback = cachedResources.find(
                (r) =>
                  r.scope === 'project' && r.projectId === projectId && r.resourceId === item.id,
              )
              if (fallback) allResources.push({ ...fallback })
              continue
            }
            const dec = this.tryDecryptResourceVersion(
              teamStatesBySeq,
              projStatesBySeq,
              item.id,
              objRes.data,
              projKeys,
              localState,
              'project',
              projectId,
              true,
            )
            if (dec === 'rollback') {
              await this.raiseScopeAlarm(
                ctx,
                http,
                teamId,
                localState,
                'chain_conflict',
                'Project resource version rollback detected.',
                projectId,
                projState.head,
              )
              break
            }
            if (dec) {
              const actKey = `project:${dec.resourceId}:${dec.version}:${dec.digestHex}`
              if (activeSet.has(actKey)) {
                dec.active = true
                dec.activeProjectIds = [projectId]
              }
              seenProjRes.add(`${dec.resourceId}:${dec.version}`)
              allResources.push(dec)
            }
          }
        } else {
          for (const r of cachedResources) {
            if (r.scope === 'project' && r.projectId === projectId) allResources.push({ ...r })
          }
        }
        // Also fetch any older activated project/team resource version if a newer draft exists.
        for (const entry of activatedEntries) {
          if (
            entry.scope === 'project' &&
            !seenProjRes.has(`${entry.resourceId}:${entry.version}`)
          ) {
            const histObj = await http.getProjectResourceVersion(
              teamId,
              projectId,
              entry.resourceId,
              entry.version,
            )
            if (histObj.ok) {
              const dec = this.tryDecryptResourceVersion(
                teamStatesBySeq,
                projStatesBySeq,
                entry.resourceId,
                histObj.data,
                projKeys,
                localState,
                'project',
                projectId,
                false,
              )
              if (dec && dec !== 'rollback' && dec.digestHex === entry.digestHex) {
                dec.active = true
                dec.activeProjectIds = [projectId]
                seenProjRes.add(`${dec.resourceId}:${dec.version}`)
                allResources.push(dec)
              }
            }
          }
        }
        // Mark active team-scoped resources referenced by this project's activation table.
        for (const r of allResources) {
          if (r.scope === 'team') {
            const actKey = `team:${r.resourceId}:${r.version}:${r.digestHex}`
            if (activeSet.has(actKey)) {
              r.active = true
              const list = r.activeProjectIds ?? []
              if (!list.includes(projectId)) list.push(projectId)
              r.activeProjectIds = list
            }
          }
        }
      }
    }

    const activeMemberHexes = [...projState.members.keys()].filter((h) =>
      active(projState, teamState, h),
    )
    const activeLeadHexes = activeMemberHexes.filter((h) => lead(projState, teamState, h))
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    const myRole: ProjectRole | null = active(projState, teamState, myAccountHex)
      ? projState.members.get(myAccountHex)?.role === 1
        ? 'lead'
        : 'member'
      : null
    const kind4 = [...projState.devices.values()].find((d) => d.kind === 4 && !d.revoked)
    const custodianId = kind4?.account ? bytesToUuid(hexToBytes(kind4.account)) : null
    const projectMembers: TeamProjectMemberRecord[] = activeMemberHexes.map((h) => {
      const uuid = bytesToUuid(hexToBytes(h))
      return {
        accountId: uuid,
        displayName: memberNameById.get(uuid) ?? uuid.slice(0, 8),
        role: projState.members.get(h)?.role === 1 ? 'lead' : 'member',
        unconfirmed: eff?.unconfirmed.has(h) ?? false,
        blocked: eff?.blocked.has(h) ?? false,
      }
    })

    const finalLockState = localState.projectLockStates[projectId] ?? { level: 'none' as const }
    return {
      projectId,
      teamId,
      code: projectCode,
      name,
      description,
      myRole,
      leadCount: activeLeadHexes.length,
      memberCount: activeMemberHexes.length,
      leaderless: activeMemberHexes.length > 0 && activeLeadHexes.length === 0,
      empty: activeMemberHexes.length === 0,
      members: projectMembers,
      hasProjectRecovery: Boolean(kind4),
      projectRecoveryCustodianId: custodianId,
      projectRecoveryCustodianName: custodianId ? (memberNameById.get(custodianId) ?? null) : null,
      chainSeq: projState.head?.[0] ?? 0,
      keyEpoch: projState.epoch,
      rekeyPending: projRekeys.length > 0,
      recovering: projState.recovering,
      writesPaused: Boolean(eff?.pauseWrites || projRekeys.length > 0 || projState.recovering),
      markedPublicationsCount: eff?.marked.size ?? 0,
      repo,
      localBinding: repoBinding,
      activeResourcesCount: activeSet.size,
      lockState: finalLockState,
    }
  }

  private resolveStatesForObjectHeader(
    header: Uint8Array,
    teamStatesBySeq: Map<number, State>,
    projStatesBySeq?: Map<number, State>,
    isRewrap = false,
  ): { scopeState: State; teamState?: State; teamHead: Head; projectHead?: Head } | null {
    try {
      const required = isRewrap
        ? [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12]
        : [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13]
      const m = cborMap(decode(header), required, [3, 10])
      const th = parseHead(m.get(9))
      const teamSnap = teamStatesBySeq.get(th[0])
      if (!teamSnap) return null
      if (projStatesBySeq) {
        if (!m.has(10)) return null
        const ph = parseHead(m.get(10))
        const projSnap = projStatesBySeq.get(ph[0])
        if (!projSnap) return null
        return { scopeState: projSnap, teamState: teamSnap, teamHead: th, projectHead: ph }
      }
      return { scopeState: teamSnap, teamHead: th }
    } catch {
      return null
    }
  }

  private unwrapObjectDek(
    teamStatesBySeq: Map<number, State>,
    projStatesBySeq: Map<number, State> | undefined,
    verified: ReturnType<typeof verifyObject>,
    record: WireObjectRecord,
    keysByEpoch: Record<string, string>,
  ): Uint8Array | null {
    const directKeyB64 = keysByEpoch[String(verified.ctx.epoch)]
    if (directKeyB64) {
      const epochKey = fromBase64(directKeyB64)
      try {
        return unwrapDEK(epochKey, verified.wrapNonce, verified.wrapped, wrapAAD(verified.ctx))
      } finally {
        epochKey.fill(0)
      }
    }
    // §5.5: Try verified rewrap records whose epoch is held by this device.
    for (const w of record.wraps ?? []) {
      try {
        const wBody = fromBase64(w.record)
        const wSig = fromBase64(w.signature)
        const wStates = this.resolveStatesForObjectHeader(
          wBody,
          teamStatesBySeq,
          projStatesBySeq,
          true,
        )
        if (!wStates) continue
        const wVerified = verifyRewrap(
          wStates.scopeState,
          wStates.teamState,
          { body: wBody, signature: wSig },
          verified.ctx,
        )
        const wKeyB64 = keysByEpoch[String(wVerified.ctx.epoch)]
        if (!wKeyB64) continue
        const wKey = fromBase64(wKeyB64)
        try {
          return unwrapDEK(
            wKey,
            wVerified.wrapNonce,
            wVerified.wrapped,
            wrapAAD({ ...verified.ctx, epoch: wVerified.ctx.epoch }),
          )
        } finally {
          wKey.fill(0)
        }
      } catch {
        // Ignore unusable rewrap candidate and continue.
      }
    }
    return null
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
        versionPoint: { version: number; team: Head; project?: Head }
        verified: ReturnType<typeof verifyObject>
      }
    | {
        ok: false
        reason: 'invalid' | 'no_key'
        versionPoint?: { version: number; team: Head; project?: Head }
      } {
    try {
      const header = fromBase64(record.header)
      const ciphertext = fromBase64(record.ciphertext)
      const signature = fromBase64(record.signature)
      const resolved = this.resolveStatesForObjectHeader(header, teamStatesBySeq, projStatesBySeq)
      if (!resolved) return { ok: false, reason: 'invalid' }
      const verified = verifyObject(
        resolved.scopeState,
        resolved.teamState,
        { body: header, signature },
        ciphertext,
        pub,
      )
      const versionPoint = {
        version: verified.ctx.version,
        team: resolved.teamHead,
        ...(resolved.projectHead ? { project: resolved.projectHead } : {}),
      }
      if (enforceWatermark) {
        const wmKey = `${projectId ?? 'team'}:${verified.ctx.type}:${bytesToUuid(verified.ctx.id)}`
        const prev = localState.highestVersions[wmKey]
        if (prev) {
          checkVersion(
            {
              version: prev.version,
              team: [prev.teamSeq, fromBase64(prev.teamHashB64)],
              ...(prev.projectSeq !== undefined && prev.projectHashB64
                ? { project: [prev.projectSeq, fromBase64(prev.projectHashB64)] }
                : {}),
            },
            versionPoint,
          )
        }
        if (!prev || verified.ctx.version >= prev.version) {
          localState.highestVersions[wmKey] = {
            version: verified.ctx.version,
            teamSeq: resolved.teamHead[0],
            teamHashB64: toBase64(resolved.teamHead[1]),
            ...(resolved.projectHead
              ? {
                  projectSeq: resolved.projectHead[0],
                  projectHashB64: toBase64(resolved.projectHead[1]),
                }
              : {}),
          }
        }
      }
      const dek = this.unwrapObjectDek(
        teamStatesBySeq,
        projStatesBySeq,
        verified,
        record,
        keysByEpoch,
      )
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
    teamStatesBySeq: Map<number, State>,
    projStatesBySeq: Map<number, State> | undefined,
    resourceId: string,
    item: WireObjectRecord,
    keysByEpoch: Record<string, string>,
    localState: StoredTeamState,
    scope: 'team' | 'project',
    projectId: string | null,
    enforceWatermark: boolean,
  ): DecryptedResourceVersion | 'rollback' | null {
    try {
      const header = fromBase64(item.header)
      const ciphertext = fromBase64(item.ciphertext)
      const signature = fromBase64(item.signature)
      const resolved = this.resolveStatesForObjectHeader(header, teamStatesBySeq, projStatesBySeq)
      if (!resolved) return null
      const verified = verifyObject(
        resolved.scopeState,
        resolved.teamState,
        { body: header, signature },
        ciphertext,
      )
      if (verified.ctx.type !== 3 || bytesToUuid(verified.ctx.id) !== resourceId) return null
      if (enforceWatermark) {
        const wmKey = `${projectId ?? 'team'}:3:${resourceId}`
        const prev = localState.highestVersions[wmKey]
        const after = {
          version: verified.ctx.version,
          team: resolved.teamHead,
          ...(resolved.projectHead ? { project: resolved.projectHead } : {}),
        }
        if (prev) {
          try {
            checkVersion(
              {
                version: prev.version,
                team: [prev.teamSeq, fromBase64(prev.teamHashB64)],
                ...(prev.projectSeq !== undefined && prev.projectHashB64
                  ? { project: [prev.projectSeq, fromBase64(prev.projectHashB64)] }
                  : {}),
              },
              after,
            )
          } catch {
            return 'rollback'
          }
        }
        if (!prev || verified.ctx.version >= prev.version) {
          localState.highestVersions[wmKey] = {
            version: verified.ctx.version,
            teamSeq: resolved.teamHead[0],
            teamHashB64: toBase64(resolved.teamHead[1]),
            ...(resolved.projectHead
              ? {
                  projectSeq: resolved.projectHead[0],
                  projectHashB64: toBase64(resolved.projectHead[1]),
                }
              : {}),
          }
        }
      }
      const dek = this.unwrapObjectDek(
        teamStatesBySeq,
        projStatesBySeq,
        verified,
        item,
        keysByEpoch,
      )
      if (!dek) return null
      let plain: Uint8Array
      try {
        plain = decryptObject(dek, verified.nonce, header, ciphertext, verified.ctx.type)
      } finally {
        dek.fill(0)
      }
      const decoded = decodeResourceVersion(plain)
      return {
        resourceId,
        scope,
        projectId,
        kind: decoded.kind,
        name: decoded.name,
        body: decoded.body,
        summary: decoded.summary ?? null,
        version: verified.ctx.version,
        digestHex: bytesToHex(objectDigest(header, ciphertext)),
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

  private buildRemovedTeamSnapshot(
    ctx: TeamTransportContext,
    teamId: string,
    name: string,
    localState: StoredTeamState,
  ): TeamDetailSnapshot {
    return {
      summary: {
        teamId,
        instanceId: ctx.instanceId,
        instanceName: ctx.name,
        instanceOrigin: ctx.origin,
        company: ctx.mode === 'self-hosted',
        name,
        myAccountId: ctx.accountId,
        myRole: 'member',
        recoveryMode: 'members-only',
        companyRecoveryFingerprint: null,
        memberCount: 0,
        projectCount: 0,
        myDeviceId: null,
        myDeviceFingerprint: null,
        myDeviceStatus: 'removed',
        chainSeq: 0,
        keyEpoch: 0,
        rekeyPending: false,
        rekeyPendingSince: null,
        restoreReplayMode: false,
        lockState: { level: 'none' },
        pendingApprovalsCount: 0,
        deviceResetNotices: [],
        method4Confirmation: null,
        removedInfo: localState.removedInfo ?? { byName: null, at: this.now(), keysCleared: true },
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
      postRemovalChecklists: [],
    }
  }

  private buildLockedTeamSnapshot(
    ctx: TeamTransportContext,
    teamId: string,
    name: string,
    localState: StoredTeamState,
  ): TeamDetailSnapshot {
    return {
      summary: {
        teamId,
        instanceId: ctx.instanceId,
        instanceName: ctx.name,
        instanceOrigin: ctx.origin,
        company: ctx.mode === 'self-hosted',
        name,
        myAccountId: ctx.accountId,
        myRole: 'member',
        recoveryMode: 'members-only',
        companyRecoveryFingerprint: null,
        memberCount: 0,
        projectCount: 0,
        myDeviceId: null,
        myDeviceFingerprint: null,
        myDeviceStatus: 'approved',
        chainSeq: localState.teamChain.length,
        keyEpoch: 0,
        rekeyPending: false,
        rekeyPendingSince: null,
        restoreReplayMode: false,
        lockState: localState.lockState,
        pendingApprovalsCount: 0,
        deviceResetNotices: localState.deviceResetNotices,
        method4Confirmation: localState.method4Confirmation,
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
    }
  }

  /** Creates a single-use team invite; for directed invites, keeps verification secret `v` strictly local. */
  async createInvite(input: CreateInviteInput): Promise<TeamActionResult<TeamInviteRecord>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(input.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved

    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
    )
    if (!secrets?.device || localState.teamChain.length === 0) {
      return { ok: false, code: 'unauthorized' }
    }

    const res = await http.createInvite(input.teamId, {
      ...(input.targetAccountId ? { accountId: input.targetAccountId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
    })
    if (!res.ok) return mapHttpError(res)

    const inviteId = res.data.id
    this.recentInviteLinks.set(inviteId, res.data.link)
    let nativeLink: string | null = null
    let fourPartCode: string | null = null
    const parsedWeb = parseTeamInviteLink(res.data.link, { allowLoopbackHttp: true })
    if (input.targetAccountId && parsedWeb) {
      // Directed invite: generate 16B local secret `v`, never put `v` in https:// link (§4.4).
      const secretV = randomBytes(16)
      const head = localState.teamChain[localState.teamChain.length - 1]!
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
        method: 3 | 4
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
        method: native.method,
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
        method: 4,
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
        method: parsed.method,
        ...(parsed.method === 3 ? { secretV: parsed.secret, anchor: parsed.anchor } : {}),
      }
    } catch {
      return { ok: false, code: 'invalid_code' }
    }
  }

  private async findTransportByInstanceUuid(uuid: string): Promise<TeamTransportContext | null> {
    for (const id of this.options.listSignedInInstanceIds()) {
      const ctx = await this.options.resolveTransport(id)
      if (ctx && ctx.instanceUuid === uuid) return ctx
    }
    return null
  }

  private async findTransportByOrigin(origin: string): Promise<TeamTransportContext | null> {
    for (const id of this.options.listSignedInInstanceIds()) {
      const ctx = await this.options.resolveTransport(id)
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
      recoveryMode: TeamRecoveryMode
      companyRecoveryFingerprint: string | null
      method: 3 | 4
      anchorVerified: boolean
      expiresAt: string
    }>
  > {
    const resolved = await this.resolveInviteInput(rawInput, explicitInstanceId)
    if (!resolved.ok) return resolved
    const { ctx, http, token, method, anchor } = resolved

    const previewRes = await http.previewInvite(token)
    if (!previewRes.ok) return mapHttpError(previewRes)
    const p = previewRes.data

    // Fetch full invite team chain using `hasMore` pagination.
    const commits: StoredChainCommit[] = []
    let chainTeamId: string | undefined = p.teamId
    let fromSeq = 0
    let hasMore = true
    while (hasMore) {
      const chainRes = await http.fetchInviteChain(token, fromSeq)
      if (!chainRes.ok) return mapHttpError(chainRes)
      if (!chainTeamId && chainRes.data.teamId) chainTeamId = chainRes.data.teamId
      for (const c of chainRes.data.commits) {
        if (c.seq < commits.length) continue
        commits.push({
          seq: c.seq,
          hashB64: c.hash,
          bodyB64: c.body,
          signatureB64: c.signature,
          receiptB64: c.receipt,
        })
      }
      fromSeq = commits.length
      hasMore = chainRes.data.hasMore && chainRes.data.commits.length > 0
    }
    if (!chainTeamId) return { ok: false, code: 'service' }

    try {
      const replay = this.replayTeamChain(ctx, chainTeamId, commits)
      const isDirected = p.requiresConfirmation === false
      const effectiveMethod: 3 | 4 = method === 3 && isDirected && anchor ? 3 : 4
      if (effectiveMethod === 3 && anchor) {
        const anchoredRow = replay.verified[anchor[0]]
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
          teamId: chainTeamId,
          teamName: p.name,
          inviterId: p.inviterId,
          inviterName: null,
          projectId: null,
          recoveryMode,
          companyRecoveryFingerprint: kind5
            ? fingerprint({ sign: kind5.sign, kem: kind5.kem })
            : null,
          method: effectiveMethod,
          anchorVerified: effectiveMethod === 3,
          expiresAt: '',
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
  ): Promise<
    TeamActionResult<{ teamId: string; status: 'active' | 'pending'; requestId: string }>
  > {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const preview = await this.previewInviteWithChain(rawInput, explicitInstanceId)
    if (!preview.ok) return preview
    const resolved = await this.resolveInviteInput(rawInput, explicitInstanceId)
    if (!resolved.ok) return resolved
    const { ctx, http, token, secretV } = resolved

    const claimRes = await http.claimInvite(token)
    if (!claimRes.ok) return mapHttpError(claimRes)
    const { teamId, inviteId, status } = claimRes.data

    const enrolled = await this.createDeviceEnrollmentInternal({
      ctx,
      http,
      teamId,
      inviteId,
      secretV: preview.data.anchorVerified ? secretV : undefined,
      method4Preview: !preview.data.anchorVerified
        ? {
            recovery: preview.data.recoveryMode,
            companyFingerprint: preview.data.companyRecoveryFingerprint,
          }
        : undefined,
    })
    if (!enrolled.ok) return enrolled

    this.teamInstances.set(teamId, ctx.instanceId)
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { teamId, status, requestId: enrolled.data.requestId } }
  }

  /** Starts (or restarts after timeout/expiry) device enrollment on a team (QR + SAS). */
  async startOwnDeviceEnrollment(
    teamId: string,
    explicitInstanceId?: string,
  ): Promise<TeamActionResult<{ requestId: string; qrPayload: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId, explicitInstanceId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    // Preserve method-4 preview context when re-requesting after an open-invite SAS timeout or expiry.
    const existing = await readTeamSecrets(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const preservedMethod4Preview = !existing?.device
      ? existing?.pendingEnrollment?.method4Preview
      : undefined
    const res = await this.createDeviceEnrollmentInternal({
      ctx: resolved.ctx,
      http: resolved.http,
      teamId,
      ...(preservedMethod4Preview ? { method4Preview: preservedMethod4Preview } : {}),
    })
    if (!res.ok) return res
    await this.syncTeam(resolved.ctx.instanceId, teamId)
    return { ok: true, data: { requestId: res.data.requestId, qrPayload: res.data.qrPayload } }
  }

  private async createDeviceEnrollmentInternal(params: {
    ctx: TeamTransportContext
    http: TeamHttpClient
    teamId: string
    inviteId?: string
    secretV?: Uint8Array
    method4Preview?: { recovery: TeamRecoveryMode; companyFingerprint: string | null }
  }): Promise<TeamActionResult<{ requestId: string; deviceId: string; qrPayload: string }>> {
    const { ctx, http, teamId, inviteId, secretV, method4Preview } = params
    const dev = generateDevice()
    const deviceNonce = randomBytes(16)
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
      const qrPayload = `yuyu-team-enroll:${toBase64Url(signed.body)}`
      const res = await http.createDeviceRequest(teamId, {
        body: toBase64(signed.body),
        signature: toBase64(signed.signature),
      })
      if (!res.ok) return mapHttpError(res)

      const existing =
        (await readTeamSecrets(
          this.options.userDataPath,
          ctx.storageKey,
          ctx.accountId,
          teamId,
          this.options.cipher,
        )) ?? emptyTeamSecrets()

      existing.pendingEnrollment = {
        requestId,
        deviceId: devId,
        kind: 1,
        seedB64: toBase64(dev.seed),
        secretB64: toBase64(dev.secret),
        signB64: toBase64(dev.sign),
        kemB64: toBase64(dev.kem),
        deviceNonceB64: toBase64(deviceNonce),
        qrPayload,
        ...(inviteId ? { inviteId } : {}),
        hasLinkMac: Boolean(mac),
        revealed: false,
        expiresAt: res.data.expiresAt,
        ...(method4Preview ? { method4Preview } : {}),
      }
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        existing,
      )
      return { ok: true, data: { requestId, deviceId: devId, qrPayload } }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      dev.seed.fill(0)
      dev.secret.fill(0)
      deviceNonce.fill(0)
    }
  }

  /** Step 2 of commitment-reveal SAS (§4.3): approver sends sticky 16B challenge nonce. */
  async startSasChallenge(
    teamId: string,
    requestId: string,
  ): Promise<TeamActionResult<{ expiresAt: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved

    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

    const listRes = await http.listDeviceRequests(teamId)
    if (!listRes.ok) return mapHttpError(listRes)
    const target = listRes.data.requests.find((r) => r.requestId === requestId)
    if (!target) return { ok: false, code: 'not_found' }

    const parsedReq = verifyEnrollment({
      body: fromBase64(target.body),
      signature: fromBase64(target.signature),
    })

    // Reuse sticky approver nonce per requestId (§4.3: never overwrite).
    let challenge = secrets.approverChallenges[requestId]
    if (!challenge) {
      const nonce = randomBytes(16)
      challenge = {
        nonceCommitB64: toBase64(parsedReq.commitment),
        approverDeviceId: secrets.device.deviceId,
        approverNonceB64: toBase64(nonce),
        createdAt: this.now(),
      }
      secrets.approverChallenges[requestId] = challenge
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
    }

    const res = await http.postSasChallenge(teamId, requestId, {
      approverDeviceId: challenge.approverDeviceId,
      nonce: challenge.approverNonceB64,
    })
    if (!res.ok) return mapHttpError(res)
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { expiresAt: res.data.expiresAt } }
  }

  /** Step 3 of commitment-reveal SAS (§4.3): applicant locks single approver challenge, then reveals nonce. */
  async lockAndRevealSas(
    teamId: string,
    approverDeviceId: string,
  ): Promise<TeamActionResult<{ safetyCode: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved

    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const pe = secrets?.pendingEnrollment
    if (!secrets || !pe) return { ok: false, code: 'not_found' }

    // Single-use constraint (§4.3): once revealed, refuse switching to a different approver challenge.
    if (pe.revealed && pe.lockedApproverDeviceId !== approverDeviceId) {
      return {
        ok: false,
        code: 'validation',
        message: 'Start a new device request to verify with a different approver.',
      }
    }

    const detailRes = await http.getDeviceRequest(teamId, pe.requestId)
    if (!detailRes.ok) return mapHttpError(detailRes)
    const chosen = detailRes.data.challenges.find((c) => c.approverDeviceId === approverDeviceId)
    if (!chosen) return { ok: false, code: 'not_found' }

    // Persist locked approver BEFORE sending /reveal!
    if (!pe.lockedApproverDeviceId) {
      pe.lockedApproverDeviceId = chosen.approverDeviceId
      pe.lockedApproverNonceB64 = chosen.nonce
      pe.lockedApproverSignB64 = chosen.signPk
      pe.lockedApproverKemB64 = chosen.kemPk
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
    }

    if (!pe.revealed) {
      const matchesLocalNonce = (wireNonce: string | undefined): boolean => {
        if (!wireNonce) return false
        try {
          return equalBytes(fromBase64(wireNonce), fromBase64(pe.deviceNonceB64))
        } catch {
          return false
        }
      }
      if (!matchesLocalNonce(detailRes.data.revealedNonce)) {
        const revealRes = await http.revealSasNonce(teamId, pe.requestId, pe.deviceNonceB64)
        if (!revealRes.ok) {
          // If the /reveal response was lost in flight or conflicted on retry, re-read the
          // request once: if the server already recorded our exact nonce, continue and show digits.
          const verifyRes = await http.getDeviceRequest(teamId, pe.requestId)
          if (!verifyRes.ok || !matchesLocalNonce(verifyRes.data.revealedNonce)) {
            return mapHttpError(revealRes)
          }
        }
      }
      pe.revealed = true
      await writeTeamSecrets(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        this.options.cipher,
        secrets,
      )
    }

    // Compare locally persisted locked nonce against fresh server challenge nonce.
    const code = safetyCode(
      {
        instance: uuidToBytes(ctx.instanceUuid),
        team: uuidToBytes(teamId),
        account: uuidToBytes(ctx.accountId),
        sign: fromBase64(pe.signB64),
        kem: fromBase64(pe.kemB64),
        kind: pe.kind,
        request: uuidToBytes(pe.requestId),
        commitment: nonceCommit(fromBase64(pe.deviceNonceB64)),
      },
      fromBase64(pe.deviceNonceB64),
      { sign: fromBase64(pe.lockedApproverSignB64!), kem: fromBase64(pe.lockedApproverKemB64!) },
      fromBase64(pe.lockedApproverNonceB64!),
      fromBase64(chosen.nonce),
    )

    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { safetyCode: code } }
  }

  /**
   * Approves a pending device enrollment request on an already-approved device.
   * - `invite-link`: verifies local `enroll-mac` against saved `v`, then deletes `v`.
   * - `own-qr`: verifies scanned `yuyu-team-enroll:...` against `GET T/devices/requests/{id}`.
   * - `own-sas` / `admin-sas`: requires all 3 groups of the commitment-reveal safety code (no skip!).
   * - Open-invite claimants are admitted via `POST T/invites/{id}/confirm` with optional project grant.
   */
  async approveDeviceRequest(params: {
    teamId: string
    requestId: string
    method: 'own-qr' | 'own-sas' | 'invite-link' | 'admin-sas'
    scannedQrPayload?: string
    confirmedSafetyCodeGroups?: string[]
  }): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved

    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device || localState.lockState.level !== 'none') {
      return { ok: false, code: 'unauthorized' }
    }

    // Fetch exact device request detail directly (`GET T/devices/requests/{id}`) per §4.2/§4.3.
    const detailRes = await http.getDeviceRequest(params.teamId, params.requestId)
    if (!detailRes.ok && isConfirmedServerNotFound(detailRes)) {
      return { ok: false, code: 'request_expired' }
    }
    if (
      detailRes.ok &&
      (detailRes.data.status === 'expired' ||
        detailRes.data.status === 'rejected' ||
        detailRes.data.status === 'withdrawn' ||
        (detailRes.data.expiresAt &&
          Number.isFinite(Date.parse(detailRes.data.expiresAt)) &&
          Date.parse(detailRes.data.expiresAt) <= this.now()))
    ) {
      return { ok: false, code: 'request_expired' }
    }
    let reqBodyB64: string | undefined = detailRes.ok ? detailRes.data.body : undefined
    let reqSigB64: string | undefined = detailRes.ok ? detailRes.data.signature : undefined
    let reqAccountId: string | undefined = detailRes.ok ? detailRes.data.accountId : undefined
    let reqDeviceId: string | undefined = detailRes.ok ? detailRes.data.deviceId : undefined
    let reqRevealedNonce: string | undefined = detailRes.ok
      ? detailRes.data.revealedNonce
      : undefined
    let reqInviteId: string | undefined = detailRes.ok ? detailRes.data.inviteId : undefined
    const reqChallenges = detailRes.ok ? detailRes.data.challenges : []

    if (!reqBodyB64 || !reqSigB64 || !reqAccountId || !reqDeviceId) {
      const listRes = await http.listDeviceRequests(params.teamId)
      if (!listRes.ok) return mapHttpError(listRes)
      const listed = listRes.data.requests.find((r) => r.requestId === params.requestId)
      if (!listed) return { ok: false, code: 'not_found' }
      reqBodyB64 = listed.body
      reqSigB64 = listed.signature
      reqAccountId = listed.accountId
      reqDeviceId = listed.deviceId
      reqRevealedNonce = reqRevealedNonce ?? listed.revealedNonce
      reqInviteId = reqInviteId ?? listed.inviteId
    }

    const rawReqBody = fromBase64(reqBodyB64)
    const parsedReq = verifyEnrollment({
      body: rawReqBody,
      signature: fromBase64(reqSigB64),
    })
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const teamState = teamReplay.state
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    const targetHex = bytesToHex(uuidToBytes(reqAccountId))
    const existingActiveCount = [...teamState.devices.values()].filter(
      (d) => !d.revoked && d.kind <= 2 && d.account === targetHex,
    ).length
    const isOwnRequest = reqAccountId === ctx.accountId

    // Explicitly enforce approval method vs target account and active device count preconditions.
    if (params.method === 'own-qr' || params.method === 'own-sas') {
      if (!isOwnRequest || existingActiveCount === 0) {
        return { ok: false, code: 'unauthorized' }
      }
    } else {
      if (
        isOwnRequest ||
        existingActiveCount > 0 ||
        !isTeamManager(teamState, myAccountHex) ||
        targetHex === teamState.owner
      ) {
        return { ok: false, code: 'unauthorized' }
      }
    }

    // Method-specific verification (zero bypass!).
    if (params.method === 'own-qr') {
      const qr = params.scannedQrPayload?.trim() ?? ''
      if (!qr.startsWith('yuyu-team-enroll:')) {
        return { ok: false, code: 'invalid_code' }
      }
      let scannedBytes: Uint8Array
      let scannedInstanceId: string
      let scannedTeamId: string
      let scannedAccountId: string
      let scannedRequestId: string
      try {
        scannedBytes = fromBase64Url(qr.slice('yuyu-team-enroll:'.length))
        const m = cborMap(decode(scannedBytes), [0, 1, 2, 3, 4, 5, 6, 7], [8, 9])
        scannedInstanceId = bytesToUuid(cborBytes(m.get(0), 16))
        scannedTeamId = bytesToUuid(cborBytes(m.get(1), 16))
        scannedAccountId = bytesToUuid(cborBytes(m.get(2), 16))
        scannedRequestId = bytesToUuid(cborBytes(m.get(7), 16))
      } catch {
        return { ok: false, code: 'invalid_code' }
      }
      if (
        scannedInstanceId !== ctx.instanceUuid ||
        scannedTeamId !== params.teamId ||
        scannedAccountId !== ctx.accountId
      ) {
        return { ok: false, code: 'invalid_code' }
      }
      // Different requestId means the user pasted the approval code of another pending device;
      // reject cleanly without locking the team. Alarm only when the SAME requestId differs.
      if (scannedRequestId !== params.requestId) {
        return { ok: false, code: 'wrong_device_code' }
      }
      if (!equalBytes(scannedBytes, rawReqBody)) {
        await this.raiseScopeAlarm(
          ctx,
          http,
          params.teamId,
          localState,
          'invalid_signature',
          'Scanned device QR payload did not match server enrollment request.',
        )
        return { ok: false, code: 'invalid_code' }
      }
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
          http,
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
      const myServerChallenge = reqChallenges.find(
        (c) => c.approverDeviceId === secrets.device!.deviceId,
      )
      if (!challenge) {
        return { ok: false, code: 'validation' }
      }
      if (
        !myServerChallenge ||
        (myServerChallenge.expiresAt &&
          Number.isFinite(Date.parse(myServerChallenge.expiresAt)) &&
          Date.parse(myServerChallenge.expiresAt) <= this.now())
      ) {
        return { ok: false, code: 'sas_expired' }
      }
      if (!reqRevealedNonce) {
        return { ok: false, code: 'validation' }
      }
      const revealed = fromBase64(reqRevealedNonce)
      if (!equalBytes(nonceCommit(revealed), fromBase64(challenge.nonceCommitB64))) {
        await this.raiseScopeAlarm(
          ctx,
          http,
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
          http,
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
    let projectGrantId: string | null = null
    try {
      if (existingActiveCount > 0) {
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
        const teamBackfill = await this.buildBackfillEnvelopesForDevice(
          teamState,
          undefined,
          reqDeviceId,
          parsedReq.kem,
          secrets.teamKeys,
          teamState.members.get(targetHex)?.epoch ?? 1,
        )
        const res = await http.approveDeviceRequest(params.teamId, params.requestId, {
          teamCommit: encodeEnvelopeJson(built),
          backfillEnvelopes: teamBackfill.slice(0, BACKFILL_BATCH_MAX),
        })
        if (!res.ok) return mapHttpError(res)

        // Upload any remaining team backfill batches (> 500 epochs) via POST T/envelopes.
        for (let i = BACKFILL_BATCH_MAX; i < teamBackfill.length; i += BACKFILL_BATCH_MAX) {
          await http.postTeamEnvelopes(params.teamId, {
            senderDeviceId: secrets.device.deviceId,
            envelopes: teamBackfill.slice(i, i + BACKFILL_BATCH_MAX),
          })
        }

        // Backfill PK envelopes for every project the member belongs to.
        for (const [projId, projChain] of Object.entries(localState.projectChains)) {
          const projKeys = secrets.projectKeys[projId]
          if (!projKeys || Object.keys(projKeys).length === 0 || projChain.length === 0) continue
          try {
            const projReplay = this.replayProjectChain(
              ctx,
              params.teamId,
              projId,
              projChain,
              teamReplay.statesBySeq,
              teamReplay.verified,
            )
            if (!active(projReplay.state, built.nextState, targetHex)) continue
            const minEpoch = projReplay.state.members.get(targetHex)?.epoch ?? 1
            const projBackfill = await this.buildBackfillEnvelopesForDevice(
              projReplay.state,
              built.nextState,
              reqDeviceId,
              parsedReq.kem,
              projKeys,
              minEpoch,
            )
            for (let i = 0; i < projBackfill.length; i += BACKFILL_BATCH_MAX) {
              await http.postProjectEnvelopes(params.teamId, projId, {
                senderDeviceId: secrets.device.deviceId,
                envelopes: projBackfill.slice(i, i + BACKFILL_BATCH_MAX),
              })
            }
          } catch {
            // Skip locked or uninitialized project during own-device backfill.
          }
        }
      } else {
        // New member or all-devices-lost reset (method 3 or 4): rotate TK!
        const built = await buildTeamAddMemberAndDeviceCommit({
          state: teamState,
          signer: signing,
          memberAccountId: reqAccountId,
          memberDevice: { sign: parsedReq.sign, kem: parsedReq.kem },
          memberDeviceKind: parsedReq.kind as 1 | 2,
          method: params.method === 'invite-link' ? 3 : 4,
          requestId: params.requestId,
        })

        // Detect pending open invite and optional attached project grant.
        const invitesRes = await http.listInvites(params.teamId)
        const matchingOpenInvite = invitesRes.ok
          ? invitesRes.data.invites.find(
              (inv) =>
                !inv.accountId &&
                ((reqInviteId && inv.id === reqInviteId) || inv.claimedBy === reqAccountId),
            )
          : undefined
        const attachedProjectId =
          matchingOpenInvite?.projectId ??
          (reqInviteId ? secrets.inviteSecrets[reqInviteId]?.projectId : undefined) ??
          null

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
            const projReplay = this.replayProjectChain(
              ctx,
              params.teamId,
              attachedProjectId,
              localState.projectChains[attachedProjectId]!,
              teamReplay.statesBySeq,
              teamReplay.verified,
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
          const confirmRes = await http.confirmOpenInvite(params.teamId, matchingOpenInvite.id, {
            accountId: reqAccountId,
            teamCommit: encodeEnvelopeJson(built),
            teamEnvelopes: envelopeMapToWire(built.envelopes),
            ...(projectGrant
              ? {
                  projectCommit: projectGrant.commit,
                  projectEnvelopes: projectGrant.envelopes,
                }
              : {}),
          })
          if (!confirmRes.ok) return mapHttpError(confirmRes)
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
          if (!res.ok) return mapHttpError(res)
        }

        secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
        if (projectGrant) {
          projectGrantId = projectGrant.projectId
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
      // §5.5: Rewrap active project control objects under the new PK epoch so the newly granted member can decrypt them without historical PKs.
      if (projectGrantId) {
        await this.rewrapProjectControlObjects(ctx, http, params.teamId, projectGrantId)
      }
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  private async buildBackfillEnvelopesForDevice(
    scopeState: State,
    teamState: State | undefined,
    recipientDeviceId: string,
    recipientKemPk: Uint8Array,
    keysByEpoch: Record<string, string>,
    minEpoch: number,
  ): Promise<Array<{ epoch: number; deviceId: string; envelope: string }>> {
    const scope = scopeState.project
      ? { instance: scopeState.instance, team: scopeState.team, project: scopeState.project }
      : { instance: scopeState.instance, team: scopeState.team }
    const recipientBytes = uuidToBytes(recipientDeviceId)
    // Newest epoch first so the new device unlocks immediately (§5.3 lazy backfill order).
    const epochs = Object.keys(keysByEpoch)
      .map(Number)
      .filter((e) => Number.isFinite(e) && e >= minEpoch && e <= scopeState.epoch)
      .sort((a, b) => b - a)
    const out: Array<{ epoch: number; deviceId: string; envelope: string }> = []
    for (const epoch of epochs) {
      const rawKey = fromBase64(keysByEpoch[String(epoch)]!)
      try {
        const env = await sealEnvelope(
          {
            ...scope,
            epoch,
            recipient: recipientBytes,
            check: keyCheck(scope, epoch, rawKey),
          },
          recipientKemPk,
          rawKey,
        )
        out.push({ epoch, deviceId: recipientDeviceId, envelope: toBase64(env) })
      } finally {
        rawKey.fill(0)
      }
    }
    void teamState
    return out
  }

  /** Completes §4.4 method-4 secondary confirmation after the team chain is anchored. */
  async confirmMethod4Join(teamId: string, accept: boolean): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx } = resolved
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    const pending = localState.method4Confirmation
    if (!pending) return { ok: true, data: undefined }
    if (!accept || pending.mismatch) {
      await wipeTeamSecretsAndCache(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        { byName: null, at: this.now(), keysCleared: true },
      )
      await this.syncTeam(ctx.instanceId, teamId)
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
    await writeTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      localState,
    )
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /** Changes a member's team role (owner only; demoting admin rotates TK). */
  async changeMemberRole(
    teamId: string,
    accountId: string,
    newRole: Exclude<TeamRole, 'owner'>,
  ): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
    const teamState = this.replayTeamChain(ctx, params.teamId, localState.teamChain).state
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    if (params.force && teamState.owner !== myAccountHex) {
      return { ok: false, code: 'unauthorized' }
    }
    const anchorsRes = await http.getTeamAnchors(params.teamId, { accountIds: [params.accountId] })
    const anchors = anchorsRes.ok
      ? anchorsRes.data.anchors.map((a) => ({
          projectId: a.projectId,
          head: [a.seq, fromBase64(a.hash)] as Head,
        }))
      : []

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
        detail?.members.find((m) => m.accountId === params.accountId)?.displayName ??
        params.accountId.slice(0, 8)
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
            label: 'Code repository',
            host,
            markedDone: false,
          })),
          ...(ctx.allowedModelEndpoints ?? []).map((host, i) => ({
            id: `model-${i}`,
            kind: 'model' as const,
            label: 'Company model',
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
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const localState = await readTeamState(
      this.options.userDataPath,
      resolved.ctx.storageKey,
      resolved.ctx.accountId,
      teamId,
    )
    const cl = localState.postRemovalChecklists.find((c) => c.memberAccountId === memberAccountId)
    const item = cl?.externalItems.find((i) => i.id === itemId)
    if (item) {
      item.markedDone = !item.markedDone
      await writeTeamState(
        this.options.userDataPath,
        resolved.ctx.storageKey,
        resolved.ctx.accountId,
        teamId,
        localState,
      )
      await this.syncTeam(resolved.ctx.instanceId, teamId)
    }
    return { ok: true, data: undefined }
  }

  /** Revokes a member's device (op 7 + op 8 + field 12 anchors). */
  async revokeDevice(teamId: string, deviceId: string): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
    const teamState = this.replayTeamChain(ctx, teamId, localState.teamChain).state
    const anchorsRes = await http.getTeamAnchors(teamId, { deviceIds: [deviceId] })
    const anchors = anchorsRes.ok
      ? anchorsRes.data.anchors.map((a) => ({
          projectId: a.projectId,
          head: [a.seq, fromBase64(a.hash)] as Head,
        }))
      : []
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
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
          teamReplay.statesBySeq,
          teamReplay.verified,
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
    newRecoveryDraftToken?: string
    confirmedGroups?: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<void>> {
    // Strictly reject YCRS company recovery shares before touching keyring or network (§8.3).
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

    let newSeed: Uint8Array
    if (params.newRecoveryDraftToken && params.confirmedGroups) {
      const consumed = this.consumeRecoveryDraft(
        params.newRecoveryDraftToken,
        3,
        params.confirmedGroups,
      )
      if (!consumed.ok) {
        oldSeed.fill(0)
        return consumed
      }
      newSeed = consumed.seed
    } else {
      newSeed = randomBytes(32)
    }

    const newDevice = generateDevice()
    const oldKind3 = recovery(oldSeed, 3)
    const newKind3 = recovery(newSeed, 3)
    try {
      const localState = await readTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
      )
      const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
      const teamState = teamReplay.state
      const oldKind3Id = bytesToUuid(deviceID(oldKind3))
      const onChain = teamState.devices.get(bytesToHex(deviceID(oldKind3)))
      if (!onChain || onChain.revoked || onChain.kind !== 3) {
        return { ok: false, code: 'invalid_code' }
      }

      // Pull & unwrap all historical TK envelopes held by old kind 3 with pagination (§8.3).
      const oldEnvelopes = await this.fetchAllTeamEnvelopes(http, params.teamId, oldKind3Id, 1)
      const historicalTks: Record<string, string> = {}
      for (const e of oldEnvelopes) {
        if (historicalTks[String(e.epoch)]) continue
        const checkBytes = teamReplay.keyCheckByEpoch.get(e.epoch)
        if (!checkBytes) continue
        try {
          const opened = await openEnvelope(
            {
              instance: teamState.instance,
              team: teamState.team,
              epoch: e.epoch,
              recipient: deviceID(oldKind3),
              check: checkBytes,
            },
            oldKind3.secret,
            fromBase64(e.envelope),
          )
          historicalTks[String(e.epoch)] = toBase64(opened)
          opened.fill(0)
        } catch {
          // Skip invalid/corrupt envelopes.
        }
      }

      const anchorsRes = await http.getTeamAnchors(params.teamId, { accountIds: [ctx.accountId] })
      const anchors = anchorsRes.ok
        ? anchorsRes.data.anchors.map((a) => ({
            projectId: a.projectId,
            head: [a.seq, fromBase64(a.hash)] as Head,
          }))
        : []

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
        ...(await this.buildBackfillEnvelopesForDevice(
          teamState,
          undefined,
          newKind3Id,
          newKind3.kem,
          historicalTks,
          1,
        )),
        ...(await this.buildBackfillEnvelopesForDevice(
          teamState,
          undefined,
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

      const secrets = emptyTeamSecrets()
      secrets.device = {
        deviceId: newDevId,
        kind: 1,
        seedB64: toBase64(newDevice.seed),
        secretB64: toBase64(newDevice.secret),
        signB64: toBase64(newDevice.sign),
        kemB64: toBase64(newDevice.kem),
      }
      secrets.teamKeys = {
        ...historicalTks,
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 3, params.confirmedGroups)
    if (!draft.ok) return draft
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const teamState = this.replayTeamChain(ctx, params.teamId, localState.teamChain).state
    const signing = toSigningDevice(secrets.device)
    const newKind3 = recovery(draft.seed, 3)
    try {
      const built = await buildTeamRotateRecoveryCodeCommit({
        state: teamState,
        signer: signing,
        newRecoverySeed: draft.seed,
      })
      const backfill = await this.buildBackfillEnvelopesForDevice(
        teamState,
        undefined,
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
      const localState = await readTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        params.teamId,
      )
      const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
      // Ensure local project chain is up to date (owner may not be a project member yet!).
      const storedProjChain = localState.projectChains[params.projectId] ?? []
      let fromSeq = storedProjChain.length
      let hasMore = true
      while (hasMore) {
        const cRes = await http.getProjectChain(params.teamId, params.projectId, fromSeq)
        if (!cRes.ok) break
        for (const c of cRes.data.commits) {
          if (c.seq < storedProjChain.length) continue
          storedProjChain.push({
            seq: c.seq,
            hashB64: c.hash,
            bodyB64: c.body,
            signatureB64: c.signature,
            receiptB64: c.receipt,
          })
        }
        fromSeq = storedProjChain.length
        hasMore = cRes.data.hasMore && cRes.data.commits.length > 0
      }
      localState.projectChains[params.projectId] = storedProjChain

      const projReplay = this.replayProjectChain(
        ctx,
        params.teamId,
        params.projectId,
        storedProjChain,
        teamReplay.statesBySeq,
        teamReplay.verified,
      )
      let projState = projReplay.state

      // Pull & unwrap all historical PK envelopes held by kind 4 so final batch backfills them to the new lead.
      const kind4Id = bytesToUuid(deviceID(kind4))
      const oldProjEnvelopes = await this.fetchAllProjectEnvelopes(
        http,
        params.teamId,
        params.projectId,
        kind4Id,
        1,
      )
      const historicalPks: Record<string, string> = {}
      for (const e of oldProjEnvelopes) {
        if (historicalPks[String(e.epoch)]) continue
        const checkBytes = projReplay.keyCheckByEpoch.get(e.epoch)
        if (!checkBytes) continue
        try {
          const opened = await openEnvelope(
            {
              instance: projState.instance,
              team: projState.team,
              project: projState.project,
              epoch: e.epoch,
              recipient: deviceID(kind4),
              check: checkBytes,
            },
            kind4.secret,
            fromBase64(e.envelope),
          )
          historicalPks[String(e.epoch)] = toBase64(opened)
          opened.fill(0)
        } catch {
          // Skip invalid envelopes.
        }
      }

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
            const sealed = await this.buildBackfillEnvelopesForDevice(
              projState,
              teamReplay.state,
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

  /** Step 1 of atomic owner transfer (§7.3): new owner confirms new YTRK & pre-signs transfer-accept. */
  async prepareTransferAccept(params: {
    teamId: string
    recoveryDraftToken: string
    confirmedGroups: Array<{ index: number; value: string }>
  }): Promise<TeamActionResult<{ expiresAt: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 3, params.confirmedGroups)
    if (!draft.ok) return draft
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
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

  /** Step 2 of atomic owner transfer (§7.3): original owner submits `[op 5, op 7, op 6, op 8]` + envelopes. */
  async executeOwnerTransfer(params: {
    teamId: string
    newOwnerAccountId: string
    oldRecoveryCode?: string
  }): Promise<TeamActionResult<{ missingHistoryEpochs: number[] }>> {
    if (params.oldRecoveryCode) {
      const norm = params.oldRecoveryCode.replace(/[\s-]/g, '').toUpperCase()
      if (norm.startsWith('YCRS')) return { ok: false, code: 'offline_only' }
    }
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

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
        // Pull old kind-3 historical TK envelopes with pagination so new kind-3 gets full team history (§7.3).
        const oldEnvelopes = await this.fetchAllTeamEnvelopes(http, params.teamId, oldKind3Id, 1)
        for (const e of oldEnvelopes) {
          if (backfillKeys[String(e.epoch)]) continue
          const checkBytes = teamReplay.keyCheckByEpoch.get(e.epoch)
          if (!checkBytes) continue
          try {
            const opened = await openEnvelope(
              {
                instance: teamState.instance,
                team: teamState.team,
                epoch: e.epoch,
                recipient: deviceID(oldKind3Derived),
                check: checkBytes,
              },
              oldKind3Derived.secret,
              fromBase64(e.envelope),
            )
            backfillKeys[String(e.epoch)] = toBase64(opened)
            opened.fill(0)
          } catch {
            // Skip invalid envelopes.
          }
        }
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
      const backfill = await this.buildBackfillEnvelopesForDevice(
        teamState,
        undefined,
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

  /** Uploads verified local chain commits and server receipts in <=2 MiB / <=500-commit batches (§9). */
  async replayRestoreHistory(
    teamId: string,
    projectId?: string | null,
  ): Promise<TeamActionResult<{ applied: number }>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    const source = projectId ? (localState.projectChains[projectId] ?? []) : localState.teamChain
    if (source.length === 0) return { ok: true, data: { applied: 0 } }

    let totalApplied = 0
    let batch: Array<{ body: string; signature: string; receipt: string }> = []
    let batchBytes = 0

    const flush = async (): Promise<TeamActionResult<void>> => {
      if (batch.length === 0) return { ok: true, data: undefined }
      const res = projectId
        ? await http.replayProjectChain(teamId, projectId, batch)
        : await http.replayTeamChain(teamId, batch)
      if (!res.ok) return mapHttpError(res)
      totalApplied += res.data.applied
      batch = []
      batchBytes = 0
      return { ok: true, data: undefined }
    }

    for (const c of source) {
      const entry = { body: c.bodyB64, signature: c.signatureB64, receipt: c.receiptB64 }
      const approxSize = entry.body.length + entry.signature.length + entry.receipt.length + 64
      if (
        batch.length >= REPLAY_BATCH_MAX_COMMITS ||
        (batch.length > 0 && batchBytes + approxSize > REPLAY_BATCH_MAX_BYTES)
      ) {
        const flushed = await flush()
        if (!flushed.ok) return flushed
      }
      batch.push(entry)
      batchBytes += approxSize
    }
    const finalFlush = await flush()
    if (!finalFlush.ok) return finalFlush

    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: { applied: totalApplied } }
  }

  /** Creates a new project atomically (seq 0 genesis + seq 1 type 1 metadata + optional YPRK). */
  async createProject(input: CreateProjectInput): Promise<TeamActionResult<{ projectId: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const name = input.name.trim()
    if (!name || name.length > 128) return { ok: false, code: 'validation' }

    const resolved = await this.resolveTeamContext(input.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
    )
    if (!secrets?.device || localState.lockState.level !== 'none') {
      return { ok: false, code: 'unauthorized' }
    }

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
      if (!res.ok) return mapHttpError(res)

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

  /** Grants or updates a project member's role (also supports §7.2 leaderless owner promotion). */
  async setProjectMemberRole(params: {
    teamId: string
    projectId: string
    accountId: string
    role: ProjectRole
  }): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay.statesBySeq,
      teamReplay.verified,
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
      if (!projState.members.has(bytesToHex(uuidToBytes(params.accountId)))) {
        await this.rewrapProjectControlObjects(ctx, http, params.teamId, params.projectId)
      }
      return { ok: true, data: undefined }
    } catch (err) {
      return mapProtocolError(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /** §5.5: Rewrap active project control objects at the current epoch so newly granted members can read them without historical PKs. */
  private async rewrapProjectControlObjects(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    projectId: string,
  ): Promise<void> {
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    if (!secrets?.device || localState.lockState.level !== 'none') return
    if ((localState.projectLockStates[projectId]?.level ?? 'none') !== 'none') return
    const projChain = localState.projectChains[projectId]
    if (!projChain?.length) return

    const teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
    const projReplay = this.replayProjectChain(
      ctx,
      teamId,
      projectId,
      projChain,
      teamReplay.statesBySeq,
      teamReplay.verified,
    )
    const projState = projReplay.state
    const projKeys = secrets.projectKeys[projectId] ?? {}
    const currentKeyB64 = projKeys[String(projState.epoch)]
    if (!currentKeyB64) return
    const currentKey = fromBase64(currentKeyB64)
    const signing = toSigningDevice(secrets.device)
    const wraps: Array<{ record: string; signature: string }> = []
    try {
      for (const pub of projState.publications.values()) {
        if (pub.type !== 1 && pub.type !== 2 && pub.type !== 4 && pub.type !== 5) continue
        const objId = bytesToUuid(pub.id)
        const objRes = await this.fetchControlObjectVersion(
          http,
          teamId,
          projectId,
          pub.type,
          objId,
          pub.version,
          pub.version,
        )
        if (!objRes.ok) continue
        const header = fromBase64(objRes.data.header)
        const ciphertext = fromBase64(objRes.data.ciphertext)
        const signature = fromBase64(objRes.data.signature)
        const resolved = this.resolveStatesForObjectHeader(
          header,
          teamReplay.statesBySeq,
          projReplay.statesBySeq,
        )
        if (!resolved) continue
        const verified = verifyObject(
          resolved.scopeState,
          resolved.teamState,
          { body: header, signature },
          ciphertext,
          pub,
        )
        if (verified.ctx.epoch >= projState.epoch) continue
        const dek = this.unwrapObjectDek(
          teamReplay.statesBySeq,
          projReplay.statesBySeq,
          verified,
          objRes.data,
          projKeys,
        )
        if (!dek) continue
        try {
          const wrapped = rewrap(
            verified.ctx,
            projState,
            teamReplay.state,
            uuidToBytes(secrets.device.deviceId),
            signing.seed,
            currentKey,
            dek,
          )
          wraps.push({
            record: toBase64(wrapped.body),
            signature: toBase64(wrapped.signature),
          })
        } finally {
          dek.fill(0)
        }
      }
      for (let i = 0; i < wraps.length; i += 100) {
        await http.postProjectObjectWraps(teamId, projectId, {
          wraps: wraps.slice(i, i + 100),
        })
      }
    } catch {
      // Best-effort rewrap; failure never rolls back an already-committed member grant.
    } finally {
      currentKey.fill(0)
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }
    const teamReplay = this.replayTeamChain(ctx, teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      teamId,
      projectId,
      localState.projectChains[projectId] ?? [],
      teamReplay.statesBySeq,
      teamReplay.verified,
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const draft = this.consumeRecoveryDraft(params.recoveryDraftToken, 4, params.confirmedGroups)
    if (!draft.ok) return draft
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) {
      draft.seed.fill(0)
      return { ok: false, code: 'unauthorized' }
    }
    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay.statesBySeq,
      teamReplay.verified,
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
      const backfill = await this.buildBackfillEnvelopesForDevice(
        projState,
        teamReplay.state,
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

  /** Registers or updates a project's signed Git repository locator (type 2 + op 28). */
  async registerProjectRepo(
    input: RegisterRepoInput,
  ): Promise<TeamActionResult<{ repoId: string }>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const normalized = normalizeGitRemoteUrl(input.remoteUrl)
    if (!normalized)
      return { ok: false, code: 'validation', message: 'Invalid Git repository address' }

    const resolved = await this.resolveTeamContext(input.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    if (!isGitHostAllowed(normalized.host, ctx.allowedGitHosts)) {
      return {
        ok: false,
        code: 'validation',
        message: 'This Git host is not allowed by your company settings.',
      }
    }

    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

    const teamReplay = this.replayTeamChain(ctx, input.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      input.teamId,
      input.projectId,
      localState.projectChains[input.projectId] ?? [],
      teamReplay.statesBySeq,
      teamReplay.verified,
    ).state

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
      if (!res.ok) return mapHttpError(res)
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

  /** Scans parent directories read-only for local folders matching or forking the project repo. */
  async scanLocalRepoCandidates(
    teamId: string,
    projectId: string,
    searchRoots: readonly string[],
  ): Promise<TeamActionResult<LocalRepoCandidate[]>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const detail = this.details.get(teamId)
    const proj = detail?.projects.find((p) => p.projectId === projectId)
    if (!proj?.repo) return { ok: false, code: 'not_found' }
    const candidates = await scanCandidateFoldersForRepo(searchRoots, proj.repo, {
      allowedGitHosts: resolved.ctx.allowedGitHosts,
    })
    return { ok: true, data: candidates }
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
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const checkPlain = validatePlainTextResource({
      kind: input.kind,
      name: input.name,
      body: input.body,
      summary: input.summary,
    })
    if (!checkPlain.ok) {
      return { ok: false, code: 'validation', message: checkPlain.reason }
    }

    const resolved = await this.resolveTeamContext(input.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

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
      const projState = this.replayProjectChain(
        ctx,
        input.teamId,
        input.projectId,
        localState.projectChains[input.projectId] ?? [],
        teamReplay.statesBySeq,
        teamReplay.verified,
      ).state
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

  /** Publishes the project's active resource version table (type 4 + op 28). */
  async activateProjectResources(params: {
    teamId: string
    projectId: string
    entries: ActivationTableEntry[]
  }): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(params.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      params.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

    const teamReplay = this.replayTeamChain(ctx, params.teamId, localState.teamChain)
    const projState = this.replayProjectChain(
      ctx,
      params.teamId,
      params.projectId,
      localState.projectChains[params.projectId] ?? [],
      teamReplay.statesBySeq,
      teamReplay.verified,
    ).state
    const pkB64 = secrets.projectKeys[params.projectId]?.[String(projState.epoch)]
    if (!pkB64) return { ok: false, code: 'unauthorized' }

    const signing = toSigningDevice(secrets.device)
    const pk = fromBase64(pkB64)
    try {
      const built = buildProjectPublishControlCommit({
        projectState: projState,
        teamState: teamReplay.state,
        signer: signing,
        epochKey: pk,
        objectType: 4,
        objectId: params.projectId,
        payload: encodeActivationTable({ entries: params.entries }),
      })
      const res = await http.putProjectActivations(params.teamId, params.projectId, {
        header: toBase64(built.object.header),
        ciphertext: toBase64(built.object.ciphertext),
        signature: toBase64(built.object.signature),
        commit: encodeEnvelopeJson(built),
      })
      if (!res.ok) return mapHttpError(res)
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
  async withdrawResourceVersion(input: WithdrawResourceInput): Promise<TeamActionResult<void>> {
    if (!(await this.ensureKeyring())) return { ok: false, code: 'keyring_unavailable' }
    const resolved = await this.resolveTeamContext(input.teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx, http } = resolved
    const secrets = await readTeamSecrets(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
      this.options.cipher,
    )
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      input.teamId,
    )
    if (!secrets?.device) return { ok: false, code: 'unauthorized' }

    const teamReplay = this.replayTeamChain(ctx, input.teamId, localState.teamChain)
    const signing = toSigningDevice(secrets.device)
    let scopeKey: Uint8Array | null = null
    try {
      const existingEntries = (this.details.get(input.teamId)?.resources ?? [])
        .filter((r) => r.withdrawn && r.withdrawn.fromScope === input.scope)
        .map((r) => ({
          resourceId: r.resourceId,
          scope: r.scope,
          version: r.version,
          reason: r.withdrawn!.reason,
          mode: r.withdrawn!.mode,
        }))
      const deduped = existingEntries.filter(
        (e) =>
          !(
            e.resourceId === input.resourceId &&
            e.scope === input.resourceScope &&
            e.version === input.version
          ),
      )
      deduped.push({
        resourceId: input.resourceId,
        scope: input.resourceScope,
        version: input.version,
        reason: input.reason,
        mode: input.mode,
      })

      if (input.scope === 'team') {
        const tkB64 = secrets.teamKeys[String(teamReplay.state.epoch)]
        if (!tkB64) return { ok: false, code: 'unauthorized' }
        scopeKey = fromBase64(tkB64)
        const built = buildTeamPublishControlCommit({
          state: teamReplay.state,
          signer: signing,
          epochKey: scopeKey,
          payload: encodeWithdrawalList({ entries: deduped }),
        })
        const res = await http.putTeamWithdrawals(input.teamId, {
          header: toBase64(built.object.header),
          ciphertext: toBase64(built.object.ciphertext),
          signature: toBase64(built.object.signature),
          commit: encodeEnvelopeJson(built),
        })
        if (!res.ok) return mapHttpError(res)
      } else {
        if (!input.projectId) return { ok: false, code: 'validation' }
        const projState = this.replayProjectChain(
          ctx,
          input.teamId,
          input.projectId,
          localState.projectChains[input.projectId] ?? [],
          teamReplay.statesBySeq,
          teamReplay.verified,
        ).state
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
          payload: encodeWithdrawalList({ entries: deduped }),
        })
        const res = await http.putProjectWithdrawals(input.teamId, input.projectId, {
          header: toBase64(built.object.header),
          ciphertext: toBase64(built.object.ciphertext),
          signature: toBase64(built.object.signature),
          commit: encodeEnvelopeJson(built),
        })
        if (!res.ok) return mapHttpError(res)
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
   * Incrementally resyncs a scope while preserving the verified local chain prefix.
   * Never wipes locally pinned chain history or clears an integrity/rollback alarm.
   */
  async resyncScope(teamId: string, projectId?: string | null): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (!resolved) return { ok: false, code: 'unauthorized' }
    const { ctx } = resolved
    const localState = await readTeamState(
      this.options.userDataPath,
      ctx.storageKey,
      ctx.accountId,
      teamId,
    )
    const activeLock = projectId
      ? (localState.projectLockStates[projectId] ?? { level: 'none' as const })
      : localState.lockState
    if (activeLock.level === 'alarm') {
      return { ok: false, code: 'scope_locked' }
    }
    if (activeLock.level === 'locked') {
      if (projectId) {
        localState.projectLockStates[projectId] = { level: 'none' }
      } else {
        localState.lockState = { level: 'none' }
      }
      await writeTeamState(
        this.options.userDataPath,
        ctx.storageKey,
        ctx.accountId,
        teamId,
        localState,
      )
    }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  /** Removes a team the user was removed from out of the local switcher list (Frame B7). */
  async dismissRemovedTeam(teamId: string): Promise<TeamActionResult<void>> {
    const resolved = await this.resolveTeamContext(teamId)
    if (resolved) {
      await deleteTeamLocalDirectory(
        this.options.userDataPath,
        resolved.ctx.storageKey,
        resolved.ctx.accountId,
        teamId,
      )
    }
    this.details.delete(teamId)
    this.teamInstances.delete(teamId)
    if (this.activeTeamId === teamId) this.activeTeamId = null
    this.emit()
    return { ok: true, data: undefined }
  }

  stop(): void {
    for (const draft of this.recoveryDrafts.values()) {
      draft.seed.fill(0)
    }
    this.recoveryDrafts.clear()
  }
}

export { isTeamManager }
