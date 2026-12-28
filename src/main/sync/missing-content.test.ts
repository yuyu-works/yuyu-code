// What is missing from an export is a deletion only when the place it belongs to was read.

import { access, readFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostSyncBotPersonaSnapshot, HostSyncRoutineItem } from '@shared/config-sync-bridge'
import type { MemoryScope } from '@shared/memory'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
import { hostPair, inProject, type TestHost } from './test-hosts'

afterEach(removeDevices)

const deletions = (gateway: FakeSyncGateway): number =>
  gateway.requests.filter((request) => request.method === 'DELETE').length

/** Three rounds on both computers, as after three days of use. */
async function rounds(gateway: FakeSyncGateway, ...hosts: TestHost[]): Promise<void> {
  gateway.requests.length = 0
  for (let round = 0; round < 3; round++) {
    for (const host of hosts) expect((await host.sync.sync()).status).toBe('ok')
  }
}

const ROUTINE: HostSyncRoutineItem = {
  kind: 'routine',
  id: 'r-0123456789ab',
  name: 'Daily',
  prompt: 'Look around',
  agentId: 'claude-code',
  projectName: null,
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'edit', web: true },
  timeLimitMinutes: 60,
  keptRunSessions: 10,
  enabled: false,
}

const PROVIDER = {
  kind: 'model_provider',
  id: 'my-gateway',
  name: 'My gateway',
  icon: 'custom',
  providerKind: 'custom',
  presetId: null,
  followPresetUpdates: false,
  endpoints: { anthropic: 'https://models.example.com/v1' },
  authKind: 'bearer',
  headers: {},
  currency: null,
  budget: null,
  models: [],
  needsCredentials: true,
} as unknown as Parameters<ReturnType<TestHost['providers']>['syncUpsertStructure']>[0]

describe('content this computer did not read', () => {
  it.each([
    ['archived', (a: TestHost) => void (a.projects[0]!.archivedAt = 1)],
    ['removed from the sidebar', (a: TestHost) => void a.projects.splice(0, 1)],
  ])('keeps the memory of a project that was %s', async (_name, close) => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.titles(inProject(appB))).toEqual(['kept'])

    close(a)
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(0)
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
  })

  it('takes over what changed meanwhile once an archived project is open again', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'fact', 'old')
    await a.sync.sync()
    await b.sync.sync()
    appA.archivedAt = 1
    await a.sync.sync()
    const draft = { title: 'fact', description: '', body: 'new' }
    await b.memory.save(inProject(appB), id, draft, { agentId: null, sessionId: null })
    await b.sync.sync()
    await a.sync.sync()
    appA.archivedAt = null
    expect((await a.sync.sync()).conflicts).toEqual([])
    expect((await a.memory.list(inProject(appA)))[0]?.body).toBe('new')
  })

  it('keeps every other layer when one moves to an external backend', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    const gone = await a.note({ layer: 'global' }, 'gone')
    await a.sync.sync()
    await b.sync.sync()

    await a.memory.remove({ layer: 'global' }, gone, { agentId: null, sessionId: null })
    await a.memory.syncApplyProviders({
      defaultBackend: 'builtin',
      layerOverrides: { project: 'plugin:p1234567890ab:mem0' },
    })
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(1)
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
    expect(await b.titles({ layer: 'global' })).toEqual([])
  })

  it('keeps the memory of a Bot that another computer took over', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await hostPair(gateway)
    const ofBot: MemoryScope = { layer: 'bot', botId: 'b-0123456789ab' }
    const persona = {
      bot: {
        id: 'b-0123456789ab',
        name: 'Ops',
        handle: 'ops',
        description: '',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        limits: {},
        syncMode: 'replica',
        createdAt: 1,
        updatedAt: 1,
      },
      roleMarkdown: 'role',
    } as unknown as HostSyncBotPersonaSnapshot
    a.bots.push(persona)
    b.bots.push(persona)
    await a.note(ofBot, 'kept')
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.titles(ofBot)).toEqual(['kept'])

    a.bots.pop()
    gateway.requests.length = 0
    await a.sync.sync()
    const memoryDeletions = gateway.requests.filter(
      (request) => request.method === 'DELETE' && request.path.includes('/memory/'),
    )
    expect(memoryDeletions).toEqual([])
  })

  it('restores the memory of a project whose folder moved instead of deleting it', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    await b.sync.sync()

    a.projects.splice(0, 1)
    const moved = await a.open('elsewhere/app', 'https://example.com/me/app')
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(0)
    expect(await a.titles(inProject(moved))).toEqual(['kept'])
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
  })

  it('rolls back without deleting what a snapshot never covered', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    appA.archivedAt = 1
    await b.note({ layer: 'global' }, 'from b')
    await b.sync.sync()
    await a.sync.sync()
    appA.archivedAt = null
    await a.sync.rollback((await a.sync.listBackups())[0]!.id)
    expect(await a.titles(inProject(appA))).toEqual(['kept'])
  })

  it('still carries a real deletion to the other computer', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'gone')
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    await b.sync.sync()
    await a.memory.remove(inProject(appA), id, { agentId: null, sessionId: null })
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(1)
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
  })

  it('names a memory file it cannot read instead of deleting it', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    await b.sync.sync()
    const folders = join(a.device.dir, 'memory', 'projects')
    const file = join(folders, (await readdir(folders))[0]!, `${id}.md`)
    await rm(file)
    await mkdir(file)
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(0)
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
    expect((await a.sync.getStatus()).issues.map((issue) => issue.reason)).toEqual(['read_failed'])
  })
})

