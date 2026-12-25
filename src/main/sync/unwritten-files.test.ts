// What sync does when this computer cannot write a file, such as with a full disk.

import { randomBytes } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../testing/block-write'
import type { ConfigSyncDomain } from '@shared/config-sync'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { HostStore } from '../../remote-host/hosts'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter, type DesktopLocalSyncAdapterDeps } from './local-adapter'
import type { ConfigSyncManager } from './manager'
import { host } from './test-hosts'
import { device, manager, pair, removeDevices, type TestDevice } from './test-devices'

afterEach(clearBlockedFileWrites)
afterEach(removeDevices)

const log = createLogger('unwritten-files-test')

/** Makes the next writes of a file fail, until the returned function is called. */
async function block(path: string): Promise<() => Promise<void>> {
  const unblock = blockFileWrites(path)
  return async () => {
    unblock()
  }
}

describe("sync's own files", () => {
  it.each(['state.json', 'backups/index.json'])('say why a round failed: %s', async (name) => {
    const { a, b, syncA, syncB } = await pair(new FakeSyncGateway())
    await a.write('one', 'one')
    await syncA.sync()
    const unblock = await block(join(b.dir, 'sync', 'acc', name))
    expect((await syncB.sync()).status).toBe('error')
    expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    await unblock()
    expect((await syncB.sync()).status).toBe('ok')
    expect((await syncB.getStatus()).errorCode).toBeNull()
    expect(await b.read('one')).toBe('one')
  })
})

describe('the name of a paired host', () => {
  const HOST = {
    publicKey: randomBytes(32).toString('base64'),
    name: 'server',
    platform: 'linux' as const,
    version: '0.0.0-test',
    addresses: [],
    deviceName: 'Laptop',
  }

  async function withHosts(of: TestDevice) {
    const store = await HostStore.load(of.dir, () => {})
    const host = store.list()[0] ?? (await store.add(HOST))!
    const adapter = new DesktopLocalSyncAdapter({
      userDataPath: of.dir,
      settings: of.settings,
      hostAliases: {
        list: () =>
          store
            .list()
            .filter(({ displayName }) => displayName !== undefined)
            .map(({ id, displayName }) => ({ hostId: id, displayName })),
        apply: ({ hostId, displayName }) =>
          void store.update(hostId, { displayName: displayName ?? undefined }),
        remove: (hostId) => void store.update(hostId, { displayName: undefined }),
        flushWritten: () => store.flushWritten(),
      },
    })
    const name = () => store.list()[0]?.displayName
    return {
      ...of,
      adapter,
      store,
      name,
      rename: (to: string) => store.update(host.id, { displayName: to }),
    }
  }

  it('counts only once it is written', async () => {
    const gateway = new FakeSyncGateway()
    const sync = (of: TestDevice, id: string) =>
      manager(of, gateway, id, { enabledDomains: ['hosts-network'] })
    const [a, b] = [await withHosts(await device()), await withHosts(await device())]
    await sync(a, 'dev-a').initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    a.rename('One')
    await sync(a, 'dev-a').sync()
    const syncB = sync(b, 'dev-b')
    await syncB.sync()
    expect(b.name()).toBe('One')

    const unblock = await block(join(b.dir, 'remote', 'hosts.json'))
    a.rename('Two')
    await sync(a, 'dev-a').sync()
    expect((await syncB.sync()).status).toBe('error')
    expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    const after = await withHosts(b)
    expect(after.name()).toBe('One')
    await unblock()
    expect(await sync(after, 'dev-b').sync()).toMatchObject({ status: 'ok', deleted: 0 })
    await sync(a, 'dev-a').sync()
    expect([a.name(), after.name()]).toEqual(['Two', 'Two'])
  })
})

describe('what the agent host cannot write', () => {
  it('is named as the reason its content did not sync', async () => {
    const { device: of, sync, providers } = await host(new FakeSyncGateway(), 'dev-a')
    // A folder in its place, since this store names its temporary files itself.
    const file = join(of.dir, 'state', 'providers.json')
    await mkdir(file, { recursive: true })
    await providers()
      .create({ name: 'Own', endpoints: { chat: 'https://api.example.com/v1' } })
      .catch(() => {})
    expect((await sync.sync()).status).toBe('ok')
    const issues = async () =>
      (await sync.getStatus()).issues.map(({ domain, reason }) => [domain, reason])
    expect(await issues()).toEqual([
      ['optional', 'write_failed'],
      ['memory', 'write_failed'],
      ['tasks-board', 'write_failed'],
    ])
    await rm(file, { recursive: true })
    expect((await sync.sync()).status).toBe('ok')
    expect(await issues()).toEqual([])
  })
})

describe('a key that cannot be written', () => {
  const DOMAINS: ConfigSyncDomain[] = ['secrets']

  async function withKeys() {
    const of = await device()
    const marketKeys = await MarketKeys.load({
      file: marketKeysFile(of.dir),
      cipher: NO_SYSTEM_ENCRYPTION,
      plainTextAllowed: true,
      servers: () => of.settings.get().marketplace.mcp,
      changed: () => {},
      log,
    })
    return { ...withDeps(of, { marketKeys }), marketKeys }
  }
  const withDeps = (of: TestDevice, deps: Partial<DesktopLocalSyncAdapterDeps>): TestDevice => ({
    ...of,
    adapter: new DesktopLocalSyncAdapter({
      userDataPath: of.dir,
      settings: of.settings,
      ...deps,
    }),
  })
  const syncOf = (of: TestDevice, gateway: FakeSyncGateway, id: string): ConfigSyncManager =>
    manager(of, gateway, id, { enabledDomains: DOMAINS })

  it('is tried again until it can be', async () => {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await withKeys(), await withKeys()]
    const syncA = syncOf(a, gateway, 'dev-a')
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await a.marketKeys.setAgentEnv('claude-code', 'TOKEN', 'one')
    await syncA.sync()

    const syncB = syncOf(b, gateway, 'dev-b')
    const unblock = await block(marketKeysFile(b.dir))
    expect((await syncB.sync()).deleted).toBe(0)
    expect(b.marketKeys.agentEnvState()).toEqual({})
    await unblock()
    expect(await syncOf(b, gateway, 'dev-b').sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect(b.marketKeys.agentEnvState()).toEqual({ 'claude-code': ['TOKEN'] })
    await syncA.sync()
    expect(a.marketKeys.agentEnvState()).toEqual({ 'claude-code': ['TOKEN'] })
  })
})
