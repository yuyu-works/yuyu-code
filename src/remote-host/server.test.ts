// The remote host's side of device connections, against an in-process agent host running the
// fake agent: handshake, pairing, hello and welcome, the session passed through, and what ends it.

import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  rename,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../main/testing/block-write'
import type { HostMethod } from '@shared/agent-host'
import type { PortChannel } from '@shared/port-channel'
import { deviceId } from '@shared/remote/device'
import { startDeviceChannel, type DeviceChannel } from '@shared/remote/device-channel'
import {
  DISCOVER_PROLOGUE,
  deviceDiscovery,
  newPairGroup,
  pairCommit,
  parseDiscoveryEvent,
  type DiscoveryRequestEvent,
} from '@shared/remote/discovery'
import { isHostAdminEvent, type HostAdminEvent } from '@shared/remote/host-admin'
import { generateKeyPair, type KeyPair } from '@shared/remote/noise'
import { pair, type PairProgress } from '@shared/remote/pair'
import { pairingCode, parsePairingLink, type PairingState } from '@shared/remote/pairing'
import {
  BACKGROUND_PACE_MS,
  PERSONAL_AGENT_V1_DISABLED_MESSAGE,
  PERSONAL_AGENT_V1_FEATURE,
  PROTOCOL_VERSION,
} from '@shared/remote/protocol'
import { encodeRelayBytes, importRelayKey, newRelaySeed, relayHostId } from '@shared/remote/relay'
import { writeFileAtomic, type JsonFileOptions } from '../agent-host/storage'
import { startTestHost, type TestHost } from '../agent-host/testing/harness'
import { tempFolder } from '../agent-host/testing/temp'
import type { TerminalContract } from '@shared/terminal-host'
import { ProjectRegistry } from '../terminal-host/projects'
import { TerminalManager } from '../terminal-host/terminals'
import { validators } from '../terminal-host/validate'
import { ActivityLog } from './activity'
import { DeviceStore } from './devices'
import { Downloads } from './downloads'
import { HostStore } from './hosts'
import { TwoWayPairing } from './two-way'
import { DiscoveryRequests } from './discovery'
import { DeviceNotifications } from './notifications'
import { PairingCodes } from './pairing'
import { dial } from './dial'
import { RemoteServer, type AcceptVia, type RemoteServerOptions } from './server'
import type { Transport } from '@shared/remote/transport'
import { TIMED_PINGS, TRIAL_PADS } from '@shared/remote/trial'
import { connectDevice, type TestDevice, type TestDeviceOptions } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

let agent: TestHost | null = null
let agentStarting: Promise<TestHost> | null = null
const cleanups: (() => Promise<void>)[] = []

afterEach(clearBlockedFileWrites)