describe('stores that are damaged or newer', () => {
  const stores = [
    ['routines.json', 'damaged', '{"version":1,"rout'],
    ['routines.json', 'newer', '{"version":99,"routines":[]}'],
    ['providers.json', 'damaged', '{"version":1,"prov'],
    ['providers.json', 'newer', '{"version":99,"providers":[]}'],
    ['providers.json', 'damaged in one entry', '{"version":1,"providers":[{"id":"my-gateway"}]}'],
  ] as const

  it.each(stores)('a %s that is %s deletes nothing', async (name, state, text) => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await hostPair(gateway)
    const listed = async (of: TestHost): Promise<string[]> => [
      ...(await of.routines().listRawForSync()).map((routine) => routine.id),
      ...(await of.providers().listForSync()).map((provider) => provider.id),
    ]
    await a.routines().syncUpsertTemplate(ROUTINE)
    await a.providers().syncUpsertStructure(PROVIDER)
    await a.sync.sync()
    await b.sync.sync()
    expect(await listed(b)).toEqual([ROUTINE.id, PROVIDER.id])

    await a.routines().shutdown()
    const file = join(a.device.dir, 'state', name)
    await writeFile(file, text)
    await a.restart()
    await rounds(gateway, a, b)
    await a.restart()
    await rounds(gateway, a, b)
    expect(deletions(gateway)).toBe(0)
    expect(await listed(b)).toEqual([ROUTINE.id, PROVIDER.id])
    if (state === 'newer') await access(file)
    else if (name === 'providers.json') {
      await expect(listed(a)).rejects.toThrow(
        state === 'damaged' ? 'providers.json: unreadable' : 'providers.json: incomplete',
      )
      if (state === 'damaged') expect(await readFile(file, 'utf8')).toBe(text)
      else {
        expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ partial: true })
        const notice = a.providers().unreadable.notices()[0]!
        expect(notice).toMatchObject({ kind: 'providers', entries: 1 })
        expect(await readFile(notice.copy, 'utf8')).toContain('my-gateway')
      }
      expect((await a.routines().listRawForSync()).map((r) => r.id)).toEqual([ROUTINE.id])
    } else expect(await listed(a)).toEqual([ROUTINE.id, PROVIDER.id])
  })

  it('does not sync from settings a newer version wrote', async () => {
    const gateway = new FakeSyncGateway()
    const { a } = await hostPair(gateway)
    await a.sync.sync()
    Object.defineProperty(a.device.settings, 'readOnly', { value: true })
    gateway.requests.length = 0
    expect((await a.sync.sync()).status).toBe('error')
    expect(gateway.requests.filter((request) => request.method !== 'GET')).toEqual([])
  })
})

