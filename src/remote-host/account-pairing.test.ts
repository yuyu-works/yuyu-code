// Pairing with a host of the same Kettu account end to end: the host on the test relay with its
// profile, this computer's client listing it and pairing with it through the relay.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expiryKey } from '@shared/subscription-expiry'
import { expiryMessage } from '../agent-host/subscription-notices'
import { Channel } from '@shared/remote/channel'
import {
  DISCOVER_PROLOGUE,
  accountComputers,
  attachClientKinds,
  DISCOVERY_COOLDOWN_MS,
  discoveryNonce,
  parsePairCommit,
  parsePairReveal,
  parseReverseHost,
  revealMatches,
  type DiscoveryRequestEvent,
  type ReverseGrant,
  type ReverseHost,
} from '@shared/remote/discovery'
import type { PortDevice } from '@shared/remote/device'
import { FakeRelays } from '@shared/remote/fake-relay'
import { hostDisplayName, type HostPairingState } from '@shared/remote/hosts'
import { Handshake, generateKeyPair } from '@shared/remote/noise'
import {
  BROWSER_FEATURE,
  COMMAND_REFS_FEATURE,
  PROTOCOL_VERSION,
  parseHello,
  type Welcome,
} from '@shared/remote/protocol'
import {
  decodeRelayBytes,
  encodeRelayBytes,
  hostProfile,
  importRelayKey,
  newRelaySeed,
  relayHostId,
} from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import type { Transport } from '@shared/remote/transport'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import type { TwoWayPrompt } from '@shared/remote/two-way'
import { TwoWayPairing } from './two-way'
import { ActivityLog } from './activity'
import { HostClient } from './client'
import { DeviceStore } from './devices'
import { DiscoveryRequests } from './discovery'
import { HostStore } from './hosts'
import { Outbox } from './outbox'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { memoryPorts } from './testing/memory'

const MAIN = 'https://relay.test'
// A busy machine takes seconds over a handshake; a poll ends as soon as it holds.
const POLL = { timeout: 15_000 }

const log = (): void => {}
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-account-pairing-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

/**
 * `reverse`: the host is a desktop app, whose own client takes the laptop's host. `laptopRelay`:
 * the relay the laptop's own host serves through, the Kettu relay unless given.
 */
async function setup(
  laptopToken = 'laptop-token',
  options: {
    reverse?: boolean
    laptopRelay?: { urls: string[]; pin?: string }
    hostName?: string
    systemName?: string
    hostDeviceId?: string
    hostClientId?: string | null
    relayClientId?: string
  } = {},
) {
  const relays = new FakeRelays()
  relays.accounts.set('host-token', 'account')
  relays.accounts.set('laptop-token', 'account')
  relays.accounts.set('stranger-token', 'another account')
  if (options.relayClientId) relays.clientIds.set('host-token', options.relayClientId)

  const hostDir = tempDir()
  const hostKey = await generateKeyPair()
  const relayKey = await importRelayKey(await newRelaySeed())
  const relayId = await relayHostId(relayKey.publicKey)
  const events: DiscoveryRequestEvent[] = []
  const discovery = new DiscoveryRequests({ send: (event) => events.push(event) })
  const studioKey = await generateKeyPair()
  const studioHosts = await HostStore.load(hostDir, log)
  const studioClient = new HostClient({
    key: studioKey,
    hosts: studioHosts,
    client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26' },
    name: () => 'Studio',
    changed: () => {},
    pairing: () => {},
    log,
    account: () => 'account',
    relay: {
      main: MAIN,
      token: () => 'host-token',
      openSocket: relays.openSocket,
      fetchJson: relays.fetchJson,
    },
    timeoutMs: 15_000,
  })
  cleanups.push(() => studioClient.stop())
  const agents: ReturnType<typeof memoryPorts>[1][] = []
  const server: RemoteServer = new RemoteServer({
    staticKey: hostKey,
    devices: await DeviceStore.load(hostDir, log),
    activity: await ActivityLog.load(hostDir, log),
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    discovery,
    host: {
      name: options.hostName ?? 'Studio',
      platform: 'darwin',
      version: '0.0.0-test',
      ...(options.systemName ? { systemName: options.systemName } : {}),
      ...(options.hostDeviceId ? { deviceId: options.hostDeviceId } : {}),
    },
    uploads: path.join(hostDir, 'uploads'),
    openAgentPort: async () => {
      const [bridge, agent] = memoryPorts()
      agents.push(agent)
      return bridge
    },
    account: () => 'account',
    ...(options.hostClientId !== undefined ? { clientId: () => options.hostClientId ?? null } : {}),
    relay: () => ({ id: relayId, urls: [MAIN] }),
    relayId: () => relayId,
    reverseHosts: () => options.reverse === true,
    admin: async (_, method, params) => {
      const host = method === 'remote.addReverseHost' ? parseReverseHost(params) : null
      if (!host) return { error: { code: 'invalid_params', message: 'Not this call' } }
      const grant = await studioClient.addReverseHost(host)
      return grant ? { result: grant } : { error: { code: 'unavailable', message: 'Not kept' } }
    },
    changed: () => {},
    log,
  })
  const relay = new RelayHost({
    main: MAIN,
    id: relayId,
    key: relayKey,
    openSocket: relays.openSocket,
    fetchInfo: relays.fetchInfo,
    accepted: (socket) =>
      void webSocketTransport(socket, true).then((transport) =>
        server.accept(transport, 'official-relay'),
      ),
    profile: () =>
      discovery.on ? hostProfile(hostKey.publicKey, server.options.host.name, 'darwin') : null,
    changed: () => {},
    log,
  })
  relay.start()
  relay.setToken('host-token')
  discovery.setEnabled(true)
  relay.profileChanged()
  cleanups.push(async () => {
    relay.stop()
    await server.stop('stopping')
  })

  const states: HostPairingState[] = []
  // The laptop's own host, which the reverse grant hands the host.
  const laptopHost: ReverseHost = {
    relayId: await relayHostId((await importRelayKey(await newRelaySeed())).publicKey),
    publicKey: base64((await generateKeyPair()).publicKey),
    name: 'Laptop',
    platform: 'darwin',
    relays: options.laptopRelay?.urls ?? [MAIN],
    ...(options.laptopRelay?.pin ? { pin: options.laptopRelay.pin } : {}),
    version: '1.0.0',
  }
  const grants: ReverseGrant[] = []
  const client = new HostClient({
    key: await generateKeyPair(),
    hosts: await HostStore.load(tempDir(), log),
    client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
    name: () => 'Laptop',
    changed: () => {},
    pairing: (_, state) => states.push(state),
    log,
    reverse: {
      own: () => laptopHost,
      grant: async (grant) => {
        grants.push(grant)
        return true
      },
    },
    relay: {
      main: MAIN,
      token: () => laptopToken,
      openSocket: relays.openSocket,
      fetchJson: relays.fetchJson,
    },
    timeoutMs: 15_000,
  })
  cleanups.push(() => client.stop())
  await expect.poll(() => relays.relay(MAIN).hosts.get(relayId)?.profile, POLL).toBeTruthy()
  return {
    relays,
    relay,
    relayId,
    hostKey,
    server,
    discovery,
    events,
    client,
    states,
    studioKey,
    hostDir,
    studioHosts,
    studioClient,
    agents,
    laptopHost,
    grants,
  }
}

