// Shrink-only web client manager for teams.
//
// Security invariant per the team key protocol:
// The web client never holds device private keys, never decrypts team content, and never
// performs any privilege-escalating action (joining with keys, creating teams/projects,
// approving devices, escalating roles, transferring ownership, binding repos, or publishing).
// It exposes read-only metadata views plus shrink-only actions (suspend/remove member,
// remove project member, withdraw invite, revoke device) that enqueue server rekey tasks.

import type {
  ProjectRole,
  TeamActionResult,
  TeamConnection,
  TeamDetailSnapshot,
  TeamDeviceKind,
  TeamDeviceRecord,
  TeamInviteRecord,
  TeamMemberRecord,
  TeamPostRemovalChecklist,
  TeamProjectMemberRecord,
  TeamProjectSummary,
  TeamRole,
  TeamsApi,
  TeamsSnapshot,
  TeamSummary,
} from '@shared/teams'
import { fingerprint } from '@shared/team-crypto/identity'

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

function webDeviceKindLabel(kind: unknown): TeamDeviceKind {
  if (kind === 1) return 'computer'
  if (kind === 2) return 'phone'
  if (kind === 3) return 'team-recovery'
  if (kind === 4) return 'project-recovery'
  if (kind === 5) return 'company-recovery'
  return 'computer'
}

/** Whether the server itself refused, which it says with a code; a gateway in front of it has none. */
function isRefusal(res: { status: number; data: Record<string, unknown> }): boolean {
  return (res.status === 403 || res.status === 404) && /^[a-z_]+$/.test(String(res.data.error))
}

function nameIn(value: unknown): string | null {
  return (typeof value === 'string' && value.trim()) || null
}

/** What the device's owner sees on it, made from its public keys. Empty when they did not come. */
function fingerprintOf({ signPk, kemPk }: Record<string, unknown>): string {
  if (typeof signPk !== 'string' || typeof kemPk !== 'string') return ''
  const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  try {
    return fingerprint({ sign: bytes(signPk), kem: bytes(kemPk) })
  } catch {
    return ''
  }
}

function desktopOnly<T = never>(): Promise<TeamActionResult<T>> {
  return Promise.resolve({
    ok: false,
    code: 'desktop_only',
  })
}

