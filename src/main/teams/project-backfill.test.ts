import { bytesToHex, randomBytes } from '@noble/hashes/utils.js'
import { expect, it } from 'vitest'
import { initial, withRole } from '@shared/team-crypto/chain'
import { deviceID, generateDevice } from '@shared/team-crypto/suite'
import { bytesToUuid, generateUuidV4, toBase64, uuidToBytes } from '@shared/teams'
import { TeamHttpClient } from './http'
import { backfillProjectKeys } from './project-backfill'
import { emptyTeamSecrets } from './storage'

const limited = () => Response.json({ error: 'rate_limited', retryAfter: 90 }, { status: 429 })
const paused = () => Response.json({ error: 'restore_replay_mode' }, { status: 409 })

function handoff(count = 2, epochs = 1) {
  const teamId = generateUuidV4()
  const team = initial({ instance: randomBytes(16), team: uuidToBytes(teamId) }, 1)
  const hash = randomBytes(32)
  team.head = [1, hash]
  const members = [generateUuidV4(), generateUuidV4()].map((accountId) => ({
    accountId,
    role: 'member' as const,
    status: 'active',
  }))
  function enroll(added: number) {
    const device = generateDevice()
    const account = bytesToHex(uuidToBytes(members[added]!.accountId))
    team.members.set(account, withRole(team, undefined, 2, 0))
    team.devices.set(bytesToHex(deviceID(device)), {
      ...device,
      account,
      added,
      kind: 1,
      revoked: false,
    })
    return { account, id: deviceID(device) }
  }
  const { account, id } = enroll(0)
  const recipient = bytesToHex(enroll(1).id)
  const secrets = emptyTeamSecrets()
  const scopes = Array.from({ length: count }, () => {
    const projectId = generateUuidV4()
    const state = initial(
      { instance: team.instance, team: team.team, project: uuidToBytes(projectId) },
      1,
    )
    state.head = [1, hash]
    state.teamHead = [0, hash]
    state.members = new Map(team.members)
    state.epoch = epochs
    const heldEpochs = new Set(Array.from({ length: epochs }, (_, i) => i + 1))
    const keys = Object.fromEntries([...heldEpochs].map((e) => [e, toBase64(randomBytes(32))]))
    ;(secrets.projectBackfills ??= {})[projectId] = {
      through: 1,
      pending: { [recipient]: [[1, epochs]] },
    }
    return { projectId, state, projectStates: new Map([[0, state]]), heldEpochs, keys }
  })
  const writes: Array<{ project: number; batch: number[] }> = []
  const requests: string[] = []
  const replies: {
    onRequest?: (path: string, project: number, batch: number[]) => Response | undefined
  } = {}
  const http = new TeamHttpClient('https://test.invalid', 'test', async (url, init) => {
    const path = new URL(url).pathname
    requests.push(path)
    const project = scopes.findIndex((s) => path.includes(s.projectId))
    const batch: number[] = init?.body
      ? JSON.parse(String(init.body)).envelopes.map((e: { epoch: number }) => e.epoch)
      : []
    if (batch.length) writes.push({ project, batch })
    const reply = replies.onRequest?.(path, project, batch)
    if (reply) return reply
    if (path.endsWith('/teams')) return Response.json({ teams: [{ id: teamId }] })
    if (path.endsWith('/members')) return Response.json({ members })
    if (path.endsWith('/rekey')) return Response.json({ tasks: [] })
    if (path.includes('/chain/from/'))
      return Response.json({ head: { seq: 1, hash: toBase64(hash) }, commits: [] })
    return Response.json({ stored: batch.length })
  })
  let saved = structuredClone(secrets)
  const input = {
    now: Date.now,
    teamId,
    team,
    commits: [],
    sender: bytesToUuid(id),
    account,
    members,
    http,
    secrets,
    scopes,
    async save() {
      saved = structuredClone(input.secrets)
    },
  }
  return {
    input,
    recipient,
    requests,
    writes,
    replies,
    restart() {
      input.secrets = structuredClone(saved)
    },
  }
}

it.each(['project read', 'project task', 'project pause', 'project write', 'invalid count'])(
  'keeps handing off other projects after a failed %s',
  async (reason) => {
    const { input, recipient, writes, replies, restart } = handoff()
    const first = input.scopes[0]!.projectId
    replies.onRequest = (path, project, batch) => {
      if (reason === 'project task' && path.endsWith('/rekey'))
        return Response.json({ tasks: [{ projectId: first }] })
      if (project !== 0) return
      if (!batch.length) return reason === 'project read' ? limited() : undefined
      if (reason === 'invalid count') return Response.json({})
      return reason === 'project pause' ? paused() : limited()
    }
    await backfillProjectKeys(input)
    expect(writes.at(-1)).toEqual({ project: 1, batch: [1] })
    restart()
    expect(input.secrets.projectBackfills![first]!.pending[recipient]).toEqual([[1, 1]])
    expect(input.secrets.projectBackfills![input.scopes[1]!.projectId]!.pending).toEqual({})
  },
)

it.each(['members', 'rekey', 'team chain', 'team task', 'sign-in', 'team pause'])(
  'stops all handoffs on a shared failure: %s',
  async (reason) => {
    const { input, writes, replies } = handoff()
    replies.onRequest = (path, project, batch) => {
      if (path.endsWith('/' + reason)) return limited()
      if (reason === 'team chain' && project < 0 && path.includes('/chain/')) return limited()
      if (reason === 'team task' && path.endsWith('/rekey')) return Response.json({ tasks: [{}] })
      if (reason === 'sign-in' && project === 0)
        return Response.json({ error: 'unauthorized' }, { status: 401 })
      if (reason === 'team pause' && batch.length) return paused()
      if (reason === 'team pause' && path.endsWith('/teams'))
        return Response.json({ teams: [{ id: input.teamId, restoreReplayMode: true }] })
    }
    await backfillProjectKeys(input)
    expect(writes.map((w) => w.project)).toEqual(reason === 'team pause' ? [0] : [])
  },
)

