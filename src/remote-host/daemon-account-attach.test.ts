import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../main/testing/block-write'
import { AccountApi } from '@shared/account-api'
import type { DaemonGrantAnswer, DaemonTarget } from '@shared/host-control'
import type { AccountAttachResult } from '@shared/remote/host-admin'
import type { HostPairingState } from '@shared/remote/hosts'
import { deviceId } from '@shared/remote/device'
import { generateKeyPair } from '@shared/remote/noise'
import { parsePairingLink } from '@shared/remote/pairing'
import {
  parseWelcome,
  type WelcomeDaemon,
  type WelcomeDaemonClientInfo,
} from '@shared/remote/protocol'
import { grantDaemon } from '../main/account/daemon-grant'
import { beginDaemonPairing, type DaemonRetry } from '../main/daemon-retry'
import * as jsonFile from '../main/json-file'
import { ActivityLog } from './activity'
import { HostClient } from './client'
import { DeviceStore } from './devices'
import { HostStore } from './hosts'
import { LinkRequests } from './link-requests'
import { LoopbackListener } from './loopback'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { memoryPorts, memoryTransports } from './testing/memory'

vi.setConfig({ testTimeout: 30_000 })
const POLL = { timeout: 10_000 }

const log = (): void => {}
const cleanups: (() => Promise<void> | void)[] = []

afterEach(clearBlockedFileWrites)

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-daemon-attach-e2e-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const DAEMON_INFO: WelcomeDaemonClientInfo = {
  kind: 'daemon',
  name: 'linux-box',
  os: 'Ubuntu 24.04',
  arch: 'x64',
  version: '0.1.43',
  user: 'dev',
}

async function createDaemonHarness(options: {
  ownRelayOnly?: boolean
  initialAccount?: string | null
  attachBehavior?: (params: unknown) => Promise<AccountAttachResult>
  grantAnswer?: (target: DaemonTarget, current: () => boolean) => Promise<DaemonGrantAnswer>
  epoch?: () => number | null
  clientAccount?: string | null
  prePair?: boolean | 'host' | 'client'
  dropReceipt?: boolean
  ssh?: boolean
}) {
  const hostDir = tempDir()
  const clientDir = tempDir()
  const hostKey = await generateKeyPair()
  const clientKey = await generateKeyPair()
  const devices = await DeviceStore.load(hostDir, log)
  const hosts = await HostStore.load(clientDir, log)
  let daemonAccountId: string | null = options.initialAccount ?? null
  const attachedCalls: unknown[] = []
  let drop: (() => void) | undefined
  const removedDevices: string[] = []
  let pairingLink: string | null = null

  const pairing = new PairingCodes({
    hostKey: hostKey.publicKey,
    addresses: () => [{ host: '127.0.0.1', port: 4444 }],
    send: (codeId, state) => {
      if (state.state === 'waiting') pairingLink = state.link
      if (state.state === 'confirm') {
        pairing.answer(codeId, { add: true, name: 'Laptop', attempt: state.attempt ?? '' })
      }
    },
  })

  const daemonMeta = (): WelcomeDaemon => ({
    ownRelayOnly: options.ownRelayOnly === true,
    clientInfo: DAEMON_INFO,
  })

  const server: RemoteServer = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity: await ActivityLog.load(hostDir, log),
    pairing,
    host: { name: 'linux-box', platform: 'linux', version: '0.1.43' },
    uploads: path.join(hostDir, 'uploads'),
    openAgentPort: async () => memoryPorts()[0],
    account: () => daemonAccountId,
    daemon: daemonMeta,
    admin: async (deviceId, method, params) => {
      if (method === 'account.attach') {
        attachedCalls.push(params)
        if (options.attachBehavior) {
          return { result: await options.attachBehavior(params) }
        }
        const acc = (params as { account: { id: string } }).account
        daemonAccountId = acc.id
        if (options.dropReceipt) drop?.()
        return { result: { status: 'attached', accountId: acc.id, clientId: null } }
      }
      if (method === 'remote.removeDevice') {
        const target = (params as { id: string }).id
        if (target === deviceId) {
          removedDevices.push(target)
          await server.removeDevice(target)
          return { result: null }
        }
        return { error: { code: 'forbidden', message: 'forbidden' } }
      }
      return { error: { code: 'unknown_method', message: method } }
    },
    changed: () => {},
    log,
  })
  cleanups.push(() => server.stop('stopping'))

  if (options.prePair === true || options.prePair === 'host' || options.ssh) {
    await server.addDevice({
      publicKey: Buffer.from(clientKey.publicKey).toString('base64'),
      name: 'Laptop',
      kind: 'desktop',
      platform: 'macOS 26',
      model: 'MacBookPro',
      account: null,
    })
  }
  if (options.prePair === true || options.prePair === 'client') {
    await hosts.add({
      publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
      name: 'linux-box',
      platform: 'linux',
      version: '0.1.43',
      addresses: [{ host: '127.0.0.1', port: 4444 }],
      deviceName: 'Laptop',
      account: null,
    })
  }

  const granted: DaemonTarget[] = []
  const targetId = await deviceId(hostKey.publicKey)
  let checkedCount = 0
  const pairingStates: HostPairingState[] = []

  let ssh
  if (options.ssh) {
    const listener = await LoopbackListener.start(server, null, log)
    cleanups.push(() => listener.stop())
    if (!listener.port) throw new Error('Loopback unavailable')
    const report = JSON.stringify({
      publicKey: Buffer.from(hostKey.publicKey).toString('base64'),
      platform: 'linux',
      name: 'box',
      version: '0.1.43',
      port: listener.port,
    })
    const program = [
      "if (process.argv.includes('-W')) {",
      "const socket = require('node:net').connect(" + listener.port + ", '127.0.0.1')",
      'process.stdin.pipe(socket).pipe(process.stdout)',
      '} else {',
      'process.stdin.resume()',
      "console.log('kettu-ssh system Linux x86_64')",
      "console.log('kettu-ssh version 0.1.43')",
      "console.log('kettu-ssh host ' + process.argv[1])",
      '}',
    ].join('\n')
    ssh = { command: process.execPath, args: ['-e', program, '--', report], env: {} }
  }

  const client = new HostClient({
    ssh,
    installScript: async () => {
      throw new Error('No install in tests')
    },
    key: clientKey,
    hosts,
    client: { kind: 'desktop', version: '0.1.43', platform: 'macOS 26' },
    name: () => 'Laptop',
    account: () => (options.clientAccount === undefined ? 'acc_alice' : options.clientAccount),
    changed: () => {},
    pairing: (_pairId, state) => pairingStates.push(state),
    connect: async () => {
      const [deviceEnd, hostEnd] = memoryTransports()
      drop = () => hostEnd.close()
      server.accept(hostEnd)
      return deviceEnd
    },
    daemonAccount: {
      epoch: options.epoch ?? (() => 1),
      grant: async (target, current) => {
        granted.push(target)
        if (options.grantAnswer) return options.grantAnswer(target, current)
        return {
          ok: true,
          familyId: 'fam_daemon_1',
          account: {
            id: 'acc_alice',
            email: 'alice@example.com',
            name: 'Alice',
            avatarUrl: null,
          },
          subscription: 'active',
          refreshToken: 'ycr_' + 'x'.repeat(43),
        }
      },
      check: () => {
        checkedCount++
      },
    },
    timeoutMs: 5000,
    retryDelay: () => 10,
    networkCheckMs: null,
    log,
  })
  cleanups.push(() => client.stop())

  return {
    server,
    hostDir,
    clientDir,
    disconnect: () => drop?.(),
    devices,
    hosts,
    client,
    pairing,
    getPairingLink: () => pairingLink,
    pairingStates,
    granted,
    targetId,
    attachedCalls,
    removedDevices,
    checkedCount: () => checkedCount,
    signedIn: () => daemonAccountId,
    signOutHost: () => {
      daemonAccountId = null
    },
  }
}