afterEach(async () => {
  if (agentStarting) {
    await agentStarting.catch(() => {})
    agentStarting = null
  }
  await agent?.stop()
  agent = null
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const DAY = 24 * 60 * 60 * 1000

async function setup(
  options: {
    agentDown?: boolean
    helloTimeoutMs?: number
    resumeMs?: number
    backgroundResumeMs?: number
    disconnectHoldMs?: number
    ttlMs?: number
    now?: () => number
    /** How long a discovery request may take. */
    askMs?: number
    admin?: RemoteServerOptions['admin']
    /** Whether the host has its signing key, and so sends notifications. */
    push?: boolean
    /** The Kettu account the host is signed in to; none when absent. */
    account?: string
    /** The host's signed-in client id at the account service. */
    clientId?: string | null
    /** The host's OS hostname, separate from its display name. */
    systemName?: string
    /** Eagerly start a full in-process AgentHost for tests that touch `t.agent` directly. */
    withAgent?: boolean
    /** Wire a stub device-host port that records received requests and acknowledges them. */
    withDevices?: boolean
    /** Overrides the host's `PERSONAL_AGENT_V1` gate for both RemoteServer and AgentHost. */
    personalAgentV1?: boolean
    regions?: RemoteServerOptions['regions']
  } = {},
) {
  const signedIn = { account: options.account ?? null, clientId: options.clientId ?? null }
  const dir = await tempFolder('kettu-remote-')
  const ensureAgent = (): Promise<TestHost> => {
    if (agent) return Promise.resolve(agent)
    if (!agentStarting) {
      agentStarting = startTestHost({
        userDataPath: dir,
        ...(options.personalAgentV1 !== undefined
          ? { personalAgentV1: options.personalAgentV1 }
          : {}),
      }).then((started) => {
        agent = started
        return started
      })
    }
    return agentStarting
  }
  if (options.withAgent) await ensureAgent()
  const logs: string[] = []
  // How the devices' connections come and go, which is news but no problem, and what goes along.
  const paths: string[] = []
  const pathData: unknown[] = []
  const log = (level: string, message: string, data?: unknown) => {
    const path = /^Device \S+ (connected|answered|moved|stayed|disconnected) /.test(message)
    ;(path ? paths : logs).push(`${level}: ${message}`)
    if (path) pathData.push(data)
  }
  const devices = await DeviceStore.load(dir, log, options.now)
  const activity = await ActivityLog.load(dir, log, options.now)
  const hostKey = await generateKeyPair()
  const phoneKey = await generateKeyPair()
  const phone = (await devices.add({
    publicKey: base64(phoneKey.publicKey),
    name: 'Phone',
    kind: 'ios',
    platform: 'ios',
    model: 'iPhone 17 Pro',
  }))!
  // What each asker heard of its code, by code id.
  const heard = new Map<number, PairingState[]>()
  const pairing = new PairingCodes({
    hostKey: hostKey.publicKey,
    addresses: () => [{ host: '192.168.1.8', port: 47821 }],
    send: (codeId, state) => heard.set(codeId, [...(heard.get(codeId) ?? []), state]),
    ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
  })
  const discoveryEvents: DiscoveryRequestEvent[] = []
  const discovery = new DiscoveryRequests({
    send: (event) => discoveryEvents.push(event),
    ...(options.askMs ? { askMs: options.askMs } : {}),
  })
  discovery.setEnabled(true)
  // What reached the agent host, and whether its port was closed.
  const forwarded: unknown[] = []
  const agentPorts: {
    closed: boolean
    device: Parameters<RemoteServerOptions['openAgentPort']>[0]
  }[] = []
  const devicePorts: {
    closed: boolean
    device: Parameters<NonNullable<RemoteServerOptions['openDevicePort']>>[0]
    received: { id: number; method: string; params?: unknown }[]
  }[] = []
  let changes = 0
  const relayKey = await importRelayKey(await newRelaySeed())
  const relayId = await relayHostId(relayKey.publicKey)
  const joined: { id: string; via: string }[] = []
  const notifications = options.push
    ? new DeviceNotifications({
        devices,
        key: relayKey,
        hostId: await relayHostId(relayKey.publicKey),
        url: 'https://push.example.test',
        hostName: () => 'Studio',
        token: () => null,
        showing: () => false,
        foreground: () => false,
        tell: () => {},
        storeKey: new Uint8Array(32),
        log,
      })
    : null
  const server = new RemoteServer({
    notifications: () => notifications,
    staticKey: hostKey,
    devices,
    activity,
    pairing,
    discovery,
    host: {
      name: 'Studio',
      platform: process.platform,
      version: '0.0.0-test',
      ...(options.systemName ? { systemName: options.systemName } : {}),
    },
    uploads: path.join(dir, 'remote', 'uploads'),
    ...(options.personalAgentV1 !== undefined ? { personalAgentV1: options.personalAgentV1 } : {}),
    openAgentPort: async (device) => {
      if (options.agentDown) return null
      const [remoteEnd, agentEnd] = memoryPorts()
      const record = { closed: false, device }
      agentPorts.push(record)
      agentEnd.onClose(() => (record.closed = true))
      if (agent) {
        const recording: PortChannel = {
          ...agentEnd,
          onMessage: (listener) =>
            agentEnd.onMessage((data) => {
              forwarded.push(data)
              listener(data)
            }),
        }
        agent.host.connect(recording as Parameters<typeof agent.host.connect>[0], device)
        return remoteEnd
      }
      // Boot AgentHost lazily on the first forwarded RPC so handshake/pairing/admin tests do not
      // pay full SQLite + host startup overhead when they never send agent RPCs.
      let hostListener: ((data: unknown) => void) | null = null
      let connecting: Promise<void> | null = null
      const pending: unknown[] = []
      agentEnd.onMessage((data) => {
        forwarded.push(data)
        if (hostListener) {
          hostListener(data)
          return
        }
        pending.push(data)
        if (!connecting) {
          connecting = ensureAgent().then((started) => {
            if (record.closed) return
            const lazyPort: PortChannel = {
              ...agentEnd,
              onMessage: (listener) => {
                hostListener = listener
                for (const item of pending.splice(0)) listener(item)
                return () => {
                  if (hostListener === listener) hostListener = null
                }
              },
            }
            started.host.connect(lazyPort as Parameters<typeof started.host.connect>[0], device)
          })
        }
      })
      return remoteEnd
    },
    ...(options.withDevices
      ? {
          openDevicePort: async (device) => {
            const [remoteEnd, deviceEnd] = memoryPorts()
            const record = {
              closed: false,
              device,
              received: [] as { id: number; method: string; params?: unknown }[],
            }
            devicePorts.push(record)
            deviceEnd.onClose(() => (record.closed = true))
            deviceEnd.onMessage((data) => {
              const req = data as {
                type?: unknown
                id?: unknown
                method?: unknown
                params?: unknown
              }
              if (
                req?.type === 'request' &&
                typeof req.id === 'number' &&
                typeof req.method === 'string'
              ) {
                record.received.push({ id: req.id, method: req.method, params: req.params })
                deviceEnd.send({ type: 'response', id: req.id, result: null })
              }
            })
            return remoteEnd
          },
        }
      : {}),
    changed: () => changes++,
    log,
    account: () => signedIn.account,
    clientId: () => signedIn.clientId,
    relayId: () => relayId,
    joined: (device, via) => joined.push({ id: device.id, via }),
    ...(options.admin ? { admin: options.admin } : {}),
    ...(options.helloTimeoutMs ? { helloTimeoutMs: options.helloTimeoutMs } : {}),
    ...(options.resumeMs ? { resumeMs: options.resumeMs } : {}),
    ...(options.backgroundResumeMs ? { backgroundResumeMs: options.backgroundResumeMs } : {}),
    ...(options.disconnectHoldMs !== undefined
      ? { disconnectHoldMs: options.disconnectHoldMs }
      : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.regions ? { regions: options.regions } : {}),
  })
  const connect = (
    key: KeyPair = phoneKey,
    hello?: TestDeviceOptions['hello'],
    psk?: Uint8Array,
  ): ReturnType<typeof connectDevice> => {
    const [deviceEnd, hostEnd] = memoryTransports()
    server.accept(hostEnd)
    return connectDevice({ transport: deviceEnd, hostKey: hostKey.publicKey, key, hello, psk })
  }
  /** Opens a code for the asker `codeId` and reads its secret off the link. */
  const openCode = (codeId = 1): Uint8Array => {
    pairing.open(codeId)
    const waiting = heard.get(codeId)!.at(-1)!
    if (waiting.state !== 'waiting') throw new Error('The code is not waiting')
    const payload = parsePairingLink(waiting.link)!
    expect(payload.hostKey).toEqual(hostKey.publicKey)
    expect(payload.addresses).toEqual([{ host: '192.168.1.8', port: 47821 }])
    return payload.secret
  }
  /** Pairs a device with the secret, as an iPad saying hello with its name and model. */
  const pairWith = (secret: Uint8Array, key: KeyPair, name = 'iPad Air') =>
    connect(
      key,
      {
        client: { kind: 'ios', version: '1.0.0', platform: 'iPadOS 26.1' },
        device: { name, model: 'iPad Air' },
      },
      secret,
    )
  /** A device of the account asking to be added: its channel once the host answered, or a refusal. */
  const discover = async (key: KeyPair, via: 'official-relay' | 'direct' = 'official-relay') => {
    const [deviceEnd, hostEnd] = memoryTransports()
    server.accept(hostEnd, via)
    const { opened } = await startDeviceChannel({
      transport: deviceEnd,
      hostKey: hostKey.publicKey,
      key,
      prologue: DISCOVER_PROLOGUE,
      hello: null,
    })
    return opened
  }
  const states = (codeId = 1) => (heard.get(codeId) ?? []).map((state) => state.state)
  const until = async (codeId: number, state: PairingState['state']) => {
    await expect.poll(() => states(codeId).at(-1)).toBe(state)
    return heard.get(codeId)!.at(-1)!
  }
  return {
    get agent(): TestHost {
      if (!agent) throw new Error('Test accessed t.agent without setup({ withAgent: true })')
      return agent
    },
    server,
    dir,
    notifications,
    hostKey,
    signedIn,
    devices,
    activity,
    pairing,
    discovery,
    discoveryEvents,
    discover,
    phone,
    phoneKey,
    logs,
    paths,
    pathData,
    forwarded,
    agentPorts,
    devicePorts,
    relayKey,
    relayId,
    joined,
    connect,
    openCode,
    pairWith,
    states,
    until,
    changes: () => changes,
  }
}

describe('a paired device', () => {
  it('is welcomed and runs a session with the fake agent, its events coming back', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    expect(await device.first).toEqual({
      type: 'welcome',
      listEpoch: expect.any(String),
      protocol: 1,
      host: { name: 'Studio', platform: process.platform, version: '0.0.0-test' },
      features: [
        'bytes',
        'load',
        'patch-image-refs',
        'tool-output-append',
        'structured-diff',
        'session-list-delta',
        'archived-sessions-lazy',
        'device-list-watch',
        'browser-select-tab',
        'session-scope',
        'session-authorized-root',
        'session-existing-worktree',
        'session-top-level',
        'manual-unread',
        'queue-reorder',
        'bot-routine-full-access',
        'routine-keep-all-runs',
        'bot-move-keeps-chats',
        'bot-work-spend',
        'personal-agent-v1',
        'yuyu-webhook-names',
        'response-stream',
        'list-etag',
        'data-lane',
        'file-transfer',
        'host-fs',
      ],
      role: 'owner',
      device: { id: t.phone.id, name: 'Phone' },
      terminal: true,
      addresses: [],
    })
    expect(t.server.online()).toEqual([t.phone.id])
    expect(t.devices.get(t.phone.id)!.lastConnectedAt).not.toBeNull()

    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await device.port.open(session.id)
    expect(
      await device.port.request('sessions.moveQueued', {
        sessionId: session.id,
        itemId: 'already-sent',
        beforeItemId: null,
      }),
    ).toEqual({ moved: false })
    await device.port.request('sessions.prompt', {
      sessionId: session.id,
      content: [{ type: 'text', text: 'hello' }],
    })
    await device.port.untilEntry(session.id, (entry) => entry.kind === 'turn_end')
    const entries = device.port.entries(session.id)
    expect(entries.some((entry) => entry.kind === 'agent' && entry.markdown.length > 0)).toBe(true)
    expect(device.port.replicas.get(session.id)!.batches).toBeGreaterThan(1)
    expect(device.port.summary(session.id)).toMatchObject({ id: session.id, agentId: 'fake-agent' })
    // The requests reached the agent host as the device sent them.
    expect(t.forwarded).toContainEqual(
      expect.objectContaining({ type: 'request', method: 'sessions.create' }),
    )
  })

  it('forwards a phone tab selection for the session host to validate', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    const params = { sessionId: 'missing', tabId: 't2' }
    await expect(device.port.request('browser.selectTab', params)).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(t.forwarded).toContainEqual(
      expect.objectContaining({ method: 'browser.selectTab', params }),
    )
  })

  it.each(['desktop', 'web'])('refuses tab selection from a paired %s', async (kind) => {
    const t = await setup()
    const key = await generateKeyPair()
    await t.devices.add({
      publicKey: base64(key.publicKey),
      name: 'Other client',
      kind,
      platform: 'macOS',
      model: '',
    })
    const device = await t.connect(key)
    expect(await device.first).toMatchObject({
      type: 'welcome',
      features: expect.not.arrayContaining(['browser-select-tab']),
    })
    await expect(
      device.port.request('browser.selectTab', { sessionId: 's', tabId: 't2' }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(t.forwarded).toEqual([])
  })

  it('is refused what needs main before the request reaches the agent host', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    await expect(
      device.port.request('media.open', {
        projectPath: t.agent.project,
        path: 'a.png',
        sessionId: 'none',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      device.port.request('attachments.add', { source: { grantId: 'grant' }, thumb: null }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      device.port.request('files.upload', {
        projectPath: t.agent.project,
        path: 'a.png',
        source: { grantId: 'grant' },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    // `files.preview` is now allowed for paired devices so desktop clients can auto-forward it.
    await expect(
      device.port.request('files.preview', { sessionId: 'none', path: 'index.html' }),
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await device.port.request('projects.list', undefined)).toEqual([])
    const methods = t.forwarded.map((message) => (message as { method: string }).method)
    expect(methods).toEqual(['files.preview', 'projects.list'])
    expect(t.logs).toEqual([
      `warn: Device ${t.phone.id} asked for media.open, which devices may not call`,
      `warn: Device ${t.phone.id} asked for attachments.add, which devices may not call`,
      `warn: Device ${t.phone.id} asked for files.upload, which devices may not call`,
    ])
  })

  it('allows paired devices to attach an outside host folder without modifying projects', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    const outside = await tempFolder('kettu-remote-attach-folder-')
    const attached = await device.port.request('attachments.add', {
      source: { folderPath: outside },
      thumb: null,
    })
    expect(attached).toMatchObject({
      type: 'folder',
      name: path.basename(outside),
      size: null,
    })
    expect(attached.uri).toMatch(/^file:\/\/.*\/$/)
    expect(await device.port.request('projects.list', undefined)).toEqual([])
    await device.port.request('attachments.remove', { id: attached.id })
  })

  it('allows paired devices to attach an outside host file without modifying projects', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    const outside = await tempFolder('kettu-remote-attach-file-')
    const file = path.join(outside, 'reference.md')
    await writeFile(file, '# Outside reference\n', 'utf8')
    const attached = await device.port.request('attachments.add', {
      source: { filePath: file },
      thumb: null,
    })
    expect(attached).toMatchObject({
      type: 'file',
      name: 'reference.md',
      mimeType: 'text/markdown',
    })
    expect(attached.uri).toMatch(/^file:\/\/.*\/reference\.md$/)
    expect(await device.port.request('projects.list', undefined)).toEqual([])
    await device.port.request('attachments.remove', { id: attached.id })
  })

  it('allows paired devices to change project worktree setup commands by default', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    const settings = { branchTemplate: 'kettu/{slug}', copy: [], setup: 'make', waitForSetup: true }
    await device.port
      .request('projects.setWorktreeSettings', { path: t.agent.project, settings })
      .catch(() => {})
    expect(t.forwarded).toContainEqual(
      expect.objectContaining({ type: 'request', method: 'projects.setWorktreeSettings' }),
    )
  })

  it("opens an artifact's frame, whose token alone names its files to the direct port", async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    await writeFile(path.join(t.agent.project, 'logo.png'), Buffer.from([0x89, 0x50]))
    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await device.port.open(session.id)
    await device.port.request('sessions.prompt', {
      sessionId: session.id,
      content: [{ type: 'text', text: '/artifacts --site logo.png' }],
    })
    await device.port.untilEntry(session.id, (entry) => entry.kind === 'turn_end')
    const [artifact] = await device.port.request('artifacts.list', {})
    expect(artifact).toBeDefined()
    await expect(call(device)('artifacts.content', { id: artifact!.id })).rejects.toMatchObject({
      code: 'forbidden',
    })
    const { path: folder } = (await call(device)('artifacts.openFrame', { id: artifact!.id })) as {
      path: string
    }
    const token = /^\/frame\/([A-Za-z0-9_-]{43})\/$/.exec(folder)![1]!
    const runtime = (message: unknown, at = folder) =>
      call(device)('artifacts.frameRuntime', { path: at, message })
    const readOne = { v: 1, id: 'c1', kind: 'call', cap: 'files', op: 'read', args: {} }
    // The artifact declares nothing, so the agent host offers it nothing.
    expect(await runtime({ v: 1, id: 'u1', kind: 'use', cap: 'db' })).toEqual({
      v: 1,
      id: 'u1',
      ok: true,
      value: null,
    })
    expect(await runtime(readOne)).toMatchObject({ ok: false, error: { code: 'not_declared' } })
    await expect(
      runtime({ v: 1, id: 'u1', kind: 'use', cap: 'db' }, `/frame/${'A'.repeat(43)}/`),
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      call(device)('artifacts.runtime', {
        artifactId: artifact!.id,
        message: { v: 1, id: 'u1', kind: 'use', cap: 'db' },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    const image = await t.server.frameFile(token, 1, 'assets/logo.png')
    expect(await readFile(image!.file)).toEqual(Buffer.from([0x89, 0x50]))
    expect(await t.server.frameFile(token, null, 'index.html')).toMatchObject({ strict: false })
    // A page served with the CDNs in its policy could send out what it reads.
    expect(await runtime(readOne)).toMatchObject({ ok: false, error: { code: 'not_allowed' } })
    expect(await runtime({ v: 1, id: 'u2', kind: 'use', cap: 'sample' })).toEqual({
      v: 1,
      id: 'u2',
      ok: true,
      value: null,
    })
    expect(await t.server.frameFile(token, 1, 'missing.css')).toBeNull()
    expect(await t.server.frameFile('A'.repeat(43), 1, 'index.html')).toBeNull()
    await call(device)('artifacts.closeFrame', { path: folder })
    expect(await t.server.frameFile(token, 1, 'index.html')).toBeNull()
    await expect(
      call(device)('artifacts.openFrame', { id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3' }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('adds a project by the folder it names', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    expect(await device.port.request('projects.add', { path: t.agent.project })).toMatchObject({
      path: t.agent.project,
    })
    await expect(
      device.port.request('projects.add', { path: path.join(t.agent.dir, 'missing') }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
  })

  it('has its sessions closed at once when it is removed, and hears why when it comes back', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    await device.port.request('agents.list', undefined)
    expect(await t.server.removeDevice(t.phone.id)).toBe(true)
    expect(await device.closing).toEqual({ type: 'closing', reason: 'removed' })
    await expect.poll(() => t.agentPorts[0]!.closed).toBe(true)
    expect(t.server.online()).toEqual([])
    expect(t.devices.list()).toEqual([])
    const file = JSON.parse(
      await readFile(path.join(t.agent.dir, 'remote', 'devices.json'), 'utf8'),
    )
    expect(file.devices).toEqual([])

    const again = await t.connect()
    expect(await again.first).toEqual({ type: 'closing', reason: 'removed' })
    expect(await again.closing).toEqual({ type: 'closing', reason: 'removed' })
    expect(t.server.refused).toBe(0)
    expect(t.agentPorts).toHaveLength(1)
  })

  it('is disconnected by the owner, turned away for a moment, and stays paired', async () => {
    let now = Date.now()
    const t = await setup({ now: () => now, disconnectHoldMs: 30_000 })
    const device = await t.connect()
    await device.first
    const tabletKey = await generateKeyPair()
    await t.devices.add({
      publicKey: base64(tabletKey.publicKey),
      name: 'Tablet',
      kind: 'ios',
      platform: 'ios',
      model: 'iPad Air',
    })
    const tablet = await t.connect(tabletKey)
    await tablet.first
    const lane = await t.connect(t.phoneKey, { role: 'data' })
    expect(await lane.first).toMatchObject({ type: 'welcome' })
    expect(t.server.dataLaneCount(t.phone.id)).toBe(1)

    const changes = t.changes()
    const disconnecting = t.server.disconnectDevice(t.phone.id)
    // Gone from the owner's view at once.
    expect(t.server.online()).not.toContain(t.phone.id)
    expect(t.server.sessionReports().map((report) => report.device)).not.toContain(t.phone.id)
    expect(t.changes()).toBeGreaterThan(changes)
    expect(await disconnecting).toBe(true)
    expect(await device.closing).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(t.server.dataLaneCount(t.phone.id)).toBe(0)
    await expect.poll(() => t.agentPorts[0]!.closed).toBe(true)
    // The other device goes on, and the record stays.
    expect(t.server.online()).toHaveLength(1)
    expect(t.devices.get(t.phone.id)).not.toBeNull()

    // An app that tries again at once opens neither a session nor a data lane.
    const early = await t.connect()
    expect(await early.first).toEqual({ type: 'closing', reason: 'unavailable' })
    const earlyLane = await t.connect(t.phoneKey, { role: 'data' })
    expect(await earlyLane.first).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(t.server.refused).toBe(0)

    now += 30_000
    const back = await t.connect()
    expect(await back.first).toMatchObject({ type: 'welcome', device: { id: t.phone.id } })
    expect(t.server.online()).toContain(t.phone.id)
  })

  it('disconnects no device that is not paired', async () => {
    const t = await setup()
    expect(await t.server.disconnectDevice('0123456789abcdef0123456789abcdef')).toBe(false)
  })

  it('hears why when the host stops', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    await t.server.stop('remote_off')
    expect(await device.closing).toEqual({ type: 'closing', reason: 'remote_off' })
    await expect.poll(() => t.agentPorts[0]!.closed).toBe(true)
  })

  it('hears that the host cannot run sessions while its agent host is down', async () => {
    const t = await setup({ agentDown: true })
    const device = await t.connect()
    expect(await device.first).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(await device.closing).toEqual({ type: 'closing', reason: 'unavailable' })
  })
})

describe("a device's notifications", () => {
  // Requests the remote host answers itself, which the host protocol does not list.
  const ask = (device: TestDevice, method: string, params: unknown) =>
    (device.port.request as (method: string, params: unknown) => Promise<unknown>)(method, params)
  const target = { apns: { token: 'a1'.repeat(32), environment: 'sandbox' } }

  it('are offered from version 4, kept with the device, and never reach the agent host', async () => {
    const t = await setup({ push: true })
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    expect(await device.first).toMatchObject({
      protocol: 4,
      features: [
        'bytes',
        'load',
        'patch-image-refs',
        'tool-output-append',
        'structured-diff',
        'session-list-delta',
        'archived-sessions-lazy',
        'device-list-watch',
        'browser-select-tab',
        'session-scope',
        'session-authorized-root',
        'session-existing-worktree',
        'session-top-level',
        'manual-unread',
        'queue-reorder',
        'bot-routine-full-access',
        'routine-keep-all-runs',
        'bot-move-keeps-chats',
        'bot-work-spend',
        'personal-agent-v1',
        'yuyu-webhook-names',
        'response-stream',
        'list-etag',
        'data-lane',
        'file-transfer',
        'host-fs',
        'push',
        'web-push',
        'standby',
        'path-trial',
      ],
    })
    const state = await ask(device, 'notifications.set', {
      target,
      choices: { routines: true, muted: ['s1'] },
    })
    expect(state).toMatchObject({
      choices: { permission: true, routines: true, muted: ['s1'] },
      target: { apns: true, activityStart: false, activityUpdate: false },
      signedIn: false,
      host: { id: await relayHostId(t.relayKey.publicKey) },
    })
    expect(t.devices.push(t.phone.id)).toMatchObject({ target, choices: { routines: true } })
    expect(await ask(device, 'notifications.get', undefined)).toEqual(state)
    await expect(ask(device, 'notifications.set', { target: { apns: {} } })).rejects.toMatchObject({
      code: 'invalid_params',
    })
    const methods = t.forwarded.map((message) => (message as { method: string }).method)
    expect(methods.filter((method) => method.startsWith('notifications.'))).toEqual([])

    await t.server.removeDevice(t.phone.id)
    expect(t.devices.push(t.phone.id)).toBeNull()
  })

  it('are not offered to an older device, or by a host without its signing key', async () => {
    const t = await setup({ push: true })
    const older = await t.connect(undefined, { protocol: { min: 1, max: 3 } })
    expect(await older.first).toMatchObject({
      protocol: 3,
      features: [
        'bytes',
        'load',
        'patch-image-refs',
        'tool-output-append',
        'structured-diff',
        'session-list-delta',
        'archived-sessions-lazy',
        'device-list-watch',
        'browser-select-tab',
        'session-scope',
        'session-authorized-root',
        'session-existing-worktree',
        'session-top-level',
        'manual-unread',
        'queue-reorder',
        'bot-routine-full-access',
        'routine-keep-all-runs',
        'bot-move-keeps-chats',
        'bot-work-spend',
        'personal-agent-v1',
        'yuyu-webhook-names',
        'response-stream',
        'list-etag',
        'data-lane',
        'file-transfer',
        'host-fs',
        'standby',
        'path-trial',
      ],
    })
    await expect(ask(older, 'notifications.get', undefined)).rejects.toMatchObject({
      code: 'unavailable',
    })
    const plain = await setup()
    const device = await plain.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    expect(await device.first).toMatchObject({
      features: [
        'bytes',
        'load',
        'patch-image-refs',
        'tool-output-append',
        'structured-diff',
        'session-list-delta',
        'archived-sessions-lazy',
        'device-list-watch',
        'browser-select-tab',
        'session-scope',
        'session-authorized-root',
        'session-existing-worktree',
        'session-top-level',
        'manual-unread',
        'queue-reorder',
        'bot-routine-full-access',
        'routine-keep-all-runs',
        'bot-move-keeps-chats',
        'bot-work-spend',
        'personal-agent-v1',
        'yuyu-webhook-names',
        'response-stream',
        'list-etag',
        'data-lane',
        'file-transfer',
        'host-fs',
        'standby',
        'path-trial',
      ],
    })
    await expect(ask(device, 'notifications.set', { target })).rejects.toMatchObject({
      code: 'unavailable',
    })
  })

  it('answered from a notification after another answer, hear that it was answered', async () => {
    const t = await setup({ push: true, withAgent: true })
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await device.first
    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await device.port.open(session.id)
    await device.port.request('sessions.prompt', {
      sessionId: session.id,
      content: [{ type: 'text', text: '/permission' }],
    })
    let answer = { sessionId: session.id, requestId: '', optionId: '' }
    await device.port.untilEntry(session.id, (entry) => {
      if (entry.kind !== 'tool' || !entry.permission) return false
      const { requestId, options } = entry.permission
      const optionId = options.find((option) => option.kind === 'allow_once')!.id
      answer = { sessionId: session.id, requestId, optionId }
      return true
    })
    await device.port.request('permissions.respond', answer)
    await expect(device.port.request('permissions.respond', answer)).rejects.toMatchObject({
      code: 'not_found',
      data: { reason: 'already_answered' },
    })
  })

  it.each(['ios', 'android', 'desktop'])(
    'pairs and forwards 0.2.14-0.2.17 requests from %s',
    async (kind) => {
      const patch = { git: { backgroundFetch: true } }
      const t = await setup({
        withAgent: true,
        admin: async (_id, method, params) => {
          expect(method).toBe('settings.update')
          expect(params).toEqual({ patch })
          return { result: patch }
        },
      })
      const device = await t.connect(
        await generateKeyPair(),
        {
          client: { kind, version: '0.2.14', platform: kind },
          features: [],
          device: { name: 'Client', model: 'Test' },
        },
        t.openCode(),
      )
      await t.until(1, 'confirm')
      expect(t.pairing.answer(1, { add: true, name: 'Client' })).toBe(true)
      expect(await device.first).toMatchObject({ type: 'welcome' })
      expect(await call(device)('settings.update', { patch })).toEqual(patch)
      const session = await device.port.request('sessions.create', {
        agentId: 'fake-agent',
        projectPath: t.agent.project,
      })
      await device.port.open(session.id)
      await device.port.request('sessions.prompt', {
        sessionId: session.id,
        content: [{ type: 'text', text: '/permission' }],
      })
      let answer = { sessionId: session.id, requestId: '', optionId: '' }
      await device.port.untilEntry(session.id, (entry) => {
        if (entry.kind !== 'tool' || !entry.permission) return false
        const { requestId, options } = entry.permission
        const optionId = options.find((option) => option.kind === 'allow_once')!.id
        answer = { sessionId: session.id, requestId, optionId }
        return true
      })
      await device.port.request('permissions.respond', answer)
      await device.port.untilEntry(session.id, (entry) => entry.kind === 'turn_end')
      await device.close()
    },
  )

  async function patchHost(hold?: (id: number) => boolean) {
    const snapshots: number[] = []
    const t = await setup()
    const ports: PortChannel[] = []
    t.server.options.openAgentPort = async () => {
      const [remote, agent] = memoryPorts()
      ports.push(agent)
      agent.onMessage((message) => {
        const { id, method } = message as { id: number; method: string }
        if (method === 'sessions.show' && hold?.(id)) return
        if (method === 'sessions.snapshot') {
          snapshots.push(id)
          return
        }
        agent.send({ type: 'response', id })
      })
      return remote
    }
    return {
      connect: t.connect,
      devices: t.devices,
      server: t.server,
      phone: t.phone,
      ports,
      snapshots,
    }
  }

  const patch = (seq: number, size: number) => ({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 'a',
        seq,
        patches: [{ op: 'entry.appendText', id: 'e', text: 'x'.repeat(size) }],
      },
    },
  })

  const mobileHello = { protocol: { min: 1, max: PROTOCOL_VERSION } }
  const show = (device: TestDevice, sessionIds: string[]) =>
    call(device)('sessions.show', { sessionIds, patchResync: true })

  it('keeps large patches for phones that report visibility without opting in', async () => {
    const { connect, ports } = await patchHost()
    const phone = await connect(undefined, mobileHello)
    await phone.first
    await phone.port.request('sessions.show', { sessionIds: [] })
    ports[0]!.send(patch(1, 90 * 1024))
    await phone.port.request('sessions.show', { sessionIds: ['a'] })
    await phone.ack()
    ports[0]!.send(patch(2, 300 * 1024))
    await phone.port.request('sessions.show', { sessionIds: ['a'] })
    expect(phone.port.events.map((event) => event.type)).toEqual([
      'session.patches',
      'session.patches',
    ])
    expect(phone.messages).not.toContainEqual(expect.objectContaining({ type: 'resync' }))
  })

  it('reports the last skipped sequence even while a snapshot is in flight', async () => {
    const { connect, ports, snapshots } = await patchHost()
    const phone = await connect(undefined, mobileHello)
    await phone.first
    await show(phone, ['a'])
    ports[0]!.send(patch(1, 300 * 1024))
    await expect
      .poll(() => phone.messages.some((m) => (m as { type: string }).type === 'resync'))
      .toBe(true)
    const read = phone.port.request('sessions.snapshot', { sessionId: 'a' })
    await expect.poll(() => snapshots.length).toBe(1)
    ports[0]!.send(patch(2, 300 * 1024))
    ports[0]!.send({ type: 'response', id: snapshots[0], result: { seq: 1 } })
    expect(await read).toMatchObject({ seq: 1 })
    expect(phone.messages.filter((m) => (m as { type: string }).type === 'resync')).toEqual([
      { type: 'resync', sessionId: 'a', seq: 1 },
      { type: 'resync', sessionId: 'a', seq: 2 },
    ])
  })

  it('repairs hidden gaps on resume and delivers patches until visibility is confirmed', async () => {
    const { connect, ports } = await patchHost()
    const phone = await connect(undefined, mobileHello)
    const { resume: token } = (await phone.first) as { resume: string }
    await show(phone, ['a'])
    await show(phone, [])
    ports[0]!.send(patch(1, 90 * 1024))
    ports[0]!.send(patch(2, 1))
    await show(phone, [])
    phone.close()
    const back = await connect(undefined, {
      ...mobileHello,
      resume: { token, received: phone.received() },
    })
    expect(await back.first).toMatchObject({ resumed: { request: 3 } })
    ports[0]!.send(patch(3, 90 * 1024))
    ports[0]!.send(patch(4, 1))
    await back.port.request('sessions.watch', { sessionId: 'a' })
    expect(back.messages).toContainEqual({ type: 'resync', sessionId: 'a', seq: 2 })
    await back.send({ type: 'ack', received: phone.received() + back.received() })
    await expect
      .poll(() => back.port.events.map((e) => e.type === 'session.patches' && e.batch.seq))
      .toEqual([3, 4])
    await show(back, [])
    ports[0]!.send(patch(5, 90 * 1024))
    await show(back, ['a'])
    expect(back.messages).toContainEqual({ type: 'resync', sessionId: 'a', seq: 5 })
  })

  it('keeps late show replies for focus without restoring a stale patch budget', async () => {
    let waiting = false
    const t = await patchHost((id) => {
      if (id === 42) waiting = true
      return id === 42
    })
    const first = await t.connect(undefined, mobileHello)
    const { resume: token } = (await first.first) as { resume: string }
    await show(first, ['a'])
    await first.send({
      type: 'request',
      id: 42,
      method: 'sessions.show',
      params: { sessionIds: ['b'], patchResync: true },
    })
    await expect.poll(() => waiting).toBe(true)
    first.close()
    const back = await t.connect(undefined, {
      ...mobileHello,
      resume: { token, received: first.received() },
    })
    expect(await back.first).toMatchObject({ resumed: { request: 42 } })
    t.ports[0]!.send({ type: 'response', id: 42 })
    t.ports[0]!.send(patch(1, 90 * 1024))
    await back.port.request('sessions.watch', { sessionId: 'a' })
    expect(t.server.focusedSessions(t.phone.id)).toEqual(['b'])
    expect(back.port.events.map((event) => event.type)).toEqual(['session.patches'])
  })

  it('retains the gap after a transport ACK and a failed snapshot', async () => {
    const { connect, ports, snapshots } = await patchHost()
    const phone = await connect(undefined, mobileHello)
    const { resume: token } = (await phone.first) as { resume: string }
    await show(phone, [])
    ports[0]!.send(patch(1, 90 * 1024))
    await show(phone, ['a'])
    const gap = { type: 'resync', sessionId: 'a', seq: 1 }
    expect(phone.messages).toContainEqual(gap)
    await phone.ack()
    const read = phone.port.request('sessions.snapshot', { sessionId: 'a' })
    await expect.poll(() => snapshots.length).toBe(1)
    ports[0]!.send({
      type: 'error',
      id: snapshots[0],
      error: { code: 'unavailable', message: 'Try again' },
    })
    await expect(read).rejects.toMatchObject({ code: 'unavailable' })
    phone.close()
    const back = await connect(undefined, {
      ...mobileHello,
      resume: { token, received: phone.received() },
    })
    expect(await back.first).toMatchObject({ resumed: { request: 3 } })
    await expect.poll(() => back.messages).toContainEqual(gap)
  })

  it('keeps the last accepted visibility when sessions.show is rejected', async () => {
    const t = await setup({ withAgent: true })
    const phone = await t.connect(undefined, mobileHello)
    await phone.first
    await show(phone, ['a'])
    for (const params of [
      { sessionIds: Array(10).fill('b') },
      { sessionIds: [''] },
      { sessionIds: ['x'.repeat(257)] },
      { sessionIds: ['b'], focused: 'true' },
    ]) {
      await expect(
        call(phone)('sessions.show', { ...params, patchResync: true }),
      ).rejects.toMatchObject({
        code: 'invalid_params',
      })
      expect(t.server.focusedSessions(t.phone.id)).toEqual(['a'])
      expect(t.server.showing(t.phone.id, 'a')).toBe(true)
    }
  })

  it('resyncs a retained watch only when that phone shows it again', async () => {
    const { devices, ports, connect } = await patchHost()
    const second = await generateKeyPair()
    await devices.add({
      publicKey: base64(second.publicKey),
      name: 'Second',
      kind: 'ios',
      platform: 'ios',
      model: 'iPhone',
    })
    const first = await connect(undefined, mobileHello)
    await first.first
    const other = await connect(second, mobileHello)
    await other.first
    await show(first, ['a'])
    await show(other, ['a', 'b'])
    // Leaving a screen can keep the old watch alive without a new open on return.
    await show(first, ['b'])
    const summary = { type: 'event', event: { type: 'session.summary', summary: { id: 'a' } } }
    for (const port of ports) {
      port.send(patch(1, 90 * 1024))
      port.send(patch(2, 1))
      port.send(summary)
    }
    await show(first, ['b'])
    await show(other, ['a', 'b'])
    expect(first.messages).toContainEqual(summary)
    expect(first.port.events.filter((event) => event.type === 'session.patches')).toHaveLength(0)
    expect(other.port.events.filter((event) => event.type === 'session.patches')).toHaveLength(2)
    expect(first.messages).not.toContainEqual(expect.objectContaining({ type: 'resync' }))
    await show(first, ['a'])
    await show(first, ['a'])
    expect(first.messages.filter((m) => (m as { type: string }).type === 'resync')).toEqual([
      { type: 'resync', sessionId: 'a', seq: 2 },
    ])
    expect(other.messages).not.toContainEqual(expect.objectContaining({ type: 'resync' }))

    // An explicit unwatch ends the retained copy. The next visit reads its own snapshot.
    await show(other, [])
    ports[1]!.send(patch(3, 90 * 1024))
    await other.port.request('sessions.unwatch', { sessionId: 'a' })
    await other.port.request('sessions.watch', { sessionId: 'a' })
    await other.port.request('sessions.open', { sessionId: 'a' })
    await show(other, ['a'])
    expect(other.messages).not.toContainEqual(expect.objectContaining({ type: 'resync' }))
  })

  it('know which sessions a device shows in front while it is in the foreground', async () => {
    const t = await setup({ push: true, withAgent: true })
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await device.first
    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await device.port.open(session.id)
    expect(t.server.showing(t.phone.id, session.id)).toBe(true)
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])
    await device.send({ type: 'pace', ms: 1000 })
    await expect.poll(() => t.server.showing(t.phone.id, session.id)).toBe(false)
    // Focused sessions remain remembered across backgrounding so Live Activity keeps following them.
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])
    await device.send({ type: 'pace', ms: 0 })
    await device.port.request('sessions.show', { sessionIds: [] })
    expect(t.server.showing(t.phone.id, session.id)).toBe(false)
    expect(t.server.focusedSessions(t.phone.id)).toEqual([])

    // Re-open the session, then disconnect: focus survives background disconnect until a fresh
    // connection starts without showing a session (such as a cold relaunch on Home) or removal.
    await device.port.request('sessions.show', { sessionIds: [session.id] })
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])
    device.close()
    await expect.poll(() => t.server.foreground(t.phone.id)).toBe(false)
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])

    const relaunched = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await relaunched.first
    expect(t.server.focusedSessions(t.phone.id)).toEqual([])
    await relaunched.port.request('sessions.show', { sessionIds: [session.id] })
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])
    await t.server.removeDevice(t.phone.id)
    expect(t.server.focusedSessions(t.phone.id)).toEqual([])
  })

  it('leave a due reminder of what they opened while away to a device that shows reminders', async () => {
    const t = await setup({ push: true, withAgent: true })
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await device.first
    const open = async (reminders?: true) => {
      const { id } = await device.port.request('sessions.create', {
        agentId: 'fake-agent',
        projectPath: t.agent.project,
      })
      await device.port.request('reminders.set', { sessionId: id, at: Date.now() + 100 })
      await device.port.until(() =>
        device.port.events.some(
          (event) =>
            event.type === 'reminder.changed' &&
            event.reminder?.sessionId === id &&
            event.reminder.status === 'due',
        ),
      )
      await device.send({ type: 'pace', ms: 1000 })
      await expect.poll(() => t.server.foreground(t.phone.id)).toBe(false)
      const shown = { sessionIds: [id], opened: [id], ...(reminders ? { reminders } : {}) }
      await device.port.request('sessions.show', shown)
      await device.send({ type: 'pace', ms: 0 })
      await expect.poll(() => t.server.foreground(t.phone.id)).toBe(true)
      return id
    }
    const handled = await open()
    const kept = await open(true)
    const { reminders } = await device.port.request('reminders.list', {})
    const status = Object.fromEntries(reminders.map((item) => [item.sessionId, item.status]))
    expect(status).toEqual({ [handled]: 'done', [kept]: 'due' })
  })

  it('notifies notifications when a foreground device enters the background or disconnects', async () => {
    const t = await setup({ push: true })
    const spy = vi.spyOn(t.notifications!, 'deviceChanged')
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await device.first
    expect(t.server.foreground(t.phone.id)).toBe(true)

    await device.send({ type: 'pace', ms: BACKGROUND_PACE_MS })
    await expect.poll(() => t.server.foreground(t.phone.id)).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1)

    // Returning to foreground does not re-trigger the background transition, disconnecting does.
    await device.send({ type: 'pace', ms: 0 })
    await expect.poll(() => t.server.foreground(t.phone.id)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)

    device.close()
    await expect.poll(() => t.server.foreground(t.phone.id)).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('clears host sessions.show promptly when a remote device backgrounds or disconnects, and restores on foreground (#5160)', async () => {
    const t = await setup({ push: true, withAgent: true })
    const desktopKey = await generateKeyPair()
    await t.devices.add({
      publicKey: base64(desktopKey.publicKey),
      name: 'MacBook',
      kind: 'desktop',
      platform: 'darwin',
      model: 'MacBook Pro',
    })
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    const desktop = await t.connect(desktopKey, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    await Promise.all([device.first, desktop.first])

    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await device.port.open(session.id)
    expect(t.server.showing(t.phone.id, session.id)).toBe(true)

    const latestViewers = (): string[] | undefined => {
      for (let i = desktop.port.events.length - 1; i >= 0; i--) {
        const event = desktop.port.events[i]
        if (event && event.type === 'session.viewers' && event.sessionId === session.id) {
          return event.viewers.map((viewer) => (viewer.kind === 'device' ? viewer.id : 'host'))
        }
      }
      return undefined
    }

    await desktop.port.request('sessions.watch', { sessionId: session.id })
    await expect.poll(latestViewers).toEqual([t.phone.id])

    // Backgrounding the phone immediately clears its `shown` entry on agent-host while keeping focusedSessions for Live Activity.
    await device.send({ type: 'pace', ms: BACKGROUND_PACE_MS })
    await expect.poll(() => t.server.showing(t.phone.id, session.id)).toBe(false)
    await expect.poll(latestViewers).toEqual([])
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])

    // Returning to foreground restores its `shown` entry on agent-host.
    await device.send({ type: 'pace', ms: 0 })
    await expect.poll(() => t.server.showing(t.phone.id, session.id)).toBe(true)
    await expect.poll(latestViewers).toEqual([t.phone.id])

    // Dropping the connection (entering resumable away state) promptly clears `shown` on agent-host.
    device.close()
    await expect.poll(() => t.server.foreground(t.phone.id)).toBe(false)
    await expect.poll(latestViewers).toEqual([])
    expect(t.server.focusedSessions(t.phone.id)).toEqual([session.id])
  })
})

describe('a device session after its connection drops', () => {
  const protocol = { min: 1, max: PROTOCOL_VERSION }

  /** Connects, asks for `pace`, drops the connection and comes back once the foreground window passed. */
  async function dropAndReturn(pace: number) {
    const t = await setup({ resumeMs: 50, backgroundResumeMs: 5_000 })
    const device = await t.connect(undefined, { protocol })
    const { resume: token } = (await device.first) as { resume: string }
    await device.send({ type: 'pace', ms: pace })
    await new Promise((resolve) => setTimeout(resolve, 20))
    device.close()
    await new Promise((resolve) => setTimeout(resolve, 200))
    const again = await t.connect(undefined, {
      protocol,
      resume: { token, received: device.received() },
    })
    return (await again.first) as { resumed?: unknown }
  }

  it('waits longer for a device that went to the background', async () => {
    expect((await dropAndReturn(BACKGROUND_PACE_MS)).resumed).toEqual({ request: 0 })
  })

  it('waits the foreground window for a device in the foreground', async () => {
    expect((await dropAndReturn(0)).resumed).toBeUndefined()
  })
})