const full = () => Response.json({ error: 'team_conflict' }, { status: 409 })

it('parks a full slot across restarts, then checks it once per confirmed departure', async () => {
  const { input, recipient, writes, replies, restart } = handoff(1)
  replies.onRequest = (_, __, batch) => (batch.length ? full() : undefined)
  const project = input.scopes[0]!.projectId
  for (let i = 0; i < 5; i++) {
    await backfillProjectKeys(input)
    restart()
  }
  expect(writes).toHaveLength(3)
  expect(input.secrets.projectBackfills![project]!.pending[recipient]).toEqual([[1, 1]])
  await backfillProjectKeys({ ...input, departing: true })
  restart()
  await backfillProjectKeys(input)
  expect(writes).toHaveLength(4)
  expect(input.secrets.projectBackfills![project]!.pending[recipient]).toEqual([[1, 1]])
  replies.onRequest = undefined
  await backfillProjectKeys({ ...input, departing: true })
  restart()
  expect(writes).toHaveLength(5)
  expect(input.secrets.projectBackfills![project]!.pending).toEqual({})
})

it('resumes batches after isolating one full epoch and leaves other projects eligible', async () => {
  const { input, recipient, writes, replies, requests } = handoff(2, 16)
  replies.onRequest = (_, project, batch) =>
    project === 0 && batch.includes(16) ? full() : undefined
  await backfillProjectKeys(input)
  expect(requests.length).toBeLessThanOrEqual(40)
  expect(writes.filter((w) => w.project === 0).map((w) => w.batch.length)).toEqual([
    16, 8, 4, 2, 1, 15,
  ])
  expect(writes[1]?.project).toBe(1)
  expect(input.secrets.projectBackfills![input.scopes[0]!.projectId]!.pending[recipient]).toEqual([
    [16, 16],
  ])
})

it('rotates through projects on restart and remembers splits larger than one round', async () => {
  const { input, writes, replies, requests, restart } = handoff(10, 129)
  replies.onRequest = (_, project, batch) => (project === 0 && batch.length ? full() : undefined)
  for (let i = 0; i < 3; i++) {
    requests.length = 0
    await backfillProjectKeys(input)
    expect(requests.length).toBeLessThanOrEqual(40)
    restart()
  }
  expect(writes.slice(0, 10).map((w) => w.project)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  expect(writes.some((w) => w.project === 0 && w.batch.length === 1)).toBe(true)
})

it('returns pending epochs and schedules a retry per project even when only the upload failed', async () => {
  const { input, recipient, writes, replies, restart } = handoff(2)
  let now = 1_000
  input.now = () => now
  replies.onRequest = (_, i, batch) =>
    batch.length ? (i === 0 ? limited() : Response.error()) : undefined
  const [first, second] = input.scopes.map((s) => s.projectId)
  const result = await backfillProjectKeys(input)
  expect(result.projects[first!]).toMatchObject({
    retryAt: 91_000,
    pending: { [recipient]: [[1, 1]] },
  })
  expect(result.projects[second!]?.retryAt).toBeGreaterThan(now)
  expect(result.retryAt).toBe(result.projects[second!]?.retryAt)
  restart()
  now = result.retryAt!
  replies.onRequest = undefined
  writes.length = 0
  const next = await backfillProjectKeys(input)
  expect(writes.map((w) => w.project)).toEqual([1])
  expect(next.retryAt).toBe(91_000)
  expect(next.projects[second!]).toBeUndefined()
  restart()
  now = 91_000
  const done = await backfillProjectKeys(input)
  expect(writes.map((w) => w.project)).toEqual([1, 0])
  expect(done.projects).toEqual({})
  expect(done.retryAt).toBeUndefined()
})

it('shares a single team budget between passes, with an explicit next round for a departure', async () => {
  const { input, recipient, requests, replies, writes } = handoff(10)
  const budget = { left: 10 }
  await backfillProjectKeys({ ...input, budget })
  await backfillProjectKeys({ ...input, budget })
  expect(requests.length).toBe(10)
  for (const { projectId } of input.scopes) {
    const progress = input.secrets.projectBackfills![projectId]!
    progress.pending = { [recipient]: [[1, 1]] }
    progress.full = { [recipient]: { 1: 3 } }
    delete progress.retryAt
  }
  replies.onRequest = (_, __, batch) => (batch.length ? full() : undefined)
  requests.length = writes.length = 0
  const round = await backfillProjectKeys({ ...input, departing: true })
  expect(requests.length).toBe(40)
  expect(round.retryAt).toBeUndefined()
  expect(round.nextRound).toBeDefined()
  requests.length = 0
  const last = await round.nextRound!()
  expect(requests.length).toBe(10)
  expect(last.nextRound).toBeUndefined()
  expect(new Set(writes.map((w) => w.project)).size).toBe(10)
  expect(writes.length).toBe(10)
})

it('primes retries for a project whose recipient is temporarily unavailable', async () => {
  const { input, writes, restart } = handoff(1)
  input.members[1]!.status = 'suspended'
  const skipped = await backfillProjectKeys(input)
  expect(skipped.retryAt).toBeGreaterThan(input.now())
  expect(writes).toEqual([])
  restart()
  input.members[1]!.status = 'active'
  input.now = () => skipped.retryAt!
  const delivered = await backfillProjectKeys(input)
  expect(writes).toHaveLength(1)
  expect(delivered.retryAt).toBeUndefined()
})
