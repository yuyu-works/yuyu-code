// Shrink-only web client manager for teams.
//
// Security invariant per the team key protocol:
// The web client never holds device private keys, never decrypts team content, and never
// performs any privilege-escalating action (joining with keys, creating teams/projects,
// approving devices, escalating roles, transferring ownership, binding repos, or publishing).
// It exposes read-only metadata views plus shrink-only actions (suspend/remove member,
// remove project member, withdraw invite, revoke device) that enqueue server rekey tasks.

import type {
  InviteChainPreview,
  LocalRepoBindingRecord,
  LocalRepoCandidate,
  PreparedRecoveryCode,
  TeamActionResult,
  TeamDetailSnapshot,
  TeamInviteRecord,
  TeamMemberRecord,
  TeamPostRemovalChecklist,
  TeamProjectSummary,
  TeamsApi,
  TeamsSnapshot,
  TeamSummary,
} from '@shared/teams'

export interface WebTeamServerContext {
  instanceId: string
  instanceName: string
  origin: string
  company: boolean
  accountId: string
  bearer: string
  fetcher: typeof fetch
}

export interface WebTeamManagerOptions {
  resolveServer: () => WebTeamServerContext | null
  changed?: (snapshot: TeamsSnapshot) => void
}

function desktopOnly<T = never>(): Promise<TeamActionResult<T>> {
  return Promise.resolve({
    ok: false,
    code: 'desktop_only',
    message: 'Complete this action on an approved computer or phone.',
  })
}

export class WebTeamManager implements Omit<TeamsApi, 'onChanged'> {
  private activeTeamId: string | null = null
  private details = new Map<string, TeamDetailSnapshot>()
  private listeners = new Set<(snapshot: TeamsSnapshot) => void>()

  constructor(private readonly options: WebTeamManagerOptions) {}

  onChanged(listener: (snapshot: TeamsSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const snap = this.snapshot()
    this.options.changed?.(snap)
    for (const listener of this.listeners) listener(snap)
  }

  snapshot(): TeamsSnapshot {
    const teams: TeamSummary[] = []
    const byTeamId: Record<string, TeamDetailSnapshot> = {}
    for (const [teamId, detail] of this.details.entries()) {
      teams.push(detail.summary)
      byTeamId[teamId] = detail
    }
    return {
      activeTeamId: this.activeTeamId,
      keyringAvailable: false,
      isWebShrinkOnly: true,
      teams,
      byTeamId,
    }
  }

  async setActiveTeam(teamId: string | null): Promise<TeamsSnapshot> {
    this.activeTeamId = teamId && this.details.has(teamId) ? teamId : null
    this.emit()
    return this.snapshot()
  }

  private async apiJson(
    ctx: WebTeamServerContext,
    method: 'GET' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    try {
      const res = await ctx.fetcher(`${ctx.origin}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${ctx.bearer}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const text = await res.text()
      const data = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      return { ok: res.ok, status: res.status, data }
    } catch {
      return { ok: false, status: 0, data: { error: 'network' } }
    }
  }

  async syncAll(): Promise<TeamsSnapshot> {
    const ctx = this.options.resolveServer()
    if (!ctx) return this.snapshot()
    const listRes = await this.apiJson(ctx, 'GET', '/api/v1/teams')
    if (!listRes.ok || !Array.isArray(listRes.data.teams)) return this.snapshot()
    for (const raw of listRes.data.teams as Array<Record<string, unknown>>) {
      const id = typeof raw.id === 'string' ? raw.id : ''
      if (!id) continue
      await this.syncTeam(ctx.instanceId, id, raw)
    }
    this.emit()
    return this.snapshot()
  }

  // Alias matching manager tests.
  syncAllTeams(): Promise<TeamsSnapshot> {
    return this.syncAll()
  }

  async syncTeam(
    _instanceId: string,
    teamId: string,
    rawMeta?: Record<string, unknown>,
  ): Promise<TeamActionResult<TeamDetailSnapshot>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const [membersRes, invitesRes, projectsRes] = await Promise.all([
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/members`),
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/invites`),
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/projects`),
    ])

    const members: TeamMemberRecord[] = Array.isArray(membersRes.data.members)
      ? (membersRes.data.members as Array<Record<string, unknown>>).map((m) => ({
          accountId: String(m.accountId ?? ''),
          displayName: String(m.displayName ?? m.accountId ?? ''),
          role: (m.role === 'owner' || m.role === 'admin' ? m.role : 'member') as TeamRole,
          status:
            m.status === 'suspended'
              ? 'suspended'
              : m.status === 'pending'
                ? 'pending-confirm'
                : 'active',
          deviceCount: typeof m.deviceCount === 'number' ? m.deviceCount : 0,
          projectIds: [],
          joinedAt: null,
        }))
      : []