describe('pairing with a host of the account through the relay', { timeout: 60_000 }, () => {
  it('lists the host, shows the same code on both sides, and adds it once both say yes', async () => {
    const t = await setup()
    t.client.options.account = () => 'account'
    const publicKey = Buffer.from(t.hostKey.publicKey).toString('base64')
    expect(await t.client.discover(null)).toEqual({
      state: 'ok',
      hosts: [{ relayId: t.relayId, publicKey, name: 'Studio', platform: 'darwin' }],
    })
    // This computer's own host is not one to pair with.
    expect(await t.client.discover(publicKey)).toEqual({ state: 'ok', hosts: [] })

    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    const asked = t.events[0]!.request
    const compared = t.states.at(-1)!
    if (asked.state !== 'confirm' || compared.state !== 'compare') throw new Error('Not asked')
    // Both sides worked the code out of the same exchange.
    expect(compared).toEqual({
      state: 'compare',
      code: asked.code,
      matched: false,
      transcript: asked.transcript,
    })
    expect(asked.device).toMatchObject({ name: 'Laptop', model: 'MacBook Air', kind: 'desktop' })

    t.client.matchPairing(1, true)
    expect(t.states.at(-1)).toMatchObject({ state: 'compare', code: asked.code, matched: true })
    t.discovery.answer(1, true, 'Laptop')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
    const added = t.states.at(-1)!
    expect(added).toMatchObject({
      state: 'added',
      discoveredAccount: 'account',
      host: { publicKey, name: 'Studio', relay: { id: t.relayId, urls: [MAIN] } },
    })
    // Paired now, it is no longer listed.
    expect(await t.client.discover(null)).toEqual({ state: 'ok', hosts: [] })
  })

  it('updates the device name when re-approved before confirmation and propagates re-adds to the client', async () => {
    const t = await setup()
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)

    // Owner mistypes the name before the device confirms, then corrects it via `requests add`.
    expect(t.discovery.answer(1, true, 'Wrong Laptop')).toBe(true)
    expect(t.discovery.answer(1, true, 'Work Laptop')).toBe(true)
    t.client.matchPairing(1, true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
    const added = t.states.at(-1)!
    if (added.state !== 'added') throw new Error('Not added')
    expect(added.host.deviceName).toBe('Work Laptop')

    // Re-adding the same paired device under another name notifies the live client session.
    const paired = t.server.options.devices.list()[0]!
    expect(paired.name).toBe('Work Laptop')
    await t.server.addDevice(
      {
        publicKey: paired.publicKey,
        name: 'Studio Laptop',
        kind: paired.kind,
        platform: paired.platform,
        model: paired.model,
        account: paired.account,
      },
      'account',
    )
    await expect
      .poll(() => t.client.statusOf(added.host.id)?.deviceName, POLL)
      .toBe('Studio Laptop')
  })

  it('ends when this computer says the codes differ, and the host hears it', async () => {
    const t = await setup()
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, false)
    expect(t.states.at(-1)).toEqual({ state: 'failed', reason: 'void' })
    await expect
      .poll(() => t.events.at(-1)?.request, POLL)
      .toEqual({
        state: 'closed',
        reason: 'cancelled',
      })
  })

  it("lists nothing of another account's hosts, and a host off the list is offline", async () => {
    const t = await setup('stranger-token')
    expect(await t.client.discover(null)).toEqual({ state: 'ok', hosts: [] })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect
      .poll(() => t.states.at(-1), POLL)
      .toEqual({ state: 'failed', reason: 'host_offline' })
  })

  it('takes the host off the list once it no longer lets devices find it', async () => {
    const t = await setup()
    t.discovery.setEnabled(false)
    t.relay.profileChanged()
    await expect.poll(() => t.relays.relay(MAIN).hosts.get(t.relayId)?.profile, POLL).toBeNull()
    expect(await t.client.discover(null)).toEqual({ state: 'ok', hosts: [] })
  })

  it('lets a desktop host use this computer too once added, with no second code', async () => {
    const t = await setup('laptop-token', { reverse: true })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
    expect(t.states.at(-1)).toMatchObject({ state: 'added', reverse: 'added' })
    expect(t.grants).toEqual([
      { deviceKey: base64(t.studioKey.publicKey), name: 'Studio', platform: 'macOS 26' },
    ])
    expect(t.studioHosts.list()).toEqual([
      expect.objectContaining({
        publicKey: t.laptopHost.publicKey,
        name: 'Laptop',
        relay: { id: t.laptopHost.relayId, urls: [MAIN] },
        account: 'account',
      }),
    ])
  })

  it('says a host that cannot use this computer back does not, and grants nothing', async () => {
    const t = await setup()
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
    expect(t.states.at(-1)).toMatchObject({ state: 'added', reverse: 'unsupported' })
    expect(t.grants).toEqual([])
    expect(t.studioHosts.list()).toEqual([])
  })

  it("keeps the pin of this computer's own relay at an IP address for the host it lets in", async () => {
    const pin = encodeRelayBytes(new Uint8Array(32).fill(7))
    const own = 'https://203.0.113.7:8443'
    const t = await setup('laptop-token', { reverse: true, laptopRelay: { urls: [own], pin } })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
    expect(t.states.at(-1)).toMatchObject({ state: 'added', reverse: 'added' })
    expect(t.studioHosts.list()).toEqual([
      expect.objectContaining({
        publicKey: t.laptopHost.publicKey,
        relay: { id: t.laptopHost.relayId, urls: [own], pin },
      }),
    ])
  })

  it('converges without a ghost computer after a paired host is renamed', async () => {
    const family = '550e8400-e29b-41d4-a716-446655440000'
    const t = await setup('laptop-token', {
      hostName: 'Miyuu-mini.local',
      systemName: 'Miyuu-mini.local',
      hostClientId: family,
    })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')

    // Host renames itself and refreshes its relay profile while connected.
    t.server.setHostName('mini')
    t.relay.profileChanged()
    await expect
      .poll(() => t.relays.relay(MAIN).hosts.get(t.relayId)?.profile?.name, POLL)
      .toBe('mini')
    await expect.poll(() => t.client.list()[0]?.name, POLL).toBe('mini')

    const known = t.client.list().filter((host) => !host.removed)
    expect(known[0]).toMatchObject({
      name: 'mini',
      systemName: 'Miyuu-mini.local',
      clientId: family,
      aliases: ['Miyuu-mini.local'],
    })

    const discovered = await t.client.discover(null)
    expect(discovered).toEqual({ state: 'ok', hosts: [] })
    const now = Date.now()
    const computers = accountComputers({
      listed: discovered.state === 'ok' ? discovered.hosts : [],
      known,
      clients: [
        {
          id: family,
          kind: 'desktop',
          name: 'Miyuu-mini.local',
          os: 'macOS 26.1',
          lastUsedAt: now - 30_000,
          current: false,
        },
      ],
      account: 'account',
      now,
    })
    expect(computers).toEqual([{ name: 'mini', platform: 'darwin', state: 'added' }])
  })

  it('clears a stale local displayName when a host broadcasts host.renamed and preserves systemName', async () => {
    const t = await setup('laptop-token', {
      hostName: 'AmigoerdeMac-Mini.local',
      systemName: 'AmigoerdeMac-Mini.local',
      hostDeviceId: 'ab'.repeat(16),
    })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')

    const hostId = t.client.list()[0].id
    expect(t.client.list()[0].systemName).toBe('AmigoerdeMac-Mini.local')
    expect(t.client.list()[0].deviceId).toBe('ab'.repeat(16))

    // Simulate a legacy desktop-only local alias, then receive a canonical host.renamed broadcast.
    expect(t.client.setDisplayName(hostId, 'Old Local Alias')).toBe(true)
    expect(t.client.list()[0].displayName).toBe('Old Local Alias')

    t.server.setHostName('amigoer')
    await expect.poll(() => t.client.list()[0]?.name, POLL).toBe('amigoer')
    expect(t.client.list()[0]).toMatchObject({
      name: 'amigoer',
      systemName: 'AmigoerdeMac-Mini.local',
    })
    expect(t.client.list()[0].displayName).toBeUndefined()
    expect(t.client.list()[0].aliases).toEqual(
      expect.arrayContaining(['AmigoerdeMac-Mini.local', 'Old Local Alias']),
    )
  })

  it('converges without a ghost computer when a host was renamed before pairing', async () => {
    const family = '660e8400-e29b-41d4-a716-446655440000'
    const t = await setup('laptop-token', {
      hostName: 'mini',
      systemName: 'Miyuu-mini.local',
      hostClientId: family,
    })
    t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => t.events.length, POLL).toBe(1)
    t.client.matchPairing(1, true)
    expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
    await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')

    const known = t.client.list().filter((host) => !host.removed)
    expect(known[0]).toMatchObject({
      name: 'mini',
      systemName: 'Miyuu-mini.local',
      clientId: family,
      aliases: ['Miyuu-mini.local'],
    })
    const now = Date.now()
    const computers = accountComputers({
      listed: [],
      known,
      clients: [
        {
          id: family,
          kind: 'desktop',
          name: 'Miyuu-mini.local',
          os: 'macOS 26.1',
          lastUsedAt: now - 10_000,
          current: false,
        },
      ],
      account: 'account',
      now,
    })
    expect(computers).toEqual([{ name: 'mini', platform: 'darwin', state: 'added' }])
  })

  it('deduplicates an unpaired renamed host end-to-end when relay lists its clientId', async () => {
    const family = '770e8400-e29b-41d4-a716-446655440000'
    const t = await setup('laptop-token', {
      hostName: 'company-windows',
      systemName: 'DESKTOP-0N667TT',
      hostClientId: family,
      relayClientId: family,
    })

    const discovered = await t.client.discover(null)
    expect(discovered).toEqual({
      state: 'ok',
      hosts: [
        {
          relayId: t.relayId,
          publicKey: base64(t.hostKey.publicKey),
          name: 'company-windows',
          platform: 'darwin',
          clientId: family,
        },
      ],
    })
    if (discovered.state !== 'ok') throw new Error('Expected ok discovery result')

    const now = Date.now()
    const clients = [
      {
        id: family,
        kind: 'desktop',
        name: 'DESKTOP-0N667TT',
        os: 'Windows 11',
        lastUsedAt: now - 15_000,
        current: false,
      },
    ]
    expect(
      accountComputers({
        listed: discovered.hosts,
        known: [],
        clients,
        account: 'account',
        now,
      }),
    ).toEqual([])
    expect(attachClientKinds(discovered.hosts, clients)).toEqual([
      { ...discovered.hosts[0], kind: 'desktop' },
    ])
  })

  it('无头 daemon 出向连接不上报 BROWSER_FEATURE，且支持与桌面端双向反向配对', async () => {
    const relays = new FakeRelays()
    relays.accounts.set('daemon-token', 'account')
    relays.accounts.set('desktop-token', 'account')

    // 1. 构建无头 daemon 主机（含入向 server + 出向 browser: false 的 HostClient）
    const daemonDir = tempDir()
    const daemonHostKey = await generateKeyPair()
    const daemonRelayKey = await importRelayKey(await newRelaySeed())
    const daemonRelayId = await relayHostId(daemonRelayKey.publicKey)
    const daemonEvents: DiscoveryRequestEvent[] = []
    const daemonDiscovery = new DiscoveryRequests({ send: (event) => daemonEvents.push(event) })
    const daemonDeviceKey = await generateKeyPair()
    const daemonHosts = await HostStore.load(tempDir(), log)
    const daemonClient = new HostClient({
      key: daemonDeviceKey,
      hosts: daemonHosts,
      client: { kind: 'daemon', version: '1.0.0', platform: 'Linux' },
      browser: false,
      name: () => 'BuildBox',
      changed: () => {},
      pairing: () => {},
      log,
      account: () => 'account',
      relay: {
        main: MAIN,
        token: () => 'daemon-token',
        openSocket: relays.openSocket,
        fetchJson: relays.fetchJson,
      },
      timeoutMs: 15_000,
    })
    cleanups.push(() => daemonClient.stop())

    // 校验无头 daemon 客户端的 hello 能力位不包含 BROWSER_FEATURE，而默认桌面端仍包含
    expect(daemonClient.hello().features).not.toContain(BROWSER_FEATURE)
    expect(daemonClient.hello().client.kind).toBe('daemon')

    const daemonServer = new RemoteServer({
      staticKey: daemonHostKey,
      devices: await DeviceStore.load(daemonDir, log),
      activity: await ActivityLog.load(daemonDir, log),
      pairing: new PairingCodes({
        hostKey: daemonHostKey.publicKey,
        addresses: () => [],
        send: () => {},
      }),
      discovery: daemonDiscovery,
      host: { name: 'BuildBox', platform: 'linux', version: '1.0.0' },
      uploads: path.join(daemonDir, 'uploads'),
      openAgentPort: async () => memoryPorts()[0],
      account: () => 'account',
      relay: () => ({ id: daemonRelayId, urls: [MAIN] }),
      relayId: () => daemonRelayId,
      reverseHosts: () => true,
      admin: async (_, method, params) => {
        const host = method === 'remote.addReverseHost' ? parseReverseHost(params) : null
        if (!host) return { error: { code: 'invalid_params', message: 'Not this call' } }
        const grant = await daemonClient.addReverseHost(host)
        return grant ? { result: grant } : { error: { code: 'unavailable', message: 'Not kept' } }
      },
      changed: () => {},
      log,
    })
    const daemonRelay = new RelayHost({
      main: MAIN,
      id: daemonRelayId,
      key: daemonRelayKey,
      openSocket: relays.openSocket,
      fetchInfo: relays.fetchInfo,
      accepted: (socket) =>
        void webSocketTransport(socket, true).then((transport) =>
          daemonServer.accept(transport, 'official-relay'),
        ),
      profile: () =>
        daemonDiscovery.on
          ? hostProfile(daemonHostKey.publicKey, daemonServer.options.host.name, 'linux')
          : null,
      changed: () => {},
      log,
    })
    daemonRelay.start()
    daemonRelay.setToken('daemon-token')
    daemonDiscovery.setEnabled(true)
    daemonRelay.profileChanged()
    cleanups.push(async () => {
      daemonRelay.stop()
      await daemonServer.stop('stopping')
    })
    await expect.poll(() => relays.relay(MAIN).hosts.get(daemonRelayId)?.profile, POLL).toBeTruthy()

    // 2. 桌面端连接该 daemon 并勾选 reverse: true 发起双向配对
    const desktopStates: HostPairingState[] = []
    const desktopGrants: ReverseGrant[] = []
    const desktopReverseHost: ReverseHost = {
      relayId: await relayHostId((await importRelayKey(await newRelaySeed())).publicKey),
      publicKey: base64((await generateKeyPair()).publicKey),
      name: 'MacBook',
      platform: 'darwin',
      relays: [MAIN],
      version: '1.0.0',
    }
    const desktopClient = new HostClient({
      key: await generateKeyPair(),
      hosts: await HostStore.load(tempDir(), log),
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      name: () => 'MacBook',
      changed: () => {},
      pairing: (_, state) => desktopStates.push(state),
      log,
      reverse: {
        own: () => desktopReverseHost,
        grant: async (grant) => {
          desktopGrants.push(grant)
          return true
        },
      },
      relay: {
        main: MAIN,
        token: () => 'desktop-token',
        openSocket: relays.openSocket,
        fetchJson: relays.fetchJson,
      },
      timeoutMs: 15_000,
    })
    cleanups.push(() => desktopClient.stop())
    expect(desktopClient.hello().features).toContain(BROWSER_FEATURE)
    expect(desktopClient.hello().features).toContain(COMMAND_REFS_FEATURE)

    desktopClient.pairDiscovered(1, daemonRelayId, null, 'MacBook Pro')
    await expect.poll(() => desktopStates.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => daemonEvents.length, POLL).toBe(1)

    // 桌面端确认一致并请求双向互加，daemon 侧同意添加
    desktopClient.matchPairing(1, true, true)
    daemonDiscovery.answer(1, true, 'MacBook')
    await expect.poll(() => desktopStates.at(-1)?.state, POLL).toBe('added')

    // 双方互加成功：桌面端收到 daemon 的设备公钥，daemon 的 HostStore 保存了桌面端主机
    expect(desktopStates.at(-1)).toMatchObject({ state: 'added', reverse: 'added' })
    expect(desktopGrants).toEqual([
      {
        deviceKey: base64(daemonDeviceKey.publicKey),
        name: 'BuildBox',
        platform: 'Linux',
      },
    ])
    expect(daemonHosts.list()).toHaveLength(1)
    expect(daemonHosts.list()[0]).toMatchObject({
      name: 'MacBook',
      publicKey: desktopReverseHost.publicKey,
    })
  })

  it('supports account-free discovery and 6-digit pairing over a self-hosted own relay', async () => {
    const OWN = 'https://own.example.com'
    const ACCESS_KEY = 'krk_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
    const relays = new FakeRelays()
    relays.relay(OWN).useAccessKey(ACCESS_KEY, true)

    const hostDir = tempDir()
    const hostKey = await generateKeyPair()
    const relayKey = await importRelayKey(await newRelaySeed())
    const relayId = await relayHostId(relayKey.publicKey)
    const events: DiscoveryRequestEvent[] = []
    const discovery = new DiscoveryRequests({ send: (event) => events.push(event) })
    discovery.setEnabled(true)

    const server = new RemoteServer({
      staticKey: hostKey,
      devices: await DeviceStore.load(hostDir, log),
      activity: await ActivityLog.load(hostDir, log),
      pairing: new PairingCodes({
        hostKey: hostKey.publicKey,
        addresses: () => [],
        send: () => {},
      }),
      discovery,
      host: { name: 'HomeNAS', platform: 'linux', version: '0.1.56' },
      uploads: path.join(hostDir, 'uploads'),
      openAgentPort: async () => memoryPorts()[0],
      account: () => null,
      relay: () => ({ id: relayId, urls: [], own: { url: OWN } }),
      relayId: () => relayId,
      changed: () => {},
      log,
    })
    cleanups.push(() => server.stop('stopping'))

    const ownHost = new RelayHost({
      main: OWN,
      own: { id: 'own', url: OWN },
      id: relayId,
      key: relayKey,
      openSocket: relays.openSocket,
      fetchInfo: relays.fetchInfo,
      accepted: (socket) =>
        void webSocketTransport(socket, true).then(
          (transport) => server.accept(transport, 'official-relay'),
          () => {},
        ),
      profile: () => (discovery.on ? hostProfile(hostKey.publicKey, 'HomeNAS', 'linux') : null),
      changed: () => {},
      log,
    })
    ownHost.start()
    ownHost.setToken(ACCESS_KEY)
    cleanups.push(() => ownHost.stop())
    await expect
      .poll(() => relays.relay(OWN).hosts.get(relayId)?.profile?.name, POLL)
      .toBe('HomeNAS')

    // 未登录任何官方 Kettu 账号（token = null, account = null），仅凭自建中继配置即可发现并完成 6 位码配对。
    const unauthorizedCalls: string[] = []
    const states: HostPairingState[] = []
    const clientHosts = await HostStore.load(tempDir(), log)
    const client = new HostClient({
      key: await generateKeyPair(),
      hosts: clientHosts,
      client: { kind: 'desktop', version: '0.1.56', platform: 'macOS 26' },
      name: () => 'MacBook',
      account: () => null,
      changed: () => {},
      pairing: (_id, state) => states.push(state),
      log,
      relay: {
        main: MAIN,
        token: () => null,
        ownRelay: () => ({ url: OWN, pin: null, key: ACCESS_KEY }),
        openSocket: relays.openSocket,
        fetchJson: relays.fetchJson,
        unauthorized: (tok) => unauthorizedCalls.push(tok),
      },
      timeoutMs: 15_000,
    })
    cleanups.push(() => client.stop())

    const discovered = await client.discover(null)
    expect(discovered).toEqual({
      state: 'ok',
      hosts: [
        {
          relayId,
          publicKey: base64(hostKey.publicKey),
          name: 'HomeNAS',
          platform: 'linux',
          ownRelay: OWN,
        },
      ],
    })

    client.setAllowedRelayOrigins([])
    expect(await client.discover(null)).toEqual({ state: 'signed_out' })
    client.pairDiscovered(2, relayId, null, 'MacBook Pro')
    await expect
      .poll(() => states.at(-1), POLL)
      .toEqual({
        state: 'failed',
        reason: 'relay_not_allowed',
      })
    client.setAllowedRelayOrigins(undefined)
    states.length = 0
    client.pairDiscovered(1, relayId, null, 'MacBook Pro')
    await expect.poll(() => states.at(-1)?.state, POLL).toBe('compare')
    await expect.poll(() => events.length, POLL).toBe(1)
    const deviceStep = states.at(-1)!
    const hostEvent = events[0]!
    expect(deviceStep.state === 'compare' && hostEvent.request.state === 'confirm').toBe(true)
    if (deviceStep.state === 'compare' && hostEvent.request.state === 'confirm') {
      expect(deviceStep.code).toBe(hostEvent.request.code)
    }

    client.matchPairing(1, true)
    discovery.answer(1, true, 'MacBook')
    await expect.poll(() => states.at(-1)?.state, POLL).toBe('added')
    // 设备连接自建中继时严格不发令牌，官方中继零请求，且不会误触发 unauthorized。
    expect(relays.relay(OWN).deviceTokens).toEqual([null])
    expect(relays.relay(MAIN).sockets).toHaveLength(0)
    expect(unauthorizedCalls).toEqual([])
    expect(clientHosts.list()[0]?.relay?.own).toEqual({ url: OWN })
    expect(states.at(-1)).not.toHaveProperty('discoveredAccount')
  })
})

