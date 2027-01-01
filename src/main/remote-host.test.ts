import { FileShelf, PageFiles } from './remote-desktop/clipboard-files'
import type { RemoteTransferItem } from '@shared/remote/transfers'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expiryKey } from '@shared/subscription-expiry'
import { expiryMessage } from '../agent-host/subscription-notices'
import { HostStore } from '../remote-host/hosts'
import { DeviceStore } from '../remote-host/devices'
import { ActivityLog } from '../remote-host/activity'
import { startRemoteHost } from '../remote-host/start'
import { TransferJobs } from '../remote-host/transfer-jobs'
import { inWriteTurn } from './atomic-write'
import { blockFileWrites, clearBlockedFileWrites } from './testing/block-write'
import { loadStoredDevices } from './remote-devices'
import { DesktopLocalSyncAdapter } from './sync/local-adapter'
import { FakeSyncGateway } from './sync/fake-gateway'
import { device, manager, removeDevices } from './sync/test-devices'
import { beginDaemonPairing, type DaemonRetry } from './daemon-retry'
import { tempFolder } from '../agent-host/testing/temp'
import { deviceKeyStore } from './remote-device-key'
import { DeviceKeyDecryptionError } from './remote-identity'
import type { RemoteHostDeps } from './remote-host'
import { deviceId } from '@shared/remote/device'
import { pairingLink } from '@shared/remote/pairing'
import type { MainToRemoteHost, RemoteHostToMain, DaemonTarget } from '@shared/host-control'
import type { DiscoveryRequestEvent } from '@shared/remote/discovery'
import type { ClientRelayNodes, HostStatus } from '@shared/remote/hosts'
import { importKeyPair } from '@shared/remote/noise'
import type { UtilityHostConfig } from './utility-host'

const fakeHosts = vi.hoisted(() => ({
  instances: [] as FakeUtilityHost[],
  onStart: null as ((host: FakeUtilityHost) => void) | null,
}))

class FakeMessagePortMain {
  peer: FakeMessagePortMain | null = null
  readonly received: unknown[] = []
  closed = false

  postMessage(message: unknown): void {
    if (this.closed || !this.peer || this.peer.closed) return
    this.peer.received.push(message)
  }

  close(): void {
    this.closed = true
  }
}

class FakeMessageChannelMain {
  readonly port1 = new FakeMessagePortMain()
  readonly port2 = new FakeMessagePortMain()

  constructor() {
    this.port1.peer = this.port2
    this.port2.peer = this.port1
  }
}

class FakeUtilityHost {
  readonly posted: MainToRemoteHost[] = []
  readonly postedTransfers: unknown[][] = []
  readonly stops: (MainToRemoteHost | undefined)[] = []
  state: 'idle' | 'starting' | 'ready' | 'stopped' = 'idle'
  init: MainToRemoteHost | null = null
  nextPostResult: boolean | null = null
  stopError: Error | null = null

  constructor(readonly config: UtilityHostConfig<MainToRemoteHost, RemoteHostToMain>) {
    fakeHosts.instances.push(this)
  }

  start(): void {
    this.state = 'ready'
    this.init = this.config.initMessage(0, false)
    fakeHosts.onStart?.(this)
  }

  post(message: MainToRemoteHost, transfer: unknown[] = []): boolean {
    if (this.nextPostResult !== null) {
      const result = this.nextPostResult
      this.nextPostResult = null
      if (!result) return false
    }
    if (this.state === 'stopped') return false
    this.posted.push(message)
    this.postedTransfers.push(transfer)
    return true
  }

  emit(message: RemoteHostToMain): void {
    this.config.onMessage(message)
  }

  async stop(_timeoutMs?: number, shutdownMessage?: MainToRemoteHost): Promise<void> {
    this.state = 'stopped'
    this.stops.push(shutdownMessage)
    if (this.stopError) {
      const error = this.stopError
      this.stopError = null
      throw error
    }
  }
}

vi.mock('./utility-host', () => ({
  UtilityHost: FakeUtilityHost,
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  MessageChannelMain: FakeMessageChannelMain,
  app: { isPackaged: false, getPath: () => '/tmp', getAppPath: () => '/app' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  session: { defaultSession: {} },
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false },
}))

vi.mock('../remote-host/index?modulePath', () => ({
  default: '/fake/remote-host.js',
}))

vi.mock('../remote-host/peers', () => ({
  loadPeers: async () => null,
  loadMediaPeers: async () => null,
}))

const { RemoteHost } = await import('./remote-host')

beforeEach(() => {
  fakeHosts.instances.length = 0
  fakeHosts.onStart = null
})

function sampleRelayNodes(overrides?: Partial<ClientRelayNodes>): ClientRelayNodes {
  return {
    preference: 'auto',
    official: [
      {
        id: 'sh3',
        url: 'https://sh3.kettu.test',
        name: 'Shanghai 3',
        group: 'official',
        rtt: 16,
        inUse: true,
      },
      {
        id: 'main',
        url: 'https://relay.kettu.test',
        rtt: 42,
        inUse: false,
      },
    ],
    own: [
      {
        origin: 'https://own.relay.test',
        rtt: 8,
        inUse: true,
      },
    ],
    ...overrides,
  }
}

function createRemoteHost(options?: {
  fileTransferEvent?: RemoteHostDeps['fileTransferEvent']
  relay?: RemoteHostDeps['relay']
  deviceKey?: RemoteHostDeps['deviceKey']
  resetDeviceKey?: RemoteHostDeps['resetDeviceKey']
  devicePlatform?: RemoteHostDeps['devicePlatform']
  computerLive?: RemoteHostDeps['computerLive']
  devices?: RemoteHostDeps['devices']
  account?: () => string | null
  relayPreference?: () => string
  hostsKnown?: () => Promise<boolean>
  hostsChanged?: () => void
  changed?: () => void
  relayReconnect?: () => void
  relayTokenReady?: () => Promise<void>
}) {
  const hostsChanged = vi.fn(options?.hostsChanged ?? (() => {}))
  const changed = vi.fn(options?.changed ?? (() => {}))
  const relayTokenReady = vi.fn(options?.relayTokenReady ?? (async () => {}))
  const host = new RemoteHost({
    fileTransferEvent: options?.fileTransferEvent,
    userDataPath: '/tmp/kettu-test',
    appVersion: '0.1.82',
    relayUrl: 'https://relay.kettu.test',
    pushUrl: 'https://push.kettu.test',
    identity: vi.fn(async () => ({ privateKey: 'host-key', plainText: false })),
    newIdentity: vi.fn(async () => {}),
    relayKey: vi.fn(async () => ({ privateKey: 'relay-key', plainText: false })),
    newRelayKey: vi.fn(async () => {}),
    resetDeviceKey: options?.resetDeviceKey,
    deviceKey:
      options?.deviceKey ??
      vi.fn(async () => ({
        privateKey: Buffer.alloc(32, 7).toString('base64'),
        plainText: false,
      })),
    devicePlatform: options?.devicePlatform ?? vi.fn(async () => 'macOS 27.0'),
    hostsKnown: options?.hostsKnown ?? vi.fn(async () => false),
    hostName: () => 'Test Host',
    devices:
      options?.devices ??
      vi.fn(async () => ({
        list: () => [],
        remove: async () => false,
        rename: async () => false,
        activity: () => [],
        flush: async () => {},
      })),
    direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
    terminal: () => true,
    relay: options?.relay ?? (() => ({ enabled: true, own: null })),
    useOwnRelay: vi.fn(),
    discoverable: () => false,
    ...(options?.account ? { account: options.account } : {}),
    ...(options?.relayPreference ? { relayPreference: options.relayPreference } : {}),
    relayTokenReady,
    relayReconnect: options?.relayReconnect,
    openPort: () => null,
    computerLive: options?.computerLive,
    openTerminalPort: () => null,
    hostsChanged,
    changed,
  })
  return { host, hostsChanged, changed, relayTokenReady }
}

async function flushChanges(host: InstanceType<typeof RemoteHost>): Promise<void> {
  await (host as unknown as { changes: Promise<void> }).changes
}

it.each(['missing', 'unreadable', 'offline'] as const)(
  'says what is wrong when an upload that never began is tried again (%s)',
  async (cause) => {
    const unreadable = cause === 'unreadable'
    if (unreadable && (process.platform === 'win32' || process.getuid?.() === 0)) return
    const dir = await mkdtemp(join(tmpdir(), 'upload-again-'))
    const localPath = join(dir, 'note.txt')
    const items: RemoteTransferItem[] = []
    const { host } = createRemoteHost({ fileTransferEvent: (item) => items.push(item) })
    const open = vi.fn(async () => {
      throw Object.assign(new Error('Offline'), { code: 'unavailable' })
    })
    try {
      await host.setEnabled(true)
      const child = fakeHosts.instances[0]!
      const jobs = new TransferJobs({
        open,
        readyRelay: async () => {},
        routeOf: () => null,
        changed: (item) => child.emit({ type: 'remote-host:file-transfer-event', item }),
        log: () => {},
      })
      /** Runs in the remote host what the app just asked of it, and gives how it ended. */
      const ended = async () => {
        const message = child.posted.at(-1)!
        if (message.type !== 'remote-host:file-transfer-start') throw new Error('Nothing started')
        await jobs.start(message)
        return items.at(-1)
      }
      const op = { kind: 'push-file', localPath, name: 'note.txt' } as const
      expect(host.startFileTransfer({ transferId: 'up', hostId: 'pc', op })).toBe(true)
      // Gone before the first read, so nothing is known of the file yet.
      expect(await ended()).toMatchObject({ state: 'error', failure: 'unreachable' })
      expect(open).not.toHaveBeenCalled()

      if (cause !== 'missing') await writeFile(localPath, 'hello')
      if (unreadable) await chmod(localPath, 0)
      const failures = { missing: 'not_found', unreadable: 'no_access', offline: 'unreachable' }
      for (let again = 1; again <= 2; again++) {
        expect(host.retryFileTransfer('up')).toBe(true)
        expect(await ended()).toMatchObject({ state: 'error', failure: failures[cause] })
        expect(open).toHaveBeenCalledTimes(cause === 'offline' ? again : 0)
      }
    } finally {
      await host.setEnabled(false)
      await rm(dir, { recursive: true, force: true })
    }
  },
)

it.each([true, false])(
  'reports clipboard uploads only after remote delivery (success %s)',
  async (success) => {
    const dir = await mkdtemp(join(tmpdir(), 'clip-tray-'))
    const file = join(dir, 'sample')
    const items: RemoteTransferItem[] = []
    const { host } = createRemoteHost({ fileTransferEvent: (item) => items.push(item) })
    try {
      await host.setEnabled(true)
      await writeFile(file, 'content')
      const child = fakeHosts.instances[0]!
      const shelf = new FileShelf({
        data: () => dir,
        downloads: () => dir,
        read: async () => [file],
        write: async () => {},
        mark: async () => {},
        show() {},
      })
      const page = new PageFiles(shelf, host)
      const start = async (viewer: number, token: string) => {
        const selection = await page.request(viewer, { op: 'inspect', hostId: 'h' }, [file])
        if (!selection || typeof selection === 'string' || !('source' in selection))
          throw Error('No selection')
        const from = child.posted.length
        const ready = page.request(viewer, { op: 'transfer', token, hostId: 'h', ...selection })
        const job = () =>
          child.posted.slice(from).find((m) => m.type === 'remote-host:file-transfer-start')
        await vi.waitFor(() => expect(job()).toBeDefined())
        return { ready, id: job()!.transferId }
      }
      const token = '9'.repeat(32)
      const { ready, id } = await start(1, token)
      const item: RemoteTransferItem = {
        id,
        state: 'done',
        hostId: 'h',
        direction: 'upload',
        kind: 'file',
        name: 'sample',
        bytesDone: 7,
        bytesTotal: 7,
        startedAt: 1,
        updatedAt: 2,
        savedPath: join(dir, 'stage'),
      }
      child.emit({ type: 'remote-host:file-transfer-event', item })
      expect(await ready).toBe('done')
      const pending = { id, state: 'running', phase: 'verifying', cancelable: false }
      expect.soft(items.at(-1)).toMatchObject(pending)

      // The other window still has a cancellable upload to the same host.
      const other = await start(2, '8'.repeat(32))
      child.emit({
        type: 'remote-host:file-transfer-event',
        item: { ...item, id: other.id, state: 'running', bytesDone: 1 },
      })
      expect(items.at(-1)).not.toMatchObject({ cancelable: false })
      host.cancelFileTransfer(id)
      expect(await page.request(1, { op: 'cancel', token })).toBe('failed')
      host.cancelFileTransfer(other.id)
      expect(await other.ready).toBe('cancelled')
      expect(items.at(-1)).toMatchObject({ id: other.id, state: 'cancelled' })
      expect.soft(items.filter((i) => i.id === id).at(-1)).toMatchObject(pending)
      const cancels = child.posted.filter((m) => m.type === 'remote-host:file-transfer-cancel')
      expect
        .soft(cancels)
        .toEqual([{ type: 'remote-host:file-transfer-cancel', transferId: other.id }])
      await page.request(1, { op: 'settle', token, success })
      expect.soft(items.at(-1)).toMatchObject({ id, state: success ? 'done' : 'error' })
      expect(JSON.stringify(items)).not.toContain(dir)
      expect(host.retryFileTransfer(id)).toBe(false)
    } finally {
      await host.setEnabled(false)
      await rm(dir, { recursive: true, force: true })
    }
  },
)

