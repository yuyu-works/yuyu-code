// Relay regions end to end on the test relay: a host signing in where the region rules say, pins
// handed to the sockets of regions at an IP address, its leg timed on each control socket, a
// region that drains left once no device is joined through it, and the channel messages by which
// a host and a device tell each other their regions.

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountApi } from '@shared/account-api'
import { FakeRelays } from '@shared/remote/fake-relay'
import { generateKeyPair } from '@shared/remote/noise'
import {
  MAX_REGIONS,
  importRelayKey,
  newRelaySeed,
  parseNodeTokens,
  relayHostId,
  type NodeTokens,
} from '@shared/remote/relay'
import { dialRelay, type RelayEndpoint } from '@shared/remote/relay-device'
import type { SponsorSource } from '@shared/remote/region-source'
import { RelayHost } from '@shared/remote/relay-host'
import {
  DRAINED_MS,
  REGIONS_CHANNEL_FEATURE,
  REGION_KEYS,
  hostRegions,
  parseRelayRegions,
  verifyRegionList,
  type RegionList,
  type RelayPreferMessage,
} from '@shared/remote/relay-regions'
import vectors from '@shared/remote/relay-vectors.json'
import nodes from '@shared/remote/node-vectors.json'
import rdVector from '@shared/remote/rd-relay-vectors.json'
import { RelayToken } from '../main/relay-token'
import { ActivityLog } from './activity'
import { HostClient, type ClientRegions } from './client'
import { DeviceStore } from './devices'
import { HostStore } from './hosts'
import { PairingCodes } from './pairing'
import { RemoteRegions } from './relay-regions'
import { RemoteServer, type ServerRegions } from './server'
import { memoryPorts, memoryTransports } from './testing/memory'

const MAIN = vectors.regions.main
const KEYS = { ...REGION_KEYS, [vectors.regions.key.id]: vectors.regions.key.publicKey }
const SPONSORS = nodes.lists.response.sponsors
const HK = 'https://hk-1.relay.kettu.sh'
const SH = 'https://203.0.113.7:7443'
const PIN = vectors.regions.list.regions[1]!.pin!
const log = (): void => {}
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-relay-regions-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function ownList(): Promise<RegionList> {
  return (await verifyRegionList(vectors.regions.signed, MAIN, KEYS))!
}

async function host(options: { leaveMs?: number } = {}) {
  const relays = new FakeRelays()
  relays.accounts.set('relay-token', 'account')
  const key = await importRelayKey(await newRelaySeed())
  const id = await relayHostId(key.publicKey)
  const accepted: WebSocket[] = []
  const drained: string[] = []
  let now = 1_000
  const relay = new RelayHost({
    main: MAIN,
    id,
    key,
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket) => accepted.push(socket),
    changed: () => {},
    drained: (region) => drained.push(region.id),
    log,
    now: () => (now += 7),
    ...(options.leaveMs ? { timings: { leaveMs: options.leaveMs } } : {}),
  })
  relay.setPlan(hostRegions({ main: MAIN, own: await ownList(), preferred: [] }))
  relay.start()
  relay.setToken('relay-token')
  cleanups.push(() => relay.stop())
  await expect
    .poll(() => relay.status.map((r) => r.connection.state))
    .toEqual(['connected', 'connected', 'connected'])
  return { relays, relay, id, accepted, drained, advance: (ms: number) => (now += ms) }
}

