import { afterEach, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { parseMarketKeys, serverCommand } from '../../agent-host/marketplace/servers'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { SettingsStore } from '../settings'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)
const ID = 'manual:11111111-3c1e-4d7a-9b52-0d7f6f0a4c11'
const current = { manager, SettingsStore, MarketKeys, DesktopLocalSyncAdapter }
// The mixed-version run substitutes the released sync, settings and vault
// modules here. In a single checkout, simulate the older writer's missing receipt.
const peer = current

async function boot(gateway: FakeSyncGateway, disk: TestDevice, id: string, version = current) {
  const settings = await version.SettingsStore.load(disk.dir)
  const servers = () => settings.get().marketplace.mcp
  const keys = await version.MarketKeys.load({
    file: marketKeysFile(disk.dir),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers,
    changed: () => {},
    log: createLogger('shared-inputs'),
  })
  settings.onChange((_, changed, removed) => {
    if (changed.has('marketplace')) keys.prune(removed)
  })
  const adapter = new version.DesktopLocalSyncAdapter({
    userDataPath: disk.dir,
    settings,
    marketKeys: keys,
  })
  const sync = version.manager({ ...disk, settings, adapter }, gateway, id, {
    enabledDomains: ['mcp', 'secrets'],
    requireExecutableGate: true,
  })
  const server = () => servers()[0]!
  const edit = (label: string, alt: boolean) => {
    const value: MarketServer = {
      id: ID,
      name: 'notes',
      title: 'Notes',
      source: 'manual',
      version: null,
      agents: 'all',
      on: true,
      spec: {
        type: 'stdio',
        command: 'notes',
        args: [label],
        env: (alt ? ['NOTES_KEY', 'ALT'] : ['NOTES_KEY']).map((name) => ({
          name,
          input: true,
          secret: true,
          required: name === 'NOTES_KEY',
        })),
      },
    }
    settings.update({ marketplace: { mcp: [value] } })
  }
  const approve = async (accept = true) => {
    const cards = await sync.listPendingApprovals()
    expect(cards).toHaveLength(1)
    const ids = cards.map((c) => c.id)
    return accept ? sync.approveExecutables(ids) : sync.rejectExecutables(ids)
  }
  const run = () => {
    const { values, keyTargets } = keys.contentsForHost()
    const assembled = serverCommand(server(), parseMarketKeys(values, keyTargets)!, {}, undefined)
    return typeof assembled === 'string' ? null : assembled
  }
  return {
    id,
    disk,
    version,
    settings,
    server,
    sync,
    approve,
    gateway,
    keys,
    edit,
    run,
    values: () => keys.values()[ID] ?? {},
    set: (values: Record<string, string | null>) => keys.set({ serverId: ID, values }),
  }
}
type Computer = Awaited<ReturnType<typeof boot>>

async function restart(on: Computer, next = on.version) {
  await on.settings.flush()
  await on.keys.flush()
  return boot(on.gateway, on.disk, on.id, next)
}

async function pair(alt: boolean, filled: boolean, aVersion = peer, bVersion = current) {
  const gateway = new FakeSyncGateway()
  const a = await boot(gateway, await device(), 'dev-a', aVersion)
  await a.sync.initializeNewKey()
  const { masterKey } = (await a.disk.keys.loadKey('acc'))!
  const disk = await device()
  await disk.keys.saveKey('acc', masterKey)
  const b = await boot(gateway, disk, 'dev-b', bVersion)
  a.edit('initial', alt)
  await a.set(filled ? { NOTES_KEY: 'one', ALT: 'extra' } : { NOTES_KEY: 'one' })
  await a.sync.sync()
  await b.sync.sync()
  await b.approve()
  await b.sync.sync()
  return { a, b, gateway, masterKey }
}

it.each(['missing', 'new', 'clear'])(
  'shares only the remote inputs after rejection (%s)',
  async (mode) => {
    const filled = mode !== 'new'
    const pairOfHosts = await pair(true, filled)
    const { gateway, masterKey } = pairOfHosts
    let { a, b } = pairOfHosts
    if (filled && peer === current) await a.set({ ALT: null })
    a.edit('remote', false)
    gateway.fault = (r) =>
      r.step === 'put' && r.path.includes('/secrets/') ? { status: 500 } : null
    await a.sync.sync()
    gateway.fault = null
    if (filled) {
      expect(a.values().ALT).toBeUndefined()
      expect(gateway.writes('acc', 'secrets').length).toBeGreaterThan(1)
    }
    await b.sync.sync()
    await b.approve(false)
    b = await restart(b)
    if (!filled) await b.set({ ALT: 'extra' })
    expect(b.values().ALT).toBe('extra')
    gateway.requests.length = 0
    await a.sync.sync()
    if (filled) {
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
      // A legacy writer dropped fields on changing the command without a clear receipt.
      const item = gateway.item('acc', 'mcp-values')
      const params = {
        domain: 'secrets' as const,
        itemId: item.itemId,
        schemaVersion: item.schemaVersion,
        vaultGeneration: gateway.vault('acc').generation,
        masterKey,
        accountId: 'acc',
      }
      const payload = decryptSyncJson<{ mcpClears?: string[] }>({
        ...params,
        ciphertext: item.blob,
      })
      if (mode === 'clear') payload.mcpClears = ['ALT']
      else delete payload.mcpClears
      item.blob = encryptSyncJson({ ...params, payload }).ciphertext
    }
    gateway.requests.length = 0
    await b.sync.sync()
    a = await restart(a)
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.sync.listConflicts()).toEqual([])
    expect(b.run()?.env.ALT).toBe(mode === 'clear' ? undefined : 'extra')
    expect(b.values().ALT).toBe(mode === 'clear' ? undefined : 'extra')
    expect(a.values().ALT).toBeUndefined()
    expect(gateway.writes('acc', 'secrets')).toHaveLength(0)
    expect(await b.sync.pendingLocalChanges()).toBeNull()
    if (mode === 'clear') return
    b.edit('published', true)
    await b.sync.sync()
    await a.sync.sync()
    expect(a.values().ALT).toBe('extra')
  },
)

it.each([true, false])(
  'only shares inputs of the chosen command (keys first: %s)',
  async (keysFirst) => {
    const { a: first, b, gateway } = await pair(false, false)
    let a = first
    a.edit('remote', false)
    await a.set({ NOTES_KEY: 'remote' })
    b.edit('local', true)
    await b.set({ NOTES_KEY: 'local', ALT: 'extra' })
    await a.sync.sync()
    const { conflicts } = await b.sync.sync()
    expect(conflicts).toHaveLength(2)
    gateway.requests.length = 0
    for (const domain of keysFirst ? ['secrets', 'mcp'] : ['mcp', 'secrets']) {
      const clash = conflicts.find((c) => c.domain === domain)!
      await b.sync.resolveConflict(clash.id, domain === 'mcp' ? 'remote' : 'local')
      if (domain === 'mcp') await b.approve()
      await b.sync.sync()
    }
    for (let i = 0; i < 3; i++) {
      await a.sync.sync()
      a = await restart(a)
      await a.sync.sync()
      await b.sync.sync()
      expect(await b.sync.listConflicts()).toEqual([])
      expect(a.values()).toEqual({ NOTES_KEY: 'local' })
      expect(b.values()).toEqual({ NOTES_KEY: 'local', ALT: 'extra' })
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
    }
  },
)
