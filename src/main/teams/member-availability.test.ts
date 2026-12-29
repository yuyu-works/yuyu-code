import { expect, it } from 'vitest'
import { canRestoreMember, generateUuidV4 } from '@shared/teams'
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
