// Content that leaves this computer without the user deleting it stays in the cloud and on the
// other computers: a process killed right after a sync, and files that are gone at the next start.

import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../testing/block-write'
import type { ConfigSyncDomain } from '@shared/config-sync'
import { startingAgent } from '@shared/agent-availability'
import type { MarketServer } from '@shared/marketplace'
import { corruptName } from '../../agent-host/storage'
import { quarantineFile, UnreadFileError } from '../json-file'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { SettingsStore } from '../settings'
import { SshSecretsStore, sshSecretsFile } from '../ssh-secrets'
import { SshVault, sshVaultFile } from '../ssh-vault'
import { SyncBackendError } from './cloud-backend'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager } from './manager'
import {
  isAwaited,
  lossesOf,
  noteLostFiles,
  noteSetAside,
  rememberFiles,
  removeEmptiedFile,
  reservePluginClearRevision,
  savedChoices,
  SYNCED_FILES,
} from './synced-files'
import { device, gatewayBackend, manager, removeDevices, type TestDevice } from './test-devices'
import { host } from './test-hosts'

const copies: string[] = []
afterEach(clearBlockedFileWrites)

afterEach(async () => {
  await removeDevices()
  for (const dir of copies.splice(0)) await rm(dir, { recursive: true, force: true })
})

const log = createLogger('lost-files-test')
const DOMAINS: ConfigSyncDomain[] = ['mcp', 'hosts-network', 'secrets']
const SERVER: MarketServer = {
  id: 'manual:1f0c6a52-3c1e-4d7a-9b52-0d7f6f0a4c11',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'https://mcp.example.com/v1',
    headers: [],
  },
  agents: 'all',
  on: true,
}

interface Computer extends TestDevice {
  vault: SshVault
  secrets: SshSecretsStore
  marketKeys: MarketKeys
}

/** Starts the app on the data in `of.dir`, as it does after it quit, crashed or was killed. */
async function started(of: TestDevice): Promise<Computer> {
  const settings = await SettingsStore.load(of.dir)
  const marketKeys = await MarketKeys.load({
    file: marketKeysFile(of.dir),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers: () => settings.get().marketplace.mcp,
    changed: () => {},
    log,
  })
  const secrets = await SshSecretsStore.load({
    file: sshSecretsFile(of.dir),
    cipher: null,
    changed: () => {},
    log,
  })
  const vault = await SshVault.load({ file: sshVaultFile(of.dir), secrets, changed: () => {}, log })
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: of.dir,
    settings,
    marketKeys,
    sshSecrets: secrets,
    sshVault: vault,
  })
  return { ...of, settings, adapter, vault, secrets, marketKeys }
}

/** What is on the disk right now, started again: everything still waiting to be written is lost. */
async function killed(of: TestDevice): Promise<Computer> {
  const dir = await mkdtemp(join(tmpdir(), 'yuyu-sync-killed-'))
  copies.push(dir)
  await cp(of.dir, dir, { recursive: true })
  return started({ ...of, dir })
}

const syncOf = (of: TestDevice, gateway: FakeSyncGateway, id: string): ConfigSyncManager =>
  manager(of, gateway, id, { enabledDomains: DOMAINS })
const lossTimes = async (dir: string): Promise<number[]> =>
  (await lossesOf(dir)).map(({ at }) => at)
const servers = (of: TestDevice): string[] => of.settings.get().marketplace.mcp.map((s) => s.name)
const hosts = (of: Computer): string[] => of.vault.snapshot().servers.map((s) => s.alias)

async function twoComputers() {
  const gateway = new FakeSyncGateway()
  const [a, b] = [await started(await device()), await started(await device())]
  for (const { settings } of [a, b]) {
    settings.update({ appearance: { alwaysOnTop: true } })
    await settings.flush()
  }
  const syncA = syncOf(a, gateway, 'dev-a')
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  return { gateway, a, b, syncA }
}

describe('a computer killed right after a sync', () => {
  it('keeps what it took from the cloud', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    a.settings.update({ marketplace: { mcp: [SERVER] } })
    await syncA.sync()
    await syncOf(b, gateway, 'dev-b').sync()
    const after = await killed(b)
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([servers(a), servers(after)]).toEqual([['notes'], ['notes']])
  })

  it('keeps what it uploaded', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    b.settings.update({ marketplace: { mcp: [SERVER] } })
    await syncOf(b, gateway, 'dev-b').sync()
    const after = await killed(b)
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([servers(a), servers(after)]).toEqual([['notes'], ['notes']])
  })
})