describe('daemon 账号自动挂载与设备额度校验', () => {
  it('parseWelcome 正确解析 daemon 元数据并在字段非法时忽略', () => {
    const valid = parseWelcome({
      type: 'welcome',
      protocol: 4,
      host: { name: 'box', platform: 'linux', version: '0.1.43' },
      features: ['account-attach'],
      role: 'owner',
      device: { id: '0123456789abcdef0123456789abcdef', name: 'Mac' },
      terminal: true,
      addresses: [],
      daemon: { ownRelayOnly: false, clientInfo: DAEMON_INFO },
    })
    expect(valid?.daemon).toEqual({ ownRelayOnly: false, clientInfo: DAEMON_INFO })

    const invalid = parseWelcome({
      type: 'welcome',
      protocol: 4,
      host: { name: 'box', platform: 'linux', version: '0.1.43' },
      features: ['account-attach'],
      role: 'owner',
      device: { id: '0123456789abcdef0123456789abcdef', name: 'Mac' },
      terminal: true,
      addresses: [],
      daemon: { ownRelayOnly: 'yes', clientInfo: { kind: 'desktop' } },
    })
    expect(invalid).not.toBeNull()
    expect(invalid?.daemon).toBeUndefined()
  })

  it('通过配对码接入未登录 daemon 时自动以 new 模式代签发并挂载账号', async () => {
    const h = await createDaemonHarness({})
    h.pairing.open(1)
    const payload = parsePairingLink(h.getPairingLink()!)!
    h.client.pair(1, payload, 'MacBookPro')

    await expect.poll(() => h.pairingStates.find((s) => s.state === 'added'), POLL).toBeTruthy()
    expect(h.granted).toMatchObject([
      { clientInfo: DAEMON_INFO, hostId: h.targetId, pairId: 1, epoch: 1 },
    ])
    expect(h.attachedCalls).toHaveLength(1)
    expect(h.checkedCount()).toBe(1)
    const saved = h.hosts.list()[0]
    expect(saved?.account).toBe('acc_alice')
    expect(saved?.clientId).toBe('fam_daemon_1')
  })

  it('does not revoke after a write whose acknowledgement cannot be read', async () => {
    const h = await createDaemonHarness({
      attachBehavior: async () => ({ status: 'attached', accountId: '', clientId: null }),
    })
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'MacBookPro')
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('failed')
    expect(h.attachedCalls).toHaveLength(1)
    expect(h.checkedCount()).toBe(0)
    expect(h.removedDevices).toHaveLength(0)
  })

  it('keeps the original family on duplicate and other-account receipts', async () => {
    const h1 = await createDaemonHarness({
      attachBehavior: async () => ({
        status: 'already_signed_in',
        accountId: 'acc_alice',
        clientId: 'fam_existing',
      }),
    })
    h1.pairing.open(1)
    h1.client.pair(1, parsePairingLink(h1.getPairingLink()!)!, 'MacBookPro')
    await expect.poll(() => h1.pairingStates.find((s) => s.state === 'added'), POLL).toBeTruthy()
    expect(h1.granted).toHaveLength(1)
    expect(h1.hosts.list()[0]?.clientId).toBe('fam_existing')

    const h2 = await createDaemonHarness({
      attachBehavior: async () => ({
        status: 'other_account',
        accountId: 'acc_bob',
        clientId: null,
      }),
    })
    h2.pairing.open(1)
    h2.client.pair(1, parsePairingLink(h2.getPairingLink()!)!, 'MacBookPro')
    await expect
      .poll(() => h2.pairingStates.find((s) => s.state === 'failed'), POLL)
      .toEqual({ state: 'failed', reason: 'other_account' })
    expect(h2.granted).toHaveLength(1)
    expect(h2.hosts.list()).toHaveLength(0)
    expect(h2.removedDevices).toHaveLength(0)
  })

  it('纯自建 Relay（ownRelayOnly=true）的 daemon 完全豁免，不请求代签发也不占额度', async () => {
    const h = await createDaemonHarness({ ownRelayOnly: true })
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'MacBookPro')

    await expect.poll(() => h.pairingStates.find((s) => s.state === 'added'), POLL).toBeTruthy()
    expect(h.granted).toEqual([])
    expect(h.attachedCalls).toEqual([])
    expect(h.hosts.list()).toHaveLength(1)
  })

  it('keeps an existing connection online after a background denial', async () => {
    const h = await createDaemonHarness({
      prePair: true,
      grantAnswer: async () => ({
        ok: false,
        reason: 'device_limit',
        devices: 50,
        maxDevices: 5,
      }),
    })
    h.client.start()
    await expect.poll(() => h.granted.length, POLL).toBe(1)
    expect(h.client.list()[0]?.connection.state).toBe('online')
    expect(h.attachedCalls).toHaveLength(0)
  })
})

