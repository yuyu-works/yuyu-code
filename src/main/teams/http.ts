// Typed HTTP/JSON transport client for team endpoints over a pinned instance fetcher.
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
  /** True only when the response body was a structured JSON error from the team server. */
  fromServer: boolean
  projectIds?: string[]
  message?: string
}

export type TeamHttpResult<T> = { ok: true; status: number; data: T } | TeamHttpError

export interface WireSignedCommit {
  body: string
  signature: string
}

export interface WireEnvelopeItem {
  deviceId: string
  envelope: string
}

export interface WireBackfillEnvelopeItem {
  epoch: number
  deviceId: string
  envelope: string
}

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
  id?: string
  version: number
  header: string
  ciphertext: string
  signature: string
  createdAt?: string
  wraps?: Array<{ record: string; signature: string }>
}

export interface WireProjectMetadataRecord extends WireObjectRecord {
  code?: string
  role?: string
}

export interface WireDeviceRecord {
  deviceId: string
  accountId: string | null
  kind: number
  signPk: string
  kemPk: string
  addedSeq: number
  revokedSeq: number | null
  revokedAt: string | null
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
  kind?: number
  body?: string
  signature?: string
  status: string
  expiresAt?: string
  revealedNonce?: string
  inviteId?: string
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
  recovery: 'members-only' | 'company'
  policyVersion?: number
  role: 'owner' | 'admin' | 'member'
  generation?: number
  ownerId?: string
  memberStatus?: string
  restoreReplayMode?: boolean
}

export interface WireMemberRecord {
  accountId: string
  displayName?: string | null
  role: 'owner' | 'admin' | 'member'
  status: string
  generation?: number
  joinedAt?: string | null
}

export interface WireInviteRecord {
  id: string
  inviterId: string
  accountId?: string | null
  projectId?: string | null
  claimedBy?: string | null
  expiresAt: string
}

export interface WireProjectRecord {
  id: string
  code: string
  role?: 'lead' | 'member'
}

export interface WireProjectMemberRecord {
  accountId: string
  role: 'lead' | 'member'
}