describe('a device session moving to another path', () => {
  const protocol = { min: 1, max: PROTOCOL_VERSION }
  const renames = (messages: unknown[]): string[] =>
    messages
      .filter((message) => (message as { type?: unknown }).type === 'host.renamed')
      .map((message) => (message as { name: string }).name)
  const typeOf = (message: unknown) => (message as { type?: unknown }).type

  /** A connection of the phone with a hello of its own, counting from `received`. */
  function open(t: Awaited<ReturnType<typeof setup>>, hello: object, received = 0) {
    const [deviceEnd, hostEnd] = memoryTransports()
    t.server.accept(hostEnd)
    return connectDevice({
      transport: deviceEnd,
      hostKey: t.hostKey.publicKey,
      key: t.phoneKey,
      hello: { protocol, ...hello },
      received,
    })
  }

  it('goes on on the new connection with nothing lost or repeated, keeping the old as standby', async () => {
    const t = await setup()
    // Joins and not names, of which the newest of those that wait would do.
    const join = (id: string): void =>
      t.server.adminEvent(
        { type: 'remote.deviceJoined', device: { id, name: id }, via: 'code' },
        null,
      )
    const joins = (messages: unknown[]): string[] =>
      messages.flatMap((message) => {
        const { event } = message as { event?: HostAdminEvent }
        return event?.type === 'remote.deviceJoined' ? [event.device.id] : []
      })
    const relay = await t.connect(undefined, { protocol })
    const welcome = (await relay.first) as { resume: string; features: string[] }
    expect(welcome.features).toContain('standby')
    join('A1')
    join('A2')
    await expect.poll(() => joins(relay.messages)).toEqual(['A1', 'A2'])

    // From its hello on the new path the device reads nothing of its session on the old one.
    const received = relay.received()
    const before = joins(relay.messages)
    const seen = relay.messages.length
    const direct = await open(
      t,
      { resume: { token: welcome.resume, received }, standby: 'keep' },
      received,
    )
    // These leave on the old connection while the hello is on its way.
    join('B1')
    join('B2')
    expect(await direct.first).toMatchObject({ type: 'welcome', resumed: { request: 0 } })
    join('C1')
    await expect.poll(() => joins(direct.messages)).toEqual(['B1', 'B2', 'C1'])
    expect([...before, ...joins(direct.messages)]).toEqual(['A1', 'A2', 'B1', 'B2', 'C1'])

    // The old connection is the standby: nothing of the session comes on it after it says so.
    await expect.poll(() => relay.messages.slice(seen).map(typeOf)).toContain('standby')
    const standingBy = relay.messages.indexOf(
      relay.messages.slice(seen).find((message) => typeOf(message) === 'standby'),
    )
    expect(joins(relay.messages.slice(standingBy))).toEqual([])
    expect(t.server.online()).toEqual([t.phone.id])
  })

  it('loses the standby too when the owner disconnects the device', async () => {
    const t = await setup()
    const relay = await t.connect(undefined, { protocol })
    const welcome = (await relay.first) as { resume: string }
    const received = relay.received()
    const direct = await open(
      t,
      { resume: { token: welcome.resume, received }, standby: 'keep' },
      received,
    )
    const moved = (await direct.first) as { resume: string }
    await expect.poll(() => relay.messages.map(typeOf)).toContain('standby')
    expect(await t.server.disconnectDevice(t.phone.id)).toBe(true)
    expect(await direct.closing).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(await relay.closing).toEqual({ type: 'closing', reason: 'unavailable' })
    // Nor does the token of the session that ended bring it back.
    const resumed = await open(t, { resume: { token: moved.resume, received: 0 } })
    expect(await resumed.first).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(t.server.online()).toEqual([])
  })

  it('promotes the standby when the path it moved to fails, going on from what came', async () => {
    const t = await setup()
    const relay = await t.connect(undefined, { protocol })
    const welcome = (await relay.first) as { resume: string }
    t.server.setHostName('A1')
    await expect.poll(() => renames(relay.messages)).toEqual(['A1'])
    const received = relay.received()
    const direct = await open(
      t,
      { resume: { token: welcome.resume, received }, standby: 'keep' },
      received,
    )
    const moved = (await direct.first) as { resume: string }
    await expect.poll(() => relay.messages.map(typeOf)).toContain('standby')
    t.server.setHostName('B1')
    await expect.poll(() => renames(direct.messages)).toEqual(['B1'])

    // The direct path goes; the standby takes the session over at once, without a handshake.
    direct.close()
    await expect.poll(() => t.server.online()).toEqual([])
    t.server.setHostName('C1')
    const promoted = relay.messages.length
    await relay.send({ type: 'standby.promote', received: direct.received() })
    await expect.poll(() => relay.messages.slice(promoted).map(typeOf)).toContain('welcome')
    const again = relay.messages.slice(promoted)
    expect(again[0]).toMatchObject({ type: 'welcome', resumed: { request: 0 } })
    expect((again[0] as { resume: string }).resume).not.toBe(moved.resume)
    t.server.setHostName('D1')
    await expect.poll(() => renames(relay.messages.slice(promoted))).toEqual(['C1', 'D1'])
    expect(t.server.online()).toEqual([t.phone.id])
  })

  it('takes a joining connection as the standby without spending the token', async () => {
    const t = await setup()
    const direct = await t.connect(undefined, { protocol })
    const welcome = (await direct.first) as { resume: string }
    const relay = await open(t, { resume: { token: welcome.resume, received: 0 }, standby: 'join' })
    expect(await relay.first).toEqual({ type: 'standby' })
    t.server.setHostName('A1')
    await expect.poll(() => renames(direct.messages)).toEqual(['A1'])
    expect(relay.messages).toEqual([])

    // The welcome's token still resumes the session.
    direct.close()
    await expect.poll(() => t.server.online()).toEqual([])
    const back = await open(t, { resume: { token: welcome.resume, received: direct.received() } })
    expect(await back.first).toMatchObject({ type: 'welcome', resumed: { request: 0 } })
  })

  it('logs each connection, move and loss with its kind of path, and no address or token', async () => {
    const t = await setup()
    const secrets = ['relay.example.test', '192.168.1.9']
    const welcomes = (device: TestDevice) =>
      device.messages.filter((message) => typeOf(message) === 'welcome') as { resume: string }[]
    /** Connects over `path`, going on with the session from the first `received` messages. */
    const over = async (path: AcceptVia, received?: number, standby?: 'keep' | 'join') => {
      const [deviceEnd, hostEnd] = memoryTransports()
      t.server.accept(hostEnd, path, { relay: `https://${secrets[0]}`, address: secrets[1]! })
      const resume = received === undefined ? {} : { resume: { token: secrets.at(-1), received } }
      const device = await connectDevice({
        transport: deviceEnd,
        hostKey: t.hostKey.publicKey,
        key: t.phoneKey,
        hello: { protocol, ...resume, ...(standby ? { standby } : {}) },
        received,
      })
      const { resume: token } = (await device.first) as { resume?: string }
      if (token) secrets.push(token)
      return device
    }
    const drop = async (device: TestDevice) => {
      device.close()
      await expect.poll(() => t.server.online()).toEqual([])
    }

    const relay = await over('official-relay')
    const direct = await over('direct', relay.received(), 'keep')
    await drop(direct)
    const received = direct.received()
    await relay.send({ type: 'standby.promote', received })
    await expect.poll(() => welcomes(relay)).toHaveLength(1)
    // The phone gives up a move and goes on where it was.
    await relay.send({ type: 'standby.promote', received })
    await expect.poll(() => welcomes(relay)).toHaveLength(2)
    secrets.push(...welcomes(relay).map(({ resume }) => resume))
    await drop(relay)
    const back = await over('p2p', received)
    const spare = await over('own-relay', 0, 'join')
    spare.close()
    await expect.poll(() => t.paths.at(-1)).toContain('standby closed')
    await over('direct', back.received())
    await t.server.stop('remote_off')

    const device = `info: Device ${t.phone.id} `
    expect(t.paths.map((line) => line.replace(device, ''))).toEqual([
      'connected over official-relay: new session',
      'moved from official-relay to direct: new connection, old one kept as standby',
      'disconnected from direct: closed without a close code',
      // This one says nothing before; a device pings at once after its welcome.
      'answered over official-relay',
      'connected over official-relay: standby took over',
      'answered over official-relay',
      'stayed on official-relay: move given up',
      'disconnected from official-relay: closed without a close code',
      'connected over p2p: session resumed',
      'connected over own-relay: standby',
      'disconnected from own-relay: standby closed without a close code',
      'moved from p2p to direct: new connection',
      'disconnected from direct: closed by this computer (remote_off)',
    ])
    const all = [...t.paths, ...t.logs].join('\n')
    for (const secret of secrets) expect(all).not.toContain(secret)
  })

  it('names the relay and how quick it was, for this computer alone', async () => {
    let clock = Date.now()
    const t = await setup({
      now: () => clock,
      regions: {
        offered: () => false,
        message: () => null,
        preferred: () => {},
        seen: () => {},
        relayNode: (origin) => ({ name: origin.includes('one') ? 'Harbor' : 'Osaka', rtt: 41 }),
      },
    })
    const over = async (relay: string, resume?: { token: string; received: number }) => {
      const [deviceEnd, hostEnd] = memoryTransports()
      t.server.accept(hostEnd, 'community-relay', { relay })
      const device = await connectDevice({
        transport: deviceEnd,
        hostKey: t.hostKey.publicKey,
        key: t.phoneKey,
        hello: { protocol, ...(resume ? { resume } : {}) },
      })
      const { resume: token } = (await device.first) as { resume: string }
      await device.send({ type: 'ping' })
      return { device, token }
    }
    const { device, token } = await over('https://one.example.test')
    // The third of these waits 7 s for the first two.
    for (let n = 1; n <= 3; n++) {
      const text = 'x'.repeat(50 * 1024)
      t.server.adminEvent({ type: 'test', n, text } as unknown as HostAdminEvent, null)
    }
    await expect.poll(() => device.received()).toBe(2)
    clock += 7_000
    await device.ack()
    await expect.poll(() => device.received()).toBe(3)
    clock += 2_000
    await over('https://two.example.test', { token, received: 3 })
    await expect.poll(() => t.paths).toHaveLength(4)

    const [harbor, osaka] = ['Harbor', 'Osaka'].map((node) => ({ node, hostMs: 41 }))
    const backlog = { behindMs: 9_000, queuedBytes: expect.any(Number), bytesPerSec: 0 }
    expect(t.pathData).toEqual([
      { local: harbor },
      { local: { ...harbor, ms: expect.any(Number) } },
      { local: { ...osaka, from: { ...harbor, ...backlog } } },
      { local: { ...osaka, ms: expect.any(Number) } },
    ])
    expect([...t.paths, ...t.logs].join()).not.toMatch(/Harbor|Osaka/)
    expect(JSON.stringify([t.paths, t.pathData, t.logs])).not.toContain('example.test')
  })

  it('ends a joining connection whose session is gone', async () => {
    const t = await setup()
    const relay = await open(t, { resume: { token: 'gone', received: 0 }, standby: 'join' })
    expect(await relay.closing).toBeNull()
    expect(relay.messages).toEqual([])
    expect(t.agentPorts).toEqual([])
  })

  it('is resumed through the route that wins a dial, the slower one saying nothing', async () => {
    const t = await setup()
    const first = await t.connect(undefined, { protocol })
    const { resume: token } = (await first.first) as { resume: string }
    first.close()
    await expect.poll(() => t.server.online()).toEqual([])

    // The slow route's answer comes last, but what it sends reaches the host first. Each end hears
    // its messages, and then the close, `ms` late.
    const late = (transport: Transport, ms: number): Transport => ({
      ...transport,
      onMessage: (listener) =>
        transport.onMessage((message) => void setTimeout(() => listener(message), ms)),
      onClose: (listener) => transport.onClose(() => void setTimeout(listener, ms)),
    })
    const routes: Record<string, { up: number; down: number }> = {
      fast: { up: 40, down: 0 },
      slow: { up: 0, down: 60 },
    }
    const result = await dial({
      addresses: [
        { host: 'fast', port: 1 },
        { host: 'slow', port: 1 },
      ],
      connect: async (address) => {
        const [deviceEnd, hostEnd] = memoryTransports()
        const { up, down } = routes[address.host]!
        t.server.accept(late(hostEnd, up))
        return late(deviceEnd, down)
      },
      start: (transport) =>
        startDeviceChannel({
          transport,
          hostKey: t.hostKey.publicKey,
          key: t.phoneKey,
          hello: null,
        }),
      hello: {
        type: 'hello',
        protocol,
        client: { kind: 'ios', version: '1.0.0', platform: 'ios' },
        resume: { token, received: first.received() },
      },
      timeoutMs: 5_000,
    })
    if (result.kind !== 'open') throw new Error(`Not open: ${result.kind}`)
    const welcome = await new Promise((resolve) => result.channel.onMessage(resolve))
    expect(welcome).toMatchObject({ type: 'welcome', resumed: { request: 0 } })
    expect(t.agentPorts).toHaveLength(1)
  })
})

describe('the handshake', () => {
  it('refuses a key the host does not know at the first message, only counting it', async () => {
    const t = await setup()
    const stranger = await generateKeyPair()
    const device = await t.connect(stranger)
    expect(await device.closing).toBeNull()
    expect(t.server.refused).toBe(1)
    expect(t.changes()).toBe(1)
    expect(t.agentPorts).toEqual([])
    expect(t.logs).toEqual([])
  })

  it('refuses a damaged grant while another device stays paired', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const other = await t.devices.add({
      publicKey: base64(key.publicKey),
      name: 'Tablet',
      kind: 'ios',
      platform: 'ios',
      model: '',
    })
    const file = path.join(t.dir, 'remote', 'devices.json')
    const data = JSON.parse(await readFile(file, 'utf8')) as {
      devices: { id: string; name: string }[]
    }
    for (const item of data.devices) if (item.id === t.phone.id) item.name = ''
    await writeFile(file, JSON.stringify(data))
    t.server.options.devices = await DeviceStore.load(t.dir, () => {})
    expect(await (await t.connect()).closing).toBeNull()
    expect(t.agentPorts).toEqual([])
    expect(t.server.options.devices.withKey(key.publicKey)).toEqual(other)
    expect(await (await t.connect(key)).first).toMatchObject({ type: 'welcome' })
  })

  it('keeps an unread link suspended instead of unlinking it on the next start', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const device = await t.devices.add({
      publicKey: base64(key.publicKey),
      name: 'Laptop',
      kind: 'desktop',
      platform: 'linux',
      model: '',
      twoWayHostId: t.phone.id,
    })
    if (!device) throw new Error('Expected a linked device')
    await writeFile(
      path.join(t.dir, 'remote', 'hosts.json'),
      JSON.stringify({ version: 1, hosts: [{ id: t.phone.id, name: null }] }),
    )
    const pairing = new TwoWayPairing({
      client: () => null,
      server: () => t.server,
      own: () => null,
      prompt: () => {},
    })
    await HostStore.load(t.dir, () => {})
    const hosts = await HostStore.load(t.dir, () => {})
    await pairing.reconcile(t.server, hosts)
    expect(t.server.suspendedLinks.has(device.id)).toBe(true)
    expect(t.devices.get(device.id)?.twoWayHostId).toBe(t.phone.id)
    const denied = await t.connect(key)
    expect(await denied.closing).toEqual({ type: 'closing', reason: 'unavailable' })
    expect(t.agentPorts).toEqual([])
  })

  it.each([true, false])(
    'rejects a damaged removal on reconnect (readable key: %s)',
    async (readable) => {
      const t = await setup({ account: 'acc_a' })
      await t.server.removeDevice(t.phone.id)
      const key = await generateKeyPair()
      const peer = await t.devices.add({
        publicKey: base64(key.publicKey),
        name: 'Tablet',
        kind: 'ios',
        platform: 'ios',
        model: '',
      })
      const file = path.join(t.dir, 'remote', 'devices.json')
      const data = JSON.parse(await readFile(file, 'utf8')) as {
        removed: Record<string, unknown>[]
      }
      for (const entry of data.removed) {
        if (readable) entry.removedAt = null
        else entry.publicKey = '?'
      }
      await writeFile(file, JSON.stringify(data))
      t.server.options.devices = await DeviceStore.load(t.dir, () => {})
      const device = await t.connect()
      expect(await device.closing).toEqual(readable ? { type: 'closing', reason: 'removed' } : null)
      expect(t.agentPorts).toEqual([])
      expect(t.server.options.devices.get(t.phone.id)).toBeNull()
      expect(t.server.options.devices.withKey(key.publicKey)).toEqual(peer)
    },
  )

  it('lets a removed device finish it and tells it why after its hello, not counting it', async () => {
    const t = await setup()
    await t.server.removeDevice(t.phone.id)
    const changes = t.changes()
    const device = await t.connect()
    expect(await device.first).toEqual({ type: 'closing', reason: 'removed' })
    expect(await device.closing).toEqual({ type: 'closing', reason: 'removed' })
    expect(t.server.refused).toBe(0)
    expect(t.changes()).toBe(changes)
    expect(t.agentPorts).toEqual([])
    expect(t.server.online()).toEqual([])
    expect(t.logs).toEqual([`info: Told device ${t.phone.id} that it was removed`])
    expect(t.activity.list(t.phone.id).map((event) => event.kind)).toEqual(['removed'])

    // A stranger is still dropped at its first message, and only counted.
    const stranger = await t.connect(await generateKeyPair())
    expect(await stranger.closing).toBeNull()
    expect(t.server.refused).toBe(1)
    expect(t.logs).toHaveLength(1)
  })

  it('tells a removed device nothing before its hello', async () => {
    const t = await setup({ helloTimeoutMs: 50 })
    await t.server.removeDevice(t.phone.id)
    const device = await t.connect(undefined, null)
    expect(await device.closing).toBeNull()
    expect(t.server.refused).toBe(0)
    expect(t.logs).toEqual([])
  })

  it('welcomes a removed device paired again between its handshake and its hello', async () => {
    const t = await setup()
    await t.server.removeDevice(t.phone.id)
    const device = await t.connect(undefined, null)
    expect(await device.answered).toBe(true)
    await t.devices.add({
      publicKey: base64(t.phoneKey.publicKey),
      name: 'Phone',
      kind: 'ios',
      platform: 'ios',
      model: 'iPhone 17 Pro',
    })
    await device.send({
      type: 'hello',
      protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      client: { kind: 'ios', version: '1.0.0', platform: 'ios' },
    })
    expect(await device.first).toMatchObject({ type: 'welcome', device: { id: t.phone.id } })
    expect(t.server.online()).toEqual([t.phone.id])
    expect(t.logs).toEqual([])
  })

  it('refuses a first message that is not a handshake', async () => {
    const t = await setup()
    const [deviceEnd, hostEnd] = memoryTransports()
    t.server.accept(hostEnd)
    const closed = new Promise<void>((resolve) => deviceEnd.onClose(() => resolve()))
    deviceEnd.send(new Uint8Array(96))
    await closed
    expect(t.server.refused).toBe(1)
  })

  it('closes a connection that says no hello in time', async () => {
    const t = await setup({ helloTimeoutMs: 50 })
    const device = await t.connect(undefined, null)
    expect(await device.closing).toBeNull()
    expect(t.agentPorts).toEqual([])
  })
})

describe("a device's pings", () => {
  const protocol = { min: 1, max: PROTOCOL_VERSION }

  it('are answered as long as they ask, before the hello of a device it knows too', async () => {
    const t = await setup()
    const device = await t.connect(undefined, null)
    await device.answered
    await device.send({ type: 'ping', pad: 2_000 })
    await expect.poll(() => device.answers).toHaveLength(1)
    expect(device.answers[0]!.pad).toHaveLength(2_000)
    expect(t.server.online()).toEqual([])
    // The session may still come to the path that was tried.
    const client = { kind: 'desktop', version: '1.0.0', platform: 'macos' }
    await device.send({ type: 'hello', protocol, client })
    expect(await device.first).toMatchObject({ type: 'welcome' })
    await device.send({ type: 'ping', pad: 3_000 })
    await expect.poll(() => device.answers).toHaveLength(2)
    expect(device.answers[1]!.pad).toHaveLength(3_000)
  })

  it.each([
    ['more often than the trials do', { type: 'ping', pad: 100 }, TRIAL_PADS.length + TIMED_PINGS],
    ['for nothing', { type: 'ping' }, 0],
    ['for more than a host gives', { type: 'ping', pad: 16 * 1024 + 1 }, 0],
  ])('end the connection when they ask %s before the hello', async (_, ping, answered) => {
    const t = await setup()
    const device = await t.connect(undefined, null)
    await device.answered
    for (let i = 0; i <= answered; i++) await device.send(ping).catch(() => {})
    expect(await device.closing).toEqual({ type: 'closing', reason: 'invalid' })
    expect(device.answers).toHaveLength(answered)
  })

  it('get no answer from a host that removed the device, before the hello', async () => {
    const t = await setup()
    await t.server.removeDevice(t.phone.id)
    const device = await t.connect(undefined, null)
    await device.answered
    await device.send({ type: 'ping', pad: 2_000 })
    await device.closing
    expect(device.answers).toEqual([])
  })

  describe('hear for how long more has waited than gets through', () => {
    /** A device that got two long messages, while a third has waited for them for 7 s. */
    async function behind() {
      let clock = Date.now()
      const t = await setup({ now: () => clock })
      const say = (n: number): void => {
        const text = 'x'.repeat(50 * 1024)
        t.server.adminEvent({ type: 'test', n, text } as unknown as HostAdminEvent, null)
      }
      const pass = (ms: number): void => void (clock += ms)
      const asking = (device: Awaited<ReturnType<typeof t.connect>>) => async () => {
        const before = device.answers.length
        await device.send({ type: 'ping' })
        await expect.poll(() => device.answers.length).toBe(before + 1)
        return device.answers.at(-1)!.behind
      }
      const device = await t.connect(undefined, { protocol })
      const { resume: token } = (await device.first) as { resume: string }
      const told = asking(device)
      expect(await told()).toBe(0)
      // Two of these fit on the way at first, and the third has to wait for them.
      for (let n = 1; n <= 3; n++) say(n)
      await expect.poll(() => device.received()).toBe(2)
      pass(7_000)
      expect(await told()).toBe(0)
      await device.ack()
      await expect.poll(() => device.received()).toBe(3)
      expect(await told()).toBe(7_000)
      return { t, device, token, told, asking, say, pass }
    }

    it('for some seconds after the last that waited long', async () => {
      const { told, pass } = await behind()
      pass(9_999)
      expect(await told()).toBe(16_999)
      pass(1)
      expect(await told()).toBe(0)
    })

    it('until something finds nothing waiting and goes at once', async () => {
      const { device, told, say, pass } = await behind()
      say(4)
      say(5)
      pass(7_000)
      await device.ack()
      await expect.poll(() => device.received()).toBe(4)
      expect(await told()).toBe(14_000)
      // This one waits no longer than a packet that was lost may take.
      pass(900)
      await device.ack()
      await expect.poll(() => device.received()).toBe(5)
      expect(await told()).toBe(14_900)
      await device.ack()
      say(6)
      await expect.poll(() => device.received()).toBe(6)
      expect(await told()).toBe(0)
    })

    it('on the connection the session is on', async () => {
      const { t, device, token, asking, say, pass } = await behind()
      say(4)
      pass(7_000)
      const received = device.received()
      const next = await t.connect(undefined, { protocol, resume: { token, received } })
      await next.first
      await expect.poll(() => next.received()).toBe(1)
      pass(3_000)
      expect(await asking(next)()).toBe(3_000)
    })
  })
})

