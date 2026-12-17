import { describe, expect, it, vi } from 'vitest'
import { beginDaemonPairing, type DaemonRetry } from './daemon-retry'
import type { RemoteHostDeps } from './remote-host'
import { deviceId } from '@shared/remote/device'
import { pairingLink } from '@shared/remote/pairing'
import type { MainToRemoteHost, RemoteHostToMain, DaemonTarget } from '@shared/host-control'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  MessageChannelMain: class {},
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

const { RemoteHost } = await import('./remote-host')

describe('RemoteHost liveActivity lifecycle', () => {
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
