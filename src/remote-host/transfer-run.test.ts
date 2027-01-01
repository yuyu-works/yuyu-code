// File transfers over connections that are lost, slow or far away: they go on from where they
// stopped, arrive whole, take a relay when the direct connection is much slower, and work with a
// computer that still runs 0.2.0.

import { createHash, randomBytes } from 'node:crypto'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import type { NetworkInterfaceInfo } from 'node:os'
import os from 'node:os'
import path from 'node:path'
import * as fileGrants from './clipboard-files'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeRelays } from '@shared/remote/fake-relay'
import type { KeepaliveTimings } from '@shared/remote/keepalive'
import { generateKeyPair } from '@shared/remote/noise'
import type { InboxOffer } from '@shared/remote/inbox'
import { importRelayKey, newRelaySeed, relayHostId, type RelayPolicy } from '@shared/remote/relay'
import { RelayHost } from '@shared/remote/relay-host'
import type { RankedRegion } from '@shared/remote/relay-regions'
import type { RemoteTransferItem } from '@shared/remote/transfers'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import { DEFAULT_INBOX_MIN_FREE_BYTES } from '@shared/settings'
import { ActivityLog } from './activity'
import { HostClient, type ClientRegions } from './client'
import { DataLaneRouter, type ClientDataLane, type IncomingLaneRequest } from './data-lane'
import { DeviceStore } from './devices'
import { FileDownload, FileUpload, HostFileTransferService } from './file-transfer'
import { HostStore } from './hosts'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { memoryPorts, memoryTransports } from './testing/memory'
import { shaped, ShapedLinkState, type Shape } from './testing/shaped'
import { TransferJobs } from './transfer-jobs'
import { onSameNetwork, TransferFailure, type TransferRunOptions } from './transfer-run'

const RELAY = 'https://relay.example.com'
const QUICK = 'https://quick.relay.example.com'
const PICKED = 'https://picked.relay.example.com'
const FAR = '203.0.113.7'
const NEAR = '192.168.1.20'
const KB = 1024

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** Speeds are judged and tries repeated within a test's time. */
const timing = {
  windowMs: 250,
  settleMs: 50,
  tickMs: 50,
  nearlyDoneMs: 300,
  giveUpMs: 2_000,
  retryMs: [20, 50, 100],
}

const interfaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({
  en0: [
    {
      address: '192.168.1.5',
      netmask: '255.255.255.0',
      cidr: '192.168.1.5/24',
      family: 'IPv4',
      mac: '',
      internal: false,
    },
  ],
})

// The connections are slow on purpose, and a busy computer makes them slower.
vi.setConfig({ testTimeout: 30_000 })

/** The nodes beside the main relay, fastest first. */
const nodes: RankedRegion[] = [
  { id: 'quick', url: QUICK, rtt: 10, bulk: true },
  { id: 'main', url: RELAY, rtt: 80 },
  { id: 'picked', url: PICKED, rtt: 300 },
]

const regions = (): ClientRegions => ({
  hostRegions: async () => {},
  ranked: () => nodes,
  rankedForData: () => ({ regions: nodes, fallbackRateLimited: false }),
  officialNodes: () => nodes.map(({ id, url, rtt }) => ({ id, url, rtt })),
  isSponsor: (url) => url === PICKED,
  preferMessage: () => null,
  dialed: () => {},
  drained: () => {},
  allowed: (urls) => urls,
})

