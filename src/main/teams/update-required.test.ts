import { expect, it } from 'vitest'
import { failureOf } from '../team-tasks/failures'
import { mapHttpError } from './failures'
import { approvedDesktop, pendingReply } from './testing-member'

const code = 'client_upgrade_required'
const update = () => Response.json({ error: code }, { status: 426 })
const failure = { ok: false, code }

it('requires both the team error and the HTTP status for reads and task writes', () => {
  const reply = { ok: false as const, status: 426, errorCode: code, fromServer: true }
  for (const map of [mapHttpError, failureOf]) {
    expect(map(reply)).toEqual(failure)
    expect(map({ ...reply, status: 503 }).code).not.toBe(code)
    expect(map({ ...reply, errorCode: 'other' }).code).not.toBe(code)
    expect(map({ ...reply, fromServer: false }).code).not.toBe(code)
  }
})

it.each(['chain/from/', 'members', 'projects'])(
  'keeps the verified team and stops asking only about that team after an update response on %s',
  async (route) => {
    const { teams, owner, teamId, requests, answerWith, createTeam } = await approvedDesktop()
    const other = await createTeam('Other')
    const before = teams.snapshot().byTeamId[teamId]!
    answerWith(async (path) => (path.includes(`/${teamId}/${route}`) ? update() : undefined))
    expect(await teams.syncTeam(owner.instanceId, teamId)).toEqual(failure)
    const after = teams.snapshot().byTeamId[teamId]!
    expect(after.summary).toMatchObject({
      updateRequired: true,
      connection: 'offline',
      myDeviceStatus: 'approved',
      lockState: { level: 'none' },
      syncedAt: before.summary.syncedAt,
    })
    expect(after.members).toEqual(before.members)
    expect(after.devices).toEqual(before.devices)
    expect(requests.some(({ path }) => path.endsWith('/security-alarms'))).toBe(false)
    requests.length = 0
    await teams.syncAllTeams()
    expect(await teams.syncTeam(owner.instanceId, teamId)).toEqual(failure)
    expect(requests.some(({ path }) => path.includes(teamId))).toBe(false)
    expect(requests.some(({ path }) => path.includes(other))).toBe(true)
    expect(teams.snapshot().byTeamId[other]?.summary.connection).toBe('online')
  },
)

it('keeps the team list readable and does not poll a list that needs an update', async () => {
  const { teams, owner, teamId, requests, answerWith } = await approvedDesktop()
  answerWith(async () => update())
  requests.length = 0
  const snapshot = await teams.syncAllTeams()
  expect(snapshot.teamLists[owner.instanceId]).toBe('update-required')
  expect(snapshot.byTeamId[teamId]?.summary).toMatchObject({
    updateRequired: true,
    myDeviceStatus: 'approved',
  })
  await teams.syncAllTeams()
  expect(requests.map(({ path }) => path)).toEqual(['/api/v1/teams'])
})

it('reports the update on writes and invite previews without trusting the server message', async () => {
  const { teams, owner, teamId, answerWith, requests } = await approvedDesktop()
  answerWith(async () => update())
  const link = 'A'.repeat(43)
  expect(await teams.previewInviteWithChain(link, owner.instanceId)).toEqual(failure)
  requests.length = 0
  expect(await teams.previewInviteWithChain(link, owner.instanceId)).toEqual(failure)
  expect(requests).toEqual([])
  expect(await teams.previewInviteWithChain('Q'.repeat(43), owner.instanceId)).toEqual(failure)
  expect(requests).toHaveLength(1)
  expect(teams.snapshot().byTeamId[teamId]?.summary.connection).toBe('online')
  expect(await teams.createInvite({ teamId })).toEqual(failure)
  expect(teams.snapshot().byTeamId[teamId]?.summary).toMatchObject({ updateRequired: true })
  requests.length = 0
  expect(await teams.createInvite({ teamId })).toEqual(failure)
  expect(requests).toEqual([])
})

it('starts again from the verified device and membership after an update', async () => {
  const { teams, start, teamId, owner, answerWith } = await approvedDesktop()
  const before = teams.snapshot().byTeamId[teamId]!
  answerWith(async () => update())
  expect(await teams.syncTeam(owner.instanceId, teamId)).toEqual(failure)
  teams.stop()
  answerWith(async () => undefined)
  const updated = start()
  try {
    const next = (await updated.syncAllTeams()).byTeamId[teamId]!
    expect(next.summary).toMatchObject({
      connection: 'online',
      myDeviceId: before.summary.myDeviceId,
      myDeviceStatus: 'approved',
    })
    expect(next.summary.updateRequired).toBeUndefined()
    expect(next.members).toEqual(before.members)
  } finally {
    updated.stop()
  }
})

it('ignores an update reply after the same account has signed in again', async () => {
  const { teams, teamId, owner, answerWith } = await approvedDesktop()
  const reply = pendingReply()
  answerWith(async () => {
    await reply.wait()
    return update()
  })
  const syncing = teams.syncTeam(owner.instanceId, teamId)
  await reply.started
  await teams.invalidateInstance(owner.storageKey)
  reply.release()
  await syncing
  expect(teams.snapshot().byTeamId[teamId]?.summary.updateRequired).toBeUndefined()
  answerWith(async () => undefined)
  expect((await teams.syncTeam(owner.instanceId, teamId)).ok).toBe(true)
})