describe('hello and welcome', () => {
  it('agrees on the newest version both sides speak', async () => {
    const t = await setup()
    const device = await t.connect(undefined, { protocol: { min: 1, max: 7 } })
    expect(await device.first).toMatchObject({ type: 'welcome', protocol: PROTOCOL_VERSION })
  })

  it('says to update the host when the device speaks only newer versions, then closes', async () => {
    const t = await setup()
    const newer = { min: PROTOCOL_VERSION + 1, max: PROTOCOL_VERSION + 2 }
    const device = await t.connect(undefined, { protocol: newer })
    expect(await device.first).toEqual({ type: 'closing', reason: 'update_host' })
    expect(await device.closing).toEqual({ type: 'closing', reason: 'update_host' })
    expect(t.agentPorts).toEqual([])
  })

  it('closes on a hello that is not one', async () => {
    const t = await setup()
    const device = await t.connect(undefined, { client: { kind: 'ios' } })
    expect(await device.first).toEqual({ type: 'closing', reason: 'invalid' })
  })

  it('ignores fields it does not know', async () => {
    const t = await setup()
    const device = await t.connect(undefined, { resume: 'token', model: 'iPhone' })
    expect(await device.first).toMatchObject({ type: 'welcome' })
  })
})

describe('durable pairing boundaries', () => {
  function pauseWrite(t: Awaited<ReturnType<typeof setup>>) {
    const file = (t.devices as unknown as { file: { flushWritten(): Promise<boolean> } }).file
    const flush = file.flushWritten.bind(file)
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(file, 'flushWritten').mockImplementationOnce(async () => {
      const result = await flush()
      reached.resolve()
      await release.promise
      return result
    })
    return { reached, release }
  }

  it('does not sweep a replacement while it is committing', async () => {
    let now = 1
    const t = await setup({ now: () => now })
    now += 91 * DAY
    const { reached, release } = pauseWrite(t)
    const replacement = t.devices.add({ ...t.phone, name: 'Replacement' })
    await reached.promise
    await t.server.sweep()
    release.resolve()
    expect((await replacement)?.name).toBe('Replacement')
    expect(t.devices.get(t.phone.id)?.name).toBe('Replacement')
  })

  it('does not inherit a new approval between an existing handshake and its hello', async () => {
    const t = await setup({ now: () => 42 })
    const device = await t.connect(undefined, null)
    await device.answered
    await t.devices.add({ ...t.phone, name: 'Replacement' })
    await device.send({
      type: 'hello',
      protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      client: { kind: 'ios', version: '1.0.0', platform: 'ios' },
    })
    expect(((await device.first) as { type: string } | null)?.type).toBe('closing')
    expect(t.agentPorts).toHaveLength(0)
    expect(t.server.online()).toEqual([])
  })

  it('applies the same failed removal to controls, pending handshakes, lanes and reconnects', async () => {
    const t = await setup()
    const control = await t.connect()
    await control.first
    const pending = await t.connect(undefined, null)
    await pending.answered
    const lane = await t.connect(undefined, { role: 'data' })
    await lane.first
    await t.devices.flush()
    const unblock = blockFileWrites(path.join(t.dir, 'remote', 'devices.json'))
    try {
      expect(await t.server.removeDevice(t.phone.id)).toBe(false)
      const again = await t.connect()
      const result = await Promise.all([
        control.closing,
        pending.closing,
        lane.closing,
        again.closing,
      ])
      expect((await DeviceStore.load(t.dir, () => {})).get(t.phone.id)?.name).toBe('Phone')
      expect(result.map((item) => item?.reason)).toEqual(Array(4).fill('unavailable'))
      expect(t.server.online()).toEqual([])
    } finally {
      unblock()
      await t.devices.flush()
    }
    const after = await t.connect()
    expect((await after.closing)?.reason).toBe('removed')
  })

  it('does not admit a reapproval removed before its write completes', async () => {
    const t = await setup()
    const { reached, release } = pauseWrite(t)
    const device = await t.pairWith(t.openCode(), t.phoneKey)
    await t.until(1, 'confirm')
    t.pairing.answer(1, { add: true, name: 'Again' })
    await reached.promise
    const removed = await t.server.removeDevice(t.phone.id)
    release.resolve()
    expect(removed).toBe(true)
    expect(((await device.first) as { type: string } | null)?.type).not.toBe('welcome')
    expect(t.agentPorts).toHaveLength(0)
    expect(t.server.online()).toEqual([])
    expect((await DeviceStore.load(t.dir, () => {})).get(t.phone.id)).toBeNull()
  })

  it('closes an obsolete agent port when a same-timestamp approval replaced it', async () => {
    const t = await setup({ now: () => 42 })
    const open = t.server.options.openAgentPort
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(t.server.options, 'openAgentPort').mockImplementationOnce(async (...args) => {
      const port = await open(...args)
      reached.resolve()
      await release.promise
      return port
    })
    const device = await t.connect()
    await reached.promise
    await t.server.addDevice({ ...t.phone, name: 'Replacement' }, 'ssh')
    release.resolve()
    expect(((await device.first) as { type: string } | null)?.type).not.toBe('welcome')
    await expect.poll(() => t.agentPorts[0]?.closed).toBe(true)
    expect(t.server.online()).toEqual([])
  })

  it('rechecks each unseen record after a preceding removal yields', async () => {
    let now = 1
    const t = await setup({ now: () => now })
    const key = await generateKeyPair()
    const target = { ...t.phone, publicKey: base64(key.publicKey) }
    const added = (await t.devices.add(target))!
    now += 91 * DAY
    const remove = t.server.removeDevice.bind(t.server)
    vi.spyOn(t.server, 'removeDevice').mockImplementationOnce(async (...args) => {
      const result = await remove(...args)
      await t.devices.add({ ...target, name: 'Replacement' })
      return result
    })
    await t.server.sweep()
    expect(t.devices.get(added.id)?.name).toBe('Replacement')
  })

  it('does not let a concurrent rename persist a failed grant', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const { options } = (t.devices as unknown as { file: { options: JsonFileOptions<unknown> } })
      .file
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let attempts = 0
    options.writeFile = async (file, contents) => {
      if (++attempts === 1) {
        reached.resolve()
        await release.promise
      }
      // Only the second snapshot succeeds; no later correction can hide a leaked grant.
      if (attempts !== 2) throw new Error('Synthetic write failure')
      return writeFileAtomic(file, contents)
    }
    try {
      const grant = t.devices.add({ ...t.phone, publicKey: base64(key.publicKey) })
      await reached.promise
      const renamed = t.devices.rename(t.phone.id, 'Renamed')
      release.resolve()
      expect(!!(await grant)).toBe(false)
      await renamed
      const loaded = await DeviceStore.load(t.dir, () => {})
      expect(loaded.get(t.phone.id)?.name).toBe('Renamed')
      expect(!!loaded.withKey(key.publicKey)).toBe(false)
    } finally {
      delete options.writeFile
      await t.devices.flush()
    }
  })

  it('does not report or keep a failed device add, even after writes recover', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const unblock = blockFileWrites(path.join(t.dir, 'remote', 'devices.json'))
    try {
      const fresh = await t.server.addDevice({ ...t.phone, publicKey: base64(key.publicKey) })
      const changed = await t.server.addDevice({ ...t.phone, name: 'Replacement' })
      expect([
        !!fresh,
        !!changed,
        t.joined.length,
        t.devices.list().length,
        t.devices.get(t.phone.id)?.name,
      ]).toEqual([false, false, 0, 1, 'Phone'])
    } finally {
      unblock()
      await t.devices.flush()
    }
    const loaded = await DeviceStore.load(t.dir, () => {})
    expect(loaded.get(t.phone.id)?.name).toBe('Phone')
    expect(loaded.withKey(key.publicKey)).toBeNull()
  })
})

describe('pairing rollback', () => {
  const feature = 'pairing-rollback-v2'
  async function grant(t: Awaited<ReturnType<typeof setup>>, key: KeyPair, n: number) {
    const device = await t.connect(
      key,
      {
        client: { kind: 'ios', version: '1', platform: 'iOS' },
        device: { name: 'Phone', model: 'iPhone' },
        features: [feature],
      },
      t.openCode(n),
    )
    await t.until(n, 'confirm')
    t.pairing.answer(n, { add: true, name: 'Phone ' + n })
    return device
  }

  async function approve(t: Awaited<ReturnType<typeof setup>>, key: KeyPair, n: number) {
    const device = await grant(t, key, n)
    expect(await device.first).toMatchObject({
      type: 'welcome',
      features: expect.arrayContaining([feature]),
    })
    return device
  }

  it('does not accept v1 as proof of a durable rollback', async () => {
    const t = await setup()
    const device = await t.connect(
      await generateKeyPair(),
      {
        device: { name: 'Phone', model: 'iPhone' },
        features: ['pairing-rollback-v1'],
      },
      t.openCode(1),
    )
    await t.until(1, 'confirm')
    t.pairing.answer(1, { add: true, name: 'Phone' })
    const welcome = (await device.first) as { features: string[] }
    expect(welcome.features.filter((f) => f.startsWith('pairing-rollback-'))).toEqual([])
    expect(await call(device)('pairing.rollback', {})).toBe('unknown')
  })

  it('negotiates durable rollback only for a fresh v2 code session', async () => {
    const t = await setup()
    const device = await grant(t, await generateKeyPair(), 1)
    const welcome = (await device.first) as { features: string[] }
    expect(welcome.features.includes(feature)).toBe(true)
    const existing = await t.connect(t.phoneKey, { features: [feature] })
    const known = (await existing.first) as { features: string[] }
    expect(known.features.includes(feature)).toBe(false)
  })

  it('retires rollback authority before dispatching an attach even if its reply is lost', async () => {
    const t = await setup({
      admin: async () => {
        throw new Error('Synthetic lost reply')
      },
    })
    const key = await generateKeyPair()
    const device = await approve(t, key, 1)
    const rpc = call(device)
    await expect(rpc('account.attach', {})).rejects.toMatchObject({ code: 'internal' })
    const result = await Promise.race([
      rpc('pairing.rollback', {}).catch(() => 'closed'),
      device.closing.then((event) => event?.reason),
    ])
    expect(result).toBe('unknown')
    expect(!!(await DeviceStore.load(t.dir, () => {})).withKey(key.publicKey)).toBe(true)
  })

  it('does not transfer rollback authority to a resumed connection', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const protocol = { min: 1, max: PROTOCOL_VERSION }
    const first = await t.connect(
      key,
      { protocol, device: { name: 'Phone', model: 'iPhone' }, features: [feature] },
      t.openCode(1),
    )
    await t.until(1, 'confirm')
    t.pairing.answer(1, { add: true, name: 'Phone' })
    const welcome = (await first.first) as { resume: string; features: string[] }
    expect(welcome.features.includes(feature)).toBe(true)
    const next = await t.connect(key, {
      protocol,
      resume: { token: welcome.resume, received: first.received() },
      features: [feature],
    })
    const resumed = (await next.first) as { resumed?: object; features: string[] }
    expect(!!resumed.resumed).toBe(true)
    expect(resumed.features.includes(feature)).toBe(false)
    expect(await call(next)('pairing.rollback', {})).toBe('unknown')
    expect(t.devices.withKey(key.publicKey)?.name).toBe('Phone')
  })

  it('never claims stable preservation after all three overlapping sessions abandoned', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const devices: TestDevice[] = []
    for (const n of [1, 2, 3]) {
      const device = await t.connect(
        key,
        {
          device: { name: 'Phone', model: 'iPhone' },
          features: [feature, 'pairing-rollback-v1'],
        },
        t.openCode(n),
      )
      await t.until(n, 'confirm')
      t.pairing.answer(n, { add: true, name: 'Phone ' + n })
      await device.first
      devices.push(device)
    }
    const answers = []
    for (const device of devices) answers.push(await call(device)('pairing.rollback', {}))
    expect(answers).toEqual(['preserved', 'preserved', 'unknown'])
    expect(await call(devices[2]!)('pairing.rollback', {})).toBe('unknown')
    expect(t.devices.withKey(key.publicKey)?.name).toBe('Phone 3')
  })

  it('removes only its own fresh grant and allows a fresh code to retry', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const id = await deviceId(key.publicKey)
    const device = await approve(t, key, 1)
    expect(await call(device)('pairing.rollback', { id: t.phone.id })).toBe('unknown')
    expect(t.devices.get(id)).not.toBeNull()
    void call(device)('pairing.rollback', {}).catch(() => {})
    expect(await device.closing).toMatchObject({ reason: 'removed' })
    expect(t.devices.get(id)).toBeNull()
    expect(t.devices.get(t.phone.id)).not.toBeNull()
    await approve(t, key, 2)
    expect(t.devices.get(id)?.name).toBe('Phone 2')
  })

  it('preserves previous trust even when the phone has lost its record', async () => {
    const t = await setup()
    const again = await approve(t, t.phoneKey, 1)
    expect(await call(again)('pairing.rollback', {})).toBe('preserved')
    expect(t.devices.get(t.phone.id)).not.toBeNull()
  })

  it('rejects late cleanup after a new approval for the same key, even at the same timestamp', async () => {
    const t = await setup({ now: () => 10000 })
    const key = await generateKeyPair()
    const original = await approve(t, key, 1)
    const newer = await approve(t, key, 2)
    expect(await call(original)('pairing.rollback', {})).toBe('preserved')
    expect(t.devices.get(await deviceId(key.publicKey))?.name).toBe('Phone 2')
    expect(await call(newer)('pairing.rollback', {})).toBe('unknown')
    expect(t.devices.get(await deviceId(key.publicKey))?.name).toBe('Phone 2')
  })

  it('flags two abandoned approvals in reverse order without removing either by id', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const first = await approve(t, key, 1)
    const second = await approve(t, key, 2)
    expect(await call(second)('pairing.rollback', {})).toBe('preserved')
    expect(await call(second)('pairing.rollback', {})).toBe('preserved')
    expect(await call(first)('pairing.rollback', {})).toBe('unknown')
    expect(t.devices.get(await deviceId(key.publicKey))?.name).toBe('Phone 2')
  })

  it('keeps previously trusted devices after two cancelled approvals', async () => {
    const t = await setup()
    const first = await approve(t, t.phoneKey, 1)
    const second = await approve(t, t.phoneKey, 2)
    expect(await call(first)('pairing.rollback', {})).toBe('preserved')
    expect(await call(second)('pairing.rollback', {})).toBe('preserved')
    expect(t.devices.get(t.phone.id)?.name).toBe('Phone 2')
  })

  it('does not confirm removal when the old grant still loads after a failed disk write', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const id = await deviceId(key.publicKey)
    const device = await approve(t, key, 1)
    await t.devices.flush()
    const unblock = blockFileWrites(path.join(t.dir, 'remote', 'devices.json'))
    void call(device)('pairing.rollback', {}).catch(() => {})
    const closing = await device.closing
    await expect
      .poll(() =>
        t.logs.some((line) => line.includes('Could not write') && line.includes('devices.json')),
      )
      .toBe(true)
    expect(t.devices.get(id)).toBeNull()
    const restored = await DeviceStore.load(t.dir, () => {})
    expect(restored.get(id)?.name).toBe('Phone 1')
    unblock()
    // The next approval supersedes the failed snapshot, including its scheduled retry.
    await approve(t, key, 2)
    await t.devices.flush()
    expect((await DeviceStore.load(t.dir, () => {})).get(id)?.name).toBe('Phone 2')
    expect(closing).toMatchObject({ reason: 'unavailable' })
  })

  it('keeps the device if the transport disconnects before rollback is delivered', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const device = await approve(t, key, 1)
    const id = await deviceId(key.publicKey)
    device.close()
    await expect.poll(() => t.server.online()).toEqual([])
    await t.devices.flush()
    expect((await DeviceStore.load(t.dir, () => {})).get(id)?.name).toBe('Phone 1')
  })

  it('undoes only fresh grants when the session cannot open after approval', async () => {
    const t = await setup({ agentDown: true })
    const key = await generateKeyPair()
    const fresh = await grant(t, key, 1)
    expect(await fresh.closing).toMatchObject({ reason: 'unavailable' })
    const id = await deviceId(key.publicKey)
    await expect.poll(() => t.devices.get(id)).toBeNull()
    const prior = await grant(t, t.phoneKey, 2)
    expect(await prior.closing).toMatchObject({ reason: 'unavailable' })
    expect(t.devices.get(t.phone.id)).not.toBeNull()
  })

  it('preserves a later legacy approval when an older client rolls back', async () => {
    const t = await setup()
    const key = await generateKeyPair()
    const original = await approve(t, key, 1)
    const legacy = await t.pairWith(t.openCode(2), key)
    await t.until(2, 'confirm')
    t.pairing.answer(2, { add: true, name: 'Replacement' })
    expect(await legacy.first).toMatchObject({ type: 'welcome' })
    expect(await call(original)('pairing.rollback', {})).toBe('preserved')
    expect(t.devices.get(await deviceId(key.publicKey))?.name).toBe('Replacement')
  })

  it('never grants a normal connection or a legacy pairing rollback authority', async () => {
    const t = await setup()
    const legacy = await t.pairWith(t.openCode(1), await generateKeyPair())
    await t.until(1, 'confirm')
    t.pairing.answer(1, { add: true, name: 'Legacy' })
    const normal = await t.connect()
    for (const device of [legacy, normal]) {
      expect(await device.first).toMatchObject({
        type: 'welcome',
        features: expect.not.arrayContaining([feature]),
      })
      expect(await call(device)('pairing.rollback', {})).toBe('unknown')
    }
    expect(t.devices.list()).toHaveLength(2)
  })
})