export class WebTeamManager implements Omit<TeamsApi, 'onChanged' | 'snapshot'> {
  private activeTeamId: string | null = null
  private teamLists: TeamsSnapshot['teamLists'] = {}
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
      teamLists: this.teamLists,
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
    extra?: Record<string, string>,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    try {
      const res = await ctx.fetcher(`${ctx.origin}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${ctx.bearer}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...extra,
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

  /** Keeps a team as it was read before. What did not come says nothing about it. */
  private keep(detail: TeamDetailSnapshot, connection: TeamConnection): void {
    const summary = { ...detail.summary, connection }
    this.details.set(summary.teamId, { ...detail, summary })
  }

  async syncAll(initial?: Record<string, unknown>): Promise<TeamsSnapshot> {
    const ctx = this.options.resolveServer()
    if (!ctx) return this.snapshot()
    const listRes = initial
      ? { ok: true, status: 200, data: initial }
      : await this.apiJson(ctx, 'GET', '/api/v1/teams')
    const read = listRes.ok && Array.isArray(listRes.data.teams)
    this.teamLists = { ...this.teamLists, [ctx.instanceId]: read ? 'read' : 'failed' }
    if (!read) {
      const connection = listRes.status === 401 ? 'signed-out' : 'offline'
      for (const detail of this.details.values()) this.keep(detail, connection)
      this.emit()
      return this.snapshot()
    }
    const listed = new Set<string>()
    for (const raw of listRes.data.teams as Array<Record<string, unknown>>) {
      const id = typeof raw.id === 'string' ? raw.id : ''
      if (!id) continue
      listed.add(id)
      await this.syncTeam(ctx.instanceId, id, raw)
    }
    for (const teamId of [...this.details.keys()]) {
      if (!listed.has(teamId)) await this.dismissRemovedTeam(teamId)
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
    const [membersRes, invitesRes, projectsRes, devicesRes] = await Promise.all([
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/members`),
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/invites`),
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/projects`),
      this.apiJson(ctx, 'GET', `/api/v1/teams/${teamId}/devices`),
    ])
    // A list the server refuses is one this account may not read. Any other failure is no answer.
    const unread = [membersRes, invitesRes, projectsRes, devicesRes].filter(
      (res) => !res.ok && !isRefusal(res),
    )
    const connection: TeamConnection = unread.some((res) => res.status === 401)
      ? 'signed-out'
      : unread.length > 0
        ? 'offline'
        : 'online'
    const last = this.details.get(teamId)
    if (last && connection !== 'online') {
      this.keep(last, connection)
      this.emit()
      return { ok: false, code: connection === 'offline' ? 'network' : 'unauthorized' }
    }

    const memberNameById = new Map<string, string>()
    const rawMembers = Array.isArray(membersRes.data.members)
      ? (membersRes.data.members as Array<Record<string, unknown>>)
      : []
    for (const m of rawMembers) {
      const aid = String(m.accountId ?? '')
      const name = nameIn(m.displayName)
      if (aid && name) memberNameById.set(aid, name)
    }

    const rawDevices = Array.isArray(devicesRes.data.devices)
      ? (devicesRes.data.devices as Array<Record<string, unknown>>)
      : []
    const deviceCountByAccount = new Map<string, number>()
    const devices: TeamDeviceRecord[] = rawDevices
      .map((d): TeamDeviceRecord | null => {
        const deviceId = typeof d.deviceId === 'string' ? d.deviceId : ''
        if (!deviceId) return null
        const accountId = typeof d.accountId === 'string' ? d.accountId : null
        const revoked = d.revokedSeq !== null && d.revokedSeq !== undefined
        const kindNum = typeof d.kind === 'number' ? d.kind : 1
        if (!revoked && accountId && kindNum <= 2) {
          deviceCountByAccount.set(accountId, (deviceCountByAccount.get(accountId) ?? 0) + 1)
        }
        return {
          deviceId,
          accountId,
          ownerName: accountId ? (memberNameById.get(accountId) ?? null) : null,
          kind: webDeviceKindLabel(kindNum),
          fingerprint: fingerprintOf(d),
          addedSeq: typeof d.addedSeq === 'number' ? d.addedSeq : 0,
          revoked,
          isCurrentDevice: false,
        }
      })
      .filter((d): d is TeamDeviceRecord => d !== null)

    const rawProjects = Array.isArray(projectsRes.data.projects)
      ? (projectsRes.data.projects as Array<Record<string, unknown>>)
      : []
    const projectMembersByProjectId = new Map<string, TeamProjectMemberRecord[]>()
    const unreadProjects = new Set<string>()
    await Promise.all(
      rawProjects.map(async (p) => {
        const pid = typeof p.id === 'string' ? p.id : ''
        if (!pid) return
        const pmRes = await this.apiJson(
          ctx,
          'GET',
          `/api/v1/teams/${teamId}/projects/${pid}/members`,
        )
        if (!pmRes.ok || !Array.isArray(pmRes.data.members)) {
          if (!isRefusal(pmRes)) unreadProjects.add(pid)
          return
        }
        const list: TeamProjectMemberRecord[] = (
          pmRes.data.members as Array<Record<string, unknown>>
        )
          .map((pm): TeamProjectMemberRecord | null => {
            const aid = typeof pm.accountId === 'string' ? pm.accountId : ''
            if (!aid) return null
            return {
              accountId: aid,
              displayName: memberNameById.get(aid) ?? null,
              role: (pm.role === 'lead' ? 'lead' : 'member') as ProjectRole,
            }
          })
          .filter((item): item is TeamProjectMemberRecord => item !== null)
        projectMembersByProjectId.set(pid, list)
      }),
    )

    const projects: TeamProjectSummary[] = rawProjects
      .map((p): TeamProjectSummary | null => {
        const pid = typeof p.id === 'string' ? p.id : ''
        if (!pid) return null
        const membersList =
          projectMembersByProjectId.get(pid) ??
          (unreadProjects.has(pid)
            ? last?.projects.find((known) => known.projectId === pid)?.members
            : null) ??
          []
        const leadCount = membersList.filter((m) => m.role === 'lead').length
        const roleRaw = p.role
        const myRole: ProjectRole | null =
          roleRaw === 'lead' || roleRaw === 'member'
            ? roleRaw
            : (membersList.find((m) => m.accountId === ctx.accountId)?.role ?? null)
        return {
          projectId: pid,
          teamId,
          code: String(p.code ?? ''),
          // Web holds no decryption keys: only unencrypted project code is shown.
          name: null,
          description: null,
          myRole,
          leadCount,
          memberCount: membersList.length,
          leaderless: membersList.length > 0 && leadCount === 0,
          empty: membersList.length === 0,
          members: membersList,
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
        }
      })
      .filter((item): item is TeamProjectSummary => item !== null)

    const members: TeamMemberRecord[] = rawMembers.map((m) => {
      const accountId = String(m.accountId ?? '')
      return {
        accountId,
        displayName: memberNameById.get(accountId) ?? null,
        role: (m.role === 'owner' || m.role === 'admin' ? m.role : 'member') as TeamRole,
        status:
          m.status === 'suspended'
            ? 'suspended'
            : m.status === 'pending'
              ? 'pending-confirm'
              : m.status === 'removed'
                ? 'removed'
                : 'active',
        deviceCount: deviceCountByAccount.get(accountId) ?? 0,
        projectIds: projects
          .filter((p) => p.members.some((pm) => pm.accountId === accountId))
          .map((p) => p.projectId),
        joinedAt: null,
      }
    })

    const invites: TeamInviteRecord[] = Array.isArray(invitesRes.data.invites)
      ? (invitesRes.data.invites as Array<Record<string, unknown>>).map((inv) => {
          const inviteId = String(inv.id ?? inv.inviteId ?? '')
          const targetAccountId =
            typeof inv.accountId === 'string'
              ? inv.accountId
              : typeof inv.targetAccountId === 'string'
                ? inv.targetAccountId
                : null
          const claimedBy = typeof inv.claimedBy === 'string' ? inv.claimedBy : null
          const derivedStatus: TeamInviteRecord['status'] = claimedBy ? 'pending' : 'open'
          return {
            inviteId,
            teamId,
            inviterId: typeof inv.inviterId === 'string' ? inv.inviterId : null,
            targetAccountId,
            targetLabel:
              memberNameById.get(targetAccountId ?? claimedBy ?? '') ??
              nameIn(inv.claimantDisplayName),
            claimedBy,
            projectId: typeof inv.projectId === 'string' ? inv.projectId : null,
            projectName: null,
            status: derivedStatus,
            webLink: typeof inv.link === 'string' ? inv.link : '',
            nativeLink: null,
            fourPartCode: null,
            expiresAt: String(inv.expiresAt ?? ''),
            createdAt: typeof inv.createdAt === 'string' ? inv.createdAt : '',
          }
        })
      : []

    const roleRaw = rawMeta?.role
    const myRole: TeamRole =
      roleRaw === 'owner' || roleRaw === 'admin'
        ? roleRaw
        : (members.find((m) => m.accountId === ctx.accountId)?.role ??
          this.details.get(teamId)?.summary.myRole ??
          'member')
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
      memberCount: members.filter((m) => m.status !== 'removed').length,
      projectCount: projects.length,
      myDeviceId: null,
      myDeviceFingerprint: null,
      myDeviceStatus: 'browser',
      chainSeq: 0,
      keyEpoch: 0,
      rekeyPending: false,
      rekeyPendingSince: null,
      restoreReplayMode: false,
      lockState: { level: 'none' },
      pendingApprovalsCount: 0,
      deviceResetNotices: [],
      method4Confirmation: null,
      connection: connection === 'online' && unreadProjects.size > 0 ? 'partial' : connection,
      syncedAt:
        connection === 'online' && unreadProjects.size === 0
          ? Date.now()
          : (last?.summary.syncedAt ?? null),
    }

    const detail: TeamDetailSnapshot = {
      summary,
      members,
      invites,
      devices,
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

  async revokeDevice(
    teamId: string,
    deviceId: string,
    last = false,
  ): Promise<TeamActionResult<void>> {
    const ctx = this.options.resolveServer()
    if (!ctx) return { ok: false, code: 'unauthorized' }
    const path = `/api/v1/teams/${teamId}/devices/${deviceId}`
    const said = last ? { 'yuyu-confirm': 'last_device' } : undefined
    const res = await this.apiJson(ctx, 'DELETE', path, undefined, said)
    if (!res.ok) {
      // The server asks back before an account loses its last approved device.
      if (res.data.error === 'last_device') return { ok: false, code: 'last_device' }
      if (res.status !== 403) return { ok: false, code: 'service' }
      // The owner's own devices leave only by a signed change, which takes a computer's keys.
      const code = res.data.error === 'owner_device' ? 'owner_device' : 'unauthorized'
      return { ok: false, code }
    }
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

  prepareRecoveryCode: TeamsApi['prepareRecoveryCode'] = () => desktopOnly()
  cancelRecoveryDraft: TeamsApi['cancelRecoveryDraft'] = () => Promise.resolve()
  createTeam: TeamsApi['createTeam'] = () => desktopOnly()
  createInvite: TeamsApi['createInvite'] = () => desktopOnly()
  previewInviteWithChain: TeamsApi['previewInviteWithChain'] = () => desktopOnly()
  joinAndEnrollFromInvite: TeamsApi['joinAndEnrollFromInvite'] = () => desktopOnly()
  startOwnDeviceEnrollment: TeamsApi['startOwnDeviceEnrollment'] = () => desktopOnly()
  startSasChallenge: TeamsApi['startSasChallenge'] = () => desktopOnly()
  lockAndRevealSas: TeamsApi['lockAndRevealSas'] = () => desktopOnly()
  answerSafetyCode: TeamsApi['answerSafetyCode'] = () => desktopOnly()
  approveDeviceRequest: TeamsApi['approveDeviceRequest'] = () => desktopOnly()
  confirmMethod4Join: TeamsApi['confirmMethod4Join'] = () => desktopOnly()
  changeMemberRole: TeamsApi['changeMemberRole'] = () => desktopOnly()
  togglePostRemovalExternalItem: TeamsApi['togglePostRemovalExternalItem'] = () => desktopOnly()
  rotateScopeKeys: TeamsApi['rotateScopeKeys'] = () => desktopOnly()
  recoverTeamWithCode: TeamsApi['recoverTeamWithCode'] = () => desktopOnly()
  rotateTeamRecoveryCode: TeamsApi['rotateTeamRecoveryCode'] = () => desktopOnly()
  recoverEmptyProjectWithCode: TeamsApi['recoverEmptyProjectWithCode'] = () => desktopOnly()
  prepareTransferAccept: TeamsApi['prepareTransferAccept'] = () => desktopOnly()
  executeOwnerTransfer: TeamsApi['executeOwnerTransfer'] = () => desktopOnly()
  replayRestoreHistory: TeamsApi['replayRestoreHistory'] = () => desktopOnly()
  createProject: TeamsApi['createProject'] = () => desktopOnly()
  setProjectMemberRole: TeamsApi['setProjectMemberRole'] = () => desktopOnly()
  rotateProjectRecoveryCode: TeamsApi['rotateProjectRecoveryCode'] = () => desktopOnly()
  registerProjectRepo: TeamsApi['registerProjectRepo'] = () => desktopOnly()
  inspectLocalRepoFolder: TeamsApi['inspectLocalRepoFolder'] = () => desktopOnly()
  bindLocalRepoFolder: TeamsApi['bindLocalRepoFolder'] = () => desktopOnly()
  unbindLocalRepoFolder: TeamsApi['unbindLocalRepoFolder'] = () => desktopOnly()
  publishResourceVersion: TeamsApi['publishResourceVersion'] = () => desktopOnly()
  activateProjectResources: TeamsApi['activateProjectResources'] = () => desktopOnly()
  withdrawResourceVersion: TeamsApi['withdrawResourceVersion'] = () => desktopOnly()
  resyncScope: TeamsApi['resyncScope'] = () => desktopOnly()
  acceptRolledBack: TeamsApi['acceptRolledBack'] = () => desktopOnly()
}

export function webTeamApi(teams: WebTeamManager): TeamsApi {
  return {
    snapshot: () => Promise.resolve(teams.snapshot()),
    syncAll: () => teams.syncAll(),
    syncTeam: (instanceId, teamId) => teams.syncTeam(instanceId, teamId),
    setActiveTeam: (teamId) => teams.setActiveTeam(teamId),
    prepareRecoveryCode: (kind) => teams.prepareRecoveryCode(kind),
    cancelRecoveryDraft: (draftToken) => teams.cancelRecoveryDraft(draftToken),
    createTeam: (input) => teams.createTeam(input),
    createInvite: (input) => teams.createInvite(input),
    revokeInvite: (teamId, inviteId) => teams.revokeInvite(teamId, inviteId),
    previewInviteWithChain: (rawInput, explicitInstanceId) =>
      teams.previewInviteWithChain(rawInput, explicitInstanceId),
    joinAndEnrollFromInvite: (rawInput, explicitInstanceId) =>
      teams.joinAndEnrollFromInvite(rawInput, explicitInstanceId),
    startOwnDeviceEnrollment: (teamId, explicitInstanceId) =>
      teams.startOwnDeviceEnrollment(teamId, explicitInstanceId),
    startSasChallenge: (teamId, requestId) => teams.startSasChallenge(teamId, requestId),
    lockAndRevealSas: (teamId, approverDeviceId) =>
      teams.lockAndRevealSas(teamId, approverDeviceId),
    answerSafetyCode: (teamId, requestId, matches) =>
      teams.answerSafetyCode(teamId, requestId, matches),
    approveDeviceRequest: (params) => teams.approveDeviceRequest(params),
    confirmMethod4Join: (teamId, accept) => teams.confirmMethod4Join(teamId, accept),
    changeMemberRole: (teamId, accountId, newRole) =>
      teams.changeMemberRole(teamId, accountId, newRole),
    removeOrSuspendMember: (params) => teams.removeOrSuspendMember(params),
    togglePostRemovalExternalItem: (teamId, memberAccountId, itemId) =>
      teams.togglePostRemovalExternalItem(teamId, memberAccountId, itemId),
    revokeDevice: (teamId, deviceId, last) => teams.revokeDevice(teamId, deviceId, last),
    rotateScopeKeys: (teamId, projectId) => teams.rotateScopeKeys(teamId, projectId),
    recoverTeamWithCode: (params) => teams.recoverTeamWithCode(params),
    rotateTeamRecoveryCode: (params) => teams.rotateTeamRecoveryCode(params),
    recoverEmptyProjectWithCode: (params) => teams.recoverEmptyProjectWithCode(params),
    prepareTransferAccept: (params) => teams.prepareTransferAccept(params),
    revokeTransferAccept: (teamId) => teams.revokeTransferAccept(teamId),
    executeOwnerTransfer: (params) => teams.executeOwnerTransfer(params),
    replayRestoreHistory: (teamId) => teams.replayRestoreHistory(teamId),
    createProject: (input) => teams.createProject(input),
    setProjectMemberRole: (params) => teams.setProjectMemberRole(params),
    removeProjectMember: (teamId, projectId, accountId) =>
      teams.removeProjectMember(teamId, projectId, accountId),
    rotateProjectRecoveryCode: (params) => teams.rotateProjectRecoveryCode(params),
    registerProjectRepo: (input) => teams.registerProjectRepo(input),
    inspectLocalRepoFolder: (teamId, projectId, folderPath) =>
      teams.inspectLocalRepoFolder(teamId, projectId, folderPath),
    bindLocalRepoFolder: (teamId, projectId, folderPath) =>
      teams.bindLocalRepoFolder(teamId, projectId, folderPath),
    unbindLocalRepoFolder: (teamId, projectId) => teams.unbindLocalRepoFolder(teamId, projectId),
    publishResourceVersion: (input) => teams.publishResourceVersion(input),
    activateProjectResources: (params) => teams.activateProjectResources(params),
    withdrawResourceVersion: (input) => teams.withdrawResourceVersion(input),
    resyncScope: (teamId, projectId) => teams.resyncScope(teamId, projectId),
    acceptRolledBack: (teamId, shown) => teams.acceptRolledBack(teamId, shown),
    dismissRemovedTeam: (teamId) => teams.dismissRemovedTeam(teamId),
    onChanged: (listener) => teams.onChanged(listener),
  }
}
