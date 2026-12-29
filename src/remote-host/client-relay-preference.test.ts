// Client-side relay node selection: HostClient preference routing, own-relay RTT probing with
// strict credential isolation, locked background path comparison (with LAN direct still winning),
// immediate switching on preference change, and shared HostLink preference enforcement.

import { createPrivateKey, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeRelays } from '@shared/remote/fake-relay'
import { parseClientRelayNodes, type HostConnection } from '@shared/remote/hosts'
import { hello, HostLink, type LinkRoute } from '@shared/remote/link'
import { generateKeyPair } from '@shared/remote/noise'
import { PathTimes } from '@shared/remote/paths'
import type { DirectAddress } from '@shared/remote/protocol'
import {
  importRelayKey,
  newRelaySeed,
  relayHostId,
  type HostRelay,
  type RelayPolicy,
  type RelayRegion,
} from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import {
  REGIONS_CHANNEL_FEATURE,
  REGION_KEYS,
  parseRelayPreference,
  type RankedRegion,
  type RelayPreference,
} from '@shared/remote/relay-regions'
import { DeviceRegions, RegionSource, RegionTimes } from '@shared/remote/region-source'
import vectors from '@shared/remote/relay-vectors.json'
import type { Transport } from '@shared/remote/transport'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import { ActivityLog } from './activity'
import { HostClient, type ClientRegions } from './client'
import { DeviceStore } from './devices'
import { DiscoveryRequests } from './discovery'
import { HostStore } from './hosts'
import { PairingCodes } from './pairing'
import { RemoteServer, type ServerRegions } from './server'
import { memoryPorts, memoryTransports } from './testing/memory'

const MAIN = vectors.regions.main
const HK = 'https://hk-1.relay.kettu.sh'
const SH = 'https://203.0.113.7:7443'
const PIN = vectors.regions.list.regions[1]!.pin!
const OWN = 'https://own.example.com'
const OWN_ACCESS_KEY = 'own-relay-secret-access-key-0123456789'
const KEYS = { ...REGION_KEYS, [vectors.regions.key.id]: vectors.regions.key.publicKey }
const LAN: DirectAddress = { host: '192.168.1.9', port: 47821 }
const log = (): void => {}
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-client-relay-pref-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Adds artificial receive latency so path comparison measures distinct RTTs. */
function delayed(transport: Transport, ms: number): Transport {
  if (ms <= 0) return transport
  return {
    ...transport,
    onMessage: (listener) =>
      transport.onMessage((message) => void setTimeout(() => listener(message), ms)),
    onClose: (listener) => transport.onClose(() => void setTimeout(listener, ms)),
  }
}