it.each(['deliver', 'full', 'cancel', 'clear', 'dismiss', 'late'] as const)(
  'finalizes clipboard download events on %s',
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), 'clip-get-'))
    const items: RemoteTransferItem[] = []
    const { host } = createRemoteHost({ fileTransferEvent: (item) => items.push(item) })
    const resume = Promise.withResolvers<void>(),
      marking = Promise.withResolvers<void>()
    const mark = async () => {
      marking.resolve()
      await resume.promise
      if (mode === 'full') throw Object.assign(Error('full'), { code: 'ENOSPC' })
    }
    const destination = join(dir, 'received')
    const written = vi.fn(async () => {})
    const page = new PageFiles(
      new FileShelf({
        data: () => dir,
        downloads: () => destination,
        read: async () => [],
        write: written,
        sequence: async () => 7,
        mark,
        show() {},
      }),
      host,
    )
    try {
      await host.setEnabled(true)
      const child = fakeHosts.instances[0]!
      const token = '1'.repeat(32)
      const task = page.request(1, {
        op: 'transfer',
        hostId: 'h',
        token,
        offer: { kind: 'files', count: 1, names: ['a'], total: 1 },
      })
      const job = () => child.posted.find((m) => m.type === 'remote-host:file-transfer-start')
      await vi.waitFor(() => expect(job()).toBeDefined())
      const { op, transferId: id } = job()!
      if (op.kind !== 'pull-file') throw Error('Missing download')
      const retry = mode === 'clear' || mode === 'dismiss'
      await writeFile(op.destPath, 'x')
      const item: RemoteTransferItem = {
        id,
        state: retry ? 'error' : 'done',
        hostId: 'h',
        direction: 'download',
        kind: 'file',
        name: 'a',
        bytesDone: 1,
        bytesTotal: 1,
        startedAt: 1,
        updatedAt: 2,
        savedPath: op.destPath,
        ...(retry ? { failure: 'unreachable' as const } : {}),
      }
      if (mode === 'late') {
        child.emit({ type: 'remote-host:file-transfer-event', item: { ...item, state: 'running' } })
        await page.request(1, { op: 'cancel', token })
      }
      child.emit({ type: 'remote-host:file-transfer-event', item })
      if (mode === 'late') {
        expect(await task).toBe('cancelled')
        expect.soft(items.at(-1)?.state).toBe('cancelled')
        expect(JSON.stringify(items)).not.toContain(op.destPath)
        expect(written).not.toHaveBeenCalled()
        return
      }
      if (retry) {
        expect(items.at(-1)).toMatchObject({ state: 'error', retryable: true })
        if (mode === 'clear') host.cancelFileTransfer(id)
        else await page.request(1, { op: 'cancel', token })
      } else {
        await marking.promise
        expect(items.at(-1)).toMatchObject({ state: 'running', phase: 'verifying' })
        expect(items.at(-1)).not.toMatchObject({ cancelable: false })
        if (mode === 'cancel') host.cancelFileTransfer(id)
        resume.resolve()
      }
      const result = await task
      expect(JSON.stringify(items)).not.toContain(op.destPath)
      if (mode === 'deliver') {
        expect(items.at(-1)).toMatchObject({ state: 'done', savedPath: join(destination, 'a') })
        expect(result).toBe('done')
        expect(written).toHaveBeenCalledOnce()
        host.cancelFileTransfer(id)
        expect(
          child.posted.some(
            (m) => m.type === 'remote-host:file-transfer-cancel' && m.transferId === id,
          ),
        ).toBe(false)
      } else {
        expect(written).not.toHaveBeenCalled()
        if (mode === 'full')
          expect(items.at(-1)).toMatchObject({
            state: 'error',
            failure: 'disk_full',
            retryable: false,
          })
        else {
          expect(result).toBe('cancelled')
          if (mode !== 'clear') expect(items.at(-1)?.state).toBe('cancelled')
        }
      }
      expect(host.retryFileTransfer(id)).toBe(false)
      expect(
        child.posted.filter(
          (m) => m.type === 'remote-host:file-transfer-cancel' && m.transferId === id,
        ).length,
      ).toBeLessThanOrEqual(1)
    } finally {
      resume.resolve()
      page.close(1)
      await host.setEnabled(false)
      await rm(dir, { recursive: true, force: true })
    }
  },
)

describe('online expiry snapshots', () => {
  it('seeds a newly started server once with the latest withdrawal and no push', async () => {
    const { host } = createRemoteHost()
    const item = { group: expiryKey('profile'), key: expiryKey('stop'), agentId: 'codex' as const }
    host.adminEvent({ type: 'attention', attention: expiryMessage([item], 'en') }, null)
    const event = { type: 'attention', attention: expiryMessage([], 'en') } as const
    host.adminEvent(event, null)
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const status = {
      type: 'remote-host:status',
      status: {
        publicKey: Buffer.alloc(32, 5).toString('base64'),
        plainTextKey: false,
        devices: [],
        online: [],
        refused: 0,
        direct: { state: 'off' },
        relays: [],
      },
    } satisfies RemoteHostToMain
    child.emit(status)
    child.emit(status)
    expect(
      child.posted.filter(
        (m) => m.type === 'remote-host:admin-event' || m.type === 'remote-host:attention',
      ),
    ).toEqual([{ type: 'remote-host:admin-event', deviceId: null, event }])
    await host.stop()
  })
})

describe('private window ports', () => {
  it('returns an explicit denial, transfers only an authorized live window port and closes failed transfers', async () => {
    const port = new FakeMessagePortMain()
    const connect = vi.fn(() => port as unknown as Electron.MessagePortMain)
    const unavailable = vi.fn<
      () => 'remote_disabled' | 'locked' | null | Promise<'remote_disabled' | 'locked' | null>
    >(() => 'remote_disabled')
    const { host } = createRemoteHost({ computerLive: { connect, unavailable } })
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const binding = {
      deviceId: 'a'.repeat(32),
      sessionId: 'session',
      livePortId: '12345678-1234-4234-8123-123456789abc',
    }
    const request = { type: 'remote-host:open-computer-live' as const, requestId: 1, binding }
    child.emit(request)
    expect(connect).not.toHaveBeenCalled()
    expect(child.posted.at(-1)).toEqual({ type: 'remote-host:port', requestId: 1 })
    expect(child.postedTransfers.at(-1)?.[0]).toMatchObject({
      received: [
        {
          type: 'status',
          state: { state: 'unavailable', reason: 'remote_disabled', rev: 1, retryable: false },
        },
      ],
    })
    unavailable.mockReturnValue(null)
    child.emit({ ...request, requestId: 2, binding: { ...binding, livePortId: '' } })
    expect(connect).not.toHaveBeenCalled()
    child.emit({ ...request, requestId: 3 })
    expect(connect).toHaveBeenCalledWith(binding)
    expect(child.postedTransfers.at(-1)).toEqual([port])
    child.nextPostResult = false
    child.emit({ ...request, requestId: 4 })
    expect(port.closed).toBe(true)
    child.nextPostResult = true
    unavailable.mockReturnValue(Promise.resolve('locked'))
    child.emit({ ...request, requestId: 5 })
    await Promise.resolve()
    await Promise.resolve()
    expect(child.posted.at(-1)).toEqual({ type: 'remote-host:port', requestId: 5 })
    expect(child.postedTransfers.at(-1)?.[0]).toMatchObject({
      received: [
        {
          type: 'status',
          state: { state: 'unavailable', reason: 'locked', rev: 1, retryable: false },
        },
      ],
    })
    unavailable.mockReturnValue(Promise.reject(new Error('probe failed')))
    child.emit({ ...request, requestId: 6 })
    await Promise.resolve()
    await Promise.resolve()
    expect(child.postedTransfers.at(-1)?.[0]).toMatchObject({
      received: [
        {
          type: 'status',
          state: { state: 'unavailable', reason: 'locked', rev: 1, retryable: false },
        },
      ],
    })
    await host.stop()
  })
})

it('keeps a rename when a stopped server retries its activity write after serving resumes', async () => {
  const userDataPath = await tempFolder('device-activity-')
  const file = join(userDataPath, 'remote', 'activity.json')
  const devices = await DeviceStore.load(userDataPath, () => {})
  const { id } = (await devices.add({
    publicKey: Buffer.alloc(32, 8).toString('base64'),
    name: 'Phone',
    kind: 'ios',
    model: '',
    platform: 'iOS',
  }))!
  const first = await ActivityLog.load(userDataPath, () => {})
  const load = vi.spyOn(ActivityLog, 'load').mockResolvedValueOnce(first)
  const listeners = new Set(process.listeners('unhandledRejection'))
  const privateKey = Buffer.alloc(32, 7).toString('base64')
  let send!: (message: MainToRemoteHost) => void
  const ready = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<void>()
  const renamed = Promise.withResolvers<boolean>()
  const done = Promise.withResolvers<void>()
  vi.useFakeTimers()
  try {
    startRemoteHost(
      {
        onMessage: (listener) => (send = listener),
        send(message) {
          if (message.type === 'remote-host:ready') ready.resolve()
          if (message.type === 'remote-host:device-renamed') renamed.resolve(message.renamed)
          if (message.type === 'remote-host:stop-serving') {
            if (message.requestId === 1) stopped.resolve()
            else done.resolve()
          }
        },
      },
      { openAgentPort: async () => null, openTerminalPort: async () => null },
    )
    send({
      type: 'remote-host:init',
      userDataPath,
      hostName: 'Desktop',
      platform: 'darwin',
      locale: 'en',
      terminal: true,
      appVersion: '0.2.17',
      privateKey,
      plainTextKey: false,
    })
    await ready.promise
    const unblock = blockFileWrites(file)
    first.opened(id)
    first.closed(id)
    send({ type: 'remote-host:stop-serving', requestId: 1 })
    await stopped.promise
    // The same process stays alive for outgoing connections. Block retries at 5 and 15s.
    await vi.advanceTimersByTimeAsync(19_000)
    unblock()
    send({
      type: 'remote-host:serve',
      privateKey,
      plainTextKey: false,
      direct: { enabled: false, web: false, port: null, addresses: [] },
    })
    send({ type: 'remote-host:rename-device', id, name: 'Office', requestId: 2 })
    expect(await renamed.promise).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    await inWriteTurn(file, async () => expect(await readFile(file, 'utf8')).toContain('Office'))
    await vi.advanceTimersByTimeAsync(15_500)
    send({ type: 'remote-host:stop-serving', requestId: 3 })
    await done.promise
    const reloaded = await inWriteTurn(file, () => ActivityLog.load(userDataPath, () => {}))
    expect(reloaded.list(id)).toMatchObject([
      { kind: 'renamed', from: 'Phone', to: 'Office' },
      { kind: 'connected' },
    ])
  } finally {
    vi.useRealTimers()
    clearBlockedFileWrites()
    load.mockRestore()
    for (const listener of process.listeners('unhandledRejection')) {
      if (!listeners.has(listener)) process.off('unhandledRejection', listener)
    }
  }
})

