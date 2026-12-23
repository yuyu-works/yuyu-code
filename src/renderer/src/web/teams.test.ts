import { describe, expect, it, vi } from 'vitest'
import { WebTeamManager } from './teams'

describe('WebTeamManager', () => {
  const teamId = '11111111-1111-4111-8111-111111111111'
  const projectId = '22222222-2222-4222-8222-222222222222'
  const memberId = '33333333-3333-4333-8333-333333333333'
  const inviteId = '44444444-4444-4444-8444-444444444444'
  const deviceId = '55555555-5555-4555-8555-555555555555'

  function makeWebManager(fetchImpl: typeof fetch) {
    return new WebTeamManager({
      resolveServer: () => ({
        instanceId: 'inst-1',
        instanceName: 'Shanque Internal',
        origin: 'https://yuyu.shanque.example',
        company: true,
        accountId: '00000000-0000-4000-8000-000000000001',
        bearer: 'web-bearer',
        fetcher: fetchImpl,
      }),
      changed: () => {},
    })
  }

  it('refuses every escalate, key-generation, approval, transfer, recovery, bind, and publish call with desktop_only', async () => {
    const calls: string[] = []
    const mgr = makeWebManager(async (url) => {
      calls.push(String(url))
      return new Response('{}', { status: 200 })
    })

    expect(mgr.snapshot().isWebShrinkOnly).toBe(true)

    const attempts = await Promise.all([
      mgr.prepareRecoveryCode(3),
      mgr.createTeam({
        instanceId: 'inst-1',
        name: 'Team',
        recoveryMode: 'members-only',
        recoveryDraftToken: 'tok',
        confirmedGroups: [],
      }),
      mgr.createInvite({ teamId }),
      mgr.startOwnDeviceEnrollment(teamId),
      mgr.startSasChallenge(teamId, 'req-1'),
      mgr.lockAndRevealSas(teamId, deviceId),
      mgr.answerSafetyCode(teamId, 'req-1', true),
      mgr.approveDeviceRequest({ teamId, requestId: 'req-1', method: 'admin-sas' }),
      mgr.changeMemberRole(teamId, memberId, 'admin'),
      mgr.rotateScopeKeys(teamId),
      mgr.recoverTeamWithCode({
        teamId,
        recoveryCode: 'YTRK-XXXX',
        newRecoveryDraftToken: 'tok',
        confirmedGroups: [],
      }),
      mgr.rotateTeamRecoveryCode({ teamId, recoveryDraftToken: 'tok', confirmedGroups: [] }),
      mgr.recoverEmptyProjectWithCode({
        teamId,
        projectId,
        recoveryCode: 'YPRK-XXXX',
        newLeadAccountId: memberId,
      }),
      mgr.prepareTransferAccept({ teamId, recoveryDraftToken: 'tok', confirmedGroups: [] }),
      mgr.executeOwnerTransfer({ teamId, newOwnerAccountId: memberId }),
      mgr.createProject({ teamId, name: 'Proj', enableProjectRecovery: true }),
      mgr.setProjectMemberRole({ teamId, projectId, accountId: memberId, role: 'lead' }),
      mgr.registerProjectRepo({
        teamId,
        projectId,
        hostType: 'github',
        remoteUrl: 'https://github.com/org/repo',
      }),
      mgr.bindLocalRepoFolder(teamId, projectId, '/tmp/repo'),
      mgr.publishResourceVersion({
        teamId,
        scope: 'team',
        kind: 'skill',
        name: 'Guide',
        body: 'text',
      }),
      mgr.activateProjectResources({ teamId, projectId, entries: [] }),
      mgr.withdrawResourceVersion({
        teamId,
        scope: 'team',
        resourceId: '66666666-6666-4666-8666-666666666666',
        resourceScope: 'team',
        version: 1,
        reason: 'security',
        mode: 'security-stop',
      }),
    ])

    for (const res of attempts) {
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('desktop_only')
    }
    // Zero network requests fired for blocked desktop-only actions.
    expect(calls).toEqual([])
  })

  it('allows shrink-only server operations (suspend/remove member, remove project member, withdraw invite, revoke device)', async () => {
    const requests: Array<{ method: string; path: string; body: unknown }> = []
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (url.pathname === '/api/v1/teams') {
        return new Response(
          JSON.stringify({
            teams: [
              {
                id: teamId,
                name: 'Pay Team',
                recovery: 'members-only',
                policyVersion: 1,
                role: 'owner',
                generation: 1,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.pathname === `/api/v1/teams/${teamId}/members`) {
        return new Response(
          JSON.stringify({
            members: [
              {
                accountId: '00000000-0000-4000-8000-000000000001',
                role: 'owner',
                status: 'active',
              },
              { accountId: memberId, role: 'member', status: 'active' },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.pathname === `/api/v1/teams/${teamId}/invites` && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            invites: [
              {
                id: inviteId,
                inviterId: '00000000-0000-4000-8000-000000000001',
                accountId: memberId,
                projectId,
                expiresAt: '2026-12-25T00:00:00Z',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.pathname === `/api/v1/teams/${teamId}/devices` && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            devices: [
              {
                deviceId,
                accountId: memberId,
                kind: 1,
                signPk: 'AAAA',
                kemPk: 'BBBB',
                addedSeq: 1,
                revokedSeq: null,
                revokedAt: null,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.pathname === `/api/v1/teams/${teamId}/projects`) {
        return new Response(
          JSON.stringify({
            projects: [{ id: projectId, code: 'PRJ-01', role: 'lead' }],
          }),
          { status: 200 },
        )
      }
      if (url.pathname === `/api/v1/teams/${teamId}/projects/${projectId}/members`) {
        return new Response(
          JSON.stringify({
            members: [
              { accountId: '00000000-0000-4000-8000-000000000001', role: 'lead' },
              { accountId: memberId, role: 'member' },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const mgr = makeWebManager(fetcher as unknown as typeof fetch)
    const snap = await mgr.syncAllTeams()
    const detail = snap.byTeamId[teamId]!
    expect(detail.devices).toHaveLength(1)
    expect(detail.devices[0]!.deviceId).toBe(deviceId)
    expect(detail.invites).toHaveLength(1)
    expect(detail.invites[0]!.inviteId).toBe(inviteId)
    expect(detail.projects).toHaveLength(1)
    expect(detail.projects[0]!.myRole).toBe('lead')
    expect(detail.projects[0]!.members).toHaveLength(2)
    expect(detail.members.find((m) => m.accountId === memberId)?.deviceCount).toBe(1)

    const suspend = await mgr.removeOrSuspendMember({
      teamId,
      accountId: memberId,
      action: 'suspend',
    })
    expect(suspend.ok).toBe(true)

    const delProjMember = await mgr.removeProjectMember(teamId, projectId, memberId)
    expect(delProjMember.ok).toBe(true)

    const delInvite = await mgr.revokeInvite(teamId, inviteId)
    expect(delInvite.ok).toBe(true)

    const revDev = await mgr.revokeDevice(teamId, deviceId)
    expect(revDev.ok).toBe(true)

    expect(
      requests.some((r) => r.method === 'PATCH' && r.path.endsWith(`/members/${memberId}`)),
    ).toBe(true)
    expect(
      requests.some(
        (r) =>
          r.method === 'DELETE' && r.path.endsWith(`/projects/${projectId}/members/${memberId}`),
      ),
    ).toBe(true)
    expect(
      requests.some((r) => r.method === 'DELETE' && r.path.endsWith(`/invites/${inviteId}`)),
    ).toBe(true)
    expect(
      requests.some((r) => r.method === 'DELETE' && r.path.endsWith(`/devices/${deviceId}`)),
    ).toBe(true)
  })

  it.each([
    ['owner_device', 'owner_device'],
    ['forbidden', 'unauthorized'],
    ['reauth_required', 'unauthorized'],
  ])('answers a revocation refused with %s with %s', async (error, code) => {
    const mgr = makeWebManager(async () => new Response(JSON.stringify({ error }), { status: 403 }))
    expect(await mgr.revokeDevice(teamId, deviceId)).toEqual({ ok: false, code })
  })

  it('revokes the last device of an account only once the user has said so', async () => {
    const mgr = makeWebManager(async (_url, init) => {
      const said = new Headers(init?.headers).get('yuyu-confirm')
      return said === 'last_device'
        ? new Response('{}')
        : new Response(JSON.stringify({ error: 'last_device' }), { status: 409 })
    })
    expect(await mgr.revokeDevice(teamId, deviceId)).toEqual({ ok: false, code: 'last_device' })
    expect((await mgr.revokeDevice(teamId, deviceId, true)).ok).toBe(true)
  })

  describe('while an answer does not come', () => {
    const answers: Record<string, unknown> = {
      '/teams': { teams: [{ id: teamId, name: 'Pay Team', role: 'owner' }] },
      [`/teams/${teamId}/members`]: { members: [{ accountId: memberId, role: 'member' }] },
      [`/teams/${teamId}/projects`]: { projects: [{ id: projectId, code: 'PRJ-01' }] },
      [`/teams/${teamId}/projects/${projectId}/members`]: {
        members: [{ accountId: memberId, role: 'lead' }],
      },
    }
    const page = (status: number) => new Response('<html></html>', { status })
    let answer: (path: string) => Response | null

    async function readOnce() {
      answer = () => null
      const mgr = makeWebManager((async (url: string) => {
        const path = new URL(url).pathname.slice('/api/v1'.length)
        return answer(path) ?? new Response(JSON.stringify(answers[path] ?? {}))
      }) as typeof fetch)
      await mgr.syncAll()
      return mgr
    }
    const shown = (mgr: WebTeamManager) => {
      const { summary, members, projects } = mgr.snapshot().byTeamId[teamId]!
      return {
        connection: summary.connection,
        members: members.length,
        projects: projects.map((p) => p.members.length),
      }
    }

    it.each([
      ['no connection', () => Response.error()],
      ['a server that is down', () => page(503)],
      ['a gateway that finds nothing', () => page(404)],
      ['a gateway that lets nobody in', () => page(403)],
    ] as const)('keeps the lists read before: %s', async (_name, broken) => {
      const mgr = await readOnce()
      expect(shown(mgr)).toEqual({ connection: 'online', members: 1, projects: [1] })
      answer = (path) => (path === '/teams' ? null : broken())
      await mgr.syncAll()
      expect(shown(mgr)).toEqual({ connection: 'offline', members: 1, projects: [1] })
    })

    it('keeps the people of a project whose list does not come', async () => {
      const mgr = await readOnce()
      answer = (path) => (path.endsWith(`${projectId}/members`) ? page(503) : null)
      await mgr.syncAll()
      expect(shown(mgr)).toEqual({ connection: 'partial', members: 1, projects: [1] })
    })

    it('keeps a team when the list of teams does not come, and says that it did not', async () => {
      const mgr = await readOnce()
      expect(mgr.snapshot().teamLists).toEqual({ 'inst-1': 'read' })
      answer = () => page(404)
      await mgr.syncAll()
      expect(shown(mgr)).toEqual({ connection: 'offline', members: 1, projects: [1] })
      expect(mgr.snapshot().teamLists).toEqual({ 'inst-1': 'failed' })
    })
  })
})
