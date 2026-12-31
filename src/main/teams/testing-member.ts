import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { expect, onTestFinished } from 'vitest'
import { encode, fields } from '@shared/team-crypto/cbor'
import { digest, message, scopeValues } from '@shared/team-crypto/suite'
import {
  fromBase64,
  generateUuidV4,
  toBase64,
  uuidToBytes,
  type TeamsSnapshot,
} from '@shared/teams'
import { instanceStorageKey } from '../instances/storage'
import type { WireCommitRecord, WireMemberRecord, WireSignedCommit } from './http'
import { TeamManager, type TeamAccount, type TeamTransportContext } from './manager'

type Responder = (path: string, init?: RequestInit) => Promise<Response | void>

/** The manager creates the team, verifies the server's receipt and saves its own approved device. */
export async function approvedDesktop() {
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-team-sync-'))
  const origin = 'https://team.example'
  const instanceId = generateUuidV4()
  const accountId = generateUuidV4()
  const storageKey = instanceStorageKey(origin, instanceId)
  const owner: TeamAccount = {
    instanceId,
    storageKey,
    origin,
    accountId,
    name: 'Company',
    mode: 'self-hosted',
    access: 'open',
  }
  const accounts = [owner]
  const changes: TeamsSnapshot[] = []
  const members: WireMemberRecord[] = [{ accountId, role: 'owner', status: 'active' }]
  const receiptSeed = randomBytes(32)
  const receiptPk = toBase64(ed25519.getPublicKey(receiptSeed))
  const records = new Map<string, { name: string; commit: WireCommitRecord }>()
  let intercept: Responder | undefined
  const requests: { accountId: string; path: string }[] = []

  const resolveTransport = async (id: string): Promise<TeamTransportContext | null> => {
    const account = accounts.find((a) => a.instanceId === id)
    if (!account) return null
    return {
      ...account,
      instanceUuid: instanceId,
      accountName: 'Sam',
      instanceAdmin: false,
      egress: 'internal',
      recovery: 'members-only',
      bearer: 'test',
      receiptPk,
      fetcher: async (url, init) => {
        const path = new URL(url).pathname
        requests.push({ accountId: account.accountId, path })
        const response = await intercept?.(path, init)
        if (response) return response
        if (account.accountId !== owner.accountId) {
          if (path === '/api/v1/teams') return Response.json({ teams: [] })
          return Response.json({ error: 'not_found' }, { status: 404 })
        }
        if (path === '/api/v1/teams') {
          if (init?.method === 'POST') {
            const { id, name, teamCommit } = JSON.parse(String(init.body)) as {
              id: string
              name: string
              teamCommit: WireSignedCommit
            }
            const scope = { instance: uuidToBytes(instanceId), team: uuidToBytes(id) }
            const hash = digest('commit-hash', fromBase64(teamCommit.body))
            const bytes = message('receipt', encode(fields(...scopeValues(scope), 0, hash)))
            const receipt = toBase64(ed25519.sign(bytes, receiptSeed))
            const commit = { ...teamCommit, seq: 0, hash: toBase64(hash), receipt }
            records.set(id, { name, commit })
            return Response.json({ id, teamSeq: 0, teamEpoch: 1, receipt })
          }
          const teams = [...records].map(([id, { name }]) => ({ id, name, role: 'owner' }))
          return Response.json({ teams })
        }
        const [, id, route] = /^\/api\/v1\/teams\/([^/]+)\/(.+)$/.exec(path) ?? []
        const record = id && records.get(id)
        if (!record || !route) return Response.json({ error: 'not_found' }, { status: 404 })
        if (route.startsWith('chain/from/')) {
          const from = Number(route.split('/').at(-1))
          const head = { seq: 0, hash: record.commit.hash }
          return Response.json({ commits: [record.commit].slice(from), head, hasMore: false })
        }
        if (route.includes('/envelopes/from/')) return Response.json({ envelopes: [] })
        if (route === 'members') return Response.json({ members })
        if (route === 'devices/requests') return Response.json({ requests: [] })
        if (route === 'transfer/accept') return Response.json({ accepts: [] })
        if (route === 'rekey') return Response.json({ tasks: [] })
        if (['invites', 'projects', 'resources'].includes(route)) {
          return Response.json({ [route]: [] })
        }
        return Response.json({ error: 'not_found' }, { status: 404 })
      },
    }
  }
  const start = () =>
    new TeamManager({
      userDataPath: dir,
      cipher: {
        available: async () => true,
        plainText: () => false,
        encrypt: async (value) => Buffer.from(value),
        decrypt: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      },
      resolveTransport,
      readReceiptKeys: async () => ({ receiptPk }),
      listAccounts: () => accounts,
      changed: (next) => changes.push(next),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })
  const teams = start()
  onTestFinished(() => {
    teams.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  async function createTeam(name: string) {
    const prep = await teams.prepareRecoveryCode(3)
    if (!prep.ok) throw new Error(prep.code)
    const created = await teams.createTeam({
      instanceId,
      name,
      recoveryMode: 'members-only',
      recoveryDraftToken: prep.data.draftToken,
      confirmedGroups: prep.data.verifyGroups.map(({ index, expected }) => ({
        index,
        value: expected,
      })),
    })
    if (!created.ok) throw new Error(created.code)
    const { teamId } = created.data
    expect(teams.snapshot().byTeamId[teamId]?.summary).toMatchObject({
      myDeviceStatus: 'approved',
      myRole: 'owner',
      connection: 'online',
      lockState: { level: 'none' },
    })
    return teamId
  }
  return {
    teams,
    start,
    owner,
    teamId: await createTeam('Mobile'),
    createTeam,
    dir,
    accounts,
    changes,
    requests,
    members,
    instances: { teamAccounts: () => accounts, resolveTeamTransport: resolveTransport },
    answerWith: (fn: Responder) => {
      intercept = fn
    },
  }
}

/** Two explicit turns: the request has reached the server, then its answer may arrive. */
export function pendingReply() {
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  return {
    started: started.promise,
    wait: () => {
      started.resolve()
      return answer.promise
    },
    release: answer.resolve,
  }
}