it('recovers only unwritten local activity on exit after the server takes over', async () => {
  const dir = await tempFolder('local-activity-')
  const file = join(dir, 'remote', 'activity.json')
  const devices = await DeviceStore.load(dir, () => {})
  const { id } = (await devices.add({
    publicKey: Buffer.alloc(32, 8).toString('base64'),
    name: 'Phone',
    kind: 'ios',
    model: '',
    platform: 'iOS',
  }))!
  const { host } = createRemoteHost({ devices: () => loadStoredDevices(dir, () => {}) })
  vi.useFakeTimers()
  try {
    await host.setEnabled(false)
    expect(await host.renameDevice(id, 'Desk')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    const unblock = blockFileWrites(file)
    expect(await host.renameDevice(id, 'Office')).toBe(true)
    await host.setEnabled(true)
    unblock()
    await vi.advanceTimersByTimeAsync(1)
    const served = await ActivityLog.load(dir, () => {})
    served.opened(id)
    await served.flush()
    await vi.advanceTimersByTimeAsync(15_000)
    await host.stop()
    const reloaded = await ActivityLog.load(dir, () => {})
    expect(reloaded.list(id)).toMatchObject([
      { kind: 'connected' },
      { kind: 'renamed', from: 'Desk', to: 'Office' },
      { kind: 'renamed', from: 'Phone', to: 'Desk' },
    ])
  } finally {
    vi.useRealTimers()
    clearBlockedFileWrites()
  }
})

describe('two-way pairing with remote access off', () => {
  it('keeps the local prompt name across a peer rename and a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'paired-desktop-'))
    try {
      const log = () => {}
      const devices = await DeviceStore.load(dir, log)
      const paired = (await devices.add({
        publicKey: Buffer.alloc(32, 8).toString('base64'),
        name: 'Laptop',
        kind: 'desktop',
        model: '',
        platform: 'macOS',
      }))!
      const stored = await loadStoredDevices(dir, log)
      expect(await stored.rename(paired.id, 'Office')).toBe(true)
      expect(await stored.rename(paired.id, 'Unexpected', 'device')).toBe(true)
      await stored.flush()
      const reloaded = await loadStoredDevices(dir, log)
      expect(reloaded.list()[0]).toMatchObject({ name: 'Unexpected', pairingName: 'Office' })
      await reloaded.flush()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears only the linked device and the revoked host when its peer removes us', async () => {
    const hostId = 'a'.repeat(32)
    const device = {
      id: 'b'.repeat(32),
      publicKey: Buffer.alloc(32, 1).toString('base64'),
      name: 'Studio',
      platform: 'macOS',
      model: '',
      kind: 'desktop',
      account: null,
      addedAt: 1,
      lastConnectedAt: null,
      twoWayHostId: hostId,
    }
    const devices = [device]
    const { host } = createRemoteHost({
      hostsKnown: async () => true,
      devices: async () => ({
        list: () => [...devices],
        remove: async (id) => id === device.id && !!devices.pop(),
        rename: async () => false,
        activity: () => [],
        flush: async () => {},
      }),
    })
    await host.setEnabled(false)
    const child = fakeHosts.instances[0]!
    child.emit({ type: 'remote-host:two-way-revoked', hostId: 'c'.repeat(32) })
    await flushChanges(host)
    expect(host.devices).toEqual([device])
    child.emit({ type: 'remote-host:two-way-revoked', hostId })
    await flushChanges(host)
    expect(host.devices).toEqual([])
    expect(child.posted.filter((m) => m.type === 'remote-host:remove-host')).toEqual([
      { type: 'remote-host:remove-host', id: hostId, ifRemoved: true },
    ])
    await host.stop()
  })
})

describe('RemoteHost relay credentials', () => {
  it('does not hand a previous account to a restarted remote host', async () => {
    let account = 'one'
    const { host } = createRemoteHost({ account: () => account })
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    host.setToken('access', 'relay', { a: { token: 'node', expiresAt: Date.now() + 60_000 } })
    expect(child.config.initMessage(0, false)).toMatchObject({ relay: { relayToken: 'relay' } })
    account = 'two'
    host.accountChanged()
    expect(child.config.initMessage(0, false)).toMatchObject({
      account,
      relay: { token: null, relayToken: null, nodeTokens: {} },
    })
    await host.stop()
  })
})

describe('RemoteHost liveActivity lifecycle', () => {
  it('forwards only new, still pending task notices once when remote access starts or restarts', async () => {
    const { host } = createRemoteHost()
    const tell = (taskId: string) =>
      host.attention({
        type: 'host:attention',
        kind: 'task-needs-you',
        taskId,
        sessionId: 'step',
        title: 'Review',
        body: 'Ship',
      })
    const task = { status: 'running', title: 'Ship', told: true } as const
    const snapshot = {
      running: [],
      error: [],
      ended: [],
      waitingMeta: {},
      limit: null,
      follow: { bySession: {}, tasks: { disabled: task, active: task } },
    }
    tell('disabled')
    const starting = host.setEnabled(true)
    tell('answered')
    tell('active')
    host.setLiveActivity(snapshot)
    tell('newer')
    await starting
    const child = fakeHosts.instances[0]!
    const status = {
      type: 'remote-host:status',
      status: {
        publicKey: Buffer.alloc(32, 5).toString('base64'),
        plainTextKey: false,
        devices: [],
        online: [],
        refused: 0,
        direct: { state: 'off' },
        relays: [],
      },
    } satisfies RemoteHostToMain
    child.emit(status)
    child.emit(status)
    child.nextPostResult = false
    tell('restarting')
    child.config.onExit?.(false)
    child.emit(status)
    child.emit(status)
    expect(child.posted.filter((m) => m.type === 'remote-host:attention')).toMatchObject([
      { attention: { ofTask: 'active' } },
      { attention: { ofTask: 'newer' } },
      { attention: { ofTask: 'restarting' } },
    ])
    await host.stop()
  })

  it('excludes offline quota pauses from the first report and count after a switch', async () => {
    let account = 'one'
    const { host } = createRemoteHost({ account: () => account })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      await host.setEnabled(false)
      const activity = {
        running: [],
        error: [],
        ended: [],
        waitingMeta: {},
        limit: {
          limitAccount: account,
          agentId: 'codex',
          label: 'Window',
          planLabel: 'First plan',
          pausedAt: 900,
          pausedSessions: 1,
        },
      }
      // No report was built for the first account while remote access was off.
      account = 'two'
      host.accountChanged()
      clock.mockReturnValue(1200)
      await host.setEnabled(true)
      const child = fakeHosts.instances.at(-1)!
      host.setLiveActivity(activity)
      expect(child.posted.at(-1)).toMatchObject({ activity: { limit: null } })
      expect(child.config.initMessage(0, false)).toMatchObject({
        account,
        liveActivity: { limit: null },
      })

      const limit = {
        ...activity.limit,
        limitAccount: account,
        planLabel: 'Second plan',
        pausedAt: 1300,
      }
      clock.mockReturnValue(1400)
      host.setLiveActivity({
        ...activity,
        limit: { ...limit, pausedSessions: 3, pauseTimes: [900, 1100, 1300] },
      })
      expect(child.config.initMessage(0, false)).toMatchObject({
        account,
        liveActivity: { limit: { ...limit, pausedSessions: 2, pauseTimes: [1100, 1300] } },
      })
    } finally {
      clock.mockRestore()
      await host.stop()
    }
  })

  it('keeps a cached quota pause out of a new account after a remote host restart', async () => {
    let account = 'one'
    const { host } = createRemoteHost({ account: () => account })
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const activity = {
      running: [],
      error: [],
      ended: [],
      waitingMeta: { task: { agentId: 'codex', title: 'Task', since: 1 } },
      limit: {
        limitAccount: account,
        agentId: 'codex',
        label: 'Window',
        planLabel: 'First plan',
        pausedAt: Date.now(),
        pausedSessions: 1,
      },
    }
    host.setLiveActivity(activity)
    expect(child.config.initMessage(0, false)).toMatchObject({ account, liveActivity: activity })
    account = 'two'
    host.accountChanged()
    const safe = { ...activity, limit: null }
    expect(child.config.initMessage(0, false)).toMatchObject({ account, liveActivity: safe })
    // An unrelated host update can repeat the same pause after the restart.
    host.setLiveActivity(activity)
    expect(child.posted.at(-1)).toEqual({ type: 'remote-host:live-activity', activity: safe })
    await host.stop()
  })

  it('clears cached liveActivity on setEnabled(false) and drops late updates while disabled', () => {
    const posted: MainToRemoteHost[] = []
    const host = new RemoteHost({
      userDataPath: '/tmp/kettu-test',
      appVersion: '0.1.64',
      relayUrl: 'https://relay.kettu.test',
      pushUrl: 'https://push.kettu.test',
      identity: vi.fn(),
      relayIdentity: vi.fn(),
      deviceKey: vi.fn(),
      devicePlatform: vi.fn(),
      hostsKnown: vi.fn(async () => false),
      hostName: () => 'Test Host',
      devices: vi.fn(),
      direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
      terminal: () => true,
      relay: () => ({ enabled: false }) as never,
      discoverable: () => false,
      openPort: () => null,
      openTerminalPort: () => null,
    } as never)

    const internal = host as unknown as {
      enabled: boolean
      host: { post(message: MainToRemoteHost): void } | null
      liveActivity: unknown
      reconcile: () => Promise<void>
      initMessage: () => MainToRemoteHost
    }
    internal.host = { post: (message) => posted.push(message) }
    internal.reconcile = () => Promise.resolve()

    const activity = {
      updatedAt: 1_000,
      running: 1,
      waiting: 0,
      unread: 0,
      runningSessions: [],
      recentFinished: [],
      recentErrors: [],
      limits: [],
    } as unknown as Extract<MainToRemoteHost, { type: 'remote-host:live-activity' }>['activity']

    // While enabled, liveActivity is cached, forwarded, and included in initMessage.
    void host.setEnabled(true)
    host.setLiveActivity(activity)
    expect(internal.liveActivity).toBe(activity)
    expect(posted).toEqual([{ type: 'remote-host:live-activity', activity }])
    const initWhileOn = internal.initMessage()
    expect(initWhileOn.type === 'remote-host:init' && initWhileOn.liveActivity).toEqual(activity)

    // Disabling clears cached liveActivity and ignores any late in-flight update.
    posted.length = 0
    void host.setEnabled(false)
    expect(internal.liveActivity).toBeNull()
    host.setLiveActivity(activity)
    expect(internal.liveActivity).toBeNull()
    expect(posted).toEqual([])

    // Re-enabling starts without any stale liveActivity until AgentHost pushes a fresh snapshot.
    void host.setEnabled(true)
    const initAfterReEnable = internal.initMessage()
    expect(
      initAfterReEnable.type === 'remote-host:init' && initAfterReEnable.liveActivity,
    ).toBeUndefined()
  })
})

