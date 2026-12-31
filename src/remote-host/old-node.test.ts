// End-to-end compatibility test against real 0.2.2 yuyu-relay node binaries over loopback TLS.
//
// Real components exercised:
// - Two real yuyu-relay node processes (nodes A and B) listening on 127.0.0.1 ephemeral ports.
// - The in-memory fakeapi/serve account service binary (built from services/relay).
// - Real relay network layer (openRelaySocket, relayRequest, readRelayInfo) with TLS pin checks.
// - Real RemoteRegions, RelayHost, RemoteServer, DataLaneRouter, HostFileTransferService,
//   HostClient, FileDownload, and FileUpload.
//
// Stubs used only where external infrastructure is out of scope:
// - A tiny local HTTP stub acts as the main relay for GET /v1 and GET /v1/regions (serving a
//   signed region list that names nodes A and B with their real pins). It accepts no WebSockets,
//   so every control, session, and file-transfer frame passes through real nodes A and B.
// - In-memory PortChannels stand in for the host agent port and client main port to echo requests
//   and record events without spawning an external coding agent.
// - Direct TCP connect always rejects so every control and data-lane connection uses the relay.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { constants as fsConstants, rmSync, type Stats } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import type { HostConnection } from '@shared/remote/hosts'
import { generateKeyPair } from '@shared/remote/noise'
import {
  RELAY_CLOSE,
  encodeRelayBytes,
  importRelayKey,
  newRelaySeed,
  parseRelayInfo,
  relayHostId,
  type HostRelay,
  type NodeTokens,
} from '@shared/remote/relay'
import { dialRelay } from '@shared/remote/relay-device'
import { RelayHost } from '@shared/remote/relay-host'
import { REGION_LIST_CONTEXT, type SignedRegionList } from '@shared/remote/relay-regions'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import { DEFAULT_INBOX_MIN_FREE_BYTES } from '@shared/settings'
import { ActivityLog } from './activity'
import { HostClient } from './client'
import { DataLaneRouter, type ClientDataLane } from './data-lane'
import { DeviceStore } from './devices'
import { DiscoveryRequests } from './discovery'
import { FileDownload, FileUpload, HostFileTransferService } from './file-transfer'
import { HostStore } from './hosts'
import { installNodeRemoteRuntime } from './node-channel'
import { PairingCodes } from './pairing'
import { jsonOf, openRelaySocket, readRelayInfo, relayRequest } from './relay-net'
import { RemoteRegions } from './relay-regions'
import { RemoteServer, type ServerRegions } from './server'
import { memoryPorts } from './testing/memory'

const execFileAsync = promisify(execFile)

const RELAY_BIN = process.env.YUYU_OLD_RELAY_BIN
const EXPECTED_BIN_SHA256 = process.env.YUYU_OLD_RELAY_SHA256?.trim().toLowerCase() ?? ''

const ACCOUNT = 'acct-old-node'
const HOST_FAMILY = 'fam-host'
const DEVICE1_FAMILY = 'fam-device-1'
const DEVICE2_FAMILY = 'fam-device-2'
const REGION_A = 's-1a2b3c4d'
const REGION_B = 's-2b3c4d5e'
const REGION_KEY_ID = 'test1'
const FILE_SIZE_BYTES = 4 * 1024 * 1024
const LARGE_PAYLOAD_BYTES = 128 * 1024

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const sha256Hex = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

interface FakeNodeInfo {
  status: string
  beats: number
  port: number
  pin: string
  version: string
  updater: unknown
}

interface ManagedChild {
  name: string
  proc: ChildProcess
  logs: string[]
}

interface RecordedRequest {
  id: number
  method: string
  params: Record<string, unknown>
}

interface RecordedResponse {
  id: number
  result: Record<string, unknown>
}

interface RecordedEvent {
  type: string
  [key: string]: unknown
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as net.AddressInfo
      const port = addr.port
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

class FatalWaitError extends Error {}

async function waitFor<T>(
  what: string,
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs: number,
  intervalMs = 100,
  describeState?: () => string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      if (error instanceof FatalWaitError) throw error
      lastError = error
    }
    await sleep(intervalMs)
  }
  const extra = describeState ? `\nState: ${describeState()}` : ''
  const errDetail = lastError ? `\nLast error: ${String(lastError)}` : ''
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}${extra}${errDetail}`)
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  const text = await response.text()
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}: ${text}`)
  return text
}

async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T
}

function tokenExpiryMs(token: string): number {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error(`Malformed relay token: ${token}`)
  const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as { e?: number }
  if (typeof claims.e !== 'number') throw new Error(`Relay token missing expiry: ${token}`)
  return claims.e
}

async function fetchRelayJson(
  url: string,
  token?: string,
  pin?: string,
): Promise<{ status: number; body: unknown }> {
  const response = await relayRequest(url, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(pin ? { pin } : {}),
    timeoutMs: 8_000,
  })
  return { status: response.status, body: jsonOf(response.text) }
}

async function verifyRelayBinary(binPath: string): Promise<void> {
  let info: Stats
  try {
    info = await stat(binPath)
  } catch (error) {
    throw new Error(
      `YUYU_OLD_RELAY_BIN does not exist at ${binPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (!info.isFile()) {
    throw new Error(`YUYU_OLD_RELAY_BIN is not a regular file: ${binPath}`)
  }
  try {
    await access(binPath, fsConstants.X_OK)
  } catch {
    throw new Error(`YUYU_OLD_RELAY_BIN is not executable: ${binPath}`)
  }

  let expectedSha = EXPECTED_BIN_SHA256
  if (!expectedSha) {
    const sidecarPath = `${binPath}.sha256`
    try {
      const sidecar = await readFile(sidecarPath, 'utf8')
      expectedSha = (sidecar.trim().split(/\s+/)[0] ?? '').toLowerCase()
      if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
        throw new Error(`Invalid SHA-256 sidecar file ${sidecarPath}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    }
  }
  if (expectedSha) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
      throw new Error(`Invalid YUYU_OLD_RELAY_SHA256 value: ${expectedSha}`)
    }
    const actualSha = sha256Hex(await readFile(binPath))
    if (actualSha !== expectedSha) {
      throw new Error(`SHA-256 mismatch for ${binPath}: got ${actualSha}, expected ${expectedSha}`)
    }
  }
}