describe('pairing', () => {
  it('adds a device whose secret checks out once the asker agrees, and runs its session', async () => {
    const t = await setup({ withAgent: true })
    const secret = t.openCode()
    const padKey = await generateKeyPair()
    const pad = await t.pairWith(secret, padKey)
    const asked = await t.until(1, 'confirm')
    const clientHash = await pad.handshakeHash
    expect(clientHash).not.toBeNull()
    const expectedCode = await pairingCode(clientHash!)
    expect(expectedCode).toMatch(/^\d{6}$/)
    expect(asked).toMatchObject({
      state: 'confirm',
      code: expectedCode,
      device: {
        name: 'iPad Air',
        model: 'iPad Air',
        kind: 'ios',
        platform: 'iPadOS 26.1',
        known: false,
      },
    })
    if (asked.state !== 'confirm' || !asked.attempt) throw new Error('Expected confirm attempt')
    // Nothing is added before the answer.
    expect(t.devices.list()).toHaveLength(1)
    expect(t.pairing.answer(1, { add: true, name: 'My iPad', attempt: asked.attempt })).toBe(true)

    const id = await deviceId(padKey.publicKey)
    expect(await pad.first).toMatchObject({ type: 'welcome', device: { id, name: 'My iPad' } })
    expect(await t.until(1, 'added')).toMatchObject({
      state: 'added',
      device: { id, name: 'My iPad', model: 'iPad Air', kind: 'ios', platform: 'iPadOS 26.1' },
    })
    expect(t.devices.get(id)).toMatchObject({ name: 'My iPad', model: 'iPad Air' })
    expect(t.server.online()).toEqual([id])
    // The code paired its one device.
    expect(t.pairing.current()).toBeNull()

    const session = await pad.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    await expect
      .poll(() => t.activity.list(id).map((event) => event.kind))
      .toEqual(['session-created', 'connected', 'paired'])
    expect(t.activity.list(id)[0]).toMatchObject({ sessionId: session.id })

    // Once added, the device connects as any paired device does.
    pad.close()
    const again = await t.connect(padKey)
    expect(await again.first).toMatchObject({ type: 'welcome', device: { id } })
  })

  it('counts a wrong secret as one attempt, and the fifth voids the code', async () => {
    const t = await setup()
    const secret = t.openCode()
    for (let i = 0; i < 5; i++) {
      const wrong = crypto.getRandomValues(new Uint8Array(32))
      const device = await t.pairWith(wrong, await generateKeyPair())
      expect(await device.closing).toBeNull()
    }
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'attempts' })
    expect(t.server.refused).toBe(5)
    const late = await t.pairWith(secret, await generateKeyPair())
    expect(await late.closing).toBeNull()
    expect(t.devices.list()).toHaveLength(1)
  })

  it('takes no attempt for a handshake from a key the host does not know', async () => {
    const t = await setup()
    const secret = t.openCode()
    for (let i = 0; i < 6; i++) {
      const stranger = await t.connect(await generateKeyPair())
      expect(await stranger.closing).toBeNull()
    }
    expect(t.server.refused).toBe(6)
    const pad = await t.pairWith(secret, await generateKeyPair())
    await t.until(1, 'confirm')
    pad.close()
  })

  it('voids the code after five minutes', async () => {
    const t = await setup({ ttlMs: 50 })
    const secret = t.openCode()
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'expired' })
    const late = await t.pairWith(secret, await generateKeyPair())
    expect(await late.closing).toBeNull()
  })

  it('voids the code when Add device closes, or another opens', async () => {
    const t = await setup()
    const first = t.openCode(1)
    const second = t.openCode(2)
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'replaced' })
    expect(t.states(2)).toEqual(['waiting'])
    const replaced = await t.pairWith(first, await generateKeyPair())
    expect(await replaced.closing).toBeNull()
    t.pairing.close(2)
    expect(await t.until(2, 'void')).toEqual({ state: 'void', reason: 'closed' })
    const closed = await t.pairWith(second, await generateKeyPair())
    expect(await closed.closing).toBeNull()
  })

  it('closes the device the asker rejects, with the reason, and voids the code', async () => {
    const t = await setup()
    const secret = t.openCode()
    const pad = await t.pairWith(secret, await generateKeyPair())
    const asked = await t.until(1, 'confirm')
    if (asked.state !== 'confirm' || !asked.attempt) throw new Error('Expected confirm attempt')
    expect(t.pairing.answer(1, { add: false, name: 'iPad Air', attempt: asked.attempt })).toBe(true)
    expect(await pad.first).toEqual({ type: 'closing', reason: 'rejected' })
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'rejected' })
    expect(t.devices.list()).toHaveLength(1)
    const again = await t.pairWith(secret, await generateKeyPair())
    expect(await again.closing).toBeNull()
  })

  it('gives the code back when the device leaves before the answer', async () => {
    const t = await setup()
    const secret = t.openCode()
    const pad = await t.pairWith(secret, await generateKeyPair())
    await t.until(1, 'confirm')
    pad.close()
    expect(await t.until(1, 'waiting')).toMatchObject({ state: 'waiting' })
    const next = await t.pairWith(secret, await generateKeyPair(), 'Other iPad')
    expect(await t.until(1, 'confirm')).toMatchObject({ device: { name: 'Other iPad' } })
    next.close()
  })

  it('accepts an unnumbered answer from a 0.2.14-0.2.17 controller on the first prompt', async () => {
    const t = await setup()
    const phone = await t.pairWith(t.openCode(), await generateKeyPair())
    await t.until(1, 'confirm')
    expect(t.pairing.answer(1, { add: true, name: 'Phone' })).toBe(true)
    expect(await phone.first).toMatchObject({ type: 'welcome' })
    expect(await t.until(1, 'added')).toMatchObject({ device: { name: 'Phone' } })
    phone.close()
  })

  it('ends pairing on both sides when an unnumbered answer follows a second prompt', async () => {
    const t = await setup()
    const secret = t.openCode()
    const first = await t.pairWith(secret, await generateKeyPair())
    await t.until(1, 'confirm')
    first.close()
    await t.until(1, 'waiting')
    const second = await t.pairWith(secret, await generateKeyPair())
    await t.until(1, 'confirm')
    expect(t.pairing.answer(1, { add: true, name: 'Phone' })).toBe(false)
    expect(await second.first).toEqual({ type: 'closing', reason: 'rejected' })
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'rejected' })
    expect(t.devices.list()).toHaveLength(1)
  })

  it('rejects stale or missing attempt answers after a different device claims the reopened code', async () => {
    const t = await setup()
    const secret = t.openCode()
    const first = await t.pairWith(secret, await generateKeyPair(), 'First iPhone')
    const firstConfirm = await t.until(1, 'confirm')
    if (firstConfirm.state !== 'confirm' || !firstConfirm.attempt) {
      throw new Error('Expected first confirm attempt')
    }
    const firstAttempt = firstConfirm.attempt

    // First device drops before the owner answers; the same code returns to waiting.
    first.close()
    expect(await t.until(1, 'waiting')).toMatchObject({ state: 'waiting' })

    // A second device claims the same code and gets a distinct attempt nonce.
    const secondKey = await generateKeyPair()
    const second = await t.pairWith(secret, secondKey, 'Second iPhone')
    const secondConfirm = await t.until(1, 'confirm')
    if (secondConfirm.state !== 'confirm' || !secondConfirm.attempt) {
      throw new Error('Expected second confirm attempt')
    }
    const secondAttempt = secondConfirm.attempt
    expect(secondAttempt).not.toBe(firstAttempt)

    // Stale approval/rejection for the first attempt and missing attempt are all rejected.
    expect(t.pairing.answer(1, { add: true, name: 'First iPhone', attempt: firstAttempt })).toBe(
      false,
    )
    expect(t.pairing.answer(1, { add: false, name: '', attempt: firstAttempt })).toBe(false)
    expect(t.pairing.answer(1, { add: true, name: 'First iPhone', attempt: '' })).toBe(false)
    expect(t.devices.list()).toHaveLength(1)

    // Answering with the second attempt's nonce adds the second device; duplicate answers are ignored.
    expect(t.pairing.answer(1, { add: true, name: 'Second iPhone', attempt: secondAttempt })).toBe(
      true,
    )
    expect(t.pairing.answer(1, { add: true, name: 'Duplicate', attempt: secondAttempt })).toBe(
      false,
    )
    const secondId = await deviceId(secondKey.publicKey)
    expect(await second.first).toMatchObject({
      type: 'welcome',
      device: { id: secondId, name: 'Second iPhone' },
    })
    expect(await t.until(1, 'added')).toMatchObject({
      state: 'added',
      device: { id: secondId, name: 'Second iPhone' },
    })
    second.close()
  })

  it('pairs a known key again, replacing its entry', async () => {
    const t = await setup()
    const secret = t.openCode()
    const phone = await t.pairWith(secret, t.phoneKey, 'Phone again')
    const asked = await t.until(1, 'confirm')
    expect(asked).toMatchObject({ device: { known: true } })
    if (asked.state !== 'confirm' || !asked.attempt) throw new Error('Expected confirm attempt')
    expect(t.pairing.answer(1, { add: true, name: 'Phone again', attempt: asked.attempt })).toBe(
      true,
    )
    expect(await phone.first).toMatchObject({ type: 'welcome', device: { id: t.phone.id } })
    expect(t.devices.list()).toEqual([
      expect.objectContaining({ id: t.phone.id, name: 'Phone again', model: 'iPad Air' }),
    ])
  })

  it('pairs a removed device again, which then connects as any paired device does', async () => {
    const t = await setup()
    await t.server.removeDevice(t.phone.id)
    const secret = t.openCode()
    const phone = await t.pairWith(secret, t.phoneKey, 'Phone again')
    const asked = await t.until(1, 'confirm')
    expect(asked).toMatchObject({ device: { known: false } })
    if (asked.state !== 'confirm' || !asked.attempt) throw new Error('Expected confirm attempt')
    expect(t.pairing.answer(1, { add: true, name: 'Phone again', attempt: asked.attempt })).toBe(
      true,
    )
    expect(await phone.first).toMatchObject({ type: 'welcome', device: { id: t.phone.id } })
    phone.close()
    const again = await t.connect()
    expect(await again.first).toMatchObject({ type: 'welcome', device: { id: t.phone.id } })
    expect(t.logs).toEqual([])
  })

  it('closes a pairing device whose hello has no name, spending an attempt', async () => {
    const t = await setup()
    const secret = t.openCode()
    for (let i = 0; i < 5; i++) {
      const device = await t.connect(await generateKeyPair(), undefined, secret)
      expect(await device.first).toEqual({ type: 'closing', reason: 'invalid' })
    }
    expect(await t.until(1, 'void')).toEqual({ state: 'void', reason: 'attempts' })
  })

  it('derives the exact same 6-digit verification code on both host and client during Noise IKpsk1 pairing', async () => {
    const t = await setup()
    t.pairing.open(1)
    const waiting = await t.until(1, 'waiting')
    if (waiting.state !== 'waiting') throw new Error('Expected waiting state')
    const payload = parsePairingLink(waiting.link)!
    const clientKey = await generateKeyPair()
    const progress: PairProgress[] = []

    const pairingPromise = pair(
      {
        dial: async () => {
          const [deviceEnd, hostEnd] = memoryTransports()
          t.server.accept(hostEnd)
          return deviceEnd
        },
        payload,
        key: clientKey,
        client: { kind: 'web', version: '1.0.0', platform: 'macOS' },
        device: { name: 'Chrome · macOS', model: 'Chrome' },
      },
      (state) => progress.push(state),
    )

    const asked = await t.until(1, 'confirm')
    if (asked.state !== 'confirm') throw new Error('Expected confirm state')
    await expect.poll(() => progress.find((state) => state.state === 'waiting')).toBeDefined()
    const clientWaiting = progress.find((state) => state.state === 'waiting')!
    if (clientWaiting.state !== 'waiting') throw new Error('Expected waiting progress')

    expect(asked.code).toMatch(/^\d{6}$/)
    expect(clientWaiting.code).toBe(asked.code)

    expect(
      t.pairing.answer(1, { add: true, name: 'Chrome · macOS', attempt: asked.attempt! }),
    ).toBe(true)
    const paired = await pairingPromise
    expect(paired).not.toBeNull()
    expect(await pairingCode(paired!.opened.channel.handshakeHash)).toBe(asked.code)
    paired!.opened.channel.close()
  })

  it('aborts an in-flight pairing cleanly without reporting failure and allows a fresh challenge to pair', async () => {
    const t = await setup()
    t.pairing.open(1)
    const firstWaiting = await t.until(1, 'waiting')
    if (firstWaiting.state !== 'waiting') throw new Error('Expected waiting state')
    const firstPayload = parsePairingLink(firstWaiting.link)!
    const clientKey = await generateKeyPair()

    const firstProgress: PairProgress[] = []
    const abortFirst = new AbortController()
    let firstHostClosed = false

    const firstAttempt = pair(
      {
        dial: async () => {
          const [deviceEnd, hostEnd] = memoryTransports()
          hostEnd.onClose(() => {
            firstHostClosed = true
          })
          t.server.accept(hostEnd)
          return deviceEnd
        },
        payload: firstPayload,
        key: clientKey,
        client: { kind: 'web', version: '1.0.0', platform: 'macOS' },
        device: { name: 'Edge · Windows', model: 'Edge' },
        signal: abortFirst.signal,
      },
      (state) => firstProgress.push(state),
    )

    await t.until(1, 'confirm')
    await expect.poll(() => firstProgress.some((state) => state.state === 'waiting')).toBe(true)

    abortFirst.abort()
    expect(await firstAttempt).toBeNull()
    expect(firstHostClosed).toBe(true)
    expect(firstProgress.some((state) => state.state === 'failed')).toBe(false)

    // Starting a new host pairing challenge succeeds with normal host confirmation.
    t.pairing.open(2)
    const secondWaiting = await t.until(2, 'waiting')
    if (secondWaiting.state !== 'waiting') throw new Error('Expected waiting state')
    const secondPayload = parsePairingLink(secondWaiting.link)!
    const secondProgress: PairProgress[] = []
    const secondAttempt = pair(
      {
        dial: async () => {
          const [deviceEnd, hostEnd] = memoryTransports()
          t.server.accept(hostEnd)
          return deviceEnd
        },
        payload: secondPayload,
        key: clientKey,
        client: { kind: 'web', version: '1.0.0', platform: 'macOS' },
        device: { name: 'Edge · Windows', model: 'Edge' },
      },
      (state) => secondProgress.push(state),
    )

    const secondConfirm = await t.until(2, 'confirm')
    if (secondConfirm.state !== 'confirm') throw new Error('Expected confirm state')
    await expect
      .poll(() => secondProgress.find((state) => state.state === 'waiting'))
      .toEqual({ state: 'waiting', code: secondConfirm.code })

    expect(
      t.pairing.answer(2, { add: true, name: 'Edge · Windows', attempt: secondConfirm.attempt! }),
    ).toBe(true)
    const paired = await secondAttempt
    expect(paired).not.toBeNull()
    paired!.opened.channel.close()
  })
})

const LAPTOP_HELLO = {
  type: 'hello',
  protocol: { min: 1, max: 1 },
  client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
  device: { name: 'Laptop', model: 'MacBook Air' },
}

/** The channel's JSON messages from here on, in order. */
function heard(channel: DeviceChannel): unknown[] {
  const messages: unknown[] = []
  channel.onMessage((value) => messages.push(value))
  return messages
}

describe('pairing with a device of the account', () => {
  it('requires confirmation after a damaged removal even on the next start', async () => {
    const t = await setup()
    await t.server.removeDevice(t.phone.id)
    const file = path.join(t.dir, 'remote', 'devices.json')
    await writeFile(file, JSON.stringify({ version: 1, devices: [], removed: [null] }))
    await DeviceStore.load(t.dir, () => {})
    t.server.options.devices = await DeviceStore.load(t.dir, () => {})
    const exchange = await deviceDiscovery(await t.discover(t.phoneKey))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    await exchange.channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
    expect(parseDiscoveryEvent(t.discoveryEvents[0])).toMatchObject({
      request: { device: { known: false, requiresConfirmation: true } },
    })
    t.discovery.answer(1, false, '')
    expect(t.agentPorts).toEqual([])
  })

  it('adds the device only once the owner said add and the device that the codes match', async () => {
    const t = await setup()
    const laptopKey = await generateKeyPair()
    const exchange = await deviceDiscovery(await t.discover(laptopKey))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    const messages = heard(exchange.channel)
    await exchange.channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
    expect(t.discoveryEvents[0]).toMatchObject({
      requestId: 1,
      request: {
        state: 'confirm',
        code: exchange.code,
        device: { name: 'Laptop', model: 'MacBook Air', kind: 'desktop', known: false },
      },
    })

    t.discovery.answer(1, true, 'Desk laptop')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(messages).toEqual([])
    expect(t.devices.list()).toHaveLength(1)

    await exchange.channel.send({ type: 'pair-confirm' })
    const id = await deviceId(laptopKey.publicKey)
    await expect
      .poll(() => messages[0])
      .toMatchObject({
        type: 'welcome',
        device: { id, name: 'Desk laptop' },
      })
    expect(t.discoveryEvents.at(-1)).toEqual({
      requestId: 1,
      request: { state: 'closed', reason: 'added' },
    })
    expect(t.activity.list(id).at(-1)).toMatchObject({ kind: 'paired', via: 'account' })
  })

  it('takes it only through the relay and while it is on, never as an attempt at the code', async () => {
    const t = await setup()
    const secret = t.openCode()
    for (let i = 0; i < 5; i++) {
      await expect(t.discover(await generateKeyPair(), 'direct')).rejects.toThrow()
    }
    t.discovery.setEnabled(false)
    await expect(t.discover(await generateKeyPair())).rejects.toThrow()
    expect(t.server.refused).toBe(6)
    expect(t.discoveryEvents).toEqual([])
    // Six refusals, and the code still takes its device.
    const pad = await t.pairWith(secret, await generateKeyPair())
    await t.until(1, 'confirm')
    pad.close()
  })

  it('closes a reveal that is not the nonce the commit named', async () => {
    const t = await setup()
    const channel = await t.discover(await generateKeyPair())
    const messages = heard(channel)
    const nonce = new Uint8Array(32).fill(7)
    await channel.send({ type: 'pair-commit', commit: await pairCommit(nonce) })
    await expect.poll(() => messages.length).toBe(1)
    expect(messages[0]).toMatchObject({ type: 'pair-nonce' })
    await channel.send({ type: 'pair-reveal', nonce: encodeRelayBytes(new Uint8Array(32)) })
    await channel.closed
    expect(messages.at(-1)).toEqual({ type: 'closing', reason: 'invalid' })
    expect(t.discoveryEvents).toEqual([])
  })

  it('ends on a hello in place of the commit', async () => {
    const t = await setup()
    const channel = await t.discover(await generateKeyPair())
    const messages = heard(channel)
    await channel.send(LAPTOP_HELLO)
    await channel.closed
    expect(messages).toEqual([{ type: 'closing', reason: 'invalid' }])
  })

  it('turns away a second device while one is asked, saying why', async () => {
    const t = await setup()
    const first = await deviceDiscovery(await t.discover(await generateKeyPair()))
    if (!('code' in first)) throw new Error('The host refused the exchange')
    await first.channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
    const second = await deviceDiscovery(await t.discover(await generateKeyPair()))
    expect(second).toEqual({ closing: 'busy' })

    // The first device leaving ends its request.
    first.channel.close()
    await expect
      .poll(() => t.discoveryEvents.at(-1)?.request)
      .toEqual({
        state: 'closed',
        reason: 'cancelled',
      })
  })

  it('takes a batch only when it names this host, and tells the owner what its code is made of', async () => {
    const t = await setup()
    const other = 'a'.repeat(26)
    const outside = await t.discover(await generateKeyPair())
    const refused = heard(outside)
    await outside.send({
      type: 'pair-commit',
      commit: await pairCommit(new Uint8Array(32).fill(1)),
      group: newPairGroup([other, 'b'.repeat(26)]),
    })
    await outside.closed
    expect(refused).toEqual([{ type: 'closing', reason: 'invalid' }])

    const group = newPairGroup([other, t.relayId])
    const exchange = await deviceDiscovery(await t.discover(await generateKeyPair()), group)
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    await exchange.channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
    expect(t.discoveryEvents[0]!.request).toMatchObject({
      state: 'confirm',
      code: exchange.code,
      deviceConfirmed: false,
      transcript: exchange.transcript,
      group,
    })
    await exchange.channel.send({ type: 'pair-confirm' })
    await expect
      .poll(() => t.discoveryEvents.at(-1)?.request)
      .toMatchObject({ state: 'confirm', deviceConfirmed: true })
  })

  it('says a device joined by any path once, not when it is added again', async () => {
    const t = await setup()
    const exchange = await deviceDiscovery(await t.discover(await generateKeyPair()))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    await exchange.channel.send(LAPTOP_HELLO)
    await exchange.channel.send({ type: 'pair-confirm' })
    await expect.poll(() => t.discoveryEvents.length).toBeGreaterThan(0)
    t.discovery.answer(1, true, 'Laptop', { id: t.phone.id, name: 'Phone' })
    await expect.poll(() => t.joined.map((entry) => entry.via)).toEqual(['account'])
    expect(t.discoveryEvents.at(-1)?.request).toEqual({
      state: 'closed',
      reason: 'added',
      answeredOn: 'Phone',
    })

    const key = await generateKeyPair()
    const device = {
      publicKey: base64(key.publicKey),
      name: 'Studio',
      kind: 'desktop',
      platform: 'macOS 26',
      model: '',
    }
    await t.server.addDevice(device, 'reverse')
    await t.server.addDevice(device, 'ssh')
    expect(t.joined.map((entry) => entry.via)).toEqual(['account', 'reverse'])
    expect(t.activity.list(await deviceId(key.publicKey)).map((event) => event.kind)).toEqual([
      'paired',
      'paired',
    ])
  })

  it('closes the device the owner rejects, with the reason', async () => {
    const t = await setup()
    const exchange = await deviceDiscovery(await t.discover(await generateKeyPair()))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    const messages = heard(exchange.channel)
    await exchange.channel.send(LAPTOP_HELLO)
    await exchange.channel.send({ type: 'pair-confirm' })
    await expect
      .poll(() => t.discoveryEvents.at(-1)?.request)
      .toMatchObject({ state: 'confirm', deviceConfirmed: true })
    t.discovery.answer(1, false, '')
    await exchange.channel.closed
    expect(messages).toEqual([{ type: 'closing', reason: 'rejected' }])
    expect(t.devices.list()).toHaveLength(1)
  })

  it('lets the same approver correct the device name before confirmation while still rejecting other approvers', async () => {
    const t = await setup()
    const laptopKey = await generateKeyPair()
    const exchange = await deviceDiscovery(await t.discover(laptopKey))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    const messages = heard(exchange.channel)
    await exchange.channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)

    expect(t.discovery.answer(1, true, 'Mistyped laptop')).toBe(true)
    // Another device overrides the first answer neither with a name of its own nor with a no.
    const phone = { id: t.phone.id, name: 'Phone' }
    expect(t.discovery.answer(1, true, 'Other device name', phone)).toBe(false)
    expect(t.discovery.answer(1, false, '', phone)).toBe(false)
    // Re-running `kettu requests add <name>` from the host updates the pending name.
    expect(t.discovery.answer(1, true, 'Corrected laptop')).toBe(true)

    await exchange.channel.send({ type: 'pair-confirm' })
    const id = await deviceId(laptopKey.publicKey)
    await expect
      .poll(() => messages[0])
      .toMatchObject({
        type: 'welcome',
        device: { id, name: 'Corrected laptop' },
      })
    expect(t.devices.get(id)?.name).toBe('Corrected laptop')
  })
})

describe('ending a request of the account that was approved', () => {
  const phone = { id: 'phone-1', name: 'Phone' }

  /** A laptop asks and the phone says add; `stall` holds back its record until it is called. */
  async function approved(options: { askMs?: number } = {}) {
    const t = await setup(options)
    const key = await generateKeyPair()
    const id = await deviceId(key.publicKey)
    const exchange = await deviceDiscovery(await t.discover(key))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    const { channel } = exchange
    const messages = heard(channel)
    let release = (): void => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const add = t.devices.add.bind(t.devices)
    const adds: Promise<unknown>[] = []
    const stall = (): void => {
      vi.spyOn(t.devices, 'add').mockImplementation((...args) => {
        const adding = held.then(() => add(...args))
        adds.push(adding)
        return adding
      })
    }
    await channel.send(LAPTOP_HELLO)
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
    expect(t.discovery.answer(1, true, 'Laptop', phone)).toBe(true)
    const confirm = () => channel.send({ type: 'pair-confirm' })
    const ended = () => t.discoveryEvents.at(-1)?.request
    /** Nothing of the laptop is kept, in memory or on disk, even once its record may be written. */
    const nothingKept = async (): Promise<void> => {
      release()
      await Promise.all(adds)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(t.devices.list().map((device) => device.id)).toEqual([t.phone.id])
      expect(t.devices.removedWithKey(key.publicKey)).toBeNull()
      expect(t.activity.list(id)).toEqual([])
      expect(t.joined).toEqual([])
      expect(messages.filter((value) => (value as { type: string }).type === 'welcome')).toEqual([])
    }
    return { t, id, channel, messages, stall, adds, confirm, ended, nothingKept }
  }

  it('takes the add back for the approver alone, and a later confirm adds nothing', async () => {
    const { t, channel, messages, confirm, ended, nothingKept } = await approved()
    // Another device of the same name is another approver, and so is the host itself.
    expect(t.discovery.answer(1, false, '', { id: 'phone-2', name: 'Phone' })).toBe(false)
    expect(t.discovery.answer(1, false, '')).toBe(false)
    expect(t.discoveryEvents).toHaveLength(1)

    expect(t.discovery.answer(1, false, '', phone)).toBe(true)
    await confirm().catch(() => {})
    await channel.closed
    expect(messages).toEqual([{ type: 'closing', reason: 'rejected' }])
    expect(ended()).toEqual({ state: 'closed', reason: 'rejected', answeredOn: 'Phone' })
    await nothingKept()
  })

  it('keeps a device whose confirm came first, and says so to a late taking back', async () => {
    const { t, id, messages, confirm, ended } = await approved()
    await confirm()
    await expect.poll(() => messages[0]).toMatchObject({ type: 'welcome' })
    expect(t.discovery.answer(1, false, '', phone)).toBe(false)
    expect(ended()).toEqual({ state: 'closed', reason: 'added', answeredOn: 'Phone' })
    expect(t.devices.get(id)?.name).toBe('Laptop')
  })

  it('says the device confirmed, and still takes the add back before it is stored', async () => {
    const { t, channel, messages, stall, adds, confirm, ended, nothingKept } = await approved()
    stall()
    await confirm()
    await expect
      .poll(ended)
      .toMatchObject({ state: 'confirm', deviceConfirmed: true, approved: true })
    await expect.poll(() => adds.length).toBe(1)
    expect(t.discovery.answer(1, false, '', phone)).toBe(true)
    await channel.closed
    expect(messages).toEqual([{ type: 'closing', reason: 'rejected' }])
    expect(ended()).toMatchObject({ state: 'closed', reason: 'rejected' })
    await nothingKept()
  })

  it('expires when it stalls after both sides said yes', async () => {
    const { t, channel, stall, confirm, ended, nothingKept } = await approved({ askMs: 1_500 })
    stall()
    await confirm()
    await expect.poll(ended, { timeout: 5_000 }).toEqual({ state: 'closed', reason: 'expired' })
    await channel.closed
    expect(t.discovery.answer(1, true, 'Laptop', phone)).toBe(false)
    await nothingKept()
    // The next device may ask.
    const next = await deviceDiscovery(await t.discover(await generateKeyPair()))
    expect('code' in next).toBe(true)
  })

  it('keeps nothing of a device that left while it was being added', async () => {
    const { channel, stall, adds, confirm, ended, nothingKept } = await approved()
    stall()
    await confirm()
    await expect.poll(() => adds.length).toBe(1)
    channel.close()
    await expect.poll(ended).toEqual({ state: 'closed', reason: 'cancelled' })
    await nothingKept()
  })
})

