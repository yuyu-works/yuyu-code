// A conflict choice does not grant permission to run the other computer's code.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices, service, type TestDevice } from './test-devices'

afterEach(removeDevices)

const workflow = (of: TestDevice) => join(of.dir, 'workflows', 'note.yaml')
const contents = async (of: TestDevice) => {
  const dir = join(of.dir, 'workflows')
  return (
    await Promise.all((await readdir(dir)).map((name) => readFile(join(dir, name), 'utf8')))
  ).sort()
}

function setCommand(of: TestDevice, command: string) {
  const server: MarketServer = {
    id: 'manual:1f0c6a52-3c1e-4d7a-9b52-0d7f6f0a4c11',
    name: 'notes',
    title: 'Notes',
    source: 'manual',
    version: null,
    spec: { type: 'stdio', command, args: [], env: [] },
    agents: 'all',
    on: true,
  }
  of.settings.update({ marketplace: { mcp: [server] } })
}

async function clash(domain: 'mcp' | 'workflows', pendingPull = false) {
  const gateway = new FakeSyncGateway()
  let refreshes = 0
  const a = await device({
    agentHost: {
      readSnapshot: async () => null,
      applyChanges: async (request) => {
        if (request.refreshWorkflows) refreshes++
        return { appliedCustomSkills: [], warnings: [] }
      },
    },
  })
  const b = await device()
  const edit = async (of: TestDevice, value: string) => {
    if (domain === 'mcp') return setCommand(of, value)
    await mkdir(join(of.dir, 'workflows'), { recursive: true })
    await writeFile(workflow(of), value)
  }
  const start = async () => {
    const sync = service(a, gateway, { id: 'acc' })
    onTestFinished(() => sync.stop())
    await sync.start()
    return sync
  }
  const syncA = await start()
  await syncA.setRequireExecutableGate(true)
  await edit(a, 'first')
  await syncA.enableFresh()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b', { enabledDomains: [domain] })
  await syncB.sync()
  if (pendingPull) {
    await edit(b, 'earlier')
    await syncB.sync()
    expect((await syncA.syncNow()).pendingApprovals).toHaveLength(1)
  }
  await edit(b, 'theirs')
  await syncB.sync()
  await edit(a, 'mine')
  const { conflicts } = await syncA.syncNow()
  expect(conflicts.map((item) => item.domain)).toEqual([domain])
  const conflict = conflicts[0]!
  return { gateway, a, b, syncA, syncB, start, conflict, refreshes: () => refreshes }
}

async function pendingCommand() {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = manager(a, gateway, 'dev-a', {
    enabledDomains: ['mcp'],
    requireExecutableGate: true,
  })
  const syncB = manager(b, gateway, 'dev-b', { enabledDomains: ['mcp'] })
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  setCommand(a, 'first')
  await syncA.sync()
  await syncB.sync()
  setCommand(b, 'theirs')
  await syncB.sync()
  const { pendingApprovals, conflicts } = await syncA.sync()
  expect(conflicts).toEqual([])
  expect(pendingApprovals).toMatchObject([{ command: 'theirs' }])
  return { a, b, syncA, syncB, id: pendingApprovals[0]!.id }
}