describe('explicit desktop Add only', () => {
  // Exercise the real grant policy between the encrypted in-memory peers and a
  // synthetic account API. An IPC probe alone is not an issuance or an attach.
  async function setup(initialAccount: string | null, clientAccount: string | null) {
    const file = path.join(tempDir(), 'account.json')
    const writes = vi.spyOn(jsonFile, 'writeFileAtomic')
    cleanups.push(() => {
      writes.mockRestore()
    })
    let prepare = 0
    let deliver = 0
    let proof: DaemonRetry | undefined
    const api = new AccountApi('https://test.invalid', async (url, init) => {
      if (url.endsWith('/prepare')) {
        prepare++
        return Response.json({
          familyId: '00000000-0000-7000-8000-000000000001',
          ticket: 'a'.repeat(43),
          account: { id: 'acc_alice', email: 'test@example.invalid' },
          subscription: { status: 'none' },
        })
      }
      if (url.endsWith('/handoff') && JSON.parse(String(init.body)).action === 'deliver') {
        deliver++
        return Response.json({ refresh_token: 'ycr_' + 'b'.repeat(43) })
      }
      throw new Error('Unexpected service operation')
    })
    const options = {
      prePair: clientAccount !== null,
      initialAccount,
      clientAccount,
      epoch: (): number | null => (options.clientAccount ? 1 : null),
      grantAnswer: (target: DaemonTarget, current: () => boolean) =>
        grantDaemon({
          api,
          file,
          accountId: 'acc_alice',
          target,
          mode: 'existing',
          retry: target.pairId === 2 ? proof : undefined,
          signedIn: () => options.clientAccount === 'acc_alice',
          ready: async () => current(),
          token: async () => 'synthetic',
        }),
    }
    const h = await createDaemonHarness(options)
    const attempts = vi.spyOn(h.client, 'attachDaemon')
    const counts = () => ({
      writes: writes.mock.calls.length,
      prepare,
      deliver,
      attach: h.attachedCalls.length,
    })
    const checkBackground = async () => {
      await expect.poll(() => attempts.mock.calls.length, POLL).toBe(1)
      await attempts.mock.results[0]!.value
      expect(counts()).toEqual({ writes: 0, prepare: 0, deliver: 0, attach: 0 })
      expect(h.signedIn()).toBeNull()
      expect(h.client.list()[0]?.connection.state).toBe('online')
    }
    const addAgain = () => {
      proof = beginDaemonPairing(1)
      h.pairing.open(2)
      h.client.pair(2, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
    }
    return { h, options, counts, checkBackground, addAgain }
  }

  it('does not sign a computer back in after its own login was removed from the account', async () => {
    const { h, checkBackground } = await setup('acc_alice', 'acc_alice')
    h.client.start()
    await expect.poll(() => h.hosts.list()[0]?.account, POLL).toBe('acc_alice')
    h.signOutHost()
    h.disconnect()
    await checkBackground()
  })

  it('keeps a computer paired while signed out when the desktop signs in later', async () => {
    const { h, options, checkBackground } = await setup(null, null)
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('added')
    expect(h.granted).toHaveLength(0)
    options.clientAccount = 'acc_alice'
    h.client.accountChanged()
    await checkBackground()
  })

  it('signs in a paired computer when the user explicitly adds it again', async () => {
    const { h, counts, checkBackground, addAgain } = await setup(null, 'acc_alice')
    h.client.start()
    await checkBackground()
    addAgain()
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('added')
    expect(counts()).toEqual({ writes: 2, prepare: 1, deliver: 1, attach: 1 })
    expect(h.signedIn()).toBe('acc_alice')
    expect(h.hosts.list()[0]?.account).toBe('acc_alice')
  })
})

describe('daemon grant session binding', () => {
  it('keeps a completed write when the transport drops before the acknowledgement', async () => {
    const h = await createDaemonHarness({ dropReceipt: true })
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('failed')
    expect(h.signedIn()).toBe('acc_alice')
    expect(h.attachedCalls).toHaveLength(1)
    expect(h.granted).toHaveLength(1)
    expect(h.removedDevices).toHaveLength(0)
  })

  it('binds the SSH setup key to the channel through a synthetic loopback forward', async () => {
    const h = await createDaemonHarness({ ssh: true })
    h.client.addSsh(7, { target: 'synthetic' }, 'Laptop')
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('added')
    expect(h.granted).toMatchObject([{ hostId: h.targetId, pairId: 7 }])
    expect(h.hosts.list()[0]?.account).toBe('acc_alice')
    expect(h.attachedCalls).toHaveLength(1)
  })

  it.each(['close', 'login', 'stop'] as const)(
    'does not attach or adopt a pending pairing after %s',
    async (event) => {
      let epoch = 1
      const gate = Promise.withResolvers<void>()
      const ended = Promise.withResolvers<boolean>()
      const h = await createDaemonHarness({
        epoch: () => epoch,
        grantAnswer: async (_, current) => {
          await gate.promise
          ended.resolve(current())
          return {
            ok: true,
            account: { id: 'acc_alice', email: 'a@example.test', name: null, avatarUrl: null },
            subscription: 'none',
            refreshToken: 'synthetic',
            familyId: 'family',
          }
        },
      })
      h.pairing.open(1)
      h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
      await expect.poll(() => h.granted.length, POLL).toBe(1)
      if (event === 'login') epoch++
      else if (event === 'stop') await h.client.stop()
      else h.client.closePairing(1)
      gate.resolve()
      expect(await ended.promise).toBe(false)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(h.hosts.list()).toHaveLength(0)
      expect(h.granted).toHaveLength(1)
      expect(h.attachedCalls).toHaveLength(0)
      expect(h.removedDevices).toHaveLength(0)
    },
  )

  it('refuses a delivered account that is not the signed-in one', async () => {
    const h = await createDaemonHarness({
      grantAnswer: async () => ({
        ok: true,
        account: { id: 'acct_bob', email: 'b@example.test', name: null, avatarUrl: null },
        subscription: 'none',
        refreshToken: 'synthetic',
        familyId: 'family',
      }),
    })
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
    await expect.poll(() => h.pairingStates.at(-1)?.state, POLL).toBe('failed')
    expect(h.attachedCalls).toHaveLength(0)
    expect(h.removedDevices).toHaveLength(0)
  })

  it.each(['disconnect', 'timeout'] as const)(
    'never replays an unacknowledged attach after %s',
    async (cause) => {
      let sent = 0
      const wire = {
        send: () => {
          sent++
        },
        sendBytes: async () => {},
        buffered: () => 0,
        drained: async () => {},
        bytes: false,
      }
      const link = new LinkRequests({ nextStream: () => 1, toMain: () => {}, log })
      link.attach(wire, 0)
      const result = link.attachAccount({}, 5)
      if (cause === 'disconnect') link.detach()
      expect(await result).toHaveProperty('error')
      link.attach(wire, 0)
      expect(sent).toBe(1)
      expect(link.waiting).toBe(0)
    },
  )
})

describe('daemon pairing at the device limit', () => {
  const atLimit = async (): Promise<DaemonGrantAnswer> => ({
    ok: false,
    reason: 'device_limit',
    devices: 5,
    maxDevices: 5,
  })

  async function setup(
    options: Parameters<typeof createDaemonHarness>[0] = {},
    capability?: 'absent' | 'unsolicited' | 'legacy',
  ) {
    const h = await createDaemonHarness({ grantAnswer: atLimit, ...options })
    const rollback = vi.spyOn(h.server, 'rollbackPairing')
    // Also catch calls rejected before reaching the host's rollback handler.
    const requests: string[] = []
    const attach = h.client.attachDaemon.bind(h.client)
    h.client.attachDaemon = (session, welcome, ...rest) => {
      if (capability === 'absent' || capability === 'legacy') {
        welcome.features = welcome.features.filter((f) => !f.startsWith('pairing-rollback-'))
        if (capability === 'legacy') welcome.features.push('pairing-rollback-v1')
      }
      if (capability === 'unsolicited') welcome.features.push('pairing-rollback-v2')
      const call = session.callBeforeAdopt.bind(session)
      session.callBeforeAdopt = (method, ...args) => {
        requests.push(method)
        return call(method, ...args)
      }
      return attach(session, welcome, ...rest)
    }
    function pair(id = 1): void {
      h.pairing.open(id)
      h.client.pair(id, parsePairingLink(h.getPairingLink()!)!, 'MacBookPro')
    }
    async function failed(count = 1): Promise<void> {
      await expect
        .poll(() => h.pairingStates.filter((s) => s.state === 'failed'), POLL)
        .toMatchObject(
          Array(count).fill({ state: 'failed', reason: 'device_limit', detail: '5/5' }),
        )
      expect(h.attachedCalls).toHaveLength(0)
      expect(requests).not.toContain('remote.removeDevice')
      expect(h.removedDevices).toHaveLength(0)
    }
    return { ...h, rollback, requests, pair, failed }
  }

  it.each([false, 'client'] as const)(
    'rolls back a fresh code approval even with a stale local record (prePair=%s)',
    async (prePair) => {
      const h = await setup({ prePair })
      h.pair()
      await h.failed()
      expect(h.requests).toEqual(['pairing.rollback'])
      expect(h.rollback).toHaveReturnedWith('closing')
      expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'removed')
      expect(h.devices.list()).toHaveLength(0)
      expect((await DeviceStore.load(h.hostDir, log)).list()).toHaveLength(0)
      expect(h.hosts.list()).toHaveLength(prePair ? 1 : 0)
    },
  )

  it('preserves a reapproved key when only the host remembers it', async () => {
    const h = await setup({ prePair: 'host' })
    const [trusted] = h.devices.list()
    h.pair()
    await h.failed()
    expect(h.requests).toEqual(['pairing.rollback'])
    expect(h.rollback).toHaveReturnedWith('preserved')
    expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'preserved')
    expect(h.devices.get(trusted!.id)?.publicKey).toBe(trusted!.publicKey)
    expect(h.hosts.list()).toHaveLength(0)
  })

  it('preserves the later approval when two code sessions fail in reverse order', async () => {
    const first = Promise.withResolvers<void>()
    const h = await setup({
      grantAnswer: async (target) => {
        if (target.pairId === 1) await first.promise
        return atLimit()
      },
    })
    h.pair(1)
    await expect.poll(() => h.granted.length, POLL).toBe(1)
    h.pair(2)
    try {
      await h.failed()
    } finally {
      first.resolve()
    }
    await h.failed(2)
    expect(h.requests).toEqual(['pairing.rollback', 'pairing.rollback'])
    expect(h.rollback).toHaveNthReturnedWith(1, 'preserved')
    expect(h.rollback).toHaveNthReturnedWith(2, 'unknown')
    expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'unconfirmed')
    expect(h.devices.list()).toHaveLength(1)
  })

  it.each(['legacy', 'absent'] as const)('treats %s rollback as unconfirmed', async (mode) => {
    const h = await setup({}, mode)
    h.pair()
    await h.failed()
    expect(h.requests).toEqual([])
    expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'unconfirmed')
    expect(h.devices.list()).toHaveLength(1)
  })

  it('reports unconfirmed cleanup with the quota failure when the rollback connection drops without a receipt', async () => {
    const h = await setup()
    h.rollback.mockImplementationOnce(() => {
      h.disconnect()
      return 'closing'
    })
    h.pair()
    await h.failed()
    expect(h.requests).toEqual(['pairing.rollback'])
    expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'unconfirmed')
    expect(h.devices.list()).toHaveLength(1)
    expect(h.hosts.list()).toHaveLength(0)
  })

  it('bounds a stalled rollback when cancel and shutdown race a failure', async () => {
    const h = await setup()
    h.rollback.mockReturnValueOnce('closing')
    h.pair()
    await expect.poll(() => h.requests.length, POLL).toBe(1)
    h.client.closePairing(1)
    await h.client.stop()
    expect(h.requests).toEqual(['pairing.rollback'])
    expect(h.rollback).toHaveBeenCalledTimes(1)
    expect(h.pairingStates.at(-1)).toMatchObject({
      state: 'failed',
      reason: 'device_limit',
      cleanup: 'unconfirmed',
    })
    expect(h.devices.list()).toHaveLength(1)
  })

  it('never interprets a plain response as durable removal', async () => {
    const h = await setup()
    const attach = h.client.attachDaemon.bind(h.client)
    h.client.attachDaemon = (session, ...rest) => {
      session.callBeforeAdopt = async () => ({ result: 'removed' })
      return attach(session, ...rest)
    }
    h.pair()
    await h.failed()
    expect(h.pairingStates.at(-1)).toHaveProperty('cleanup', 'unconfirmed')
    expect(h.devices.list()).toHaveLength(1)
    expect(h.requests).toEqual(['pairing.rollback'])
  })

  it('ignores unsolicited rollback support on a known-device connection', async () => {
    const h = await setup({ prePair: true }, 'unsolicited')
    h.pair()
    await h.failed()
    expect(h.requests).toEqual([])
    expect(h.devices.list()).toHaveLength(1)
    expect(h.hosts.list()).toHaveLength(1)
  })

  it('keeps prior SSH trust even without a local host record or ownership receipt', async () => {
    const h = await setup({ ssh: true }, 'unsolicited')
    const [trusted] = h.devices.list()
    h.client.addSsh(7, { target: 'synthetic' }, 'Laptop')
    await h.failed()
    expect(h.granted).toMatchObject([{ hostId: h.targetId, pairId: 7 }])
    expect(h.requests).toEqual([])
    expect(h.hosts.list()).toHaveLength(0)
    expect(h.devices.get(trusted!.id)).toMatchObject({
      publicKey: trusted!.publicKey,
      addedAt: trusted!.addedAt,
    })
  })
})