async function pairedDesktops(options: { legacy?: boolean; timeoutMs?: number } = {}) {
  const t = await setup('laptop-token', { reverse: true })
  const dir = tempDir()
  const key = await generateKeyPair()
  const relayKey = await importRelayKey(await newRelaySeed())
  const id = await relayHostId(relayKey.publicKey)
  const laptop = new RemoteServer({
    staticKey: key,
    devices: await DeviceStore.load(dir, log),
    activity: await ActivityLog.load(dir, log),
    pairing: new PairingCodes({ hostKey: key.publicKey, addresses: () => [], send: () => {} }),
    host: { name: 'Laptop', platform: 'darwin', version: '1.0.0' },
    uploads: path.join(dir, 'uploads'),
    openAgentPort: async () => memoryPorts()[0],
    account: () => 'account',
    relay: () => ({ id, urls: [MAIN] }),
    relayId: () => id,
    changed: () => {},
    log,
  })
  const relay = new RelayHost({
    main: MAIN,
    id,
    key: relayKey,
    openSocket: t.relays.openSocket,
    fetchInfo: t.relays.fetchInfo,
    accepted: (socket) =>
      void webSocketTransport(socket, true).then((transport) =>
        laptop.accept(transport, 'official-relay'),
      ),
    changed: () => {},
    log,
  })
  relay.start()
  relay.setToken('laptop-token')
  cleanups.push(async () => {
    relay.stop()
    await laptop.stop('stopping')
  })
  const prompts: TwoWayPrompt[] = []
  const prompt = (value: TwoWayPrompt | null) => {
    if (value) prompts.push(value)
  }
  const a = new TwoWayPairing({
    server: () => laptop,
    client: () => t.client,
    prompt,
    own: () => ({ ...t.laptopHost, publicKey: base64(key.publicKey), relayId: id }),
    timeoutMs: options.timeoutMs,
  })
  const b = new TwoWayPairing({
    server: () => t.server,
    client: () => t.studioClient,
    prompt,
    own: () => null,
  })
  laptop.options.twoWay = t.client.options.twoWay = a
  if (!options.legacy) t.server.options.twoWay = t.studioClient.options.twoWay = b
  t.client.pairDiscovered(1, t.relayId, null, 'MacBook Air')
  await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('compare')
  t.client.matchPairing(1, true)
  await expect.poll(() => t.events.length, POLL).toBeGreaterThan(0)
  expect(t.discovery.answer(1, true, 'Laptop')).toBe(true)
  await expect.poll(() => t.states.at(-1)?.state, POLL).toBe('added')
  const host = { kind: 'host', id: t.client.list()[0]!.id } as const
  const device = { kind: 'device', id: t.server.options.devices.list()[0]!.id } as const
  const oneWay = () => {
    expect(t.server.online()).toEqual([device.id])
    expect(t.server.options.devices.get(device.id)?.twoWayHostId).toBeUndefined()
    expect(t.client.statusOf(host.id)?.connection.state).toBe('online')
    expect(t.studioHosts.list()).toEqual([])
    expect(laptop.options.devices.list()).toEqual([])
  }
  oneWay()
  const reconnected = async () => {
    await expect.poll(() => t.agents.length, POLL).toBeGreaterThan(1)
    await expect.poll(() => t.client.statusOf(host.id)?.connection.state, POLL).toBe('online')
  }
  return {
    ...t,
    a,
    b,
    laptop,
    dir,
    host,
    device,
    prompts,
    oneWay,
    reconnected,
    reverseRelay: relay,
  }
}