async function setupMultiRelay(
  options: {
    initialPreference?: string
    deviceRtts?: Record<string, number>
    hostOwnRtt?: number | null
    hostRegionRtts?: { id: string; rtt: number | null }[]
    latencyMs?: Record<string, number>
    policy?: RelayPolicy
  } = {},
) {
  const relays = new FakeRelays()
  relays.accounts.set('host-token', 'account')
  relays.accounts.set('client-token', 'account')
  relays.relay(OWN).useAccessKey(OWN_ACCESS_KEY)

  const hostDir = tempDir()
  const hostKey = await generateKeyPair()
  const deviceKey = await generateKeyPair()
  const relayKey = await importRelayKey(await newRelaySeed())
  const relayId = await relayHostId(relayKey.publicKey)
  const devices = await DeviceStore.load(hostDir, log)
  await devices.add({
    publicKey: Buffer.from(deviceKey.publicKey).toString('base64'),
    name: 'Laptop',
    kind: 'desktop',
    platform: 'darwin',
    model: '',
  })

  const hostRelay: HostRelay = {
    id: relayId,
    urls: [MAIN, HK],
    own: { url: OWN },
    ...(options.policy ? { policy: options.policy } : {}),
  }
  const receivedPrefers: unknown[] = []
  const hostRegionRtts = options.hostRegionRtts ?? [
    { id: 'main', rtt: 120 },
    { id: 'hk-1', rtt: 20 },
    { id: 'sh-1', rtt: 60 },
  ]
  const serverRegions: ServerRegions = {
    offered: () => true,
    message: () => ({
      type: 'relay.regions',
      list: vectors.regions.signed,
      regions: hostRegionRtts,
    }),
    ownMessage: () => ({
      type: 'relay.own',
      own: { url: OWN, rtt: options.hostOwnRtt ?? 10 },
    }),
    preferred: (_deviceId, value) => receivedPrefers.push(value),
    seen: () => {},
  }

  const server = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity: await ActivityLog.load(hostDir, log),
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    discovery: new DiscoveryRequests({ send: () => {} }),
    host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
    uploads: path.join(hostDir, 'uploads'),
    openAgentPort: async () => memoryPorts()[0],
    relay: () => hostRelay,
    regions: serverRegions,
    changed: () => {},
    log,
  })

  const latency = options.latencyMs ?? {}
  const acceptFrom = (socket: WebSocket, origin: string) =>
    void webSocketTransport(socket, true).then((transport) =>
      server.accept(delayed(transport, latency[origin] ?? 0), 'official-relay'),
    )

  const officialHost = new RelayHost({
    main: MAIN,
    id: relayId,
    key: relayKey,
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket, origin) => acceptFrom(socket, origin),
    changed: () => {},
    log,
  })
  officialHost.setPlan([
    { id: 'main', url: MAIN },
    { id: 'hk-1', url: HK, name: 'Hong Kong' },
    { id: 'sh-1', url: SH, name: 'Shanghai', pin: PIN },
  ])
  officialHost.start()
  officialHost.setToken('host-token')

  const ownHost = new RelayHost({
    main: OWN,
    id: relayId,
    key: relayKey,
    own: { id: 'own', url: OWN },
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket) => acceptFrom(socket, OWN),
    changed: () => {},
    log,
  })
  ownHost.start()
  ownHost.setToken(OWN_ACCESS_KEY)

  cleanups.push(async () => {
    officialHost.stop()
    ownHost.stop()
    await server.stop('stopping')
  })

  await expect
    .poll(
      () =>
        relays.relay(MAIN).hosts.has(relayId) &&
        relays.relay(HK).hosts.has(relayId) &&
        relays.relay(SH).hosts.has(relayId) &&
        relays.relay(OWN).hosts.has(relayId),
      { timeout: 15_000 },
    )
    .toBe(true)

  // Client-side DeviceRegions backed by deterministic RTTs.
  let clock = 1_000
  const rtts: Record<string, number> = {
    [MAIN]: 100,
    [HK]: 15,
    [SH]: 60,
    [OWN]: 8,
    ...options.deviceRtts,
  }
  const source = new RegionSource({
    main: MAIN,
    keys: KEYS,
    saved: { signed: vectors.regions.signed, etag: null, serial: vectors.regions.list.serial },
    fetchList: async () => ({ status: 304, etag: null, body: null }),
    changed: () => {},
    log: () => {},
    now: () => clock,
  })
  await source.load()
  const times = new RegionTimes({
    ping: async (region) => {
      const ms = rtts[region.url]
      if (ms === undefined) throw new Error('unreachable')
      clock += ms
    },
    concurrency: 1,
    changed: () => {},
    now: () => clock,
  })
  const deviceRegions = new DeviceRegions({
    source,
    times,
    pinned: true,
    preference: parseRelayPreference(options.initialPreference),
    now: () => clock,
  })
  await times.measure([...deviceRegions.ownRegions(), { id: 'own', url: OWN }], true)

  const measuredOwnCalls: RelayRegion[][] = []
  const clientRegions: ClientRegions = {
    available: (entries, manual) => deviceRegions.available(entries, (entry) => entry.url, manual),
    failed: (url) => deviceRegions.recordFailure(url),
    hostRegions: async (hostId, value) => {
      const msg = value as Parameters<DeviceRegions['received']>[1]
      await deviceRegions.received(hostId, msg)
    },
    ranked: (hostId): RankedRegion[] | null => deviceRegions.ranked(hostId),
    preferMessage: () => deviceRegions.prefer(),
    dialed: () => {},
    drained: (url) => deviceRegions.drain(url),
    allowed: (urls) => urls,
    regionId: (url) =>
      source.list?.regions.find((r) => r.url === url)?.id ?? (url === MAIN ? 'main' : null),
    regionName: (url) => source.list?.regions.find((r) => r.url === url)?.name ?? null,
    regionNames: (url) => source.list?.regions.find((r) => r.url === url)?.names ?? null,
    getPreference: () => deviceRegions.getPreference(),
    setPreference: (next: RelayPreference) => deviceRegions.setPreference(next),
    ownRtt: (origin: string) => times.rtt({ url: origin }),
    measureOwnRelays: async (targets, all) => {
      measuredOwnCalls.push([...targets])
      await times.measure(targets, all)
    },
    measureClientRelays: async (ownList = []) => {
      measuredOwnCalls.push([...ownList])
      await times.measure([...deviceRegions.ownRegions(), ...ownList], true)
    },
    officialNodes: () =>
      (source.list?.regions ?? [])
        .filter((r) => r.state === 'active')
        .map((r) => ({
          id: r.id,
          url: r.url,
          name: r.name,
          ...(r.names ? { names: r.names } : {}),
          rtt: times.rtt(r),
        })),
  }

  const lan: { up: boolean; dial?: () => Promise<Transport> } = { up: false }
  const hosts = await HostStore.load(tempDir(), log)
  const host = (await hosts.add({
    publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
    name: 'Studio',
    platform: 'darwin',
    version: '0.0.0-test',
    addresses: [],
    deviceName: 'Laptop',
    relay: hostRelay,
  }))!

  let changes = 0
  const client = new HostClient({
    key: deviceKey,
    hosts,
    client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
    name: () => 'Laptop',
    openMainPort: async () => memoryPorts()[0],
    changed: () => {
      changes++
    },
    pairing: () => {},
    log,
    connect: async (address) => {
      if (lan.dial) return lan.dial()
      if (!lan.up || address.host !== LAN.host) throw new Error('ECONNREFUSED')
      const [a, b] = memoryTransports()
      server.accept(b, 'direct')
      return a
    },
    relay: {
      main: MAIN,
      token: () => 'client-token',
      openSocket: relays.openSocket,
      fetchJson: relays.fetchJson,
      regions: clientRegions,
    },
    relayPreference: options.initialPreference,
    timeoutMs: 15_000,
    networkCheckMs: null,
  })
  cleanups.push(() => client.stop())

  return {
    relays,
    server,
    hosts,
    host,
    client,
    lan,
    rtts,
    receivedPrefers,
    measuredOwnCalls,
    changes: () => changes,
    connection: (): HostConnection => client.list().find((h) => h.id === host.id)!.connection,
  }
}