    const invites: TeamInviteRecord[] = Array.isArray(invitesRes.data.invites)
      ? (invitesRes.data.invites as Array<Record<string, unknown>>).map((inv) => ({
          inviteId: String(inv.inviteId ?? ''),
          teamId,
          targetAccountId: typeof inv.targetAccountId === 'string' ? inv.targetAccountId : null,
          targetLabel: null,
          projectId: typeof inv.projectId === 'string' ? inv.projectId : null,
          projectName: null,
          status:
            inv.status === 'pending' ||
            inv.status === 'claimed' ||
            inv.status === 'revoked' ||
            inv.status === 'expired'
              ? inv.status
              : 'open',
          webLink: String(inv.link ?? ''),
          nativeLink: null,
          fourPartCode: null,
          expiresAt: String(inv.expiresAt ?? ''),
          createdAt: String(inv.createdAt ?? ''),
        }))
      : []

    const projects: TeamProjectSummary[] = Array.isArray(projectsRes.data.projects)
      ? (projectsRes.data.projects as Array<Record<string, unknown>>).map((p) => ({
          projectId: String(p.id ?? ''),
          teamId,
          code: String(p.code ?? ''),
          // Web holds no decryption keys: only unencrypted project code is shown.
          name: null,
          description: null,
          myRole: null,
          leadCount: 0,
          memberCount: 0,
          leaderless: false,
          empty: false,
          members: [],
          hasProjectRecovery: false,
          projectRecoveryCustodianId: null,
          projectRecoveryCustodianName: null,
          chainSeq: 0,
          keyEpoch: 0,
          rekeyPending: false,
          recovering: false,
          writesPaused: true,
          markedPublicationsCount: 0,
          repo: null,
          localBinding: null,
          activeResourcesCount: 0,
          lockState: { level: 'none' },
        }))
      : []

    const roleRaw = rawMeta?.role
    const myRole: TeamRole = roleRaw === 'owner' || roleRaw === 'admin' ? roleRaw : 'member'
    const summary: TeamSummary = {
      teamId,
      instanceId: ctx.instanceId,
      instanceName: ctx.instanceName,
      instanceOrigin: ctx.origin,
      company: ctx.company,
      name:
        typeof rawMeta?.name === 'string'
          ? rawMeta.name
          : (this.details.get(teamId)?.summary.name ?? 'Team'),
      myAccountId: ctx.accountId,
      myRole,
      recoveryMode: rawMeta?.recovery === 'company' ? 'company' : 'members-only',
      companyRecoveryFingerprint: null,
      memberCount: members.length,
      projectCount: projects.length,
      myDeviceId: null,
      myDeviceFingerprint: null,
      myDeviceStatus: 'pending-enroll',
      chainSeq: 0,
      keyEpoch: 0,
      rekeyPending: false,
      rekeyPendingSince: null,
      restoreReplayMode: false,
      lockState: { level: 'none' },
      pendingApprovalsCount: 0,
      deviceResetNotices: [],
      method4Confirmation: null,
    }