describe('a host on the relay regions', () => {
  it('signs in where the rules say, through the pin of a region at an IP address', async () => {
    const t = await host()
    expect(t.relay.relays).toEqual([
      { id: 'main', url: MAIN },
      { id: 'sh-1', url: SH, name: 'Shanghai', pin: PIN },
      { id: 'hk-1', url: HK, name: 'Hong Kong' },
    ])
    for (const url of [MAIN, HK, SH]) expect(t.relays.relay(url).hosts.has(t.id)).toBe(true)
    expect(t.relays.pins.get(`wss://203.0.113.7:7443/v1/hosts/${t.id}`)).toBe(PIN)
    expect([...t.relays.pins.keys()].every((url) => url.includes('203.0.113.7'))).toBe(true)
    // The first ping goes out as each signs in, for the host's leg.
    await expect.poll(() => t.relay.legs().map((leg) => leg.hostRtt)).toEqual([7, 7, 7])
    expect(t.relay.status.map((r) => r.rtt)).toEqual([7, 7, 7])
  })

  it('节点仅更改展示名称时直接更新状态而不重建连接', async () => {
    const t = await host()
    const before = t.relays.relay(SH).hosts.get(t.id)
    expect(before).toBeDefined()
    t.relay.setPlan([
      { id: 'main', url: MAIN },
      { id: 'hk-1', url: HK, name: 'Hong Kong' },
      { id: 'sh-1', url: SH, name: '上海一区', pin: PIN },
    ])
    expect(t.relay.status.find((r) => r.id === 'sh-1')?.name).toBe('上海一区')
    expect(t.relays.relay(SH).hosts.get(t.id)).toBe(before)
  })

  it('leaves a region that drains at once when no device is joined through it', async () => {
    const t = await host()
    t.relays.relay(HK).drain()
    await expect.poll(() => t.drained).toEqual(['hk-1'])
    await expect.poll(() => t.relays.relay(HK).hosts.has(t.id)).toBe(false)
    expect(t.relay.relays.map((r) => r.id)).toEqual(['main', 'sh-1'])
    // Not signed in to again while it drains, whatever the plan says.
    t.relay.setPlan(hostRegions({ main: MAIN, own: await ownList(), preferred: [] }))
    expect(t.relay.relays.map((r) => r.id)).toEqual(['main', 'sh-1'])
  })

  it('signs in again to a region that drained once it was passed over long enough', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cleanups.push(() => void vi.useRealTimers())
    const t = await host()
    t.relays.relay(HK).drain()
    await expect.poll(() => t.relay.relays.map((r) => r.id)).toEqual(['main', 'sh-1'])
    // Nothing else changes meanwhile: the plan is the same as before the drain.
    t.advance(DRAINED_MS)
    await vi.advanceTimersByTimeAsync(DRAINED_MS)
    await expect
      .poll(() => t.relay.status.map((r) => `${r.id}:${r.connection.state}`))
      .toEqual(['main:connected', 'sh-1:connected', 'hk-1:connected'])
  })

  it('stays on a draining region until its last device goes, and the device hears it drain', async () => {
    const t = await host()
    const heard: string[] = []
    const result = await dialRelay({
      relays: [{ url: SH, pin: PIN }],
      id: t.id,
      token: 'relay-token',
      openSocket: t.relays.openSocket,
      timeoutMs: 5000,
      drained: (url) => heard.push(url),
    })
    expect(result.kind).toBe('joined')
    await expect.poll(() => t.accepted.length).toBe(1)

    t.relays.relay(SH).drain()
    await expect.poll(() => heard).toEqual([SH])
    await expect.poll(() => t.relay.relays.map((r) => r.id)).toEqual(['main', 'hk-1'])
    // Still there for the device joined through it, taking no new one.
    expect(t.relays.relay(SH).hosts.has(t.id)).toBe(true)
    if (result.kind === 'joined') result.socket.close()
    await expect.poll(() => t.relays.relay(SH).hosts.has(t.id)).toBe(false)
  })

  it('lets an official node of the same tier go before a sponsor node', async () => {
    const t = await host()
    await expect.poll(() => t.relays.relay(SH).hosts.has(t.id)).toBe(true)
    await expect.poll(() => t.relays.relay(HK).hosts.has(t.id)).toBe(true)
    const dial = (relays: RelayEndpoint[]) =>
      dialRelay({
        relays,
        id: t.id,
        token: 'relay-token',
        openSocket: t.relays.openSocket,
        timeoutMs: 5000,
        mode: 'priority',
      })
    const sponsor = { url: SH, pin: PIN, tier: 0, sponsor: true }
    const both = await dial([sponsor, { url: HK, tier: 0 }])
    expect(both.kind === 'joined' && both.relay).toBe(HK)
    const alone = await dial([sponsor])
    expect(alone.kind === 'joined' && alone.relay).toBe(SH)
  })

  it('leaves a draining region after a while even with a device joined', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cleanups.push(() => void vi.useRealTimers())
    const t = await host({ leaveMs: 60_000 })
    const result = await dialRelay({
      relays: [{ url: HK }],
      id: t.id,
      token: 'relay-token',
      openSocket: t.relays.openSocket,
      timeoutMs: 5000,
    })
    expect(result.kind).toBe('joined')
    await expect.poll(() => t.accepted.length).toBe(1)
    t.relays.relay(HK).drain()
    await expect.poll(() => t.drained).toEqual(['hk-1'])
    expect(t.relays.relay(HK).hosts.has(t.id)).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.relays.relay(HK).hosts.has(t.id)).toBe(false)
  })

  it('signs in again through a region whose pin changed', async () => {
    const t = await host()
    const socketUrl = `wss://203.0.113.7:7443/v1/hosts/${t.id}`
    const rotated = 'Q'.repeat(43)
    t.relay.setPlan([
      { id: 'main', url: MAIN },
      { id: 'hk-1', url: HK },
      { id: 'sh-1', url: SH, pin: rotated },
    ])
    await expect.poll(() => t.relays.pins.get(socketUrl)).toBe(rotated)
    await expect
      .poll(() => t.relay.status.map((r) => [r.id, r.pin, r.connection.state]))
      .toEqual([
        ['main', undefined, 'connected'],
        ['hk-1', undefined, 'connected'],
        ['sh-1', rotated, 'connected'],
      ])
  })

  it('renews its token on no region it is leaving, so the access token stays on the main relay', async () => {
    const t = await host()
    t.relays.accounts.set('access-token', 'account')
    const result = await dialRelay({
      relays: [{ url: SH, pin: PIN }],
      id: t.id,
      token: 'relay-token',
      openSocket: t.relays.openSocket,
      timeoutMs: 5000,
    })
    expect(result.kind).toBe('joined')
    await expect.poll(() => t.accepted.length).toBe(1)

    // The relay token is gone: the main relay alone, with the access token.
    t.relay.setPlan([{ id: 'main', url: MAIN }])
    t.relay.setToken('access-token')
    await expect.poll(() => t.relays.relay(MAIN).renewed).toEqual(['access-token'])
    // Still there for the device joined through it, on the relay token it signed in with.
    expect(t.relays.relay(SH).hosts.has(t.id)).toBe(true)
    expect(t.relays.relay(SH).renewed).toEqual([])
    expect(t.relays.relay(HK).renewed).toEqual([])
  })
})