describe('daemon pairing completion', () => {
  function pair(h: Awaited<ReturnType<typeof createDaemonHarness>>, ssh = false) {
    if (ssh) return h.client.addSsh(1, { target: 'synthetic' }, 'Laptop')
    h.pairing.open(1)
    h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop')
  }

  async function terminal(h: Awaited<ReturnType<typeof createDaemonHarness>>) {
    await expect
      .poll(() => h.pairingStates.some((s) => s.state === 'failed' || s.state === 'added'), POLL)
      .toBe(true)
    return h.pairingStates.at(-1)!
  }

  it.each([true, 'client'] as const)(
    'only updates the relay of a signed-out daemon (prePair=%s)',
    async (prePair) => {
      const h = await createDaemonHarness({
        prePair,
        grantAnswer: async () => ({ ok: false, reason: 'failed' }),
      })
      const relay = { id: 'a'.repeat(26), urls: ['https://relay.example.invalid'] }
      vi.spyOn(h.server, 'relay').mockReturnValue({ relay })
      const attach = vi.spyOn(h.client, 'attachDaemon')
      h.pairing.open(1)
      h.client.pair(1, parsePairingLink(h.getPairingLink()!)!, 'Laptop', h.targetId)
      expect(await terminal(h)).toMatchObject({ state: 'added', updated: true })
      expect(h.client.statusOf(h.targetId)?.connection.state).toBe('online')
      expect(h.hosts.get(h.targetId)?.relay).toEqual(relay)
      expect(attach).not.toHaveBeenCalled()
      expect(h.granted.length).toBe(0)
      expect(h.attachedCalls.length).toBe(0)
      expect(h.signedIn()).toBeNull()
    },
  )

  it.each(['failed', 'conflict', 'request_revoked'] as const)(
    'rolls back only the fresh code session after %s',
    async (reason) => {
      const h = await createDaemonHarness({ grantAnswer: async () => ({ ok: false, reason }) })
      const rollback = vi.spyOn(h.server, 'rollbackPairing')
      pair(h)
      const result = await terminal(h)
      expect(result.state).toBe('failed')
      expect(rollback).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({
        cleanup: 'removed',
        reason: reason === 'failed' ? 'unreachable' : reason,
      })
      expect((await DeviceStore.load(h.hostDir, log)).list().length).toBe(0)
      expect(h.removedDevices.length + h.attachedCalls.length + h.hosts.list().length).toBe(0)
    },
  )

  it.each(['cancel', 'stop', 'login'] as const)(
    'completes one owned rollback during %s without awaiting a stalled grant',
    async (event) => {
      const gate = Promise.withResolvers<void>()
      let epoch = 1
      const h = await createDaemonHarness({
        epoch: () => epoch,
        grantAnswer: async () => {
          await gate.promise
          return { ok: false, reason: 'failed' }
        },
      })
      const rollback = vi.spyOn(h.server, 'rollbackPairing')
      pair(h)
      await expect.poll(() => h.granted.length, POLL).toBe(1)
      try {
        if (event === 'login') {
          epoch++
          gate.resolve()
        } else if (event === 'stop') await h.client.stop()
        else {
          h.client.closePairing(1)
          h.client.closePairing(1)
        }
        await expect.poll(() => rollback.mock.calls.length, { timeout: 1500 }).toBe(1)
        await expect
          .poll(async () => (await DeviceStore.load(h.hostDir, log)).list().length, POLL)
          .toBe(0)
      } finally {
        gate.resolve()
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(rollback).toHaveBeenCalledTimes(1)
      expect(h.removedDevices.length + h.attachedCalls.length + h.hosts.list().length).toBe(0)
    },
  )

  describe.each(['link', 'ssh'] as const)('existing host on %s', (method) => {
    it.each(['failed', 'conflict', 'request_revoked', 'unconfirmed'] as const)(
      'never promotes an existing host after %s',
      async (reason) => {
        const ssh = method === 'ssh'
        const h = await createDaemonHarness({
          ssh,
          prePair: true,
          grantAnswer: async () => ({ ok: false, reason }),
        })
        const rollback = vi.spyOn(h.server, 'rollbackPairing')
        pair(h, ssh)
        const result = await terminal(h)
        expect(result.state).toBe('failed')
        if (reason !== 'failed') expect(result).toHaveProperty('reason', reason)
        expect(h.checkedCount() + h.attachedCalls.length + h.removedDevices.length).toBe(0)
        expect(rollback).not.toHaveBeenCalled()
        expect(h.hosts.get(h.targetId)?.account).toBeNull()
        expect((await DeviceStore.load(h.hostDir, log)).list().length).toBe(1)
      },
    )
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const)(
    'stops when logout wins the race with a signed-out welcome (ssh=%s, at welcome=%s)',
    async (ssh, atWelcome) => {
      let epoch: number | null = 1
      const options = {
        ssh,
        prePair: true,
        epoch: () => epoch,
        clientAccount: 'acc_alice' as string | null,
      }
      const h = await createDaemonHarness(options)
      const logout = () => {
        epoch = null
        options.clientAccount = null
      }
      const daemon = h.server.options.daemon!
      if (atWelcome)
        vi.spyOn(h.server.options, 'daemon').mockImplementationOnce(() => {
          logout()
          return daemon()
        })
      pair(h, ssh)
      if (!atWelcome) logout()
      expect((await terminal(h)).state).toBe('failed')
      expect(epoch).toBeNull()
      expect(h.granted.length + h.attachedCalls.length).toBe(0)
      expect(h.devices.list()).toHaveLength(1)
    },
  )

  it.each(['network', 'conflict', 'request_revoked', 'unconfirmed'] as const)(
    'does not reissue a background grant after %s and keeps the link online',
    async (reason) => {
      const h = await createDaemonHarness({
        prePair: true,
        grantAnswer: async () => ({ ok: false, reason }),
      })
      h.client.start()
      await expect.poll(() => h.granted.length, POLL).toBe(1)
      h.client.accountChanged()
      h.client.accountChanged()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(h.client.list()[0]?.connection.state).toBe('online')
      expect(h.granted.length).toBe(1)
      expect(h.attachedCalls.length).toBe(0)
    },
  )

  it('never repeats an inconclusive background grant on transport resume', async () => {
    const h = await createDaemonHarness({
      prePair: true,
      grantAnswer: async () => ({ ok: false, reason: 'unconfirmed' }),
    })
    const connected = vi.spyOn(h.server, 'accept')
    h.client.start()
    await expect.poll(() => h.granted.length, POLL).toBe(1)
    h.disconnect()
    await expect.poll(() => connected.mock.calls.length, POLL).toBeGreaterThan(1)
    await expect.poll(() => h.client.list()[0]?.connection.state, POLL).toBe('online')
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.granted.length).toBe(1)
  })

  it('does not sign a paired computer in again when it reconnects signed out', async () => {
    const h = await createDaemonHarness({})
    const connected = vi.spyOn(h.server, 'accept')
    pair(h)
    expect((await terminal(h)).state).toBe('added')
    expect(h.granted.length).toBe(1)
    const before = connected.mock.calls.length
    h.signOutHost()
    h.disconnect()
    await expect.poll(() => connected.mock.calls.length, POLL).toBeGreaterThan(before)
    await expect.poll(() => h.client.list()[0]?.connection.state, POLL).toBe('online')
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.granted.length).toBe(1)
    expect(h.signedIn()).toBeNull()
  })

  it('does not roll back an uncertain delivery', async () => {
    const h = await createDaemonHarness({
      grantAnswer: async () => ({ ok: false, reason: 'unconfirmed' }),
    })
    const rollback = vi.spyOn(h.server, 'rollbackPairing')
    pair(h)
    expect(await terminal(h)).toMatchObject({ state: 'failed', reason: 'unconfirmed' })
    expect(rollback).not.toHaveBeenCalled()
    expect(h.devices.list().length).toBe(1)
  })

  it('keeps a signed-in host and its trust when cancellation crosses attach', async () => {
    const gate = Promise.withResolvers<void>()
    const h = await createDaemonHarness({
      attachBehavior: async () => {
        await gate.promise
        return { status: 'attached', accountId: 'acc_alice', clientId: null }
      },
    })
    const rollback = vi.spyOn(h.server, 'rollbackPairing')
    pair(h)
    await expect.poll(() => h.attachedCalls.length, POLL).toBe(1)
    h.client.closePairing(1)
    gate.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(rollback).not.toHaveBeenCalled()
    expect((await DeviceStore.load(h.hostDir, log)).list().length).toBe(1)
    expect(h.hosts.list().length).toBe(0)
  })

  it.each(['secret', 'profile', 'subscription', 'family'] as const)(
    'rejects a malformed delivered %s before attach',
    async (bad) => {
      const h = await createDaemonHarness({
        grantAnswer: async () => ({
          ok: true,
          account: {
            id: 'acc_alice',
            email: bad === 'profile' ? '' : 'test@example.invalid',
            name: null,
            avatarUrl: null,
          },
          subscription: bad === 'subscription' ? '' : 'none',
          familyId: bad === 'family' ? 'bad family' : 'family',
          refreshToken: bad === 'secret' ? 'malformed' : 'ycr_' + 'x'.repeat(43),
        }),
      })
      pair(h)
      expect((await terminal(h)).state).toBe('failed')
      expect(h.attachedCalls.length).toBe(0)
    },
  )

  it.each(['missing identity', 'wrong family', 'wrong account'] as const)(
    'keeps an inconclusive receipt with %s out of added and rollback',
    async (fault) => {
      const h = await createDaemonHarness({
        attachBehavior: async () => ({
          status: fault === 'wrong account' ? 'already_signed_in' : 'attached',
          accountId:
            fault === 'missing identity'
              ? null
              : fault === 'wrong account'
                ? 'acc_other'
                : 'acc_alice',
          clientId: fault === 'wrong family' ? 'mismatch' : null,
        }),
      })
      const rollback = vi.spyOn(h.server, 'rollbackPairing')
      pair(h)
      expect(await terminal(h)).toMatchObject({ state: 'failed', reason: 'unconfirmed' })
      expect(rollback).not.toHaveBeenCalled()
      expect(h.attachedCalls.length).toBe(1)
      expect(h.devices.list().length).toBe(1)
    },
  )

  it.each(['new', 'existing', 'ssh'] as const)(
    'never reports added on a failed local %s save and retries only the file',
    async (kind) => {
      const h = await createDaemonHarness({ ssh: kind === 'ssh', prePair: kind === 'existing' })
      const rollback = vi.spyOn(h.server, 'rollbackPairing')
      const unblock = blockFileWrites(path.join(h.clientDir, 'remote', 'hosts.json'))
      try {
        pair(h, kind === 'ssh')
        const result = await terminal(h)
        expect(result).toMatchObject({ state: 'failed', reason: 'save_failed', signedIn: true })
        expect(h.signedIn()).toBe('acc_alice')
        expect(rollback).not.toHaveBeenCalled()
        expect((await HostStore.load(h.clientDir, log)).get(h.targetId)?.account ?? null).toBeNull()
        expect(h.hosts.get(h.targetId)?.account ?? null).toBeNull()
      } finally {
        unblock()
      }
      await h.hosts.flush()
      expect((await HostStore.load(h.clientDir, log)).get(h.targetId)?.account).toBe('acc_alice')
      expect(h.attachedCalls.length).toBe(1)
      expect(h.granted.length).toBe(1)
    },
  )

  it('respects a local removal while the failed write is pending', async () => {
    const h = await createDaemonHarness({ prePair: true })
    const unblock = blockFileWrites(path.join(h.clientDir, 'remote', 'hosts.json'))
    try {
      pair(h)
      expect(await terminal(h)).toMatchObject({ state: 'failed', reason: 'save_failed' })
      await h.hosts.remove(h.targetId)
    } finally {
      unblock()
    }
    await h.hosts.flush()
    expect((await HostStore.load(h.clientDir, log)).get(h.targetId)).toBeNull()
    expect(h.hosts.get(h.targetId)).toBeNull()
    expect(h.attachedCalls.length).toBe(1)
  })

  it('does not accept a new host on a read-only store', async () => {
    const dir = tempDir()
    mkdirSync(path.join(dir, 'remote'))
    writeFileSync(
      path.join(dir, 'remote', 'hosts.json'),
      JSON.stringify({ version: 999, hosts: [] }),
    )
    const hosts = await HostStore.load(dir, log)
    const key = await generateKeyPair()
    const result = await hosts.add({
      publicKey: Buffer.from(key.publicKey).toString('base64'),
      name: 'box',
      platform: 'linux',
      version: '1',
      addresses: [],
      deviceName: 'Laptop',
      account: null,
    })
    expect(result === null).toBe(true)
    expect(hosts.list().length).toBe(0)
  })
})
