// Content that leaves this computer without the user deleting it stays in the cloud and on the
// other computers: a process killed right after a sync, and files that are gone at the next start.

import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { MarketServer } from '@shared/marketplace'
import { corruptName } from '../../agent-host/storage'
import { quarantineFile } from '../json-file'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { SettingsStore } from '../settings'
import { SshSecretsStore, sshSecretsFile } from '../ssh-secrets'
import { SshVault, sshVaultFile } from '../ssh-vault'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager } from './manager'
import {
  lossTimes,
  noteLostFiles,
  rememberFiles,
  removeEmptiedFile,
  SYNCED_FILES,
} from './synced-files'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

const copies: string[] = []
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
    const blocked = join(b.dir, 'settings.json.tmp')
    await mkdir(blocked)
    expect((await syncB.sync()).status).toBe('error')
    expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    await rm(blocked, { recursive: true })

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
    const blocked = join(b.dir, `${name}.tmp`)
    await mkdir(blocked)
    for (let round = 0; round < 2; round += 1) {
      expect((await syncB.sync()).status).toBe('error')
      expect((await syncB.getStatus()).errorCode).toBe('write_failed')
    }
    await rm(blocked, { recursive: true })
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

  it('keeps a loss it could not write until it can', async () => {
    const { dir } = await device()
    await writeFile(join(dir, 'settings.json'), '{}')
    await rememberFiles(dir)
    await rm(join(dir, 'settings.json'))
    const blocked = join(dir, 'sync', 'files.json.tmp')
    await mkdir(blocked)
    await noteLostFiles(dir)
    await writeFile(join(dir, 'settings.json'), '{}')
    await expect(rememberFiles(dir)).rejects.toThrow()
    const losses = await lossTimes(dir)
    expect(losses).toHaveLength(1)
    await rm(blocked, { recursive: true })
    await rememberFiles(dir)
    expect(JSON.parse(await readFile(join(dir, 'sync', 'files.json'), 'utf8'))).toEqual({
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
