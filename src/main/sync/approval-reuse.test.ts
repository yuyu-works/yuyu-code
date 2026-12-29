import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import {
  ownProgram,
  pluginPackage,
  pluginRepos,
  REVIEW_KIT,
} from '../../agent-host/plugins/sync-fixture'
import { FakeSyncGateway } from './fake-gateway'
import { ExecutableApprovalGate, inspectExecutableCandidate } from './gate'
import type { ConfigSyncManager } from './manager'
import { device, manager, removeDevices } from './test-devices'
import { pluginComputer } from './test-plugins'

afterEach(removeDevices)

const server: MarketServer = {
  id: 'manual:11111111-1111-4111-8111-111111111111',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: { type: 'stdio', command: 'notes', args: ['serve'], env: [] },
  on: true,
  agents: 'all',
}

async function approve(sync: ConfigSyncManager) {
  const waiting = await sync.listPendingApprovals()
  expect(waiting).toHaveLength(1)
  await sync.approveExecutables([waiting[0]!.id])
}

// yuyu: allow reopening the receiver with approval records from an earlier version.
async function computers(initial = server) {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = manager(a, gateway, 'dev-a', { enabledDomains: ['mcp'] })
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const open = () =>
    manager(b, gateway, 'dev-b', {
      enabledDomains: ['mcp'],
      requireExecutableGate: true,
    })
  const syncB = open()
  const send = async (item: MarketServer, receiver = syncB) => {
    a.settings.update({ marketplace: { mcp: [item] } })
    for (const sync of [syncA, receiver]) {
      expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
    return receiver.listPendingApprovals()
  }
  await send(initial)
  await approve(syncB)
  return { b, syncB, send, open, installed: () => b.settings.get().marketplace.mcp[0]! }
}

// yuyu: exercise the same incoming changes with both generations of approval records.
async function listedServer(useLegacy: boolean) {
  const item: MarketServer = {
    ...server,
    id: 'kettu:abcdefgh23',
    source: 'kettu',
    version: '1.0.0',
  }
  const { b, syncB, send, open, installed } = await computers(item)
  expect(installed()).toMatchObject(item)
  if (!useLegacy) return { item, send, installed }
  const itemId = `server:${item.id}`
  const previous = syncB.knownItem({ domain: 'mcp', itemId })
  await syncB.dispose()

  // Reopen with the approval as v0.2.17 stored it, before per-field checksums.
  const gate = new ExecutableApprovalGate(join(b.dir, 'sync/acc/approvals.json'))
  const legacy = await gate.evaluate({
    ...inspectExecutableCandidate('mcp', itemId, previous, 'dev-a')!,
    fieldChecksums: undefined,
    payload: { command: 'notes', args: ['serve'], runtime: null, envKeys: [] },
  })
  expect(legacy.retriggered).toBe(true)
  await gate.approve([legacy.approval.id])
  const receiver = open()
  return { item, send: (next: MarketServer) => send(next, receiver), installed }
}

it.each(['legacy', 'current'])(
  'keeps a %s server approval when only the catalog version changes',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy')
    const updated = { ...item, version: '1.0.1' }
    expect(await send(updated)).toEqual([])
    expect(installed()).toMatchObject(updated)
  },
)

it.each(['legacy', 'current'])(
  'applies a catalog update, project change and stop together with a %s approval',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy')
    const projects = { mode: 'only' as const, paths: ['/work/notes'] }
    const stopped = { ...item, version: '1.0.1', on: false }
    expect(await send({ ...stopped, projects })).toEqual([])
    expect(installed()).toMatchObject(stopped)
    expect(installed().projects).toBeUndefined()
    expect(await send({ ...stopped, projects, on: true })).toHaveLength(1)
    expect(installed().on).toBe(false)
  },
)

it.each(['legacy', 'current'])(
  'does not carry a %s approval through a catalog update and stop that change the command',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy')
    const projects = { mode: 'only' as const, paths: ['/work/notes'] }
    const spec = { type: 'stdio' as const, command: 'other', args: ['serve'], env: [] }
    expect(await send({ ...item, version: '1.0.1', on: false, projects, spec })).toHaveLength(1)
    expect(installed()).toMatchObject(item)
  },
)

it('stops an approved server immediately but holds reactivation for approval', async () => {
  const { send, installed } = await computers()
  expect(installed().on).toBe(true)
  expect(await send({ ...server, on: false })).toEqual([])
  expect(installed().on).toBe(false)
  expect(await send(server)).toHaveLength(1)
  expect(installed().on).toBe(false)
})

it('stops an approved executable plugin but asks again before restarting it', async () => {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  repos.files[REVIEW_KIT] = pluginPackage('review-kit', ownProgram('1'))
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  b.sync.setRequireExecutableGate(true)
  const { id } = await a.host().install(REVIEW_KIT)
  const send = async (enabled: boolean) => {
    await a.host().plugins.setEnabled(id, enabled)
    for (const { sync } of [a, b]) expect(await sync.sync()).toMatchObject({ status: 'ok' })
    return b.sync.listPendingApprovals()
  }
  await send(true)
  await approve(b.sync)
  expect(await b.host().plugins.list()).toMatchObject([{ enabled: true }])
  expect(await send(false)).toEqual([])
  expect(await b.host().plugins.list()).toMatchObject([{ enabled: false }])
  expect(await send(true)).toHaveLength(1)
  expect(await b.host().plugins.list()).toMatchObject([{ enabled: false }])
})

it.each(['together', 'after reset'])('stops a server after project changes (%s)', async (mode) => {
  const { send, installed } = await computers()
  const projects = { mode: 'only' as const, paths: ['/work/notes'] }
  if (mode === 'after reset') {
    expect(await send({ ...server, projects })).toEqual([])
    expect(await send(server)).toEqual([])
  }
  const stopped = { ...server, on: false, ...(mode === 'together' ? { projects } : {}) }
  expect(await send(stopped)).toEqual([])
  expect(installed().on).toBe(false)
  expect(installed().projects).toBeUndefined()
  expect(await send({ ...server, projects })).toHaveLength(1)
  expect(installed().on).toBe(false)
})

it('keeps local projects without asking about a remote project change', async () => {
  const { send, installed } = await computers()
  const projects = { mode: 'only' as const, paths: ['/work/notes'] }
  expect(await send({ ...server, projects })).toEqual([])
  expect(installed().projects).toBeUndefined()
  const second = { ...projects, paths: ['/work/books'] }
  expect(await send({ ...server, projects: second })).toEqual([])
  expect(installed().projects).toBeUndefined()
  const spec = { type: 'stdio' as const, command: 'different', args: [], env: [] }
  expect(await send({ ...server, spec, projects })).toHaveLength(1)
  expect(installed().spec).toEqual(server.spec)
})