describe('a project whose key changes', () => {
  const OTHER = 'https://example.com/else/app'

  it.each([
    ['with a Git origin', 'https://example.com/me/app', OTHER],
    ['without one', '', undefined],
  ])('keeps its memory everywhere, %s', async (_name, remote, other) => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway, remote)
    const id = await a.note(inProject(appA), 'one')
    await a.note(inProject(appA), 'two')
    await a.sync.sync()
    await b.sync.sync()

    await a.open('other/app', other)
    for (let round = 0; round < 3; round++) {
      await rounds(gateway, a, b)
      expect(await a.titles(inProject(appA))).toEqual(['one', 'two'])
      expect(await b.titles(inProject(appB))).toEqual(['one', 'two'])
    }
    // Both keys have settled: nothing is written any more.
    expect(gateway.requests.filter((request) => request.method !== 'GET')).toEqual([])

    // Back to one project of that name, so back to the short key.
    a.projects.splice(1, 1)
    await rounds(gateway, a, b)
    await rounds(gateway, a, b)
    expect(await a.titles(inProject(appA))).toEqual(['one', 'two'])
    expect(await b.titles(inProject(appB))).toEqual(['one', 'two'])

    await a.memory.remove(inProject(appA), id, { agentId: null, sessionId: null })
    await rounds(gateway, a, b)
    expect(await a.titles(inProject(appA))).toEqual(['two'])
    expect(await b.titles(inProject(appB))).toEqual(['two'])
  })

  it('carries edits and deletions both ways while the keys differ', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'fact', 'first')
    const other = await a.note(inProject(appA), 'other')
    await a.sync.sync()
    await b.sync.sync()
    await a.open('other/app', OTHER)
    await rounds(gateway, a, b)

    const by = { agentId: null, sessionId: null }
    const bodies = async (): Promise<unknown[]> => [
      (await a.memory.get(inProject(appA), id))?.body,
      (await b.memory.get(inProject(appB), id))?.body,
    ]
    await b.memory.save(inProject(appB), id, { title: 'fact', description: '', body: 'B' }, by)
    await rounds(gateway, b, a)
    expect(await bodies()).toEqual(['B', 'B'])
    await a.memory.save(inProject(appA), id, { title: 'fact', description: '', body: 'A' }, by)
    await rounds(gateway, a, b)
    expect(await bodies()).toEqual(['A', 'A'])

    await b.memory.remove(inProject(appB), other, by)
    await rounds(gateway, b, a)
    expect(await a.titles(inProject(appA))).toEqual(['fact'])
    await a.memory.remove(inProject(appA), id, by)
    await rounds(gateway, a, b)
    expect(await b.titles(inProject(appB))).toEqual([])
    expect(await a.titles(inProject(appA))).toEqual([])
  })

  it('asks when both computers changed an entry while the key changed', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    const id = await a.note(inProject(appA), 'fact', 'first')
    await a.sync.sync()
    await b.sync.sync()
    await a.open('other/app', OTHER)
    const by = { agentId: null, sessionId: null }
    await a.memory.save(inProject(appA), id, { title: 'fact', description: '', body: 'A' }, by)
    await b.memory.save(inProject(appB), id, { title: 'fact', description: '', body: 'B' }, by)
    await a.sync.sync()
    const { conflicts } = await b.sync.sync()
    expect(conflicts).toHaveLength(1)
    expect((conflicts[0]!.remoteValue as { body: string }).body).toBe('A')
    expect((await b.memory.get(inProject(appB), id))?.body).toBe('B')
  })

  it('drops the old key only once the new one is in the cloud', async () => {
    const gateway = new FakeSyncGateway()
    const { a, appA } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    const before = gateway.live('acc', 'memory')
    await a.open('other/app', OTHER)
    gateway.fault = (request) =>
      request.method === 'PUT' ? { status: 413, error: 'quota_exceeded' } : null
    await rounds(gateway, a)
    expect(deletions(gateway)).toBe(0)
    expect(gateway.live('acc', 'memory')).toEqual(before)
  })

  it('keeps the entry when the old key goes before the new one arrives', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, appA, appB } = await hostPair(gateway)
    await a.note(inProject(appA), 'kept')
    await a.sync.sync()
    await b.sync.sync()
    await a.open('other/app', OTHER)
    await a.sync.sync()
    await b.sync.sync()
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.titles(inProject(appB))).toEqual(['kept'])
  })
})