describe('an approved item', () => {
  it('survives a kill right after the approval', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    const spec = { type: 'stdio' as const, command: 'notes', args: [], env: [] }
    a.settings.update({ marketplace: { mcp: [{ ...SERVER, spec }] } })
    await syncA.sync()
    const syncB = manager(b, gateway, 'dev-b', {
      enabledDomains: DOMAINS,
      requireExecutableGate: true,
    })
    const { pendingApprovals } = await syncB.sync()
    expect(servers(b)).toEqual([])
    await syncB.approveExecutables(pendingApprovals.map((item) => item.id))
    const after = await killed(b)
    expect(servers(after)).toEqual(['notes'])
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect(servers(a)).toEqual(['notes'])
  })
})

describe('a computer that cannot write its settings', () => {
  it('counts nothing as synced until it can', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    const syncB = syncOf(b, gateway, 'dev-b')
    await syncB.sync()
    a.settings.update({ marketplace: { mcp: [SERVER] } })
    await syncA.sync()
    const unblock = blockFileWrites(join(b.dir, 'settings.json'))
    expect((await syncB.sync()).status).toBe('error')
    expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    unblock()

    const after = await killed(b)
    expect(servers(after)).toEqual([])
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([servers(a), servers(after)]).toEqual([['notes'], ['notes']])
    expect((await syncB.sync()).status).not.toBe('error')
  })
})

describe('a computer that cannot write its SSH files', () => {
  const held = (of: Computer) =>
    of.vault
      .snapshot()
      .servers.map(({ alias, credentialId }) => [alias, of.secrets.get(credentialId!)?.password])

  it.each(['ssh-servers.json', 'ssh-secrets.json'])('keeps all of them: %s', async (name) => {
    const { gateway, a, b, syncA } = await twoComputers()
    const { id } = await a.vault.upsertCredential({
      name: 'ann',
      authType: 'managed_password',
      password: 'one',
    })
    await a.vault.upsertServer({
      alias: 'box',
      host: 'box.example.com',
      username: 'ann',
      tier: 'standard',
      signIn: 'credential',
      credentialId: id,
    })
    await syncA.sync()

    const syncB = syncOf(b, gateway, 'dev-b')
    const unblock = blockFileWrites(join(b.dir, name))
    for (let round = 0; round < 2; round += 1) {
      expect((await syncB.sync()).status).toBe('error')
      expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    }
    unblock()
    expect((await syncB.sync()).status).toBe('ok')

    const after = await started(b)
    expect(held(after)).toEqual([['box', 'one']])
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([held(a), held(after)]).toEqual([[['box', 'one']], [['box', 'one']]])
  })
})

describe('a file that is gone at the next start', () => {
  it('deletes no SSH server on the others, while deleting one still does', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    await a.vault.upsertServer({
      alias: 'box',
      host: 'box.example.com',
      username: 'ann',
      tier: 'standard',
    })
    await syncA.sync()
    await syncOf(b, gateway, 'dev-b').sync()
    expect(hosts(b)).toEqual(['box'])

    await b.settings.flush()
    await rm(sshVaultFile(b.dir))
    let after = await started(b)
    expect(hosts(after)).toEqual([])
    // A server added before the next sync makes the file exist again.
    await after.vault.upsertServer({
      alias: 'own',
      host: 'own.example.com',
      username: 'ann',
      tier: 'standard',
    })
    after = await started(b)
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([hosts(a).sort(), hosts(after).sort()]).toEqual([
      ['box', 'own'],
      ['box', 'own'],
    ])

    await after.vault.deleteServers(after.vault.snapshot().servers.map((server) => server.id))
    after = await started(after)
    await syncOf(after, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([hosts(a), hosts(after)]).toEqual([[], []])
  })

  it('deletes no key on the others, while deleting the last one still does', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    const keys = (of: Computer) => of.marketKeys.agentEnvState()
    await a.marketKeys.setAgentEnv('claude-code', 'TOKEN', 'one')
    await syncA.sync()
    await syncOf(b, gateway, 'dev-b').sync()
    expect(keys(b)).toEqual({ 'claude-code': ['TOKEN'] })

    await rm(marketKeysFile(b.dir))
    let after = await started(b)
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([keys(a), keys(after)]).toEqual([keys(b), keys(b)])

    await after.marketKeys.setAgentEnv('claude-code', 'TOKEN', null)
    await expect(stat(marketKeysFile(b.dir))).rejects.toThrow()
    after = await started(after)
    await syncOf(after, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([keys(a), keys(after)]).toEqual([{}, {}])
  })
})

