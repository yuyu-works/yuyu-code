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

it.each([false, true])('drops an earlier login response (late: %s)', async (late) => {
  const { teams, owner, accounts, teamId, answerWith } = await approvedDesktop()
  const reply = pendingReply()
  answerWith(async (path) => {
    if (!path.endsWith('/members')) return
    if (late) await reply.wait()
    return update()
  })
  const reading = teams.syncTeam(owner.instanceId, teamId)
  if (late) await reply.started
  else expect(await reading).toEqual(failure)
  accounts.length = 0
  teams.accountsChanged()
  accounts.push(owner)
  answerWith(async () => undefined)
  reply.release()
  await reading
  const next = await teams.syncAllTeams()
  expect(next.byTeamId[teamId]?.summary.connection).toBe('online')
  expect(next.byTeamId[teamId]?.summary.updateRequired).toBeUndefined()
})

it('sends a creation once across windows and keeps the pending request for the next launch', async () => {
  const { teams, owner, start, requests, answerWith, teamId } = await approvedDesktop()
  const prep = await teams.prepareRecoveryCode(3)
  if (!prep.ok) throw new Error(prep.code)
  const input = {
    instanceId: owner.instanceId,
    name: 'Another',
    recoveryMode: 'members-only' as const,
    recoveryDraftToken: prep.data.draftToken,
    confirmedGroups: prep.data.verifyGroups.map(({ index, expected }) => ({
      index,
      value: expected,
    })),
  }
  const sent: string[] = []
  answerWith(async (path, init) => {
    if (path !== '/api/v1/teams' || init?.method !== 'POST') return
    sent.push(String(init.body))
    if (sent.length === 1) return update()
  })
  expect(await Promise.all([teams.createTeam(input), teams.createTeam(input)])).toEqual([
    failure,
    failure,
  ])
  expect(sent).toHaveLength(1)
  expect(teams.snapshot()).toMatchObject({ creationUpdates: [owner.instanceId] })
  requests.length = 0
  expect((await teams.syncTeam(owner.instanceId, teamId)).ok).toBe(true)
  expect(requests.some(({ path }) => path.endsWith('/members'))).toBe(true)
  teams.stop()
  const next = start()
  try {
    expect(next.snapshot()).not.toHaveProperty('creationUpdates')
    expect((await next.createTeam(input)).ok).toBe(true)
    expect(sent).toEqual([sent[0], sent[0]])
  } finally {
    next.stop()
  }
})

it('keeps the result of concurrent history checks alongside the update notice', async () => {
  const { teams, owner, teamId, answerWith, requests } = await approvedDesktop()
  answerWith(async (path) => {
    if (path === '/api/v1/teams') return update()
    if (path.includes('/chain/from/')) {
      return Response.json({ commits: [], head: { seq: 0, hash: 'AAAA' }, hasMore: false })
    }
  })
  expect(await teams.syncTeam(owner.instanceId, teamId)).toEqual(failure)
  const { summary } = teams.snapshot().byTeamId[teamId]!
  expect(summary.updateRequired).toBe(true)
  expect(summary.lockState.level).toBe('alarm')
  expect(requests.filter(({ path }) => path.endsWith('/security-alarms'))).toHaveLength(1)
})

it('honors an update on the restore probe without polling it again', async () => {
  const { teams, owner, teamId, answerWith } = await approvedDesktop()
  let attempts = 0
  answerWith(async (path, init) => {
    if (path === '/api/v1/teams') {
      if (init?.method === 'POST') attempts++
      return init?.method === 'POST' ? update() : Response.json({ teams: [] })
    }
    return Response.json({ error: 'not_found' }, { status: 404 })
  })
  expect(await teams.syncTeam(owner.instanceId, teamId)).toEqual(failure)
  expect(teams.snapshot().byTeamId[teamId]?.summary.updateRequired).toBe(true)
  await teams.syncAllTeams()
  expect(attempts).toBe(1)
})

it('keeps the local team when rechecking its status needs an update', async () => {
  const { teams, teamId, answerWith } = await approvedDesktop()
  answerWith(async (path, init) => {
    if (path === '/api/v1/teams') {
      return init?.method === 'POST'
        ? Response.json({ error: 'invalid_request' }, { status: 400 })
        : Response.json({ teams: [] })
    }
    return Response.json({ error: 'not_found' }, { status: 404 })
  })
  const missing = (await teams.syncAllTeams()).byTeamId[teamId]!
  expect(missing.summary.lockState.reasonCode).toBe('team_missing')
  answerWith(async () => update())
  expect(await teams.dismissRemovedTeam(teamId)).toEqual(failure)
  expect(teams.snapshot().byTeamId[teamId]?.summary.myDeviceId).toBe(missing.summary.myDeviceId)
})

it('keeps ordinary team requests in order through a throttle, a gateway and an outage', async () => {
  const { teams, owner, teamId, requests, answerWith } = await approvedDesktop()
  async function read() {
    requests.length = 0
    await teams.syncTeam(owner.instanceId, teamId)
    const summary = teams.snapshot().byTeamId[teamId]!.summary
    expect(summary.updateRequired).toBeUndefined()
    expect(summary.myDeviceStatus).toBe('approved')
    return requests.map(({ path }) => path)
  }
  const normal = await read()
  expect(normal.slice(0, 2)).toEqual(['/api/v1/teams', `/api/v1/teams/${teamId}/chain/from/1`])
  let limited = true
  answerWith(async (path) => {
    if (limited && path.includes('/chain/from/')) {
      limited = false
      return Response.json({ error: 'rate_limited', retryAfter: 1 }, { status: 429 })
    }
  })
  expect(await read()).toEqual([normal[0], normal[1], ...normal.slice(1)])
  for (const reply of [
    new Response('Gateway', { status: 426 }),
    Response.json({ error: 'other' }, { status: 426 }),
    Response.json({ error: code }, { status: 503 }),
  ]) {
    answerWith(async (path) => (path.includes('/chain/from/') ? reply : undefined))
    expect(await read()).toEqual(normal.slice(0, 2))
  }
  answerWith(async () => {
    throw new Error('Disconnected')
  })
  expect(await read()).toEqual(normal.slice(0, 2))
  expect(teams.snapshot().byTeamId[teamId]?.summary.connection).toBe('offline')
  answerWith(async () => undefined)
  expect(await read()).toEqual(normal)
})
