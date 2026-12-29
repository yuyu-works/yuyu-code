import { expect, it } from 'vitest'
import { canRestoreMember, generateUuidV4 } from '@shared/teams'
import { restoreMember } from './restore-member'
import { approvedDesktop } from './testing-member'

it('only offers restoration for a member read from the server on this pass', async () => {
  const { teams, members, teamId, owner, answerWith } = await approvedDesktop()
  const accountId = generateUuidV4()
  members.push({ accountId, role: 'member', status: 'suspended' })
  const allowed = async () => {
    await teams.act(teamId, () => teams.syncTeam(owner.instanceId, teamId))
    const detail = teams.snapshot().byTeamId[teamId]!
    const member = detail.members.find((m) => m.accountId === accountId)!
    expect(member.status).toBe('suspended')
    return canRestoreMember(detail.summary, member)
  }
  expect(await allowed()).toBe(true)
  answerWith(async (path) => {
    if (path.endsWith('/members')) throw new Error('Unavailable')
  })
  expect(await allowed()).toBe(false)
  answerWith(async () => {
    throw new Error('Offline')
  })
  expect(await allowed()).toBe(false)
  answerWith(async () => {})
  expect(await allowed()).toBe(true)
})

it('keeps the company account status and never sends a restore for a disabled member', async () => {
  const { teams, members, teamId, owner, instances, answerWith } = await approvedDesktop()
  const { instanceId, accountId: myAccountId } = owner
  const accountId = generateUuidV4()
  const member = {
    accountId,
    role: 'member',
    status: 'suspended',
    accountStatus: 'disabled',
  } as const
  members.push(member)
  const sync = await teams.act(teamId, () => teams.syncTeam(instanceId, teamId))
  expect(sync.ok).toBe(true)
  const detail = teams.snapshot().byTeamId[teamId]!
  const shown = detail.members.find((m) => m.accountId === accountId)!
  expect.soft(shown).toMatchObject(member)
  expect.soft(canRestoreMember(detail.summary, shown)).toBe(false)

  const patches: string[] = []
  answerWith(async (path, init) => {
    if (init?.method === 'PATCH') patches.push(path)
  })
  const input = { teamId, instanceId, myAccountId, accountId }
  const result = await teams.act(teamId, () => restoreMember(teams, instances, input))
  expect(result.ok).toBe(false)
  expect(patches).toEqual([])
})