describe('desktop daemon grant IPC', () => {
  async function setup(confirm = false) {
    let login = 1
    let active = true
    const retries: (DaemonRetry | undefined)[] = []
    const modes: string[] = []
    const ready: boolean[] = []
    const accepted: boolean[] = []
    const replies: MainToRemoteHost[] = []
    const bytes = new Uint8Array(32).fill(7)
    const publicKey = Buffer.from(bytes).toString('base64')
    const hostId = await deviceId(bytes)
    const remote = new RemoteHost({
      account: () => 'alice',
      daemonLogin: () => login,
      deviceKey: async () => ({}),
      devicePlatform: async () => 'test',
      grantDaemon: async (
        _target: DaemonTarget,
        mode: string,
        connected: () => Promise<boolean>,
        retry?: DaemonRetry,
        options?: { deadline: number; confirm?: (reason: 'request_revoked') => Promise<boolean> },
      ) => {
        retries.push(retry)
        modes.push(mode)
        ready.push(await connected())
        if (confirm) accepted.push((await options?.confirm?.('request_revoked')) ?? false)
        return { ok: false, reason: 'failed' }
      },
    } as unknown as RemoteHostDeps)
    const internal = remote as unknown as {
      host: { post(message: MainToRemoteHost): boolean }
      serving: boolean
      hostList: unknown[]
      reconcile(): Promise<void>
      receive(host: unknown, message: RemoteHostToMain): void
      answerDaemonGrant(host: unknown, message: RemoteHostToMain): Promise<void>
    }
    internal.reconcile = async () => {}
    const host = (internal.host = {
      post(message: MainToRemoteHost) {
        replies.push(message)
        if (message.type === 'remote-host:daemon-probe') {
          const { requestId, grantId } = message
          queueMicrotask(() =>
            internal.receive(host, {
              type: 'remote-host:daemon-ready',
              requestId,
              grantId,
              ready: active,
            }),
          )
        }
        return true
      },
    })
    remote.accountChanged()
    const target: DaemonTarget = {
      hostId,
      publicKey,
      epoch: remote.daemonEpoch!,
      clientInfo: { kind: 'daemon', name: 'box', version: null, os: 'test', arch: 'x64' },
    }
    let grantId = 0
    const grant = (edit: Partial<DaemonTarget>) =>
      internal.answerDaemonGrant(host, {
        type: 'remote-host:daemon-grant',
        grantId: ++grantId,
        deadline: Date.now() + 100_000,
        target: { ...target, ...edit },
      })
    const link = pairingLink({
      version: 1,
      hostKey: bytes,
      secret: new Uint8Array(32),
      addresses: [{ host: '127.0.0.1', port: 1234 }],
    })
    return {
      grant,
      replies,
      accepted,
      link,
      remote,
      internal,
      modes,
      retries,
      ready,
      hostId,
      publicKey,
      disconnect: () => {
        active = false
      },
      relogin: () => {
        login++
        remote.accountChanged()
      },
    }
  }

  describe('review boundaries', () => {
    it('waits for the durable manual removal answer, including a failed save', async () => {
      const h = await setup()
      h.internal.serving = true
      const removal = h.remote.removeDevice('test')
      await Promise.resolve()
      await Promise.resolve()
      const sent = h.replies.find((msg) => msg.type === 'remote-host:remove-device')
      expect(typeof sent?.requestId).toBe('number')
      h.internal.receive(h.internal.host, {
        type: 'remote-host:device-removed',
        requestId: sent!.requestId,
        removed: false,
      })
      expect(await removal).toBe(false)
    })

    it.each(['accept', 'reject', 'expired', 'closed', 'login', 'disconnect'])(
      'binds one reapproval to the live task on %s',
      async (action) => {
        const h = await setup(true)
        let challenge: { approvalId: string; expiresAt: number } | undefined
        const pairId = (await h.remote.pairHost(
          h.link,
          'model',
          (_id, p) => {
            if (p.state === 'reapproval_required') {
              challenge = p
              expect(p.signedIn).toBe(false)
              expect(p.hostFingerprint === h.publicKey).toBe(false)
              expect(p.accountLabel.includes('alice')).toBe(false)
            }
          },
          undefined,
          () => true,
          beginDaemonPairing(h.remote.daemonEpoch!),
        ))!
        const running = h.grant({ pairId })
        await vi.waitFor(() => expect(challenge !== undefined || h.accepted.length > 0).toBe(true))
        expect(!!challenge).toBe(true)
        const id = challenge!.approvalId
        expect(h.remote.answerReapproval(pairId, 'incorrect', true)).toBe(false)
        if (action === 'login') h.relogin()
        if (action === 'closed') h.remote.closeHostPairing(pairId)
        if (action === 'disconnect') h.disconnect()
        const clock =
          action === 'expired'
            ? vi.spyOn(Date, 'now').mockReturnValue(challenge!.expiresAt + 1)
            : null
        try {
          h.remote.answerReapproval(pairId, id, action !== 'reject')
          expect(h.remote.answerReapproval(pairId, id, true)).toBe(false)
          await running
          expect(h.accepted).toEqual([action === 'accept'])
        } finally {
          clock?.mockRestore()
        }
      },
    )
  })

  describe('pair retry', () => {
    it.each(['link', 'ssh'])(
      'keeps a main-owned %s operation on one verified live task',
      async (kind) => {
        const h = await setup()
        const retry = beginDaemonPairing(h.remote.daemonEpoch!)
        let active = true
        const open = () =>
          kind === 'link'
            ? h.remote.pairHost(
                h.link,
                'model',
                () => {},
                undefined,
                () => active,
                retry,
              )
            : h.remote.addSshHost(
                { target: 'synthetic', sshPort: 22 },
                'model',
                () => {},
                () => active,
                retry,
              )
        const pairId = (await open())!
        await h.grant({ pairId })
        await h.grant({ pairId })
        expect(h.retries).toHaveLength(1)
        expect(h.retries[0] === retry).toBe(true)
        const cancelled = (await open())!
        active = false
        await h.grant({ pairId: cancelled })
        active = true
        const stale = (await open())!
        h.relogin()
        await h.grant({ pairId: stale, epoch: h.remote.daemonEpoch! })
        expect(h.retries).toHaveLength(1)
      },
    )

    it('does not take a retry from the child, backfill, address update or SSH without an Add proof', async () => {
      const h = await setup()
      h.internal.hostList = [
        {
          id: h.hostId,
          publicKey: h.publicKey,
          addedAt: 1,
          removed: false,
          connection: { state: 'online', features: ['account-attach'] },
        },
      ]
      const forged = { publicKey: h.publicKey, retry: beginDaemonPairing(h.remote.daemonEpoch!) }
      await h.grant(forged)
      const pairId = (await h.remote.pairHost(
        h.link,
        'model',
        () => {},
        h.hostId,
        () => true,
        forged.retry,
      ))!
      await h.grant({ ...forged, pairId })
      const ssh = (await h.remote.addSshHost({ target: 'synthetic' }, 'model', () => {}))!
      await h.grant({ ...forged, pairId: ssh })
      expect(h.retries).toEqual([undefined, undefined, undefined])
    })
  })

  it('rejects unrelated keys, unknown tasks and closed link pairings', async () => {
    const h = await setup()
    const pairId = (await h.remote.pairHost(h.link, 'model', () => {}))!
    const other = new Uint8Array(32).fill(2)
    await h.grant({ pairId: pairId + 1 })
    await h.grant({
      pairId,
      publicKey: Buffer.from(other).toString('base64'),
      hostId: await deviceId(other),
    })
    await h.grant({ pairId, hostId: 'not-the-key' })
    await h.grant({ pairId, publicKey: '' })
    h.remote.closeHostPairing(pairId)
    await h.grant({ pairId })
    expect(h.modes).toEqual([])
  })

  it.each(['link', 'ssh'])('binds a single grant to an active %s task', async (kind) => {
    const h = await setup()
    const id =
      kind === 'link'
        ? await h.remote.pairHost(h.link, 'model', () => {})
        : await h.remote.addSshHost({ target: 'synthetic' }, 'model', () => {})
    await h.grant({ pairId: id! })
    await h.grant({ pairId: id! })
    expect(h.modes).toEqual(['new'])
    expect(h.ready).toEqual([true])
  })

  it('requires an online known host with the same key and a live probe for backfill', async () => {
    const h = await setup()
    await h.grant({})
    const entry = {
      id: h.hostId,
      publicKey: h.publicKey,
      addedAt: 1,
      removed: false,
      connection: { state: 'offline', features: ['account-attach'] },
    }
    h.internal.hostList = [entry]
    await h.grant({})
    entry.connection.state = 'online'
    entry.removed = true
    await h.grant({})
    entry.removed = false
    h.disconnect()
    await h.grant({})
    expect(h.modes).toEqual(['existing'])
    expect(h.ready).toEqual([false])
  })

  it('invalidates an active SSH task on same-account re-login', async () => {
    const h = await setup()
    const id = await h.remote.addSshHost({ target: 'synthetic' }, 'model', () => {})
    h.relogin()
    await h.grant({ pairId: id! })
    await h.grant({ pairId: id!, epoch: h.remote.daemonEpoch! })
    expect(h.modes).toEqual([])
  })
})

describe('RemoteHost disconnects', () => {
  interface Internal {
    enabled: boolean
    serving: boolean
    identity: { privateKey: string; plainText: boolean } | null
    host: { state: string; post(message: MainToRemoteHost): boolean } | null
    initMessage(): MainToRemoteHost
  }
  const id = '0123456789abcdef0123456789abcdef'

  it("passes the owner's disconnect of a device on only while it serves devices", () => {
    const { host } = createRemoteHost()
    const internal = host as unknown as Internal
    const posted: MainToRemoteHost[] = []
    internal.host = { state: 'ready', post: (message) => posted.push(message) > 0 }
    expect(host.disconnectDevice(id)).toBe(false)
    expect(posted).toEqual([])
    internal.serving = true
    expect(host.disconnectDevice(id)).toBe(true)
    expect(posted).toEqual([{ type: 'remote-host:disconnect-device', id }])
  })

  it('keeps a paired computer disconnected over a restart and lets its owner reconnect it', async () => {
    const relayReconnect = vi.fn()
    const { host } = createRemoteHost({ hostsKnown: async () => true, relayReconnect })
    await host.setEnabled(false)
    await flushChanges(host)
    const fake = fakeHosts.instances.at(-1)!
    const known = {
      id,
      publicKey: Buffer.alloc(32, 3).toString('base64'),
      name: 'Studio',
      platform: 'darwin' as const,
      version: '0.1.96',
      addresses: [],
      deviceName: 'Mac',
      addedAt: 1,
      lastOnlineAt: 1,
      removed: false,
    }
    const report = (connection: HostStatus['connection']): void =>
      fake.emit({ type: 'remote-host:hosts', hosts: [{ ...known, connection }] })
    const restored = (): unknown => (host as unknown as Internal).initMessage()

    expect(host.disconnectHost(id)).toBe(false)
    report({ state: 'connecting' })
    expect(host.disconnectHost(id)).toBe(true)
    expect(fake.posted).toContainEqual({ type: 'remote-host:disconnect-host', id })
    report({ state: 'offline', disconnected: true })
    expect(restored()).toMatchObject({ disconnectedHosts: [id] })
    const unknown = { ok: false, reason: 'unknown_host' }
    expect(await host.manageSshHost('missing', { kind: 'reconnect' })).toEqual(unknown)
    expect(await host.manageSshHost(id, { kind: 'update' })).toEqual(unknown)
    expect(fake.posted.some((m) => m.type === 'remote-host:manage-ssh')).toBe(false)

    expect(relayReconnect).not.toHaveBeenCalled()
    const reconnect = host.manageSshHost(id, { kind: 'reconnect' })
    expect(relayReconnect).toHaveBeenCalledTimes(1)
    const message = fake.posted.at(-1)
    expect(message).toMatchObject({
      type: 'remote-host:manage-ssh',
      id,
      action: { kind: 'reconnect' },
    })
    if (message?.type === 'remote-host:manage-ssh') {
      fake.emit({
        type: 'remote-host:ssh-managed',
        requestId: message.requestId,
        result: { ok: true },
      })
    }
    expect(await reconnect).toEqual({ ok: true })
    report({ state: 'connecting' })
    expect(restored()).not.toHaveProperty('disconnectedHosts')
  })
})