describe.skipIf(!RELAY_BIN)('old 0.2.2 relay node compatibility', () => {
  const children: ManagedChild[] = []
  let workDir = ''
  let apiOrigin = ''
  let mainOrigin = ''
  let mainServer: http.Server | null = null
  let portA = 0
  let portB = 0
  let urlA = ''
  let urlB = ''
  let pinA = ''
  let pinB = ''

  let regionPrivateKey!: KeyObject
  let regionKeysMap: Record<string, string> = {}
  let currentSignedRegions: SignedRegionList | null = null
  let regionSerial = 1

  let hostKey!: Awaited<ReturnType<typeof generateKeyPair>>
  let device1Key!: Awaited<ReturnType<typeof generateKeyPair>>
  let device2Key!: Awaited<ReturnType<typeof generateKeyPair>>
  let relayKey!: Awaited<ReturnType<typeof importRelayKey>>
  let relayId = ''
  let hostRelay!: HostRelay

  let hostTokens!: { kr1: string; nodes: NodeTokens }
  let device1Tokens!: { kr1: string; nodes: NodeTokens }
  let device2Tokens!: { kr1: string; nodes: NodeTokens }

  let hostRegions: RemoteRegions | null = null
  let deviceRegions1: RemoteRegions | null = null
  let deviceRegions2: RemoteRegions | null = null
  let relayHost: RelayHost | null = null
  let server: RemoteServer | null = null
  let fileTransfer: HostFileTransferService | null = null
  let client1: HostClient | null = null
  let client2: HostClient | null = null
  let knownHostId1 = ''
  let knownHostId2 = ''

  let remoteFilesDir = ''
  let localFilesDir = ''
  let inboxDir = ''

  const hostDrainedRegions: string[] = []
  const agentOpenCounts = new Map<string, number>()
  const hostAgentPorts = new Map<string, PortChannel>()
  const hostRequestsByDevice = new Map<string, RecordedRequest[]>()

  let mainPort1: PortChannel | null = null
  const device1Responses: RecordedResponse[] = []
  const device1Events: RecordedEvent[] = []
  let nextRequestId1 = 1

  let mainPort2: PortChannel | null = null
  const device2Responses: RecordedResponse[] = []
  const device2Events: RecordedEvent[] = []
  let nextRequestId2 = 1

  let cleanedUp = false

  function signRegionList(
    regions: { id: string; name: string; url: string; pin: string; penaltyMs: number }[],
    serial: number,
  ): SignedRegionList {
    const body = {
      v: 1,
      serial,
      issuedAt: Date.now(),
      place: { country: 'US', asn: 64512 },
      regions: regions.map((entry) => ({
        id: entry.id,
        name: entry.name,
        country: 'US',
        url: entry.url,
        pin: entry.pin,
        state: 'active',
        group: 'community',
        penaltyMs: entry.penaltyMs,
      })),
      stun: [],
    }
    const payload = encodeRelayBytes(Buffer.from(JSON.stringify(body), 'utf8'))
    const sig = sign(
      null,
      Buffer.from(`${REGION_LIST_CONTEXT}${payload}`, 'utf8'),
      regionPrivateKey,
    )
    return {
      key: REGION_KEY_ID,
      payload,
      signature: encodeRelayBytes(sig),
    }
  }

  function spawnManaged(
    name: string,
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
  ): ManagedChild {
    const proc = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const entry: ManagedChild = { name, proc, logs: [] }
    const append = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean)
      for (const line of lines) {
        entry.logs.push(line)
        if (entry.logs.length > 80) entry.logs.shift()
      }
    }
    proc.stdout?.on('data', append)
    proc.stderr?.on('data', append)
    children.push(entry)
    return entry
  }

  function formatChildDiagnostics(): string {
    return children
      .map(
        (child) =>
          `${child.name} (pid=${child.proc.pid ?? 'none'}, exit=${child.proc.exitCode}, sig=${child.proc.signalCode}): ${child.logs.slice(-6).join(' | ')}`,
      )
      .join('\n')
  }

  function killChildrenSync(): void {
    for (const { proc } of children) {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // Already exited.
        }
      }
    }
    if (workDir) {
      try {
        rmSync(workDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup on abnormal exit.
      }
    }
  }

  const onSignal = (): void => {
    killChildrenSync()
  }

  async function stopAllChildren(): Promise<void> {
    await Promise.all(
      children.map(async ({ proc }) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return
        const exited = new Promise<void>((resolve) => {
          proc.once('exit', () => resolve())
        })
        try {
          proc.kill('SIGTERM')
        } catch {
          return
        }
        await Promise.race([exited, sleep(2_000)])
        if (proc.exitCode === null && proc.signalCode === null) {
          try {
            proc.kill('SIGKILL')
          } catch {
            // Already exited.
          }
          await Promise.race([exited, sleep(1_000)])
        }
      }),
    )
  }

  async function cleanup(): Promise<void> {
    if (cleanedUp) return
    cleanedUp = true
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    process.off('exit', onSignal)

    await Promise.allSettled([
      client2?.stop(),
      client1?.stop(),
      Promise.resolve(relayHost?.stop()),
      server?.stop('stopping'),
      fileTransfer?.close(),
      deviceRegions2?.stop(),
      deviceRegions1?.stop(),
      hostRegions?.stop(),
    ])
    if (mainServer) {
      await new Promise<void>((resolve) => mainServer!.close(() => resolve()))
      mainServer = null
    }
    await stopAllChildren()
    if (workDir) {
      rmSync(workDir, { recursive: true, force: true })
    }
  }

  async function mintFamilyTokens(family: string): Promise<{ kr1: string; nodes: NodeTokens }> {
    const [kr1, tokA, tokB] = await Promise.all([
      fetchText(`${apiOrigin}/control/token?account=${ACCOUNT}&family=${family}`),
      fetchText(`${apiOrigin}/control/token?node=a&account=${ACCOUNT}&family=${family}`),
      fetchText(`${apiOrigin}/control/token?node=b&account=${ACCOUNT}&family=${family}`),
    ])
    return {
      kr1: kr1.trim(),
      nodes: {
        [REGION_A]: { token: tokA.trim(), expiresAt: tokenExpiryMs(tokA.trim()) },
        [REGION_B]: { token: tokB.trim(), expiresAt: tokenExpiryMs(tokB.trim()) },
      },
    }
  }

  function clientConnection(client: HostClient, hostId: string): HostConnection {
    return client.list().find((known) => known.id === hostId)!.connection
  }

  async function sendEchoRequest(
    port: PortChannel,
    responses: RecordedResponse[],
    id: number,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<RecordedResponse> {
    port.send({ type: 'request', id, method: 'old-node.echo', params })
    return waitFor(
      `response for request id=${id}`,
      () => responses.find((entry) => entry.id === id),
      timeoutMs,
      20,
      () => `responses received=${responses.length}`,
    )
  }

  beforeAll(async () => {
    installNodeRemoteRuntime()
    await verifyRelayBinary(RELAY_BIN!)

    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    process.once('exit', onSignal)

    workDir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-old-node-'))
    const [siteDir, nodeADir, nodeBDir, hostDir, device1Dir, device2Dir] = [
      'site',
      'node-a',
      'node-b',
      'host',
      'device-1',
      'device-2',
    ].map((name) => path.join(workDir, name)) as [string, string, string, string, string, string]
    remoteFilesDir = path.join(workDir, 'remote-files')
    localFilesDir = path.join(workDir, 'local-files')
    inboxDir = path.join(workDir, 'inbox')
    await Promise.all(
      [
        siteDir,
        nodeADir,
        nodeBDir,
        hostDir,
        device1Dir,
        device2Dir,
        remoteFilesDir,
        localFilesDir,
        inboxDir,
      ].map((dir) => mkdir(dir, { recursive: true })),
    )
    await chmod(nodeADir, 0o700)
    await chmod(nodeBDir, 0o700)

    const serveBin = path.join(workDir, 'fakeapi-serve')
    await execFileAsync('go', ['build', '-o', serveBin, './internal/node/fakeapi/serve'], {
      cwd: path.resolve('services/relay'),
    })

    const [apiPort, mainPort, allocatedA, allocatedB] = await Promise.all([
      freePort(),
      freePort(),
      freePort(),
      freePort(),
    ])
    portA = allocatedA
    portB = allocatedB
    apiOrigin = `http://127.0.0.1:${apiPort}`
    mainOrigin = `http://127.0.0.1:${mainPort}`
    urlA = `https://127.0.0.1:${portA}`
    urlB = `https://127.0.0.1:${portB}`

    const serveChild = spawnManaged(
      'fakeapi-serve',
      serveBin,
      ['-nodes', '2', `127.0.0.1:${apiPort}`, siteDir],
      {
        ...process.env,
      },
    )
    await waitFor(
      'fakeapi/serve to listen',
      async () => {
        if (serveChild.proc.exitCode !== null) {
          throw new FatalWaitError(
            `fakeapi/serve exited early with ${serveChild.proc.exitCode}\n${formatChildDiagnostics()}`,
          )
        }
        const res = await fetch(`${apiOrigin}/control/nodes`).catch(() => null)
        return res?.ok ? true : false
      },
      15_000,
      100,
      formatChildDiagnostics,
    )

    const [codeA, codeB] = await Promise.all([
      fetchText(`${apiOrigin}/control/code?node=a`),
      fetchText(`${apiOrigin}/control/code?node=b`),
    ])
    await writeFile(path.join(nodeADir, 'join-code'), `${codeA.trim()}\n`, { mode: 0o600 })
    await writeFile(path.join(nodeBDir, 'join-code'), `${codeB.trim()}\n`, { mode: 0o600 })

    const nodeAChild = spawnManaged('node-a', RELAY_BIN!, [], {
      ...process.env,
      KETTU_RELAY_NODE: apiOrigin,
      KETTU_RELAY_LISTEN: `127.0.0.1:${portA}`,
      KETTU_RELAY_DATA: nodeADir,
    })
    const nodeBChild = spawnManaged('node-b', RELAY_BIN!, [], {
      ...process.env,
      KETTU_RELAY_NODE: apiOrigin,
      KETTU_RELAY_LISTEN: `127.0.0.1:${portB}`,
      KETTU_RELAY_DATA: nodeBDir,
    })

    const readyNodes = await waitFor(
      'nodes A and B to join fakeapi and complete first heartbeat',
      async () => {
        if (nodeAChild.proc.exitCode !== null) {
          throw new FatalWaitError(
            `node A exited early with ${nodeAChild.proc.exitCode}\n${formatChildDiagnostics()}`,
          )
        }
        if (nodeBChild.proc.exitCode !== null) {
          throw new FatalWaitError(
            `node B exited early with ${nodeBChild.proc.exitCode}\n${formatChildDiagnostics()}`,
          )
        }
        const [a, b] = await Promise.all([
          fetchJson<FakeNodeInfo>(`${apiOrigin}/control/node?node=a`),
          fetchJson<FakeNodeInfo>(`${apiOrigin}/control/node?node=b`),
        ])
        if (
          a.status === 'online' &&
          a.beats >= 1 &&
          a.pin &&
          b.status === 'online' &&
          b.beats >= 1 &&
          b.pin
        ) {
          return { a, b }
        }
        return null
      },
      30_000,
      150,
      formatChildDiagnostics,
    )
    pinA = readyNodes.a.pin
    pinB = readyNodes.b.pin
    expect(readyNodes.a.port).toBe(portA)
    expect(readyNodes.b.port).toBe(portB)

    // Verify both real nodes serve GET /v1 over TLS with their pinned certificates.
    const [infoA, infoB] = await Promise.all([
      readRelayInfo(`${urlA}/v1`, pinA),
      readRelayInfo(`${urlB}/v1`, pinB),
    ])
    expect(parseRelayInfo(infoA)?.features).toEqual(
      expect.arrayContaining(['relay-tokens', 'drain']),
    )
    expect(parseRelayInfo(infoB)?.features).toEqual(
      expect.arrayContaining(['relay-tokens', 'drain']),
    )

    // Prepare signed region list naming nodes A (preferred, penaltyMs=0) and B (backup, penaltyMs=500).
    const generated = generateKeyPairSync('ed25519')
    regionPrivateKey = generated.privateKey
    const spki = generated.publicKey.export({ type: 'spki', format: 'der' })
    const rawPub = spki.subarray(spki.length - 32)
    regionKeysMap = { [REGION_KEY_ID]: encodeRelayBytes(rawPub) }
    currentSignedRegions = signRegionList(
      [
        { id: REGION_A, name: 'Node A', url: urlA, pin: pinA, penaltyMs: 0 },
        { id: REGION_B, name: 'Node B', url: urlB, pin: pinB, penaltyMs: 500 },
      ],
      regionSerial,
    )

    // Minimal main-relay HTTP stub: serves GET /v1 and GET /v1/regions only; rejects all WebSockets.
    mainServer = http.createServer((req, res) => {
      if (req.url === '/v1') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            relay: 'yuyu',
            protocol: 1,
            regions: [],
            features: ['relay-tokens', 'regions', 'drain'],
          }),
        )
        return
      }
      if (req.url === '/v1/regions') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(currentSignedRegions))
        return
      }
      if (req.url === '/v1/ping') {
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(503)
      res.end()
    })
    await new Promise<void>((resolve, reject) => {
      mainServer!.once('error', reject)
      mainServer!.listen(mainPort, '127.0.0.1', () => resolve())
    })

    // Generate host and device identities and mint family-scoped tokens.
    ;[hostKey, device1Key, device2Key, relayKey] = await Promise.all([
      generateKeyPair(),
      generateKeyPair(),
      generateKeyPair(),
      importRelayKey(await newRelaySeed()),
    ])
    relayId = await relayHostId(relayKey.publicKey)
    ;[hostTokens, device1Tokens, device2Tokens] = await Promise.all([
      mintFamilyTokens(HOST_FAMILY),
      mintFamilyTokens(DEVICE1_FAMILY),
      mintFamilyTokens(DEVICE2_FAMILY),
    ])

    hostRelay = {
      id: relayId,
      urls: [mainOrigin],
      groups: ['community'],
      policy: { mode: 'auto', order: ['community'] },
    }

    const devices = await DeviceStore.load(hostDir, () => {})
    await devices.add({
      publicKey: base64(device1Key.publicKey),
      name: 'Device 1',
      kind: 'desktop',
      platform: 'darwin',
      model: 'Test',
    })
    await devices.add({
      publicKey: base64(device2Key.publicKey),
      name: 'Device 2',
      kind: 'desktop',
      platform: 'darwin',
      model: 'Test',
    })

    const dataLaneRouter = new DataLaneRouter()
    fileTransfer = new HostFileTransferService({
      getInboxConfig: () => ({
        dir: inboxDir,
        requireConfirm: false,
        minFreeBytes: DEFAULT_INBOX_MIN_FREE_BYTES,
      }),
      log: () => {},
    })
    fileTransfer.register(dataLaneRouter)

    hostRegions = await RemoteRegions.load({
      userDataPath: hostDir,
      main: mainOrigin,
      app: 'desktop',
      keys: regionKeysMap,
      device: false,
      accessToken: () => hostTokens.kr1,
      relayToken: () => hostTokens.kr1,
      nodeTokens: () => hostTokens.nodes,
      relayOn: () => true,
      plan: (regions) => {
        relayHost?.setPlan(regions ? regions.filter((entry) => entry.url !== mainOrigin) : [])
      },
      hostChanged: () => server?.regionsChanged(),
      timesChanged: () => {},
      log: () => {},
    })

    const serverRegions: ServerRegions = {
      offered: () => hostRegions!.offered,
      message: () => hostRegions!.regionsMessage(relayHost?.legs() ?? []),
      preferred: (devId, value) => hostRegions!.preferred(devId, value),
      seen: (devId) => hostRegions!.seen(devId),
    }

    server = new RemoteServer({
      staticKey: hostKey,
      devices,
      activity: await ActivityLog.load(hostDir, () => {}),
      pairing: new PairingCodes({
        hostKey: hostKey.publicKey,
        addresses: () => [],
        send: () => {},
      }),
      discovery: new DiscoveryRequests({ send: () => {} }),
      host: { name: 'OldNodeHost', platform: process.platform, version: '0.0.0-test' },
      uploads: path.join(hostDir, 'uploads'),
      openAgentPort: async (device) => {
        agentOpenCounts.set(device.name, (agentOpenCounts.get(device.name) ?? 0) + 1)
        const [serverSide, hostSide] = memoryPorts()
        hostAgentPorts.set(device.name, hostSide)
        const received: RecordedRequest[] = []
        hostRequestsByDevice.set(device.name, received)
        hostSide.onMessage((raw) => {
          const msg = raw as { type?: unknown; id?: unknown; method?: unknown; params?: unknown }
          if (
            msg.type === 'request' &&
            typeof msg.id === 'number' &&
            typeof msg.method === 'string'
          ) {
            const params = (msg.params ?? {}) as Record<string, unknown>
            received.push({ id: msg.id, method: msg.method, params })
            if (msg.method === 'old-node.echo') {
              hostSide.send({ type: 'response', id: msg.id, result: { echoed: params } })
            }
          }
        })
        return serverSide
      },
      dataLaneRouter,
      relay: () => hostRelay,
      account: () => ACCOUNT,
      regions: serverRegions,
      changed: () => {},
      log: () => {},
    })

    relayHost = new RelayHost({
      main: mainOrigin,
      id: relayId,
      key: relayKey,
      noMain: true,
      openSocket: openRelaySocket,
      fetchInfo: readRelayInfo,
      tokenFor: (region) => hostRegions!.tokenFor(region.url),
      accepted: (socket, origin) =>
        void webSocketTransport(socket, true).then((transport) =>
          server!.accept(transport, 'community-relay', { relay: origin }),
        ),
      changed: () => {},
      drained: (region) => {
        hostDrainedRegions.push(region.id)
        hostRegions!.hostDrained()
      },
      legsChanged: () => server!.regionsChanged(),
      log: () => {},
    })

    deviceRegions1 = await RemoteRegions.load({
      userDataPath: device1Dir,
      main: mainOrigin,
      app: 'desktop',
      keys: regionKeysMap,
      device: true,
      accessToken: () => device1Tokens.kr1,
      relayToken: () => device1Tokens.kr1,
      nodeTokens: () => device1Tokens.nodes,
      relayOn: () => true,
      plan: () => {},
      hostChanged: () => {},
      timesChanged: (prefer) => client1?.regionsChanged(prefer),
      log: () => {},
    })

    const hosts1 = await HostStore.load(device1Dir, () => {})
    const known1 = (await hosts1.add({
      publicKey: base64(hostKey.publicKey),
      name: 'OldNodeHost',
      platform: process.platform,
      version: '0.0.0-test',
      addresses: [],
      deviceName: 'Device 1',
      relay: hostRelay,
      account: ACCOUNT,
    }))!
    knownHostId1 = known1.id

    client1 = new HostClient({
      key: device1Key,
      hosts: hosts1,
      client: { kind: 'desktop', version: '1.0.0-test', platform: process.platform },
      name: () => 'Device 1',
      account: () => ACCOUNT,
      openMainPort: async () => {
        const [clientSide, testSide] = memoryPorts()
        mainPort1 = testSide
        testSide.onMessage((raw) => {
          const msg = raw as { type?: unknown; id?: unknown; result?: unknown; event?: unknown }
          if (msg.type === 'response' && typeof msg.id === 'number') {
            device1Responses.push({
              id: msg.id,
              result: (msg.result ?? {}) as Record<string, unknown>,
            })
          } else if (msg.type === 'event' && msg.event && typeof msg.event === 'object') {
            device1Events.push(msg.event as RecordedEvent)
          }
        })
        return clientSide
      },
      changed: () => {},
      pairing: () => {},
      log: () => {},
      connect: async () => {
        throw new Error('Direct connections are disabled in old-node test')
      },
      relay: {
        main: mainOrigin,
        token: () => device1Tokens.kr1,
        tokenFor: (url) => deviceRegions1!.tokenFor(url),
        openSocket: openRelaySocket,
        fetchJson: fetchRelayJson,
        regions: deviceRegions1,
      },
      timeoutMs: 15_000,
      networkCheckMs: null,
    })

    deviceRegions2 = await RemoteRegions.load({
      userDataPath: device2Dir,
      main: mainOrigin,
      app: 'desktop',
      keys: regionKeysMap,
      device: true,
      accessToken: () => device2Tokens.kr1,
      relayToken: () => device2Tokens.kr1,
      nodeTokens: () => device2Tokens.nodes,
      relayOn: () => true,
      plan: () => {},
      hostChanged: () => {},
      timesChanged: (prefer) => client2?.regionsChanged(prefer),
      log: () => {},
    })

    const hosts2 = await HostStore.load(device2Dir, () => {})
    const known2 = (await hosts2.add({
      publicKey: base64(hostKey.publicKey),
      name: 'OldNodeHost',
      platform: process.platform,
      version: '0.0.0-test',
      addresses: [],
      deviceName: 'Device 2',
      relay: hostRelay,
      account: ACCOUNT,
    }))!
    knownHostId2 = known2.id

    client2 = new HostClient({
      key: device2Key,
      hosts: hosts2,
      client: { kind: 'desktop', version: '1.0.0-test', platform: process.platform },
      name: () => 'Device 2',
      account: () => ACCOUNT,
      openMainPort: async () => {
        const [clientSide, testSide] = memoryPorts()
        mainPort2 = testSide
        testSide.onMessage((raw) => {
          const msg = raw as { type?: unknown; id?: unknown; result?: unknown; event?: unknown }
          if (msg.type === 'response' && typeof msg.id === 'number') {
            device2Responses.push({
              id: msg.id,
              result: (msg.result ?? {}) as Record<string, unknown>,
            })
          } else if (msg.type === 'event' && msg.event && typeof msg.event === 'object') {
            device2Events.push(msg.event as RecordedEvent)
          }
        })
        return clientSide
      },
      changed: () => {},
      pairing: () => {},
      log: () => {},
      connect: async () => {
        throw new Error('Direct connections are disabled in old-node test')
      },
      relay: {
        main: mainOrigin,
        token: () => device2Tokens.kr1,
        tokenFor: (url) => deviceRegions2!.tokenFor(url),
        openSocket: openRelaySocket,
        fetchJson: fetchRelayJson,
        regions: deviceRegions2,
      },
      timeoutMs: 15_000,
      networkCheckMs: null,
    })
  }, 60_000)

  afterAll(async () => {
    await cleanup()
  }, 30_000)

  it(
    'step 1: host signs in to node A and device connects through node A',
    { timeout: 30_000 },
    async () => {
      hostRegions!.update()
      relayHost!.start()
      relayHost!.setToken(hostTokens.kr1)

      await waitFor(
        'host RelayHost to sign in to nodes A and B',
        () => {
          const connectedUrls = new Set(
            relayHost!.status
              .filter((entry) => entry.connection.state === 'connected')
              .map((entry) => entry.url),
          )
          return connectedUrls.has(urlA) && connectedUrls.has(urlB)
        },
        20_000,
        100,
        () => `relayHost.status=${JSON.stringify(relayHost!.status)}\n${formatChildDiagnostics()}`,
      )

      deviceRegions1!.update()
      await waitFor(
        'device 1 RemoteRegions to load signed region list',
        () => deviceRegions1!.activeRegions().some((region) => region.url === urlA),
        10_000,
        50,
      )

      client1!.start()
      await waitFor(
        'device 1 HostClient to connect through node A',
        () => {
          const conn = clientConnection(client1!, knownHostId1)
          return conn.state === 'online' && 'relay' in conn && conn.relay === urlA
        },
        20_000,
        100,
        () =>
          `device1 connection=${JSON.stringify(clientConnection(client1!, knownHostId1))}\n${formatChildDiagnostics()}`,
      )

      await waitFor(
        'host agent port and device main port to open and receive host regions',
        () => {
          const ranked = deviceRegions1!.ranked(knownHostId1)
          return (
            mainPort1 !== null &&
            hostAgentPorts.has('Device 1') &&
            ranked !== null &&
            ranked.some((region) => region.url === urlA) &&
            ranked.some((region) => region.url === urlB)
          )
        },
        10_000,
        50,
        () =>
          `mainPort1=${mainPort1 !== null} agentPort=${hostAgentPorts.has('Device 1')} ranked=${JSON.stringify(deviceRegions1!.ranked(knownHostId1))}`,
      )

      expect(clientConnection(client1!, knownHostId1)).toMatchObject({
        state: 'online',
        relay: urlA,
      })
    },
  )

  it(
    'step 2: host and device exchange short and multi-frame messages',
    { timeout: 30_000 },
    async () => {
      expect(mainPort1).not.toBeNull()
      const agentPort = hostAgentPorts.get('Device 1')
      expect(agentPort).toBeDefined()

      // Short message: device -> host -> device.
      const shortReqId = nextRequestId1++
      const shortResp = await sendEchoRequest(
        mainPort1!,
        device1Responses,
        shortReqId,
        { kind: 'short', text: 'hello-old-node' },
        10_000,
      )
      expect(shortResp.result).toEqual({ echoed: { kind: 'short', text: 'hello-old-node' } })

      // Large incompressible message (> 64 KiB single relay frame even after deflate): device -> host -> device.
      const largeFromDevice = randomBytes(LARGE_PAYLOAD_BYTES).toString('base64')
      const largeReqId = nextRequestId1++
      const largeResp = await sendEchoRequest(
        mainPort1!,
        device1Responses,
        largeReqId,
        { kind: 'large', digest: sha256Hex(Buffer.from(largeFromDevice)), blob: largeFromDevice },
        15_000,
      )
      expect(largeResp.result).toEqual({
        echoed: {
          kind: 'large',
          digest: sha256Hex(Buffer.from(largeFromDevice)),
          blob: largeFromDevice,
        },
      })

      // Short event: host -> device.
      agentPort!.send({ type: 'event', event: { type: 'old-node.short', text: 'hi-device' } })
      const shortEvent = await waitFor(
        'short host event on device 1',
        () => device1Events.find((event) => event.type === 'old-node.short'),
        10_000,
        20,
      )
      expect(shortEvent).toEqual({ type: 'old-node.short', text: 'hi-device' })

      // Large incompressible event (> 64 KiB single relay frame): host -> device.
      const largeFromHost = randomBytes(LARGE_PAYLOAD_BYTES).toString('base64')
      const hostDigest = sha256Hex(Buffer.from(largeFromHost))
      agentPort!.send({
        type: 'event',
        event: { type: 'old-node.large', digest: hostDigest, blob: largeFromHost },
      })
      const largeEvent = await waitFor(
        'multi-frame host event on device 1',
        () => device1Events.find((event) => event.type === 'old-node.large'),
        15_000,
        20,
      )
      expect(largeEvent).toEqual({
        type: 'old-node.large',
        digest: hostDigest,
        blob: largeFromHost,
      })
    },
  )

  it(
    'step 3: transfer 4 MB files both ways through node A with matching checksums',
    { timeout: 60_000 },
    async () => {
      const open = client1!.openDataStream.bind(client1!)
      const readyRelay = (signal?: AbortSignal) =>
        client1!.readyDataRelay(knownHostId1, { kind: 'core', service: 'file-transfer' }, signal)

      // Host -> device download (4 MB).
      const downloadData = randomBytes(FILE_SIZE_BYTES)
      const expectedDownloadSha = sha256Hex(downloadData)
      const remoteSource = path.join(remoteFilesDir, 'from-host.bin')
      const localDest = path.join(localFilesDir, 'from-host.bin')
      await writeFile(remoteSource, downloadData)

      const downloadLanes: ClientDataLane[] = []
      const downloadResult = await new FileDownload(open, knownHostId1, {
        path: remoteSource,
        destPath: localDest,
      }).run({
        readyRelay,
        onLane: (lane) => downloadLanes.push(lane),
      })
      expect(downloadResult.sha256).toBe(expectedDownloadSha)
      const downloadedBytes = await readFile(localDest)
      expect(downloadedBytes.length).toBe(FILE_SIZE_BYTES)
      expect(sha256Hex(downloadedBytes)).toBe(expectedDownloadSha)
      expect(downloadLanes.some((lane) => 'relay' in lane.via && lane.via.relay === urlA)).toBe(
        true,
      )

      // Device -> host upload (4 MB).
      const uploadData = randomBytes(FILE_SIZE_BYTES)
      const expectedUploadSha = sha256Hex(uploadData)
      const localSource = path.join(localFilesDir, 'from-device.bin')
      await writeFile(localSource, uploadData)

      const uploadLanes: ClientDataLane[] = []
      const uploadResult = await new FileUpload(open, knownHostId1, {
        localPath: localSource,
      }).run({
        readyRelay,
        onLane: (lane) => uploadLanes.push(lane),
      })
      expect(uploadResult.sha256).toBe(expectedUploadSha)
      if (!uploadResult.savedPath) throw new Error('Missing upload destination')
      const uploadedBytes = await readFile(uploadResult.savedPath)
      expect(uploadedBytes.length).toBe(FILE_SIZE_BYTES)
      expect(sha256Hex(uploadedBytes)).toBe(expectedUploadSha)
      expect(uploadLanes.some((lane) => 'relay' in lane.via && lane.via.relay === urlA)).toBe(true)
    },
  )

  it(
    'step 4: node A drains and host and device move to node B without losing or duplicating messages',
    { timeout: 60_000 },
    async () => {
      expect(mainPort1).not.toBeNull()
      const agentPort = hostAgentPorts.get('Device 1')!
      expect(agentPort).toBeDefined()

      const sentDeviceSeqs: number[] = []
      const sentHostSeqs: number[] = []
      const reqIdToSeq = new Map<number, number>()
      let nextDeviceSeq = 1
      let nextHostSeq = 1

      const sendFromDevice = (): void => {
        const seq = nextDeviceSeq++
        const id = nextRequestId1++
        sentDeviceSeqs.push(seq)
        reqIdToSeq.set(id, seq)
        mainPort1!.send({ type: 'request', id, method: 'old-node.echo', params: { moveSeq: seq } })
      }
      const sendFromHost = (): void => {
        const seq = nextHostSeq++
        sentHostSeqs.push(seq)
        agentPort.send({ type: 'event', event: { type: 'old-node.move', seq } })
      }

      // Messages sent before node A begins draining.
      for (let i = 0; i < 5; i++) {
        sendFromDevice()
        sendFromHost()
      }
      await waitFor(
        'pre-drain messages to arrive on both sides',
        () => {
          const gotHostEvents = device1Events.filter((event) => event.type === 'old-node.move')
          const gotResponses = device1Responses.filter((resp) => reqIdToSeq.has(resp.id))
          return gotHostEvents.length >= 5 && gotResponses.length >= 5
        },
        10_000,
        25,
      )

      // Mark node A removed in fakeapi so its next heartbeat triggers a real {"type":"drain"}.
      const removed = await fetchJson<FakeNodeInfo>(
        `${apiOrigin}/control/node?node=a&status=removed`,
      )
      expect(removed.status).toBe('removed')

      // Keep sending messages both ways while the drain and move to node B occur.
      const pump = setInterval(() => {
        sendFromDevice()
        sendFromHost()
      }, 250)
      try {
        // 0.2.2 heartbeats every 10-15s and force-closes after 60s; 40s allows a real drain
        // while failing if the app ignores {"type":"drain"} and waits for the 60s force-close.
        await waitFor(
          'host and device 1 to observe drain from node A and move to node B',
          () => {
            const conn = clientConnection(client1!, knownHostId1)
            const deviceMoved =
              conn.state === 'online' &&
              'relay' in conn &&
              conn.relay === urlB &&
              deviceRegions1!.isDrained(urlA)
            const hostOnBOnly =
              hostDrainedRegions.includes(REGION_A) &&
              !relayHost!.relays.some((region) => region.url === urlA) &&
              relayHost!.status.some(
                (entry) => entry.url === urlB && entry.connection.state === 'connected',
              )
            return deviceMoved && hostOnBOnly
          },
          40_000,
          100,
          () =>
            `conn=${JSON.stringify(clientConnection(client1!, knownHostId1))} ` +
            `deviceDrainedA=${deviceRegions1!.isDrained(urlA)} ` +
            `hostDrained=${JSON.stringify(hostDrainedRegions)} ` +
            `hostRelays=${JSON.stringify(relayHost!.status)}\n${formatChildDiagnostics()}`,
        )
      } finally {
        clearInterval(pump)
      }

      // Messages sent after the move to node B.
      for (let i = 0; i < 5; i++) {
        sendFromDevice()
        sendFromHost()
      }

      const hostRecorded = hostRequestsByDevice.get('Device 1')!
      await waitFor(
        'all pre-, during-, and post-move messages to arrive',
        () => {
          const gotReqSeqs = hostRecorded
            .map((req) => req.params.moveSeq)
            .filter((value): value is number => typeof value === 'number')
          const gotRespSeqs = device1Responses
            .map((resp) => reqIdToSeq.get(resp.id))
            .filter((value): value is number => value !== undefined)
          const gotEventSeqs = device1Events
            .filter((event) => event.type === 'old-node.move')
            .map((event) => event.seq as number)
          return (
            gotReqSeqs.length >= sentDeviceSeqs.length &&
            gotRespSeqs.length >= sentDeviceSeqs.length &&
            gotEventSeqs.length >= sentHostSeqs.length
          )
        },
        15_000,
        50,
        () => {
          const gotReq = hostRecorded.filter((req) => typeof req.params.moveSeq === 'number').length
          const gotResp = device1Responses.filter((resp) => reqIdToSeq.has(resp.id)).length
          const gotEv = device1Events.filter((event) => event.type === 'old-node.move').length
          return `sentDev=${sentDeviceSeqs.length} gotReq=${gotReq} gotResp=${gotResp}; sentHost=${sentHostSeqs.length} gotEv=${gotEv}`
        },
      )

      // Allow a brief settle window so any stray duplicate delivery would surface before asserting.
      await sleep(300)

      const receivedReqSeqs = hostRecorded
        .map((req) => req.params.moveSeq)
        .filter((value): value is number => typeof value === 'number')
      const receivedRespSeqs = device1Responses
        .map((resp) => reqIdToSeq.get(resp.id))
        .filter((value): value is number => value !== undefined)
      const receivedEventSeqs = device1Events
        .filter((event) => event.type === 'old-node.move')
        .map((event) => event.seq as number)

      // Verify zero drops and zero duplicates in both directions, on the exact same session.
      expect(agentOpenCounts.get('Device 1')).toBe(1)
      expect(receivedReqSeqs).toHaveLength(sentDeviceSeqs.length)
      expect([...receivedReqSeqs].sort((a, b) => a - b)).toEqual(sentDeviceSeqs)
      expect(receivedRespSeqs).toHaveLength(sentDeviceSeqs.length)
      expect([...receivedRespSeqs].sort((a, b) => a - b)).toEqual(sentDeviceSeqs)
      expect(receivedEventSeqs).toHaveLength(sentHostSeqs.length)
      expect([...receivedEventSeqs].sort((a, b) => a - b)).toEqual(sentHostSeqs)
    },
  )

  it(
    'step 5: revoking device login family disconnects it and blocks reconnect while another family stays online',
    { timeout: 60_000 },
    async () => {
      // Update the region list to node B alone now that node A is removed, so device 2 dials B directly.
      regionSerial++
      currentSignedRegions = signRegionList(
        [{ id: REGION_B, name: 'Node B', url: urlB, pin: pinB, penaltyMs: 0 }],
        regionSerial,
      )

      // Connect device 2 (unrevoked login family) through node B and verify bidirectional traffic.
      deviceRegions2!.update()
      await waitFor(
        'device 2 RemoteRegions to load signed region list',
        () => deviceRegions2!.activeRegions().some((region) => region.url === urlB),
        10_000,
        50,
      )
      client2!.start()
      await waitFor(
        'device 2 HostClient to connect through node B',
        () => {
          const conn = clientConnection(client2!, knownHostId2)
          return (
            conn.state === 'online' && 'relay' in conn && conn.relay === urlB && mainPort2 !== null
          )
        },
        20_000,
        100,
        () => `device2 connection=${JSON.stringify(clientConnection(client2!, knownHostId2))}`,
      )

      let device2Disconnected = false
      client2!.options.changed = () => {
        if (clientConnection(client2!, knownHostId2).state !== 'online') {
          device2Disconnected = true
        }
      }

      const preRevokeResp = await sendEchoRequest(
        mainPort2!,
        device2Responses,
        nextRequestId2++,
        { phase: 'before-revoke' },
        10_000,
      )
      expect(preRevokeResp.result).toEqual({ echoed: { phase: 'before-revoke' } })

      // Revoke device 1's login family in fakeapi.
      await fetchJson(`${apiOrigin}/control/revoke?family=${DEVICE1_FAMILY}`)

      // Wait for node B's next heartbeat to receive the signed revocation snapshot and drop device 1.
      await waitFor(
        'device 1 to be disconnected by node B after login family revocation',
        () => clientConnection(client1!, knownHostId1).state !== 'online',
        40_000,
        100,
        () =>
          `device1 connection=${JSON.stringify(clientConnection(client1!, knownHostId1))}\n${formatChildDiagnostics()}`,
      )

      // Reconnecting with the revoked family's token must be refused by node B (4403 forbidden).
      const revokedDial = await dialRelay({
        relays: [{ url: urlB, pin: pinB, token: device1Tokens.nodes[REGION_B]!.token }],
        id: relayId,
        token: device1Tokens.nodes[REGION_B]!.token,
        openSocket: openRelaySocket,
        timeoutMs: 10_000,
      })
      expect(revokedDial.kind).toBe('forbidden')

      // Verify raw close code 4403 from node B for the revoked family.
      const revokedCloseCode = await new Promise<number>((resolve, reject) => {
        const ws = openRelaySocket(`wss://127.0.0.1:${portB}/v1/hosts/${relayId}/connect`, pinB)
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error('Timed out waiting for node B to reject revoked device token'))
        }, 10_000)
        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'connect', token: device1Tokens.nodes[REGION_B]!.token }))
        })
        ws.addEventListener('close', (event) => {
          clearTimeout(timer)
          resolve((event as CloseEvent).code)
        })
      })
      expect(revokedCloseCode).toBe(RELAY_CLOSE.forbidden)

      // Device 1 remains unable to return online.
      expect(clientConnection(client1!, knownHostId1).state).not.toBe('online')

      // Host and unrevoked device 2 stay connected and keep exchanging messages over node B.
      expect(device2Disconnected).toBe(false)
      expect(clientConnection(client2!, knownHostId2)).toMatchObject({
        state: 'online',
        relay: urlB,
      })
      expect(
        relayHost!.status.some(
          (entry) => entry.url === urlB && entry.connection.state === 'connected',
        ),
      ).toBe(true)

      const postRevokeResp = await sendEchoRequest(
        mainPort2!,
        device2Responses,
        nextRequestId2++,
        { phase: 'after-revoke' },
        10_000,
      )
      expect(postRevokeResp.result).toEqual({ echoed: { phase: 'after-revoke' } })

      const agentPort2 = hostAgentPorts.get('Device 2')!
      agentPort2.send({ type: 'event', event: { type: 'old-node.kept', ok: true } })
      const keptEvent = await waitFor(
        'host event on unrevoked device 2 after revocation',
        () => device2Events.find((event) => event.type === 'old-node.kept'),
        10_000,
        20,
      )
      expect(keptEvent).toEqual({ type: 'old-node.kept', ok: true })

      // A new dial using the unrevoked family token still succeeds on node B.
      const keptDial = await dialRelay({
        relays: [{ url: urlB, pin: pinB, token: device2Tokens.nodes[REGION_B]!.token }],
        id: relayId,
        token: device2Tokens.nodes[REGION_B]!.token,
        openSocket: openRelaySocket,
        timeoutMs: 10_000,
      })
      expect(keptDial.kind).toBe('joined')
      if (keptDial.kind === 'joined') keptDial.socket.close(1000)
    },
  )
})