/** Puts what a device sends to a relay `ms` on its way, so joining there takes longer. */
function far(socket: WebSocket, ms: number): WebSocket {
  const send = socket.send.bind(socket)
  socket.send = (data) =>
    void setTimeout(() => {
      if (socket.readyState === socket.OPEN) send(data)
    }, ms)
  return socket
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(
  options: {
    address?: string
    direct?: Shape
    relay?: boolean | Shape
    keepalive?: KeepaliveTimings
    /** The host runs 0.2.0: it keeps no part of an upload and gives no checksum. */
    oldHost?: boolean
    /** The connection goes just as the host says the file is saved. */
    loseAnswer?: boolean
    /** The host asks its user, who answers so, before it takes an upload into the inbox. */
    confirm?: (offer: InboxOffer) => boolean
    /** Runs before each host `pull-file` chunk write; returning `false` drops the link instead. */
    beforePullWrite?: (sentBytes: number) => Promise<boolean> | boolean
    /** The host is on several nodes, in this order, and `PICKED`, the slowest, is picked here. */
    policy?: RelayPolicy
  } = {},
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-transfer-'))
  const log = (): void => {}
  const [hostDir, clientDir, remote, local, inbox] = [
    'host',
    'client',
    'remote',
    'local',
    'inbox',
  ].map((name) => path.join(dir, name)) as [string, string, string, string, string]
  await Promise.all([remote, local, inbox].map((folder) => mkdir(folder, { recursive: true })))
  const [devices, activity, hosts] = await Promise.all([
    DeviceStore.load(hostDir, log),
    ActivityLog.load(hostDir, log),
    HostStore.load(clientDir, log),
  ])
  const hostKey = await generateKeyPair()
  const deviceKey = await generateKeyPair()
  await devices.add({
    publicKey: base64(deviceKey.publicKey),
    name: 'Laptop',
    kind: 'desktop',
    platform: 'macOS',
    model: 'MacBook Pro',
  })

  const answers: string[] = []
  const asked: Record<string, unknown>[] = []
  let device: string | null = null
  let loseAnswer = options.loseAnswer === true
  const router = new DataLaneRouter()
  const service = new HostFileTransferService({
    getInboxConfig: () => ({
      dir: inbox,
      requireConfirm: options.confirm !== undefined,
      minFreeBytes: DEFAULT_INBOX_MIN_FREE_BYTES,
    }),
    ...(options.confirm
      ? { requestConfirmation: async (offer: InboxOffer) => options.confirm!(offer) }
      : {}),
    log,
  })
  const inner = new DataLaneRouter()
  service.register(inner)
  router.registerCore('file-transfer', (request) => {
    const meta = request.meta ?? {}
    asked.push({ ...meta, via: request.via })
    let pullBytes = 0
    const accept: IncomingLaneRequest['accept'] = (accepted) => {
      const stream = request.accept(accepted)
      const write = stream.write.bind(stream)
      stream.write = async (data, writing) => {
        if (meta.op === 'push-file') answers.push(Buffer.from(data).toString())
        if (loseAnswer && Buffer.from(data).includes('"done":true')) {
          loseAnswer = false
          client.closeDataLane(host.id)
          throw new Error('The connection was lost')
        }
        if (meta.op === 'pull-file' && options.beforePullWrite) {
          const allow = await options.beforePullWrite(pullBytes)
          if (!allow) throw new Error('The connection was lost')
          pullBytes += data.byteLength
        }
        return write(data, writing)
      }
      return stream
    }
    const seen = {
      ...request,
      accept,
      ...(device ? { device: { ...request.device, id: device } } : {}),
    }
    return inner.dispatch(options.oldHost ? asOldHost(seen, meta) : seen)
  })

  const server = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity,
    pairing: new PairingCodes({ hostKey: hostKey.publicKey, addresses: () => [], send: () => {} }),
    host: { name: 'Studio', platform: process.platform, version: '1.0.0-test' },
    uploads: path.join(hostDir, 'uploads'),
    openAgentPort: async () => memoryPorts()[0],
    dataLaneRouter: router,
    keepalive: options.keepalive,
    changed: () => {},
    log,
  })

  const relays = new FakeRelays()
  relays.accounts.set('tok-host', 'acc-1')
  relays.accounts.set('tok-device', 'acc-1')
  const relayKey = await importRelayKey(await newRelaySeed())
  const relayId = await relayHostId(relayKey.publicKey)
  if (options.relay) {
    const relayHost = new RelayHost({
      id: relayId,
      key: relayKey,
      main: RELAY,
      openSocket: relays.openSocket,
      fetchInfo: relays.fetchInfo,
      accepted: (socket) => {
        void webSocketTransport(socket, true).then((transport) =>
          server.accept(
            typeof options.relay === 'object' ? shaped(transport, options.relay) : transport,
            'community-relay',
          ),
        )
      },
      changed: () => {},
      log,
    })
    relayHost.setToken('tok-host')
    const plan = options.policy ? nodes : [{ id: 'main', url: RELAY }]
    relayHost.setPlan(plan.map(({ id, url }) => ({ id, url })))
    relayHost.start()
    await vi.waitFor(() => {
      for (const { url } of plan) expect(relays.relay(url).hosts.has(relayId)).toBe(true)
    })
    cleanups.push(() => relayHost.stop())
  }

  const host = (await hosts.add({
    publicKey: base64(hostKey.publicKey),
    name: 'Studio',
    platform: process.platform,
    version: '1.0.0-test',
    addresses: [{ host: options.address ?? FAR, port: 47821 }],
    ...(options.relay
      ? {
          relay: {
            id: relayId,
            urls: [RELAY],
            ...(options.policy ? { policy: options.policy } : {}),
          },
        }
      : {}),
    deviceName: 'Laptop',
  }))!

  const link = new ShapedLinkState()
  const network = { up: true }
  const client = new HostClient({
    key: deviceKey,
    hosts,
    client: { kind: 'desktop', version: '1.0.0-test', platform: 'macOS' },
    name: () => 'Laptop',
    changed: () => {},
    pairing: () => {},
    log,
    networkCheckMs: null,
    keepalive: options.keepalive,
    dataLaneDirectHeadStartMs: 2_000,
    ...(options.relay
      ? {
          relay: {
            main: RELAY,
            token: () => 'tok-device',
            openSocket: (url, pin) => {
              const socket = relays.openSocket(url, pin)
              return url.includes(new URL(PICKED).host) ? far(socket, 150) : socket
            },
            ...(options.policy ? { regions: regions() } : {}),
          },
        }
      : {}),
    ...(options.policy ? { relayPreference: 'official:picked' } : {}),
    connect: async () => {
      if (!network.up) throw new Error('ENETUNREACH')
      const [deviceSide, hostSide] = memoryTransports()
      server.accept(shaped(hostSide, options.direct ?? {}, link), 'direct')
      return shaped(deviceSide, options.direct ?? {}, link)
    },
  })
  cleanups.push(async () => {
    await client.stop()
    await server.stop('stopping')
    await service.close()
    await rm(dir, { recursive: true, force: true })
  })

  const lanes: ClientDataLane[] = []
  const run = (extra: TransferRunOptions = {}): TransferRunOptions => ({
    readyRelay: (signal) =>
      client.readyDataRelay(host.id, { kind: 'core', service: 'file-transfer' }, signal),
    onLane: (lane) => lanes.push(lane),
    interfaces,
    timing,
    ...extra,
  })
  return {
    remote,
    local,
    inbox,
    host,
    asked,
    answers,
    link,
    network,
    relays,
    lanes,
    run,
    client,
    router,
    open: client.openDataStream.bind(client),
    /** What the host takes the device behind its next requests for. */
    actAs: (id: string) => (device = id),
    /** Every data connection there is ends, as when the network under them goes. */
    cut: () => client.closeDataLane(host.id),
  }
}