it('retries on user request and network changes from the current host only', async () => {
  const relayReconnect = vi.fn()
  const { host } = createRemoteHost({ relayReconnect })
  await host.setEnabled(true)
  const child = fakeHosts.instances[0]!
  host.resume()
  expect(relayReconnect).not.toHaveBeenCalled()
  host.retryRelay()
  expect(relayReconnect).toHaveBeenCalledTimes(1)
  host.resume({ retry: true })
  expect(relayReconnect).toHaveBeenCalledTimes(2)
  child.emit({ type: 'remote-host:network-changed' })
  expect(relayReconnect).toHaveBeenCalledTimes(3)
  await host.stop()
  child.emit({ type: 'remote-host:network-changed' })
  expect(relayReconnect).toHaveBeenCalledTimes(3)
})

describe('RemoteHost relayNodes lifecycle (#6810)', () => {
  it('retains official relay nodes with inUse=false after discover() stops an idle remote-host', async () => {
    const { host, hostsChanged } = createRemoteHost({ account: () => 'acct-1' })

    const discoverPromise = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(1))
    const child = fakeHosts.instances[0]!
    const discoverReq = child.posted.find((msg) => msg.type === 'remote-host:discover')
    expect(discoverReq).toBeDefined()

    child.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes(),
    })
    child.emit({
      type: 'remote-host:discovered',
      requestId: (discoverReq as Extract<MainToRemoteHost, { type: 'remote-host:discover' }>)
        .requestId,
      result: { state: 'ok', hosts: [] },
    })

    const discovered = await discoverPromise
    await flushChanges(host)

    expect(discovered).toEqual({ state: 'ok', hosts: [] })
    expect(child.stops).toEqual([{ type: 'remote-host:shutdown', reason: 'remote_off' }])
    expect(host.hosts).toEqual([])
    expect(host.relayNodes).toEqual({
      preference: 'auto',
      official: [
        {
          id: 'sh3',
          url: 'https://sh3.kettu.test',
          name: 'Shanghai 3',
          group: 'official',
          rtt: 16,
          inUse: false,
        },
        {
          id: 'main',
          url: 'https://relay.kettu.test',
          rtt: 42,
          inUse: false,
        },
      ],
      own: [
        {
          origin: 'https://own.relay.test',
          rtt: 8,
          inUse: false,
        },
      ],
    })
    expect(hostsChanged).toHaveBeenCalled()
  })

  it('preserves cached RTTs across a fresh discover() startup until live probes report', async () => {
    const { host } = createRemoteHost({ account: () => 'acct-1' })

    // First discover populates measured RTTs and stops idle child.
    const first = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(1))
    const child1 = fakeHosts.instances[0]!
    const req1 = child1.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!
    child1.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    child1.emit({
      type: 'remote-host:discovered',
      requestId: req1.requestId,
      result: { state: 'ok', hosts: [] },
    })
    await first
    await flushChanges(host)

    // Second discover spawns a fresh child whose initial report has no measured RTTs yet.
    const second = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(2))
    const child2 = fakeHosts.instances[1]!
    const req2 = child2.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!

    // Main-only fallback before regions load must not clobber the cached multi-region list.
    child2.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: {
        preference: 'auto',
        official: [{ id: 'main', url: 'https://relay.kettu.test', rtt: null, inUse: false }],
        own: [],
      },
    })
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', 16],
      ['main', 42],
    ])

    // Unmeasured full list preserves cached RTTs and keeps fastest node first.
    child2.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: {
        preference: 'auto',
        official: [
          { id: 'main', url: 'https://relay.kettu.test', rtt: null, inUse: false },
          {
            id: 'sh3',
            url: 'https://sh3.kettu.test',
            name: 'Shanghai 3',
            group: 'official',
            rtt: null,
            inUse: false,
          },
        ],
        own: [],
      },
    })
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', 16],
      ['main', 42],
    ])

    // Finishing discover before pings settle still preserves cached RTTs.
    child2.emit({
      type: 'remote-host:discovered',
      requestId: req2.requestId,
      result: { state: 'ok', hosts: [] },
    })
    await second
    await flushChanges(host)
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', 16],
      ['main', 42],
    ])

    // Once a subsequent run reports fresh RTTs, they replace the cached values cleanly.
    const third = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(3))
    const child3 = fakeHosts.instances[2]!
    const req3 = child3.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!
    child3.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: {
        preference: 'auto',
        official: [
          {
            id: 'sh3',
            url: 'https://sh3.kettu.test',
            name: 'Shanghai 3',
            group: 'official',
            rtt: 12,
            inUse: false,
          },
          { id: 'main', url: 'https://relay.kettu.test', rtt: 38, inUse: false },
        ],
        own: [],
      },
    })
    child3.emit({
      type: 'remote-host:discovered',
      requestId: req3.requestId,
      result: { state: 'ok', hosts: [] },
    })
    await third
    await flushChanges(host)
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', 12],
      ['main', 38],
    ])
  })

  it('starts remote-host ephemerally for measureClientRelays() while idle and commits failed probes', async () => {
    let pairingDuringTokenReady = false
    const { host, relayTokenReady } = createRemoteHost({
      account: () => 'acct-1',
      relayTokenReady: async () => {
        pairingDuringTokenReady = host.pairingHosts
      },
    })

    // First probe from idle populates fresh RTTs and stops child afterwards.
    const firstMeasure = host.measureClientRelays()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(1))
    expect(relayTokenReady).toHaveBeenCalledTimes(1)
    expect(pairingDuringTokenReady).toBe(true)

    const child1 = fakeHosts.instances[0]!
    const req1 = child1.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:hosts-measure-relays' }> =>
        msg.type === 'remote-host:hosts-measure-relays',
    )!
    expect(req1).toBeDefined()

    child1.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    child1.emit({ type: 'remote-host:relay-measured', requestId: req1.requestId })
    await firstMeasure
    await flushChanges(host)

    expect(child1.stops).toEqual([{ type: 'remote-host:shutdown', reason: 'remote_off' }])
    expect(host.pairingHosts).toBe(false)
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt, n.inUse])).toEqual([
      ['sh3', 16, false],
      ['main', 42, false],
    ])

    // If a subsequent explicit probe finishes with every region unreachable (rtt=null),
    // the settled post-probe snapshot replaces stale RTTs instead of keeping old ones.
    const secondMeasure = host.measureClientRelays()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(2))
    const child2 = fakeHosts.instances[1]!
    const req2 = child2.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:hosts-measure-relays' }> =>
        msg.type === 'remote-host:hosts-measure-relays',
    )!
    child2.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: {
        preference: 'auto',
        official: [
          {
            id: 'sh3',
            url: 'https://sh3.kettu.test',
            name: 'Shanghai 3',
            group: 'official',
            rtt: null,
            inUse: false,
          },
          { id: 'main', url: 'https://relay.kettu.test', rtt: null, inUse: false },
        ],
        own: [],
      },
    })
    // Before probe finishes, cached RTTs stay visible without flickering.
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', 16],
      ['main', 42],
    ])
    child2.emit({ type: 'remote-host:relay-measured', requestId: req2.requestId })
    await secondMeasure
    await flushChanges(host)
    expect(host.relayNodes?.official.map((n) => [n.id, n.rtt])).toEqual([
      ['sh3', null],
      ['main', null],
    ])
  })

  it('sends the current company relay list at startup and only when it changes', async () => {
    let origins: string[] | undefined = ['https://relay.example.com']
    const { host } = createRemoteHost({
      relay: () => ({
        enabled: false,
        own: null,
        ...(origins && { allowedRelayOrigins: origins }),
      }),
    })
    await host.setEnabled(true)
    await flushChanges(host)
    const child = fakeHosts.instances[0]!
    expect(child.init).toMatchObject({ relay: { allowedRelayOrigins: origins } })
    origins = []
    host.relayChanged()
    host.relayChanged()
    origins = undefined
    host.relayChanged()
    const changes = child.posted.filter((msg) => msg.type === 'remote-host:relay')
    expect(changes).toHaveLength(2)
    expect(changes[0]).toMatchObject({ allowedRelayOrigins: [] })
    expect(changes[1]).not.toHaveProperty('allowedRelayOrigins')
    await host.setEnabled(false)
  })

  it('syncs relayPreferenceChanged() into retained relayNodes while idle', async () => {
    let preference = 'auto'
    const { host, hostsChanged } = createRemoteHost({
      account: () => 'acct-1',
      relayPreference: () => preference,
    })

    const discoverPromise = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(1))
    const child = fakeHosts.instances[0]!
    const req = child.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!
    child.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    child.emit({
      type: 'remote-host:discovered',
      requestId: req.requestId,
      result: { state: 'ok', hosts: [] },
    })
    await discoverPromise
    await flushChanges(host)

    hostsChanged.mockClear()
    preference = 'official:sh3'
    host.relayPreferenceChanged()

    expect(host.relayNodes?.preference).toBe('official:sh3')
    expect(hostsChanged).toHaveBeenCalledTimes(1)
  })

  it('clears retained relayNodes on account sign-out, account switch, and strips late official reports when signed out', async () => {
    let currentAccount: string | null = 'acct-1'
    const { host, hostsChanged } = createRemoteHost({
      account: () => currentAccount,
    })

    const runDiscover = async () => {
      const prevCount = fakeHosts.instances.length
      const p = host.discover()
      await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(prevCount + 1))
      const child = fakeHosts.instances[prevCount]!
      const req = child.posted.find(
        (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
          msg.type === 'remote-host:discover',
      )!
      child.emit({
        type: 'remote-host:hosts',
        hosts: [],
        relayNodes: sampleRelayNodes({ own: [] }),
      })
      child.emit({
        type: 'remote-host:discovered',
        requestId: req.requestId,
        result: { state: 'ok', hosts: [] },
      })
      await p
      await flushChanges(host)
    }

    // 1. Sign-out while idle clears retained relayNodes.
    await runDiscover()
    expect(host.relayNodes?.official).toHaveLength(2)
    hostsChanged.mockClear()
    currentAccount = null
    host.accountChanged()
    expect(host.relayNodes).toBeUndefined()
    expect(hostsChanged).toHaveBeenCalledTimes(1)

    // 2. Account switch while idle clears previous account's retained relayNodes.
    currentAccount = 'acct-1'
    await runDiscover()
    expect(host.relayNodes?.official).toHaveLength(2)
    hostsChanged.mockClear()
    currentAccount = 'acct-2'
    host.accountChanged()
    expect(host.relayNodes).toBeUndefined()
    expect(hostsChanged).toHaveBeenCalledTimes(1)

    // 3. Sign-out while running strips official nodes even if a stale hosts report arrives in flight.
    const pendingDiscover = host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(3))
    const child = fakeHosts.instances[2]!
    const req = child.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!
    currentAccount = null
    host.accountChanged()
    child.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    expect(host.relayNodes?.official).toEqual([])
    child.emit({
      type: 'remote-host:discovered',
      requestId: req.requestId,
      result: { state: 'signed_out' },
    })
    await pendingDiscover
    await flushChanges(host)
    expect(host.relayNodes?.official).toEqual([])
  })

  it('clears relayNodes on stop() both when idle and when running', async () => {
    // Case A: stop() while already idle after discover()
    const idle = createRemoteHost({ account: () => 'acct-1' })
    const p1 = idle.host.discover()
    await vi.waitFor(() => expect(fakeHosts.instances).toHaveLength(1))
    const child1 = fakeHosts.instances[0]!
    const req1 = child1.posted.find(
      (msg): msg is Extract<MainToRemoteHost, { type: 'remote-host:discover' }> =>
        msg.type === 'remote-host:discover',
    )!
    child1.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    child1.emit({
      type: 'remote-host:discovered',
      requestId: req1.requestId,
      result: { state: 'ok', hosts: [] },
    })
    await p1
    await flushChanges(idle.host)
    expect(idle.host.relayNodes?.official).toHaveLength(2)

    idle.hostsChanged.mockClear()
    await idle.host.stop()
    expect(idle.host.relayNodes).toBeUndefined()
    expect(idle.hostsChanged).toHaveBeenCalledTimes(1)

    // Case B: stop() while remote-host is actively running
    const running = createRemoteHost({ account: () => 'acct-1' })
    await running.host.setEnabled(true)
    expect(fakeHosts.instances).toHaveLength(2)
    const child2 = fakeHosts.instances[1]!
    child2.emit({
      type: 'remote-host:hosts',
      hosts: [],
      relayNodes: sampleRelayNodes({ own: [] }),
    })
    expect(running.host.relayNodes?.official).toHaveLength(2)

    await running.host.stop()
    expect(child2.stops).toEqual([{ type: 'remote-host:shutdown', reason: 'stopping' }])
    expect(running.host.relayNodes).toBeUndefined()
  })
})