describe('paired device terminal access', () => {
  it.each([true, false])('revokes active access with terminals set to %s', async (enabled) => {
    const t = await setup({ withAgent: true })
    t.server.setTerminal(enabled)
    const device = await t.connect()
    await device.first
    const projectPath = t.agent.project
    const { id: sessionId } = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath,
    })
    const projects = new ProjectRegistry('darwin', async (path) => path)
    projects.set([projectPath])
    const write = vi.fn()
    const noop = (): void => {}
    const manager = new TerminalManager({
      projects,
      platform: 'darwin',
      appVersion: '0.0.0',
      env: { SHELL: '/bin/zsh' },
      findOnPath: async () => null,
      sink: { data: noop, replay: noop, info: noop, removed: noop },
      loadPty: async () => () => ({
        pid: 4242,
        process: 'zsh',
        onData: () => ({ dispose: noop }),
        onExit: () => ({ dispose: noop }),
        write,
        resize: noop,
        kill: noop,
        pause: noop,
        resume: noop,
      }),
    })
    cleanups.push(() => manager.dispose())
    vi.spyOn(t.agent.host, 'terminalCall').mockImplementation((call) => manager.agentCall(call))
    const { id: terminalId } = await manager.create('window', {
      projectPath,
      sessionId,
      cols: 80,
      rows: 24,
    })
    const target = { sessionId, terminalId }
    await manager.agentCall({ kind: 'allow', ...target, allowed: true })
    const input = { kind: 'input', ...target, text: 'ls', enter: true } as const
    await manager.agentCall(input)
    expect(write).toHaveBeenCalledOnce()
    expect(await manager.list()).toMatchObject([{ agentAllowed: true, control: { kind: 'agent' } }])

    await device.port.request('terminals.revokeAccess', target)
    expect(await manager.list()).toMatchObject([{ agentAllowed: false, control: { kind: 'idle' } }])
    expect(await manager.agentCall(input)).toMatchObject({ result: { kind: 'ask' } })
    expect(await manager.agentCall({ kind: 'read', ...target, lines: 5 })).toMatchObject({
      result: { kind: 'ask' },
    })
    expect(write).toHaveBeenCalledOnce()
  })

  it('routes every terminal host method through the owner switch', async () => {
    const t = await setup()
    const [port, terminal] = memoryPorts()
    t.server.options.openTerminalPort = async () => port
    const received: unknown[] = []
    terminal.onMessage((message) => {
      const { id } = message as { id: number }
      if (id >= 0) received.push(message)
      terminal.send({ type: 'response', id, result: [] })
    })
    const device = await t.connect()
    await device.first
    const size = { cols: 80, rows: 24 }
    const term = { id: 'term' }
    const params = {
      'terminals.create': { ...size, projectPath: t.dir },
      'terminals.signIn': { ...size, command: 'login' },
      'terminals.list': {},
      'terminals.assign': { projectPath: t.dir, sessionId: 's' },
      'terminals.attach': term,
      'terminals.detach': term,
      'terminals.input': { ...term, data: 'ls' },
      'terminals.resize': { ...term, ...size },
      'terminals.ack': { ...term, chars: 1 },
      'terminals.kill': term,
      'terminals.restart': term,
      'terminals.rename': { ...term, name: 'Shell' },
      'terminals.takeOver': term,
      'terminals.handBack': term,
    } satisfies { [M in keyof TerminalContract]: TerminalContract[M]['params'] }
    expect(Object.keys(params).sort()).toEqual(Object.keys(validators).sort())
    const requests = Object.entries(params).map(([method, params], i) => ({
      type: 'request',
      id: i + 1,
      method,
      params,
    }))
    for (const request of requests) await device.send(request)
    await expect.poll(() => received).toEqual(requests)
    t.server.setTerminal(false)
    for (const request of requests) await device.send({ ...request, id: request.id + 100 })
    await expect
      .poll(() => device.messages)
      .toEqual(
        expect.arrayContaining(
          requests.map(({ id }) =>
            expect.objectContaining({
              type: 'error',
              id: id + 100,
              error: expect.objectContaining({ code: 'terminal_not_allowed' }),
            }),
          ),
        ),
      )
    expect(t.forwarded).toEqual([])
    await expect(device.port.request('terminals.unknown' as HostMethod, {})).rejects.toMatchObject({
      code: 'unknown_method',
    })
  })
})

describe('a device name', () => {
  function fileOptions(store: DeviceStore | ActivityLog): JsonFileOptions<unknown> {
    return (store as unknown as { file: { options: JsonFileOptions<unknown> } }).file.options
  }

  async function renameWithOpenTerminal() {
    const t = await setup()
    const [port, terminal] = memoryPorts()
    t.server.options.openTerminalPort = async () => port
    terminal.onMessage((message) => {
      const { id, method } = message as { id: number; method: string }
      const result = method === 'terminals.list' ? [] : { id: 'term', projectPath: t.dir }
      terminal.send({ type: 'response', id, result })
    })
    const device = await t.connect()
    await device.first
    await device.send({ type: 'request', id: 1, method: 'terminals.create', params: {} })
    await expect.poll(() => t.activity.list(t.phone.id)[0]?.kind).toBe('terminal-opened')
    await t.devices.flush()
    await t.activity.flush()
    const options = fileOptions(t.devices)
    const writing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    options.writeFile = async (file, contents) => {
      writing.resolve()
      await release.promise
      await writeFileAtomic(file, contents)
    }
    await device.send({ type: 'rename', name: 'Pocket' })
    await writing.promise
    return { t, release: () => release.resolve() }
  }

  it('writes terminal closure and a quick phone rename together during shutdown', async () => {
    const { t, release } = await renameWithOpenTerminal()
    const write = vi.fn(writeFileAtomic)
    fileOptions(t.activity).writeFile = write
    const timer = setTimeout(release, 100)
    try {
      await t.server.stop('remote_off')
    } finally {
      clearTimeout(timer)
      release()
      delete fileOptions(t.devices).writeFile
      delete fileOptions(t.activity).writeFile
    }
    expect(write).toHaveBeenCalledOnce()
    const events = (await ActivityLog.load(t.dir, () => {})).list(t.phone.id)
    expect(events.filter((event) => event.kind === 'renamed')).toHaveLength(1)
    expect(events.filter((event) => event.kind === 'terminal-closed')).toHaveLength(1)
  })

  it('writes terminal closure before a slow phone rename finishes during shutdown', async () => {
    const { t, release } = await renameWithOpenTerminal()
    const stopped = t.server.stop('remote_off')
    try {
      await expect
        .poll(async () => (await ActivityLog.load(t.dir, () => {})).list(t.phone.id)[0])
        .toMatchObject({ kind: 'terminal-closed', projectPath: t.dir })
    } finally {
      release()
      await stopped
      delete fileOptions(t.devices).writeFile
    }
    const devices = await DeviceStore.load(t.dir, () => {})
    expect(devices.get(t.phone.id)?.name).toBe('Pocket')
    const activity = await ActivityLog.load(t.dir, () => {})
    expect(activity.list(t.phone.id).filter((event) => event.kind === 'renamed')).toMatchObject([
      { kind: 'renamed', from: 'Phone', to: 'Pocket', by: 'device' },
    ])
  })

  async function openTerminalWithPendingSave(options?: { startRename?: boolean }) {
    const t = await setup()
    const [port, terminal] = memoryPorts()
    t.server.options.openTerminalPort = async () => port
    terminal.onMessage((message) => {
      const { id, method } = message as { id: number; method: string }
      const result = method === 'terminals.list' ? [] : { id: 'term', projectPath: t.dir }
      terminal.send({ type: 'response', id, result })
    })
    const device = await t.connect()
    await device.first
    await t.devices.flush()
    await t.activity.flush()

    let deviceClosed = false
    void device.closing.then(() => {
      deviceClosed = true
    })
    const realSetTimeout = globalThis.setTimeout
    const realTick = (): Promise<void> => new Promise((resolve) => realSetTimeout(resolve, 2))
    const pumpUntil = async (check: () => boolean, maxFakeMs = 80): Promise<void> => {
      for (let step = 0; step < maxFakeMs && !check(); step++) {
        await realTick()
        if (!check()) await vi.advanceTimersByTimeAsync(1)
      }
    }

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const snapshots: Array<Array<{ kind: string; from?: string; to?: string }>> = []
    const firstWrite = Promise.withResolvers<void>()
    fileOptions(t.activity).writeFile = async (file, contents) => {
      const parsed = JSON.parse(contents) as {
        devices: Record<string, Array<{ kind: string; from?: string; to?: string }>>
      }
      snapshots.push(parsed.devices?.[t.phone.id] ?? [])
      await writeFileAtomic(file, contents)
      firstWrite.resolve()
    }

    let release = (): void => {}
    try {
      await device.send({ type: 'request', id: 1, method: 'terminals.create', params: {} })
      await pumpUntil(() => t.activity.list(t.phone.id)[0]?.kind === 'terminal-opened')
      expect(t.activity.list(t.phone.id)[0]?.kind).toBe('terminal-opened')
      // Leave exactly 100ms on the 500ms scheduled activity save timer.
      await vi.advanceTimersByTimeAsync(400)
      expect(snapshots).toHaveLength(0)

      if (options?.startRename !== false) {
        const writing = Promise.withResolvers<void>()
        const gate = Promise.withResolvers<void>()
        release = () => gate.resolve()
        fileOptions(t.devices).writeFile = async (file, contents) => {
          writing.resolve()
          await gate.promise
          await writeFileAtomic(file, contents)
        }
        void t.server.renameDevice(t.phone.id, 'Pocket', 'device')
        await writing.promise
      }
      const waitClosed = async (): Promise<void> => {
        await pumpUntil(() => deviceClosed)
        expect(deviceClosed).toBe(true)
        await realTick()
      }
      return { t, snapshots, firstWrite: firstWrite.promise, release, waitClosed, realTick }
    } catch (error) {
      release()
      vi.useRealTimers()
      delete fileOptions(t.devices).writeFile
      delete fileOptions(t.activity).writeFile
      throw error
    }
  }

  it('merges pending open, quick rename, and terminal closure into one first activity write on shutdown', async () => {
    const { t, snapshots, release, waitClosed, realTick } = await openTerminalWithPendingSave()
    try {
      const stopped = t.server.stop('remote_off')
      await waitClosed()
      // Advances past the 500ms timer from terminal-opened (~100ms left) while rename still runs.
      await vi.advanceTimersByTimeAsync(150)
      await realTick()
      expect(snapshots).toHaveLength(0)
      release()
      await stopped
    } finally {
      release()
      vi.useRealTimers()
      delete fileOptions(t.devices).writeFile
      delete fileOptions(t.activity).writeFile
    }
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['terminal-opened', 'renamed', 'terminal-closed']),
    )
    const persisted = (await ActivityLog.load(t.dir, () => {})).list(t.phone.id)
    expect(persisted.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['terminal-opened', 'renamed', 'terminal-closed']),
    )
  })

  it('still flushes dirty activity when rename wait times out, stop throws, or stop is called concurrently', async () => {
    // 1. Slow rename times out at 500ms after pausing the scheduled save.
    const timedOut = await openTerminalWithPendingSave()
    try {
      const stopped = timedOut.t.server.stop('remote_off')
      await timedOut.waitClosed()
      await vi.advanceTimersByTimeAsync(500)
      await timedOut.firstWrite
      expect(timedOut.snapshots).toHaveLength(1)
      expect(timedOut.snapshots[0]?.map((event) => event.kind)).toEqual(
        expect.arrayContaining(['terminal-opened', 'terminal-closed']),
      )
      timedOut.release()
      await stopped
    } finally {
      timedOut.release()
      vi.useRealTimers()
      delete fileOptions(timedOut.t.devices).writeFile
      delete fileOptions(timedOut.t.activity).writeFile
    }
    const afterTimeout = (await ActivityLog.load(timedOut.t.dir, () => {})).list(
      timedOut.t.phone.id,
    )
    expect(afterTimeout.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['terminal-opened', 'terminal-closed', 'renamed']),
    )

    // 2. An error thrown during stop() still flushes paused dirty activity in finally.
    const failed = await openTerminalWithPendingSave({ startRename: false })
    try {
      failed.t.server.options.pairing.stop = () => {
        throw new Error('pairing stop failed')
      }
      await expect(failed.t.server.stop('remote_off')).rejects.toThrow('pairing stop failed')
    } finally {
      vi.useRealTimers()
      delete fileOptions(failed.t.activity).writeFile
    }
    expect(failed.snapshots).toHaveLength(1)
    const afterThrow = (await ActivityLog.load(failed.t.dir, () => {})).list(failed.t.phone.id)
    expect(afterThrow.map((event) => event.kind)).toContain('terminal-opened')

    // 3. Concurrent stop() calls share shutdown and flush once without retiring before rename completes.
    const repeated = await openTerminalWithPendingSave()
    try {
      const first = repeated.t.server.stop('remote_off')
      const second = repeated.t.server.stop('stopping')
      await repeated.waitClosed()
      await vi.advanceTimersByTimeAsync(150)
      await repeated.realTick()
      expect(repeated.snapshots).toHaveLength(0)
      repeated.release()
      await Promise.all([first, second])
    } finally {
      repeated.release()
      vi.useRealTimers()
      delete fileOptions(repeated.t.devices).writeFile
      delete fileOptions(repeated.t.activity).writeFile
    }
    expect(repeated.snapshots).toHaveLength(1)
    expect(repeated.snapshots[0]?.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['terminal-opened', 'renamed', 'terminal-closed']),
    )
  })

  it('changes from the owner and from the device, each telling the device', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    expect(await t.server.renameDevice(t.phone.id, '  Work phone ', 'owner')).toMatchObject({
      name: 'Work phone',
    })
    await expect.poll(() => device.notices).toEqual([{ type: 'renamed', name: 'Work phone' }])

    await device.send({ type: 'rename', name: 'Pocket' })
    await expect.poll(() => t.devices.get(t.phone.id)?.name).toBe('Pocket')
    await expect.poll(() => device.notices).toHaveLength(2)
    expect(device.notices[1]).toEqual({ type: 'renamed', name: 'Pocket' })
    expect(
      t.activity
        .list(t.phone.id)
        .filter((event) => event.kind === 'renamed')
        .map((event) => event.kind === 'renamed' && [event.from, event.to, event.by]),
    ).toEqual([
      ['Work phone', 'Pocket', 'device'],
      ['Phone', 'Work phone', 'owner'],
    ])
    // A rename does not reach the agent host.
    expect(t.forwarded).toEqual([])
  })

  it('updates open and resumed sessions when an already-paired device is re-added under a new name', async () => {
    const t = await setup()
    const device = await t.connect(undefined, { protocol: { min: 1, max: PROTOCOL_VERSION } })
    const { resume: token } = (await device.first) as { resume: string }

    const readded = await t.server.addDevice(
      {
        publicKey: t.phone.publicKey,
        name: 'Corrected phone',
        kind: t.phone.kind,
        platform: t.phone.platform,
        model: t.phone.model,
      },
      'account',
    )
    expect(readded?.name).toBe('Corrected phone')
    await expect.poll(() => device.notices).toEqual([{ type: 'renamed', name: 'Corrected phone' }])

    // Dropping and resuming the session must carry the updated name, never the stale pre-readd name.
    device.close()
    const resumed = await t.connect(undefined, {
      protocol: { min: 1, max: PROTOCOL_VERSION },
      resume: { token, received: device.received() },
    })
    expect(await resumed.first).toMatchObject({
      type: 'welcome',
      resumed: { request: 0 },
      device: { id: t.phone.id, name: 'Corrected phone' },
    })
  })

  it('stays when the new one is empty once cleaned up', async () => {
    const t = await setup()
    expect(await t.server.renameDevice(t.phone.id, ' \n ', 'owner')).toBeNull()
    expect(t.devices.get(t.phone.id)?.name).toBe('Phone')
  })
})

describe('the host name', () => {
  it('reaches every connected device when it changes, and the next welcomes', async () => {
    const t = await setup()
    const device = await t.connect()
    expect(await device.first).toMatchObject({ host: { name: 'Studio' } })
    t.server.setHostName('Studio')
    t.server.setHostName('')
    t.server.setHostName('Desk')
    await expect.poll(() => device.notices).toEqual([{ type: 'host.renamed', name: 'Desk' }])
    expect(t.forwarded).toEqual([])
    const again = await t.connect()
    expect(await again.first).toMatchObject({ host: { name: 'Desk' } })
  })

  it('reaches a device that was away when it changed, once it is back', async () => {
    const t = await setup()
    const protocol = { min: 1, max: PROTOCOL_VERSION }
    const device = await t.connect(undefined, { protocol })
    const { resume: token } = (await device.first) as { resume: string }
    device.close()
    await expect.poll(() => t.server.online()).toEqual([])
    t.server.setHostName('Desk')
    const again = await t.connect(undefined, {
      protocol,
      resume: { token, received: device.received() },
    })
    expect(await again.first).toMatchObject({ host: { name: 'Desk' }, resumed: { request: 0 } })
  })

  it('keeps systemName and sends clientId in welcomes while signed in, omitting clientId when signed out', async () => {
    const family = '550e8400-e29b-41d4-a716-446655440000'
    const t = await setup({
      account: 'acc-1',
      clientId: family,
      systemName: 'Miyuu-mini.local',
    })
    t.server.setHostName('mini')
    const first = await t.connect(t.phoneKey, { account: 'acc-1' })
    expect(await first.first).toMatchObject({
      type: 'welcome',
      host: { name: 'mini', systemName: 'Miyuu-mini.local' },
      account: 'acc-1',
      clientId: family,
    })

    const signedOut = await setup({ clientId: family, systemName: 'Miyuu-mini.local' })
    const second = await signedOut.connect()
    const welcome = (await second.first) as Record<string, unknown>
    expect(welcome).toMatchObject({
      type: 'welcome',
      host: { name: 'Studio', systemName: 'Miyuu-mini.local' },
    })
    expect(welcome).not.toHaveProperty('clientId')
  })
})

describe('devices not seen for 90 days', () => {
  it('are removed, unless a session is open', async () => {
    let now = Date.now()
    const t = await setup({ now: () => now })
    const tabletKey = await generateKeyPair()
    const tablet = (await t.devices.add({
      publicKey: base64(tabletKey.publicKey),
      name: 'Tablet',
      kind: 'ios',
      platform: 'iPadOS 26.1',
      model: 'iPad Air',
    }))!
    const phone = await t.connect()
    await phone.first
    now += 90 * DAY - 1
    await t.server.sweep()
    expect(t.devices.list()).toHaveLength(2)
    now += 1
    await t.server.sweep()
    // The phone is online, so it was seen.
    expect(t.devices.list().map((device) => device.id)).toEqual([t.phone.id])
    expect(t.activity.list(tablet.id)[0]).toMatchObject({ kind: 'removed', by: 'unseen' })
    const back = await t.connect(tabletKey)
    expect(await back.first).toEqual({ type: 'closing', reason: 'removed' })
  })

  it('are looked for every hour', async () => {
    const hour = 60 * 60 * 1000
    let now = Date.now()
    const t = await setup({ now: () => now })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      t.server.startSweeping()
      // Age the device without replaying 90 days of hourly callbacks.
      now += 90 * DAY - hour
      await vi.advanceTimersByTimeAsync(hour)
      expect(t.devices.list()).toHaveLength(1)
      now += hour
      await vi.advanceTimersByTimeAsync(hour - 1)
      expect(t.devices.list()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(t.devices.list()).toEqual([])
      await expect
        .poll(() => t.activity.list(t.phone.id))
        .toEqual([{ kind: 'removed', by: 'unseen', at: now }])
    } finally {
      try {
        await t.server.stop('stopping')
      } finally {
        vi.useRealTimers()
      }
    }
  })
})

describe('reset', () => {
  it('removes every device, closing its sessions, and voids the code', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    t.openCode()
    await t.server.reset()
    expect(await device.closing).toEqual({ type: 'closing', reason: 'removed' })
    expect(t.devices.list()).toEqual([])
    expect(t.states()).toEqual(['waiting', 'void'])
    expect(t.activity.list(t.phone.id)[0]).toMatchObject({ kind: 'removed', by: 'reset' })
  })

  it('forgets the removed devices too, so each is dropped as a stranger after', async () => {
    const t = await setup({ withAgent: true })
    const tabletKey = await generateKeyPair()
    const tablet = (await t.devices.add({
      publicKey: base64(tabletKey.publicKey),
      name: 'Tablet',
      kind: 'ios',
      platform: 'iPadOS 26.1',
      model: 'iPad Air',
    }))!
    await t.server.removeDevice(tablet.id)
    await t.server.reset()
    for (const key of [t.phoneKey, tabletKey]) {
      const device = await t.connect(key)
      expect(await device.closing).toBeNull()
    }
    expect(t.server.refused).toBe(2)
    expect(t.logs).toEqual([])
    const file = JSON.parse(
      await readFile(path.join(t.agent.dir, 'remote', 'devices.json'), 'utf8'),
    )
    expect(file).toEqual({ version: 1, devices: [], removed: [] })
  })
})

describe("a device's activity", () => {
  it('names a session by the title it had at the time', async () => {
    const t = await setup({ withAgent: true })
    const device = await t.connect()
    await device.first
    const session = await device.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
    })
    const rename = async (title: string): Promise<void> => {
      await device.port.request('sessions.rename', { sessionId: session.id, title })
      await expect.poll(() => device.port.summary(session.id)?.title).toBe(title)
    }
    await rename('Fix the login')
    await device.port.request('sessions.archive', { sessionId: session.id })
    await rename('Login, done')
    await device.port.request('sessions.delete', { sessionId: session.id })
    const sessions = () =>
      t.activity
        .list(t.phone.id)
        .flatMap((event) => ('sessionId' in event ? [[event.kind, event.title]] : []))
    await expect.poll(sessions).toEqual([
      ['session-deleted', 'Login, done'],
      ['session-archived', 'Fix the login'],
      ['session-created', null],
    ])
  })

  it('logs no new connection for a device back within minutes', async () => {
    const t = await setup()
    const first = await t.connect()
    await first.first
    first.close()
    await expect.poll(() => t.server.online()).toEqual([])
    const again = await t.connect()
    await again.first
    expect(t.activity.list(t.phone.id).map((event) => event.kind)).toEqual(['connected'])
  })
})

/** A device's call of the host's parent, which the test port only knows the agent host's way. */
function call(device: TestDevice) {
  return (method: string, params?: unknown): Promise<unknown> =>
    device.port.request(method as HostMethod, params as never)
}

describe("an owner's calls beyond its sessions", () => {
  it("reach the host's parent with the device's id, and its answers come back", async () => {
    const asked: { deviceId: string; method: string; params: unknown }[] = []
    const t = await setup({
      admin: async (deviceId, method, params) => {
        asked.push({ deviceId, method, params })
        return method === 'settings.get'
          ? { result: { git: { backgroundFetch: true } } }
          : { error: { code: 'invalid_params', message: 'A device keeps these settings itself' } }
      },
    })
    const device = await t.connect()
    await device.first
    const admin = call(device)
    expect(await admin('settings.get')).toEqual({ git: { backgroundFetch: true } })
    await expect(
      admin('settings.update', { patch: { appearance: { theme: 'dark' } } }),
    ).rejects.toMatchObject({
      code: 'invalid_params',
      message: 'A device keeps these settings itself',
    })
    expect(asked).toEqual([
      { deviceId: t.phone.id, method: 'settings.get', params: undefined },
      {
        deviceId: t.phone.id,
        method: 'settings.update',
        params: { patch: { appearance: { theme: 'dark' } } },
      },
    ])
    // Neither reached the agent host, which still takes the rest.
    expect(await device.port.request('projects.list', undefined)).toEqual([])
    const methods = t.forwarded.map((message) => (message as { method: string }).method)
    expect(methods).toEqual(['projects.list'])
  })

  it('are refused while nothing answers them', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    await expect(call(device)('host.info')).rejects.toMatchObject({ code: 'forbidden' })
    expect(t.forwarded).toEqual([])
    expect(t.logs).toEqual([
      `warn: Device ${t.phone.id} asked for host.info, which it may not call`,
    ])
  })

  it("answer a parent that fails with the host's own error", async () => {
    const t = await setup({ admin: () => Promise.reject(new Error('gone')) })
    const device = await t.connect()
    await device.first
    await expect(call(device)('host.info')).rejects.toMatchObject({ code: 'internal' })
    expect(t.logs).toContain(`warn: Device ${t.phone.id}'s host.info failed before answering: gone`)
  })

  it('logs classified admin error details and strips internal log lines on the wire (#8348)', async () => {
    const t = await setup({
      admin: async (_deviceId, method) => {
        if (method === 'artifacts.printPdf') {
          return {
            error: {
              code: 'unsupported',
              message: 'This artifact cannot be exported as PDF',
              log: 'Canvas artifacts do not support PDF export',
            },
          }
        }
        return { result: null }
      },
    })
    const device = await t.connect()
    await device.first
    let caught: unknown
    try {
      await call(device)('artifacts.printPdf', {
        id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        version: 1,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      code: 'unsupported',
      message: 'This artifact cannot be exported as PDF',
    })
    expect((caught as { log?: unknown }).log).toBeUndefined()
    expect(t.logs).toContain(
      `warn: Device ${t.phone.id}'s artifacts.printPdf failed (unsupported): Canvas artifacts do not support PDF export`,
    )
  })
})