describe('the channel messages for regions', () => {
  async function pair(options: {
    offered: boolean
    reads: boolean
    /** The host, or the device, knows of sponsor nodes. */
    sponsors?: { host: boolean; device: boolean }
  }) {
    const hostKey = await generateKeyPair()
    const deviceKey = await generateKeyPair()
    const hostDir = tempDir()
    const devices = await DeviceStore.load(hostDir, log)
    await devices.add({
      publicKey: Buffer.from(deviceKey.publicKey).toString('base64'),
      name: 'Laptop',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
    })
    const prefers: [string, unknown][] = []
    const seen: string[] = []
    let rtt = 40
    let more: { id: string; rtt: number | null }[] = []
    const serverRegions: ServerRegions = {
      offered: () => options.offered,
      message: () => ({
        type: 'relay.regions',
        list: vectors.regions.signed,
        regions: [{ id: 'main', rtt: 180 }, { id: 'hk-1', rtt }, ...more],
      }),
      preferred: (deviceId, value) => prefers.push([deviceId, value]),
      seen: (deviceId) => seen.push(deviceId),
      ...(options.sponsors?.host
        ? {
            sponsorsMessage: () => ({
              type: 'relay.sponsors' as const,
              list: SPONSORS,
              regions: [{ id: 's-1a2b3c4d', rtt: 20 }],
            }),
            sponsorPreferred: (deviceId: string, value: unknown) => prefers.push([deviceId, value]),
          }
        : {}),
    }
    const server = new RemoteServer({
      staticKey: hostKey,
      devices,
      activity: await ActivityLog.load(hostDir, log),
      pairing: new PairingCodes({
        hostKey: hostKey.publicKey,
        addresses: () => [],
        send: () => {},
      }),
      host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
      uploads: path.join(hostDir, 'uploads'),
      openAgentPort: async () => memoryPorts()[0],
      regions: serverRegions,
      changed: () => {},
      log,
    })
    cleanups.push(() => server.stop('stopping'))

    const hosts = await HostStore.load(tempDir(), log)
    const known = (await hosts.add({
      publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
      name: 'Studio',
      platform: 'darwin',
      version: '0.0.0-test',
      addresses: [{ host: '192.168.1.8', port: 47821 }],
      deviceName: 'Laptop',
    }))!
    const received: [string, unknown][] = []
    const prefer: RelayPreferMessage = {
      type: 'relay.prefer',
      regions: ['hk-1'],
      list: vectors.regions.signed,
    }
    const clientRegions: ClientRegions = {
      hostRegions: async (hostId, value) => void received.push([hostId, value]),
      ranked: () => null,
      preferMessage: () => prefer,
      dialed: () => {},
      drained: () => {},
      allowed: (urls) => urls,
      ...(options.sponsors?.device
        ? {
            hostSponsors: async (hostId: string, value: unknown) =>
              void received.push([hostId, value]),
            preferSponsorMessage: () => ({
              type: 'relay.prefer-sponsor' as const,
              list: SPONSORS,
              regions: ['s-1a2b3c4d'],
            }),
          }
        : {}),
    }
    const changed: string[] = []
    const client = new HostClient({
      key: deviceKey,
      hosts,
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      name: () => 'Laptop',
      changed: () => {},
      pairing: () => {},
      log,
      connect: async () => {
        const [deviceEnd, hostEnd] = memoryTransports()
        server.accept(hostEnd)
        return deviceEnd
      },
      ...(options.reads
        ? {
            relay: {
              main: MAIN,
              token: () => null,
              openSocket: () => {
                throw new Error('No relay in this test')
              },
              regions: clientRegions,
            },
          }
        : {}),
      regionsChanged: (hostId) => changed.push(hostId),
    })
    cleanups.push(() => client.stop())
    client.start()
    await expect.poll(() => client.list()[0]?.connection.state).toBe('online')
    return {
      server,
      known,
      received,
      prefers,
      seen,
      changed,
      setRtt: (ms: number) => (rtt = ms),
      signIn: (id: string) => (more = [...more, { id, rtt: null }]),
    }
  }

  it('tells a device that reads them the host’s regions, and the host the device’s fastest', async () => {
    const t = await pair({ offered: true, reads: true })
    await expect.poll(() => t.received.length).toBe(1)
    expect(t.received[0]).toEqual([
      t.known.id,
      {
        type: 'relay.regions',
        list: vectors.regions.signed,
        regions: [
          { id: 'main', rtt: 180 },
          { id: 'hk-1', rtt: 40 },
        ],
      },
    ])
    await expect.poll(() => t.changed).toEqual([t.known.id])
    await expect.poll(() => t.prefers.length).toBe(1)
    expect(t.prefers[0]![1]).toMatchObject({ type: 'relay.prefer', regions: ['hk-1'] })
    expect(t.seen).toHaveLength(1)

    // A change of the round trip alone waits for a minute; nothing else changed, nothing goes.
    t.server.regionsChanged()
    t.setRtt(90)
    t.server.regionsChanged()
    await new Promise((done) => setTimeout(done, 50))
    expect(t.received).toHaveLength(1)
    // A region signed in to meanwhile goes at once, the new round trip with it.
    t.signIn('sh-1')
    t.server.regionsChanged()
    await expect.poll(() => t.received.length).toBe(2)
    expect(t.received[1]![1]).toMatchObject({
      regions: [
        { id: 'main', rtt: 180 },
        { id: 'hk-1', rtt: 90 },
        { id: 'sh-1', rtt: null },
      ],
    })
  })

  it.each([
    { host: true, device: true },
    { host: true, device: false },
    { host: false, device: true },
    { host: false, device: false },
  ])('names sponsor nodes only between two that know them: %o', async (sponsors) => {
    const t = await pair({ offered: true, reads: true, sponsors })
    await expect.poll(() => t.received.length).toBeGreaterThan(0)
    await expect.poll(() => t.prefers.length).toBeGreaterThan(0)
    await new Promise((done) => setTimeout(done, 50))
    const types = (messages: [string, unknown][]): string[] =>
      messages.map(([, message]) => (message as { type: string }).type).sort()
    const both = sponsors.host && sponsors.device
    expect(types(t.received)).toEqual(
      both ? ['relay.regions', 'relay.sponsors'] : ['relay.regions'],
    )
    expect(types(t.prefers)).toEqual(
      both ? ['relay.prefer', 'relay.prefer-sponsor'] : ['relay.prefer'],
    )
  })

  it('names the feature only with a list, and sends the regions only to a device that reads them', async () => {
    const quiet = await pair({ offered: true, reads: false })
    await new Promise((done) => setTimeout(done, 50))
    expect(quiet.prefers).toEqual([])
    expect(quiet.seen).toEqual([])

    const none = await pair({ offered: false, reads: true })
    await new Promise((done) => setTimeout(done, 50))
    expect(none.received).toEqual([])
    expect(none.prefers).toEqual([])
  })

  it('names the feature in the hello of a device with regions alone', async () => {
    const client = new HostClient({
      key: await generateKeyPair(),
      hosts: await HostStore.load(tempDir(), log),
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      name: () => 'Laptop',
      changed: () => {},
      pairing: () => {},
      log,
    })
    expect(client.hello().features).not.toContain(REGIONS_CHANNEL_FEATURE)
  })

  it('caps RemoteRegions.regionsMessage() at MAX_REGIONS, preserving main and connected pools', async () => {
    const dir = tempDir()
    const loaded = await RemoteRegions.load({
      userDataPath: dir,
      main: MAIN,
      app: 'desktop',
      keys: KEYS,
      device: false,
      accessToken: () => 'access-token',
      relayToken: () => 'relay-token',
      relayOn: () => true,
      plan: () => {},
      hostChanged: () => {},
      timesChanged: () => {},
      log,
    })
    cleanups.push(() => loaded.stop())
    // Load the verified signed list directly into RegionSource via its public verify+take path.
    await loaded.source.verify(vectors.regions.signed)
    ;(loaded.source as { signed: unknown; list: unknown }).signed = vectors.regions.signed
    ;(loaded.source as { signed: unknown; list: unknown }).list = await ownList()

    const legs = [
      // 6 official legs (4 connected, 2 connecting, plus a duplicate id that upgrades to connected)
      {
        id: 'off-1',
        url: 'https://off-1.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: null,
        connection: { state: 'connecting' as const },
      },
      {
        id: 'off-1',
        url: 'https://off-1.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: 12,
        connection: { state: 'connected' as const },
      },
      {
        id: 'off-2',
        url: 'https://off-2.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: 18,
        connection: { state: 'connected' as const },
      },
      {
        id: 'off-3',
        url: 'https://off-3.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: 24,
        connection: { state: 'connected' as const },
      },
      {
        id: 'off-4',
        url: 'https://off-4.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: 30,
        connection: { state: 'connected' as const },
      },
      {
        id: 'off-down-1',
        url: 'https://off-d1.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: null,
        connection: { state: 'connecting' as const },
      },
      {
        id: 'off-down-2',
        url: 'https://off-d2.relay.kettu.sh',
        group: 'official' as const,
        hostRtt: null,
        connection: { state: 'connecting' as const },
      },
      // 5 community legs (4 connected + 1 connecting) plus main at the end
      {
        id: 'comm-1',
        url: 'https://comm-1.relay.kettu.sh',
        group: 'community' as const,
        hostRtt: 15,
        connection: { state: 'connected' as const },
      },
      {
        id: 'comm-2',
        url: 'https://comm-2.relay.kettu.sh',
        group: 'community' as const,
        hostRtt: 25,
        connection: { state: 'connected' as const },
      },
      {
        id: 'comm-3',
        url: 'https://comm-3.relay.kettu.sh',
        group: 'community' as const,
        hostRtt: 35,
        connection: { state: 'connected' as const },
      },
      {
        id: 'comm-4',
        url: 'https://comm-4.relay.kettu.sh',
        group: 'community' as const,
        hostRtt: 45,
        connection: { state: 'connected' as const },
      },
      {
        id: 'comm-down',
        url: 'https://comm-d.relay.kettu.sh',
        group: 'community' as const,
        hostRtt: null,
        connection: { state: 'connecting' as const },
      },
      {
        id: 'main',
        url: MAIN,
        hostRtt: 120,
        connection: { state: 'connected' as const },
      },
    ]

    const msg = loaded.regionsMessage(legs)
    expect(msg).not.toBeNull()
    expect(msg!.regions).toHaveLength(MAX_REGIONS)
    // parseRelayRegions must accept the capped message without rejecting it.
    expect(parseRelayRegions(msg)).toEqual(msg)
    const ids = msg!.regions.map((r) => r.id)
    expect(new Set(ids).size).toBe(MAX_REGIONS)
    expect(ids).toContain('main')
    // Connected official and community legs both survive; disconnected legs are dropped first.
    expect(ids).toContain('off-1')
    expect(ids).toContain('comm-1')
    expect(ids).not.toContain('off-down-1')
    expect(ids).not.toContain('off-down-2')
    expect(ids).not.toContain('comm-down')
    // Duplicate id upgraded to the connected RTT.
    expect(msg!.regions.find((r) => r.id === 'off-1')?.rtt).toBe(12)
  })
})

