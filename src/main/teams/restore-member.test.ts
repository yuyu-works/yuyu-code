import { describe, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot } from '@shared/teams'
import type { InstanceFetch, InstanceManager } from '../instances'
import type { TeamAccount, TeamManager, TeamTransportContext } from './manager'
import { restoreMember } from './restore-member'
import { TeamSyncs } from './sync-scope'

const teamId = '11111111-1111-4111-8111-111111111111'
const myAccountId = '22222222-2222-4222-8222-222222222222'
const accountId = '33333333-3333-4333-8333-333333333333'
const instanceId = '44444444-4444-4444-8444-444444444444'
const origin = 'https://team.example'
const input = { teamId, instanceId, myAccountId, accountId }
const restored = { accountId, status: 'active', role: 'member' }

function setup() {
  const detail = {
    summary: {
      teamId,
      instanceId,
      instanceOrigin: origin,
      myAccountId,
      myRole: 'admin',
      myDeviceStatus: 'approved',
      connection: 'online',
      membersCurrent: true,
      lockState: { level: 'none' },
    },
    members: [{ accountId, role: 'member', status: 'suspended' }],
  } as TeamDetailSnapshot
  const teams = {
    snapshot: () => ({
      activeTeamId: teamId,
      keyringAvailable: true,
      isWebShrinkOnly: false,
      teamLists: {},
      teams: [detail.summary],
      byTeamId: { [teamId]: detail },
    }),
    captureSync: (owner: TeamAccount) => new TeamSyncs(() => [account]).capture(owner),
    noteRestorePending: vi.fn(),
    syncTeam: vi.fn<TeamManager['syncTeam']>().mockResolvedValue({
      ok: true,
      data: { ...detail, members: [{ ...detail.members[0]!, status: 'waiting-key' }] },
    }),
  } satisfies Pick<TeamManager, 'snapshot' | 'syncTeam' | 'captureSync' | 'noteRestorePending'>
  const account: TeamAccount = {
    instanceId,
    origin,
    accountId: myAccountId,
    name: 'Company',
    storageKey: 'a'.repeat(32),
    mode: 'self-hosted',
    access: 'open',
  }
  const fetcher = vi.fn<InstanceFetch>().mockResolvedValue(Response.json(restored))
  const ctx: TeamTransportContext = {
    ...account,
    instanceUuid: instanceId,
    accountName: 'Sam',
    instanceAdmin: false,
    egress: 'internal',
    recovery: 'members-only',
    bearer: 'test',
    fetcher,
  }
  const instances = {
    teamAccounts: () => [account],
    resolveTeamTransport: vi.fn<InstanceManager['resolveTeamTransport']>().mockResolvedValue(ctx),
  } satisfies Pick<InstanceManager, 'teamAccounts' | 'resolveTeamTransport'>
  return { teams, instances, fetcher, detail, account, ctx }
}

describe('restoring a suspended team member', () => {
  it('requests only active status and reads the team again once', async () => {
    const { teams, instances, fetcher } = setup()
    expect((await restoreMember(teams, instances, input)).ok).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe(`${origin}/api/v1/teams/${teamId}/members/${accountId}`)
    expect(init?.method).toBe('PATCH')
    expect(JSON.parse(String(init?.body))).toEqual({ status: 'active' })
    expect(teams.syncTeam).toHaveBeenCalledExactlyOnceWith(
      instanceId,
      teamId,
      undefined,
      undefined,
      expect.objectContaining({
        account: expect.objectContaining({ instanceId, accountId: myAccountId }),
      }),
    )
  })

  it('reports a pending key rotation without retrying the request', async () => {
    const { teams, instances, fetcher } = setup()
    fetcher.mockResolvedValueOnce(Response.json({ error: 'rekey_pending' }, { status: 409 }))
    expect(await restoreMember(teams, instances, input)).toMatchObject({
      ok: false,
      code: 'rekey_pending',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([{ accountId: myAccountId }, { status: 'suspended' }, { role: 'admin' }])(
    'rejects a mismatched success response %j',
    async (change) => {
      const { teams, instances, fetcher } = setup()
      fetcher.mockResolvedValueOnce(Response.json({ ...restored, ...change }))
      expect((await restoreMember(teams, instances, input)).ok).toBe(false)
      expect(teams.syncTeam).not.toHaveBeenCalled()
    },
  )

  it('leaves the member alone when the request times out', async () => {
    const { teams, instances, fetcher, detail } = setup()
    fetcher.mockRejectedValueOnce(new Error('Timed out'))
    const result = await restoreMember(teams, instances, input)
    expect(result).toMatchObject({ ok: false, code: 'network' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(detail.members[0]?.status).toBe('suspended')
    expect(teams.syncTeam).not.toHaveBeenCalled()
  })

  it.each(['away', 'no transport'])('reports a network failure when %s', async (reason) => {
    const { teams, instances, fetcher, account } = setup()
    if (reason === 'away') account.access = 'away'
    else instances.resolveTeamTransport.mockResolvedValueOnce(null)
    const result = await restoreMember(teams, instances, input)
    expect(result).toMatchObject({ ok: false, code: 'network' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    { connection: 'partial' },
    { membersCurrent: false },
    { lockState: { level: 'locked' } },
    { myDeviceStatus: 'pending-enroll' },
    { restoreReplayMode: true },
    { rekeyPending: true },
    { deviceNotAllowed: true },
    { missingInRestore: true },
    { instanceOrigin: 'https://other.example' },
  ])('refuses to restore with team state %j', async (change) => {
    const { teams, instances, fetcher, detail } = setup()
    Object.assign(detail.summary, change)
    expect((await restoreMember(teams, instances, input)).ok).toBe(false)
    expect(instances.resolveTeamTransport).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    { myRole: 'owner', role: 'member', status: 'active' },
    { myRole: 'owner', role: 'member', status: 'removed' },
    { myRole: 'member', role: 'member', status: 'suspended' },
    { myRole: 'admin', role: 'admin', status: 'suspended' },
    { myRole: 'admin', role: 'owner', status: 'suspended' },
  ] as const)(
    'prevents a $myRole from restoring a $status $role',
    async ({ myRole, ...target }) => {
      const { teams, instances, fetcher, detail } = setup()
      detail.summary.myRole = myRole
      Object.assign(detail.members[0]!, target)
      expect((await restoreMember(teams, instances, input)).ok).toBe(false)
      expect(fetcher).not.toHaveBeenCalled()
    },
  )

  it.each([{ myAccountId: accountId }, { instanceId: 'official' }])(
    'rejects another membership scope %j',
    async (other) => {
      const { teams, instances, fetcher } = setup()
      expect((await restoreMember(teams, instances, { ...input, ...other })).ok).toBe(false)
      expect(fetcher).not.toHaveBeenCalled()
    },
  )

  it('rechecks the current account after waiting for credentials', async () => {
    const { teams, instances, fetcher, account, ctx } = setup()
    instances.resolveTeamTransport.mockImplementationOnce(async () => {
      account.accountId = accountId
      return ctx
    })
    expect((await restoreMember(teams, instances, input)).ok).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects credentials for another server', async () => {
    const { teams, instances, fetcher, ctx } = setup()
    ctx.origin = 'https://other.example'
    expect((await restoreMember(teams, instances, input)).ok).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