describe('HostClient relay preference routing and credential isolation', () => {
  it('does not add a resting node back from the remembered host URLs', async () => {
    const t = await setupMultiRelay()
    const regions = t.client.options.relay!.regions!
    await regions.hostRegions(t.host.id, {
      type: 'relay.regions',
      list: vectors.regions.signed,
      regions: [
        { id: 'main', rtt: 120 },
        { id: 'hk-1', rtt: 20 },
        { id: 'sh-1', rtt: 60 },
      ],
    })
    const routes = () => t.client.regionRoutes(t.host.relay, t.host.id).map((r) => r.url)
    const found = [{ url: HK }, { url: 'https://other.relay.kettu.sh' }]
    const discovery = () =>
      t.client.discoveryRelayEndpoints(found, 'client-token').map((entry) => entry.url)
    expect(routes()).toContain(HK)
    expect(discovery()).toContain(HK)
    for (let i = 0; i < 3; i++) regions.failed!(HK)
    expect(discovery()).not.toContain(HK)
    expect(routes()).not.toContain(HK)
    expect(routes()).toContain(SH)
    expect(routes()).toContain(MAIN)
    t.client.setRelayPreference('official:hk-1')
    expect(routes()).toContain(HK)
    expect(discovery()).toContain(HK)
  })

  it('tries nodes by speed, ordinary sponsors alone counting 30 ms slower', async () => {
    const t = await setupMultiRelay()
    const regions = t.client.options.relay!.regions!
    regions.isSponsor = (url) => url !== MAIN
    const routes = (hkRtt: number): string[] => {
      regions.ranked = () => [
        { id: 'main', url: MAIN, rtt: 100 },
        { id: 'sh-1', url: SH, rtt: 50 },
        { id: 'hk-1', url: HK, rtt: hkRtt },
      ]
      const found = t.client.regionRoutes(t.host.relay, t.host.id)
      return found.filter((r) => !r.own).map((r) => r.url)
    }
    // Without Pro both sponsor nodes are ordinary.
    expect(routes(1)).toEqual([HK, SH, MAIN])
    expect(routes(30)).toEqual([HK, SH, MAIN])
    expect(routes(80)).toEqual([SH, MAIN, HK])
    regions.proPool = (url) => (url === HK ? 'sponsor' : url === SH ? 'premium' : undefined)
    expect(routes(1)).toEqual([HK, SH, MAIN])
    expect(routes(30)).toEqual([SH, HK, MAIN])

    // So it is within a tier, which all three share.
    t.client.setHostRelayRoute(t.host.id, 'official')
    const tiers = [HK, SH, MAIN].map((url) => t.client.relayTierFor(t.host.relay, t.host.id, url))
    expect(new Set(tiers).size).toBe(1)
    expect(routes(1)).toEqual([HK, SH, MAIN])
    expect(routes(30)).toEqual([SH, HK, MAIN])
    t.client.setRelayPreference('official:hk-1')
    expect(routes(30)[0]).toBe(HK)
  })

  it('tries no node for Pro over 30 ms slower than for Free, whatever the speeds', async () => {
    const t = await setupMultiRelay()
    const regions = t.client.options.relay!.regions!
    let seed = 920
    const random = (below: number): number => (seed = (seed * 48_271) % 2_147_483_647) % below
    for (let round = 0; round < 300; round++) {
      const nodes = Array.from({ length: 2 + random(7) }, (_, i) => ({
        id: `n-${i}`,
        url: `https://n-${i}.relay.kettu.sh`,
        rtt: random(400),
        pool: ([undefined, 'premium', 'sponsor'] as const)[random(3)],
      }))
      const poolOf = (url: string) => nodes.find((node) => node.url === url)?.pool
      regions.ranked = () => nodes.map(({ id, url, rtt }) => ({ id, url, rtt }))
      regions.isSponsor = (url) => poolOf(url) !== undefined
      const speeds = (pro: boolean): number[] => {
        regions.proPool = (url) => (pro ? poolOf(url) : undefined)
        return t.client
          .regionRoutes(t.host.relay, t.host.id)
          .flatMap(({ own, rtt }) => (own || rtt === null ? [] : [rtt]))
      }
      const free = speeds(false)
      expect(speeds(true).filter((ms, n) => ms - free[n]! > 30)).toEqual([])
    }
  })

  it('ranks official regions and own relay by total RTT in automatic mode and orders manual picks first', async () => {
    const t = await setupMultiRelay({
      deviceRtts: { [MAIN]: 100, [HK]: 15, [SH]: 60, [OWN]: 8 },
      hostOwnRtt: 10,
      hostRegionRtts: [
        { id: 'main', rtt: 120 },
        { id: 'hk-1', rtt: 20 },
        { id: 'sh-1', rtt: 60 },
      ],
    })
    // Seed ranked regions and host-side own relay RTT.
    await t.client.options.relay!.regions!.hostRegions(t.host.id, {
      type: 'relay.regions',
      list: vectors.regions.signed,
      regions: [
        { id: 'main', rtt: 120 },
        { id: 'hk-1', rtt: 20 },
        { id: 'sh-1', rtt: 60 },
      ],
    })
    t.client.setOwnRelay(t.host.id, { url: OWN, hostRtt: 10 })

    // Automatic: OWN (8 + 10 = 18 ms) beats HK (15 + 20 = 35 ms), SH (120 ms), MAIN (220 ms).
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => [r.url, r.rtt])).toEqual([
      [OWN, 18],
      [HK, 35],
      [SH, 120],
      [MAIN, 220],
    ])

    // Manual official:sh-1 places SH first, official regions next, own last as fallback.
    t.client.setRelayPreference('official:sh-1')
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => r.url)).toEqual([
      SH,
      HK,
      MAIN,
      OWN,
    ])

    // Manual own puts OWN first and official regions as fallback.
    t.client.setRelayPreference(`own:${OWN}`)
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => r.url)).toEqual([
      OWN,
      HK,
      SH,
      MAIN,
    ])

    // Switching back to automatic restores RTT ordering; verify slower own relay sorts behind HK.
    t.client.setOwnRelay(t.host.id, { url: OWN, hostRtt: 80 })
    t.client.setRelayPreference('auto')
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => [r.url, r.rtt])).toEqual([
      [HK, 35],
      [OWN, 88],
      [SH, 120],
      [MAIN, 220],
    ])

    // Per-host relayRoute: 'own' overrides global official preference and locks to OWN.
    t.client.setRelayPreference('official:sh-1')
    expect(t.client.setHostRelayRoute(t.host.id, 'own')).toBe(true)
    expect(t.client.preferredRelayUrl(t.host.relay, t.host.id)).toBe(OWN)
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => r.url)).toEqual([
      OWN,
      SH,
      HK,
      MAIN,
    ])

    // Per-host relayRoute: 'official' overrides global own preference and places own last.
    t.client.setRelayPreference(`own:${OWN}`)
    t.client.setOwnRelay(t.host.id, { url: OWN, hostRtt: 10 })
    expect(t.client.setHostRelayRoute(t.host.id, 'official')).toBe(true)
    expect(t.client.preferredRelayUrl(t.host.relay, t.host.id)).toBe(HK)
    expect(t.client.regionRoutes(t.host.relay, t.host.id).map((r) => r.url)).toEqual([
      HK,
      SH,
      MAIN,
      OWN,
    ])

    // Clearing back to 'auto' restores global preference.
    expect(t.client.setHostRelayRoute(t.host.id, 'auto')).toBe(true)
    expect(t.client.preferredRelayUrl(t.host.relay, t.host.id)).toBe(OWN)

    // PathTimes failure cooldown deprioritizes a just-dropped low-RTT relay behind healthy backups.
    t.client.setRelayPreference('auto')
    const times = new PathTimes(() => 10_000)
    times.failed(`relay ${OWN}`)
    times.failed(`relay ${HK}`)
    expect(
      t.client.regionRoutes(t.host.relay, t.host.id, undefined, times).map((r) => r.url),
    ).toEqual([SH, MAIN, OWN, HK])
  })

  it(
    'switches immediately on setRelayPreference, locks against slower/faster background relays, never leaks tokens to own relay, and lets LAN win',
    { timeout: 30_000 },
    async () => {
      const t = await setupMultiRelay({
        initialPreference: 'official:main',
        // Make MAIN (260 ms) and SH (250 ms) decisively slower than HK/OWN/LAN (0 ms) so their
        // composite scores clear MIN_MOVE_GAIN (25) with wide headroom under CI load.
        latencyMs: { [MAIN]: 260, [HK]: 0, [SH]: 250, [OWN]: 0 },
      })

      t.client.start()
      await expect.poll(() => t.connection().state, { timeout: 15_000 }).toBe('online')
      expect(t.connection()).toMatchObject({ state: 'online', relay: MAIN })

      // Trigger background comparison (wake): manual lock on official:main must NOT switch to faster HK or OWN.
      t.client.resume()
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(t.connection()).toMatchObject({ state: 'online', relay: MAIN })

      // Switch preference to own relay: moves immediately with strictly null token sent to own relay.
      t.client.setRelayPreference(`own:${OWN}`)
      await expect
        .poll(() => t.connection(), { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: OWN, own: true })
      expect(t.relays.relay(OWN).deviceTokens.length).toBeGreaterThan(0)
      expect(t.relays.relay(OWN).deviceTokens.every((tok) => tok === null)).toBe(true)

      // Switch preference to slower official:sh-1: moves immediately (bypassing MOVE_RATIO) and announces relay.prefer.
      const prefersBefore = t.receivedPrefers.length
      t.client.setRelayPreference('official:sh-1')
      await expect
        .poll(() => t.connection(), { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: SH })
      expect(t.receivedPrefers.length).toBeGreaterThan(prefersBefore)
      const lastPrefer = t.receivedPrefers.at(-1) as { regions?: string[] }
      expect(lastPrefer.regions?.[0]).toBe('sh-1')

      // ClientRelayNodes snapshot reflects active preference, inUse flag, sorting (inUse first, then RTT), and round-trips through parser.
      const nodes = t.client.relayNodes()
      expect(nodes.preference).toBe('official:sh-1')
      expect(nodes.official[0]).toMatchObject({ id: 'sh-1', inUse: true })
      expect(nodes.official.find((n) => n.id === 'sh-1')?.inUse).toBe(true)
      expect(nodes.official.find((n) => n.id === 'hk-1')?.inUse).toBe(false)
      expect(nodes.own).toEqual([{ origin: OWN, rtt: 8, inUse: false }])
      expect(parseClientRelayNodes(nodes)).toEqual(nodes)

      // LAN direct always wins over manual relay preference when available.
      t.lan.up = true
      t.client.setAddresses(t.host.id, [LAN])
      // Asked again while waiting: on a busy machine the first handshake can look no faster.
      await expect
        .poll(
          () => {
            t.client.resume()
            return t.connection()
          },
          { timeout: 15_000, interval: 200 },
        )
        .toMatchObject({ state: 'online', address: LAN })

      // measureRelays triggers fresh RTT probing of both official and own relays and updates snapshot.
      const beforeChanges = t.changes()
      await t.client.measureRelays()
      expect(t.measuredOwnCalls.some((list) => list.some((r) => r.url === OWN))).toBe(true)
      expect(t.changes()).toBeGreaterThan(beforeChanges)

      // relayNodesChanged pushes an updated client relay snapshot when host control RTTs change.
      const beforeNodeNotify = t.changes()
      t.client.relayNodesChanged()
      expect(t.changes()).toBe(beforeNodeNotify + 1)
    },
  )
})