describe('a device dialing a node someone shares', () => {
  const sponsor = JSON.parse(Buffer.from(SPONSORS.payload, 'base64url').toString()).regions[0] as {
    id: string
    url: string
    pin: string
  }
  const NODE = sponsor.url
  const hour = 3_600_000
  const day = 24 * hour

  async function dialer(grants?: NodeTokens, short?: NodeTokens) {
    const t = await host()
    const missing = vi.fn()
    const refused = vi.fn()
    const loaded = await RemoteRegions.load({
      userDataPath: tempDir(),
      main: MAIN,
      app: 'desktop',
      keys: { [nodes.key.id]: nodes.key.publicKey },
      device: true,
      accessToken: () => 'access-token',
      relayToken: () => state.relayToken,
      nodeTokens: () =>
        grants ?? { [sponsor.id]: { token: 'node-token', expiresAt: Date.now() + 60_000 } },
      rdCredentials: short && (() => ({ token: null, nodes: short })),
      nodeTokenMissing: missing,
      officialOnly: () => state.officialOnly,
      relayOn: () => true,
      plan: () => {},
      hostChanged: () => {},
      timesChanged: () => {},
      log,
    })
    cleanups.push(() => loaded.stop())
    expect(await (loaded as unknown as { sponsors: SponsorSource }).sponsors.take(SPONSORS)).toBe(
      true,
    )
    // The main relay says for now that it takes access tokens alone.
    ;(loaded as unknown as { features: string[] }).features = []
    t.relays.accounts.set(grants?.[sponsor.id]?.token ?? 'node-token', 'account')
    t.relays.accounts.set('access-token', 'account')
    t.relay.setPlan([
      { id: 'main', url: MAIN },
      { id: sponsor.id, url: NODE, pin: sponsor.pin },
    ])
    await expect.poll(() => t.relays.relay(NODE).hosts.has(t.id)).toBe(true)
    const client = new HostClient({
      key: await generateKeyPair(),
      hosts: await HostStore.load(tempDir(), log),
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      name: () => 'Laptop',
      changed: () => {},
      pairing: () => {},
      log,
      relay: {
        main: MAIN,
        token: () => state.relayToken ?? 'access-token',
        tokenFor: (url) => loaded.tokenFor(url),
        nodeRefused: (url, token) => (token ? refused(url, token) : loaded.tokenMissing(url)),
        openSocket: t.relays.openSocket,
        fetchJson: t.relays.fetchJson,
        regions: loaded,
      },
    })
    cleanups.push(() => client.stop())
    const route = (...urls: string[]) =>
      client.relayVia(
        t.id,
        'relay-token',
        urls.map((url) => ({ url, token: 'relay-token', own: false })),
      )
    const dialed = () =>
      t.relays.relay(NODE).sockets.filter((socket) => socket.url.endsWith('/connect'))
    return { ...t, client, loaded, route, dialed, missing, refused }
  }
  const state = { relayToken: 'relay-token' as string | null, officialOnly: false }
  afterEach(() => Object.assign(state, { relayToken: 'relay-token', officialOnly: false }))

  it('falls back to a verified short grant after restarting with a retained node', async () => {
    const expiresAt = Date.now() + hour
    const retained = { token: 'old', retained: true, expiresAt }
    const short = { token: 'short', expiresAt }
    const t = await dialer({ [sponsor.id]: retained }, { [sponsor.id]: short })
    expect(t.loaded.tokenFor(NODE)).toBe('short')
    expect(t.loaded.tokenFor(NODE, { ...sponsor, pin: 'changed' })).toBeNull()
    short.expiresAt = Date.now() - 1
    expect(t.loaded.tokenFor(NODE)).toBeNull()
  })

  async function timedDialer(skew: number, extended = false) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'hrtime'] })
    cleanups.push(() => void vi.useRealTimers())
    const { now, ordinary, regionId } = rdVector
    const expiresAt = now + hour
    vi.setSystemTime(now + skew)
    const api = new AccountApi('https://accounts.example.test', async () =>
      Response.json(
        {
          token: 'relay-token',
          expiresAt,
          nodeTokens: {
            [regionId]: {
              token: ordinary,
              expiresAt,
              ...(extended ? { validUntil: now + 2 * hour } : {}),
            },
          },
        },
        { headers: { date: new Date(now).toUTCString() } },
      ),
    )
    let grants: NodeTokens = {}
    const relay = new RelayToken({
      current: async () => ({ token: 'access-token', expiresAt: Date.now() + 2 * hour }),
      exchange: (token) => api.relayToken(token),
      signedIn: () => true,
      needed: () => true,
      send: (_access, _relay, tokens) => {
        grants = parseNodeTokens(structuredClone(tokens), 'ipc')
      },
    })
    await relay.ready()
    relay.stop()
    expect(grants[regionId]?.expiresAt).toBe(expiresAt)
    return dialer(grants)
  }

  it('checks the original id and certificate before handing a host its node grant', async () => {
    const { loaded } = await dialer()
    expect(loaded.tokenFor(NODE, sponsor)).toBe('node-token')
    expect(loaded.tokenFor(NODE, { ...sponsor, id: 'other' })).toBeNull()
    expect(loaded.tokenFor(NODE, { ...sponsor, pin: 'other' })).toBeNull()
    expect(loaded.tokenFor(NODE, { ...sponsor, pin: undefined })).toBeNull()
  })

  it('reuses the same node token without requesting replacements a day ahead', async () => {
    const t = await timedDialer(day)
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(60_000)
      const joined = await t.route(NODE)(new AbortController().signal)
      expect(joined.relay).toBe(NODE)
      joined.transport.close()
    }
    expect(t.missing).not.toHaveBeenCalled()
  })

  it('dials with the node grant until its hard deadline across a clock rollback and sleep', async () => {
    const t = await timedDialer(-day, true)
    vi.advanceTimersByTime(hour)
    vi.setSystemTime(Date.now() - day)
    const joined = await t.route(NODE)(new AbortController().signal)
    expect(joined.relay).toBe(NODE)
    joined.transport.close()
    expect(t.missing).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + hour)
    expect(t.loaded.tokenFor(NODE)).toBeNull()
  })

  it('reports the refused node credential even if another relay joins', async () => {
    const t = await dialer()
    t.relays.accounts.delete('node-token')
    const joined = await t.route(NODE, MAIN)(new AbortController().signal)
    expect(joined.relay).toBe(MAIN)
    joined.transport.close()
    expect(t.refused).toHaveBeenCalledWith(NODE, 'node-token')
  })

  it.each(['slow clock', 'clock rollback', 'sleep', 'sleep after rollback'])(
    'honors the node token lifetime despite %s',
    async (mode) => {
      const t = await timedDialer(-day)
      expect(t.loaded.tokenFor(NODE)).toBe(rdVector.ordinary)
      if (mode.includes('rollback')) {
        vi.setSystemTime(Date.now() - day)
        expect(t.loaded.tokenFor(NODE)).toBe(rdVector.ordinary)
      }
      if (mode.includes('sleep')) vi.setSystemTime(Date.now() + hour)
      else vi.advanceTimersByTime(hour)
      expect(t.loaded.tokenFor(NODE)).toBeNull()
      await expect(t.route(NODE)(new AbortController().signal)).rejects.toThrow()
      expect(t.missing).toHaveBeenCalledOnce()
    },
  )

  it('is not dialed once the relay token went between choosing the path and taking it', async () => {
    const t = await dialer()
    const route = t.route(NODE)
    state.relayToken = null
    await expect(route(new AbortController().signal)).rejects.toThrow()
    expect(t.dialed()).toHaveLength(0)
    expect(t.loaded.tokenFor(NODE)).toBeNull()
  })

  it('is left for another when official nodes only is turned on while it is dialed', async () => {
    const t = await dialer()
    const joining = t.route(NODE, MAIN)(new AbortController().signal)
    expect(t.dialed()).toHaveLength(1)
    state.officialOnly = true
    expect((await joining).relay).toBe(MAIN)
    expect(t.dialed().every((socket) => socket.readyState === 3)).toBe(true)
  })

  it('ends during its handshake when official nodes only is turned on', async () => {
    const t = await dialer()
    const { transport, relay } = await t.route(NODE)(new AbortController().signal)
    expect(relay).toBe(NODE)
    let closed = false
    transport.onClose(() => (closed = true))
    state.officialOnly = true
    t.client.leaveRelays(({ url }) => t.loaded.isSponsor(url))
    await expect.poll(() => closed).toBe(true)
  })
})