describe('RemoteHost host names in sync', () => {
  afterEach(removeDevices)

  const PAIRED = {
    publicKey: Buffer.alloc(32, 3).toString('base64'),
    name: 'server',
    platform: 'linux' as const,
    version: '0.0.0-test',
    addresses: [],
    deviceName: 'Laptop',
  }

  /** A computer with remote access off, whose remote-host process runs only while it knows hosts. */
  async function computer(paired: boolean) {
    const of = await device()
    const store = await HostStore.load(of.dir, () => {})
    if (paired) await store.add(PAIRED)
    const { host: remote } = createRemoteHost({ hostsKnown: async () => store.list().length > 0 })
    await remote.setEnabled(false)
    const report = () =>
      fakeHosts.instances
        .find((process) => process === running)!
        .emit({
          type: 'remote-host:hosts',
          hosts: store.list().map((entry) => ({ ...entry, connection: { state: 'offline' } })),
        })
    const running = paired ? fakeHosts.instances.at(-1) : undefined
    if (running) {
      const post = running.post.bind(running)
      running.post = (message) => {
        if (message.type === 'remote-host:write-hosts') {
          void store.flushWritten().then((written) => {
            const { requestId } = message
            running.emit({ type: 'remote-host:hosts-written', requestId, written })
          })
        }
        if (message.type === 'remote-host:host-display-name') {
          store.update(message.id, { displayName: message.name ?? undefined })
          report()
        }
        return post(message)
      }
      report()
    }
    const adapter = new DesktopLocalSyncAdapter({
      userDataPath: of.dir,
      settings: of.settings,
      hostAliases: {
        list: () =>
          remote.hosts &&
          remote.knownHosts.flatMap(({ id, displayName }) =>
            displayName === undefined ? [] : [{ hostId: id, displayName }],
          ),
        apply: ({ hostId, displayName }) =>
          void remote.setHostDisplayName(hostId, displayName ?? null),
        remove: (hostId) => void remote.setHostDisplayName(hostId, null),
        flushWritten: () => remote.hostsWritten(),
      },
    })
    return {
      ...of,
      adapter,
      remote,
      store,
      running,
      name: () => store.list()[0]?.displayName,
      rename: (name: string) => {
        store.update(store.list()[0]!.id, { displayName: name })
        report()
      },
      async forget() {
        await store.remove(store.list()[0]!.id)
        report()
        await flushChanges(remote)
      },
    }
  }

  it('deletes the last name everywhere once the process has stopped', async () => {
    const gateway = new FakeSyncGateway()
    const options = { enabledDomains: ['hosts-network' as const] }
    const [a, b, never] = [await computer(true), await computer(true), await computer(false)]
    const syncA = manager(a, gateway, 'dev-a', options)
    await syncA.initializeNewKey()
    const key = (await a.keys.loadKey('acc'))!.masterKey
    await b.keys.saveKey('acc', key)
    await never.keys.saveKey('acc', key)
    const syncB = manager(b, gateway, 'dev-b', options)
    const syncNever = manager(never, gateway, 'dev-c', options)
    const cursor = async (dir: string) =>
      JSON.parse(await readFile(join(dir, 'sync', 'acc', 'state.json'), 'utf8')).cursor

    a.rename('One')
    await syncA.sync()
    await syncB.sync()
    expect(b.name()).toBe('One')
    // A computer that never paired has no process to ask, and still moves on.
    await syncNever.sync()
    await syncA.sync()
    expect(await cursor(never.dir)).toBe(await cursor(a.dir))

    await a.forget()
    expect(a.running!.state).toBe('stopped')
    expect(await syncA.sync()).toMatchObject({ status: 'ok', deleted: 1 })
    await syncB.sync()
    expect(b.name()).toBeUndefined()
  })

  it('counts nothing as written while the file may still hold hosts', async () => {
    // Without a process: the file still has the hosts, or cannot be read.
    for (const hostsKnown of [
      vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
      vi.fn().mockRejectedValue(new Error('remote/hosts.json cannot be read')),
    ]) {
      const { host } = createRemoteHost({ hostsKnown })
      await host.setEnabled(false)
      expect(await host.hostsWritten()).toBeNull()
    }
  })

  it('keeps hosts unknown when the first hosts read fails until the process reports them', async () => {
    const { host } = createRemoteHost({
      hostsKnown: async () => {
        throw new Error('remote/hosts.json cannot be read')
      },
    })

    await host.setEnabled(false)
    expect(host.hosts).toBeNull()

    await host.setEnabled(true)
    const child = fakeHosts.instances.at(-1)!
    expect(host.hosts).toBeNull()
    child.emit({ type: 'remote-host:hosts', hosts: [] })
    expect(host.hosts).toEqual([])
  })

  it('keeps retry available until the serving process reports its recovered hosts', async () => {
    const hostsKnown = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(Object.assign(new Error('hosts.json'), { code: 'EACCES' }))
      .mockResolvedValue(true)
    const { host, hostsChanged } = createRemoteHost({ hostsKnown })
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    expect(host.hostsReadFailed).toBe(true)

    host.resume({ retry: true })
    await flushChanges(host)
    expect(child.posted).toContainEqual({ type: 'remote-host:resume', retry: true })
    expect(host.hosts).toBeNull()
    expect(host.hostsReadFailed).toBe(true)
    child.emit({ type: 'remote-host:hosts-read-failed' })
    expect(host.hostsReadFailed).toBe(true)

    host.resume({ retry: true })
    await flushChanges(host)
    expect(fakeHosts.instances).toHaveLength(1)
    expect(host.hostsReadFailed).toBe(true)
    hostsChanged.mockClear()
    const paired: HostStatus = {
      ...PAIRED,
      id: 'a'.repeat(32),
      addedAt: 1,
      lastOnlineAt: null,
      removed: false,
      connection: { state: 'connecting' },
    }
    child.emit({ type: 'remote-host:hosts', hosts: [paired] })
    expect(host.hosts).toEqual([paired])
    expect(host.hostsReadFailed).toBe(false)
    expect(hostsChanged).toHaveBeenCalledTimes(1)
    await host.stop()
  })

  it('only identifies previously visible computers folded by an account change', async () => {
    const { host } = createRemoteHost({ hostsKnown: async () => true })
    await host.setEnabled(false)
    const child = fakeHosts.instances[0]!
    const paired: HostStatus = {
      ...PAIRED,
      id: 'a'.repeat(32),
      addedAt: Date.UTC(2026, 0, 1),
      lastOnlineAt: null,
      removed: false,
      connection: { state: 'offline' },
    }
    const hidden: HostStatus = {
      ...paired,
      id: 'b'.repeat(32),
      connection: { state: 'stopped', reason: 'other_account' },
    }
    child.emit({ type: 'remote-host:hosts', hosts: [paired, hidden] })
    const previous = new Map(host.hosts!.map((h) => [h.id, h.name]))
    expect(host.listStatus()).toEqual({ hosts: [paired], otherAccount: 1 })
    child.emit({
      type: 'remote-host:hosts',
      hosts: [{ ...paired, connection: hidden.connection }, hidden],
    })
    expect(host.listStatus(previous)).toEqual({
      hosts: [],
      otherAccount: 2,
      newlyFolded: [paired.id],
    })
    expect(host.listStatus()).toEqual({ hosts: [], otherAccount: 2 })
    await host.stop()
  })

  it('lets an outbound-only process report a read failure after a successful probe', async () => {
    const { host, hostsChanged } = createRemoteHost({ hostsKnown: async () => true })
    await host.setEnabled(false)
    const child = fakeHosts.instances[0]!
    hostsChanged.mockClear()
    child.emit({ type: 'remote-host:hosts-read-failed' })
    expect(host.hosts).toBeNull()
    expect(host.hostsReadFailed).toBe(true)
    expect(hostsChanged).toHaveBeenCalledTimes(1)
    host.resume({ retry: true })
    await flushChanges(host)
    expect(child.posted).toContainEqual({ type: 'remote-host:resume', retry: true })
    expect(host.hostsReadFailed).toBe(true)
    child.emit({ type: 'remote-host:hosts', hosts: [] })
    await flushChanges(host)
    expect(host.hostsReadFailed).toBe(false)
    expect(host.hosts).toEqual([])
    expect(child.state).toBe('stopped')
    child.emit({ type: 'remote-host:hosts-read-failed' })
    expect(host.hostsReadFailed).toBe(false)
    await host.stop()
  })

  it('keeps hosts unknown while the first hosts read is still in flight', async () => {
    let finish!: (known: boolean) => void
    const { host } = createRemoteHost({
      hostsKnown: () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        }),
    })

    expect(host.hosts).toBeNull()
    const starting = host.setEnabled(false)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(host.hosts).toBeNull()

    finish(false)
    await starting
    expect(host.hosts).toEqual([])
  })

  it('notifies hostsChanged once the first hosts read confirms there are no hosts', async () => {
    const seen: (unknown[] | null)[] = []
    const { host, hostsChanged } = createRemoteHost({
      hostsKnown: async () => false,
      hostsChanged: () => {
        seen.push(host.hosts)
      },
    })

    await host.setEnabled(false)

    expect(hostsChanged).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([[]])
  })

  it('exposes hostsReadFailed when remote access is off and hosts.json cannot be read, and clears it after retry recovers', async () => {
    const hostsKnown = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('remote/hosts.json cannot be read'))
      .mockResolvedValueOnce(false)
    const { host, hostsChanged } = createRemoteHost({ hostsKnown })

    await host.setEnabled(false)
    expect(host.hosts).toBeNull()
    expect(host.hostsReadFailed).toBe(true)
    expect(hostsChanged).toHaveBeenCalledTimes(1)

    host.resume({ retry: true })
    await flushChanges(host)
    expect(hostsKnown).toHaveBeenCalledTimes(2)
    expect(host.hosts).toEqual([])
    expect(host.hostsReadFailed).toBe(false)
    expect(hostsChanged).toHaveBeenCalledTimes(2)
  })
})

describe('RemoteHost openRemoteDesktopViewer error port handoff (#6929)', () => {
  it('transfers port2 with the unavailable error to webContents when remote-host is not ready or post fails', async () => {
    const { host } = createRemoteHost()
    const webContents = {
      isDestroyed: () => false,
      postMessage: vi.fn(),
    }

    // 1. Remote host utility process is not running yet.
    host.openRemoteDesktopViewer(webContents as never, 11, 'host-1')
    expect(webContents.postMessage).toHaveBeenCalledTimes(1)
    const [ch1, id1, ports1] = webContents.postMessage.mock.calls[0]!
    expect(ch1).toBe('remote-desktop:viewer-port')
    expect(id1).toBe(11)
    const transferred1 = (ports1 as FakeMessagePortMain[])[0]!
    expect(transferred1.closed).toBe(false)
    expect(transferred1.peer?.closed).toBe(true)
    expect(transferred1.received).toEqual([
      {
        type: 'error',
        error: {
          code: 'unavailable',
          message: 'Remote host service is not running',
          errorReason: 'failed',
        },
      },
    ])

    // 2. Remote host exists, is ready, but host.post() refuses the transfer.
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    child.nextPostResult = false
    webContents.postMessage.mockClear()

    host.openRemoteDesktopViewer(webContents as never, 12, 'host-1')
    expect(webContents.postMessage).toHaveBeenCalledTimes(1)
    const [, id2, ports2] = webContents.postMessage.mock.calls[0]!
    expect(id2).toBe(12)
    const transferred2 = (ports2 as FakeMessagePortMain[])[0]!
    expect(transferred2.closed).toBe(false)
    expect(transferred2.peer?.closed).toBe(true)
    expect(transferred2.received).toEqual([
      {
        type: 'error',
        error: {
          code: 'unavailable',
          message: 'Remote host service is not running',
          errorReason: 'failed',
        },
      },
    ])

    // 3. Ready remote-host accepts port1 and transfers port2 cleanly without error.
    webContents.postMessage.mockClear()
    host.openRemoteDesktopViewer(webContents as never, 13, 'host-1', { mode: 'view' })
    expect(webContents.postMessage).toHaveBeenCalledTimes(1)
    const [, id3, ports3] = webContents.postMessage.mock.calls[0]!
    expect(id3).toBe(13)
    const transferred3 = (ports3 as FakeMessagePortMain[])[0]!
    expect(transferred3.closed).toBe(false)
    expect(transferred3.peer?.closed).toBe(false)
    expect(transferred3.received).toEqual([])
    expect(child.posted.at(-1)).toEqual({
      type: 'remote-host:open-rd-viewer',
      hostId: 'host-1',
      params: { mode: 'view' },
    })
    expect(child.postedTransfers.at(-1)).toEqual([transferred3.peer])
  })
})