/** What a 0.2.0 host makes of a request: it reads neither `resume` nor `hash-file`. */
function asOldHost(
  request: IncomingLaneRequest,
  meta: Record<string, unknown>,
): IncomingLaneRequest {
  if (meta.op === 'hash-file') return { ...request, meta: { op: 'unknown' } }
  const known = Object.fromEntries(Object.entries(meta).filter(([key]) => key !== 'resume'))
  return { ...request, meta: known }
}

const parts = async (folder: string): Promise<string[]> =>
  (await readdir(folder)).filter((name) => name.includes('.part'))

describe('a transfer whose connection is lost', () => {
  it.each([{ oldHost: false }, { oldHost: true }])(
    'downloads the rest of the file over the next one ($oldHost)',
    async ({ oldHost }) => {
      const env = await setup({ direct: { bytesPerSec: 2_000 * KB }, oldHost })
      const content = randomBytes(900 * KB)
      await writeFile(path.join(env.remote, 'a.bin'), content)
      const destPath = path.join(env.local, 'a.bin')
      const download = new FileDownload(env.open, env.host.id, {
        path: path.join(env.remote, 'a.bin'),
        destPath,
      })
      let cuts = 0
      const result = await download.run({
        ...env.run(),
        onProgress: ({ bytesReceived }) => {
          if (bytesReceived < (cuts + 1) * 250 * KB || cuts === 2) return
          cuts++
          env.cut()
        },
      })
      expect(cuts).toBe(2)
      expect(result.sha256).toBe(sha256(content))
      expect(await readFile(destPath)).toEqual(content)
      expect(await parts(env.local)).toEqual([])
      const pulls = env.asked.filter(({ op }) => op === 'pull-file')
      expect(pulls.map(({ offset }) => Number(offset ?? 0) > 0)).toEqual([false, true, true])
      expect(env.asked.some(({ op }) => op === 'hash-file')).toBe(true)
    },
  )

  it('resumes clipboard uploads and downloads by grant over a new connection', async () => {
    const env = await setup({ direct: { bytesPerSec: 2000 * KB } })
    const content = randomBytes(900 * KB)
    const name = 'copied.txt'
    const localPath = path.join(env.local, name)
    const remotePath = path.join(env.remote, name)
    const destPath = path.join(env.local, 'received.txt')
    await writeFile(localPath, content)
    const token = '4'.repeat(32)
    const alias = 'rd-clip:' + token + ':0'
    env.actAs('desktop')
    const grant = (direction: 'upload' | 'download') =>
      fileGrants.grantFiles('desktop', { direction, token, paths: [remotePath] })
    const revoke = grant('upload')
    const cuts: string[] = []
    function interrupt(job: string, bytes: number) {
      if (bytes < 450 * KB || cuts.includes(job)) return
      cuts.push(job)
      env.cut()
    }
    try {
      await new FileUpload(env.open, env.host.id, {
        localPath,
        filename: name,
        targetDir: alias,
      }).run({
        ...env.run(),
        onProgress: ({ bytesSent }) => interrupt('upload', bytesSent),
      })
    } finally {
      revoke()
    }
    const release = grant('download')
    try {
      await new FileDownload(env.open, env.host.id, { path: alias, destPath }).run({
        ...env.run(),
        onProgress: ({ bytesReceived }) => interrupt('download', bytesReceived),
      })
    } finally {
      release()
    }
    expect(cuts).toEqual(['upload', 'download'])
    expect(await readFile(destPath)).toEqual(content)
    expect(env.asked.filter((m) => m.op === 'pull-file').some((m) => Number(m.offset) > 0)).toBe(
      true,
    )
    expect(env.asked.every((m) => !JSON.stringify(m).includes(env.remote))).toBe(true)
  })

  it('keeps staging paths out of clipboard receipts, replays and transfer events', async () => {
    const env = await setup({ loseAnswer: true })
    env.actAs('desktop')
    const name = 'copy.txt'
    const token = 'b'.repeat(32)
    const localPath = path.join(env.local, name)
    const staged = path.join(env.remote, name)
    await writeFile(localPath, 'copy')
    const alias = 'rd-clip:' + token + ':0'
    const items: RemoteTransferItem[] = []
    const jobs = new TransferJobs({
      open: env.open,
      readyRelay: async () => {},
      routeOf: () => null,
      changed: (item) => items.push(item),
      log: () => {},
      timing,
    })
    const grant = (direction: 'upload' | 'download') =>
      fileGrants.grantFiles('desktop', { token, paths: [staged], direction })
    const revoke = grant('upload')
    try {
      await jobs.start({
        type: 'remote-host:file-transfer-start',
        hostId: env.host.id,
        transferId: 'push',
        op: { kind: 'push-file', name, localPath, targetDir: alias },
      })
      expect(items.at(-1)).toMatchObject({ name, state: 'done' })
      const done = env.answers.filter((x) => x.includes('"done":true'))
      expect(done).toHaveLength(2)
      for (const reply of done) expect.soft(JSON.parse(reply)).not.toHaveProperty('savedPath')
    } finally {
      revoke()
    }
    const release = grant('download')
    try {
      await jobs.start({
        type: 'remote-host:file-transfer-start',
        hostId: env.host.id,
        transferId: 'pull',
        op: { kind: 'pull-file', name, path: alias, destPath: path.join(env.local, 'stage') },
      })
      expect(items.at(-1)).toMatchObject({ name, state: 'done' })
      expect.soft(items.some((item) => 'savedPath' in item)).toBe(false)
      expect(await readFile(staged, 'utf8')).toBe('copy')
    } finally {
      release()
      await jobs.stop()
    }
  })

  it.each(['selection', 'open'])(
    'rejects a changed download at its grant without exposing the source (%s)',
    async (when) => {
      const env = await setup({})
      env.actAs('desktop')
      const name = 'copy.txt',
        file = path.join(env.remote, name)
      await writeFile(file, 'before')
      const { size, mtimeMs } = await stat(file)
      const token = 'a'.repeat(32)
      const release = fileGrants.grantFiles('desktop', {
        token,
        direction: 'download',
        paths: [file],
        versions: [{ size, mtimeMs }],
      })
      const items: RemoteTransferItem[] = []
      const jobs = new TransferJobs({
        open: env.open,
        readyRelay: async () => {},
        routeOf: () => null,
        changed: (item) => items.push(item),
        log: () => {},
        timing,
      })
      const check = fileGrants.fileStillSelected
      const inspect = vi.spyOn(fileGrants, 'fileStillSelected')
      try {
        if (when === 'selection') await appendFile(file, ' after')
        else
          inspect.mockImplementationOnce(async (meta) => {
            const selected = await check(meta)
            await appendFile(file, ' after')
            return selected
          })
        await jobs.start({
          type: 'remote-host:file-transfer-start',
          hostId: env.host.id,
          transferId: 'pull',
          op: {
            kind: 'pull-file',
            name,
            path: 'rd-clip:' + token + ':0',
            destPath: path.join(env.local, 'stage'),
          },
        })
        expect(items.at(-1)).toMatchObject({ state: 'error', failure: 'changed' })
        expect(JSON.stringify(items)).not.toContain(env.remote)
        expect(inspect).toHaveBeenCalled()
      } finally {
        inspect.mockRestore()
        release()
        await jobs.stop()
      }
    },
  )

  it.each(['unchanged', 'new mtime', 'restored mtime', 'ordinary download'])(
    'verifies only clipboard downloads over one connection (%s)',
    async (mode) => {
      const clipboard = mode !== 'ordinary download'
      const rewrite = mode === 'new mtime' || mode === 'restored mtime'
      const selected = new Date(Date.UTC(2024, 0, 1))
      const original = Buffer.alloc(1024 * KB, 'A')
      let file = ''
      let rewritten = false
      const env = await setup({
        beforePullWrite: async (sent) => {
          if (rewrite && !rewritten && sent > 160 * KB) {
            rewritten = true
            await writeFile(file, Buffer.alloc(original.length, 'B'))
            const modified = mode === 'new mtime' ? new Date(Date.UTC(2024, 0, 2)) : selected
            await utimes(file, selected, modified)
          }
          return true
        },
      })
      env.actAs('desktop')
      const name = 'copy.bin'
      file = path.join(env.remote, name)
      const destPath = path.join(env.local, name)
      await writeFile(file, original)
      await utimes(file, selected, selected)
      const { size, mtimeMs } = await stat(file)
      const token = 'f'.repeat(32)
      const release = clipboard
        ? fileGrants.grantFiles('desktop', {
            token,
            direction: 'download',
            paths: [file],
            versions: [{ size, mtimeMs }],
          })
        : undefined
      const items: RemoteTransferItem[] = []
      const jobs = new TransferJobs({
        open: env.open,
        readyRelay: async () => {},
        routeOf: (lane) => {
          env.lanes.push(lane)
          return null
        },
        changed: (item) => items.push(item),
        log: () => {},
        timing,
      })
      try {
        const source = clipboard ? 'rd-clip:' + token + ':0' : file
        await jobs.start({
          type: 'remote-host:file-transfer-start',
          hostId: env.host.id,
          transferId: 'pull',
          op: { kind: 'pull-file', name, path: source, destPath },
        })
        expect(rewritten).toBe(rewrite)
        expect(new Set(env.lanes).size).toBe(1)
        expect(env.asked.map(({ op }) => op)).toEqual(
          clipboard ? ['pull-file', 'hash-file'] : ['pull-file'],
        )
        if (rewrite) {
          expect(items.at(-1)).toMatchObject({ state: 'error', failure: 'changed' })
          expect(items.some((item) => item.state === 'done')).toBe(false)
          expect(await readdir(env.local)).toEqual([])
        } else {
          expect(items.at(-1)).toMatchObject({ state: 'done', bytesDone: size })
          expect(await readFile(destPath)).toEqual(original)
        }
      } finally {
        release?.()
        await jobs.stop()
      }
    },
  )

  it('does not restart a clipboard upload with a changed file on reconnect', async () => {
    const env = await setup({ direct: { bytesPerSec: 2000 * KB } })
    env.actAs('desktop')
    const name = 'edit.bin',
      localPath = path.join(env.local, name)
    await writeFile(localPath, randomBytes(900 * KB))
    const { size, mtimeMs } = await stat(localPath)
    const token = 'd'.repeat(32)
    const revoke = fileGrants.grantFiles('desktop', {
      token,
      paths: [path.join(env.remote, name)],
      direction: 'upload',
    })
    const params = { localPath, targetDir: 'rd-clip:' + token + ':0', expected: { size, mtimeMs } }
    let cut = false
    try {
      await expect(
        new FileUpload(env.open, env.host.id, params).run({
          ...env.run(),
          onProgress: ({ bytesSent }) => {
            if (cut || bytesSent < 300 * KB) return
            cut = true
            env.cut()
            void appendFile(localPath, 'more')
          },
        }),
      ).rejects.toMatchObject({ failure: 'changed' })
      expect(env.asked.filter((m) => m.op === 'push-file')).toHaveLength(1)
    } finally {
      revoke()
    }
  })

  it('starts over when the file changed in between', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB } })
    const source = path.join(env.remote, 'a.log')
    await writeFile(source, randomBytes(500 * KB))
    const destPath = path.join(env.local, 'a.log')
    let cut = false
    await new FileDownload(env.open, env.host.id, { path: source, destPath }).run({
      ...env.run({
        onPhase: (phase) => {
          if (phase === 'reconnecting') void appendFile(source, 'one more line')
        },
      }),
      onProgress: ({ bytesReceived }) => {
        if (cut || bytesReceived < 200 * KB) return
        cut = true
        env.cut()
      },
    })
    expect(await readFile(destPath)).toEqual(await readFile(source))
  })

  it('keeps what arrived until a try finds the host again', async () => {
    let cut = false
    let localDir = ''
    const env = await setup({
      direct: { bytesPerSec: 2_000 * KB },
      beforePullWrite: async (sentBytes) => {
        if (cut || sentBytes < 200 * KB) return true
        // Hold remaining chunks until part of the file is flushed to disk so the first attempt
        // cannot finish before the link drops, instead of racing TransferJobs' progress throttle.
        await vi.waitFor(
          async () => {
            const [part] = await parts(localDir)
            expect(part).toBeDefined()
            expect((await stat(path.join(localDir, part!))).size).toBeGreaterThanOrEqual(128 * KB)
          },
          { timeout: 5_000, interval: 10 },
        )
        cut = true
        env.network.up = false
        env.cut()
        return false
      },
    })
    localDir = env.local
    const content = randomBytes(600 * KB)
    const source = path.join(env.remote, 'a.bin')
    await writeFile(source, content)
    const destPath = path.join(env.local, 'a.bin')
    const items: RemoteTransferItem[] = []
    const jobs = new TransferJobs({
      open: env.open,
      readyRelay: () => Promise.reject(new Error('No relay')),
      routeOf: (lane) => env.client.laneRoute(lane),
      changed: (item) => {
        items.push(item)
      },
      log: () => {},
      timing: { ...timing, giveUpMs: 300 },
    })
    const start = async (): Promise<RemoteTransferItem> => {
      await jobs.start({
        type: 'remote-host:file-transfer-start',
        transferId: 'transfer-1',
        hostId: env.host.id,
        op: { kind: 'pull-file', name: 'a.bin', path: source, destPath },
      })
      return items.at(-1)!
    }
    expect(await start()).toMatchObject({ state: 'error', failure: 'connection_lost' })
    expect(items.some(({ phase }) => phase === 'reconnecting')).toBe(true)
    expect(await start()).toMatchObject({ state: 'error', failure: 'unreachable' })
    expect(await parts(env.local)).toHaveLength(1)

    env.network.up = true
    expect(await start()).toMatchObject({ state: 'done', route: { connection: { address: {} } } })
    expect(await readFile(destPath)).toEqual(content)
    const last = env.asked.filter(({ op }) => op === 'pull-file').at(-1)
    expect(Number(last?.offset)).toBeGreaterThan(0)
    expect(await parts(env.local)).toEqual([])
  })

  it.each(['missing', 'unreadable', 'offline'] as const)(
    'reports the cause before reopening a saved upload: %s',
    async (cause) => {
      if (cause === 'unreadable' && (process.platform === 'win32' || process.getuid?.() === 0))
        return
      const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-transfer-'))
      cleanups.push(() => rm(dir, { recursive: true, force: true }))
      const localPath = path.join(dir, 'note.txt')
      await writeFile(localPath, 'hello')
      const open = vi.fn(async () => {
        throw Object.assign(new Error('Offline'), { code: 'unavailable' })
      })
      const items: RemoteTransferItem[] = []
      const jobs = new TransferJobs({
        open,
        readyRelay: async () => {},
        routeOf: () => null,
        changed: (item) => items.push(item),
        log: () => {},
      })
      const start = () =>
        jobs.start({
          type: 'remote-host:file-transfer-start',
          hostId: 'pc',
          transferId: 'saved',
          op: { kind: 'push-file', localPath, name: 'note.txt' },
        })
      await start()
      expect(items.at(-1)?.failure).toBe('unreachable')
      open.mockClear()
      items.length = 0
      if (cause === 'missing') await rm(localPath)
      if (cause === 'unreadable') await chmod(localPath, 0)
      await start()
      const failures = { missing: 'not_found', unreadable: 'no_access', offline: 'unreachable' }
      expect(items.at(-1)).toMatchObject({ state: 'error', failure: failures[cause] })
      expect(open).toHaveBeenCalledTimes(cause === 'offline' ? 1 : 0)
      expect(items.some((item) => item.phase === 'reconnecting')).toBe(false)
    },
  )

  it('uploads the rest of the file over the next one, saving it once', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB } })
    const content = randomBytes(900 * KB)
    const localPath = path.join(env.local, 'b.bin')
    await writeFile(localPath, content)
    let cut = false
    const resumed: number[] = []
    let last = 0
    const done = await new FileUpload(env.open, env.host.id, { localPath }).run({
      ...env.run(),
      onProgress: ({ bytesSent }) => {
        if (bytesSent < last) resumed.push(bytesSent)
        last = bytesSent
        if (cut || bytesSent < 700 * KB) return
        cut = true
        env.cut()
      },
    })
    expect(done.sha256).toBe(sha256(content))
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toBeGreaterThan(0)
    expect(await readdir(env.inbox)).toEqual(['b.bin'])
    expect(await readFile(done.savedPath!)).toEqual(content)
  })

  it('uploads from the start to a host that keeps nothing, and leaves no part there', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB }, oldHost: true })
    const content = randomBytes(900 * KB)
    const localPath = path.join(env.local, 'b.bin')
    await writeFile(localPath, content)
    let cut = false
    const done = await new FileUpload(env.open, env.host.id, { localPath }).run({
      ...env.run(),
      onProgress: ({ bytesSent }) => {
        if (cut || bytesSent < 700 * KB) return
        cut = true
        env.cut()
      },
    })
    expect(await readFile(done.savedPath!)).toEqual(content)
    expect(new Set(env.asked.map(({ transferId }) => transferId)).size).toBe(2)
    await vi.waitFor(async () => expect(await readdir(env.inbox)).toEqual(['b.bin']))
  })

  it('does not save a file twice when only the answer was lost', async () => {
    const env = await setup({ loseAnswer: true })
    const localPath = path.join(env.local, 'b.bin')
    await writeFile(localPath, randomBytes(100 * KB))
    const done = await new FileUpload(env.open, env.host.id, { localPath }).run(env.run())
    expect(done.savedName).toBe('b.bin')
    expect(env.asked).toHaveLength(2)
    expect(await readdir(env.inbox)).toEqual(['b.bin'])
  })

  it('lets no other device go on with an upload', async () => {
    const env = await setup()
    const target = { kind: 'core', service: 'file-transfer' } as const
    const content = randomBytes(100 * KB)
    const meta = {
      op: 'push-file',
      transferId: 'shared-id-1',
      filename: 'c.bin',
      sizeBytes: content.length,
      sha256: sha256(content),
      resume: true,
    }
    const ackOf = async (): Promise<unknown> => {
      const stream = await env.open(env.host.id, target, meta)
      const first = new Promise<string>((resolve) =>
        stream.onData((chunk) => resolve(Buffer.from(chunk).toString())),
      )
      const ack = JSON.parse(await first) as unknown
      await stream.write(content.subarray(0, 50 * KB))
      return ack
    }
    expect(await ackOf()).toEqual({ ok: true, resumeOffset: 0, resumable: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    env.cut()
    expect(await ackOf()).toEqual({ ok: true, resumeOffset: 50 * KB, resumable: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    env.cut()
    env.actAs('another-device')
    expect(await ackOf()).toEqual({ ok: true, resumeOffset: 0, resumable: true })
  })

  it('asks about an upload once, however often it is cut, but again under another name', async () => {
    const offered: string[] = []
    const env = await setup({
      confirm: ({ filename }) => {
        offered.push(filename)
        return filename === 'c.bin'
      },
    })
    const content = randomBytes(100 * KB)
    const ackOf = async (filename: string): Promise<unknown> => {
      const stream = await env.open(
        env.host.id,
        { kind: 'core', service: 'file-transfer' },
        {
          op: 'push-file',
          transferId: 'asked-id-1',
          filename,
          sizeBytes: content.length,
          sha256: sha256(content),
          resume: true,
        },
      )
      const first = new Promise<string>((resolve) =>
        stream.onData((chunk) => resolve(Buffer.from(chunk).toString())),
      )
      const ack = JSON.parse(await first) as { ok: boolean }
      if (ack.ok) await stream.write(content.subarray(0, 50 * KB))
      return ack
    }
    expect(await ackOf('c.bin')).toMatchObject({ ok: true, resumeOffset: 0 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    env.cut()
    expect(await ackOf('c.bin')).toMatchObject({ ok: true, resumeOffset: 50 * KB })
    expect(offered).toEqual(['c.bin'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    env.cut()
    expect(await ackOf('d.command')).toMatchObject({ ok: false, error: 'declined' })
    expect(offered).toEqual(['c.bin', 'd.command'])
    expect(await readdir(env.inbox)).toEqual([])
  })

  it('keeps nothing of an upload the user cancelled, nor of one from a 0.2.0 sender', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB } })
    const localPath = path.join(env.local, 'b.bin')
    await writeFile(localPath, randomBytes(900 * KB))
    const abort = new AbortController()
    const upload = new FileUpload(env.open, env.host.id, { localPath }).run({
      ...env.run({ signal: abort.signal }),
      onProgress: ({ bytesSent }) => {
        if (bytesSent >= 700 * KB) abort.abort()
      },
    })
    await expect(upload).rejects.toThrow()
    await vi.waitFor(async () => expect(await readdir(env.inbox)).toEqual([]))

    const stream = await env.open(
      env.host.id,
      { kind: 'core', service: 'file-transfer' },
      { op: 'push-file', transferId: 'old-sender-1', filename: 'c.bin', sizeBytes: 100 * KB },
    )
    await stream.write(randomBytes(50 * KB))
    await vi.waitFor(async () => expect(await parts(env.inbox)).toHaveLength(1))
    env.cut()
    await vi.waitFor(async () => expect(await readdir(env.inbox)).toEqual([]))
  })
})

describe('the way a transfer takes', () => {
  const slow = { bytesPerSec: 200 * KB }

  it.each(['download', 'upload'] as const)(
    'moves an unfinished %s to a relay when the direct connection is much slower',
    async (direction) => {
      const env = await setup({ relay: true })
      await env.client.readyDataRelay(env.host.id, { kind: 'core', service: 'file-transfer' })
      const content = randomBytes(1_000 * KB)
      const [from, to] = direction === 'download' ? [env.remote, env.local] : [env.local, env.inbox]
      await writeFile(path.join(from, 'a.bin'), content)
      const name = path.join(from, 'a.bin')
      const transfer =
        direction === 'download'
          ? new FileDownload(env.open, env.host.id, {
              path: name,
              destPath: path.join(to, 'a.bin'),
            })
          : new FileUpload(env.open, env.host.id, { localPath: name })
      // Charge a whole speed window per direct chunk. The ready relay delivers its chunks
      // immediately on this clock, however long the real disk and transport callbacks take.
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      try {
        await transfer.run({
          ...env.run(),
          onProgress: () => {
            if (env.lanes.at(-1)?.routeKind === 'direct') vi.advanceTimersByTime(timing.windowMs)
          },
        })
      } finally {
        vi.useRealTimers()
      }
      expect(await readFile(path.join(to, 'a.bin'))).toEqual(content)
      expect(env.lanes[0]!.routeKind).toBe('direct')
      expect('relay' in env.lanes.at(-1)!.via).toBe(true)
    },
  )

  it('goes back to the direct connection when a relay is no faster', async () => {
    const env = await setup({
      direct: { bytesPerSec: 700 * KB },
      relay: { bytesPerSec: 200 * KB },
    })
    const content = randomBytes(1_000 * KB)
    await writeFile(path.join(env.remote, 'a.bin'), content)
    const destPath = path.join(env.local, 'a.bin')
    await new FileDownload(env.open, env.host.id, {
      path: path.join(env.remote, 'a.bin'),
      destPath,
    }).run(env.run({ timing: { ...timing, windowMs: 500 } }))
    expect(await readFile(destPath)).toEqual(content)
    expect(env.asked.filter(({ op }) => op === 'pull-file').map(({ via }) => via)).toEqual([
      'direct',
      'relay',
      'direct',
    ])
  })

  it('stays on the same network, however slow', async () => {
    const env = await setup({ address: NEAR, direct: slow, relay: true })
    await writeFile(path.join(env.remote, 'a.bin'), randomBytes(300 * KB))
    const destPath = path.join(env.local, 'a.bin')
    await new FileDownload(env.open, env.host.id, {
      path: path.join(env.remote, 'a.bin'),
      destPath,
    }).run(env.run())
    expect(env.asked.every(({ via }) => via === 'direct')).toBe(true)
  })

  it('takes a relay after the direct connection failed', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB }, relay: true })
    const content = randomBytes(600 * KB)
    await writeFile(path.join(env.remote, 'a.bin'), content)
    const destPath = path.join(env.local, 'a.bin')
    let cut = false
    await new FileDownload(env.open, env.host.id, {
      path: path.join(env.remote, 'a.bin'),
      destPath,
    }).run({
      ...env.run(),
      onProgress: ({ bytesReceived }) => {
        if (cut || bytesReceived < 200 * KB) return
        cut = true
        env.cut()
      },
    })
    expect(await readFile(destPath)).toEqual(content)
    expect(env.asked.filter(({ op }) => op === 'pull-file').map(({ via }) => via)).toEqual([
      'direct',
      'relay',
    ])
  })

  it.each(['priority', 'auto'] as const)(
    'is the node picked by hand, and another one once that is gone (%s)',
    async (mode) => {
      const env = await setup({
        relay: { bytesPerSec: 2_000 * KB },
        policy: { mode, order: ['community'] },
      })
      env.network.up = false
      const content = randomBytes(600 * KB)
      await writeFile(path.join(env.remote, 'a.bin'), content)
      const destPath = path.join(env.local, 'a.bin')
      let gone = false
      await new FileDownload(env.open, env.host.id, {
        path: path.join(env.remote, 'a.bin'),
        destPath,
      }).run({
        ...env.run(),
        onProgress: ({ bytesReceived }) => {
          if (gone || bytesReceived < 200 * KB) return
          gone = true
          env.relays.relay(PICKED).mode = 'down'
          env.cut()
        },
      })
      expect(await readFile(destPath)).toEqual(content)
      const lanes = [...new Set(env.lanes)]
      expect(lanes.map(({ via }) => 'relay' in via && via.relay)).toEqual([PICKED, QUICK])
      const pulls = env.asked.filter(({ op }) => op === 'pull-file')
      expect(pulls.map(({ offset }) => Number(offset ?? 0) > 0)).toEqual([false, true])
    },
  )

  it('arrives whole from far away with messages lost', async () => {
    const env = await setup({ direct: { delayMs: 60, loss: 0.05, resendMs: 120 } })
    const content = randomBytes(800 * KB)
    await writeFile(path.join(env.remote, 'a.bin'), content)
    const destPath = path.join(env.local, 'a.bin')
    await new FileDownload(env.open, env.host.id, {
      path: path.join(env.remote, 'a.bin'),
      destPath,
    }).run(env.run())
    expect(await readFile(destPath)).toEqual(content)
  })
})

