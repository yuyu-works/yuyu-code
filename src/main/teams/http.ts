// Typed HTTP/JSON transport client for team C2/C3a/C3b endpoints over a pinned instance fetcher.
//
// Wire conventions per the team key protocol:
// - Standard base64 (with `=` padding) for all binary fields in JSON bodies.
// - Lowercase canonical 36-char UUIDs.
// - No query parameters; optional recovery approval passed via headers / JSON body.

import type { InstanceFetch } from '../instances/tls'

export interface TeamHttpError {
  ok: false
  status: number
  errorCode: string
  projectIds?: string[]
  message?: string
}

export type TeamHttpResult<T> = { ok: true; status: number; data: T } | TeamHttpError

export interface WireCommitRecord {
  seq: number
  hash: string
  body: string
  signature: string
  receipt: string
}

export interface WireChainResponse {
  teamId?: string
  head: { seq: number; hash: string }
  commits: WireCommitRecord[]
  hasMore: boolean
}

export interface WireEnvelopeRecord {
  epoch: number
  senderDeviceId: string
  envelope: string
}

export interface WireObjectRecord {
  version: number
  header: string
  ciphertext: string
  signature: string
  createdAt?: string
}

export interface WireDeviceRequest {
  requestId: string
  accountId: string
  deviceId: string
  kind: number
  body: string
  signature: string
  revealedNonce?: string
  inviteId?: string
  expiresAt: string
}

export interface WireDeviceRequestDetail {
  requestId: string
  accountId: string
  deviceId: string
  status: string
  revealedNonce?: string
  challenges: Array<{
    approverAccountId: string
    approverDeviceId: string
    signPk: string
    kemPk: string
    nonce: string
    expiresAt: string
  }>
}

export interface WireRekeyTask {
  id: string
  projectId?: string
  reason: string
  targetAccountId?: string
  targetDeviceId?: string
  projectAnchors?: Array<{ projectId: string; seq: number; hash: string }>
  createdAt: string
}

export interface WireTransferAccept {
  accountId: string
  acceptDeviceId: string
  oldRecoveryDeviceId: string
  newSignPk: string
  newKemPk: string
  issuedTeamHead: { seq: number; hash: string }
  signature: string
  expiresAt: string
}

export interface WireTeamSummary {
  id: string
  name: string
  ownerId: string
  recovery: 'members-only' | 'company'
  role: 'owner' | 'admin' | 'member'
  memberStatus: string
  restoreReplayMode?: boolean
}

export interface WireMemberRecord {
  accountId: string
  displayName?: string | null
  role: 'owner' | 'admin' | 'member'
  status: string
  joinedAt?: string | null
}

export interface WireInviteRecord {
  inviteId: string
  targetAccountId?: string | null
  projectId?: string | null
  status: 'open' | 'pending' | 'claimed' | 'revoked' | 'expired'
  link: string
  expiresAt: string
  createdAt: string
}

export interface WireProjectRecord {
  id: string
  code: string
}

export interface WireResourceItem {
  resourceId: string
  version: number
  header: string
  ciphertext: string
  signature: string
  createdAt?: string
}

const REQUEST_TIMEOUT_MS = 15_000

