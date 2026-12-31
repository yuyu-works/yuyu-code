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
  /** False when nothing answered, or a gateway, sign-in or maintenance page did. */
  fromServer: boolean
  retryAfterMs?: number
  projectIds?: string[]
  message?: string
  /** The whole answer of the server, for what only some routes say with an error. */
  body?: Record<string, unknown>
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

export type WireListWrite = Pick<WireObjectRecord, 'header' | 'ciphertext' | 'signature'> &
  (
    | { commit: WireSignedCommit; restoredGap?: { publishedVersion: number } }
    | { commit?: never; restoredGap?: never }
  )

type ListReply = TeamHttpResult<{ id: string; version: number; seq?: number; receipt?: string }>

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
  /** Who asks. Someone let in by an open invite is not among the members yet. */
  displayName?: string
  expiresAt: string
}

export interface WireDeviceRequestDetail extends WireDeviceRequest {
  status: string
  challenges: Array<{
    approverAccountId: string
    approverDisplayName?: string
    approverDeviceId: string
    signPk: string
    kemPk: string
    nonce: string
    expiresAt: string
    expired?: boolean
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
  accountStatus?: 'active' | 'disabled'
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
  claimantDisplayName?: string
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

/** A model service that tasks of the team may use, and its addresses when it is not public. */
export interface WireModelOrigin {
  origin: string
  cidrs?: string[]
}

/** An alarm raised here: why, where, and how far the record had been checked. Nothing else. */
export interface WireSecurityAlarm {
  reasonCode:
    | 'invalid_format'
    | 'invalid_signature'
    | 'chain_conflict'
    | 'stale_epoch'
    | 'invalid_recipients'
    | 'commit_forbidden'
    | 'invalid_commit'
    | 'invalid_object'
    | 'invalid_receipt'
    | 'invalid_envelope'
  projectId?: string
  /** With `hash`, or not at all. */
  seq?: number
  hash?: string
}

const REQUEST_TIMEOUT_MS = 15_000
/** A batch of a long record is large, and the server checks every commit of it. */
const REPLAY_TIMEOUT_MS = 60_000

/** The team server names its errors in snake_case; gateways answer in prose, HTML or nothing. */
const SERVER_ERROR_CODE = /^[a-z][a-z0-9_]*$/

/** What a route's answer carries, which tells it from a page put in front of the server. */
export interface AnswerShape {
  /** Arrays; the server may write an empty one as `null`. */
  lists?: readonly string[]
  fields?: readonly string[]
}

const COMMITS: AnswerShape = { lists: ['commits'] }
const ENVELOPES: AnswerShape = { lists: ['envelopes'] }
const OBJECT: AnswerShape = { fields: ['version', 'header', 'ciphertext', 'signature'] }

function matchShape(
  body: Record<string, unknown> | null,
  shape: AnswerShape,
): Record<string, unknown> | null {
  if (!body) return null
  const out = { ...body }
  for (const name of shape.lists ?? []) {
    if (!(name in out)) return null
    out[name] ??= []
    if (!Array.isArray(out[name])) return null
  }
  return (shape.fields ?? []).every((name) => out[name] !== undefined && out[name] !== null)
    ? out
    : null
}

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

// The service also sends the interval in JSON, which survives a proxy stripping the header.
function retryDelay(header: string | null, fallback: unknown): number | undefined {
  for (const seconds of [header && /^\d+$/.test(header) ? Number(header) : null, fallback]) {
    if (typeof seconds !== 'number' || seconds <= 0) continue
    const ms = Math.ceil(seconds * 1000)
    if (Number.isSafeInteger(ms)) return ms
  }
  return undefined
}

export class TeamHttpClient {
  /** How many requests in a row got no answer at all. */
  private unanswered = 0

  constructor(
    private readonly origin: string,
    private readonly bearer: string,
    private readonly fetcher: InstanceFetch,
    /** Stops asking after two requests without an answer. A sync makes dozens of 15 s each. */
    private readonly giveUp = false,
    /** Sync may wait for its quota and repeat the same read or wrap batch. */
    private readonly withQuota: <T>(
      send: () => Promise<TeamHttpResult<T>>,
    ) => Promise<TeamHttpResult<T>> = (send) => send(),
  ) {}

  /** A `body` that is text goes as it is: a signature or a repeated request covers its bytes. */
  protected async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    shape: AnswerShape = {},
    extra: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<TeamHttpResult<T>> {
    if (this.giveUp && this.unanswered >= 2) {
      return { ok: false, status: 0, errorCode: 'network', fromServer: false }
    }
    try {
      const res = await this.fetcher(`${this.origin}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.bearer}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...extra.headers,
        },
        ...(body !== undefined
          ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {}),
        signal: AbortSignal.any([
          AbortSignal.timeout(extra.timeoutMs ?? REQUEST_TIMEOUT_MS),
          ...(extra.signal ? [extra.signal] : []),
        ]),
        ...(extra.timeoutMs ? { idleTimeoutMs: extra.timeoutMs } : {}),
      })
      this.unanswered = 0
      const parsed = await readJsonBody(res)
      if (res.ok) {
        const data = matchShape(parsed, shape)
        if (data) return { ok: true, status: res.status, data: data as T }
      }
      const serverCode =
        !res.ok && typeof parsed?.error === 'string' && SERVER_ERROR_CODE.test(parsed.error)
          ? parsed.error
          : null
      if (!serverCode) {
        return { ok: false, status: res.status, errorCode: 'network', fromServer: false }
      }
      return {
        ok: false,
        status: res.status,
        errorCode: serverCode,
        retryAfterMs:
          res.status === 429
            ? retryDelay(res.headers.get('retry-after'), parsed?.retryAfter)
            : undefined,
        fromServer: true,
        projectIds: Array.isArray(parsed?.projectIds)
          ? parsed.projectIds.filter((id): id is string => typeof id === 'string')
          : undefined,
        message: typeof parsed?.message === 'string' ? parsed.message : undefined,
        body: parsed ?? undefined,
      }
    } catch (error) {
      this.unanswered++
      return {
        ok: false,
        status: 0,
        errorCode: 'network',
        fromServer: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private read<T>(path: string, shape: AnswerShape): Promise<TeamHttpResult<T>> {
    return this.withQuota(() => this.request<T>('GET', path, undefined, shape))
  }

  listTeams(): Promise<TeamHttpResult<{ teams: WireTeamSummary[] }>> {
    return this.read('/api/v1/teams', { lists: ['teams'] })
  }

  createTeam(body: {
    id: string
    name: string
    recovery: 'members-only' | 'company'
    teamCommit: WireSignedCommit
    teamEnvelopes: WireEnvelopeItem[]
  }): Promise<TeamHttpResult<{ id: string; teamSeq: number; teamEpoch: number; receipt: string }>> {
    return this.request('POST', '/api/v1/teams', body, { fields: ['receipt'] })
  }

  /**
   * Asks for a team without saying which, only to learn whether the server takes any changes: one
   * that is being restored refuses that first, and any other finds the request incomplete.
   */
  tryToWrite(): Promise<TeamHttpResult<unknown>> {
    return this.request('POST', '/api/v1/teams', {})
  }

  postSecurityAlarm(teamId: string, alarm: WireSecurityAlarm): Promise<TeamHttpResult<unknown>> {
    return this.request('POST', `/api/v1/teams/${teamId}/security-alarms`, alarm)
  }

  replaceModelOrigins(
    teamId: string,
    body: { modelOrigins: WireModelOrigin[]; policyVersion: number },
  ): Promise<TeamHttpResult<typeof body>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/model-origins`, body, {
      lists: ['modelOrigins'],
      fields: ['policyVersion'],
    })
  }

  getModelOrigins(
    teamId: string,
  ): Promise<TeamHttpResult<{ modelOrigins: WireModelOrigin[]; policyVersion: number }>> {
    const shape = { lists: ['modelOrigins'], fields: ['policyVersion'] }
    return this.read(`/api/v1/teams/${teamId}/model-origins`, shape)
  }

  listMembers(teamId: string): Promise<TeamHttpResult<{ members: WireMemberRecord[] }>> {
    return this.read(`/api/v1/teams/${teamId}/members`, { lists: ['members'] })
  }

  listDevices(teamId: string): Promise<TeamHttpResult<{ devices: WireDeviceRecord[] }>> {
    return this.read(`/api/v1/teams/${teamId}/devices`, { lists: ['devices'] })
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
    return this.read(`/api/v1/teams/${teamId}/invites`, { lists: ['invites'] })
  }

  createInvite(
    teamId: string,
    body: { accountId?: string; projectId?: string },
  ): Promise<TeamHttpResult<{ id: string; link: string; expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/invites`, body, {
      fields: ['id', 'link', 'expiresAt'],
    })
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
      inviterDisplayName?: string
      projectCode?: string
      requiresConfirmation?: boolean
      expiresAt?: string
    }>
  > {
    return this.request(
      'POST',
      '/api/v1/team-invites/preview',
      { token },
      { fields: ['name', 'inviterId'] },
    )
  }

  fetchInviteChain(token: string, fromSeq: number): Promise<TeamHttpResult<WireChainResponse>> {
    return this.request('POST', '/api/v1/team-invites/chain', { token, fromSeq }, COMMITS)
  }

  claimInvite(
    token: string,
  ): Promise<TeamHttpResult<{ teamId: string; inviteId: string; status: 'active' | 'pending' }>> {
    return this.request(
      'POST',
      '/api/v1/team-invites/claim',
      { token },
      { fields: ['teamId', 'inviteId', 'status'] },
    )
  }

  declineInvite(token: string): Promise<TeamHttpResult<{ declined: boolean }>> {
    return this.request('POST', '/api/v1/team-invites/decline', { token })
  }

  getTeamChain(teamId: string, fromSeq: number): Promise<TeamHttpResult<WireChainResponse>> {
    return this.read(`/api/v1/teams/${teamId}/chain/from/${fromSeq}`, COMMITS)
  }

  appendTeamChain(
    teamId: string,
    body: {
      commit: WireSignedCommit
      envelopes?: WireEnvelopeItem[]
      backfillEnvelopes?: WireBackfillEnvelopeItem[]
      approvalId?: string
    },
  ): Promise<
    TeamHttpResult<{
      seq: number
      hash: string
      epoch: number
      receipt: string
      pendingRekeys?: WireRekeyTask[]
    }>
  > {
    return this.request('POST', `/api/v1/teams/${teamId}/chain`, body)
  }

  getTeamAnchors(
    teamId: string,
    body: { accountIds?: string[]; deviceIds?: string[] },
  ): Promise<TeamHttpResult<{ anchors: Array<{ projectId: string; seq: number; hash: string }> }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/chain/anchors`, body, {
      lists: ['anchors'],
    })
  }

  private replay(
    scope: string,
    commits: Array<{ body: string; signature: string; receipt: string }>,
  ): Promise<TeamHttpResult<{ head: { seq: number; hash: string }; applied: number }>> {
    const shape = { fields: ['head', 'applied'] }
    const extra = { timeoutMs: REPLAY_TIMEOUT_MS }
    return this.request('POST', `${scope}/chain/replay`, { commits }, shape, extra)
  }

  replayTeamChain(
    teamId: string,
    commits: Array<{ body: string; signature: string; receipt: string }>,
  ): Promise<TeamHttpResult<{ head: { seq: number; hash: string }; applied: number }>> {
    return this.replay(`/api/v1/teams/${teamId}`, commits)
  }

  createDeviceRequest(
    teamId: string,
    body: { body: string; signature: string },
  ): Promise<TeamHttpResult<{ requestId: string; deviceId: string; expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/devices/requests`, body, {
      fields: ['requestId', 'expiresAt'],
    })
  }

  listDeviceRequests(teamId: string): Promise<TeamHttpResult<{ requests: WireDeviceRequest[] }>> {
    return this.read(`/api/v1/teams/${teamId}/devices/requests`, { lists: ['requests'] })
  }

  getDeviceRequest(
    teamId: string,
    requestId: string,
  ): Promise<TeamHttpResult<WireDeviceRequestDetail>> {
    return this.read(`/api/v1/teams/${teamId}/devices/requests/${requestId}`, {
      lists: ['challenges'],
      fields: ['requestId', 'accountId', 'deviceId', 'body', 'signature', 'status', 'expiresAt'],
    })
  }

  postSasChallenge(
    teamId: string,
    requestId: string,
    body: { approverDeviceId: string; nonce: string },
  ): Promise<TeamHttpResult<{ expiresAt: string }>> {
    return this.request('POST', `/api/v1/teams/${teamId}/devices/requests/${requestId}/sas`, body, {
      fields: ['expiresAt'],
    })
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
    return this.read(
      `/api/v1/teams/${teamId}/devices/${deviceId}/envelopes/from/${fromEpoch}`,
      ENVELOPES,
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
    return this.read(`/api/v1/teams/${teamId}/rekey`, { lists: ['tasks'] })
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
    return this.request('POST', `/api/v1/teams/${teamId}/transfer/accept`, body, {
      fields: ['expiresAt'],
    })
  }

  listTransferAccepts(teamId: string): Promise<TeamHttpResult<{ accepts: WireTransferAccept[] }>> {
    return this.read(`/api/v1/teams/${teamId}/transfer/accept`, { lists: ['accepts'] })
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

  leave(
    teamId: string,
    projectId: string | null,
  ): Promise<TeamHttpResult<{ accountId: string; status?: string }>> {
    const team = `/api/v1/teams/${teamId}`
    const scope = projectId === null ? team : `${team}/projects/${projectId}`
    return this.request('POST', `${scope}/leave`, {}, { fields: ['accountId'] })
  }

  listProjects(teamId: string): Promise<TeamHttpResult<{ projects: WireProjectRecord[] }>> {
    return this.read(`/api/v1/teams/${teamId}/projects`, { lists: ['projects'] })
  }

  listProjectMembers(
    teamId: string,
    projectId: string,
  ): Promise<TeamHttpResult<{ members: WireProjectMemberRecord[] }>> {
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}/members`, {
      lists: ['members'],
    })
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
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}/chain/from/${fromSeq}`, COMMITS)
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
    return this.replay(`/api/v1/teams/${teamId}/projects/${projectId}`, commits)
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
    return this.read(
      `/api/v1/teams/${teamId}/projects/${projectId}/devices/${deviceId}/envelopes/from/${fromEpoch}`,
      ENVELOPES,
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

  updateProjectMetadata(
    teamId: string,
    projectId: string,
    body: { header: string; ciphertext: string; signature: string; commit: WireSignedCommit },
  ): Promise<TeamHttpResult<{ id: string; version: number; seq: number; receipt: string }>> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}`, body)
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
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}${suffix}`, OBJECT)
  }

  getProjectRepo(
    teamId: string,
    projectId: string,
    repoId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(
      `/api/v1/teams/${teamId}/projects/${projectId}/repositories/${repoId}${suffix}`,
      OBJECT,
    )
  }

  getProjectActivations(
    teamId: string,
    projectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}/activations${suffix}`, OBJECT)
  }

  getTeamWithdrawals(teamId: string, version?: number): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(`/api/v1/teams/${teamId}/withdrawals${suffix}`, OBJECT)
  }

  getProjectWithdrawals(
    teamId: string,
    projectId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}/withdrawals${suffix}`, OBJECT)
  }

  listTeamResources(teamId: string): Promise<TeamHttpResult<{ resources: WireResourceSummary[] }>> {
    return this.read(`/api/v1/teams/${teamId}/resources`, { lists: ['resources'] })
  }

  listProjectResources(
    teamId: string,
    projectId: string,
  ): Promise<TeamHttpResult<{ resources: WireResourceSummary[] }>> {
    return this.read(`/api/v1/teams/${teamId}/projects/${projectId}/resources`, {
      lists: ['resources'],
    })
  }

  getTeamResourceVersion(
    teamId: string,
    resourceId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(`/api/v1/teams/${teamId}/resources/${resourceId}${suffix}`, OBJECT)
  }

  getProjectResourceVersion(
    teamId: string,
    projectId: string,
    resourceId: string,
    version?: number,
  ): Promise<TeamHttpResult<WireObjectRecord>> {
    const suffix = version !== undefined ? `/versions/${version}` : ''
    return this.read(
      `/api/v1/teams/${teamId}/projects/${projectId}/resources/${resourceId}${suffix}`,
      OBJECT,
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
    body: WireListWrite,
  ): Promise<ListReply> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/activations`, body)
  }

  putTeamWithdrawals(teamId: string, body: WireListWrite): Promise<ListReply> {
    return this.request('PUT', `/api/v1/teams/${teamId}/withdrawals`, body)
  }

  putProjectWithdrawals(
    teamId: string,
    projectId: string,
    body: WireListWrite,
  ): Promise<ListReply> {
    return this.request('PUT', `/api/v1/teams/${teamId}/projects/${projectId}/withdrawals`, body)
  }

  postTeamObjectWraps(
    teamId: string,
    body: { wraps: Array<{ record: string; signature: string }> },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.withQuota(() =>
      this.request<{ stored: number }>('POST', `/api/v1/teams/${teamId}/objects/wraps`, body),
    )
  }

  postProjectObjectWraps(
    teamId: string,
    projectId: string,
    body: { wraps: Array<{ record: string; signature: string }> },
  ): Promise<TeamHttpResult<{ stored: number }>> {
    return this.withQuota(() =>
      this.request<{ stored: number }>(
        'POST',
        `/api/v1/teams/${teamId}/projects/${projectId}/objects/wraps`,
        body,
      ),
    )
  }
}