describe('a connection that says nothing for a while', () => {
  const keepalive = { quietMs: 100, answerMs: 100 }

  it('is waited for longer while it carries only file transfers', async () => {
    const env = await setup({ direct: { bytesPerSec: 2_000 * KB }, keepalive })
    const content = randomBytes(400 * KB)
    await writeFile(path.join(env.remote, 'a.bin'), content)
    const destPath = path.join(env.local, 'a.bin')
    let stalled = false
    await new FileDownload(env.open, env.host.id, {
      path: path.join(env.remote, 'a.bin'),
      destPath,
    }).run({
      ...env.run(),
      onProgress: ({ bytesReceived }) => {
        if (stalled || bytesReceived < 200 * KB) return
        stalled = true
        env.link.stall()
        setTimeout(() => env.link.recover(), 800)
      },
    })
    expect(await readFile(destPath)).toEqual(content)
    expect(env.asked).toHaveLength(1)
  })

  it('is given up as soon as ever when it carries anything else', async () => {
    const env = await setup({ keepalive })
    env.router.registerCore('forward', (request) => void request.accept())
    await env.open(env.host.id, { kind: 'core', service: 'forward' })
    const lane = env.client.dataLane(env.host.id)!
    env.link.stall()
    await vi.waitFor(() => expect(lane.closed).toBe(true), { timeout: 800 })
  })
})