// Copy only the two completed snapshots, not temporary files or subsequent rollback writes.
function snapshotPairing(from: string, to: string): void {
  mkdirSync(path.join(to, 'remote'))
  for (const file of ['devices.json', 'hosts.json']) {
    copyFileSync(path.join(from, 'remote', file), path.join(to, 'remote', file))
  }
}

async function restartStudio(t: Awaited<ReturnType<typeof pairedDesktops>>, dir: string) {
  const hosts = await HostStore.load(dir, log)
  const devices = await DeviceStore.load(dir, log)
  const client = new HostClient({ ...t.studioClient.options, hosts })
  const server = new RemoteServer({
    ...t.server.options,
    devices,
    activity: await ActivityLog.load(dir, log),
  })
  const pairing = new TwoWayPairing({
    client: () => client,
    server: () => server,
    prompt: () => {},
    own: () => null,
  })
  client.options.twoWay = server.options.twoWay = pairing
  cleanups.push(async () => {
    await client.stop()
    await server.stop('stopping')
  })
  client.start()
  await pairing.reconcile()
  return { client, devices }
}

describe('two-way desktop authorization', { timeout: 60_000 }, () => {
  it('reopens the original agent port with the confirmed host ID', async () => {
    const t = await pairedDesktops()
    const open = vi.spyOn(t.server.options, 'openAgentPort')
    const closed = vi.fn()
    t.agents[0]!.onClose(closed)
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    expect(open).not.toHaveBeenCalled()
    expect(closed).not.toHaveBeenCalled()
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    const hostId = t.studioClient.list()[0]!.id
    await expect.poll(() => closed.mock.calls.length, POLL).toBe(1)
    await expect
      .poll(() => open.mock.calls.at(-1)?.[0], POLL)
      .toMatchObject({
        id: t.device.id,
        hostId,
      })
    await expect.poll(() => t.client.statusOf(t.host.id)?.connection.state, POLL).toBe('online')
  })

  it.each(['host', 'device'] as const)(
    'requires both local approvals from %s and revokes both grants',
    async (kind) => {
      const t = await pairedDesktops()
      const result = kind === 'host' ? t.a.request(t.host) : t.b.request(t.device)
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      const approving = kind === 'host' ? t.b : t.a
      const prompt = t.prompts[0]!
      expect(prompt).toMatchObject(
        kind === 'host' ? { kind: 'device', name: 'Laptop' } : { kind: 'host', name: 'Studio' },
      )
      approving.answer('unrelated', true)
      t.oneWay()
      approving.answer(prompt.requestId, true)
      expect(await result).toBe('added')
      await expect.poll(() => t.laptop.online().length, POLL).toBe(1)
      await expect.poll(() => t.studioClient.list()[0]?.connection.state, POLL).toBe('online')
      expect(t.laptop.options.devices.list()[0]?.twoWayHostId).toBe(t.host.id)
      expect(t.server.options.devices.get(t.device.id)?.twoWayHostId).toBe(
        t.studioClient.list()[0]?.id,
      )
      await t.reconnected()
      const revoking = kind === 'host' ? t.laptop : t.server
      expect(await revoking.removeDevice(revoking.online()[0]!)).toBe(true)
      await expect
        .poll(
          () => [
            t.client.list(),
            t.studioClient.list(),
            t.server.online(),
            t.laptop.online(),
            t.server.options.devices.list(),
            t.laptop.options.devices.list(),
          ],
          POLL,
        )
        .toEqual([[], [], [], [], [], []])
    },
  )

  it.each(['deadline', 'before done', 'after done'] as const)(
    'keeps the original grant across the commit boundary (%s)',
    async (when) => {
      const t = await pairedDesktops()
      const peer = t.client.twoWayPeer(t.host.id)
      const other = t.server.twoWayPeer(t.device.id)
      if (typeof peer === 'string' || typeof other === 'string') throw new Error('Not paired')
      const start = Date.now()
      const now = vi.spyOn(Date, 'now').mockReturnValue(start)
      const result = t.a.request(t.host)
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      // The owner accepts with one second left. Disk I/O finishes after the original deadline.
      if (when === 'deadline') now.mockReturnValue(start + 59_000)
      const add = t.studioHosts.add.bind(t.studioHosts)
      const interrupt = () => {
        t.a.disconnected(peer.session)
        t.b.disconnected(other.session)
      }
      vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
        const host = await add(...args)
        if (when === 'deadline') now.mockReturnValue(start + 61_000)
        if (when === 'before done') interrupt()
        return host
      })
      let returnSession: object | undefined
      const receive = t.a.receive.bind(t.a)
      vi.spyOn(t.a, 'receive').mockImplementation((source, raw) => {
        receive(source, raw)
        if (raw.step === 'done') {
          returnSession = source.session
          if (when === 'after done') interrupt()
        }
      })
      t.b.answer(t.prompts[0]!.requestId, true)
      expect(await result).toBe('added')
      expect(returnSession).toBeDefined()
      expect(returnSession).not.toBe(peer.session)
      await expect.poll(() => t.studioClient.list()[0]?.connection.state, POLL).toBe('online')
      expect(t.server.options.devices.get(t.device.id)?.twoWayHostId).toBe(
        t.studioClient.list()[0]!.id,
      )
      expect(t.laptop.options.devices.removedWithKey(t.studioKey.publicKey)).toBeNull()
      expect(t.laptop.options.devices.list()[0]?.twoWayHostId).toBe(t.host.id)
      await t.reconnected()
    },
  )

  it('drops a host staged before saved on restart despite an old removal on the peer', async () => {
    const t = await pairedDesktops()
    const previous = await t.laptop.options.devices.add({
      publicKey: base64(t.studioKey.publicKey),
      name: 'Studio',
      kind: 'desktop',
      model: '',
      platform: 'macOS',
    })
    expect(await t.laptop.removeDevice(previous!.id)).toBe(true)
    const crashed = tempDir()
    const add = t.studioHosts.add.bind(t.studioHosts)
    let wrote = false
    vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
      const host = await add(...args)
      wrote = !!host
      snapshotPairing(t.hostDir, crashed)
      t.b.cancel()
      return host
    })
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).not.toBe('added')
    expect(wrote).toBe(true)
    expect(t.laptop.options.devices.removedWithKey(t.studioKey.publicKey)).not.toBeNull()
    const restarted = await restartStudio(t, crashed)
    expect(restarted.client.list()).toEqual([])
    expect(restarted.devices.withKey(t.client.options.key.publicKey)?.id).toBe(t.device.id)
    expect(restarted.devices.get(t.device.id)?.twoWayHostId).toBeUndefined()
    expect(t.client.statusOf(t.host.id)?.connection.state).toBe('online')
  })

  it.each(['no stored devices', 'interrupted device write'] as const)(
    'finishes an explicit forget before serving again (%s)',
    async (failure) => {
      const t = await pairedDesktops()
      const result = t.b.request(t.device)
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      t.a.answer(t.prompts[0]!.requestId, true)
      expect(await result).toBe('added')
      const host = t.studioHosts.list()[0]!
      const notify = vi.fn()
      if (failure === 'no stored devices') {
        // Sharing is off and main has no file to change, so it never acknowledges.
        t.studioClient.options.twoWay = new TwoWayPairing({
          client: () => t.studioClient,
          server: () => null,
          prompt: () => {},
          own: () => null,
          revokedWhileDisabled: notify,
        })
      } else {
        vi.spyOn(t.server, 'removeDevice').mockResolvedValueOnce(false)
      }
      await t.studioClient.remove(host.id)
      if (failure === 'no stored devices') expect(notify).toHaveBeenCalledWith(host.id)
      const crashed = tempDir()
      snapshotPairing(t.hostDir, crashed)
      const restarted = await restartStudio(t, crashed)
      expect(restarted.devices.withKey(t.client.options.key.publicKey)).toBeNull()
      expect(restarted.devices.removedWithKey(t.client.options.key.publicKey)?.id).toBe(t.device.id)
      expect(restarted.client.list()).toEqual([])
      expect((await DeviceStore.load(crashed, log)).list()).toEqual([])
      expect((await HostStore.load(crashed, log)).pendingRevocations()).toEqual([])
    },
  )

  it('retires old revocations before linking the same desktops again', async () => {
    const t = await pairedDesktops()
    const hosts = t.client.options.hosts
    const studio = hosts.get(t.host.id)!
    const laptop = await t.studioHosts.add({
      publicKey: base64(t.laptop.options.staticKey.publicKey),
      name: 'Laptop',
      platform: 'darwin',
      version: '1.0.0',
      addresses: [],
      deviceName: 'Studio',
    })
    // Both forgets were saved, but neither device removal was acknowledged.
    expect(await t.studioHosts.remove(laptop!.id, true)).toBe(true)
    expect(await hosts.remove(studio.id, true)).toBe(true)
    expect(await hosts.add(studio)).not.toBeNull()
    expect(hosts.pendingRevocations()).toEqual([studio.id])
    expect(t.studioHosts.pendingRevocations()).toEqual([laptop!.id])

    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    const persisted = await HostStore.load(t.hostDir, log)
    expect(persisted.pendingRevocations()).toEqual([])
    expect(hosts.pendingRevocations()).toEqual([])
    await t.b.reconcile(t.server, persisted)
    await t.a.reconcile()
    expect(t.server.options.devices.get(t.device.id)?.twoWayHostId).toBe(laptop!.id)
    expect(t.laptop.options.devices.withKey(t.studioKey.publicKey)?.twoWayHostId).toBe(studio.id)
  })

  it('delivers queued agent messages only after the return session commits', async () => {
    const t = await pairedDesktops()
    const sent = vi.spyOn(Outbox.prototype, 'push')
    const event = { type: 'event', event: { type: 'session.removed', sessionId: 'queued' } }
    const received: unknown[] = []
    t.studioClient.options.dispatchToMain = (_, message) => received.push(message)
    const opened: PortDevice[] = []
    t.laptop.options.openAgentPort = async (device) => {
      opened.push(device)
      const [bridge, agent] = memoryPorts()
      agent.send(event)
      return bridge
    }
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    // The agent host hears which computer the device is, from the pairing alone.
    expect(opened.map((device) => device.hostId)).toEqual([t.host.id])
    const messages = sent.mock.calls.flatMap(([m]) => (m.kind === 'json' ? [m.value] : []))
    expect(
      messages.filter((m) => {
        const { type, step } = m as { type?: string; step?: string }
        return type === 'event' || (type === 'two-way' && step === 'saved')
      }),
    ).toEqual([expect.objectContaining({ step: 'saved' }), event])
    await expect.poll(() => received, POLL).toContainEqual(event)
  })

  it.each(['reset', 'expiry'] as const)(
    'cancels the provisional grant on %s before done',
    async (cause) => {
      const t = await pairedDesktops()
      const add = t.studioHosts.add.bind(t.studioHosts)
      let interrupted = false
      vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
        const host = await add(...args)
        interrupted = true
        if (cause === 'reset') await t.laptop.reset()
        else {
          t.a.hostExpired(t.host.id)
          await t.client.remove(t.host.id, false)
        }
        return host
      })
      const result = t.a.request(t.host)
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      t.b.answer(t.prompts[0]!.requestId, true)
      expect(await result).not.toBe('added')
      expect(interrupted).toBe(true)
      await expect
        .poll(() => t.server.options.devices.get(t.device.id)?.twoWayHostId, POLL)
        .toBeUndefined()
      expect(t.laptop.options.devices.list()).toEqual([])
      expect((await DeviceStore.load(t.dir, log)).list()).toEqual([])
      expect(t.studioHosts.list()).toEqual([])
    },
  )

  it('uses the existing local names for both new entries', async () => {
    const t = await pairedDesktops()
    t.client.setDisplayName(t.host.id, 'My Studio')
    await t.server.renameDevice(t.device.id, 'My Laptop', 'owner')
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    expect(t.laptop.options.devices.list()[0]?.name).toBe('My Studio')
    expect(t.studioHosts.list()[0]?.pairingName).toBe('My Laptop')
    expect(hostDisplayName(t.studioClient.list()[0]!)).toBe('My Laptop')
  })

  it('withholds owner events until the return session commits', async () => {
    const t = await pairedDesktops()
    const sent = vi.spyOn(Outbox.prototype, 'push')
    const expiry = expiryMessage(
      [{ group: expiryKey('group'), key: expiryKey('stop'), agentId: 'codex' }],
      'en',
    )
    t.laptop.adminEvent({ type: 'attention', attention: expiry }, null)
    const replays = () =>
      sent.mock.calls.filter(
        ([m]) =>
          m.kind === 'json' &&
          (m.value as { event?: { attention?: { key?: string } } })?.event?.attention?.key ===
            expiry.key,
      ).length
    const event = {
      type: 'remote.deviceJoined',
      device: { id: t.device.id, name: 'Marker' },
      via: 'code',
    } as const
    const seen = () =>
      sent.mock.calls.filter(
        ([m]) => m.kind === 'json' && (m.value as { event?: unknown })?.event === event,
      ).length
    const add = t.studioHosts.add.bind(t.studioHosts)
    vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
      t.laptop.adminEvent(event, null)
      expect(replays()).toBe(0)
      return add(...args)
    })
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    expect(seen()).toBe(0)
    expect(replays()).toBe(0)
    t.laptop.adminEvent({ type: 'attention', attention: expiry }, null)
    expect(replays()).toBe(1)
    t.laptop.adminEvent(event, null)
    expect(seen()).toBe(1)
  })

  it('honors an explicit forget during the return handshake', async () => {
    const t = await pairedDesktops()
    const add = t.studioHosts.add.bind(t.studioHosts)
    vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
      const host = await add(...args)
      await t.client.remove(t.host.id)
      return host
    })
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).not.toBe('added')
    await expect.poll(() => t.studioHosts.list(), POLL).toEqual([])
    expect(t.client.list()).toEqual([])
    expect(t.laptop.options.devices.list()).toEqual([])
    expect(t.laptop.options.devices.removedWithKey(t.studioKey.publicKey)).toBeNull()
  })

  it('never turns an aborted return connection into an owner revocation', async () => {
    const t = await pairedDesktops()
    vi.spyOn(t.studioHosts, 'add').mockResolvedValue(null)
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).not.toBe('added')
    expect(t.laptop.options.devices.removedWithKey(t.studioKey.publicKey)).toBeNull()
    t.oneWay()
  })

  it('clears a dangling link without revoking the original device on startup', async () => {
    const t = await pairedDesktops()
    const devices = t.server.options.devices
    const device = devices.get(t.device.id)!
    expect(await devices.linkHost(device, 'a'.repeat(32))).toBe(true)
    await t.b.reconcile()
    t.oneWay()
    expect(devices.isCurrent(device)).toBe(true)
  })

  it('does not recover a provisional key after a crash before done', async () => {
    const t = await pairedDesktops()
    let recovered = -1
    let published = false
    const add = t.studioHosts.add.bind(t.studioHosts)
    vi.spyOn(t.studioHosts, 'add').mockImplementation(async (...args) => {
      await t.laptop.options.devices.flush()
      published =
        !!t.laptop.options.devices.withKey(t.studioKey.publicKey) || !!t.laptop.online().length
      recovered = (await DeviceStore.load(t.dir, log)).list().length
      return add(...args)
    })
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    expect(published).toBe(false)
    expect(recovered).toBe(0)
    expect((await DeviceStore.load(t.dir, log)).list()).toHaveLength(1)
  })

  it.each(['unseen', 'reset'] as const)('keeps the outbound host on %s cleanup', async (by) => {
    const t = await pairedDesktops()
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    await expect.poll(() => t.studioClient.list()[0]?.connection.state, POLL).toBe('online')
    await t.reconnected()
    const open = vi.spyOn(t.server.options, 'openAgentPort')
    if (by === 'reset') await t.laptop.reset()
    else await t.laptop.removeDevice(t.laptop.online()[0]!, by)
    await expect.poll(() => t.studioClient.list(), POLL).toEqual([])
    await expect
      .poll(() => t.server.options.devices.get(t.device.id)?.twoWayHostId, POLL)
      .toBeUndefined()
    await expect.poll(() => open.mock.calls.at(-1)?.[0].id, POLL).toBe(t.device.id)
    expect(open.mock.calls.at(-1)?.[0].hostId).toBeUndefined()
    await t.reconnected()
    t.oneWay()
  })

  it.each(['host', 'device'] as const)(
    'distinguishes a pending request from peer cooldown (%s)',
    async (kind) => {
      const t = await pairedDesktops()
      const request = () => (kind === 'host' ? t.a.request(t.host) : t.b.request(t.device))
      const owner = kind === 'host' ? t.b : t.a
      const start = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
      const first = request()
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      const duplicate = await request()
      owner.answer(t.prompts[0]!.requestId, false)
      expect(await first).toBe('rejected')
      clock.mockReturnValue(start + DISCOVERY_COOLDOWN_MS - 1)
      const retry = await request()
      expect([duplicate, retry]).toEqual(['pending', 'cooldown'])
      expect(t.prompts).toHaveLength(1)
      t.oneWay()

      clock.mockReturnValue(start + DISCOVERY_COOLDOWN_MS)
      const next = request()
      await expect.poll(() => t.prompts.length, POLL).toBe(2)
      owner.answer(t.prompts[0]!.requestId, true)
      t.oneWay()
      owner.answer(t.prompts[1]!.requestId, true)
      expect(await next).toBe('added')
    },
  )

  it.each(['rejected', 'timeout'] as const)(
    'cools only the peer whose prompt ended as %s',
    async (reason) => {
      const t = await pairedDesktops()
      const peer = t.server.twoWayPeer(t.device.id)
      if (typeof peer === 'string') throw new Error('Missing peer')
      const send = vi.fn()
      const start = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
      const offer = { id: '12345678-1234-4123-8123-123456789012', step: 'offer' }
      t.b.receive(peer, offer)
      if (reason === 'timeout') clock.mockReturnValue(start + 60_001)
      t.b.answer(t.prompts[0]!.requestId, false)
      t.b.receive({ ...peer, session: {}, send }, offer)
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: 'busy', cooldown: true }))
      expect(t.prompts).toHaveLength(1)
      t.b.receive({ ...peer, target: { kind: 'device', id: 'd'.repeat(32) }, send }, offer)
      expect(t.prompts).toHaveLength(2)
      t.b.answer(t.prompts[1]!.requestId, false)
      clock.mockReturnValue(start + 11 * 60_000 + 1)
      t.b.receive(peer, offer)
      expect(t.prompts).toHaveLength(3)
      t.b.answer(t.prompts[2]!.requestId, false)
      t.oneWay()
    },
  )

  it('drops two-way messages from the agent port before forwarding normal traffic', async () => {
    const t = await pairedDesktops()
    t.agents[0]!.send({
      type: 'two-way',
      id: '12345678-1234-4123-8123-123456789012',
      step: 'ask',
      grant: { deviceKey: base64(t.studioKey.publicKey), name: 'Studio', platform: 'macOS' },
    })
    t.agents[0]!.send({ type: 'renamed', name: 'Marker' })
    await expect.poll(() => t.client.statusOf(t.host.id)?.deviceName, POLL).toBe('Marker')
    expect(t.prompts).toEqual([])
    t.oneWay()
  })

  it.each([true, false])(
    'uses the local pairing name and date after a peer rename (alias %s)',
    async (alias) => {
      const t = await pairedDesktops()
      if (alias) t.client.setDisplayName(t.host.id, 'Office')
      const addedAt = t.client.statusOf(t.host.id)!.addedAt
      t.server.setHostName('Unexpected name')
      await expect.poll(() => t.client.statusOf(t.host.id)?.name, POLL).toBe('Unexpected name')
      const result = t.b.request(t.device)
      await expect.poll(() => t.prompts.length, POLL).toBe(1)
      t.a.answer(t.prompts[0]!.requestId, false)
      expect(await result).toBe('rejected')
      expect(t.prompts[0]).toMatchObject({ name: alias ? 'Office' : 'Studio', addedAt })
    },
  )

  it('keeps the owner-chosen device name when the device renames itself', async () => {
    const t = await pairedDesktops()
    const addedAt = t.server.options.devices.get(t.device.id)!.addedAt
    await t.server.renameDevice(t.device.id, 'Home', 'owner')
    await t.server.renameDevice(t.device.id, 'Unexpected name', 'device')
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, false)
    expect(await result).toBe('rejected')
    expect(t.prompts[0]).toMatchObject({ name: 'Home', addedAt })
  })

  it('revokes both grants when forgetting a linked host', async () => {
    const t = await pairedDesktops()
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('added')
    await expect.poll(() => t.studioClient.list()[0]?.connection.state, POLL).toBe('online')
    expect(await t.client.remove(t.host.id)).toBe(true)
    await expect
      .poll(
        () => [
          t.client.list(),
          t.studioClient.list(),
          t.server.online(),
          t.laptop.online(),
          t.server.options.devices.list(),
          t.laptop.options.devices.list(),
        ],
        POLL,
      )
      .toEqual([[], [], [], [], [], []])
  })

  it('rolls back only the new grant when the reverse route is offline', async () => {
    const t = await pairedDesktops()
    t.reverseRelay.stop()
    const published: string[] = []
    t.laptop.options.changed = () => {
      for (const device of t.laptop.options.devices.list()) published.push(device.id)
    }
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).toBe('offline')
    t.oneWay()
    expect(published).toEqual([])
  })

  it('only accepts the approved return key while its original session is live', async () => {
    const t = await pairedDesktops()
    const peer = t.client.twoWayPeer(t.host.id)
    if (typeof peer === 'string') throw new Error('Expected a desktop session')
    const id = '12345678-1234-4123-8123-123456789012'
    const grant = { deviceKey: base64(t.studioKey.publicKey), name: 'Studio', platform: 'macOS' }
    t.a.receive(peer, { id, step: 'ask', grant })
    expect(t.a.returnApproval(t.studioKey.publicKey)).toBeNull()
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(t.a.returnApproval(t.hostKey.publicKey)).toBeNull()
    const approval = t.a.returnApproval(t.studioKey.publicKey)
    expect(approval).toBeTypeOf('function')
    t.a.disconnected(peer.session)
    expect(await approval!('account', {})).toBeNull()
    t.oneWay()
  })

  it('keeps the existing account check on the return connection', async () => {
    const t = await pairedDesktops()
    t.studioClient.options.account = () => 'another-account'
    const result = t.a.request(t.host)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.b.answer(t.prompts[0]!.requestId, true)
    expect(await result).not.toBe('added')
    t.oneWay()
  })

  it('ignores unsolicited grants and replies from a different session', async () => {
    const t = await pairedDesktops()
    const peer = t.client.twoWayPeer(t.host.id)
    if (typeof peer === 'string') throw new Error('Expected a desktop session')
    const id = '12345678-1234-4123-8123-123456789012'
    const grant = { deviceKey: base64(t.studioKey.publicKey), name: 'Studio', platform: 'macOS' }
    t.a.receive(peer, { id, step: 'accept', grant })
    t.a.receive(peer, { id, step: 'done' })
    t.a.receive(peer, { id, step: 'ask', grant })
    expect(t.prompts).toHaveLength(1)
    t.a.receive({ ...peer, session: {} }, { id, step: 'end', result: 'rejected' })
    expect(await t.a.request(t.host)).toBe('busy')
    t.a.answer(id, true)
    expect(await t.a.request(t.host)).toBe('busy')
    t.a.answer(t.prompts[0]!.requestId, false)
    t.oneWay()
  })

  it('refuses a declined upgrade and ignores a later approval', async () => {
    const t = await pairedDesktops()
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    t.a.answer(t.prompts[0]!.requestId, false)
    expect(await result).toBe('rejected')
    t.a.answer(t.prompts[0]!.requestId, true)
    t.oneWay()
  })

  it('expires an unanswered request without granting access', async () => {
    const t = await pairedDesktops({ timeoutMs: 100 })
    expect(await t.a.request(t.host)).toBe('timeout')
    t.oneWay()
  })

  it('leaves even a legacy reverse-host peer one-way', async () => {
    const t = await pairedDesktops({ legacy: true })
    expect(await t.a.request(t.host)).toBe('unsupported')
    t.oneWay()
  })

  it('keeps the original grant when the paired desktop disconnects', async () => {
    const t = await pairedDesktops()
    const result = t.b.request(t.device)
    await expect.poll(() => t.prompts.length, POLL).toBe(1)
    await t.client.stop()
    expect(await result).toBe('offline')
    t.a.answer(t.prompts[0]!.requestId, true)
    expect(await t.b.request(t.device)).toBe('offline')
    expect(t.server.options.devices.get(t.device.id)).toBeTruthy()
    expect(t.studioHosts.list()).toEqual([])
    expect(t.laptop.options.devices.list()).toEqual([])
  })

  it.each(['after-hello', 'after-reveal'] as const)(
    'rejects a premature welcome (%s) before 6-digit code confirmation without saving the host',
    async (when) => {
      const relays = new FakeRelays()
      relays.accounts.set('host-token', 'account')
      relays.accounts.set('laptop-token', 'account')

      const hostKey = await generateKeyPair()
      const relayKey = await importRelayKey(await newRelaySeed())
      const relayId = await relayHostId(relayKey.publicKey)
      let peerClosed = false

      const acceptPremature = (transport: Transport): void => {
        let channel: Channel | null = null
        let stage: 'handshake' | 'commit' | 'reveal' | 'hello' | 'done' = 'handshake'
        let commit = ''
        let steps = Promise.resolve()

        const sendPrematureWelcome = async (): Promise<void> => {
          stage = 'done'
          const welcome: Welcome = {
            type: 'welcome',
            protocol: PROTOCOL_VERSION,
            host: { name: 'Untrusted', platform: 'darwin', version: '1.0.0' },
            features: [],
            role: 'owner',
            device: { id: '0123456789abcdef0123456789abcdef', name: 'Laptop' },
            terminal: false,
            addresses: [],
            relay: { id: relayId, urls: [MAIN] },
            account: 'account',
          }
          await channel?.send({ kind: 'json', value: welcome }).catch(() => {})
        }

        transport.onClose(() => {
          peerClosed = true
          stage = 'done'
        })

        transport.onMessage((frame) => {
          steps = steps.then(async () => {
            if (stage === 'done') return
            if (stage === 'handshake') {
              const responder = await Handshake.create({
                pattern: 'IK',
                role: 'responder',
                staticKey: hostKey,
                prologue: DISCOVER_PROLOGUE,
                accept: () => true,
              })
              await responder.readMessage(frame)
              const reply = await responder.writeMessage()
              const ciphers = await responder.split()
              channel = new Channel(ciphers, {
                write: (out) => transport.send(out),
                message: (msg) => {
                  if (msg.kind !== 'json') return
                  steps = steps.then(async () => {
                    if (stage === 'commit') {
                      const parsed = parsePairCommit(msg.value)
                      if (!parsed) return transport.close()
                      commit = parsed.commit
                      stage = 'reveal'
                      await channel?.send({
                        kind: 'json',
                        value: { type: 'pair-nonce', nonce: encodeRelayBytes(discoveryNonce()) },
                      })
                      return
                    }
                    if (stage === 'reveal') {
                      const parsed = parsePairReveal(msg.value)
                      const deviceNonce = parsed && decodeRelayBytes(parsed.nonce)
                      if (!deviceNonce || !(await revealMatches(commit, deviceNonce))) {
                        return transport.close()
                      }
                      if (when === 'after-reveal') {
                        await sendPrematureWelcome()
                        return
                      }
                      stage = 'hello'
                      return
                    }
                    if (stage === 'hello') {
                      if (!parseHello(msg.value)) return transport.close()
                      await sendPrematureWelcome()
                    }
                  })
                },
                end: () => transport.close(),
              })
              stage = 'commit'
              transport.send(reply)
              return
            }
            if (channel) await channel.receive(frame)
          })
        })
      }

      const relay = new RelayHost({
        main: MAIN,
        id: relayId,
        key: relayKey,
        openSocket: relays.openSocket,
        fetchInfo: relays.fetchInfo,
        accepted: (socket) => void webSocketTransport(socket, true).then(acceptPremature),
        profile: () => hostProfile(hostKey.publicKey, 'Untrusted', 'darwin'),
        changed: () => {},
        log,
      })
      relay.start()
      relay.setToken('host-token')
      relay.profileChanged()
      cleanups.push(() => relay.stop())
      await expect.poll(() => relays.relay(MAIN).hosts.get(relayId)?.profile, POLL).toBeTruthy()

      const states: HostPairingState[] = []
      const clientHosts = await HostStore.load(tempDir(), log)
      const client = new HostClient({
        key: await generateKeyPair(),
        hosts: clientHosts,
        client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
        name: () => 'Laptop',
        changed: () => {},
        pairing: (_, state) => states.push(state),
        log,
        relay: {
          main: MAIN,
          token: () => 'laptop-token',
          openSocket: relays.openSocket,
          fetchJson: relays.fetchJson,
        },
        timeoutMs: 15_000,
      })
      cleanups.push(() => client.stop())

      // Never call matchPairing(1, true): premature welcome must fail pairing and save nothing.
      client.pairDiscovered(1, relayId, null, 'MacBook Air')
      await expect.poll(() => states.at(-1), POLL).toEqual({ state: 'failed', reason: 'void' })
      await expect.poll(() => peerClosed, POLL).toBe(true)
      expect(states.some((state) => state.state === 'added')).toBe(false)
      expect(clientHosts.list()).toEqual([])
      expect(client.list()).toEqual([])
    },
  )
})
