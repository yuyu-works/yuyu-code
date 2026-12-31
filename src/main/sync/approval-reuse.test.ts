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
  const publish = async (item: MarketServer) => {
    a.settings.update({ marketplace: { mcp: [item] } })
    expect(await syncA.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  }
  const send = async (item: MarketServer, receiver = syncB) => {
    await publish(item)
    expect(await receiver.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    return receiver.listPendingApprovals()
  }
  await send(initial)
  await approve(syncB)
  return { b, syncB, send, publish, open, installed: () => b.settings.get().marketplace.mcp[0]! }
}

async function reopenLegacy(pair: Awaited<ReturnType<typeof computers>>, item: MarketServer) {
  const { b, syncB, open } = pair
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
  return open()
}

it.each(['pending', 'interrupted', 'rejected', 'superseded'])(
  'recovers only matching undecided commands after upgrading the approval format (%s)',
  async (status) => {
    const { b, send, syncB, open, installed } = await computers()
    const spec = { type: 'stdio' as const, command: 'notes', args: ['next'], env: [] }
    const [card] = await send({ ...server, spec })
    await syncB.dispose()

    const gate = new ExecutableApprovalGate(join(b.dir, 'sync/acc/approvals.json'))
    const args = status === 'superseded' ? ['newer'] : spec.args
    const item = { kind: 'server', spec: { ...spec, args } }
    const legacy = await gate.evaluate({
      ...inspectExecutableCandidate('mcp', card!.itemId, item, 'dev-a')!,
      fieldChecksums: undefined,
      payload: { command: 'notes', args, runtime: null, envKeys: [] },
    })
    if (status === 'interrupted') await gate.approve([legacy.approval.id])
    if (status === 'rejected') await gate.reject([legacy.approval.id])

    const receiver = open()
    expect(installed().spec).toEqual(server.spec)
    const waiting = await receiver.listPendingApprovals()
    if (status === 'rejected' || status === 'superseded') {
      if (status === 'rejected') expect(waiting).toEqual([])
      expect(await receiver.approveExecutables(waiting.map((entry) => entry.id))).toEqual([])
      expect(installed().spec).toEqual(server.spec)
      return
    }
    expect(waiting).toMatchObject([{ command: 'notes', args: ['next'] }])
    expect(await receiver.approveExecutables([waiting[0]!.id])).toHaveLength(1)
    expect(installed().spec).toEqual(spec)
    expect(await receiver.listPendingApprovals()).toEqual([])
  },
)

// yuyu: exercise the same incoming changes with both generations of approval records.
async function listedServer(useLegacy: boolean, toolsOff?: string[]) {
  const item: MarketServer = {
    ...server,
    id: 'kettu:abcdefgh23',
    source: 'kettu',
    version: '1.0.0',
    ...(toolsOff ? { toolsOff } : {}),
  }
  const pair = await computers(item)
  const { send, installed } = pair
  expect(installed()).toMatchObject(item)
  if (!useLegacy) return { item, send, installed }
  const receiver = await reopenLegacy(pair, item)
  return { item, send: (next: MarketServer) => send(next, receiver), installed }
}

it('keeps a legacy approval when the identical server returns with remote project paths', async () => {
  const pair = await computers()
  const projects = { mode: 'only' as const, paths: ['/work/notes'] }
  const item = { ...server, projects }
  expect(await pair.send(item)).toEqual([])
  expect(pair.installed().projects).toBeUndefined()
  const receiver = await reopenLegacy(pair, item)
  // While the receiver is offline, the sender changes the title and restores it.
  await pair.publish({ ...item, title: 'Temporary' })
  expect(await pair.send(item, receiver)).toEqual([])
  expect(pair.installed().projects).toBeUndefined()
  expect(await pair.send({ ...item, toolsOff: ['move'] }, receiver)).toHaveLength(1)
})

it.each(['legacy', 'current'])(
  'keeps a %s approval when the same tools are disabled in a different order',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy', ['erase', 'move'])
    expect(await send(item)).toEqual([])
    const reordered = { ...item, toolsOff: ['move', 'erase'] }
    expect(await send(reordered)).toEqual([])
    expect(installed().toolsOff).toEqual(reordered.toolsOff)
    expect(await send({ ...item, toolsOff: ['move'] })).toHaveLength(1)
    expect(installed().toolsOff).toEqual(reordered.toolsOff)
  },
)

it('holds a newly available tool on the first pull with a legacy approval', async () => {
  const { item, send, installed } = await listedServer(true, ['erase', 'move'])
  expect(await send({ ...item, toolsOff: ['move'] })).toHaveLength(1)
  expect(installed().toolsOff).toEqual(item.toolsOff)
})

it.each(['legacy', 'current'])(
  'stops a server with a %s approval when the disabled tools also change order',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy', ['erase', 'move'])
    const stopped = { ...item, on: false, toolsOff: ['move', 'erase'] }
    expect(await send(stopped)).toEqual([])
    expect(installed()).toMatchObject(stopped)
    expect(await send({ ...stopped, on: true })).toHaveLength(1)
    expect(installed().on).toBe(false)
  },
)

it.each(['legacy', 'current'])(
  'keeps a %s approval across a remote project change and reordered disabled tools',
  async (approval) => {
    const { item, send, installed } = await listedServer(approval === 'legacy', ['erase', 'move'])
    const projects = { mode: 'only' as const, paths: ['/work/notes'] }
    const updated = { ...item, projects, toolsOff: ['move', 'erase'] }
    expect(await send(updated)).toEqual([])
    expect(installed().projects).toBeUndefined()
    expect(installed().toolsOff).toEqual(updated.toolsOff)
    expect(await send({ ...updated, toolsOff: ['move'] })).toHaveLength(1)
    expect(installed().toolsOff).toEqual(updated.toolsOff)
  },
)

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
