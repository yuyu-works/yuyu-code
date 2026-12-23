import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encode, fields } from '@shared/team-crypto/cbor'
import { receive, type State } from '@shared/team-crypto/chain'
import { digest, generateDevice, message, scopeValues } from '@shared/team-crypto/suite'
import {
  buildProjectGenesisCommits,
  buildPureRotationCommit,
  buildTeamGenesisCommit,
  encodeProjectMetadata,
  generateUuidV4,
  toBase64,
  uuidToBytes,
} from '@shared/teams'
import { TeamManager, type TeamReceiptKeys, type TeamTransportContext } from './manager'
import { teamDirPath } from './storage'

// `receive` checks the signature and the receipt of one commit, which is what takes the time.
vi.mock(import('@shared/team-crypto/chain'), { spy: true })
vi.setConfig({ testTimeout: 30_000 })

type Commit = { seq: number; hash: string; body: string; signature: string; receipt: string }

const STORAGE_KEY = 'a'.repeat(32)
const instanceId = generateUuidV4()
const accountId = generateUuidV4()
const teamId = generateUuidV4()
const projectId = generateUuidV4()
const origin = 'https://yuyu.shanque.example'
const receiptSeed = randomBytes(32)
const receiptPk = toBase64(ed25519.getPublicKey(receiptSeed))
const owner = generateDevice()

/** Signs what was built into a record, with the server's receipt. */
function add(
  record: Commit[],
  built: { body: Uint8Array; signature: Uint8Array },
  project?: string,
): void {
  const hash = digest('commit-hash', built.body)
  const scope = {
    instance: uuidToBytes(instanceId),
    team: uuidToBytes(teamId),
    ...(project ? { project: uuidToBytes(project) } : {}),
  }
  const receipt = message('receipt', encode(fields(...scopeValues(scope), record.length, hash)))
  record.push({
    seq: record.length,
    hash: toBase64(hash),
    body: toBase64(built.body),
    signature: toBase64(built.signature),
    receipt: toBase64(ed25519.sign(receipt, receiptSeed)),
  })
}