export interface WireResourceSummary {
  id: string
  kind: 1 | 2
  version: number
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
        const hasServerError = typeof parsed?.error === 'string' && parsed.error.length > 0
        const errorCode = hasServerError
          ? (parsed!.error as string)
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
          fromServer: hasServerError,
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
        fromServer: false,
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
    teamCommit: WireSignedCommit
    teamEnvelopes: WireEnvelopeItem[]
  }): Promise<TeamHttpResult<{ id: string; teamSeq: number; teamEpoch: number; receipt: string }>> {
    return this.request('POST', '/api/v1/teams', body)
  }

  listMembers(teamId: string): Promise<TeamHttpResult<{ members: WireMemberRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/members`)
  }

  listDevices(teamId: string): Promise<TeamHttpResult<{ devices: WireDeviceRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/devices`)
  }

  patchMember(
    teamId: string,
    accountId: string,
    body: {
      force?: boolean
      role?: 'admin' | 'member'
      status?: 'suspended' | 'active' | 'removed'
      teamCommit?: WireSignedCommit
      teamEnvelopes?: WireEnvelopeItem[]
    },
  ): Promise<
    TeamHttpResult<{
      accountId?: string
      role?: string
      status?: string
      generation?: number
      teamSeq?: number
      teamEpoch?: number
      receipt?: string
    }>
  > {
    return this.request('PATCH', `/api/v1/teams/${teamId}/members/${accountId}`, body)
  }

  listInvites(teamId: string): Promise<TeamHttpResult<{ invites: WireInviteRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/invites`)
  }

  createInvite(
    teamId: string,
    body: { accountId?: string; projectId?: string },
  ): Promise<TeamHttpResult<{ id: string; link: string; expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/invites`, body)
  }

  revokeInvite(teamId: string, inviteId: string): Promise<TeamHttpResult<{ revoked?: boolean }>> {
    return this.request('DELETE', `/api/v1/teams/${teamId}/invites/${inviteId}`)
  }

  confirmOpenInvite(
    teamId: string,
    inviteId: string,
    body: {
      accountId: string
      teamCommit: WireSignedCommit
      teamEnvelopes: WireEnvelopeItem[]
      backfillEnvelopes?: WireBackfillEnvelopeItem[]
      projectCommit?: WireSignedCommit
      projectEnvelopes?: WireEnvelopeItem[]
    },
  ): Promise<
    TeamHttpResult<{
      teamId: string
      status: string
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
      instanceId: string
      teamId?: string
      name: string
      recovery?: 'members-only' | 'company'
      policyVersion?: number
      inviterId: string
      projectCode?: string
      requiresConfirmation?: boolean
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

  declineInvite(token: string): Promise<TeamHttpResult<{ declined: boolean }>> {
    return this.request('POST', '/api/v1/team-invites/decline', { token })
  }

  getTeamChain(teamId: string, fromSeq: number): Promise<TeamHttpResult<WireChainResponse>> {
    return this.request('GET', `/api/v1/teams/${teamId}/chain/from/${fromSeq}`)
  }

  appendTeamChain(
    teamId: string,
    body: {
      commit: WireSignedCommit
      envelopes?: WireEnvelopeItem[]
      backfillEnvelopes?: WireBackfillEnvelopeItem[]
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
      teamCommit: WireSignedCommit
      teamEnvelopes?: WireEnvelopeItem[]
      backfillEnvelopes?: WireBackfillEnvelopeItem[]
      projectCommit?: WireSignedCommit
      projectEnvelopes?: WireEnvelopeItem[]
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
      envelopes: WireBackfillEnvelopeItem[]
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
      teamCommit: WireSignedCommit
      teamEnvelopes: WireEnvelopeItem[]
      backfillEnvelopes: WireBackfillEnvelopeItem[]
    },
  ): Promise<
    TeamHttpResult<{ ownerId: string; teamSeq: number; teamEpoch: number; receipt: string }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/transfer`, body)
  }

  listProjects(teamId: string): Promise<TeamHttpResult<{ projects: WireProjectRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/projects`)
  }

  listProjectMembers(
    teamId: string,
    projectId: string,
  ): Promise<TeamHttpResult<{ members: WireProjectMemberRecord[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}/members`)
  }

  createProject(
    teamId: string,
    body: {
      id: string
      header: string
      ciphertext: string
      signature: string
      genesisCommit: WireSignedCommit
      projectEnvelopes: WireEnvelopeItem[]
      publishCommit: WireSignedCommit
    },
  ): Promise<
    TeamHttpResult<{
      id: string
      version: number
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
      commit: WireSignedCommit
      envelopes?: WireEnvelopeItem[]
      backfillEnvelopes?: WireBackfillEnvelopeItem[]
      approvalId?: string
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
      projectCommit: WireSignedCommit
      projectEnvelopes?: WireEnvelopeItem[]
    },
  ): Promise<
    TeamHttpResult<{
      accountId: string
      role: string
      projectSeq: number
      projectEpoch: number
      receipt: string
    }>
  > {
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
      projectCommit: WireSignedCommit
      projectEnvelopes: WireEnvelopeItem[]
    },
  ): Promise<
    TeamHttpResult<{
      accountId: string
      projectSeq?: number
      projectEpoch?: number
      receipt?: string
    }>
  > {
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
      envelopes: WireBackfillEnvelopeItem[]
    },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/envelopes`, body)
  }

  registerProjectRepo(
    teamId: string,
    projectId: string,
    body: {
      id: string
      header: string
      ciphertext: string
      signature: string
      commit: WireSignedCommit
    },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/repositories`, body)
  }

  updateProjectRepo(
    teamId: string,
    projectId: string,
    repoId: string,
    body: {
      header: string
      ciphertext: string
      signature: string
      commit: WireSignedCommit
    },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request(
      'PUT',
      `/api/v1/teams/${teamId}/projects/${projectId}/repositories/${repoId}`,
      body,
    )
  }

  // ---- Type-specific object read routes ----

  getProjectMetadata(
    teamId: string,
    projectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireProjectMetadataRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}${suffix}`)
  }

  getProjectRepo(
    teamId: string,
    projectId: string,
    repoId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/projects/${projectId}/repositories/${repoId}${suffix}`,
    )
  }

  getProjectActivations(
    teamId: string,
    projectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}/activations${suffix}`)
  }

  getTeamWithdrawals(teamId: string, version?: number): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request('GET', `/api/v1/teams/${teamId}/withdrawals${suffix}`)
  }

  getProjectWithdrawals(
    teamId: string,
    projectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}/withdrawals${suffix}`)
  }

  listTeamResources(teamId: string): Promise<TeamHttpResult<{ resources: WireResourceSummary[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/resources`)
  }

  listProjectResources(
    teamId: string,
    projectId: string,
  ): Promise<TeamHttpResult<{ resources: WireResourceSummary[] }>> {
    return this.request('GET', `/api/v1/teams/${teamId}/projects/${projectId}/resources`)
  }

  getTeamResourceVersion(
    teamId: string,
    resourceId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request('GET', `/api/v1/teams/${teamId}/resources/${resourceId}${suffix}`)
  }

  getProjectResourceVersion(
    teamId: string,
    projectId: string,
    resourceId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.request(
      'GET',
      `/api/v1/teams/${teamId}/projects/${projectId}/resources/${resourceId}${suffix}`,
    )
  }

  createTeamResource(
    teamId: string,
    body: { id: string; kind: 1 | 2; header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ id: string; version: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/resources`, body)
  }

  updateTeamResource(
    teamId: string,
    resourceId: string,
    body: { header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ id: string; version: number }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/resources/${resourceId}`, body)
  }

  createProjectResource(
    teamId: string,
    projectId: string,
    body: { id: string; kind: 1 | 2; header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ id: string; version: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/resources`, body)
  }

  updateProjectResource(
    teamId: string,
    projectId: string,
    resourceId: string,
    body: { header: string; ciphertext: string; signature: string },
  ): Promise<TeamHttpResult<{ id: string; version: number }>> {
    return this.request(
      'PUT',
      `/api/v1/teams/${teamId}/projects/${projectId}/resources/${resourceId}`,
      body,
    )
  }

  putProjectActivations(
    teamId: string,
    projectId: string,
    body: {
      header: string
      ciphertext: string
      signature: string
      commit: WireSignedCommit
    },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/activations`, body)
  }

  putTeamWithdrawals(
    teamId: string,
    body: {
      header: string
      ciphertext: string
      signature: string
      commit: WireSignedCommit
    },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/withdrawals`, body)
  }

  putProjectWithdrawals(
    teamId: string,
    projectId: string,
    body: {
      header: string
      ciphertext: string
      signature: string
      commit: WireSignedCommit
    },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/withdrawals`, body)
  }

  postTeamObjectWraps(
    teamId: string,
    body: { wraps: Array<{ record: string; signature: string }> },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/objects/wraps`, body)
  }

  postProjectObjectWraps(
    teamId: string,
    projectId: string,
    body: { wraps: Array<{ record: string; signature: string }> },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/projects/${projectId}/objects/wraps`, body)
  }
}
