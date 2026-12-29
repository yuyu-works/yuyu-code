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