describe('a problem report of the host', () => {
  const request = { description: 'It froze', range: { kind: 'hour' }, extras: [], context: null }

  it("is built by the host's parent for the owner's device, never by the agent host", async () => {
    const asked: string[] = []
    const t = await setup({
      admin: async (deviceId, method) => {
        asked.push(`${deviceId} ${method}`)
        return { result: { ok: true, zip: 'UEsFBg==', files: [], size: 4 } }
      },
    })
    const device = await t.connect()
    await device.first
    expect(await call(device)('host.report', { request })).toMatchObject({ ok: true })
    expect(asked).toEqual([`${t.phone.id} host.report`])
    expect(t.forwarded).toEqual([])
  })

  it('is refused to a device while the host takes no owner calls', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    await expect(call(device)('host.report', { request })).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(t.forwarded).toEqual([])
  })

  it("cannot be read from the agent host's diagnostics, which it no longer answers", async () => {
    const t = await setup({ admin: async () => ({ result: null }) })
    const device = await t.connect()
    await device.first
    await expect(call(device)('diagnostics.collect')).rejects.toMatchObject({
      code: 'unknown_method',
    })
  })
})

describe("the host's events", () => {
  it('reach every owner device that is welcomed, or the one they are for', async () => {
    const t = await setup({ admin: async () => ({ result: null }) })
    const tabletKey = await generateKeyPair()
    const tablet = (await t.devices.add({
      publicKey: base64(tabletKey.publicKey),
      name: 'Tablet',
      kind: 'ios',
      platform: 'ios',
      model: 'iPad Air',
    }))!
    const phone = await t.connect()
    const pad = await t.connect(tabletKey)
    await Promise.all([phone.first, pad.first])
    const changed: HostAdminEvent = {
      type: 'remote.changed',
      status: {
        state: 'on',
        hostName: 'Studio',
        systemName: 'studio',
        devices: [],
        online: [],
        plainTextKey: false,
        direct: { state: 'off' },
      },
    }
    const pairing: HostAdminEvent = {
      type: 'remote.pairing',
      event: { codeId: 1, pairing: { state: 'void', reason: 'closed' } },
    }
    t.server.adminEvent(changed, null)
    t.server.adminEvent(pairing, tablet.id)
    // The agent host's own events, such as an agent's status, may come in between.
    await expect.poll(() => pad.port.events.filter(isHostAdminEvent)).toEqual([changed, pairing])
    await expect.poll(() => phone.port.events.filter(isHostAdminEvent)).toEqual([changed])
  })

  it('flushes queued updates.changed admin events to connected devices before stopping', async () => {
    const t = await setup()
    const phone = await t.connect()
    await phone.first
    const restarting: HostAdminEvent = {
      type: 'updates.changed',
      status: {
        state: { kind: 'ready', version: '0.1.29' },
        mode: 'install',
        readOnly: false,
        current: '0.1.28',
        updatedFrom: null,
        dismissed: null,
        restartWhenIdle: null,
        phase: 'restarting',
        requestId: 'req-1',
        initiator: { kind: 'remote', deviceId: t.phone.id, deviceName: 'Phone' },
        confirmation: null,
        hostConfirmation: null,
        outcome: null,
        progress: null,
      },
    }
    t.server.adminEvent(restarting, null)
    await t.server.flushAdminEvents()
    await t.server.stop('stopping')
    // 等待设备侧通道读完关闭前到达的帧后再断言，避免内存传输与异步解密尚未落地。
    expect(await phone.closing).toEqual({ type: 'closing', reason: 'stopping' })
    expect(phone.port.events.filter(isHostAdminEvent)).toContainEqual(restarting)
  })
})

describe("a desktop app's browser", () => {
  /** A dev server on this host's loopback, which answers every request with `body`. */
  async function devServer(body: string): Promise<number> {
    const server = net.createServer((socket) => {
      socket.once('data', () => socket.end(`HTTP/1.0 200 OK\r\n\r\n${body}`))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    return (server.address() as net.AddressInfo).port
  }

  it('opens a dev server here through a forward the agent host granted', async () => {
    const t = await setup({ withAgent: true })
    const app = await t.connect(undefined, {
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      features: ['browser'],
    })
    await app.first
    const created = await app.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
      prompt: [{ type: 'text', text: 'Open the app' }],
    })
    await app.port.untilStatus(created.id, 'ready')
    const devPort = await devServer('hello from the host')
    const answered = t.agent.host.browserCall({
      callId: 21,
      sessionId: created.id,
      tool: 'browser_navigate',
      args: { url: `http://127.0.0.1:${devPort}/` },
      projectPath: t.agent.project,
    })
    await app.port.until(() => app.port.events.some((event) => event.type === 'browser.call'))

    // A port the agent did not open stays shut; the granted one reaches the server.
    await app.send({
      type: 'forward.open',
      stream: 1,
      sessionId: created.id,
      host: '127.0.0.1',
      port: devPort + 1,
    })
    await expect.poll(() => app.cancels.map((cancel) => cancel.stream)).toEqual([1])
    expect(app.cancels[0]!.error).toMatchObject({ code: 'forbidden' })
    await app.send({
      type: 'forward.open',
      stream: 3,
      sessionId: created.id,
      host: '127.0.0.1',
      port: devPort,
    })
    await app.sendBytes(3, new TextEncoder().encode('GET / HTTP/1.0\r\n\r\n'))
    const response = new TextDecoder().decode(await app.download(3))
    expect(response).toBe('HTTP/1.0 200 OK\r\n\r\nhello from the host')

    await app.port.request('browser.answer', {
      callId: 21,
      answer: { result: { text: 'Opened the page.', value: {} } },
    })
    expect(await answered).toEqual({ result: { text: 'Opened the page.', value: {} } })

    // An id not above the last the device opened breaks the protocol.
    await app.send({
      type: 'forward.open',
      stream: 3,
      sessionId: created.id,
      host: '127.0.0.1',
      port: devPort,
    })
    expect(await app.closing).toEqual({ type: 'closing', reason: 'invalid' })
  })

  it('grants explicit companion forward_ports while still refusing undeclared ports', async () => {
    const t = await setup({ withAgent: true })
    const app = await t.connect(undefined, {
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      features: ['browser'],
    })
    await app.first
    const created = await app.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
      prompt: [{ type: 'text', text: 'Open the full-stack app' }],
    })
    await app.port.untilStatus(created.id, 'ready')

    const frontendPort = await devServer('frontend-ok')
    const backendPort = await devServer('backend-ok')
    const unapprovedPort = await devServer('secret-service')

    const answered = t.agent.host.browserCall({
      callId: 23,
      sessionId: created.id,
      tool: 'browser_navigate',
      args: {
        url: `http://127.0.0.1:${frontendPort}/`,
        forward_ports: [backendPort],
      },
      projectPath: t.agent.project,
    })
    await app.port.until(() => app.port.events.some((event) => event.type === 'browser.call'))

    // Undeclared port stays forbidden even when companion ports are present.
    await app.send({
      type: 'forward.open',
      stream: 1,
      sessionId: created.id,
      host: '127.0.0.1',
      port: unapprovedPort,
    })
    await expect.poll(() => app.cancels.map((cancel) => cancel.stream)).toEqual([1])
    expect(app.cancels[0]!.error).toMatchObject({ code: 'forbidden' })

    // Both the main port and the explicitly declared companion port work.
    await app.send({
      type: 'forward.open',
      stream: 3,
      sessionId: created.id,
      host: '127.0.0.1',
      port: frontendPort,
    })
    await app.sendBytes(3, new TextEncoder().encode('GET / HTTP/1.0\r\n\r\n'))
    expect(new TextDecoder().decode(await app.download(3))).toBe(
      'HTTP/1.0 200 OK\r\n\r\nfrontend-ok',
    )

    await app.send({
      type: 'forward.open',
      stream: 5,
      sessionId: created.id,
      host: '127.0.0.1',
      port: backendPort,
    })
    await app.sendBytes(5, new TextEncoder().encode('GET /api HTTP/1.0\r\n\r\n'))
    expect(new TextDecoder().decode(await app.download(5))).toBe(
      'HTTP/1.0 200 OK\r\n\r\nbackend-ok',
    )

    await app.port.request('browser.answer', {
      callId: 23,
      answer: { result: { text: 'Opened.', value: {} } },
    })
    expect(await answered).toEqual({ result: { text: 'Opened.', value: {} } })
  })

  it('is not one a phone’s port serves', async () => {
    const t = await setup({ withAgent: true })
    const phone = await t.connect()
    await phone.first
    const created = await phone.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
      prompt: [{ type: 'text', text: 'Open the app' }],
    })
    await phone.port.untilStatus(created.id, 'ready')
    void t.agent.host.browserCall({
      callId: 22,
      sessionId: created.id,
      tool: 'browser_snapshot',
      args: {},
      projectPath: t.agent.project,
    })
    expect(t.agent.sent).toContainEqual(
      expect.objectContaining({ type: 'host:browser-call', callId: 22 }),
    )
    await expect(
      phone.port.request('browser.answer', {
        callId: 22,
        answer: { result: { text: 'no', value: {} } },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      phone.port.request('browser.reportTabs', {
        sessionId: created.id,
        tabs: [],
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('lists and streams session browser tabs to paired devices with strict isolation and cleanup', async () => {
    const t = await setup({ withAgent: true })
    const phone = await t.connect()
    await phone.first
    const app = await t.connect(undefined, {
      client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
      features: ['browser'],
    })
    await app.first

    const s1 = await phone.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
      prompt: [{ type: 'text', text: 'First session' }],
    })
    const s2 = await phone.port.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: t.agent.project,
      prompt: [{ type: 'text', text: 'Second session' }],
    })
    await phone.port.untilStatus(s1.id, 'ready')
    await phone.port.untilStatus(s2.id, 'ready')

    // Unknown sessions and sessions with no open tabs return an empty list.
    expect(await phone.port.request('browser.tabs', { sessionId: 'missing-session' })).toEqual({
      tabs: [],
    })
    expect(await phone.port.request('browser.tabs', { sessionId: s1.id })).toEqual({ tabs: [] })

    // Host's desktop window reports tabs for s1; phone can query them and receives them on watch.
    const hostTab = {
      id: 't1',
      url: 'https://example.com/docs',
      title: 'Docs',
      active: true,
      by: 'user' as const,
      allowed: false,
    }
    t.agent.host.browserTabsChanged(s1.id, [hostTab])
    expect(await phone.port.request('browser.tabs', { sessionId: s1.id })).toEqual({
      tabs: [hostTab],
    })
    // Strict session isolation: s2 has no tabs.
    expect(await phone.port.request('browser.tabs', { sessionId: s2.id })).toEqual({ tabs: [] })

    await phone.port.request('sessions.watch', { sessionId: s1.id })
    await phone.port.until(() =>
      phone.port.events.some((event) => event.type === 'browser.tabs' && event.sessionId === s1.id),
    )

    // Subsequent updates from main push to watchers of s1; s2 updates never leak to s1 watchers.
    const hostTabUpdated = { ...hostTab, title: 'API Reference', allowed: true }
    t.agent.host.browserTabsChanged(s1.id, [hostTabUpdated])
    t.agent.host.browserTabsChanged(s2.id, [{ ...hostTab, id: 't-other', title: 'Secret' }])
    await phone.port.until(() =>
      phone.port.events.some(
        (event) =>
          event.type === 'browser.tabs' &&
          event.sessionId === s1.id &&
          event.tabs[0]?.title === 'API Reference',
      ),
    )
    expect(
      phone.port.events.some((event) => event.type === 'browser.tabs' && event.sessionId === s2.id),
    ).toBe(false)

    // Closing the host's tabs clears s1 and notifies watchers with an empty list.
    t.agent.host.browserTabsChanged(s1.id, [])
    await phone.port.until(() =>
      phone.port.events.some(
        (event) =>
          event.type === 'browser.tabs' && event.sessionId === s1.id && event.tabs.length === 0,
      ),
    )
    expect(await phone.port.request('browser.tabs', { sessionId: s1.id })).toEqual({ tabs: [] })

    // A paired desktop app can report tabs for s1; disconnecting clears them automatically.
    const remoteTab = {
      id: 't9',
      url: 'http://localhost:5173/',
      title: 'Local Dev',
      active: true,
      by: 'agent' as const,
      allowed: true,
    }
    await app.port.request('browser.reportTabs', { sessionId: s1.id, tabs: [remoteTab] })
    expect(await phone.port.request('browser.tabs', { sessionId: s1.id })).toEqual({
      tabs: [remoteTab],
    })
    await app.close()
    await expect
      .poll(() => phone.port.request('browser.tabs', { sessionId: s1.id }))
      .toEqual({ tabs: [] })
  })
})

describe('a device of another account', () => {
  const OTHER = { account: 'account-b' }

  it("is welcomed with the host's account, and turned away once it names another", async () => {
    const t = await setup({ account: 'account-a' })
    const same = await t.connect(undefined, { account: 'account-a' })
    expect(await same.first).toMatchObject({ type: 'welcome', account: 'account-a' })
    expect(t.devices.get(t.phone.id)!.account).toBe('account-a')
    same.close()

    const other = await t.connect(undefined, OTHER)
    expect(await other.first).toEqual({ type: 'closing', reason: 'other_account' })
    expect(await other.closing).toEqual({ type: 'closing', reason: 'other_account' })
    // The device list marks it, and the host was never left with a session for it.
    expect(t.devices.get(t.phone.id)!.account).toBe('account-b')
    await expect.poll(() => t.server.online()).toEqual([])
  })

  it('connects when its hello names no account, or the host is signed in to none', async () => {
    const signedOut = await setup()
    const any = await signedOut.connect(undefined, OTHER)
    expect(await any.first).toMatchObject({ type: 'welcome' })
    expect(await any.first).not.toHaveProperty('account')

    const t = await setup({ account: 'account-a' })
    const none = await t.connect()
    expect(await none.first).toMatchObject({ type: 'welcome', account: 'account-a' })
    expect(t.devices.get(t.phone.id)!.account).toBeNull()
  })

  it('cannot resume its session under another account', async () => {
    const t = await setup({ account: 'account-a' })
    const protocol = { min: 1, max: PROTOCOL_VERSION }
    const device = await t.connect(undefined, { protocol, account: 'account-a' })
    const { resume: token } = (await device.first) as { resume: string }
    device.close()
    const again = await t.connect(undefined, {
      protocol,
      account: 'account-b',
      resume: { token, received: device.received() },
    })
    expect(await again.first).toEqual({ type: 'closing', reason: 'other_account' })
  })

  it('is closed when the host signs in to another account, and works when it signs back', async () => {
    const t = await setup({ account: 'account-a' })
    const device = await t.connect(undefined, { account: 'account-a' })
    await device.first
    t.signedIn.account = 'account-b'
    t.server.accountChanged()
    expect(await device.closing).toEqual({ type: 'closing', reason: 'other_account' })

    t.signedIn.account = 'account-a'
    const back = await t.connect(undefined, { account: 'account-a' })
    expect(await back.first).toMatchObject({ type: 'welcome', account: 'account-a' })
  })

  it('pairing with the code is turned away without voiding the code or asking the owner', async () => {
    const t = await setup({ account: 'account-a' })
    const secret = t.openCode()
    const stranger = await t.connect(
      await generateKeyPair(),
      {
        client: { kind: 'ios', version: '1.0.0', platform: 'iOS 26.1' },
        device: { name: 'Their phone', model: 'iPhone 17' },
        ...OTHER,
      },
      secret,
    )
    expect(await stranger.closing).toEqual({ type: 'closing', reason: 'other_account' })
    // The code was handed back, and its asker never asked.
    expect(new Set(t.states())).toEqual(new Set(['waiting']))
    expect(t.server.refused).toBe(0)
    // No attempt was spent: the code still adds the owner's device.
    const padKey = await generateKeyPair()
    const pad = await t.connect(
      padKey,
      {
        client: { kind: 'ios', version: '1.0.0', platform: 'iPadOS 26.1' },
        device: { name: 'iPad Air', model: 'iPad Air' },
        account: 'account-a',
      },
      secret,
    )
    const asked = await t.until(1, 'confirm')
    if (asked.state !== 'confirm' || !asked.attempt) throw new Error('Expected confirm attempt')
    expect(t.pairing.answer(1, { add: true, name: 'iPad Air', attempt: asked.attempt })).toBe(true)
    expect(await pad.first).toMatchObject({ type: 'welcome', account: 'account-a' })
    expect(t.devices.get(await deviceId(padKey.publicKey))!.account).toBe('account-a')
  })

  it('asking as a device of the account is turned away before the owner hears of it', async () => {
    const t = await setup({ account: 'account-a' })
    const exchange = await deviceDiscovery(await t.discover(await generateKeyPair()))
    if (!('code' in exchange)) throw new Error('The host refused the exchange')
    const messages = heard(exchange.channel)
    await exchange.channel.send({ ...LAPTOP_HELLO, ...OTHER })
    await exchange.channel.closed
    expect(messages).toEqual([{ type: 'closing', reason: 'other_account' }])
    expect(t.discoveryEvents).toEqual([])
    // It counted as no strike: the next device of the account is asked about.
    const next = await deviceDiscovery(await t.discover(await generateKeyPair()))
    if (!('code' in next)) throw new Error('The host refused the exchange')
    await next.channel.send({ ...LAPTOP_HELLO, account: 'account-a' })
    await expect.poll(() => t.discoveryEvents.length).toBe(1)
  })
})