/** Puts an older copy of a file back while the app does not run. */
async function keptCopy(of: TestDevice, name: string): Promise<() => Promise<void>> {
  const copy = await readFile(join(of.dir, name))
  return () => writeFile(join(of.dir, name), copy)
}

describe('an older copy of a file put back', () => {
  it('deletes nothing it does not hold yet, while removing it by hand still does', async () => {
    const { gateway, a, b, syncA } = await twoComputers()
    const putBack = await keptCopy(b, 'settings.json')
    a.settings.update({ marketplace: { mcp: [SERVER] } })
    await syncA.sync()
    await syncOf(b, gateway, 'dev-b').sync()
    expect(servers(b)).toEqual(['notes'])

    await putBack()
    let after = await started(b)
    expect(servers(after)).toEqual([])
    expect(await syncOf(after, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
    await syncA.sync()
    expect([servers(a), servers(after)]).toEqual([['notes'], ['notes']])

    after = await started(after)
    await syncOf(after, gateway, 'dev-b').sync()
    const file = join(b.dir, 'settings.json')
    const edited = JSON.parse(await readFile(file, 'utf8')) as { marketplace: { mcp: unknown[] } }
    edited.marketplace.mcp = []
    await writeFile(file, JSON.stringify(edited))
    after = await started(after)
    await syncOf(after, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([servers(a), servers(after)]).toEqual([[], []])
  })

  it('brings no old settings back', async () => {
    const { gateway, a, b } = await twoComputers()
    const theme = (of: TestDevice) => of.settings.get().appearance.theme
    const all: ConfigSyncDomain[] = ['settings', 'client-prefs']
    const sync = (of: TestDevice, id: string) => manager(of, gateway, id, { enabledDomains: all })
    b.settings.update({ appearance: { theme: 'light' } })
    await b.settings.flush()
    await sync(b, 'dev-b').sync()
    const putBack = await keptCopy(b, 'settings.json')
    await sync(a, 'dev-a').sync()
    a.settings.update({ appearance: { theme: 'dark' } })
    await sync(a, 'dev-a').sync()
    await sync(b, 'dev-b').sync()
    expect(theme(b)).toBe('dark')

    await putBack()
    const after = await started(b)
    expect(theme(after)).toBe('light')
    await sync(after, 'dev-b').sync()
    await sync(a, 'dev-a').sync()
    expect([theme(a), theme(after)]).toEqual(['dark', 'dark'])
  })

  it('deletes nothing of what the agent host keeps', async () => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a')
    const b = await host(gateway, 'dev-b', a)
    const ids = (of: typeof a) =>
      of
        .providers()
        .list()
        .map(({ id }) => id)
    const create = (name: string) =>
      a.providers().create({ name, endpoints: { chat: 'https://api.example.com/v1' } })
    const one = await create('One')
    await a.sync.sync()
    await b.sync.sync()
    const putBack = await keptCopy(b.device, 'state/providers.json')
    const two = await create('Two')
    await a.sync.sync()
    await b.sync.sync()
    expect(ids(b).sort()).toEqual([one.id, two.id].sort())

    await putBack()
    await b.restart()
    expect(ids(b)).toEqual([one.id])
    expect(await b.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    await a.sync.sync()
    expect([ids(a).sort(), ids(b).sort()]).toEqual([
      [one.id, two.id].sort(),
      [one.id, two.id].sort(),
    ])
  })
})

describe('settings changed here since the last sync', () => {
  const DOMAINS_HERE: ConfigSyncDomain[] = ['settings', 'client-prefs', 'hosts-network']
  const look = (of: TestDevice) => {
    const { theme, alwaysOnTop, textSize } = of.settings.get().appearance
    return { theme, alwaysOnTop, textSize, lan: of.settings.get().remote.allowLanForwards }
  }

  it.each(['ssh-servers.json', 'settings.json'])('are kept when %s is lost', async (name) => {
    const { gateway, a, b } = await twoComputers()
    const sync = (of: TestDevice, id: string) =>
      manager(of, gateway, id, { enabledDomains: DOMAINS_HERE })
    await a.vault.upsertServer({
      alias: 'box',
      host: 'box.example.com',
      username: 'ann',
      tier: 'standard',
    })
    a.settings.update({ appearance: { theme: 'light', textSize: 16 } })
    await sync(a, 'dev-a').sync()
    await sync(b, 'dev-b').sync()
    expect(look(b)).toEqual(look(a))

    const change = { appearance: { theme: 'dark' }, remote: { allowLanForwards: true } }
    const isSettings = name === 'settings.json'
    if (!isSettings) b.settings.update(change)
    await b.settings.flush()
    await rm(join(b.dir, name))
    let after = await started(b)
    if (isSettings) after.settings.update({ appearance: change.appearance })
    await after.settings.flush()
    after = await started(after)
    expect((await sync(after, 'dev-b').sync()).conflicts).toEqual([])
    await sync(a, 'dev-a').sync()
    const expected = { theme: 'dark', alwaysOnTop: true, textSize: 16, lan: !isSettings }
    expect([look(a), look(after)]).toEqual([expected, expected])
    expect(hosts(after)).toEqual(['box'])
    expect((await sync(after, 'dev-b').sync()).pushed).toBe(0)
  })

  it('do not include the agent a first start picks', async () => {
    const { gateway, a, b } = await twoComputers()
    const sync = (of: TestDevice, id: string) =>
      manager(of, gateway, id, { enabledDomains: DOMAINS_HERE })
    const agent = (of: TestDevice) => startingAgent(of.settings.get().general)
    a.settings.update({ general: { defaultAgent: 'codex' } })
    await sync(a, 'dev-a').sync()
    await sync(b, 'dev-b').sync()
    await b.settings.flush()
    await rm(join(b.dir, 'settings.json'))
    const after = await started(b)
    after.settings.firstStart(['claude-code'])
    expect(agent(after)).toBe('claude-code')
    await sync(after, 'dev-b').sync()
    await sync(a, 'dev-a').sync()
    expect([agent(a), agent(after)]).toEqual(['codex', 'codex'])
  })
})

describe('the keys of a server', () => {
  const HEADER = { name: 'Authorization', input: true, secret: true, required: true } as const
  const WITH_KEY: MarketServer = {
    ...SERVER,
    spec: { ...SERVER.spec, headers: [HEADER] } as MarketServer['spec'],
  }
  const keysOf = (of: Computer) => of.marketKeys.state()[SERVER.id]

  it('keeps inputs across a pending server read, a restart and approval', async () => {
    const { gateway, a, b } = await twoComputers()
    const enabledDomains: ConfigSyncDomain[] = ['mcp', 'commands-roles']
    const server: MarketServer = {
      ...SERVER,
      spec: {
        type: 'stdio',
        command: 'notes',
        args: [],
        env: [{ name: 'NOTES_TOKEN', input: true, secret: true, required: true }],
      },
    }
    const writer = manager(a, gateway, 'dev-a', { enabledDomains })
    const reader = manager(b, gateway, 'dev-b', { enabledDomains })
    a.settings.update({ marketplace: { mcp: [server] } })
    await writer.sync()
    await reader.sync()
    await b.marketKeys.set({ serverId: SERVER.id, values: { NOTES_TOKEN: 'kept' } })
    await reader.dispose()
    await b.settings.flush()
    await rm(join(b.dir, 'settings.json'))

    await a.write('ready', 'cloud')
    await writer.sync()
    const after = await started(b)
    const backend = gatewayBackend(gateway, 'acc', 'dev-b')
    const get = backend.get.bind(backend)
    backend.get = async (domain, id) => {
      if (domain === 'mcp') throw new SyncBackendError('blob_pending', 'Waiting for the server')
      return get(domain, id)
    }
    const options = { enabledDomains, requireExecutableGate: true }
    const waiting = manager(after, gateway, 'dev-b', { ...options, backend })
    await after.write('other', 'local')
    expect(await waiting.sync()).toMatchObject({ status: 'ok', pushed: 1, pendingApprovals: [] })
    expect(await after.read('ready')).toBe('cloud')
    await after.marketKeys.flush()
    expect(await isAwaited(b.dir, 'settings.json')).toBe(true)
    expect(keysOf(after)).toEqual(['NOTES_TOKEN'])
    await waiting.dispose()

    const again = await started(after)
    const restoring = manager(again, gateway, 'dev-b', options)
    const { pendingApprovals } = await restoring.sync()
    expect(pendingApprovals).toMatchObject([{ kind: 'mcp_stdio' }])
    expect(servers(again)).toEqual([])
    expect(await isAwaited(b.dir, 'settings.json')).toBe(true)
    await restoring.approveExecutables(pendingApprovals.map((item) => item.id))
    expect((await restoring.sync()).status).toBe('ok')
    await again.marketKeys.flush()
    expect(await isAwaited(b.dir, 'settings.json')).toBe(false)
    const restored = await started(again)
    expect(servers(restored)).toEqual(['notes'])
    expect(keysOf(restored)).toEqual(['NOTES_TOKEN'])
    expect(restored.marketKeys.values()[SERVER.id]?.NOTES_TOKEN === 'kept').toBe(true)
  })

  it.each(['missing', 'corrupt', 'older'])(
    'outlive the settings that had it, until it is back or gone: %s',
    async (how) => {
      const { gateway, a, b } = await twoComputers()
      const sync = (of: TestDevice, id: string) =>
        manager(of, gateway, id, { enabledDomains: ['mcp'] })
      const putBack = await keptCopy(b, 'settings.json')
      a.settings.update({ marketplace: { mcp: [WITH_KEY] } })
      await sync(a, 'dev-a').sync()
      await sync(b, 'dev-b').sync()
      await b.marketKeys.set({ serverId: SERVER.id, values: { Authorization: 'one' } })

      const file = join(b.dir, 'settings.json')
      if (how === 'missing') await rm(file)
      else if (how === 'corrupt') await writeFile(file, '{')
      else await putBack()
      let after = await started(b)
      after.settings.update({ appearance: { theme: 'dark' } })
      after.marketKeys.prune()
      await Promise.all([after.settings.flush(), after.marketKeys.flush()])
      after = await started(after)
      await after.marketKeys.flush()
      expect(servers(after)).toEqual([])
      await sync(after, 'dev-b').sync()
      await after.marketKeys.flush()
      expect([servers(after), keysOf(after)]).toEqual([['notes'], ['Authorization']])

      after.settings.update({ marketplace: { mcp: [] } })
      after.marketKeys.prune()
      await after.marketKeys.flush()
      expect(keysOf(after)).toBeUndefined()
    },
  )
})

describe('the choice of the memory backend', () => {
  const CHOICE = { defaultBackend: 'plugin:p111111111111:mem0' } as const
  it.each(['missing', 'corrupt', 'older'])('survives the loss of its file: %s', async (how) => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, ['settings'])
    const b = await host(gateway, 'dev-b', a, ['settings'])
    const choices = () => [a, b].map((of) => of.memory.providersConfig())
    await b.memory.setProviders({ defaultBackend: 'builtin' })
    const putBack = await keptCopy(b.device, 'memory/settings.json')
    await a.memory.syncApplyProviders(CHOICE)
    await a.sync.sync()
    await b.sync.sync()
    expect(choices()).toEqual([CHOICE, CHOICE])

    const file = join(b.device.dir, 'memory', 'settings.json')
    if (how === 'missing') await rm(file)
    else if (how === 'corrupt') await writeFile(file, '{')
    else await putBack()
    await b.restart()
    if (how === 'missing') {
      await b.memory.setEnabled(true)
      await b.restart()
    }
    expect(b.memory.providersConfig()).toEqual({ defaultBackend: 'builtin' })
    await b.sync.sync()
    await a.sync.sync()
    expect(choices()).toEqual([CHOICE, CHOICE])

    await b.memory.setProviders({ defaultBackend: 'builtin' })
    await b.sync.sync()
    await a.sync.sync()
    expect(a.memory.providersConfig()).toEqual({ defaultBackend: 'builtin' })
  })
})

describe('the files sync reads', () => {
  it.each(SYNCED_FILES)('counts %s as lost once when it is gone at a start', async (name) => {
    const { dir } = await device()
    const path = join(dir, name)
    await mkdir(name.endsWith('.json') ? dirname(path) : path, { recursive: true })
    if (name.endsWith('.json')) await writeFile(path, '{}')
    await rememberFiles(dir)
    await noteLostFiles(dir)
    expect(await lossTimes(dir)).toEqual([])

    await rm(path, { recursive: true })
    await noteLostFiles(dir)
    const losses = await lossTimes(dir)
    expect(losses).toHaveLength(1)
    await noteLostFiles(dir)
    await rememberFiles(dir)
    expect(await lossTimes(dir)).toEqual(losses)
  })

  it('counts a file lost while the app runs, and again at a start that still lacks it', async () => {
    const { dir } = await device()
    await writeFile(join(dir, 'settings.json'), '{}')
    await rememberFiles(dir)
    await rm(join(dir, 'settings.json'))
    await rememberFiles(dir)
    await rememberFiles(dir)
    expect(await lossTimes(dir)).toHaveLength(1)
    await noteLostFiles(dir)
    expect(await lossTimes(dir)).toHaveLength(2)
  })

  it('counts a damaged ledger as one loss', async () => {
    const { dir } = await device()
    await writeFile(join(dir, 'settings.json'), '{}')
    await rememberFiles(dir)
    await writeFile(join(dir, 'sync', 'files.json'), '{"version":1,')
    await noteLostFiles(dir)
    await rememberFiles(dir)
    const losses = await lossTimes(dir)
    expect(losses).toHaveLength(1)
    await noteLostFiles(dir)
    await rememberFiles(dir)
    expect(await lossTimes(dir)).toEqual(losses)
  })

  describe('while their ledger does not read', () => {
    /** Has a folder stand in for the ledger, which fails to read, until the answer is called. */
    async function unread(dir: string): Promise<() => Promise<void>> {
      const path = join(dir, 'sync', 'files.json')
      await rename(path, `${path}.kept`)
      await mkdir(path)
      return async () => {
        await rm(path, { recursive: true })
        await rename(`${path}.kept`, path)
      }
    }
    const put = (dir: string, name: string, savedAt: number) =>
      writeFile(join(dir, name), JSON.stringify({ savedAt }))

    it('keeps the ledger as it is, and does not sync', async () => {
      const { a, b, gateway, syncA: sync } = await twoComputers()
      a.settings.update({ marketplace: { mcp: [SERVER] } })
      expect((await sync.sync()).status).toBe('ok')
      const ledger = join(a.dir, 'sync', 'files.json')
      const text = await readFile(ledger, 'utf8')

      const readable = await unread(a.dir)
      await noteLostFiles(a.dir)
      a.settings.update({ marketplace: { mcp: [] } })
      expect(await sync.sync()).toMatchObject({ status: 'error', pushed: 0 })
      await expect(lossesOf(a.dir)).rejects.toBeInstanceOf(UnreadFileError)
      await syncOf(b, gateway, 'dev-b').sync()
      expect(servers(b)).toEqual(['notes'])
      await readable()
      expect(await readFile(ledger, 'utf8')).toBe(text)

      expect(await sync.sync()).toMatchObject({ status: 'ok' })
      expect(await lossesOf(a.dir)).toEqual([])
      expect(JSON.parse(await readFile(ledger, 'utf8'))).toMatchObject({ losses: [], awaited: [] })
    })

    it('counts what a start found missing or older once the ledger reads', async () => {
      const { dir } = await device()
      const names = ['settings.json', 'ssh-servers.json', 'market-keys.json'] as const
      for (const name of names) await put(dir, name, 5)
      await rememberFiles(dir)
      const readable = await unread(dir)
      await rm(join(dir, 'settings.json'))
      await put(dir, 'ssh-servers.json', 3)
      await noteLostFiles(dir)
      expect(await isAwaited(dir, 'settings.json')).toBe(true)
      expect(await savedChoices(dir)).toBeUndefined()
      await noteSetAside(dir, 'market-keys.json')
      expect(await reservePluginClearRevision(dir, 'a-new-proof')).toBe(false)
      // The app goes on, and saves what it stands in with.
      await put(dir, 'settings.json', 9)
      await put(dir, 'ssh-servers.json', 9)
      await noteLostFiles(dir)
      await readable()

      const files = { gone: ['settings.json'], replaced: ['ssh-servers.json'] }
      expect(await lossesOf(dir)).toEqual([{ at: expect.any(Number), files }])
      await rememberFiles(dir)
      expect(JSON.parse(await readFile(join(dir, 'sync', 'files.json'), 'utf8'))).toMatchObject({
        losses: [expect.any(Number)],
        awaited: names,
      })
    })

    it('starts, and takes settings that are missing for lost', async () => {
      const { dir } = await device()
      await put(dir, 'settings.json', 5)
      await rememberFiles(dir)
      const readable = await unread(dir)
      await rm(join(dir, 'settings.json'))
      const settings = await SettingsStore.load(dir)
      expect(settings.get().usage.fromComputer).toBe(false)
      await settings.flush()
      await readable()
      expect(await lossTimes(dir)).toHaveLength(1)
    })
  })

  it('keeps a loss it could not write until it can', async () => {
    const { dir } = await device()
    await writeFile(join(dir, 'settings.json'), '{}')
    await rememberFiles(dir)
    await rm(join(dir, 'settings.json'))
    const unblock = blockFileWrites(join(dir, 'sync', 'files.json'))
    await noteLostFiles(dir)
    await writeFile(join(dir, 'settings.json'), '{}')
    await expect(rememberFiles(dir)).rejects.toThrow()
    const losses = await lossTimes(dir)
    expect(losses).toHaveLength(1)
    unblock()
    await rememberFiles(dir)
    expect(JSON.parse(await readFile(join(dir, 'sync', 'files.json'), 'utf8'))).toMatchObject({
      version: 1,
      present: ['settings.json'],
      losses,
    })
  })

  it('counts no file that was never there or that the user emptied', async () => {
    const { dir } = await device()
    await noteLostFiles(dir)
    await expect(stat(join(dir, 'sync'))).rejects.toThrow()
    await writeFile(marketKeysFile(dir), '{}')
    await rememberFiles(dir)
    await removeEmptiedFile(dir, 'market-keys.json')
    await noteLostFiles(dir)
    expect(await lossTimes(dir)).toEqual([])
  })

  it.each(SYNCED_FILES.filter((name) => name.endsWith('.json')))(
    'counts an older %s once, and no edit by hand',
    async (name) => {
      const { dir } = await device()
      const path = join(dir, name)
      const put = (value: object) => writeFile(path, JSON.stringify(value))
      await mkdir(dirname(path), { recursive: true })
      await put({ savedAt: 5 })
      await rememberFiles(dir)
      await put({ savedAt: 5, edited: true })
      await noteLostFiles(dir)
      expect(await lossesOf(dir)).toEqual([])
      for (const older of [{ savedAt: 4 }, {}]) {
        await put(older)
        await noteLostFiles(dir)
        await noteLostFiles(dir)
        expect((await lossesOf(dir)).map(({ files }) => files)).toEqual([
          { gone: [], replaced: [name] },
        ])
        await rm(join(dir, 'sync'), { recursive: true })
        await put({ savedAt: 5 })
        await rememberFiles(dir)
      }
    },
  )

  it('counts copies moved aside as corrupt, by either name', async () => {
    const { dir } = await device()
    await mkdir(join(dir, 'state'))
    await mkdir(join(dir, 'remote'))
    const at = Date.UTC(2026, 9, 20, 12)
    await writeFile(marketKeysFile(dir), '{')
    await quarantineFile(marketKeysFile(dir), at)
    await writeFile(corruptName(join(dir, 'state', 'routines.json'), at + 1), '{')
    await writeFile(corruptName(join(dir, 'remote', 'hosts.json'), at + 2), '{')
    await writeFile(corruptName(join(dir, 'state', 'agents.json'), at + 3), '{')
    expect((await lossTimes(dir)).sort()).toEqual([at, at + 1, at + 2])
  })

  it('knows settings.json from a sync of the version before', async () => {
    const { dir } = await device()
    await mkdir(join(dir, 'sync'))
    await writeFile(join(dir, 'sync', 'owner.json'), '{}')
    await noteLostFiles(dir)
    expect(await lossTimes(dir)).toHaveLength(1)
  })
})
