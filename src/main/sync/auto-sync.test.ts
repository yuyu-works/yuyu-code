// When sync runs on its own, and when it leaves the user alone.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus } from '@shared/account'
import type { HostEvent } from '@shared/agent-host'
import { CONFIG_SYNC_CORE_DOMAINS, type ConfigSyncBackendOption } from '@shared/config-sync'
import { watchSyncedChanges } from '../../agent-host/sync-changes'
import { UnreadFileError } from '../json-file'
import {
  EXIT_FLUSH_MS,
  FIRST_SYNC_MS,
  hasNetwork,
  PULL_INTERVAL_MS,
  RETRY_DELAYS_MS,
  SETTLE_MS,
} from './auto-sync'
import { ChangeHandover } from './change-handover'
import { SyncBackendError } from './cloud-backend'
import { InMemorySyncKeyStore } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { ConfigSyncManager } from './manager'
import { PluginSyncStorageBackend } from './plugin-backend'
import { ConfigSyncService, type ConfigSyncServiceDeps } from './service'
import { device, gatewayBackend, manager, removeDevices, service } from './test-devices'
import { SyncClock } from './testing/clock'
import { FakeVault, SettingsAdapter } from './testing/fakes'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const TITLES = 'general.sessionTitleConstraints'

/** Counts what reaches the cloud and fails on request. */
class CountingVault extends FakeVault {
  pulls = 0
  writes = 0
  failure: Error | null = null
  hang = false

  override async status() {
    this.pulls += 1
    if (this.hang) await new Promise(() => {})
    if (this.failure) throw this.failure
    return super.status()
  }

  override async put(params: Parameters<FakeVault['put']>[0]) {
    this.writes += 1
    return super.put(params)
  }
}

const SIGNED_OUT = { state: 'signed-out', reason: null, failure: null } as AccountStatus
const SIGNED_IN = {
  state: 'signed-in',
  account: { id: 'acc-auto' },
  plan: null,
  subscription: 'none',
  manageUrl: '',
} as unknown as AccountStatus

const dirs: string[] = []
const services: ConfigSyncService[] = []
let lookups: Array<Promise<unknown>> = []
/** Of the test that runs, which `setup` and `running` keep for it. */
let clock: SyncClock

beforeEach(() => {
  clock = new SyncClock([
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'performance',
    'Date',
  ])
  lookups = []
  const { pendingLocalChanges } = ConfigSyncManager.prototype
  vi.spyOn(ConfigSyncManager.prototype, 'pendingLocalChanges').mockImplementation(function (
    this: ConfigSyncManager,
  ) {
    const lookup = pendingLocalChanges.call(this)
    lookups.push(lookup)
    return lookup
  })
})