describe('onSameNetwork', () => {
  it('tells this network from a VPN and the internet', () => {
    const nets = {
      ...interfaces(),
      utun4: [
        {
          address: '10.8.0.2',
          netmask: '255.255.255.0',
          cidr: '10.8.0.2/24',
          family: 'IPv4',
          mac: '',
          internal: false,
        } satisfies NetworkInterfaceInfo,
      ],
    }
    expect(onSameNetwork(NEAR, nets)).toBe(true)
    expect(onSameNetwork('studio.local', nets)).toBe(true)
    expect(onSameNetwork('192.168.2.20', nets)).toBe(false)
    expect(onSameNetwork('100.101.102.103', nets)).toBe(false)
    expect(onSameNetwork('10.8.0.1', nets)).toBe(false)
    expect(onSameNetwork(FAR, nets)).toBe(false)
  })
})

it('names why a transfer cannot go on', async () => {
  const env = await setup()
  const missing = new FileDownload(env.open, env.host.id, {
    path: path.join(env.remote, 'none'),
    destPath: path.join(env.local, 'none'),
  }).run(env.run())
  await expect(missing).rejects.toMatchObject({ code: 'not_found' })
  env.network.up = false
  env.cut()
  const away = new FileUpload(env.open, env.host.id, { localPath: import.meta.filename })
  await expect(away.run(env.run())).rejects.toBeInstanceOf(TransferFailure)
})
