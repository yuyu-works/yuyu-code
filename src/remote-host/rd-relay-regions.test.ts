import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import vector from '@shared/remote/rd-relay-vectors.json'
import {
  REGION_LIST_CONTEXT,
  SPONSOR_LIST_CONTEXT,
  type SignedRegionList,
} from '@shared/remote/relay-regions'
import { parseRelayRegionStatuses } from '@shared/remote/relay-host'
import { parseClientRelayNodes } from '@shared/remote/hosts'
import { type NodeTokens } from '@shared/remote/relay'
import { RemoteRegions } from './relay-regions'
import { relayRequest } from './relay-net'

vi.mock('./relay-net', () => ({
  jsonOf: (text: string) => JSON.parse(text) as unknown,
  relayRequest: vi.fn(),
}))

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop()
  vi.clearAllMocks()
})

const main = 'https://main.example.test'
const backup = 'https://backup.example.test'
const { regionId: id, now, token } = vector
const expiresAt = now + 3_600_000
const nodeTokens = { [id]: { token, expiresAt } }
const signedBy = generateKeyPairSync('ed25519')
const keys = {
  [vector.sponsors.key]: vector.regionKey,
  test: signedBy.publicKey
    .export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('base64url'),
}
const original = JSON.parse(Buffer.from(vector.sponsors.payload, 'base64url').toString()) as {
  serial: number
  regions: {
    id: string
    url: string
    pin: string
    rd: { port: number; generation: number; maxStreams: number }
  }[]
}
const sponsor = original.regions[0]!
const secondSponsor = (
  JSON.parse(Buffer.from(vector.multiSponsors.payload, 'base64url').toString()) as typeof original
).regions[1]!
const bothTokens = { ...nodeTokens, [secondSponsor.id]: { token: vector.secondToken, expiresAt } }
const endpoint = new URL(sponsor.url)
endpoint.port = String(sponsor.rd.port)

function signed(context: string, serial: number, regions: unknown[]): SignedRegionList {
  const payload = Buffer.from(JSON.stringify({ v: 1, serial, issuedAt: now, regions })).toString(
    'base64url',
  )
  const signature = sign(null, Buffer.from(context + payload), signedBy.privateKey).toString(
    'base64url',
  )
  return { key: 'test', payload, signature }
}

const official = signed(REGION_LIST_CONTEXT, 1, [
  { id: 'main', name: 'Main', url: main, state: 'active' },
  { id: 'backup', name: 'Backup', url: backup, state: 'active' },
])

function relayToken(a: string, e = expiresAt): string {
  const payload = Buffer.from(JSON.stringify({ a, f: 'login', e })).toString('base64url')
  return `kr1.${payload}.signature`
}

async function setup(initialStatus = 200, dir?: string) {
  const userDataPath = dir ?? mkdtempSync(path.join(os.tmpdir(), 'rd-catalog-'))
  const reads: { origin: string; headers: Record<string, string> }[] = []
  const state = {
    now,
    status: initialStatus,
    official,
    backupSponsors: vector.sponsors as SignedRegionList,
    account: 'alpha',
    relay: relayToken('alpha'),
    sponsors: vector.sponsors as SignedRegionList | undefined,
    nodes: nodeTokens as NodeTokens,
    allowed: true,
    officialOnly: false,
    wait: null as Promise<void> | null,
  }
  vi.mocked(relayRequest).mockImplementation(async (url, options) => {
    const { origin, pathname } = new URL(url)
    const reply = (status: number, body: unknown = null) => ({
      status,
      header: (name: string) => (name === 'etag' ? '"catalog"' : null),
      text: JSON.stringify(body),
    })
    if (pathname === '/v1') return reply(200, { relay: 'yuyu', protocol: 1, features: ['regions'] })
    if (pathname !== '/v1/regions') return reply(204)
    reads.push({ origin, headers: options.headers ?? {} })
    if (origin === backup) return reply(200, { ...official, sponsors: state.backupSponsors })
    await state.wait
    if (!state.status) throw new Error('Offline')
    return reply(state.status, { ...state.official, sponsors: state.sponsors })
  })
  const rdRefresh = vi.fn<(id: string) => Promise<void>>(async () => {})
  const rdChanged = vi.fn()
  const regions = await RemoteRegions.load({
    userDataPath,
    main,
    keys,
    app: 'desktop',
    device: false,
    now: () => state.now,
    accessToken: () => 'access',
    relayToken: () => state.relay,
    nodeTokens: () => state.nodes,
    relayOn: () => true,
    rdAccount: () => state.account,
    rdEnabled: () => state.allowed,
    officialOnly: () => state.officialOnly,
    rdRefresh,
    rdChanged,
    plan: () => {},
    hostChanged: () => {},
    timesChanged: () => {},
    log: () => {},
  })
  cleanup.push(async () => {
    await regions.stop()
    if (!dir) rmSync(userDataPath, { force: true, recursive: true })
  })
  expect(regions.rdCurrent(id)).toBeNull()
  regions.update()
  await expect.poll(() => reads.length).toBeGreaterThan(0)
  await regions.source.refresh()
  return { regions, state, reads, rdRefresh, rdChanged, userDataPath }
}

