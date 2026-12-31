import { createHash } from 'node:crypto'
import { deviceID, digest, generateDevice, type Keys } from '@shared/team-crypto/suite'
import {
  buildTeamGenesisCommit,
  bytesToUuid,
  generateUuidV4,
  type CreateProjectInput,
  type CreateProjectResult,
  type CreateTeamInput,
  fromBase64,
  toBase64,
  type TeamActionResult,
} from '@shared/teams'
import { isSignInOver, mapHttpError, mapQuotaError } from './failures'
import { TeamHttpClient, type WireCommitRecord } from './http'
import type { TeamManagerOptions, TeamTransportContext } from './manager'
import { encodeEnvelopeJson, envelopeMapToWire } from './team-signing'
import {
  creationFile,
  emptyTeamSecrets,
  type StoredChainCommit,
  type StoredTeamSecrets,
} from './storage'
import { currentSync } from './sync-scope'
import { matchesProjectDraft } from './form-drafts'

// Only the signed request and the new device's keys survive a restart. Neither
// the recovery code nor any credentials for the server belong in this record.
export interface Creation {
  token: string
  account: string
  fingerprint?: string
  request: Parameters<TeamHttpClient['createTeam']>[0]
  secrets: StoredTeamSecrets
}

function account({ instanceUuid, origin, accountId }: TeamTransportContext) {
  return JSON.stringify([instanceUuid, origin, accountId])
}

// An edited form and a newly generated code must still reconcile the previous POST first.
// The vault already scopes this record to one server, account and team.
export async function projectAttempt(
  input: CreateProjectInput,
  team: { ctx: TeamTransportContext; secrets: StoredTeamSecrets },
  options: TeamManagerOptions,
  page?: object,
) {
  if (!(await matchesProjectDraft(options, input, team, page))) return null
  const { secrets } = team
  const projectId = secrets.pendingProject?.projectId ?? generateUuidV4()
  const publications = secrets.pendingProject?.publications ?? []
  const token = input.enableProjectRecovery ? input.recoveryDraftToken : undefined
  const { attemptId } = input
  const known = attemptId && secrets.completedProjectAttempts?.[attemptId]
  const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex')
  const metadata = createHash('sha256')
    .update(JSON.stringify([input.name.trim(), input.description?.trim() || '']))
    .digest('hex')
  return {
    projectId,
    publications,
    token,
    completed: known && {
      projectId: known.projectId,
      previous: true as const,
      ...(token && known.tokenHash !== tokenHash(token) && { unusedCode: true as const }),
    },
    record(target: StoredTeamSecrets, hash: string) {
      publications.push({ hash, metadata, token, attemptId })
      target.pendingProject = { projectId, publications }
    },
    confirm(
      target: StoredTeamSecrets,
      published: { attemptId?: string; token?: string } = { attemptId, token },
    ) {
      const id = published.attemptId ?? attemptId
      if (id) {
        const receipts = (target.completedProjectAttempts ??= {})
        receipts[id] = {
          projectId,
          ...(published.token && { tokenHash: tokenHash(published.token) }),
        }
      }
      delete target.pendingProject
    },
    result(published: (typeof publications)[number]): CreateProjectResult {
      const previous =
        (published.attemptId && published.attemptId !== attemptId) ||
        published.metadata !== metadata ||
        published.token !== token
      return {
        projectId,
        ...(previous && { previous: true }),
        ...(token && published.token !== token && { unusedCode: true }),
      }
    },
  }
}

export function storedCommit({
  seq,
  hash,
  body,
  signature,
  receipt,
}: WireCommitRecord): StoredChainCommit {
  return { seq, hashB64: hash, bodyB64: body, signatureB64: signature, receiptB64: receipt }
}

export class TeamCreation {
  constructor(
    private options: TeamManagerOptions,
    private ctx: TeamTransportContext,
  ) {}

  private file(value?: string | null) {
    const { userDataPath, cipher } = this.options
    return creationFile(userDataPath, this.ctx.storageKey, this.ctx.accountId, cipher, value)
  }

  async pending(): Promise<Creation | null> {
    const text = await this.file()
    if (text === null) return null
    const saved: Creation = JSON.parse(text)
    if (saved.account !== account(this.ctx))
      throw new Error('Team creation belongs to a different account')
    return saved
  }

  save(value: Creation | null) {
    return this.file(value && JSON.stringify(value))
  }

  // A changed form can start afresh only after the previous team is known absent.
  async resolve(
    saved: Creation,
    checkOnly: boolean,
  ): Promise<TeamActionResult<StoredChainCommit | null>> {
    const { origin, bearer, fetcher } = this.ctx
    const http = new TeamHttpClient(origin, bearer, fetcher)
    const { request } = saved
    if (!currentSync()) return { ok: false, code: 'unauthorized' }
    if (!checkOnly) {
      const res = await http.createTeam(request)
      if (res.ok) {
        const hash = toBase64(digest('commit-hash', fromBase64(request.teamCommit.body)))
        const data = storedCommit({
          ...request.teamCommit,
          seq: 0,
          hash,
          receipt: res.data.receipt,
        })
        return { ok: true, data }
      }
      if (!res.fromServer || res.status >= 500 || res.status === 408)
        return { ok: false, code: 'network' }
      if (res.status !== 409 || res.errorCode !== 'team_conflict') {
        // A login renewal, server restore or temporary throttle can still succeed later.
        if (
          !isSignInOver(res) &&
          res.errorCode !== 'restore_replay_mode' &&
          (res.errorCode === 'quota_exceeded' || [400, 403, 422].includes(res.status))
        )
          await this.save(null)
        return mapQuotaError(res, 'team_limit')
      }
    }
    const read = await http.getTeamChain(request.id, 0)
    if (!read.ok) {
      if (read.fromServer && read.status === 404 && read.errorCode === 'not_found') {
        const list = await http.listTeams()
        if (!list.ok) return mapHttpError(list)
        if (!list.data.teams.some((t) => t.id === request.id || t.restoreReplayMode)) {
          await this.save(null)
          // A tombstone also conflicts. Report the failure on this click.
          if (checkOnly) return { ok: true, data: null }
        }
      }
      return read.status === 404 ? { ok: false, code: 'service' } : mapHttpError(read)
    }
    const first = read.data.commits[0]
    if (!first || first.seq !== 0) return { ok: false, code: 'service' }
    return { ok: true, data: storedCommit(first) }
  }
}

export async function prepareCreation(
  ctx: TeamTransportContext,
  input: CreateTeamInput,
  seed: Uint8Array,
): Promise<Creation> {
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
      teamRecoverySeed: seed,
      companyRecoveryKeys,
    })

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
    return {
      token: input.recoveryDraftToken,
      account: account(ctx),
      fingerprint:
        input.recoveryMode === 'company' ? ctx.companyRecoveryKey?.fingerprint : undefined,
      request: {
        id: teamId,
        name: input.name.trim(),
        recovery: input.recoveryMode,
        teamCommit: encodeEnvelopeJson(genesis),
        teamEnvelopes: envelopeMapToWire(genesis.envelopes),
      },
      secrets,
    }
  } finally {
    seed.fill(0)
    ownerDevice.seed.fill(0)
    ownerDevice.secret.fill(0)
  }
}
