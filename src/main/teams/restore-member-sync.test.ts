import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { generateUuidV4 } from '@shared/teams'
import { restoreMember } from './restore-member'
import { teamDirPath } from './storage'
import { approvedDesktop, pendingReply } from './testing-member'

async function suspendedMember() {
  const desk = await approvedDesktop()
  const { teams, owner, members, teamId, instances, dir } = desk
  const { accountId: myAccountId, instanceId, storageKey } = owner
  const accountId = generateUuidV4()
  const member = { accountId, role: 'member' as const, status: 'suspended' }
  members.push(member)
  const refresh = () => teams.act(teamId, () => teams.syncTeam(instanceId, teamId))
  await refresh()
  const visible = () =>
    teams.snapshot().byTeamId[teamId]?.members.find((m) => m.accountId === accountId)
  expect(visible()?.status).toBe('suspended')
  const input = { teamId, instanceId, myAccountId, accountId }
  const restore = () => teams.act(teamId, () => restoreMember(teams, instances, input))
  const reply = () => {
    if (member.status !== 'suspended') {
      return Response.json({ error: 'team_conflict' }, { status: 409 })
    }
    member.status = 'active'
    return Response.json({ ...member, accountStatus: 'active', generation: 3 })
  }
  const folder = teamDirPath(dir, storageKey, myAccountId, teamId)
  return { ...desk, member, refresh, restore, reply, folder, visible }
}

const pending = { ok: true, data: { refreshPending: true } }

describe('restoring membership and refreshing the team', () => {
  it.each(['PATCH', 'chain', 'members'])('changes accounts during %s', async (stage) => {
    const desk = await suspendedMember()
    const { accounts, changes, requests, owner, teams, teamId, folder } = desk
    const gate = pendingReply()
    desk.answerWith(async (path, init) => {
      if (init?.method === 'PATCH') {
        const response = desk.reply()
        if (stage === 'PATCH') await gate.wait()
        return response
      }
      if (stage === 'chain' && path.includes('/chain/from/')) {
        await gate.wait()
        throw new TypeError('Offline')
      }
      if (stage === 'members' && path.endsWith('/members')) await gate.wait()
    })
    const restoring = desk.restore()
    await gate.started
    const readCache = () => readFileSync(join(folder, 'secrets.enc.json'), 'utf8')
    const before = readCache()
    try {
      // The account change has already cleared the old team when its delayed response arrives.
      accounts.length = 0
      await teams.syncAllTeams()
      expect(teams.snapshot().byTeamId[teamId]).toBeUndefined()
      changes.length = 0
      requests.length = 0
      accounts.push({ ...owner, accountId: generateUuidV4() })
    } finally {
      gate.release()
    }
    expect.soft(await restoring).toEqual(pending)
    expect.soft(requests.some((r) => r.accountId !== owner.accountId)).toBe(false)
    expect.soft(changes.some((s) => s.byTeamId[teamId])).toBe(false)
    expect.soft(teams.snapshot().byTeamId[teamId]).toBeUndefined()
    expect(readCache() === before).toBe(true)
  })

  it('reports a confirmed restoration even if only the member list could not be read', async () => {
    const desk = await suspendedMember()
    let patches = 0
    desk.answerWith(async (path, init) => {
      if (init?.method === 'PATCH') {
        patches++
        return desk.reply()
      }
      if (path.endsWith('/members')) throw new TypeError('Offline')
    })
    // The rest of sync succeeds, but a cached row cannot confirm the new status.
    expect(await desk.restore()).toEqual(pending)
    expect(desk.member.status).toBe('active')
    await desk.restore()
    expect(patches).toBe(1)
    desk.answerWith(async () => {})
    await desk.refresh()
    expect(desk.visible()?.status).toBe('waiting-key')
  })

  it('does not repeat a confirmed restoration while the old member list is still shown', async () => {
    const desk = await suspendedMember()
    const state = join(desk.folder, 'state.json')
    const saved = readFileSync(state)
    const gate = pendingReply()
    let patches = 0
    desk.answerWith(async (_path, init) => {
      if (init?.method !== 'PATCH') return
      patches++
      if (patches === 1) await gate.wait()
      return desk.reply()
    })
    const first = desk.restore()
    await gate.started
    // An unreadable file leaves the previous online snapshot in memory. A second click can
    // already be in the team's queue before the first attempt learns that the refresh failed.
    const second = desk.restore()
    writeFileSync(state, JSON.stringify({ version: 2 }))
    gate.release()
    try {
      const [result] = await Promise.all([first, second])
      expect.soft(result).toEqual(pending)
      expect.soft(patches).toBe(1)
    } finally {
      writeFileSync(state, saved)
    }

    await desk.refresh()
    expect(desk.visible()).toMatchObject({ status: 'waiting-key', role: 'member', projectIds: [] })
    // A later, separate suspension is eligible for a new confirmation.
    desk.member.status = 'suspended'
    await desk.refresh()
    expect(await desk.restore()).toEqual({ ok: true, data: undefined })
    expect(patches).toBe(2)
  })
})