describe('a node picked on this computer, with a host that orders its relays', () => {
  const online = (t: Awaited<ReturnType<typeof setupMultiRelay>>, relay: string) =>
    expect.poll(() => t.connection(), { timeout: 10_000 }).toMatchObject({ state: 'online', relay })

  it('takes over the open session, also one that is comparing its paths', async () => {
    const t = await setupMultiRelay({
      policy: { mode: 'priority', order: ['community', `own:${OWN}`] },
      latencyMs: { [SH]: 80 },
    })
    t.client.start()
    await online(t, HK)
    const states = new Set<string>()
    t.client.options.changed = () => states.add(t.connection().state)

    // Hold the direct probe open until the preference changes, then end it instead of waiting for PROBE_TIMEOUT_MS.
    let lanDialed: () => void = () => {}
    const comparing = new Promise<void>((resolve) => {
      lanDialed = resolve
    })
    let failLan: (error: Error) => void = () => {}
    t.lan.dial = () => {
      lanDialed()
      return new Promise((_, reject) => {
        failLan = reject
      })
    }
    t.client.setAddresses(t.host.id, [LAN])
    t.client.resume()
    await comparing
    t.client.setRelayPreference('official:sh-1')
    // Let the scheduled compareSoon(0) fire while the first comparison is still running.
    await new Promise((resolve) => setTimeout(resolve, 10))
    t.lan.dial = undefined
    failLan(new Error('ECONNREFUSED'))
    await online(t, SH)
    expect([...states]).toEqual(['online'])

    // The faster node does not take it back.
    t.client.resume()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(t.connection()).toMatchObject({ state: 'online', relay: SH })
  })

  it(
    'leaves a slow premium node for a far faster ordinary one of its tier',
    { timeout: 30_000 },
    async () => {
      const t = await setupMultiRelay({
        initialPreference: 'official:sh-1',
        policy: { mode: 'priority', order: ['community'] },
        latencyMs: { [MAIN]: 260, [SH]: 250 },
      })
      const regions = t.client.options.relay!.regions!
      regions.isSponsor = (url) => url !== MAIN
      regions.proPool = (url) => (url === HK ? 'sponsor' : url === SH ? 'premium' : undefined)
      t.client.start()
      await online(t, SH)
      t.client.setRelayPreference('auto')
      // Asked again while waiting: on a busy machine the first handshake can look no faster.
      await expect
        .poll(
          () => {
            t.client.resume()
            return t.connection()
          },
          { timeout: 10_000, interval: 200 },
        )
        .toMatchObject({ state: 'online', relay: HK })
    },
  )

  it('leaves the session where it is when that node cannot be reached', async () => {
    const t = await setupMultiRelay({ policy: { mode: 'priority', order: ['community'] } })
    t.client.start()
    await online(t, HK)
    t.relays.relay(SH).hosts.clear()
    t.client.setRelayPreference('official:sh-1')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(t.connection()).toMatchObject({ state: 'online', relay: HK })
  })

  it('leaves a relay the host puts before it', async () => {
    const t = await setupMultiRelay({
      policy: { mode: 'priority', order: [`own:${OWN}`, 'community'] },
    })
    t.client.start()
    await online(t, OWN)
    t.client.setRelayPreference('official:sh-1')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(t.connection()).toMatchObject({ state: 'online', relay: OWN })
  })
})