    const detail: TeamDetailSnapshot = {
      summary,
      members,
      invites,
      devices: [],
      enrollmentRequests: [],
      myPendingEnrollment: null,
      transferAccepts: [],
      rekeyTasks: [],
      projects,
      resources: [],
      postRemovalChecklists: [],
    }
    this.details.set(teamId, detail)
    this.emit()
    return { ok: true, data: detail }
  }

  // ---- Shrink-only operations permitted on web ----

  async revokeInvite(teamId: string, inviteId: string): Promise<TeamActionResult<void>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const res = await this.apiJson(ctx, 'DELETE', `/api/v1/teams/${teamId}/invites/${inviteId}`)
    if (!res.ok) return { ok: false, code: res.status === 403 ? 'unauthorized' : 'service' }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  async removeOrSuspendMember(params: {
    teamId: string
    accountId: string
    action: 'remove' | 'suspend'
    force?: boolean
  }): Promise<TeamActionResult<TeamPostRemovalChecklist | null>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    // Web submits without a chain commit; server enqueues `team_rekey` for approved devices to rotate.
    const res = await this.apiJson(
      ctx,
      'PATCH',
      `/api/v1/teams/${params.teamId}/members/${params.accountId}`,
      {
        status: params.action === 'suspend' ? 'suspended' : 'removed',
        ...(params.force ? { force: true } : {}),
      },
    )
    if (!res.ok) {
      if (res.data.error === 'last_lead') {
        return {
          ok: false,
          code: 'last_lead',
          projectIds: Array.isArray(res.data.projectIds)
            ? (res.data.projectIds as string[])
            : undefined,
        }
      }
      return { ok: false, code: res.status === 403 ? 'unauthorized' : 'service' }
    }
    await this.syncTeam(ctx.instanceId, params.teamId)
    return { ok: true, data: null }
  }

  async removeProjectMember(
    teamId: string,
    projectId: string,
    accountId: string,
  ): Promise<TeamActionResult<void>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const res = await this.apiJson(
      ctx,
      'DELETE',
      `/api/v1/teams/${teamId}/projects/${projectId}/members/${accountId}`,
    )
    if (!res.ok) return { ok: false, code: res.status === 403 ? 'unauthorized' : 'service' }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  async revokeDevice(teamId: string, deviceId: string): Promise<TeamActionResult<void>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const res = await this.apiJson(ctx, 'DELETE', `/api/v1/teams/${teamId}/devices/${deviceId}`)
    if (!res.ok) return { ok: false, code: res.status === 403 ? 'unauthorized' : 'service' }
    await this.syncTeam(ctx.instanceId, teamId)
    return { ok: true, data: undefined }
  }

  async revokeTransferAccept(teamId: string): Promise<TeamActionResult<void>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const res = await this.apiJson(ctx, 'DELETE', `/api/v1/teams/${teamId}/transfer/accept`)
    if (!res.ok) return { ok: false, code: res.status === 403 ? 'unauthorized' : 'service' }
    return { ok: true, data: undefined }
  }

  async dismissRemovedTeam(teamId: string): Promise<TeamActionResult<void>> {
    this.details.delete(teamId)
    if (this.activeTeamId === teamId) this.activeTeamId = null
    this.emit()
    return { ok: true, data: undefined }
  }

  // ---- Escalating / key-bearing / local-disk operations strictly blocked on web ----

  prepareRecoveryCode(): Promise<TeamActionResult<PreparedRecoveryCode>> {
    return desktopOnly()
  }
  cancelRecoveryDraft(): Promise<void> {
    return Promise.resolve()
  }
  createTeam(): Promise<TeamActionResult<{ teamId: string }>> {
    return desktopOnly()
  }
  createInvite(): Promise<TeamActionResult<TeamInviteRecord>> {
    return desktopOnly()
  }
  previewInviteWithChain(): Promise<TeamActionResult<InviteChainPreview>> {
    return desktopOnly()
  }
  joinAndEnrollFromInvite(): Promise<
    TeamActionResult<{ teamId: string; status: 'active' | 'pending'; requestId: string }>
  > {
    return desktopOnly()
  }
  startOwnDeviceEnrollment(): Promise<TeamActionResult<{ requestId: string; qrPayload: string }>> {
    return desktopOnly()
  }
  startSasChallenge(): Promise<TeamActionResult<{ expiresAt: string }>> {
    return desktopOnly()
  }
  lockAndRevealSas(): Promise<TeamActionResult<{ safetyCode: string }>> {
    return desktopOnly()
  }
  approveDeviceRequest(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  confirmMethod4Join(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  changeMemberRole(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  togglePostRemovalExternalItem(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  rotateScopeKeys(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  recoverTeamWithCode(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  rotateTeamRecoveryCode(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  recoverEmptyProjectWithCode(): Promise<TeamActionResult<{ batchesSubmitted: number }>> {
    return desktopOnly()
  }
  prepareTransferAccept(): Promise<TeamActionResult<{ expiresAt: string }>> {
    return desktopOnly()
  }
  executeOwnerTransfer(): Promise<TeamActionResult<{ missingHistoryEpochs: number[] }>> {
    return desktopOnly()
  }
  replayRestoreHistory(): Promise<TeamActionResult<{ applied: number }>> {
    return desktopOnly()
  }
  createProject(): Promise<TeamActionResult<{ projectId: string }>> {
    return desktopOnly()
  }
  setProjectMemberRole(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  rotateProjectRecoveryCode(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  registerProjectRepo(): Promise<TeamActionResult<{ repoId: string }>> {
    return desktopOnly()
  }
  inspectLocalRepoFolder(): Promise<TeamActionResult<LocalRepoBindingRecord>> {
    return desktopOnly()
  }
  scanLocalRepoCandidates(): Promise<TeamActionResult<LocalRepoCandidate[]>> {
    return desktopOnly()
  }
  bindLocalRepoFolder(): Promise<TeamActionResult<LocalRepoBindingRecord>> {
    return desktopOnly()
  }
  unbindLocalRepoFolder(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  publishResourceVersion(): Promise<
    TeamActionResult<{ resourceId: string; version: number; digestHex: string }>
  > {
    return desktopOnly()
  }
  activateProjectResources(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  withdrawResourceVersion(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
  resyncScope(): Promise<TeamActionResult<void>> {
    return desktopOnly()
  }
}