describe('approval of an incoming MCP command', () => {
  it('keeps a server turned off while the command awaited approval', async () => {
    const { a, b, syncA, syncB, id } = await pendingCommand()
    const current = a.settings.get().marketplace.mcp[0]!
    a.settings.update({ marketplace: { mcpEdit: { put: [{ ...current, on: false }] } } })
    await syncA.approveExecutables([id])
    const expected = [{ on: false, spec: { command: 'theirs' } }]
    expect(a.settings.get().marketplace.mcp).toMatchObject(expected)
    expect((await syncA.sync()).conflicts).toEqual([])
    await syncB.sync()
    expect(b.settings.get().marketplace.mcp).toMatchObject(expected)
  })

  it('asks again when both commands changed', async () => {
    const { a, syncA, id } = await pendingCommand()
    setCommand(a, 'mine')
    await syncA.approveExecutables([id])
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'mine' } }])
    const conflicts = await syncA.listConflicts()
    expect(conflicts).toHaveLength(1)
    expect(await syncA.listPendingApprovals()).toEqual([])
    await syncA.resolveConflict(conflicts[0]!.id, 'remote')
    const pending = await syncA.listPendingApprovals()
    expect(pending).toMatchObject([{ command: 'theirs' }])
    await syncA.approveExecutables([pending[0]!.id])
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'theirs' } }])
  })

  it('retries the merged command without losing independent edits', async () => {
    const { a, syncA, id } = await pendingCommand()
    const current = a.settings.get().marketplace.mcp[0]!
    const edited = { ...current, on: false, title: 'Renamed' }
    a.settings.update({ marketplace: { mcpEdit: { put: [edited] } } })
    const apply = a.adapter.applyRemoteChanges.bind(a.adapter)
    a.adapter.applyRemoteChanges = async ({ upserts }) => ({
      upserts: upserts.map(({ domain, itemId }) => ({ domain, itemId, status: 'failed' as const })),
    })
    await syncA.approveExecutables([id])
    a.adapter.applyRemoteChanges = apply
    expect(a.settings.get().marketplace.mcp[0]).toMatchObject({ spec: { command: 'first' } })
    expect((await syncA.sync()).conflicts).toEqual([])
    expect(a.settings.get().marketplace.mcp).toMatchObject([
      { on: false, title: 'Renamed', spec: { command: 'theirs' } },
    ])
  })
})