describe('a team with a long record', () => {
  let dir: string
  let manager: TeamManager
  let team: Commit[]
  let project: Commit[]
  let teamState: State
  let projectState: State
  let receiptKeys: TeamReceiptKeys
  let answered: () => void

  const rotateTeam = async () => {
    const built = await buildPureRotationCommit({ state: teamState, signer: owner })
    add(team, built)
    teamState = built.nextState
  }
  const rotateProject = async () => {
    const built = await buildPureRotationCommit({ state: projectState, teamState, signer: owner })
    add(project, built, projectId)
    projectState = built.nextState
  }

  async function answer(url: string): Promise<Response> {
    const { pathname } = new URL(url)
    if (pathname === '/api/v1/teams') {
      return Response.json({ teams: [{ id: teamId, name: 'Shanque Mobile', role: 'owner' }] })
    }
    if (pathname === `/api/v1/teams/${teamId}/projects`) {
      return Response.json({ projects: [{ id: projectId, code: 'PAY' }] })
    }
    const [, which, from] = /^(.*)\/chain\/from\/(\d+)$/.exec(pathname) ?? []
    if (!which) return Response.json({ error: 'not_found' }, { status: 404 })
    answered()
    const record = which.endsWith(projectId) ? project : team
    const { seq, hash } = record.at(-1)!
    const commits = record.slice(Number(from))
    return Response.json({ head: { seq, hash }, commits, hasMore: false })
  }

  /** How many commits one sync checks. */
  async function checkedBySync(): Promise<number> {
    vi.mocked(receive).mockClear()
    await manager.syncTeam(instanceId, teamId)
    return vi.mocked(receive).mock.calls.length
  }

  const shown = () => manager.snapshot().byTeamId[teamId]!

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'yuyu-tm-long-'))
    receiptKeys = { receiptPk }
    answered = () => {}
    const account = {
      instanceId,
      storageKey: STORAGE_KEY,
      origin,
      name: 'Shanque Internal',
      mode: 'self-hosted' as const,
      accountId,
    }
    const transport = (): TeamTransportContext => ({
      ...account,
      ...receiptKeys,
      instanceUuid: instanceId,
      egress: 'internal',
      recovery: 'members-only',
      accountName: null,
      instanceAdmin: false,
      bearer: 'test-bearer',
      fetcher: answer,
    })
    manager = new TeamManager({
      userDataPath: dir,
      cipher: {
        available: async () => true,
        plainText: () => false,
        encrypt: async (value) => Buffer.from(value),
        decrypt: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      },
      resolveTransport: async () => transport(),
      readReceiptKeys: async () => receiptKeys,
      listAccounts: () => [{ ...account, access: 'open' }],
      changed: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })

    team = []
    project = []
    const genesis = await buildTeamGenesisCommit({
      instanceId,
      teamId,
      mode: 2,
      recoveryMode: 1,
      ownerAccountId: accountId,
      ownerDevice: owner,
      ownerDeviceKind: 1,
      teamRecoverySeed: randomBytes(32),
    })
    add(team, genesis)
    teamState = genesis.nextState
    const made = await buildProjectGenesisCommits({
      teamState,
      projectId,
      creatorAccountId: accountId,
      signer: owner,
      metadataPayload: encodeProjectMetadata({ name: 'Pay' }),
    })
    add(project, made.genesisCommit, projectId)
    add(project, made.metadataCommit, projectId)
    projectState = made.metadataState
    while (team.length < 6) await rotateTeam()
  })

  afterEach(() => {
    manager.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('checks only the commits that came since the last sync', async () => {
    expect(await checkedBySync()).toBe(8)
    expect(await checkedBySync()).toBe(0)
    await rotateTeam()
    await rotateProject()
    expect(await checkedBySync()).toBe(2)
    expect(shown().summary).toMatchObject({ chainSeq: 6, lockState: { level: 'none' } })
    expect(shown().projects[0]).toMatchObject({ chainSeq: 2, lockState: { level: 'none' } })
  })

  it('lets other work go first while it checks a whole record', async () => {
    let checkedBefore = -1
    answered = () => {
      answered = () => {}
      setImmediate(() => (checkedBefore = vi.mocked(receive).mock.calls.length))
    }
    expect(await checkedBySync()).toBe(8)
    expect(checkedBefore).toBeLessThanOrEqual(1)
  })

  it('goes on where a commit did not pass, and does not take what came after it', async () => {
    const { receipt } = team[4]!
    team[4]!.receipt = team[3]!.receipt
    await checkedBySync()
    expect(shown().summary.lockState).toMatchObject({ level: 'alarm' })
    expect(await checkedBySync()).toBe(1)
    team[4]!.receipt = receipt
    await checkedBySync()
    expect(shown().summary).toMatchObject({ chainSeq: 5, lockState: { level: 'alarm' } })
  })

  it('notices a commit that was changed on disk after it had passed', async () => {
    await checkedBySync()
    const file = join(teamDirPath(dir, STORAGE_KEY, accountId, teamId), 'state.json')
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      teamChain: Array<{ signatureB64: string }>
    }
    saved.teamChain[2]!.signatureB64 = saved.teamChain[3]!.signatureB64
    writeFileSync(file, JSON.stringify(saved))
    await checkedBySync()
    expect(shown().summary.lockState).toMatchObject({ level: 'alarm' })
  })

  it('trusts nothing any longer once the server has taken back its receipt key', async () => {
    await checkedBySync()
    receiptKeys = { receiptPk: toBase64(ed25519.getPublicKey(randomBytes(32))) }
    await checkedBySync()
    expect(shown().summary.lockState).toMatchObject({
      level: 'alarm',
      reasonCode: 'invalid_receipt',
    })
  })
})