describe('control lane file.read and file.archive', () => {
  it.each([
    'replace',
    'truncate',
    'append',
    'rewrite',
    'touch',
    'same-size middle edit',
    'append with middle edit',
    'middle',
    'longer',
    'tail',
  ])('checks each file.read frame before delivery: %s', async (change) => {
    const t = await setup()
    const device = await t.connect()
    await device.first
    const dir = await tempFolder('file-read-')
    const file = path.join(dir, 'sample.bin')
    const original = Buffer.alloc(192 * 1024 + 9, 1)
    const replacement = Buffer.alloc(original.length, 2)
    const stamp = 1_700_000_000
    await writeFile(file, original)
    await utimes(file, stamp, stamp)

    // Split a read without relying on the speed of the disk or the transport.
    let lastOffset = 0
    const open = Downloads.prototype.open
    const spy = vi.spyOn(Downloads.prototype, 'open').mockImplementationOnce(function (
      this: Downloads,
      source,
      options,
    ) {
      if (source.size !== null) {
        const read = source.read
        source.read = async (offset, count) => {
          const target = change === 'middle' ? offset > 0 : offset + count === original.length
          if (!target || lastOffset) return read(offset, count)
          lastOffset = offset
          const first = await read(offset, 1)
          if (change === 'replace') {
            const other = path.join(dir, 'other')
            await writeFile(other, replacement)
            await utimes(other, stamp, stamp)
            await rename(other, file)
          } else if (change === 'truncate') await truncate(file, offset)
          else if (change === 'append') await appendFile(file, 'log')
          else {
            if (change === 'rewrite') await writeFile(file, replacement)
            if (change === 'same-size middle edit' || change === 'append with middle edit') {
              const edited = Buffer.from(original)
              edited[96 * 1024] = 2
              await writeFile(file, edited)
              if (change === 'append with middle edit') await appendFile(file, 'log')
            }
            if (change === 'middle' || change === 'longer' || change === 'tail') {
              const grown = Buffer.concat([
                change === 'tail' ? original : replacement,
                Buffer.of(3),
              ])
              if (change === 'tail') grown[offset - 1] = 2
              await writeFile(file, grown)
            }
            await utimes(file, stamp, stamp + 1)
          }
          return Buffer.concat([first, await read(offset + 1, count - 1)])
        }
      }
      return open.call(this, source, options)
    })
    try {
      const req = device.port.request.bind(device.port) as (
        m: string,
        p: unknown,
      ) => Promise<unknown>
      const result = (await req('file.read', { path: file })) as { bytes: { $stream: number } }
      const stream = result.bytes.$stream
      if (change === 'append') {
        expect(Buffer.from(await device.download(stream)).equals(original)).toBe(true)
      } else {
        const received = device.download(stream).then((bytes) => bytes.length)
        await expect(received).rejects.toMatchObject({
          type: 'stream.cancel',
          error: { code: 'conflict', message: 'The file changed during download. Try again.' },
        })
        expect(device.streams.get(stream)).toMatchObject({
          received: change === 'append with middle edit' ? original.length : lastOffset,
          ended: false,
        })
        const retry = (await req('file.read', { path: file, offset: 0 })) as typeof result
        const bytes = await device.download(retry.bytes.$stream)
        expect(Buffer.from(bytes).equals(await readFile(file))).toBe(true)
      }
      expect(lastOffset).toBeGreaterThan(0)
    } finally {
      spy.mockRestore()
    }
  })

  const mb = 1024 * 1024
  const sample = 64 * 1024
  async function phoneDownload() {
    const t = await setup()
    const device = await t.connect()
    await device.first
    const file = path.join(await tempFolder('phone-read-'), 'sample.bin')
    const original = Buffer.alloc(5 * mb, 1)
    await writeFile(file, original)
    const req = device.port.request.bind(device.port) as (
      method: string,
      params: unknown,
    ) => Promise<{ bytes: { $stream: number } }>
    const part = async (offset: number, length: number, target = file) => {
      const result = await req('file.read', { path: target, offset, length })
      return Buffer.from(await device.download(result.bytes.$stream))
    }
    return { file, original, part }
  }

  it('accepts a stable phone retry after abandoning a changed file', async () => {
    const { file, original, part } = await phoneDownload()
    await utimes(file, 1700000000, 1700000000)
    await part(0, 2 * mb)
    original[mb]++
    await writeFile(file, original)
    await utimes(file, 1700000001, 1700000001)
    await part(2 * mb, 2 * mb)
    // The phone sees the new timestamp and stops between requests.
    const bytes = [await part(0, 2 * mb), await part(2 * mb, 2 * mb), await part(4 * mb, mb)]
    expect(Buffer.concat(bytes).equals(original)).toBe(true)
  })

  it('checks the longer phone retry after stopping between parts', async () => {
    const { file, original, part } = await phoneDownload()
    await part(0, 2 * mb)
    await appendFile(file, 'a')
    const first = await part(0, 2 * mb)
    original[mb]++
    await writeFile(file, Buffer.concat([original, Buffer.from('ab')]))
    await part(2 * mb, 2 * mb)
    expect((await part(0, sample)).equals(first.subarray(0, sample))).toBe(true)
    expect((await part(2 * mb - sample, sample)).equals(first.subarray(-sample))).toBe(true)
    await expect(part(4 * mb, mb + 1).then((bytes) => bytes.length)).rejects.toMatchObject({
      type: 'stream.cancel',
      error: { code: 'conflict' },
    })
  })

  it('allows the newer phone download of a stable file to finish first', async () => {
    const { original, part } = await phoneDownload()
    const older = await part(0, 2 * mb)
    const newer = await part(0, 2 * mb)
    for (const head of [newer, older]) {
      const rest = [await part(2 * mb, 2 * mb), await part(4 * mb, mb)]
      expect(Buffer.concat([head, ...rest]).equals(original)).toBe(true)
    }
  })

  it('checks the full phone download across samples, retries and interleaved reads', async () => {
    const { file, original, part } = await phoneDownload()
    const first = await part(0, 2 * mb)
    const edited = Buffer.concat([original, Buffer.of(3)])
    edited[mb] = 2
    await writeFile(file, edited)
    expect((await part(0, sample)).equals(first.subarray(0, sample))).toBe(true)
    expect((await part(2 * mb - sample, sample)).equals(first.subarray(-sample))).toBe(true)

    // Starting a different file must preserve the check on the edited one.
    const other = path.join(path.dirname(file), 'other.bin')
    await writeFile(other, edited)
    const fresh = await part(0, 2 * mb, other)
    expect((await part(2 * mb, 2 * mb)).equals(original.subarray(2 * mb, 4 * mb))).toBe(true)
    const middle = await part(2 * mb, 2 * mb, other)
    await expect(part(4 * mb, mb).then((bytes) => bytes.length)).rejects.toMatchObject({
      type: 'stream.cancel',
      error: { code: 'conflict' },
    })
    const last = await part(4 * mb, mb + 1, other)
    expect(Buffer.concat([fresh, middle, last]).equals(edited)).toBe(true)

    await writeFile(file, original)
    const head = await part(0, 2 * mb)
    await appendFile(file, 'x')
    await part(0, sample)
    await part(2 * mb - sample, sample)
    const rest = [await part(2 * mb, 2 * mb), await part(4 * mb, mb)]
    expect(Buffer.concat([head, ...rest]).equals(original)).toBe(true)
  })

  it('streams arbitrary files with byte ranges and directories as live ZIP archives', async () => {
    const t = await setup()
    const device = await t.connect()
    const welcome = (await device.first) as { features?: string[] }
    expect(welcome.features).toEqual(
      expect.arrayContaining([
        'file-transfer',
        'host-fs',
        'archived-sessions-lazy',
        'device-list-watch',
        'session-scope',
        'session-authorized-root',
        'session-existing-worktree',
        'session-top-level',
        'manual-unread',
      ]),
    )

    const testDir = await tempFolder('kettu-file-read-')
    const samplePath = path.join(testDir, 'sample.bin')
    const sampleBytes = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz')
    await writeFile(samplePath, sampleBytes)

    const slice = (await (device.port.request as (m: string, p: unknown) => Promise<unknown>)(
      'file.read',
      { path: samplePath, offset: 10, length: 10 },
    )) as {
      kind: 'granted'
      name: string
      size: number
      offset: number
      length: number
      bytes: { $stream: number; size?: number }
    }
    expect(slice.kind).toBe('granted')
    expect(slice.name).toBe('sample.bin')
    expect(slice.size).toBe(sampleBytes.length)
    expect(slice.offset).toBe(10)
    expect(slice.length).toBe(10)
    const sliceBytes = await device.download(slice.bytes.$stream)
    expect(Buffer.from(sliceBytes).toString('utf8')).toBe('abcdefghij')

    // Directory returns is_directory for file.read
    const dirRes = await (device.port.request as (m: string, p: unknown) => Promise<unknown>)(
      'file.read',
      { path: testDir },
    )
    expect(dirRes).toEqual({ kind: 'is_directory' })

    // Live ZIP archive over control lane
    const archive = (await (device.port.request as (m: string, p: unknown) => Promise<unknown>)(
      'file.archive',
      { paths: [samplePath], archiveName: 'bundle' },
    )) as {
      kind: 'granted'
      archiveName: string
      entryCount: number
      bytes: { $stream: number; size?: number }
    }
    expect(archive.kind).toBe('granted')
    expect(archive.archiveName).toBe('bundle.zip')
    expect(archive.entryCount).toBe(1)
    const zipBuf = Buffer.from(await device.download(archive.bytes.$stream))
    expect(zipBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(zipBuf.includes(sampleBytes)).toBe(true)

    // Project-relative symlink escaping projectPath is rejected on file.read and file.archive
    const outsideDir = await tempFolder('kettu-file-read-outside-')
    const secretFile = path.join(outsideDir, 'secret.txt')
    await writeFile(secretFile, 'do-not-leak', 'utf8')
    await symlink(secretFile, path.join(testDir, 'escape.txt'))
    await symlink(samplePath, path.join(testDir, 'in-root.bin'))

    const okLink = (await (device.port.request as (m: string, p: unknown) => Promise<unknown>)(
      'file.read',
      { projectPath: testDir, path: 'in-root.bin', offset: 0, length: 5 },
    )) as { kind: string }
    expect(okLink.kind).toBe('granted')

    await expect(
      (device.port.request as (m: string, p: unknown) => Promise<unknown>)('file.read', {
        projectPath: testDir,
        path: 'escape.txt',
      }),
    ).rejects.toThrow(/escapes/i)
    await expect(
      (device.port.request as (m: string, p: unknown) => Promise<unknown>)('file.archive', {
        projectPath: testDir,
        paths: ['escape.txt'],
      }),
    ).rejects.toThrow(/escapes/i)
  })

  it('rejects unreadable root and nested directories in file.archive while still archiving real empty folders (#7523)', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first

    const req = device.port.request.bind(device.port) as (m: string, p: unknown) => Promise<unknown>
    const rootDir = await tempFolder('kettu-file-archive-perm-')

    // 1. Real empty directory still archives cleanly.
    const emptyDir = path.join(rootDir, 'empty-dir')
    await mkdir(emptyDir)
    const emptyRes = (await req('file.archive', { paths: [emptyDir] })) as {
      kind: 'granted'
      archiveName: string
      entryCount: number
      bytes: { $stream: number }
    }
    expect(emptyRes.kind).toBe('granted')
    expect(emptyRes.archiveName).toBe('empty-dir.zip')
    expect(emptyRes.entryCount).toBe(1)
    const emptyZip = Buffer.from(await device.download(emptyRes.bytes.$stream))
    expect(emptyZip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(emptyZip.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true)

    // 2. Non-existent path still returns not_found.
    const missingRes = await req('file.archive', {
      paths: [path.join(rootDir, 'does-not-exist')],
    })
    expect(missingRes).toEqual({ kind: 'not_found' })

    if (process.platform === 'win32' || process.getuid?.() === 0) return

    // 3. Unreadable root directory rejects with forbidden and failing archivePath.
    const privateDir = path.join(rootDir, 'private')
    await mkdir(privateDir)
    await writeFile(path.join(privateDir, 'notes.txt'), 'secret\n', 'utf8')
    cleanups.push(async () => {
      await chmod(privateDir, 0o755).catch(() => {})
    })
    await chmod(privateDir, 0o000)
    try {
      await expect(req('file.archive', { paths: [privateDir] })).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('private'),
        data: { archivePath: 'private', errno: 'EACCES' },
      })
    } finally {
      await chmod(privateDir, 0o755)
    }

    // 4. Unreadable nested subdirectory rejects with forbidden instead of omitting entries.
    const bundleDir = path.join(rootDir, 'bundle')
    const secretSub = path.join(bundleDir, 'secret')
    await mkdir(secretSub, { recursive: true })
    await writeFile(path.join(bundleDir, 'ok.txt'), 'ok\n', 'utf8')
    await writeFile(path.join(secretSub, 'hidden.txt'), 'hidden\n', 'utf8')
    cleanups.push(async () => {
      await chmod(secretSub, 0o755).catch(() => {})
    })
    await chmod(secretSub, 0o000)
    try {
      await expect(req('file.archive', { paths: [bundleDir] })).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('bundle/secret'),
        data: { archivePath: 'bundle/secret', errno: 'EACCES' },
      })
    } finally {
      await chmod(secretSub, 0o755)
    }

    // 5. Failed archive calls release fileReads slots so subsequent archive calls succeed.
    const afterRes = (await req('file.archive', { paths: [bundleDir] })) as {
      kind: 'granted'
      entryCount: number
      bytes: { $stream: number }
    }
    expect(afterRes.kind).toBe('granted')
    expect(afterRes.entryCount).toBe(2)
    const afterZip = Buffer.from(await device.download(afterRes.bytes.$stream))
    expect(afterZip.includes(Buffer.from('hidden\n'))).toBe(true)
  })

  it('preserves cross-directory duplicate filenames and fails cleanly past depth 64 in file.archive (#7223, #7225)', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first

    const req = device.port.request.bind(device.port) as (m: string, p: unknown) => Promise<unknown>
    const projectDir = await tempFolder('kettu-file-archive-integrity-')

    // 1. Multi-selecting A/note.txt and B/note.txt archives both entries with distinct paths.
    await mkdir(path.join(projectDir, 'A'), { recursive: true })
    await mkdir(path.join(projectDir, 'B'), { recursive: true })
    await writeFile(path.join(projectDir, 'A', 'note.txt'), 'AAA', 'utf8')
    await writeFile(path.join(projectDir, 'B', 'note.txt'), 'BBB', 'utf8')
    await writeFile(path.join(projectDir, 'A', 'x.txt'), 'XXX', 'utf8')
    await writeFile(path.join(projectDir, 'A', 'y.txt'), 'YYY', 'utf8')

    const crossRes = (await req('file.archive', {
      projectPath: projectDir,
      paths: ['A/note.txt', 'B/note.txt'],
    })) as {
      kind: 'granted'
      archiveName: string
      entryCount: number
      bytes: { $stream: number }
    }
    expect(crossRes.kind).toBe('granted')
    expect(crossRes.entryCount).toBe(2)
    const crossZip = await JSZip.loadAsync(
      Buffer.from(await device.download(crossRes.bytes.$stream)),
    )
    expect(Object.keys(crossZip.files).sort()).toEqual(['A/note.txt', 'B/note.txt'])
    expect(await crossZip.file('A/note.txt')?.async('string')).toBe('AAA')
    expect(await crossZip.file('B/note.txt')?.async('string')).toBe('BBB')

    // Same-folder multi-select keeps clean basenames.
    const sameRes = (await req('file.archive', {
      projectPath: projectDir,
      paths: ['A/x.txt', 'A/y.txt'],
    })) as {
      kind: 'granted'
      entryCount: number
      bytes: { $stream: number }
    }
    expect(sameRes.kind).toBe('granted')
    expect(sameRes.entryCount).toBe(2)
    const sameZip = await JSZip.loadAsync(Buffer.from(await device.download(sameRes.bytes.$stream)))
    expect(Object.keys(sameZip.files).sort()).toEqual(['x.txt', 'y.txt'])
    expect(await sameZip.file('x.txt')?.async('string')).toBe('XXX')
    expect(await sameZip.file('y.txt')?.async('string')).toBe('YYY')

    // 2. Depth 64 succeeds; depth 65 rejects explicitly and releases fileReads slot.
    const deep = path.join(projectDir, 'deep')
    await mkdir(deep)
    await writeFile(path.join(deep, 'top.txt'), 'top', 'utf8')
    let cur = deep
    let d63 = deep
    for (let level = 1; level <= 64; level++) {
      cur = path.join(cur, 'd')
      await mkdir(cur)
      if (level === 63) d63 = cur
    }
    const d64 = cur
    await writeFile(path.join(d63, 'ok.txt'), 'ok', 'utf8')

    const okDepthRes = (await req('file.archive', {
      projectPath: projectDir,
      paths: ['deep'],
    })) as {
      kind: 'granted'
      entryCount: number
      bytes: { $stream: number }
    }
    expect(okDepthRes.kind).toBe('granted')
    expect(okDepthRes.entryCount).toBe(3)
    await device.download(okDepthRes.bytes.$stream)

    await writeFile(path.join(d64, 'lost.txt'), 'lost', 'utf8')
    await expect(
      req('file.archive', { projectPath: projectDir, paths: ['deep'] }),
    ).rejects.toMatchObject({
      code: 'invalid_params',
      message: expect.stringMatching(/depth.*64/i),
      data: {
        archivePath: `deep/${'d/'.repeat(64)}lost.txt`,
        errno: 'DEPTH_LIMIT',
      },
    })

    // Subsequent archive calls still succeed (fileReads slot was released on error).
    const afterRes = (await req('file.archive', {
      projectPath: projectDir,
      paths: ['A/note.txt'],
    })) as {
      kind: 'granted'
      entryCount: number
      bytes: { $stream: number }
    }
    expect(afterRes.kind).toBe('granted')
    expect(afterRes.entryCount).toBe(1)
    await device.download(afterRes.bytes.$stream)
  })

  it('preserves leading spaces in project-relative file.read and file.archive paths (#7228)', async () => {
    const t = await setup()
    const device = await t.connect()
    await device.first

    const req = device.port.request.bind(device.port) as (m: string, p: unknown) => Promise<unknown>
    const projectDir = await tempFolder('kettu-file-read-leading-space-')
    const outsideDir = await tempFolder('kettu-file-read-space-outside-')
    await writeFile(path.join(projectDir, ' note.txt'), 'selected', 'utf8')
    await writeFile(path.join(projectDir, 'note.txt'), 'other', 'utf8')
    await writeFile(path.join(projectDir, 'only-trimmed.txt'), 'trimmed', 'utf8')
    await writeFile(path.join(outsideDir, 'secret.txt'), 'do-not-leak', 'utf8')
    await symlink(outsideDir, path.join(projectDir, ' '))

    // file.read reads " note.txt" verbatim rather than trimming to "note.txt".
    const readSpaced = (await req('file.read', {
      projectPath: projectDir,
      path: ' note.txt',
    })) as {
      kind: 'granted'
      name: string
      bytes: { $stream: number }
    }
    expect(readSpaced.kind).toBe('granted')
    expect(readSpaced.name).toBe(' note.txt')
    expect(Buffer.from(await device.download(readSpaced.bytes.$stream)).toString('utf8')).toBe(
      'selected',
    )

    // Missing leading-space file returns not_found instead of falling back to the trimmed name.
    expect(
      await req('file.read', {
        projectPath: projectDir,
        path: ' only-trimmed.txt',
      }),
    ).toEqual({ kind: 'not_found' })

    // file.archive also archives " note.txt" verbatim.
    const archiveSpaced = (await req('file.archive', {
      projectPath: projectDir,
      paths: [' note.txt'],
    })) as {
      kind: 'granted'
      entryCount: number
      bytes: { $stream: number }
    }
    expect(archiveSpaced.kind).toBe('granted')
    expect(archiveSpaced.entryCount).toBe(1)
    const zip = await JSZip.loadAsync(
      Buffer.from(await device.download(archiveSpaced.bytes.$stream)),
    )
    expect(Object.keys(zip.files)).toEqual([' note.txt'])
    expect(await zip.file(' note.txt')?.async('string')).toBe('selected')

    // Leading-space path starting with " /" is still project-scoped and rejects symlink escapes.
    await expect(
      req('file.read', {
        projectPath: projectDir,
        path: ' /secret.txt',
      }),
    ).rejects.toThrow(/escapes/i)
  })
})

describe('structured-diff hello negotiation', () => {
  it('forwards structuredDiff to openAgentPort only when hello advertises structured-diff', async () => {
    const t = await setup()
    const legacy = await t.connect(undefined, { features: ['image-refs'] })
    await legacy.first
    expect(t.agentPorts[0]!.device.structuredDiff).toBeUndefined()
    await legacy.close()

    const modern = await t.connect(undefined, { features: ['image-refs', 'structured-diff'] })
    await modern.first
    expect(t.agentPorts[1]!.device.structuredDiff).toBe(true)
    await modern.close()
  })
})

describe('patch-image-refs hello negotiation', () => {
  it('forwards patchImageRefs to openAgentPort only when hello advertises patch-image-refs', async () => {
    const t = await setup()
    const legacy = await t.connect(undefined, { features: ['image-refs'] })
    const legacyWelcome = (await legacy.first) as { features?: string[] }
    expect(legacyWelcome.features).toContain('patch-image-refs')
    expect(t.agentPorts[0]!.device.patchImageRefs).toBeUndefined()
    await legacy.close()

    const modern = await t.connect(undefined, { features: ['image-refs', 'patch-image-refs'] })
    await modern.first
    expect(t.agentPorts[1]!.device.patchImageRefs).toBe(true)
    expect(t.agentPorts[1]!.device.commandRefs).toBeUndefined()
    await modern.close()

    const commands = await t.connect(undefined, { features: ['command-refs'] })
    await commands.first
    expect(t.agentPorts[2]!.device.commandRefs).toBe(true)
    expect(t.agentPorts[2]!.device.patchImageRefs).toBeUndefined()
    await commands.close()
  })
})

describe('plugin-agents hello negotiation', () => {
  it('forwards pluginAgents to openAgentPort only when hello advertises plugin-agents', async () => {
    const t = await setup()
    const older = await t.connect(undefined, { features: ['image-refs', 'plugin-pages'] })
    await older.first
    expect(t.agentPorts[0]!.device.pluginAgents).toBeUndefined()
    await older.close()

    const current = await t.connect(undefined, { features: ['plugin-agents'] })
    await current.first
    expect(t.agentPorts[1]!.device.pluginAgents).toBe(true)
    await current.close()
  })
})

describe('device-list-watch negotiation and watch lifecycle', () => {
  it('forwards deviceListWatch to openDevicePort only when hello advertises device-list-watch', async () => {
    const t = await setup({ withDevices: true })

    const legacy = await t.connect(undefined, { features: ['image-refs'] })
    await legacy.first
    await (legacy.port.request as (m: string, p: unknown) => Promise<unknown>)('devices.list', {})
    expect(t.devicePorts).toHaveLength(1)
    expect(t.devicePorts[0]!.device.deviceListWatch).toBeUndefined()
    await legacy.close()

    const modern = await t.connect(undefined, { features: ['image-refs', 'device-list-watch'] })
    await modern.first
    await (modern.port.request as (m: string, p: unknown) => Promise<unknown>)('devices.list', {})
    expect(t.devicePorts).toHaveLength(2)
    expect(t.devicePorts[1]!.device.deviceListWatch).toBe(true)
    await modern.close()
  })

  it('suspends device list watching on background pace or disconnect and restores on resume', async () => {
    const t = await setup({ withDevices: true, resumeMs: 5_000 })
    const protocol = { min: 2, max: PROTOCOL_VERSION }
    const client = await t.connect(undefined, { protocol, features: ['device-list-watch'] })
    const welcome = (await client.first) as { resume?: string }
    const req = (m: string, p: unknown): Promise<unknown> =>
      (client.port.request as (m: string, p: unknown) => Promise<unknown>)(m, p)

    // Unwatching before any device request succeeds without opening a device port.
    await expect(req('devices.unwatchList', {})).resolves.toBeNull()
    expect(t.devicePorts).toHaveLength(0)

    // Starting watch opens the device port and forwards devices.watchList.
    await expect(req('devices.watchList', {})).resolves.toBeNull()
    expect(t.devicePorts).toHaveLength(1)
    const port = t.devicePorts[0]!
    expect(port.received.map((item) => item.method)).toEqual(['devices.watchList'])

    // Background pace sends an internal unwatchList; foreground restores watchList.
    await client.send({ type: 'pace', ms: BACKGROUND_PACE_MS })
    await expect
      .poll(() => port.received.map((item) => item.method))
      .toEqual(['devices.watchList', 'devices.unwatchList'])
    await client.send({ type: 'pace', ms: 0 })
    await expect
      .poll(() => port.received.map((item) => item.method))
      .toEqual(['devices.watchList', 'devices.unwatchList', 'devices.watchList'])

    // Dropping the transport (resumable away state) immediately unwatches; resuming restores it.
    client.close()
    await expect
      .poll(() => port.received.map((item) => item.method))
      .toEqual([
        'devices.watchList',
        'devices.unwatchList',
        'devices.watchList',
        'devices.unwatchList',
      ])
    expect(port.closed).toBe(false)

    const resumed = await t.connect(undefined, {
      protocol,
      features: ['device-list-watch'],
      resume: { token: welcome.resume!, received: client.received() },
    })
    await resumed.first
    await expect
      .poll(() => port.received.map((item) => item.method))
      .toEqual([
        'devices.watchList',
        'devices.unwatchList',
        'devices.watchList',
        'devices.unwatchList',
        'devices.watchList',
      ])

    // Explicit unwatch stops watching, and ending the server session closes the device port.
    await (resumed.port.request as (m: string, p: unknown) => Promise<unknown>)(
      'devices.unwatchList',
      {},
    )
    expect(port.received.at(-1)?.method).toBe('devices.unwatchList')
    await t.server.stop('stopping')
    await expect.poll(() => port.closed).toBe(true)
  })

  it('omits personal-agent-v1 and uniformly refuses v1 RPCs and parameters when disabled while preserving legacy Bot flows', async () => {
    const t = await setup({ withAgent: true, personalAgentV1: false })
    await t.agent.host.projects.add(t.agent.project)

    // Neither a legacy client nor a newer client receives personal-agent-v1 while disabled.
    const legacy = await t.connect(undefined, { features: [] })
    const legacyWelcome = (await legacy.first) as { features?: string[] }
    expect(legacyWelcome.features).not.toContain(PERSONAL_AGENT_V1_FEATURE)

    // Legacy Bot workflows succeed without requiring clients to echo any capability bit.
    const listBefore = await legacy.port.request('bots.list', undefined)
    expect('personalBotId' in listBefore).toBe(false)
    expect('routingMode' in listBefore).toBe(false)
    const worker = await legacy.port.request('bots.create', {
      name: 'Remote Worker',
      handle: 'remote-worker',
      agentId: 'fake-agent',
      grants: [{ kind: 'project', hostId: null, path: t.agent.project, level: 'commands' }],
    })
    const target = await legacy.port.request('bots.create', {
      name: 'Remote Target',
      handle: 'remote-target',
      agentId: 'fake-agent',
    })
    const running = await legacy.port.request('bots.dispatch', {
      botId: worker.id,
      targetHostId: null,
      projectPath: t.agent.project,
      title: 'Remote Active Job',
      // It runs on without a word: a device of version 1 is sent everything in one line, where an
      // endless reply keeps getting longer ahead of each answer.
      prompt: '/error --silent --hold 60000',
    })
    expect(running.status).toBe('running')

    const expectMinimalDisabled = async (call: Promise<unknown>): Promise<void> => {
      let caught: unknown
      try {
        await call
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({
        code: 'unsupported',
        message: PERSONAL_AGENT_V1_DISABLED_MESSAGE,
      })
      expect((caught as { data?: unknown }).data).toBeUndefined()
    }

    const rawRequest = legacy.port.request.bind(legacy.port) as (
      method: string,
      params: unknown,
    ) => Promise<unknown>
    await expectMinimalDisabled(
      legacy.port.request('bots.setPersonal', { botId: worker.id, routingMode: 'auto' }),
    )
    await expectMinimalDisabled(
      legacy.port.request('bots.reassign', {
        requestId: running.id,
        target: { kind: 'bot', botId: target.id },
      }),
    )
    await expectMinimalDisabled(
      legacy.port.request('bots.reassign', {
        requestId: 'req-missing',
        target: { kind: 'bot', botId: 'bot-aabbcc112233' },
      }),
    )
    await expectMinimalDisabled(rawRequest('bots.reassign', { bad: true }))
    await expectMinimalDisabled(
      legacy.port.request('bots.create', {
        name: 'Routed Remote',
        handle: 'routed-remote',
        agentId: 'fake-agent',
        routing: { specialties: ['ops'] },
      }),
    )
    await expectMinimalDisabled(
      legacy.port.request('bots.update', {
        botId: worker.id,
        changes: { routing: null },
      }),
    )
    await expectMinimalDisabled(
      legacy.port.request('artifacts.read', {
        id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        hostId: 'host-mac',
      }),
    )

    // Original running Bot request remains completely intact.
    const listAfter = await legacy.port.request('bots.list', undefined)
    const stillRunning = listAfter.requests.find((item) => item.id === running.id)
    expect(stillRunning?.status).toBe('running')
    expect(stillRunning?.reassignedTo).toBeUndefined()
    expect(listAfter.requests).toHaveLength(1)

    await legacy.close()
    await t.server.stop('stopping')
  })

  it('advertises personal-agent-v1 in welcome.features when enabled without breaking older clients', async () => {
    const t = await setup({ withAgent: true, personalAgentV1: true })
    const legacy = await t.connect(undefined, { features: [] })
    const welcome = (await legacy.first) as { features?: string[] }
    expect(welcome.features).toContain(PERSONAL_AGENT_V1_FEATURE)
    expect(welcome.features).toContain('personal-agent-v1')
    const listed = await legacy.port.request('bots.list', undefined)
    expect(listed.personalBotId).toBeNull()
    expect(listed.routingMode).toBe('auto')
    await legacy.close()
    await t.server.stop('stopping')
  })
})