describe('approval of executable conflict choices', () => {
  it.each(['remote', 'both'] as const)(
    'waits for approval before writing or reloading a workflow (%s)',
    async (strategy) => {
      const { a, b, gateway, syncA, syncB, start, conflict, refreshes } = await clash('workflows')
      const before = gateway.item('acc', 'note').etag
      const state = await syncA.resolveConflict({ id: conflict.id, strategy })
      expect(await contents(a)).toEqual(['mine'])
      expect(refreshes()).toBe(0)
      expect(state.pendingApprovals.map((item) => item.kind)).toEqual(['workflow'])
      expect(state.conflicts).toEqual([])
      syncA.stop()
      const restarted = await start()
      const held = await restarted.syncNow()
      expect(held.pendingApprovals).toEqual(state.pendingApprovals)
      expect(gateway.live('acc', 'workflows')).toHaveLength(1)
      expect(gateway.item('acc', 'note').etag).toBe(before)
      expect(await contents(a)).toEqual(['mine'])
      expect(refreshes()).toBe(0)

      const approved = await restarted.resolveGateItems({
        approveIds: [state.pendingApprovals[0]!.id],
        rejectIds: [],
      })
      expect(approved.pendingApprovals).toEqual([])
      expect(approved.conflicts).toEqual([])
      const expected = strategy === 'both' ? ['mine', 'theirs'] : ['theirs']
      expect(await contents(a)).toEqual(expected)
      expect(refreshes()).toBe(1)
      await restarted.syncNow()
      await syncB.sync()
      expect(await contents(b)).toEqual(expected)
      expect(await readFile(workflow(b), 'utf8')).toBe(strategy === 'both' ? 'mine' : 'theirs')
    },
  )

  it('keeps the local stdio command until the remote one is approved', async () => {
    const { a, syncA, conflict } = await clash('mcp')
    const state = await syncA.resolveConflict({ id: conflict.id, strategy: 'remote' })
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'mine' } }])
    expect(state.pendingApprovals).toMatchObject([{ kind: 'mcp_stdio', command: 'theirs' }])
    await syncA.resolveGateItems({ approveIds: [state.pendingApprovals[0]!.id], rejectIds: [] })
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'theirs' } }])
    expect((await syncA.syncNow()).conflicts).toEqual([])
  })

  it('keeps a switch turned off after choosing the remote command', async () => {
    const { a, b, syncA, syncB, conflict } = await clash('mcp')
    const state = await syncA.resolveConflict({ id: conflict.id, strategy: 'remote' })
    const current = a.settings.get().marketplace.mcp[0]!
    a.settings.update({ marketplace: { mcpEdit: { put: [{ ...current, on: false }] } } })
    await syncA.resolveGateItems({ approveIds: [state.pendingApprovals[0]!.id], rejectIds: [] })
    const expected = [{ on: false, spec: { command: 'theirs' } }]
    expect(a.settings.get().marketplace.mcp).toMatchObject(expected)
    expect((await syncA.syncNow()).conflicts).toEqual([])
    expect((await syncB.sync()).conflicts).toEqual([])
    expect(b.settings.get().marketplace.mcp).toMatchObject(expected)
  })

  it('asks again if the command changed here after choosing the remote one', async () => {
    const { a, syncA, conflict } = await clash('mcp')
    const choice = { id: conflict.id, strategy: 'remote' as const }
    const { pendingApprovals } = await syncA.resolveConflict(choice)
    setCommand(a, 'newer')
    const state = await syncA.resolveGateItems({
      approveIds: [pendingApprovals[0]!.id],
      rejectIds: [],
    })
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'newer' } }])
    expect(state.conflicts).toHaveLength(1)
    expect(state.pendingApprovals).toEqual([])
    expect((await syncA.resolveConflict(choice)).pendingApprovals).toHaveLength(1)
  })

  it('refuses to keep a second stdio server and leaves the conflict open', async () => {
    const { a, syncA, conflict } = await clash('mcp')
    expect(conflict.canKeepBoth).toBe(false)
    await expect(syncA.resolveConflict({ id: conflict.id, strategy: 'both' })).rejects.toThrow(
      'cannot be kept twice',
    )
    expect(a.settings.get().marketplace.mcp).toMatchObject([{ spec: { command: 'mine' } }])
    expect(await syncA.syncNow()).toMatchObject({ conflicts: [conflict], pendingApprovals: [] })
  })

  it('keeps both originals on rejection without writing or uploading a copy', async () => {
    const { a, syncA, conflict, gateway, refreshes } = await clash('workflows')
    const before = gateway.item('acc', 'note').etag
    const { pendingApprovals } = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(pendingApprovals).toHaveLength(1)
    await syncA.resolveGateItems({ approveIds: [], rejectIds: [pendingApprovals[0]!.id] })
    expect(await syncA.syncNow()).toMatchObject({ conflicts: [conflict], pendingApprovals: [] })
    expect(await contents(a)).toEqual(['mine'])
    expect(refreshes()).toBe(0)
    expect(gateway.live('acc', 'workflows')).toHaveLength(1)
    expect(gateway.item('acc', 'note').etag).toBe(before)
    const retry = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(retry.pendingApprovals).toMatchObject([{ kind: 'workflow' }])
    expect(await contents(a)).toEqual(['mine'])
  })

  it.each(['edit', 'delete'])('invalidates a pending choice after a remote %s', async (change) => {
    const { a, b, syncA, syncB, conflict, refreshes } = await clash('workflows')
    const { pendingApprovals } = await syncA.resolveConflict({
      id: conflict.id,
      strategy: 'remote',
    })
    expect(pendingApprovals).toHaveLength(1)
    if (change === 'edit') await writeFile(workflow(b), 'new')
    else await rm(workflow(b))
    await syncB.sync()
    const updated = await syncA.syncNow()
    expect(updated.pendingApprovals).toEqual([])
    expect(updated.conflicts).toHaveLength(1)
    if (change === 'edit') await syncA.resolveConflict({ id: conflict.id, strategy: 'remote' })
    const stale = pendingApprovals[0]!.id
    const after = await syncA.resolveGateItems({ approveIds: [stale], rejectIds: [stale] })
    expect(after.pendingApprovals).toHaveLength(change === 'edit' ? 1 : 0)
    expect(await contents(a)).toEqual(['mine'])
    expect(refreshes()).toBe(0)
  })

  it('retires an earlier pull approval when a new version conflicts', async () => {
    const { syncA, conflict } = await clash('mcp', true)
    expect((await syncA.getState()).pendingApprovals).toEqual([])
    const choice = await syncA.resolveConflict({ id: conflict.id, strategy: 'remote' })
    expect(choice.pendingApprovals).toMatchObject([{ kind: 'mcp_stdio', command: 'theirs' }])
  })

  it('does not resurrect a workflow removed here while its copy awaited approval', async () => {
    const { a, syncA, conflict, refreshes, start } = await clash('workflows')
    expect(conflict.canKeepBoth).toBe(true)
    const { pendingApprovals } = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(pendingApprovals).toHaveLength(1)
    await rm(workflow(a))
    await expect(
      syncA.resolveGateItems({ approveIds: [pendingApprovals[0]!.id], rejectIds: [] }),
    ).rejects.toThrow('cannot be kept twice')
    expect(await contents(a)).toEqual([])
    expect(refreshes()).toBe(0)
    const unavailable = { id: conflict.id, canKeepBoth: false }
    expect(await syncA.getState()).toMatchObject({ conflicts: [unavailable], pendingApprovals: [] })
    syncA.stop()
    const restarted = await start()
    expect((await restarted.getState()).conflicts).toMatchObject([unavailable])
    await writeFile(workflow(a), 'new local edit')
    expect((await restarted.getState()).conflicts).toMatchObject([
      { id: conflict.id, canKeepBoth: true },
    ])
    expect(await contents(a)).toEqual(['new local edit'])
  })

  it('keeps the conflict but disables a second copy when the workflow cannot be read', async () => {
    const { a, syncA, conflict, refreshes } = await clash('workflows')
    await rm(workflow(a))
    await mkdir(workflow(a))
    const choice = { id: conflict.id, strategy: 'both' as const }
    await expect(syncA.resolveConflict(choice)).rejects.toThrow('cannot be kept twice')
    expect(await syncA.getState()).toMatchObject({
      conflicts: [{ id: conflict.id, canKeepBoth: false }],
      pendingApprovals: [],
    })
    expect(refreshes()).toBe(0)
  })

  it('leaves a failed copy retryable and another approval in the batch pending', async () => {
    const { a, b, syncA, syncB, conflict, refreshes } = await clash('workflows')
    const { pendingApprovals } = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(pendingApprovals).toHaveLength(1)
    await writeFile(join(b.dir, 'workflows', 'extra.yaml'), 'extra')
    await syncB.sync()
    const held = await syncA.syncNow()
    const copyId = pendingApprovals[0]!.id
    const extra = held.pendingApprovals.find((item) => item.id !== copyId)!
    const save = a.adapter.writeConflictBothCopy
    a.adapter.writeConflictBothCopy = async () => {
      throw new Error('disk full')
    }
    await expect(
      syncA.resolveGateItems({ approveIds: [copyId, extra.id], rejectIds: [] }),
    ).rejects.toThrow('disk full')
    a.adapter.writeConflictBothCopy = save
    expect(await contents(a)).toEqual(['mine'])
    expect(refreshes()).toBe(0)
    expect(await syncA.getState()).toMatchObject({
      conflicts: [conflict],
      pendingApprovals: [extra],
    })
    const retry = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(retry.pendingApprovals).toEqual([extra])
    expect(await contents(a)).toEqual(['mine', 'theirs'])
  })

  it('honors the local opt-out when keeping both workflows', async () => {
    const { a, syncA, conflict, refreshes } = await clash('workflows')
    await syncA.setRequireExecutableGate(false)
    const result = await syncA.resolveConflict({ id: conflict.id, strategy: 'both' })
    expect(result.pendingApprovals).toEqual([])
    expect(await contents(a)).toEqual(['mine', 'theirs'])
    expect(refreshes()).toBe(1)
  })
})
