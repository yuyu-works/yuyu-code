// Keeping both versions of a conflict leaves two, or says that it cannot.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices, service } from './test-devices'
import { hostPair, inProject, type TestHost } from './test-hosts'

afterEach(removeDevices)

const BY_USER = { agentId: null, sessionId: null }

/** The service of a host, over the same folders and key as its manager. */
function serviceOf(of: TestHost, gateway: FakeSyncGateway) {
  return service({ ...of.device, adapter: of.adapter }, gateway, { id: 'acc' })
}

async function commandConflict() {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = service(a, gateway, { id: 'acc' })
  await syncA.start()
  await a.write('note', 'first')
  await syncA.enableFresh()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b')
  await syncB.sync()
  const clash = async (mine: string, theirs: string) => {
    await b.write('note', theirs)
    await syncB.sync()
    await a.write('note', mine)
    return (await syncA.syncNow()).conflicts
  }
  return { gateway, a, b, syncA, syncB, clash }
}

describe('keep both', () => {
  it('writes every copy of a command under a name of its own', async () => {
    const { a, b, syncA, syncB, clash } = await commandConflict()
    for (const round of [1, 2, 3]) {
      const conflicts = await clash(`mine ${round}`, `theirs ${round}`)
      expect(conflicts.map((conflict) => conflict.canKeepBoth)).toEqual([true])
      await syncA.resolveConflict({ id: conflicts[0]!.id, strategy: 'both' })
      await syncA.syncNow()
      await syncB.sync()
    }
    for (const computer of [a, b]) {
      const names = await computer.names()
      const contents = await Promise.all(
        names.map((name) => readFile(join(computer.commands, name), 'utf8')),
      )
      expect(contents.sort()).toEqual(['mine 3', 'theirs 1', 'theirs 2', 'theirs 3'])
    }
    syncA.stop()
  })

  it('refuses when one side was deleted, and keeps the conflict', async () => {
    const { gateway, a, b, syncA, syncB } = await commandConflict()
    await b.remove('note')
    await syncB.sync()
    await a.write('note', 'mine')
    const { conflicts } = await syncA.syncNow()
    expect(conflicts.map((conflict) => conflict.canKeepBoth)).toEqual([false])
    await expect(syncA.resolveConflict({ id: conflicts[0]!.id, strategy: 'both' })).rejects.toThrow(
      'cannot be kept twice',
    )
    expect((await syncA.getState()).conflicts).toHaveLength(1)
    expect(gateway.live('acc')).toEqual([])
    syncA.stop()
  })

  it.each(['global', 'project'] as const)(
    'saves the other %s memory as a new entry',
    async (layer) => {
      const gateway = new FakeSyncGateway()
      const { a, b, appA, appB } = await hostPair(gateway)
      const scopes =
        layer === 'global'
          ? ([{ layer: 'global' }, { layer: 'global' }] as const)
          : ([inProject(appA), inProject(appB)] as const)
      const id = await a.note(scopes[0], 'fact', 'first')
      const syncA = serviceOf(a, gateway)
      await syncA.start()
      await syncA.setEnabled(true)
      await syncA.syncNow()
      await b.sync.sync()

      for (const round of [1, 2]) {
        const save = (of: TestHost, scope: (typeof scopes)[number], body: string) =>
          of.memory.save(scope, id, { title: 'fact', description: '', body }, BY_USER)
        await save(b, scopes[1], `B${round}`)
        await b.sync.sync()
        await save(a, scopes[0], `A${round}`)
        const { conflicts } = await syncA.syncNow()
        expect(conflicts.map((conflict) => conflict.canKeepBoth)).toEqual([true])
        await syncA.resolveConflict({ id: conflicts[0]!.id, strategy: 'both' })
        await syncA.syncNow()
        await b.sync.sync()
      }
      for (const [of, scope] of [
        [a, scopes[0]],
        [b, scopes[1]],
      ] as const) {
        const entries = await of.memory.list(scope)
        expect(entries.map((entry) => entry.body).sort()).toEqual(['A2', 'B1', 'B2'])
        expect(entries.map((entry) => entry.title).sort()).toEqual(['fact', 'fact (2)', 'fact (3)'])
      }
      syncA.stop()
    },
  )

  it('keeps the conflict when the copy could not be saved', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'fact', 'first')
    const syncA = serviceOf(a, gateway)
    await syncA.start()
    await syncA.setEnabled(true)
    await syncA.syncNow()
    await b.sync.sync()
    const draft = { title: 'fact', description: '' }
    await b.memory.save(inProject(appB), id, { ...draft, body: 'B' }, BY_USER)
    await b.sync.sync()
    await a.memory.save(inProject(appA), id, { ...draft, body: 'A' }, BY_USER)
    const { conflicts } = await syncA.syncNow()
    appA.archivedAt = 1
    await expect(syncA.resolveConflict({ id: conflicts[0]!.id, strategy: 'both' })).rejects.toThrow(
      'was not saved',
    )
    expect((await syncA.getState()).conflicts).toHaveLength(1)
    syncA.stop()
  })
})
