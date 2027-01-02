// Computers for the sync tests: a real settings store and local adapter over a temporary folder,
// syncing through the real backend with a `FakeSyncGateway` behind its `fetch`.

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountStatus } from '@shared/account'
import type { ConfigSyncDomain } from '@shared/config-sync'
import { SettingsStore } from '../settings'
import { YuyuCloudSyncBackend } from './cloud-backend'
import { InMemorySyncKeyStore, type SyncKeyStore } from './crypto'
import type { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter, type DesktopLocalSyncAdapterDeps } from './local-adapter'
import { ConfigSyncManager, type ConfigSyncManagerOptions } from './manager'
import { ConfigSyncService, type ConfigSyncServiceDeps } from './service'
import { SnapshotSeal } from './snapshot-seal'

const temporary: string[] = []

export async function removeDevices(): Promise<void> {
  for (const dir of temporary.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
}

export interface TestDevice {
  dir: string
  commands: string
  settings: SettingsStore
  adapter: DesktopLocalSyncAdapter
  keys: InMemorySyncKeyStore
  path(name: string): string
  write(name: string, content: string): Promise<void>
  read(name: string): Promise<string | null>
  remove(name: string): Promise<void>
  names(): Promise<string[]>
}

export async function device(deps: Partial<DesktopLocalSyncAdapterDeps> = {}): Promise<TestDevice> {
  const dir = await mkdtemp(join(tmpdir(), 'yuyu-sync-'))
  temporary.push(dir)
  const settings = await SettingsStore.load(dir)
  const commands = join(dir, 'marketplace', 'commands')
  await mkdir(commands, { recursive: true })
  const path = (name: string): string => join(commands, `${name}.md`)
  return {
    dir,
    commands,
    settings,
    adapter: new DesktopLocalSyncAdapter({ userDataPath: dir, settings, ...deps }),
    keys: new InMemorySyncKeyStore(),
    path,
    write: (name, content) => writeFile(path(name), content),
    read: (name) => readFile(path(name), 'utf8').catch(() => null),
    remove: (name) => rm(path(name)),
    names: async () => (await readdir(commands)).sort(),
  }
}

/** Seals and opens snapshots as a manager with these keys does. */
export function sealWith(
  keys: SyncKeyStore = new InMemorySyncKeyStore(),
  accountId = 'acc',
): SnapshotSeal {
  return new SnapshotSeal(keys.snapshotKeys, accountId)
}

export function gatewayBackend(
  gateway: FakeSyncGateway,
  account: string,
  deviceId: string,
  getAccessToken: (refused?: string) => Promise<string | null> = async () =>
    gateway.tokenOf(account),
): YuyuCloudSyncBackend {
  return new YuyuCloudSyncBackend({
    accountUrl: gateway.baseUrl,
    accountId: account,
    deviceId,
    getAccessToken,
    fetch: gateway.fetch,
    sleep: async () => {},
  })
}

export function manager(
  from: TestDevice,
  gateway: FakeSyncGateway,
  deviceId: string,
  options: Partial<ConfigSyncManagerOptions> = {},
): ConfigSyncManager {
  return new ConfigSyncManager({
    accountId: 'acc',
    deviceId,
    dataDir: join(from.dir, 'sync', 'acc'),
    keyStore: from.keys,
    backend: gatewayBackend(gateway, 'acc', deviceId),
    adapter: from.adapter,
    enabledDomains: ['commands-roles'] satisfies ConfigSyncDomain[],
    requireExecutableGate: false,
    ...options,
  })
}

/** Two computers of one account that share a key, syncing commands only. */
export async function pair(gateway: FakeSyncGateway) {
  const a = await device()
  const b = await device()
  const syncA = manager(a, gateway, 'dev-a')
  const { recoveryCode } = await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b')
  return { a, b, syncA, syncB, recoveryCode }
}

export function accountStatus(id: string | null): AccountStatus {
  if (id === null) return { state: 'signed-out', reason: null, failure: null }
  return {
    state: 'signed-in',
    account: { id, email: `${id}@example.com`, name: id, avatar: null },
    plan: null,
    usage: null,
    subscription: 'none',
    points: 0,
    manageUrl: 'https://example.com/account/',
    pointsUrl: 'https://example.com/points/',
    plainText: false,
  } as AccountStatus
}

/** The sync service of one computer, whose signed-in account is `session.id`. */
export function service(
  from: TestDevice,
  gateway: FakeSyncGateway,
  session: { id: string | null },
  deps: Partial<ConfigSyncServiceDeps> = {},
): ConfigSyncService {
  return new ConfigSyncService({
    userDataPath: from.dir,
    getDeviceId: () => 'dev-a',
    getDeviceName: () => 'Test computer',
    getAccountStatus: () => accountStatus(session.id),
    isCloudEnabled: () => true,
    getAccessToken: async () => (session.id ? gateway.tokenOf(session.id) : null),
    keyStore: from.keys,
    adapter: from.adapter,
    createBackend: (_backendId, accountId, getAccessToken) =>
      gatewayBackend(gateway, accountId, 'dev-a', getAccessToken),
    ...deps,
  })
}