describe('a desktop Remote Desktop catalog', () => {
  it('revalidates only at main and passes a display flag to settings, never the dedicated origin', async () => {
    const { regions, state, reads } = await setup()
    const length = reads.length
    state.status = 304
    expect(await regions.rdGrant()).toEqual({
      id,
      url: endpoint.origin,
      pin: sponsor.pin,
      name: 'Sample',
      generation: sponsor.rd.generation,
      maxStreams: sponsor.rd.maxStreams,
      token,
      expiresAt,
      account: vector.a,
      family: vector.f,
    })
    expect(reads.slice(length)).toEqual([
      {
        origin: main,
        headers: { authorization: `Bearer ${state.relay}`, 'if-none-match': '"catalog"' },
      },
    ])
    expect(regions.tokenFor(endpoint.origin)).toBeNull()
    expect(regions.tokenFor(sponsor.url)).toBe(token)
    const host = parseRelayRegionStatuses(regions.availableRegions([], []))
    const official = regions.officialNodes().map((node) => ({ ...node, inUse: false }))
    const client = parseClientRelayNodes({ official, own: [], preference: 'auto' })
    for (const list of [host, client?.official]) {
      expect(list?.find((entry) => entry.id === id)).toMatchObject({
        url: sponsor.url,
        group: 'community',
        operator: 'sponsor',
        remoteDesktop: true,
      })
      expect(JSON.stringify(list)).not.toContain(token)
      expect(JSON.stringify(list)).not.toContain(endpoint.origin)
    }
  })

  it('ranks by measured delay, penalty and load, but pins host and renewal requests to their node', async () => {
    const { regions, state, rdRefresh } = await setup()
    const other = { ...secondSponsor, rd: { ...secondSponsor.rd, load: 0 } }
    state.nodes = bothTokens
    const rtts = new Map<string, number>()
    regions.options.hostLegRtt = (url) => rtts.get(url) ?? null
    regions.times.rtt = () => null
    state.sponsors = vector.multiSponsors
    expect((await regions.rdGrant())?.token).toBe(vector.secondToken)
    expect(regions.rdCurrent(id)?.token).toBe(token)
    const update = (load: number, penaltyMs = 0) => {
      state.sponsors = signed(SPONSOR_LIST_CONTEXT, original.serial + 1, [
        other,
        { ...sponsor, rd: { ...sponsor.rd, load }, penaltyMs },
      ])
    }
    // No samples: choose by penalty and id alone.
    update(0)
    expect((await regions.rdGrant())?.id).toBe(id)
    rtts.set(sponsor.url, 10)
    update(60)
    expect((await regions.rdGrant())?.id).toBe(id)
    rtts.set(other.url, 91)
    expect(await regions.rdGrant()).toMatchObject({ id: other.id, token: vector.secondToken })
    expect(await regions.rdGrant(id)).toMatchObject({ id, token })
    update(40)
    expect((await regions.rdGrant())?.id).toBe(id)
    update(40, 1)
    expect((await regions.rdGrant())?.id).toBe(id)
    update(40, 2)
    expect((await regions.rdGrant())?.id).toBe(other.id)
    expect(regions.officialNodes().filter((n) => n.remoteDesktop)).toHaveLength(2)
    expect(regions.availableRegions([], []).filter((n) => n.remoteDesktop)).toHaveLength(2)
    state.nodes = { ...nodeTokens, [other.id]: nodeTokens[id]! }
    expect((await regions.rdGrant())?.id).toBe(id)
    expect(await regions.rdGrant(other.id)).toBeNull()
    expect(rdRefresh).toHaveBeenCalledExactlyOnceWith(other.id)
    state.nodes = bothTokens
    state.sponsors = signed(SPONSOR_LIST_CONTEXT, original.serial + 2, [other])
    expect(await regions.rdGrant(id)).toBeNull()
    expect(regions.rdCurrent(id)).toBeNull()
    expect(regions.rdCurrent(other.id)?.token).toBe(vector.secondToken)
  })

  it('uses the best remaining grant after a refresh only for an unbound viewer', async () => {
    const { regions, state, rdRefresh } = await setup()
    state.sponsors = vector.multiSponsors
    state.nodes = {}
    regions.times.rtt = () => null
    rdRefresh.mockImplementation(async () => {
      state.nodes = nodeTokens
    })
    expect((await regions.rdGrant())?.id).toBe(id)
    expect(rdRefresh).toHaveBeenCalledExactlyOnceWith(secondSponsor.id)
    expect(await regions.rdGrant(secondSponsor.id)).toBeNull()
  })

  it('lets a newer peer list narrow live grants but never add a node or authorize a dial', async () => {
    const { regions, state, reads } = await setup()
    const next = original.serial + 1
    const other = secondSponsor
    state.nodes = bothTokens
    const changed = { ...sponsor, rd: { ...sponsor.rd, load: 98 } }
    const peer = regions.source.options.sponsors!
    await peer.verify(signed(SPONSOR_LIST_CONTEXT, next, [changed, other]))
    expect(regions.rdCurrent(id)?.token).toBe(token)
    expect(regions.rdCurrent(other.id)).toBeNull()
    state.status = 304
    expect(await regions.rdGrant(id)).toBeNull()
    expect(reads.at(-1)?.headers['if-none-match']).toBeUndefined()
    state.status = 200
    state.sponsors = signed(SPONSOR_LIST_CONTEXT, next, [changed, other])
    expect((await regions.rdGrant(other.id))?.token).toBe(vector.secondToken)
    await peer.verify(signed(SPONSOR_LIST_CONTEXT, next + 1, [other]))
    expect(regions.rdCurrent(id)).toBeNull()
    expect(regions.rdCurrent(other.id)?.token).toBe(vector.secondToken)
    await peer.verify(
      signed(SPONSOR_LIST_CONTEXT, next + 2, [
        sponsor,
        { ...other, rd: { ...other.rd, port: 48321 } },
      ]),
    )
    expect(regions.rdCurrent(id)).toBeNull()
    expect(regions.rdCurrent(other.id)).toBeNull()
  })

  it('cannot grant from disk, peer forwarding, a fallback, a missing list or a bad signature', async () => {
    const first = await setup()
    await first.regions.stop()
    const { regions, state, reads } = await setup(304, first.userDataPath)
    expect(reads[0]!.headers['if-none-match']).toBeUndefined()
    expect(await regions.rdGrant()).toBeNull()
    await regions.source.options.sponsors!.verify(vector.sponsors)
    expect(await regions.rdGrant()).toBeNull()
    state.status = 503
    await regions.source.refresh()
    expect(reads.at(-1)).toEqual({ origin: backup, headers: {} })
    expect(regions.rdCurrent(id)).toBeNull()
    state.status = 200
    expect(await regions.rdGrant()).not.toBeNull()
    state.sponsors = undefined
    expect(await regions.rdGrant()).toBeNull()
    state.sponsors = { ...vector.sponsors, signature: 'AAAA' }
    expect(await regions.rdGrant()).toBeNull()
    expect(regions.tokenFor(sponsor.url)).toBe(token)
    expect(regions.officialNodes().find((node) => node.id === id)?.remoteDesktop).toBeUndefined()
  })

  it.each([0, 429, 500, 503])(
    'keeps the current viewer but refuses new dials on a temporary main failure (%i)',
    async (status) => {
      const { regions, state, reads, rdRefresh } = await setup()
      const current = await regions.rdGrant()
      expect(current?.token).toBe(token)
      state.status = status
      expect(await regions.rdGrant(id)).toBeNull()
      expect(regions.rdCurrent(id)).toEqual(current)
      const refresh = regions.source.refresh()
      expect(await regions.rdGrant()).toBeNull()
      await refresh
      expect(reads.at(-1)).toEqual({ origin: backup, headers: {} })
      expect(regions.rdCurrent(id)).toEqual(current)
      expect(rdRefresh).not.toHaveBeenCalled()
      state.status = 200
      expect(await regions.rdGrant()).toEqual(current)
    },
  )

  it('does not extend a held credential before main revalidates the route', async () => {
    const { regions, state } = await setup()
    const current = await regions.rdGrant()
    state.status = 429
    expect(await regions.rdGrant()).toBeNull()
    state.now += 60_000
    const nextExpiry = expiresAt + 60_000
    const payload = Buffer.from(
      JSON.stringify({
        k: 'test',
        n: id,
        rd: sponsor.rd.generation,
        a: vector.a,
        f: vector.f,
        i: state.now,
        e: nextExpiry,
      }),
    ).toString('base64url')
    const nextToken = `kr2.${payload}.${Buffer.alloc(64, 1).toString('base64url')}`
    state.relay = relayToken(state.account, nextExpiry)
    state.nodes = { [id]: { token: nextToken, expiresAt: nextExpiry } }
    regions.update()
    expect(regions.rdCurrent(id)).toEqual(current)
    state.now = expiresAt
    expect(regions.rdCurrent(id)).toBeNull()
    expect(await regions.rdGrant(id)).toBeNull()
    state.status = 304
    expect((await regions.rdGrant(id))?.token).toBe(nextToken)
  })

  it('lets a newer signed fallback narrow a held view and still honors token withdrawal', async () => {
    const { regions, state } = await setup()
    state.sponsors = vector.multiSponsors
    state.nodes = bothTokens
    expect((await regions.rdGrant(id))?.token).toBe(token)
    expect(regions.rdCurrent(secondSponsor.id)?.token).toBe(vector.secondToken)
    state.backupSponsors = signed(SPONSOR_LIST_CONTEXT, original.serial + 1, [sponsor])
    state.status = 503
    await regions.source.refresh()
    expect(regions.rdCurrent(secondSponsor.id)).toBeNull()
    expect(regions.rdCurrent(id)?.token).toBe(token)
    expect(await regions.rdGrant(id)).toBeNull()
    state.nodes = {}
    regions.update()
    expect(regions.rdCurrent(id)).toBeNull()
  })

  it.each(['withdrawn', 'sponsor signature', 'official signature', 'denied'])(
    'invalidates a live route immediately after a temporary outage (%s)',
    async (failure) => {
      const { regions, state } = await setup()
      state.status = 503
      expect(await regions.rdGrant()).toBeNull()
      expect(regions.rdCurrent(id)?.token).toBe(token)
      state.status = 200
      if (failure === 'withdrawn')
        state.sponsors = signed(SPONSOR_LIST_CONTEXT, original.serial + 1, [])
      if (failure === 'sponsor signature')
        state.sponsors = { ...vector.sponsors, signature: 'AAAA' }
      if (failure === 'official signature') state.official = { ...official, signature: 'AAAA' }
      if (failure === 'denied') state.status = 403
      expect(await regions.rdGrant()).toBeNull()
      expect(regions.rdCurrent(id)).toBeNull()
    },
  )

  it('drops a stale serial, withdrawn marker, changed generation or login, including in-flight responses', async () => {
    const { regions, state, reads, rdChanged } = await setup()
    expect(regions.rdCurrent(id)).not.toBeNull()
    const next = original.serial + 1
    state.sponsors = signed(SPONSOR_LIST_CONTEXT, next, [{ ...sponsor, rd: undefined }])
    rdChanged.mockClear()
    await regions.source.refresh()
    expect(rdChanged).toHaveBeenCalled()
    expect(regions.rdCurrent(id)).toBeNull()
    state.sponsors = vector.sponsors
    expect(await regions.rdGrant()).toBeNull()
    state.sponsors = signed(SPONSOR_LIST_CONTEXT, next + 1, [
      { ...sponsor, rd: { ...sponsor.rd, generation: sponsor.rd.generation + 1 } },
    ])
    expect(await regions.rdGrant()).toBeNull()
    state.sponsors = signed(SPONSOR_LIST_CONTEXT, next + 2, [sponsor])
    expect(await regions.rdGrant()).not.toBeNull()
    let release!: () => void
    state.wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = regions.rdGrant()
    state.account = 'bravo'
    regions.update()
    expect(regions.rdCurrent(id)).toBeNull()
    release()
    expect(await pending).toBeNull()
    state.status = 304
    state.relay = relayToken(state.account)
    regions.update()
    expect(await regions.rdGrant()).toBeNull()
    expect(reads.at(-1)?.headers['if-none-match']).toBeUndefined()
  })

  it('withdraws a live grant on policy changes, expiry or a newer signed peer list', async () => {
    const { regions, state, rdChanged } = await setup()
    state.officialOnly = true
    regions.officialOnlyChanged()
    expect(regions.rdCurrent(id)).toBeNull()
    expect(await regions.rdGrant()).toBeNull()
    state.officialOnly = false
    regions.officialOnlyChanged()
    expect(await regions.rdGrant()).not.toBeNull()
    state.allowed = false
    regions.update()
    expect(await regions.rdGrant()).toBeNull()
    state.allowed = true
    regions.update()
    expect(await regions.rdGrant()).not.toBeNull()
    state.now = expiresAt
    expect(regions.rdCurrent(id)).toBeNull()
    state.now = now
    rdChanged.mockClear()
    await regions.source.options.sponsors!.verify(
      signed(SPONSOR_LIST_CONTEXT, original.serial + 1, []),
    )
    expect(rdChanged).toHaveBeenCalled()
    expect(regions.rdCurrent(id)).toBeNull()
    expect(await regions.rdGrant()).toBeNull()
  })

  it('shares one refresh per node, rechecks the catalog and never falls back to the main token', async () => {
    const { regions, state, rdRefresh } = await setup()
    state.nodes = { [id]: { token: state.relay, expiresAt } }
    rdRefresh.mockImplementation(async () => {
      state.nodes = nodeTokens
    })
    const pair = await Promise.all([regions.rdGrant(), regions.rdGrant()])
    expect(pair.map((grant) => grant?.token)).toEqual([token, token])
    expect(rdRefresh).toHaveBeenCalledExactlyOnceWith(id)
    expect(await regions.rdGrant(id, token)).toBeNull()
    expect(rdRefresh).toHaveBeenCalledTimes(1)
    state.now += 60_000
    rdRefresh.mockImplementation(async () => {
      state.sponsors = undefined
    })
    expect(await regions.rdGrant(id, token)).toBeNull()
    expect(rdRefresh).toHaveBeenCalledTimes(2)
    expect(regions.rdCurrent(id)).toBeNull()
  })
})
