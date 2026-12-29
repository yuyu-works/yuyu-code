import { afterEach, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import {
  ownProgram,
  pluginPackage,
  pluginRepos,
  REVIEW_KIT,
} from '../../agent-host/plugins/sync-fixture'
import { FakeSyncGateway } from './fake-gateway'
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

async function computers() {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = manager(a, gateway, 'dev-a', { enabledDomains: ['mcp'] })
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b', {
    enabledDomains: ['mcp'],
    requireExecutableGate: true,
  })
  const send = async (item: MarketServer) => {
    a.settings.update({ marketplace: { mcp: [item] } })
    for (const sync of [syncA, syncB]) {
      expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
    return syncB.listPendingApprovals()
  }
  await send(server)
  await approve(syncB)
  return { b, syncB, send, installed: () => b.settings.get().marketplace.mcp[0]! }
}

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