describe('RemoteHost change queue failure isolation (#6938)', () => {
  it('recovers reconcile() and stop() after a rejection in apply()', async () => {
    let throwChanged = true
    const { host } = createRemoteHost({
      changed: () => {
        if (throwChanged) {
          throwChanged = false
          throw new Error('changed exploded')
        }
      },
    })

    // First reconcile rejects to its caller when apply() throws.
    await expect(host.setEnabled(true)).rejects.toThrow('changed exploded')
    expect(fakeHosts.instances).toHaveLength(1)

    // Subsequent reconcile still executes instead of returning the previous rejection.
    await expect(host.setEnabled(false)).resolves.toBeUndefined()
    expect(fakeHosts.instances[0]!.stops).toEqual([
      { type: 'remote-host:shutdown', reason: 'remote_off' },
    ])

    // Re-enable and then stop() cleanly.
    await expect(host.setEnabled(true)).resolves.toBeUndefined()
    expect(fakeHosts.instances).toHaveLength(2)
    await expect(host.stop()).resolves.toBeUndefined()
    expect(fakeHosts.instances[1]!.stops).toEqual([
      { type: 'remote-host:shutdown', reason: 'stopping' },
    ])
  })

  it('catches rejections from fire-and-forget reconciles without wedging later calls', async () => {
    let throwOnStop = false
    const { host } = createRemoteHost({
      changed: () => {
        if (throwOnStop) {
          throwOnStop = false
          throw new Error('cleanup reconcile failed')
        }
      },
    })

    const pairId = await host.pairHost('kettu://pair', 'Mac', () => {})
    expect(pairId).not.toBeNull()
    expect(fakeHosts.instances).toHaveLength(1)

    throwOnStop = true
    host.closeHostPairing(pairId!)
    await flushChanges(host)

    // Subsequent reconcile and stop still execute cleanly after the background rejection.
    await expect(host.setEnabled(true)).resolves.toBeUndefined()
    await expect(host.stop()).resolves.toBeUndefined()
  })

  it('still flushes devices and isolates the queue when stop() encounters an end() rejection', async () => {
    const flush = vi.fn(async () => {})
    const host = new RemoteHost({
      userDataPath: '/tmp/kettu-test',
      appVersion: '0.1.82',
      relayUrl: 'https://relay.kettu.test',
      pushUrl: 'https://push.kettu.test',
      identity: vi.fn(async () => ({ privateKey: 'host-key', plainText: false })),
      newIdentity: vi.fn(async () => {}),
      relayKey: vi.fn(async () => ({ privateKey: 'relay-key', plainText: false })),
      newRelayKey: vi.fn(async () => {}),
      deviceKey: vi.fn(async () => ({
        privateKey: Buffer.alloc(32, 7).toString('base64'),
        plainText: false,
      })),
      devicePlatform: vi.fn(async () => 'macOS 27.0'),
      hostsKnown: vi.fn(async () => false),
      hostName: () => 'Test Host',
      devices: vi.fn(async () => ({
        list: () => [],
        remove: async () => false,
        rename: async () => false,
        activity: () => [],
        flush,
      })),
      direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
      terminal: () => true,
      relay: () => ({ enabled: true, own: null }) as never,
      useOwnRelay: vi.fn(),
      discoverable: () => false,
      openPort: () => null,
      openTerminalPort: () => null,
    })

    // Start, disable to acquire StoredDevices, then re-enable with a failing stop() child.
    await host.setEnabled(false)
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    // Put a stored handle in place to verify releaseDevices() runs in finally even when end() throws.
    ;(host as unknown as { stored: { flush: () => Promise<void> } | null }).stored = { flush }
    flush.mockClear()
    child.stopError = new Error('stop failed')

    await expect(host.stop()).rejects.toThrow('stop failed')
    expect(flush).toHaveBeenCalledTimes(1)
    // Internal queue remains settled so a follow-up stop() does not replay the old failure.
    await expect(host.stop()).resolves.toBeUndefined()
  })

  it('probes remote file transfer targets via remote-host IPC and falls back to unknown when stopped (#6961)', async () => {
    const host = new RemoteHost({
      userDataPath: '/tmp/kettu-test',
      appVersion: '0.1.82',
      relayUrl: 'https://relay.kettu.test',
      pushUrl: 'https://push.kettu.test',
      identity: vi.fn(async () => ({ privateKey: 'host-key', plainText: false })),
      newIdentity: vi.fn(async () => {}),
      relayKey: vi.fn(async () => ({ privateKey: 'relay-key', plainText: false })),
      newRelayKey: vi.fn(async () => {}),
      deviceKey: vi.fn(async () => ({
        privateKey: Buffer.alloc(32, 7).toString('base64'),
        plainText: false,
      })),
      devicePlatform: vi.fn(async () => 'macOS 27.0'),
      hostsKnown: vi.fn(async () => false),
      hostName: () => 'Test Host',
      devices: vi.fn(async () => ({
        list: () => [],
        remove: async () => false,
        rename: async () => false,
        activity: () => [],
        flush: async () => {},
      })),
      direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
      terminal: () => true,
      relay: () => ({ enabled: true, own: null }) as never,
      useOwnRelay: vi.fn(),
      discoverable: () => false,
      openPort: () => null,
      openTerminalPort: () => null,
    })

    // Returns unknown immediately when the remote-host process is not running.
    await expect(
      host.probeFileTransferTarget({ hostId: 'h1', path: 'docs', projectPath: '/proj' }),
    ).resolves.toBe('unknown')

    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const probe = host.probeFileTransferTarget({
      hostId: 'h1',
      path: 'docs',
      projectPath: '/proj',
    })
    const sent = child.posted.find((m) => m.type === 'remote-host:file-transfer-probe')
    expect(sent).toMatchObject({
      type: 'remote-host:file-transfer-probe',
      hostId: 'h1',
      path: 'docs',
      projectPath: '/proj',
    })
    if (sent?.type === 'remote-host:file-transfer-probe') {
      child.emit({
        type: 'remote-host:file-transfer-probe-result',
        requestId: sent.requestId,
        kind: 'directory',
      })
    }
    await expect(probe).resolves.toBe('directory')
    await host.stop()
  })

  it('rejects listClientTunnels and closeClientTunnel on IPC failure instead of returning empty snapshots (#6914)', async () => {
    const host = new RemoteHost({
      userDataPath: '/tmp/kettu-test',
      appVersion: '0.1.83',
      relayUrl: 'https://relay.kettu.test',
      pushUrl: 'https://push.kettu.test',
      identity: vi.fn(async () => ({ privateKey: 'host-key', plainText: false })),
      newIdentity: vi.fn(async () => {}),
      relayKey: vi.fn(async () => ({ privateKey: 'relay-key', plainText: false })),
      newRelayKey: vi.fn(async () => {}),
      deviceKey: vi.fn(async () => ({
        privateKey: Buffer.alloc(32, 7).toString('base64'),
        plainText: false,
      })),
      devicePlatform: vi.fn(async () => 'macOS 27.0'),
      hostsKnown: vi.fn(async () => false),
      hostName: () => 'Test Host',
      devices: vi.fn(async () => ({
        list: () => [],
        remove: async () => false,
        rename: async () => false,
        activity: () => [],
        flush: async () => {},
      })),
      direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
      terminal: () => true,
      relay: () => ({ enabled: true, own: null }) as never,
      useOwnRelay: vi.fn(),
      discoverable: () => false,
      openPort: () => null,
      openTerminalPort: () => null,
    })

    // When remote-host is not running, no client tunnels can exist.
    await expect(host.listClientTunnels('h1')).resolves.toEqual([])
    await expect(host.closeClientTunnel('t1')).resolves.toBeUndefined()

    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!

    // Normal list reply returns the host's tunnels.
    const sampleTunnel = {
      id: 't1',
      hostId: 'h1',
      localHost: '127.0.0.1' as const,
      localPort: 41001,
      remoteHost: '127.0.0.1',
      remotePort: 3000,
      via: 'direct' as const,
      createdAt: 100,
    }
    const listOk = host.listClientTunnels('h1')
    const listReq = child.posted.find((m) => m.type === 'remote-host:client-tunnel-list')
    expect(listReq).toMatchObject({ type: 'remote-host:client-tunnel-list', hostId: 'h1' })
    if (listReq?.type === 'remote-host:client-tunnel-list') {
      child.emit({
        type: 'remote-host:client-tunnels-list',
        requestId: listReq.requestId,
        tunnels: [sampleTunnel],
      })
    }
    await expect(listOk).resolves.toEqual([sampleTunnel])

    // Failed IPC delivery/timeout rejects instead of fabricating an empty tunnel list.
    child.nextPostResult = false
    await expect(host.listClientTunnels('h1')).rejects.toThrow('Timed out listing port tunnels')

    // Failed IPC delivery/timeout on close rejects instead of silently claiming success.
    child.nextPostResult = false
    await expect(host.closeClientTunnel('t1')).rejects.toThrow('Timed out closing port tunnel')

    // Explicit error reply on close propagates the remote-host error message.
    const closeErr = host.closeClientTunnel('t1')
    const closeReq = child.posted.find((m) => m.type === 'remote-host:client-tunnel-close')
    if (closeReq?.type === 'remote-host:client-tunnel-close') {
      child.emit({
        type: 'remote-host:client-tunnel-result',
        requestId: closeReq.requestId,
        ok: false,
        error: 'Tunnel still busy',
      })
    }
    await expect(closeErr).rejects.toThrow('Tunnel still busy')

    await host.stop()
  })

  it('derives and exposes hostId while remote access is enabled and clears it when disabled or reset (#7686)', async () => {
    const keyA = Buffer.alloc(32, 11)
    const keyB = Buffer.alloc(32, 22)
    const expectedA = await deviceId((await importKeyPair(keyA)).publicKey)
    const expectedB = await deviceId((await importKeyPair(keyB)).publicKey)
    let activeKey = keyA.toString('base64')
    const hostsChanged = vi.fn()

    const host = new RemoteHost({
      userDataPath: '/tmp/kettu-test',
      appVersion: '0.1.86',
      relayUrl: 'https://relay.kettu.test',
      pushUrl: 'https://push.kettu.test',
      identity: vi.fn(async () => ({ privateKey: activeKey, plainText: false })),
      newIdentity: vi.fn(async () => {
        activeKey = keyB.toString('base64')
      }),
      relayKey: vi.fn(async () => ({ privateKey: 'relay-key', plainText: false })),
      newRelayKey: vi.fn(async () => {}),
      deviceKey: vi.fn(async () => ({
        privateKey: Buffer.alloc(32, 7).toString('base64'),
        plainText: false,
      })),
      devicePlatform: vi.fn(async () => 'macOS 27.0'),
      hostsKnown: vi.fn(async () => true),
      hostName: () => 'Test Host',
      devices: vi.fn(async () => ({
        list: () => [],
        remove: async () => false,
        rename: async () => false,
        activity: () => [],
        flush: async () => {},
      })),
      direct: () => ({ enabled: false, mode: 'lan', port: 0 }) as never,
      terminal: () => true,
      relay: () => ({ enabled: true, own: null }) as never,
      useOwnRelay: vi.fn(),
      discoverable: () => false,
      openPort: () => null,
      openTerminalPort: () => null,
      hostsChanged,
    })

    expect(host.hostId).toBeNull()

    await host.setEnabled(true)
    expect(host.hostId).toBe(expectedA)
    expect(host.deviceId).not.toBe(expectedA)
    expect(hostsChanged).toHaveBeenCalled()

    // Turning Remote access off immediately clears hostId and notifies hostsChanged.
    hostsChanged.mockClear()
    const disablePromise = host.setEnabled(false)
    await vi.waitFor(() => {
      const child = fakeHosts.instances[0]!
      const stopReq = child.posted.find((m) => m.type === 'remote-host:stop-serving')
      expect(stopReq).toBeDefined()
      if (stopReq?.type === 'remote-host:stop-serving') {
        child.emit({ type: 'remote-host:stop-serving', requestId: stopReq.requestId })
      }
    })
    await disablePromise
    expect(host.hostId).toBeNull()
    expect(hostsChanged).toHaveBeenCalled()

    // Re-enabling restores hostId; resetting identity rotates it to the new key's id.
    await host.setEnabled(true)
    expect(host.hostId).toBe(expectedA)
    const child = fakeHosts.instances[0]!
    child.emit({
      type: 'remote-host:status',
      status: {
        publicKey: Buffer.from((await importKeyPair(keyA)).publicKey).toString('base64'),
        plainTextKey: false,
        devices: [],
        online: [],
        refused: 0,
        direct: { state: 'off' },
        relays: [],
      },
    })
    const resetPromise = host.reset()
    await vi.waitFor(() => {
      const resetReq = child.posted.find((m) => m.type === 'remote-host:reset')
      expect(resetReq).toBeDefined()
      if (resetReq?.type === 'remote-host:reset') {
        child.emit({ type: 'remote-host:reset', requestId: resetReq.requestId })
      }
    })
    await vi.waitFor(() => {
      const stopReqs = child.posted.filter((m) => m.type === 'remote-host:stop-serving')
      expect(stopReqs.length).toBeGreaterThanOrEqual(2)
      const latestStop = stopReqs[stopReqs.length - 1]!
      if (latestStop.type === 'remote-host:stop-serving') {
        child.emit({ type: 'remote-host:stop-serving', requestId: latestStop.requestId })
      }
    })
    await resetPromise
    expect(host.hostId).toBe(expectedB)

    await host.stop()
  })
})