describe('shared HostLink manual relay preference locking', () => {
  /** A link to a host with a relay route for each of `keys`, which `dialed` opens. */
  async function sharedLink(
    keys: string[],
    preferred: string | null,
    dialed: (key: string, open: (delayMs?: number) => Transport) => Transport | Promise<Transport>,
  ) {
    const hostKey = await generateKeyPair()
    const deviceKey = await generateKeyPair()
    const hostDir = tempDir()
    const devices = await DeviceStore.load(hostDir, log)
    await devices.add({
      publicKey: Buffer.from(deviceKey.publicKey).toString('base64'),
      name: 'Browser',
      kind: 'web',
      platform: 'macos',
      model: 'Chrome',
    })
    const server = new RemoteServer({
      staticKey: hostKey,
      devices,
      activity: await ActivityLog.load(hostDir, log),
      pairing: new PairingCodes({
        hostKey: hostKey.publicKey,
        addresses: () => [],
        send: () => {},
      }),
      discovery: new DiscoveryRequests({ send: () => {} }),
      host: { name: 'Studio', platform: 'darwin', version: '0.0.0-test' },
      uploads: path.join(hostDir, 'uploads'),
      openAgentPort: async () => memoryPorts()[0],
      changed: () => {},
      log,
    })
    cleanups.push(() => server.stop('stopping'))

    const open = (delayMs = 0): Transport => {
      const [clientSide, serverSide] = memoryTransports()
      server.accept(delayed(serverSide, delayMs), 'official-relay')
      return clientSide
    }
    const routes: LinkRoute[] = keys.map((key) => ({
      key,
      relay: true,
      dial: async () => dialed(key, open),
    }))
    const observedRoutes: (string | null)[] = []
    const link = new HostLink({
      dial: routes[0]!.dial,
      routes: () => routes,
      preferredRelay: () => preferred,
      onRoute: (route) => observedRoutes.push(route?.key ?? null),
      hostKey: hostKey.publicKey,
      key: deviceKey,
      hello: {
        ...hello({ kind: 'web', version: '1.0.0', platform: 'macos' }),
        features: [REGIONS_CHANNEL_FEATURE],
      },
      retryDelay: () => 50,
    })
    cleanups.push(() => link.stop())
    return {
      link,
      observedRoutes,
      pick: (key: string | null) => {
        preferred = key
        link.recheckRoutes()
      },
      onRoute: (key: string) =>
        expect.poll(() => link.currentRoute?.key, { timeout: 10_000 }).toBe(key),
    }
  }

  it(
    'stays locked on the preferred relay during background comparison and switches immediately on recheckRoutes',
    { timeout: 20_000 },
    async () => {
      const t = await sharedLink([`relay ${MAIN}`, `relay ${HK}`], `relay ${MAIN}`, (key, open) =>
        open(key === `relay ${MAIN}` ? 260 : 0),
      )
      t.link.start()
      // Must connect to preferred slow MAIN rather than racing faster HK.
      await t.onRoute(`relay ${MAIN}`)

      // Background wake comparison must NOT move off locked MAIN onto faster HK.
      t.link.wake()
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(t.link.currentRoute?.key).toBe(`relay ${MAIN}`)

      // Changing preference to HK and rechecking switches immediately.
      t.pick(`relay ${HK}`)
      await t.onRoute(`relay ${HK}`)
      expect(t.observedRoutes).toContain(`relay ${MAIN}`)
      expect(t.observedRoutes).toContain(`relay ${HK}`)

      // Switching back to slower MAIN also moves immediately (bypassing MOVE_RATIO).
      t.pick(`relay ${MAIN}`)
      await t.onRoute(`relay ${MAIN}`)
    },
  )

  it('moves to a relay picked while it compares its routes', { timeout: 20_000 }, async () => {
    let onMainDial: (() => void) | null = null
    let closeMain: () => void = () => {}
    const t = await sharedLink(
      [`relay ${HK}`, `relay ${SH}`, `relay ${MAIN}`],
      null,
      (key, open) => {
        if (key === `relay ${SH}`) return open(80)
        // Hold the comparison open until a relay is picked, then close it instead of waiting for PROBE_TIMEOUT_MS.
        if (key === `relay ${MAIN}`) {
          const [clientEnd, serverEnd] = memoryTransports()
          closeMain = () => serverEnd.close()
          onMainDial?.()
          return clientEnd
        }
        return open()
      },
    )
    t.link.start()
    await t.onRoute(`relay ${HK}`)
    const comparing = new Promise<void>((resolve) => {
      onMainDial = resolve
    })
    t.link.wake()
    await comparing
    t.pick(`relay ${SH}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
    closeMain()
    await t.onRoute(`relay ${SH}`)
  })

  it('moves to a relay picked while it connects or moves', { timeout: 20_000 }, async () => {
    const keys = [`relay ${HK}`, `relay ${SH}`, `relay ${MAIN}`]
    let dialedHk: () => void = () => {}
    const connecting = new Promise<void>((resolve) => {
      dialedHk = resolve
    })
    const t = await sharedLink(keys, `relay ${HK}`, (key, open) => {
      if (key === `relay ${HK}`) dialedHk()
      return open(100)
    })
    t.link.start()
    await connecting
    t.pick(`relay ${SH}`)
    await t.onRoute(`relay ${SH}`)

    t.pick(`relay ${MAIN}`)
    // The session is off its route from the move's hello until its welcome.
    await expect.poll(() => t.link.currentRoute, { interval: 5 }).toBeNull()
    t.pick(`relay ${HK}`)
    await t.onRoute(`relay ${HK}`)
  })
})

describe('RemoteRegions own-relay RTT probing isolation', () => {
  it('measures own relays without authorization headers and excludes them from official stats', async () => {
    const requests: { url: string; headers?: Record<string, string>; pin?: string }[] = []
    vi.resetModules()
    vi.doMock('./relay-net', () => ({
      jsonOf: (text: string) => JSON.parse(text) as unknown,
      relayRequest: async (
        url: string,
        request: { headers?: Record<string, string>; pin?: string },
      ) => {
        requests.push({ url, headers: request.headers, pin: request.pin })
        if (url.endsWith('/v1/ping')) {
          return { status: 204, header: () => null, text: '' }
        }
        return { status: 404, header: () => null, text: '' }
      },
    }))
    const { RemoteRegions } = await import('./relay-regions')
    const dir = tempDir()
    const loaded = await RemoteRegions.load({
      userDataPath: dir,
      main: MAIN,
      app: 'desktop',
      keys: KEYS,
      device: true,
      accessToken: () => null,
      relayToken: () => null,
      relayOn: () => false,
      plan: () => {},
      hostChanged: () => {},
      timesChanged: () => {},
      log,
    })
    cleanups.push(async () => {
      await loaded.stop()
      vi.doUnmock('./relay-net')
    })

    await loaded.measureOwnRelays([{ id: 'own', url: OWN, pin: PIN }], true)
    expect(loaded.ownRtt(OWN)).toEqual(expect.any(Number))
    expect(requests.length).toBe(2)
    for (const req of requests) {
      expect(req.url).toBe(`${OWN}/v1/ping`)
      expect(req.pin).toBe(PIN)
      expect(req.headers?.authorization).toBeUndefined()
    }
  })

  it(
    'keeps cross-region official bare-IP nodes official, refreshes online metadata on list updates, and honors leaveRelay/stats',
    { timeout: 30_000 },
    async () => {
      const GZ = 'https://203.0.113.8:7443'
      const t1Key = createPrivateKey({
        key: Buffer.concat([
          Buffer.from('302e020100300506032b657004220420', 'hex'),
          Buffer.from(vectors.regions.key.seed, 'base64url'),
        ]),
        format: 'der',
        type: 'pkcs8',
      })
      const makeSigned = (
        serial: number,
        regions: {
          id: string
          name: string
          names?: Record<string, string>
          url: string
          pin?: string
          state: 'active' | 'probe'
        }[],
      ) => {
        const payload = Buffer.from(
          JSON.stringify({
            v: 1,
            serial,
            issuedAt: 1763300000000,
            place: { country: 'US', asn: 13335 },
            regions,
            stun: [],
          }),
        ).toString('base64url')
        const signature = sign(
          null,
          Buffer.from(`${vectors.regions.context}${payload}`),
          t1Key,
        ).toString('base64url')
        return { key: 't1', payload, signature }
      }

      const overseasList = makeSigned(60, [
        { id: 'main', name: 'Global', url: MAIN, state: 'active' },
        { id: 'hk-1', name: 'Hong Kong', url: HK, state: 'active' },
      ])
      const hostListV1 = makeSigned(60, [
        { id: 'main', name: 'Global', url: MAIN, state: 'active' },
        {
          id: 'gz-1',
          name: 'Guangzhou',
          names: { en: 'Guangzhou', 'zh-CN': '广州' },
          url: GZ,
          pin: PIN,
          state: 'active',
        },
      ])
      const localRefreshedV2 = makeSigned(61, [
        { id: 'main', name: 'Global', url: MAIN, state: 'active' },
        {
          id: 'gz-1',
          name: 'Guangzhou CN',
          names: { en: 'Guangzhou CN', 'zh-CN': '广州一区' },
          url: GZ,
          pin: PIN,
          state: 'active',
        },
      ])
      const hostListV3 = makeSigned(62, [
        { id: 'main', name: 'Global', url: MAIN, state: 'active' },
        {
          id: 'gz-1',
          name: 'Guangzhou Core',
          names: { en: 'Guangzhou Core', 'zh-CN': '广州核心' },
          url: GZ,
          pin: PIN,
          state: 'active',
        },
      ])

      const delayTransport = (inner: Transport, ms: number): Transport => ({
        ...inner,
        onMessage: (listener) =>
          inner.onMessage((message) => void setTimeout(() => listener(message), ms)),
        onClose: (listener) => inner.onClose(() => void setTimeout(listener, ms)),
      })

      const relays = new FakeRelays()
      relays.accounts.set('host-token', 'account')
      relays.accounts.set('client-token', 'account')
      const hostKey = await generateKeyPair()
      const deviceKey = await generateKeyPair()
      const relayKey = await importRelayKey(await newRelaySeed())
      const relayId = await relayHostId(relayKey.publicKey)
      const hostDir = tempDir()
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(deviceKey.publicKey).toString('base64'),
        name: 'Laptop',
        kind: 'desktop',
        platform: 'darwin',
        model: '',
      })
      const hostRelay: HostRelay = { id: relayId, urls: [MAIN] }
      let hostSignedList = hostListV1
      let hostRegionsPayload: { id: string; rtt: number | null }[] = [
        { id: 'main', rtt: 220 },
        { id: 'gz-1', rtt: 12 },
      ]
      const serverRegions: ServerRegions = {
        offered: () => true,
        message: () => ({
          type: 'relay.regions',
          list: hostSignedList,
          regions: hostRegionsPayload,
        }),
        preferred: () => {},
        seen: () => {},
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
        discovery: new DiscoveryRequests({ send: () => {} }),
        host: { name: 'Guangzhou Host', platform: 'win32', version: '0.1.54' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => memoryPorts()[0],
        relay: () => hostRelay,
        regions: serverRegions,
        changed: () => {},
        log,
      })
      const officialHost = new RelayHost({
        main: MAIN,
        id: relayId,
        key: relayKey,
        openSocket: relays.openSocket,
        fetchInfo: relays.fetchInfo,
        accepted: (socket) =>
          void webSocketTransport(socket, true).then((transport) =>
            server.accept(
              socket.url.startsWith(GZ.replace('https', 'wss'))
                ? transport
                : delayTransport(transport, 260),
              'official-relay',
            ),
          ),
        changed: () => {},
        log,
      })
      officialHost.setPlan([
        { id: 'main', url: MAIN },
        { id: 'gz-1', url: GZ, name: 'Guangzhou', pin: PIN },
      ])
      officialHost.start()
      officialHost.setToken('host-token')
      cleanups.push(async () => {
        officialHost.stop()
        await server.stop('stopping')
      })
      await expect.poll(() => relays.relay(MAIN).hosts.has(relayId), { timeout: 15_000 }).toBe(true)
      await expect.poll(() => relays.relay(GZ).hosts.has(relayId), { timeout: 15_000 }).toBe(true)

      let clock = 1_000
      let fetchBody = overseasList
      const source = new RegionSource({
        main: MAIN,
        keys: KEYS,
        saved: { signed: overseasList, etag: null, serial: 60 },
        fetchList: async () => ({ status: 200, etag: '"61"', body: fetchBody }),
        changed: () => {
          client.regionsChanged(false)
        },
        log: () => {},
        now: () => clock,
      })
      await source.load()
      const times = new RegionTimes({
        ping: async (region) => {
          clock += region.url === GZ ? 28 : 180
        },
        concurrency: 1,
        changed: () => {},
        now: () => clock,
      })
      const deviceRegions = new DeviceRegions({
        source,
        times,
        pinned: true,
        now: () => clock,
      })

      const dialed: [string, string][] = []
      const drained: string[] = []
      const clientRegions: ClientRegions = {
        hostRegions: async (hostId, value) => {
          const resolved = await deviceRegions.received(
            hostId,
            value as Parameters<DeviceRegions['received']>[1],
          )
          await times.measure(resolved, true)
        },
        ranked: (hostId) => deviceRegions.ranked(hostId),
        preferMessage: () => deviceRegions.prefer(),
        dialed: (url, outcome) => dialed.push([url, outcome]),
        drained: (url) => {
          drained.push(url)
          deviceRegions.drain(url)
        },
        allowed: (urls) => urls,
        isOfficialUrl: (url) => url === MAIN || source.regionByUrl(url) !== null,
        regionId: (url) => source.regionByUrl(url)?.id ?? (url === MAIN ? 'main' : null),
        regionName: (url) => source.regionByUrl(url)?.name ?? null,
        regionNames: (url) => source.regionByUrl(url)?.names ?? null,
        regionRtt: (url) => times.rtt({ url }),
        officialNodes: () =>
          (source.list?.regions ?? []).map((r) => ({
            id: r.id,
            url: r.url,
            name: r.name,
            ...(r.names ? { names: r.names } : {}),
            rtt: times.rtt(r),
          })),
      }

      const hosts = await HostStore.load(tempDir(), log)
      const known = (await hosts.add({
        publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
        name: 'Guangzhou Host',
        platform: 'win32',
        version: '0.1.54',
        addresses: [],
        deviceName: 'Laptop',
        relay: hostRelay,
      }))!

      let token: string | null = 'client-token'
      let changes = 0
      const client = new HostClient({
        key: deviceKey,
        hosts,
        client: { kind: 'desktop', version: '0.1.54', platform: 'win32' },
        name: () => 'Laptop',
        openMainPort: async () => memoryPorts()[0],
        changed: () => {
          changes++
        },
        pairing: () => {},
        log,
        connect: async () => {
          throw new Error('No LAN')
        },
        relay: {
          main: MAIN,
          token: () => token,
          openSocket: relays.openSocket,
          fetchJson: relays.fetchJson,
          regions: clientRegions,
        },
        compareAfterMs: 50,
        timeoutMs: 15_000,
        networkCheckMs: null,
      })
      cleanups.push(() => client.stop())

      // Unlisted bare IP never gets misclassified as own relay unless explicitly declared.
      expect(client.ownRelayUrl(GZ)).toBe(false)
      expect(client.ownRelayUrl('https://198.51.100.9:7443')).toBe(false)

      // Host initially joins over MAIN, hears host-forwarded relay.regions with GZ (missing from
      // local overseas source.list), then moves onto GZ as the faster official regional node.
      client.start()
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection, { timeout: 15_000 })
        .toEqual(
          expect.objectContaining({
            state: 'online',
            relay: GZ,
            region: 'Guangzhou',
            regionNames: { en: 'Guangzhou', 'zh-CN': '广州' },
          }),
        )

      const gzConn = client.list().find((h) => h.id === known.id)!.connection
      expect(gzConn.state === 'online' && 'relay' in gzConn && gzConn.own).toBeUndefined()
      expect(client.ownRelayUrl(GZ)).toBe(false)
      expect(dialed.some(([url, outcome]) => url === GZ && outcome === 'joined')).toBe(true)

      const nodes = client.relayNodes()
      expect(nodes.own).toEqual([])
      expect(nodes.official).toContainEqual({
        id: 'gz-1',
        url: GZ,
        name: 'Guangzhou',
        names: { en: 'Guangzhou', 'zh-CN': '广州' },
        rtt: 28,
        inUse: true,
      })

      // Local signed list later refreshes with updated names for gz-1: online connection metadata
      // updates in place without disconnecting or moving paths.
      const changesBeforeRefresh = changes
      fetchBody = localRefreshedV2
      source.start()
      await source.refresh()
      source.stop()

      expect(changes).toBeGreaterThan(changesBeforeRefresh)
      expect(client.list().find((h) => h.id === known.id)?.connection).toMatchObject({
        state: 'online',
        relay: GZ,
        region: 'Guangzhou CN',
        regionNames: { en: 'Guangzhou CN', 'zh-CN': '广州一区' },
      })

      // Host forwarding an even newer signed list over relay.regions also updates online metadata
      // in place and triggers changed().
      const changesBeforeForwarded = changes
      hostSignedList = hostListV3
      hostRegionsPayload = [{ id: 'gz-1', rtt: 12 }]
      server.regionsChanged()
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection, { timeout: 15_000 })
        .toMatchObject({
          state: 'online',
          relay: GZ,
          region: 'Guangzhou Core',
          regionNames: { en: 'Guangzhou Core', 'zh-CN': '广州核心' },
        })
      expect(changes).toBeGreaterThan(changesBeforeForwarded)

      // Draining the cross-region bare-IP official node triggers regions.drained (not skipped as own).
      relays.relay(GZ).drain()
      await expect.poll(() => drained, { timeout: 15_000 }).toContain(GZ)
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection, { timeout: 15_000 })
        .toMatchObject({ state: 'online', relay: MAIN })

      // Signing out / leaving official relay drops the official session cleanly.
      token = null
      client.leaveRelay()
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection.state, {
          timeout: 15_000,
        })
        .not.toBe('online')
    },
  )

  it(
    'disconnects a cross-region bare-IP official session on leaveRelay() instead of treating it as an own relay',
    { timeout: 30_000 },
    async () => {
      const GZ = 'https://203.0.113.8:7443'
      const t1Key = createPrivateKey({
        key: Buffer.concat([
          Buffer.from('302e020100300506032b657004220420', 'hex'),
          Buffer.from(vectors.regions.key.seed, 'base64url'),
        ]),
        format: 'der',
        type: 'pkcs8',
      })
      const payload = Buffer.from(
        JSON.stringify({
          v: 1,
          serial: 70,
          issuedAt: 1763300000000,
          place: { country: 'CN', asn: 4134 },
          regions: [
            { id: 'main', name: 'Global', url: MAIN, state: 'active' },
            {
              id: 'gz-1',
              name: 'Guangzhou',
              names: { en: 'Guangzhou', 'zh-CN': '广州' },
              url: GZ,
              pin: PIN,
              state: 'active',
            },
          ],
          stun: [],
        }),
      ).toString('base64url')
      const signed = {
        key: 't1',
        payload,
        signature: sign(null, Buffer.from(`${vectors.regions.context}${payload}`), t1Key).toString(
          'base64url',
        ),
      }

      const relays = new FakeRelays()
      relays.accounts.set('host-token', 'account')
      relays.accounts.set('client-token', 'account')
      relays.relay(MAIN).mode = 'down'
      const hostKey = await generateKeyPair()
      const deviceKey = await generateKeyPair()
      const relayKey = await importRelayKey(await newRelaySeed())
      const relayId = await relayHostId(relayKey.publicKey)
      const hostDir = tempDir()
      const devices = await DeviceStore.load(hostDir, log)
      await devices.add({
        publicKey: Buffer.from(deviceKey.publicKey).toString('base64'),
        name: 'Laptop',
        kind: 'desktop',
        platform: 'darwin',
        model: '',
      })
      const server = new RemoteServer({
        staticKey: hostKey,
        devices,
        activity: await ActivityLog.load(hostDir, log),
        pairing: new PairingCodes({
          hostKey: hostKey.publicKey,
          addresses: () => [],
          send: () => {},
        }),
        discovery: new DiscoveryRequests({ send: () => {} }),
        host: { name: 'Guangzhou Host', platform: 'win32', version: '0.1.54' },
        uploads: path.join(hostDir, 'uploads'),
        openAgentPort: async () => memoryPorts()[0],
        relay: () => ({ id: relayId, urls: [MAIN] }),
        changed: () => {},
        log,
      })
      const officialHost = new RelayHost({
        main: MAIN,
        id: relayId,
        key: relayKey,
        openSocket: relays.openSocket,
        fetchInfo: relays.fetchInfo,
        accepted: (socket) =>
          void webSocketTransport(socket, true).then((transport) =>
            server.accept(transport, 'official-relay'),
          ),
        changed: () => {},
        log,
      })
      officialHost.setPlan([{ id: 'gz-1', url: GZ, name: 'Guangzhou', pin: PIN }])
      officialHost.start()
      officialHost.setToken('host-token')
      cleanups.push(async () => {
        officialHost.stop()
        await server.stop('stopping')
      })
      await expect.poll(() => relays.relay(GZ).hosts.has(relayId), { timeout: 15_000 }).toBe(true)

      const source = new RegionSource({
        main: MAIN,
        keys: KEYS,
        fetchList: async () => ({ status: 304, etag: null, body: null }),
        changed: () => {},
        log: () => {},
      })
      const times = new RegionTimes({ ping: async () => {}, changed: () => {} })
      const deviceRegions = new DeviceRegions({ source, times, pinned: true })
      const hosts = await HostStore.load(tempDir(), log)
      const known = (await hosts.add({
        publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
        name: 'Guangzhou Host',
        platform: 'win32',
        version: '0.1.54',
        addresses: [],
        deviceName: 'Laptop',
        relay: { id: relayId, urls: [MAIN] },
      }))!

      // Seed host-forwarded regions without loading a local source.list at all.
      await deviceRegions.received(known.id, {
        type: 'relay.regions',
        list: signed,
        regions: [{ id: 'gz-1', rtt: 15 }],
      })

      let token: string | null = 'client-token'
      const client = new HostClient({
        key: deviceKey,
        hosts,
        client: { kind: 'desktop', version: '0.1.54', platform: 'win32' },
        name: () => 'Laptop',
        openMainPort: async () => memoryPorts()[0],
        changed: () => {},
        pairing: () => {},
        log,
        connect: async () => {
          throw new Error('No LAN')
        },
        relay: {
          main: MAIN,
          token: () => token,
          openSocket: relays.openSocket,
          fetchJson: relays.fetchJson,
          regions: {
            hostRegions: async () => {},
            ranked: (hostId) => deviceRegions.ranked(hostId),
            preferMessage: () => null,
            dialed: () => {},
            drained: () => {},
            allowed: (urls) => urls,
            isOfficialUrl: (url) => source.regionByUrl(url) !== null,
            regionName: (url) => source.regionByUrl(url)?.name ?? null,
            regionNames: (url) => source.regionByUrl(url)?.names ?? null,
          },
        },
        timeoutMs: 5_000,
        networkCheckMs: null,
      })
      cleanups.push(() => client.stop())

      client.start()
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection, { timeout: 15_000 })
        .toMatchObject({
          state: 'online',
          relay: GZ,
          region: 'Guangzhou',
          regionNames: { en: 'Guangzhou', 'zh-CN': '广州' },
        })
      const conn = client.list().find((h) => h.id === known.id)!.connection
      expect(conn.state === 'online' && 'relay' in conn && conn.own).toBeUndefined()

      // Leaving Kettu relay must tear down the bare-IP official node session.
      token = null
      client.leaveRelay()
      await expect
        .poll(() => client.list().find((h) => h.id === known.id)?.connection.state, {
          timeout: 15_000,
        })
        .not.toBe('online')
    },
  )
})