async function readJsonBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await res.text()
    if (!text) return null
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export class TeamHttpClient {
  constructor(
    private readonly origin: string,
    private readonly bearer: string,
    private readonly fetcher: InstanceFetch,
  ) {}

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<TeamHttpResult<T>> {
    try {
      const res = await this.fetcher(`${this.origin}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.bearer}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      const parsed = await readJsonBody(res)
      if (!res.ok) {
        const errorCode =
          typeof parsed?.error === 'string' && parsed.error
            ? parsed.error
            : res.status === 401
              ? 'unauthorized'
              : res.status === 403
                ? 'forbidden'
                : res.status === 404
                  ? 'not_found'
                  : `http_${res.status}`
        const projectIds = Array.isArray(parsed?.projectIds)
          ? parsed.projectIds.filter((id): id is string => typeof id === 'string')
          : undefined
        return {
          ok: false,
          status: res.status,
          errorCode,
          projectIds,
          message: typeof parsed?.message === 'string' ? parsed.message : undefined,
        }
      }
      return { ok: true, status: res.status, data: (parsed ?? {}) as T }
    } catch (error) {
      return {
        ok: false,
        status: 0,
        errorCode: 'network',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  listTeams(): Promise<TeamHttpResult<{ teams: WireTeamSummary[] }>> {
    return this.request('GET', '/api/v1/teams')
  }

  createTeam(body: {
    id: string
    name: string
    recovery: 'members-only' | 'company'
    commit: { body: string; signature: string }
    envelopes: Array<{ deviceId: string; envelope: string }>
  }): Promise<TeamHttpResult<{ id: string; teamSeq: number; teamEpoch: number; receipt: string }>> {
    return this.request('POST', '/api/v1/teams', body)
  }

  listMembers(teamId: string): Promise<TeamHttpResult<{ members: WireMemberRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/members`)
  }

  patchMember(
    teamId: string,
    accountId: string,
    body: Record<string, unknown>,
  ): Promise<TeamHttpResult<{ seq?: number; receipt?: string }>> {
    return this.request('PATCH', `/api/v1/teams/${teamId}/members/${accountId}`, body)
  }

  listInvites(teamId: string): Promise<TeamHttpResult<{ invites: WireInviteRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/invites`)
  }

  createInvite(
    teamId: string,
    body: { targetAccountId?: string; projectId?: string },
  ): Promise<
    TeamHttpResult<{ inviteId: string; link: string; expiresAt: string; createdAt?: string }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/invites`, body)
  }

  revokeInvite(teamId: string, inviteId: string): Promise<TeamHttpResult<{ revoked?: boolean }>> {
    return this.request('DELETE', `/api/v1/teams/${teamId}/invites/${inviteId}`)
  }

  confirmOpenInvite(
    teamId: string,
    inviteId: string,
    body: {
      teamCommit: { body: string; signature: string }
      teamEnvelopes: Array<{ deviceId: string; envelope: string }>
      projectCommit?: { body: string; signature: string }
      projectEnvelopes?: Array<{ deviceId: string; envelope: string }>
    },
  ): Promise<
    TeamHttpResult<{
      teamSeq: number
      teamEpoch: number
      teamReceipt: string
      projectSeq?: number
      projectEpoch?: number
      projectReceipt?: string
    }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/invites/${inviteId}/confirm`, body)
  }

  previewInvite(token: string): Promise<
    TeamHttpResult<{
      teamId: string
      teamName: string
      inviterId: string
      inviterName?: string | null
      projectId?: string | null
      projectCode?: string | null
      recovery?: 'members-only' | 'company' | null
      directed?: boolean
      expiresAt: string
    }>
  > {
    return this.request('POST', '/api/v1/team-invites/preview', { token })
  }

  fetchInviteChain(token: string, fromSeq: number): Promise<TeamHttpResult<WireChainResponse>> {
    return this.request('POST', '/api/v1/team-invites/chain', { token, fromSeq })
  }

  claimInvite(
    token: string,
  ): Promise<TeamHttpResult<{ teamId: string; inviteId: string; status: 'active' | 'pending' }>> {
    return this.request('POST', '/api/v1/team-invites/claim', { token })
  }

  getTeamChain(teamId: string, fromSeq: number): Promise<TeamHttpResult<WireChainResponse>> {
    return this.request('GET', `/api/v1/teams/${teamId}/chain/from/${fromSeq}`)
  }

  appendTeamChain(
    teamId: string,
    body: {
      commit: { body: string; signature: string }
      envelopes?: Array<{ deviceId: string; envelope: string }>
      backfillEnvelopes?: Array<{ epoch: number; deviceId: string; envelope: string }>
      approvalId?: string
    },
  ): Promise<TeamHttpResult<{ seq: number; hash: string; epoch: number; receipt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/chain`, body)
  }

  getTeamAnchors(
    teamId: string,
    body: { accountIds?: string[]; deviceIds?: string[] },
  ): Promise<TeamHttpResult<{ anchors: Array<{ projectId: string; seq: number; hash: string }> }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/chain/anchors`, body)
  }

  replayTeamChain(
    teamId: string,
    commits: Array<{ body: string; signature: string; receipt: string }>,
  ): Promise<TeamHttpResult<{ head: { seq: number; hash: string }; applied: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/chain/replay`, { commits })
  }

  createDeviceRequest(
    teamId: string,
    body: { body: string; signature: string },
  ): Promise<TeamHttpResult<{ requestId: string; deviceId: string; expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/devices/requests`, body)
  }

  listDeviceRequests(teamId: string): Promise<TeamHttpResult<{ requests: WireDeviceRequest[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/devices/requests`)
  }

  getDeviceRequest(
    teamId: string,
    requestId: string,
  ): Promise<TeamHttpResult<WireDeviceRequestDetail>> {
    return this.request('GET', `/api/v1/teams/${teamId}/devices/requests/${requestId}`)
  }

  postSasChallenge(
    teamId: string,
    requestId: string,
    body: { approverDeviceId: string; nonce: string },
  ): Promise<TeamHttpResult<{ expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/devices/requests/${requestId}/sas`, body)
  }

  revealSasNonce(
    teamId: string,
    requestId: string,
    nonce: string,
  ): Promise<TeamHttpResult<{ revealed: boolean }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/devices/requests/${requestId}/reveal`, {
      nonce,
    })
  }

  approveDeviceRequest(
    teamId: string,
    requestId: string,
    body: {
      teamCommit: { body: string; signature: string }
      teamEnvelopes?: Array<{ deviceId: string; envelope: string }>
      backfillEnvelopes?: Array<{ epoch: number; deviceId: string; envelope: string }>
      projectCommit?: { body: string; signature: string }
      projectEnvelopes?: Array<{ deviceId: string; envelope: string }>
    },
  ): Promise<
    TeamHttpResult<{
      teamSeq: number
      teamEpoch: number
      teamReceipt: string
      projectSeq?: number
      projectEpoch?: number
      projectReceipt?: string
    }>
  > {
    return this.request(
      'POST',
      `/api/v1/teams/${teamId}/devices/requests/${requestId}/approve`,
      body,
    )
  }

  getTeamEnvelopes(
    teamId: string,
    deviceId: string,
    fromEpoch: number,
  ): Promise<TeamHttpResult<{ envelopes: WireEnvelopeRecord[]; nextEpoch?: number }>> {
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/devices/${deviceId}/envelopes/from/${fromEpoch}`,
    )
  }

  postTeamEnvelopes(
    teamId: string,
    body: {
      senderDeviceId: string
      envelopes: Array<{ epoch: number; deviceId: string; envelope: string }>
    },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/envelopes`, body)
  }

  getRekeyTasks(teamId: string): Promise<TeamHttpResult<{ tasks: WireRekeyTask[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/rekey`)
  }

  postTransferAccept(
    teamId: string,
    body: {
      acceptDeviceId: string
      oldRecoveryDeviceId: string
      newSignPk: string
      newKemPk: string
      issuedTeamHead: { seq: number; hash: string }
      signature: string
    },
  ): Promise<TeamHttpResult<{ expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/transfer/accept`, body)
  }

  listTransferAccepts(teamId: string): Promise<TeamHttpResult<{ accepts: WireTransferAccept[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/transfer/accept`)
  }

  deleteTransferAccept(teamId: string): Promise<TeamHttpResult<{ revoked: boolean }>> {
    return this.request('DELETE', `/api/v1/teams/${teamId}/transfer/accept`)
  }

  executeTransfer(
    teamId: string,
    body: {
      accountId: string
      teamCommit: { body: string; signature: string }
      teamEnvelopes: Array<{ deviceId: string; envelope: string }>
      backfillEnvelopes: Array<{ epoch: number; deviceId: string; envelope: string }>
    },
  ): Promise<
    TeamHttpResult<{ ownerId: string; teamSeq: number; teamEpoch: number; receipt: string }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/transfer`, body)
  }

  reportSecurityAlarm(
    teamId: string,
    body: { reasonCode: string; projectId?: string; seq?: number; hash?: string },
  ): Promise<TeamHttpResult<unknown>> {
    return this.request('POST', `/api/v1/teams/${teamId}/security-alarms`, body)
  }

  listProjects(teamId: string): Promise<TeamHttpResult<{ projects: WireProjectRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/projects`)
  }

  createProject(
    teamId: string,
    body: {
      id: string
      genesisCommit: { body: string; signature: string }
      metadataCommit: { body: string; signature: string }
      metadataObject: { header: string; ciphertext: string; signature: string }
      envelopes: Array<{ deviceId: string; envelope: string }>
    },
  ): Promise<
    TeamHttpResult<{
      id: string
      code?: string
      projectSeq: number
      projectEpoch: number
      receipts: [string, string]
    }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/projects`, body)
  }

  getProjectChain(
    teamId: string,
    projectId: string,
    fromSeq: number,
  ): Promise<TeamHttpResult<WireChainResponse>> {
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/projects/${projectId}/chain/from/${fromSeq}`,
    )
  }

  appendProjectChain(
    teamId: string,
    projectId: string,
    body: {
      commit: { body: string; signature: string }
      envelopes?: Array<{ deviceId: string; envelope: string }>
      backfillEnvelopes?: Array<{ epoch: number; deviceId: string; envelope: string }>
    },
  ): Promise<TeamHttpResult<{ seq: number; hash: string; epoch: number; receipt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/chain`, body)
  }

  replayProjectChain(
    teamId: string,
    projectId: string,
    commits: Array<{ body: string; signature: string; receipt: string }>,
  ): Promise<TeamHttpResult<{ head: { seq: number; hash: string }; applied: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/chain/replay`, {
      commits,
    })
  }

  putProjectMember(
    teamId: string,
    projectId: string,
    accountId: string,
    body: {
      role: 'lead' | 'member'
      commit: { body: string; signature: string }
      envelopes?: Array<{ deviceId: string; envelope: string }>
    },
  ): Promise<TeamHttpResult<{ seq: number; epoch: number; receipt: string }>> {
    return this.request(
      'PUT',
      `/api/v1/teams/${teamId}/projects/${projectId}/members/${accountId}`,
      body,
    )
  }

  deleteProjectMember(
    teamId: string,
    projectId: string,
    accountId: string,
    body?: {
      commit: { body: string; signature: string }
      envelopes: Array<{ deviceId: string; envelope: string }>
    },
  ): Promise<TeamHttpResult<{ seq?: number; receipt?: string }>> {
    return this.request(
      'DELETE',
      `/api/v1/teams/${teamId}/projects/${projectId}/members/${accountId}`,
      body,
    )
  }

  getProjectEnvelopes(
    teamId: string,
    projectId: string,
    deviceId: string,
    fromEpoch: number,
  ): Promise<TeamHttpResult<{ envelopes: WireEnvelopeRecord[]; nextEpoch?: number }>> {
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/projects/${projectId}/devices/${deviceId}/envelopes/from/${fromEpoch}`,
    )
  }

  postProjectEnvelopes(
    teamId: string,
    projectId: string,
    body: {
      senderDeviceId: string
      envelopes: Array<{ epoch: number; deviceId: string; envelope: string }>
    },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/envelopes`, body)
  }

  registerProjectRepo(
    teamId: string,
    projectId: string,
    body: {
      id: string
      commit: { body: string; signature: string }
      object: { header: string; ciphertext: string; signature: string }
    },
  ): Promise<TeamHttpResult<{ id: string; seq: number; receipt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/repositories`, body)
  }

  updateProjectRepo(
    teamId: string,
    projectId: string,
    repoId: string,
    body: {
      commit: { body: string; signature: string }
      object: { header: string; ciphertext: string; signature: string }
    },
  ): Promise<TeamHttpResult<{ seq: number; receipt: string }>> {
    return this.request(
      'PUT',
      `/api/v1/teams/${teamId}/projects/${projectId}/repositories/${repoId}`,
      body,
    )
  }

  getTeamObjectVersion(
    teamId: string,
    type: number,
    objectId: string,
    version: number | 'latest',
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version === 'latest' ? 'latest' : `versions/${version}`
    return this.request('GET', `/api/v1/teams/${teamId}/objects/${type}/${objectId}/${suffix}`)
  }

  getProjectObjectVersion(
    teamId: string,
    projectId: string,
    type: number,
    objectId: string,
    version: number | 'latest',
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version === 'latest' ? 'latest' : `versions/${version}`
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/projects/${projectId}/objects/${type}/${objectId}/${suffix}`,
    )
  }

  listTeamResources(teamId: string): Promise<TeamHttpResult<{ resources: WireResourceItem[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/resources`)
  }

  listProjectResources(
    teamId: string,
    projectId: string,
  ): Promise<TeamHttpResult<{ resources: WireResourceItem[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}/resources`)
  }

  publishTeamResource(
    teamId: string,
    resourceId: string,
    isNew: boolean,
    body: { resourceId: string; header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ resourceId: string; version: number }>> {
    return this.request(
      isNew ? 'POST' : 'PUT',
      isNew
        ? `/api/v1/teams/${teamId}/resources`
        : `/api/v1/teams/${teamId}/resources/${resourceId}`,
      body,
    )
  }

  publishProjectResource(
    teamId: string,
    projectId: string,
    resourceId: string,
    isNew: boolean,
    body: { resourceId: string; header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ resourceId: string; version: number }>> {
    return this.request(
      isNew ? 'POST' : 'PUT',
      isNew
        ? `/api/v1/teams/${teamId}/projects/${projectId}/resources`
        : `/api/v1/teams/${teamId}/projects/${projectId}/resources/${resourceId}`,
      body,
    )
  }

  putProjectActivations(
    teamId: string,
    projectId: string,
    body: {
      commit: { body: string; signature: string }
      object: { header: string; ciphertext: string; signature: string }
    },
  ): Promise<TeamHttpResult<{ seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/activations`, body)
  }

  putTeamWithdrawals(
    teamId: string,
    body: {
      commit: { body: string; signature: string }
      object: { header: string; ciphertext: string; signature: string }
    },
  ): Promise<TeamHttpResult<{ seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/withdrawals`, body)
  }

  putProjectWithdrawals(
    teamId: string,
    projectId: string,
    body: {
      commit: { body: string; signature: string }
      object: { header: string; ciphertext: string; signature: string }
    },
  ): Promise<TeamHttpResult<{ seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/withdrawals`, body)
  }
}