describe('RemoteHost inbox requests (#8976)', () => {
  it('queues offers in order, answers each once and drops withdrawn ones', async () => {
    const { host } = createRemoteHost()
    const shown: string[][] = []
    const deps = (host as unknown as { deps: { inboxAsksChanged?: unknown } }).deps
    deps.inboxAsksChanged = (asks: { askId: string }[]) => shown.push(asks.map((ask) => ask.askId))
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const offer = (askId: string): void =>
      child.emit({
        type: 'remote-host:inbox-ask',
        ask: { askId, filename: `${askId}.txt`, sizeBytes: 1, deviceName: 'Studio' },
      })
    const answers = () => child.posted.filter((m) => m.type === 'remote-host:inbox-answer')

    offer('a')
    offer('b')
    offer('c')
    expect(host.pendingInboxAsks().map((ask) => ask.askId)).toEqual(['a', 'b', 'c'])

    // The sender of the second cancels while the first is on screen.
    child.emit({ type: 'remote-host:inbox-ask-closed', askId: 'b' })
    host.answerInboxAsk('b', true)
    expect(answers()).toEqual([])

    // Two windows answer the first: only the first answer counts.
    host.answerInboxAsk('a', false)
    host.answerInboxAsk('a', true)
    expect(answers()).toEqual([{ type: 'remote-host:inbox-answer', askId: 'a', receive: false }])
    expect(shown).toEqual([['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'c'], ['c']])

    await host.stop()
    expect(host.pendingInboxAsks()).toEqual([])
    expect(shown.at(-1)).toEqual([])
  })
})

describe('RemoteHost account pairing requests (#10809)', () => {
  it('ends the open request when its process exits, as the next one numbers from 1 again', async () => {
    const { host } = createRemoteHost()
    const events: DiscoveryRequestEvent[] = []
    const deps = (host as unknown as { deps: { discoveryChanged?: unknown } }).deps
    deps.discoveryChanged = (event: DiscoveryRequestEvent) => events.push(event)
    await host.setEnabled(true)
    const child = fakeHosts.instances[0]!
    const nonce = Buffer.alloc(32).toString('base64url')
    child.emit({
      type: 'remote-host:discovery',
      event: {
        requestId: 1,
        request: {
          state: 'confirm',
          code: '123456',
          device: { name: 'Phone', model: 'iPhone', kind: 'ios', platform: 'iOS 27', known: false },
          startedAt: 1,
          expiresAt: 60_001,
          deviceConfirmed: false,
          transcript: { hash: nonce, hostNonce: nonce, deviceNonce: nonce },
        },
      },
    })
    expect(events).toMatchObject([{ requestId: 1, request: { state: 'confirm' } }])

    child.config.onExit?.(false)
    expect(events[1]).toEqual({ requestId: 1, request: { state: 'closed', reason: 'stopped' } })
    await host.stop()
  })
})

describe('outbound device key recovery', () => {
  const key = (byte: number) => ({
    privateKey: Buffer.alloc(32, byte).toString('base64'),
    plainText: false,
  })
  const active = () => true

  async function lockedFirstUse(beforeEncrypt?: (path: string) => Promise<void>) {
    const dir = await tempFolder('device-first-')
    const path = join(dir, 'remote', 'device-key.json')
    let locked = true
    const store = deviceKeyStore(dir, {
      available: async () => {
        if (locked) throw new Error('locked')
        return true
      },
      plainText: () => false,
      encrypt: async (text) => {
        await beforeEncrypt?.(path)
        return Buffer.from(text)
      },
      decrypt: async (data) => ({ result: data.toString(), shouldReEncrypt: false }),
    })
    const resetDeviceKey = vi.fn(store.resetDeviceKey!)
    const { host } = createRemoteHost({ ...store, resetDeviceKey })
    expect(await host.discover()).toEqual({ state: 'unavailable' })
    expect(host.deviceKeyFailed).toBe(true)
    expect(host.deviceKeyResettable).toBe(false)
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await host.recoverDeviceKey(active)).toBe('failed')
    locked = false
    return { host, path, store, resetDeviceKey }
  }

  it('finishes first device key creation after unlock without a reset', async () => {
    const { host, path, store, resetDeviceKey } = await lockedFirstUse()
    expect(await host.recoverDeviceKey(active)).toBe('recovered')
    expect(host.deviceKeyFailed).toBe(false)
    expect(host.deviceId).not.toBeNull()
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ encrypted: true })
    expect((await store.deviceKey(true)).plainText).toBe(false)
    expect(resetDeviceKey).not.toHaveBeenCalled()
  })

  it('keeps a file restored while first-use retry waits for encryption', async () => {
    const { host, path } = await lockedFirstUse(async (file) => {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, '{}')
    })
    expect(await host.recoverDeviceKey(active)).toBe('failed')
    expect(await readFile(path, 'utf8')).toBe('{}')
  })

  it('leaves a malformed file that appeared before first-use retry in place', async () => {
    const { host, path, resetDeviceKey } = await lockedFirstUse()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{}')
    expect(await host.recoverDeviceKey(active)).toBe('failed')
    expect(host.deviceKeyResettable).toBe(false)
    expect(await readFile(path, 'utf8')).toBe('{}')
    await rm(path)
    expect(await host.recoverDeviceKey(active)).toBe('failed')
    expect(resetDeviceKey).not.toHaveBeenCalled()
  })

  it('retries after unlock and starts the waiting client with the original device id', async () => {
    const deviceKey = vi
      .fn(async () => key(7))
      .mockRejectedValueOnce(new DeviceKeyDecryptionError('old'))
    const resetDeviceKey = vi.fn(async () => key(12))
    const { host, hostsChanged } = createRemoteHost({
      deviceKey,
      resetDeviceKey,
      hostsKnown: async () => true,
    })
    await host.setEnabled(false)
    expect(host.deviceKeyFailed).toBe(true)
    expect(host.deviceId).toBeNull()
    hostsChanged.mockClear()
    expect(await host.recoverDeviceKey(active)).toBe('recovered')
    expect(host.deviceKeyFailed).toBe(false)
    expect(host.deviceId).toBe(
      await deviceId((await importKeyPair(new Uint8Array(32).fill(7))).publicKey),
    )
    expect(fakeHosts.instances[0]?.init).toMatchObject({
      device: { privateKey: key(7).privateKey },
    })
    expect(hostsChanged).toHaveBeenCalled()
    expect(resetDeviceKey).not.toHaveBeenCalled()
  })

  it('restarts an inbound-only process once with the new device and the same host', async () => {
    const deviceKey = async () => {
      throw new DeviceKeyDecryptionError('old')
    }
    const resetDeviceKey = vi.fn(async () => key(12))
    const { host } = createRemoteHost({ deviceKey, resetDeviceKey })
    await host.setEnabled(true)
    expect(fakeHosts.instances[0]?.init).not.toHaveProperty('device')
    const failure = await host.recoverDeviceKey(active)
    if (!(failure instanceof DeviceKeyDecryptionError)) throw new Error('Expected decrypt failure')
    expect(resetDeviceKey).not.toHaveBeenCalled()
    const reset = () => host.recoverDeviceKey(active, failure)
    expect(await Promise.all([reset(), reset()])).toEqual(['reset', 'failed'])
    expect(resetDeviceKey).toHaveBeenCalledTimes(1)
    expect(host.deviceKeyFailed).toBe(false)
    expect(host.deviceId).toBe(
      await deviceId((await importKeyPair(new Uint8Array(32).fill(12))).publicKey),
    )
    expect(fakeHosts.instances[0]?.state).toBe('stopped')
    expect(fakeHosts.instances[1]?.init).toMatchObject({
      privateKey: 'host-key',
      relay: { key: 'relay-key' },
      device: { privateKey: key(12).privateKey },
    })
  })

  it('invalidates a pending reset when the remote host process exits', async () => {
    const deviceKey = async () => {
      throw new DeviceKeyDecryptionError('old')
    }
    const resetDeviceKey = vi.fn(async () => key(12))
    const { host } = createRemoteHost({ deviceKey, resetDeviceKey })
    await host.setEnabled(true)
    const failure = await host.recoverDeviceKey(active)
    if (!(failure instanceof DeviceKeyDecryptionError)) throw new Error('Expected decrypt failure')
    fakeHosts.instances[0]!.config.onExit?.(false)
    expect(await host.recoverDeviceKey(active, failure)).toBe('failed')
    expect(resetDeviceKey).not.toHaveBeenCalled()
  })

  it('does not offer a reset on a platform failure or use a stale confirmation', async () => {
    let broken = true
    const devicePlatform = async () => {
      if (broken) throw new Error('platform unavailable')
      return 'test'
    }
    const resetDeviceKey = vi.fn(async () => key(12))
    const { host } = createRemoteHost({
      deviceKey: async () => {
        throw new DeviceKeyDecryptionError('old')
      },
      resetDeviceKey,
      devicePlatform,
    })
    await host.setEnabled(true)
    expect(await host.recoverDeviceKey(active)).toBe('failed')
    expect(host.deviceKeyResettable).toBe(false)
    broken = false
    const failure = await host.recoverDeviceKey(active)
    if (!(failure instanceof DeviceKeyDecryptionError)) throw new Error('Expected decrypt failure')
    await host.recoverDeviceKey(active)
    expect(await host.recoverDeviceKey(active, failure)).toBe('failed')
    expect(resetDeviceKey).not.toHaveBeenCalled()
  })
})