afterEach(async () => {
  for (const service of services.splice(0)) service.stop()
  await clock.end()
  vi.restoreAllMocks()
  await removeDevices()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function setup() {
  const own = clock
  const vault = new CountingVault()
  const plugins: ConfigSyncBackendOption[] = []
  let recoveryCode: string | null = null
  const device = async (
    id: string,
    settings: Record<string, Record<string, unknown>> = { general: {} },
    clockOffset = 0,
    /** What the app that ran before on the same computer left. */
    before?: { dir: string; adapter: SettingsAdapter; keyStore: InMemorySyncKeyStore },
  ) => {
    const dir = before?.dir ?? (await mkdtemp(join(tmpdir(), 'kettu-auto-sync-')))
    if (!before) dirs.push(dir)
    const adapter = before?.adapter ?? new SettingsAdapter(settings)
    const computer = { online: true, hostReady: true, account: SIGNED_IN, hostHangs: false }
    const keyStore = before?.keyStore ?? new InMemorySyncKeyStore()
    // The agent host tells of its changes a moment later, and of all of them when it is asked.
    const hostChanges = watchSyncedChanges(() => service.localChanged())
    const handover: ChangeHandover = new ChangeHandover((requestId) => {
      if (computer.hostHangs) return true
      hostChanges.flush()
      handover.answered(requestId)
      return true
    })
    const warnings: string[] = []
    const service = new ConfigSyncService({
      userDataPath: dir,
      getDeviceId: () => id,
      getDeviceName: () => id,
      getAccountStatus: () => computer.account,
      isCloudEnabled: () => true,
      getAccessToken: async () => 'token',
      keyStore,
      adapter,
      createBackend: () => vault,
      listPluginBackends: () => plugins.map((plugin) => ({ ...plugin })),
      now: () => Date.now() + clockOffset,
      log: { info: () => {}, warn: (message) => void warnings.push(message), error: () => {} },
    })
    services.push(service)
    // As the stores do for whoever writes to them, a sync included.
    const { applyRemoteChanges } = SettingsAdapter.prototype
    adapter.applyRemoteChanges = async (batch) => {
      await applyRemoteChanges.call(adapter, batch)
      service.localChanged()
    }
    await service.start()
    // The domains the workspace in memory has.
    for (const domain of CONFIG_SYNC_CORE_DOMAINS) {
      await service.setDomainEnabled(domain, domain === 'settings' || domain === 'commands-roles')
    }
    const write = (key: string, value: unknown) => {
      const [section, field] = key.split('.') as [string, string]
      const all = adapter.settings as Record<string, Record<string, unknown>>
      adapter.settings = { ...all, [section]: { ...all[section], [field]: value } }
    }
    return {
      dir,
      adapter,
      computer,
      keyStore,
      service,
      warnings,
      get: (key: string) => {
        const [section, field] = key.split('.') as [string, string]
        return (adapter.settings as Record<string, Record<string, unknown>>)[section]?.[field]
      },
      set: (key: string, value: unknown) => {
        write(key, value)
        service.localChanged()
      },
      /** A change in one of the agent host's stores, such as a memory. */
      setInHost: (key: string, value: unknown) => {
        write(key, value)
        hostChanges.saw({ type: 'memory.changed' } as HostEvent)
      },
      /** Turns sync on, by hand as in the settings. */
      join: async () => {
        if (recoveryCode === null) {
          recoveryCode = (await service.enableFresh()).recovery.recoveryCode
        } else await service.restoreWithRecoveryCode(recoveryCode)
      },
      automatic: () => {
        own.ensureRuns()
        service.startAutomatic({
          hostReady: () => computer.hostReady,
          online: () => computer.online,
          handOver: () => handover.ask(),
        })
      },
    }
  }
  const pass = (ms: number) => own.pass(ms)
  /** Two computers that are in sync, with automatic sync past its first pull. */
  const pair = async (clockOffset = 0) => {
    const a = await device('a', { general: { [TITLES.split('.')[1]!]: 'short' } })
    const b = await device('b', { general: {} }, clockOffset)
    await a.join()
    await b.join()
    a.automatic()
    b.automatic()
    await pass(MINUTE)
    vault.pulls = 0
    vault.writes = 0
    return [a, b] as const
  }
  return { vault, plugins, device, pair, pass }
}

/** A computer with the real backend, on which nothing but the time and the user starts a sync. */
async function running(deps: Partial<ConfigSyncServiceDeps> = {}) {
  const own = clock
  const gateway = new FakeSyncGateway()
  const computer = await device()
  await computer.write('a', 'v1')
  const session = { id: 'A' as string | null }
  const start = async (): Promise<ConfigSyncService> => {
    // Apart from the synced folder, whose changes the system would tell at a time of its own.
    const userDataPath = join(computer.dir, 'data')
    const sync = service(computer, gateway, session, { userDataPath, ...deps })
    services.push(sync)
    await sync.start()
    own.ensureRuns()
    sync.startAutomatic({ hostReady: () => true, online: () => true, handOver: async () => {} })
    return sync
  }
  const launch = () => own.track(start())
  /** How long until the cloud is asked for anything, or null when it is not for half a day. */
  const next = async (): Promise<number | null> => {
    await own.settle()
    gateway.requests.length = 0
    const from = performance.now()
    while (vi.getTimerCount() > 0 && performance.now() - from < DAY / 2) {
      await own.step()
      if (gateway.requests.length > 0) return performance.now() - from
    }
    return null
  }
  const pass = (ms: number) => own.pass(ms)
  return { gateway, computer, session, sync: await launch(), launch, next, pass }
}

describe('automatic sync', () => {
  it('runs a minute after the start and then every 30 minutes, only while sync is on', async () => {
    const { gateway, computer, sync, launch, next } = await running()
    expect(await next()).toBe(null)
    await sync.enableFresh()
    expect(await next()).toBe(30 * MINUTE)
    sync.stop()
    expect(await next()).toBe(null)

    const again = await launch()
    await computer.write('b', 'v1')
    expect(await next()).toBe(MINUTE)
    expect(gateway.live('A')).toHaveLength(2)
    expect(await next()).toBe(30 * MINUTE)
    await again.setEnabled(false)
    expect(await next()).toBe(null)
  })

  it('runs a few seconds after a conflict is resolved, so the others get the answer', async () => {
    const { gateway, computer, sync, next } = await running()
    await sync.enableFresh()
    await sync.syncNow()
    const other = await device()
    await other.keys.saveKey('A', (await computer.keys.loadKey('A'))!.masterKey)
    const far = manager(other, gateway, 'dev-b', {
      accountId: 'A',
      backend: gatewayBackend(gateway, 'A', 'dev-b'),
    })
    await far.sync()
    await other.write('a', 'theirs')
    await far.sync()
    await computer.write('a', 'mine')
    const [conflict] = (await sync.syncNow()).conflicts

    await sync.resolveConflict({ id: conflict!.id, strategy: 'local' })
    expect(await next()).toBeLessThanOrEqual(5_000)
    expect(await next()).toBe(30 * MINUTE)
    await far.sync()
    expect(await other.read('a')).toBe('mine')
  })

  it('waits longer after each failure of the service, two hours at most', async () => {
    const { gateway, sync, next } = await running()
    await sync.enableFresh()
    gateway.fault = () => ({ status: 500 })
    const waits: Array<number | null> = []
    for (let round = 0; round < 6; round++) waits.push(await next())
    expect(waits).toEqual([30, 30, 60, 120, 120, 120].map((minutes) => minutes * MINUTE))
    gateway.fault = null
    expect(await next()).toBe(120 * MINUTE)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('starts over with the waits of the other kind of failure', async () => {
    const { gateway, sync, next } = await running()
    await sync.enableFresh()
    const offline = (): never => {
      throw new TypeError('fetch failed')
    }
    const broken = () => ({ status: 500 })
    const waits: Array<number | null> = []
    for (const fault of [offline, offline, offline, broken, broken, offline, offline]) {
      gateway.fault = fault
      waits.push(await next())
    }
    expect(waits).toEqual([30, 1, 2, 5, 30, 60, 1].map((minutes) => minutes * MINUTE))
    gateway.fault = null
    expect(await next()).toBe(2 * MINUTE)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('stops for this launch when the service has no sync', async () => {
    const { gateway, session, sync, launch, next } = await running()
    await sync.enableFresh()
    gateway.fault = () => ({ status: 503, error: 'sync_disabled' })
    expect(await next()).toBe(30 * MINUTE)
    gateway.fault = null
    for (const id of ['A', 'B', 'A']) {
      session.id = id
      await sync.onAccountChanged()
      sync.resumed()
      expect(await next()).toBe(null)
    }
    sync.stop()
    await launch()
    expect(await next()).toBe(MINUTE)
  })

  it.each(['vault_erased', 'invalid_token'])(
    'stops after %s until signing in again',
    async (error) => {
      const { gateway, session, sync, next } = await running()
      await sync.enableFresh()
      gateway.fault = () => ({ status: error === 'vault_erased' ? 403 : 401, error })
      expect(await next()).toBe(30 * MINUTE)
      const code = error === 'vault_erased' ? error : 'unauthorized'
      expect((await sync.getState()).errorCode).toBe(code)
      gateway.fault = null
      sync.resumed()
      expect(await next()).toBe(null)
      for (const id of [null, 'A']) {
        session.id = id
        await sync.onAccountChanged()
      }
      expect(await next()).toBe(MINUTE)
      expect(await next()).toBe(30 * MINUTE)
    },
  )

  it('keeps looking without a subscription, and syncs once the account has one', async () => {
    const { gateway, sync, next } = await running()
    await sync.enableFresh()
    gateway.fault = () => ({ status: 403, error: 'pro_required' })
    expect(await next()).toBe(30 * MINUTE)
    expect(await next()).toBe(30 * MINUTE)
    gateway.fault = null
    await sync.onAccountChanged()
    expect(await next()).toBeLessThanOrEqual(5_000)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('tries again soon when no token can be had, which refuses no sign-in', async () => {
    const token = { offline: false }
    const { gateway, sync, next, pass } = await running({
      getAccessToken: async () => (token.offline ? null : gateway.tokenOf('A')),
    })
    await sync.enableFresh()
    token.offline = true
    await pass(PULL_INTERVAL_MS + MINUTE)
    expect(await sync.getState()).toMatchObject({ status: 'error', errorCode: 'network' })
    token.offline = false
    expect(await next()).toBeLessThanOrEqual(2 * MINUTE)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('tries again soon when the key does not read, which refuses no sign-in', async () => {
    const { computer, gateway, sync, next, pass } = await running()
    await sync.enableFresh()
    gateway.requests.length = 0
    const read = vi.spyOn(computer.keys, 'loadKey')
    read.mockRejectedValue(new UnreadFileError('key.json', 'EIO: i/o error'))
    await pass(PULL_INTERVAL_MS + MINUTE)
    expect(gateway.requests).toEqual([])
    expect(await sync.getState()).toMatchObject({ status: 'error', errorCode: null })
    read.mockRestore()
    expect(await next()).toBeLessThanOrEqual(2 * MINUTE)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('goes on with a change of account whose settings read a moment later', async () => {
    const { computer, session, sync, next } = await running()
    await sync.enableFresh()
    const file = join(computer.dir, 'data', 'sync', 'B', 'config.json')
    await mkdir(file, { recursive: true })
    const timers = vi.getTimerCount()
    session.id = 'B'
    const changed = sync.onAccountChanged()
    // It did not read, and is to be tried again.
    while (vi.getTimerCount() === timers) await new Promise((resolve) => setImmediate(resolve))
    await rm(file, { recursive: true })
    await changed
    expect((await sync.getState()).enabled).toBe(false)
    session.id = 'A'
    await sync.onAccountChanged()
    expect(await next()).toBe(MINUTE)
  })

  it('makes up for a start whose settings did not read', async () => {
    const { computer, sync, launch, next, pass } = await running()
    await sync.enableFresh()
    sync.stop()
    const file = join(computer.dir, 'data', 'sync', 'owner.json')
    const text = await readFile(file)
    await rm(file)
    await mkdir(file)
    const launched = launch()
    await pass(2_000)
    await launched
    expect(await next()).toBe(null)

    await rm(file, { recursive: true })
    await writeFile(file, text)
    expect(await next()).toBeLessThanOrEqual(RETRY_DELAYS_MS.at(-1)! + FIRST_SYNC_MS)
    expect(await next()).toBe(30 * MINUTE)
  })

  it('leaves the cloud alone while the user has something to decide', async () => {
    const { gateway, session, sync, next } = await running()
    await sync.enableFresh()
    gateway.renew('A')
    expect(await next()).toBe(30 * MINUTE)
    expect((await sync.getState()).status).toBe('generation_mismatch')
    sync.resumed()
    expect(await next()).toBe(null)

    session.id = 'B'
    await sync.onAccountChanged()
    await sync.setEnabled(true)
    expect(await next()).toBe(null)
  })
})

describe('when cloud sync runs by itself (#8680)', () => {
  it('asks for nothing while sync is off', async () => {
    const { vault, device, pass } = setup()
    const a = await device('a')
    a.automatic()
    a.set(TITLES, 'short')
    a.service.resumed()
    a.computer.online = false
    await pass(MINUTE)
    a.computer.online = true
    await pass(2 * PULL_INTERVAL_MS)
    await a.service.flushAutomatic()
    expect(vault.pulls).toBe(0)
    expect(lookups).toHaveLength(0)
  })

  it('pulls once for a start, a wake-up and the network that come together', async () => {
    const { vault, device, pass } = setup()
    const a = await device('a')
    await a.join()
    vault.pulls = 0
    a.computer.hostReady = false
    a.automatic()
    a.service.resumed()
    await pass(10_000)
    expect(vault.pulls).toBe(0)
    a.computer.hostReady = true
    // The first minute belongs to the start, whatever else asks for a sync.
    await pass(45_000)
    expect(vault.pulls).toBe(0)
    await pass(15_000)
    expect(vault.pulls).toBe(1)

    a.computer.online = false
    await pass(MINUTE)
    a.computer.online = true
    // The network is noticed after 5 seconds, and the wake-up comes before the pull it asked for.
    await vi.advanceTimersByTimeAsync(6_000)
    a.service.resumed()
    await pass(MINUTE)
    expect(vault.pulls).toBe(2)
  })

  it('looks every half hour and writes nothing when nothing changed', async () => {
    const { vault, pair, pass } = setup()
    await pair()
    await pass(6 * PULL_INTERVAL_MS + MINUTE)
    expect(vault.pulls).toBe(2 * 6)
    expect(vault.writes).toBe(0)
  })

  it('uploads changes once, after they have been quiet for 30 seconds', async () => {
    const { vault, pair, pass } = setup()
    const [a] = await pair()
    for (const text of ['one', 'two', 'three', 'four']) {
      a.set(TITLES, text)
      await pass(20_000)
    }
    expect(vault.writes).toBe(0)
    await pass(SETTLE_MS)
    expect(vault.writes).toBe(1)
    await pass(10 * MINUTE)
    expect(vault.writes).toBe(1)
  })

  it('does not wait for signals that change nothing', async () => {
    const { vault, pair, pass } = setup()
    const [a] = await pair()
    a.set(TITLES, 'changed')
    for (let i = 0; i < 18; i += 1) {
      await pass(5_000)
      a.service.localChanged()
    }
    expect(vault.writes).toBe(1)
  })

  it('does not send back what a sync wrote, however long two computers run', async () => {
    const { vault, pair, pass } = setup()
    const [a, b] = await pair()
    for (let turn = 0; turn < 4; turn += 1) {
      const [from, to] = turn % 2 === 0 ? [a, b] : [b, a]
      from.set(TITLES, `turn ${turn}`)
      await pass(PULL_INTERVAL_MS + 2 * MINUTE)
      expect(to.get(TITLES)).toBe(`turn ${turn}`)
      expect(vault.writes).toBe(turn + 1)
    }
    await pass(4 * PULL_INTERVAL_MS)
    expect(vault.writes).toBe(4)
  }, 30_000)

  it('uploads what was changed while a sync ran', async () => {
    const { vault, pair, pass } = setup()
    const [a] = await pair()
    a.set(TITLES, 'first')
    vault.beforePut = async () => {
      a.set(TITLES, 'second')
    }
    await pass(2 * MINUTE)
    expect(vault.writes).toBe(2)
    expect((await a.service.getState()).conflicts).toHaveLength(0)
  })
})

describe('when an automatic sync fails (#8680)', () => {
  it('waits longer each time, says why, and catches up when the network is back', async () => {
    const { vault, pair, pass } = setup()
    const [a, b] = await pair()
    b.service.stop()
    vault.failure = new SyncBackendError('network', 'getaddrinfo ENOTFOUND')
    a.set(TITLES, 'offline')
    await pass(MINUTE)
    expect(vault.pulls).toBe(1)
    const state = await a.service.getState()
    expect(state.error).toBe('getaddrinfo ENOTFOUND')
    expect(state.lastSyncAt).not.toBeNull()
    // Then 1, 2, 5, 10 and 30 minutes apart, whatever changes meanwhile.
    a.set(TITLES, 'still offline')
    await pass(10 * MINUTE)
    expect(vault.pulls).toBe(4)
    await pass(80 * MINUTE)
    expect(vault.pulls).toBe(7)

    a.computer.online = false
    await pass(PULL_INTERVAL_MS + MINUTE)
    expect(vault.pulls).toBe(7)
    vault.failure = null
    a.computer.online = true
    await pass(MINUTE)
    expect(vault.pulls).toBe(8)
    expect(vault.writes).toBe(1)
    expect((await a.service.getState()).error).toBeNull()
  })

  it('brings together what two computers changed while one was offline', async () => {
    const { pair, pass } = setup()
    const [a, b] = await pair()
    a.computer.online = false
    a.set(TITLES, 'from a')
    b.set('appearance.theme', 'dark')
    await pass(5 * MINUTE)
    expect(b.get(TITLES)).toBe('short')
    a.computer.online = true
    await pass(PULL_INTERVAL_MS + 2 * MINUTE)
    for (const { get } of [a, b]) {
      expect([get(TITLES), get('appearance.theme')]).toEqual(['from a', 'dark'])
    }
  })

  it('leaves a refused sign-in to the user until they sign in again', async () => {
    const { vault, pair, pass } = setup()
    const [a, b] = await pair()
    b.service.stop()
    vault.failure = new SyncBackendError('unauthorized', 'Unauthorized', { status: 401 })
    a.set(TITLES, 'changed')
    await pass(3 * PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(1)
    vault.failure = null
    // News of the same sign-in, such as another plan, does not make it one that is taken.
    await a.service.onAccountChanged()
    await pass(PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(1)
    for (const account of [SIGNED_OUT, SIGNED_IN]) {
      a.computer.account = account
      await a.service.onAccountChanged()
    }
    await pass(MINUTE)
    expect(vault.writes).toBe(1)
  })

  it('leaves a sign-in the server of a plugin refused to the user (#9724)', async () => {
    const { vault, plugins, device, pass } = setup()
    const id = 'plugin:p0123456789ab:webdav'
    const plugin: ConfigSyncBackendOption = { id, name: 'WebDAV', kind: 'plugin' }
    plugins.push(plugin, { id: 'plugin:pba9876543210:other', name: 'Other', kind: 'plugin' })
    const a = await device('a')
    await a.service.setBackend(id)
    await a.join()
    a.automatic()
    await a.service.onPluginBackendsChanged()
    await pass(MINUTE)
    vault.pulls = 0
    const refused = new PluginSyncStorageBackend({
      backendId: id,
      invoke: async () => ({ ok: false, code: 'invalid_response', message: 'No', status: 401 }),
    })
    vault.failure = await refused.status().then(
      () => null,
      (error: Error) => error,
    )
    a.set(TITLES, 'changed')
    await pass(3 * PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(1)

    // What changes in another plugin does not make the password right.
    plugins[1]!.settingsRevision = 1
    await a.service.onPluginBackendsChanged()
    a.service.handleIncomingPeerNotification({
      accountId: 'acc-auto',
      sourceDeviceId: 'b',
      vaultGeneration: 1,
      sentAt: 0,
      changes: [],
    })
    await pass(PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(1)

    vault.failure = null
    vault.writes = 0
    plugin.settingsRevision = 1
    await a.service.onPluginBackendsChanged()
    await pass(MINUTE)
    expect(vault.pulls).toBeGreaterThan(1)
    expect(vault.writes).toBe(1)
  })

  it('asks for nothing while signed out or without the key', async () => {
    const { vault, device, pass } = setup()
    const a = await device('a')
    await a.join()
    vault.pulls = 0
    a.computer.account = SIGNED_OUT
    a.automatic()
    a.set(TITLES, 'changed')
    await pass(2 * PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(0)
    a.computer.account = SIGNED_IN
    await a.service.onAccountChanged()
    await pass(MINUTE)
    expect(vault.pulls).toBe(1)
    a.service.stop()

    const b = await device('b')
    await b.service.setEnabled(true)
    b.automatic()
    b.set(TITLES, 'changed')
    await pass(20 * MINUTE)
    expect(vault.pulls).toBe(1)
  })
})

describe('when a check before an automatic sync fails (#10023)', () => {
  type Device = Awaited<ReturnType<ReturnType<typeof setup>['pair']>>[0]
  const broken = new UnreadFileError('key.json', 'EIO: i/o error')
  const failReady = ({ keyStore }: Device) => vi.spyOn(keyStore, 'hasKey').mockRejectedValue(broken)
  const failManager = ({ service }: Device) =>
    vi
      .spyOn(
        service as unknown as { managerOf: () => Promise<ConfigSyncManager | null> },
        'managerOf',
      )
      .mockRejectedValue(broken)

  /** One computer whose next regular look at the cloud is a minute away. */
  const beforePull = async () => {
    const { vault, pair, pass } = setup()
    const [a, b] = await pair()
    b.service.stop()
    await pass(PULL_INTERVAL_MS - MINUTE)
    expect(vault.pulls).toBe(0)
    return { vault, a, pass }
  }

  it.each([
    ['the key cannot be read', failReady],
    ['the sync cannot be prepared', failManager],
  ])('tries again after the usual waits when %s', async (_, fail) => {
    const { vault, a, pass } = await beforePull()
    const check = fail(a)
    await pass(2 * MINUTE)
    // The failed pull and those 1, 2, 5, 10 and 30 minutes apart, whatever changes meanwhile.
    a.set(TITLES, 'changed')
    await pass(50 * MINUTE)
    expect(check).toHaveBeenCalledTimes(6)
    expect(vault.pulls).toBe(0)
    // Once, and without the name of the file.
    expect(a.warnings).toEqual(['Automatic config sync: Error: UnreadFileError'])

    check.mockRestore()
    await pass(RETRY_DELAYS_MS.at(-1)!)
    expect(vault.writes).toBe(1)
    const { pulls } = vault
    await pass(PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(pulls + 1)
  })

  it('looks again at its regular time after one that was not ready', async () => {
    const { vault, a, pass } = await beforePull()
    const check = vi.spyOn(a.keyStore, 'hasKey').mockResolvedValue(false)
    await pass(PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(0)
    check.mockRestore()
    await pass(PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(1)
  })

  it('uploads a change although looking for it failed once', async () => {
    const { vault, pair, pass } = setup()
    const [a] = await pair()
    vi.mocked(ConfigSyncManager.prototype.pendingLocalChanges).mockRejectedValueOnce(broken)
    a.set(TITLES, 'changed')
    await pass(SETTLE_MS)
    expect(vault.writes).toBe(0)
    await pass(MINUTE)
    expect(vault.writes).toBe(1)
    // The retry took the place of the regular pull instead of running beside it.
    vault.pulls = 0
    await pass(PULL_INTERVAL_MS + MINUTE)
    expect(vault.pulls).toBe(2)
  })

  it('does not put off a sync that was asked for while the check ran', async () => {
    const { vault, a, pass } = await beforePull()
    let fail!: (error: Error) => void
    vi.spyOn(a.keyStore, 'hasKey').mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject)),
    )
    await pass(2 * MINUTE)
    a.service.resumed()
    fail(broken)
    await pass(15_000)
    expect(vault.pulls).toBe(1)
  })

  it('stops while sync is off, signed out or offline', async () => {
    const { vault, a, pass } = await beforePull()
    const check = failReady(a)
    await pass(2 * MINUTE)
    const calls = check.mock.calls.length
    expect(calls).toBeGreaterThan(0)

    a.computer.online = false
    await pass(2 * PULL_INTERVAL_MS)
    expect(check).toHaveBeenCalledTimes(calls)
    a.computer.online = true
    await pass(MINUTE)
    expect(check.mock.calls.length).toBeGreaterThan(calls)

    a.computer.account = SIGNED_OUT
    await pass(RETRY_DELAYS_MS.at(-1)!)
    check.mockClear()
    await pass(2 * PULL_INTERVAL_MS)
    expect(check).not.toHaveBeenCalled()

    a.computer.account = SIGNED_IN
    await a.service.onAccountChanged()
    await pass(MINUTE)
    expect(check).toHaveBeenCalled()
    await a.service.setEnabled(false)
    check.mockClear()
    await pass(2 * PULL_INTERVAL_MS)
    expect(check).not.toHaveBeenCalled()
    expect(vault.pulls).toBe(0)
  })

  it('leaves a sign-in that was refused while the check ran to the user', async () => {
    const { vault, a, pass } = await beforePull()
    let fail!: (error: Error) => void
    vi.spyOn(a.keyStore, 'hasKey').mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject)),
    )
    await pass(2 * MINUTE)
    vault.failure = new SyncBackendError('unauthorized', 'Unauthorized', { status: 401 })
    await a.service.syncNow()
    const { pulls } = vault
    fail(broken)
    await pass(2 * PULL_INTERVAL_MS)
    expect(vault.pulls).toBe(pulls)
  })
})

describe('what automatic syncs leave alone (#8680)', () => {
  it('neither uploads nor reports a conflict again while the user has not settled it', async () => {
    const { vault, pair, pass } = setup()
    const [a, b] = await pair()
    b.computer.online = false
    for (const [{ adapter, service }, text] of [
      [a, 'from a'],
      [b, 'from b'],
    ] as const) {
      adapter.commands.set('ship', text)
      service.localChanged()
    }
    await pass(2 * MINUTE)
    b.computer.online = true
    await pass(2 * MINUTE)
    const before = (await b.service.getState()).conflicts
    expect(before).toHaveLength(1)
    const { writes } = vault
    b.service.localChanged()
    await pass(3 * PULL_INTERVAL_MS)
    expect((await b.service.getState()).conflicts).toEqual(before)
    expect(vault.writes).toBe(writes)

    await b.service.resolveConflict({ id: before[0]!.id, strategy: 'local' })
    await pass(PULL_INTERVAL_MS + 2 * MINUTE)
    expect(a.adapter.commands.get('ship')).toBe('from b')
  }, 30_000)

  it.each([-DAY, DAY])('orders edits the same with a clock %i ms off', async (offset) => {
    const { pair, pass } = setup()
    const [a, b] = await pair(offset)
    a.set('appearance.theme', 'dark')
    await pass(PULL_INTERVAL_MS + 2 * MINUTE)
    b.set('appearance.theme', 'light')
    await pass(PULL_INTERVAL_MS + 2 * MINUTE)
    a.set('appearance.theme', 'dark')
    await pass(PULL_INTERVAL_MS + 2 * MINUTE)
    expect([a.get('appearance.theme'), b.get('appearance.theme')]).toEqual(['dark', 'dark'])
  })
})

describe('quitting (#8680)', () => {
  it('uploads what still waits, and asks for nothing when nothing does', async () => {
    const { vault, pair } = setup()
    const [a, b] = await pair()
    a.set(TITLES, 'just before quitting')
    await a.service.flushAutomatic()
    expect(vault.writes).toBe(1)
    const { pulls } = vault
    await b.service.flushAutomatic()
    expect(vault.pulls).toBe(pulls)
  })

  it('uploads what was changed in the first minute, which is left to the start', async () => {
    const { vault, device, pass } = setup()
    const a = await device('a')
    await a.join()
    a.automatic()
    vault.writes = 0
    a.set(TITLES, 'just started')
    await pass(FIRST_SYNC_MS - 5_000)
    expect(vault.writes).toBe(0)
    await a.service.flushAutomatic()
    expect(vault.writes).toBe(1)
  })

  it.each([0, 250, 999, 1_000])('uploads what the host changed %i ms before', async (ms) => {
    const { vault, pair } = setup()
    const [a] = await pair()
    a.setInHost(TITLES, 'just before quitting')
    await vi.advanceTimersByTimeAsync(ms)
    await a.service.flushAutomatic()
    expect(vault.writes).toBe(1)
  })

  it.each(['cloud', 'host'])('uploads first at the next start what the %s held up', async (who) => {
    const { vault, device, pair, pass } = setup()
    const [a] = await pair()
    if (who === 'cloud') vault.hang = true
    else a.computer.hostHangs = true
    a.setInHost(TITLES, 'kept')
    let done = false
    const flushed = a.service.flushAutomatic().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(EXIT_FLUSH_MS)
    expect(done).toBe(true)
    await flushed
    a.service.stop()
    services.splice(services.indexOf(a.service), 1)
    expect(vault.writes).toBe(0)

    vault.hang = false
    const again = await device('a', undefined, 0, a)
    again.automatic()
    await pass(MINUTE)
    expect(vault.writes).toBe(1)
  })

  it('goes on after a few seconds when the cloud does not answer', async () => {
    const { vault, pair } = setup()
    const [a] = await pair()
    vault.hang = true
    a.set(TITLES, 'lost for now')
    let done = false
    const flushed = a.service.flushAutomatic().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(EXIT_FLUSH_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await flushed
    // The hung sync never ends, so there is nothing for the cleanup to wait for.
    services.splice(services.indexOf(a.service), 1)
  })
})

describe('hasNetwork', () => {
  const address = (internal: boolean) =>
    ({ address: '10.0.0.2', internal }) as unknown as import('node:os').NetworkInterfaceInfo

  it('does not count the computer itself', () => {
    expect(hasNetwork({ lo: [address(true)] })).toBe(false)
    expect(hasNetwork({ lo: [address(true)], en0: [address(false)] })).toBe(true)
  })
})
