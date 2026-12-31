import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostSyncSnapshot } from '@shared/config-sync-bridge'
import { MemoryService } from '../../agent-host/memory/service'
import { AgentHostSyncBridge } from '../../agent-host/sync-bridge'
import { SettingsStore } from '../settings'
import { SyncBackendError } from './cloud-backend'
import { decryptSyncJson, InMemorySyncKeyStore } from './crypto'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { ConfigSyncManager } from './manager'
import { computeSyncChecksum } from './merge'
import { FakeVault } from './testing/fakes'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

interface Project {
  path: string
  name: string
  pinnedAt?: number
  archivedAt?: number
}

type BridgeDeps = ConstructorParameters<typeof AgentHostSyncBridge>[0]

const BY = { agentId: null, sessionId: null }
const BOTH = ['Note', 'Other']

/** A computer with its own memories, whose cloud sync runs over `vault`. */
async function computer(
  deviceId: string,
  path: string,
  shared: {
    vault: FakeVault
    keyStore: InMemorySyncKeyStore
    now: () => number
    skills: boolean
  },
  repo: string | null,
) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kettu-deletions-'))
  tempDirs.push(dataDir)
  const project: Project = { path, name: 'app' }
  const projects = [project]
  const root = join(dataDir, 'memory')
  const memory = new MemoryService({
    root,
    log: () => {},
    projects: () => projects,
    claudeAgents: () => [],
    now: shared.now,
  })
  const none = async () => []
  const deps = {
    plugins: { listForSync: none },
    marketSkills: { exportCustomSkillsForSync: none, sync: async () => {} },
    bots: { exportPersonasForSync: none },
    routines: { listRawForSync: none },
    providers: { list: () => [] },
    listProjects: () => projects as readonly Project[],
    resolveProjectRepoId: () => repo,
    applyProjectMeta: async () => {},
    memory,
    partBudgetMs: 10_000,
  }
  const bridge = new AgentHostSyncBridge(deps as unknown as BridgeDeps)
  const host = {
    deps,
    read: (): Promise<HostSyncSnapshot | null> => bridge.readSnapshot(),
  }
  const options = {
    accountId: 'acc',
    deviceId,
    dataDir: join(dataDir, 'sync'),
    keyStore: shared.keyStore,
    backend: shared.vault,
    adapter: new DesktopLocalSyncAdapter({
      userDataPath: dataDir,
      settings: await SettingsStore.load(dataDir),
      agentHost: {
        readSnapshot: () => host.read(),
        applyChanges: (request) => bridge.applyChanges(request),
      },
    }),
    enabledDomains: ['memory', 'tasks-board', ...(shared.skills ? (['skills'] as const) : [])],
    requireExecutableGate: false,
    now: shared.now,
  } satisfies ConstructorParameters<typeof ConfigSyncManager>[0]
  const scope = () => ({ layer: 'project' as const, project: project.path })
  const file = join(options.dataDir, 'state.json')
  const readState = async (): Promise<{ items: Record<string, { revision: number }> }> =>
    JSON.parse(await readFile(file, 'utf8'))
  return {
    manager: new ConfigSyncManager(options),
    readState,
    async restart(edit?: (items: Record<string, { revision: number }>) => void) {
      await this.manager.dispose()
      if (edit) {
        const state = await readState()
        edit(state.items)
        await writeFile(file, JSON.stringify(state))
      }
      this.manager = new ConfigSyncManager(options)
    },
    project,
    projects,
    memory,
    host,
    titles: async () => (await memory.list(scope())).map(({ title }) => title).sort(),
    add: (title: string) =>
      memory.save(scope(), null, { title, description: '', body: `${title}.` }, BY),
    edit: async (title: string, body: string) => {
      const entry = (await memory.list(scope())).find((one) => one.title === title)!
      return memory.save(scope(), entry.id, { title, description: '', body }, BY)
    },
    text: async (title: string) =>
      (await memory.list(scope())).find((one) => one.title === title)?.body,
    remove: async (title: string) => {
      const entry = (await memory.list(scope())).find((one) => one.title === title)
      return memory.remove(scope(), entry!.id, BY)
    },
    /** The folder of the project's memories. */
    folder: async () => join(root, 'projects', (await readdir(join(root, 'projects')))[0]!),
  }
}

/** Two computers that already share the memories of a project, by the paths it has on each. */
async function pair(
  repo: string | null = null,
  pathA = '/a/app',
  pathB = '/b/app',
  skills = false,
) {
  const keyStore = new InMemorySyncKeyStore()
  const masterKey = new Uint8Array(32).fill(7)
  await keyStore.saveKey('acc', masterKey)
  let clock = 1_720_000_000_000 // The fake vault's.
  const shared = { vault: new FakeVault(), keyStore, now: () => (clock += 100), skills }
  const a = await computer('dev-a', pathA, shared, repo)
  const b = await computer('dev-b', pathB, shared, repo)
  for (const title of BOTH) await a.add(title)
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 3; round++) {
      for (const { manager } of [a, b]) expect((await manager.sync()).status).toBe('ok')
    }
  }
  await settle()
  expect(await b.titles()).toEqual(BOTH)
  return { a, b, vault: shared.vault, masterKey, settle, advance: (ms: number) => (clock += ms) }
}

type Pair = Awaited<ReturnType<typeof pair>>

/** A deletion by the user still reaches the other computer. */
async function expectDeletionsToSync({ a, b, settle }: Pair): Promise<void> {
  await a.remove('Note')
  expect(await a.manager.pendingLocalChanges()).not.toBeNull()
  await settle()
  expect(await b.titles()).toEqual(['Other'])
}

describe.each([null, 'github.com/x/app'])(
  'memories of a project with the repository %s',
  (repo) => {
    it('are deleted on the other computer once the user deletes them', async () => {
      const both = await pair(repo)
      await expectDeletionsToSync(both)
      const { undo } = await both.b.remove('Other')
      expect(await both.b.memory.undo(undo!)).toBe('undone')
      await both.settle()
      expect(await both.a.titles()).toEqual(['Other'])
      await both.b.remove('Other')
      await both.settle()
      expect(await both.a.titles()).toEqual([])
    })

    it('stay on the other computer while the project is archived on one', async () => {
      const both = await pair(repo)
      both.a.project.archivedAt = 1
      expect(await both.a.manager.pendingLocalChanges()).toBeNull()
      await both.settle()
      expect(await both.b.titles()).toEqual(BOTH)
      delete both.a.project.archivedAt
      await both.settle()
      await expectDeletionsToSync(both)
    })

    it.each(['/a/app', '/moved/app', '/a/app-new'])(
      'stay on the other computer when it is removed and added again as %s',
      async (path) => {
        const { a, b, settle } = await pair(repo)
        a.projects.splice(0)
        await settle()
        expect(await b.titles()).toEqual(BOTH)
        a.project.path = path
        a.projects.push(a.project)
        await settle()
        expect(await b.titles()).toEqual(BOTH)
        await a.add('New')
        await settle()
        await a.remove('New')
        await settle()
        expect(await b.titles()).toEqual(BOTH)
      },
    )

    it('stay on the other computer when another folder takes its place at once', async () => {
      const { a, b, settle } = await pair(repo)
      a.project.path = '/moved/app'
      await settle()
      expect(await b.titles()).toEqual(BOTH)
    })
  },
)

it.each(['write', 'deletion'])(
  'postpones an older memory %s while the new revision is pending',
  async (retry) => {
    const { a, b, vault, settle } = await pair()
    if (retry === 'write') {
      await a.edit('Note', 'withdrawn')
      expect((await a.manager.sync()).pushed).toBe(1)
      const write = b.memory.syncUpsert
      b.memory.syncUpsert = async () => {
        throw new Error('EBUSY')
      }
      expect((await b.manager.sync()).status).toBe('ok')
      b.memory.syncUpsert = write
    } else {
      b.projects.splice(0)
      await a.remove('Note')
      await settle()
      b.projects.push(b.project)
      await a.add('Note')
    }
    const saved = Object.values((await b.readState()).items).find(
      (entry) => entry.revision === vault.revision,
    )
    expect(saved).toMatchObject(
      retry === 'write' ? { pendingApply: 'failed' } : { pendingMemoryDelete: true },
    )
    const latest = retry === 'write' ? 'Note.' : 'recreated'
    await a.edit('Note', latest)
    expect((await a.manager.sync()).pushed).toBe(1)
    const pending = vault.revision
    await a.edit('Other', 'ready')
    expect((await a.manager.sync()).pushed).toBe(1)
    const get = vault.get.bind(vault)
    vault.get = async (domain, itemId) => {
      if (vault.store.get(itemId)?.revision === pending) {
        throw new SyncBackendError('blob_pending', 'waiting')
      }
      return get(domain, itemId)
    }

    expect(await b.manager.sync()).toMatchObject({ status: 'ok', pulled: 1, pushed: 0 })
    expect(await b.text('Other')).toBe('ready')
    expect(await b.text('Note')).toBe('Note.')
    expect(Object.values((await b.readState()).items)).toContainEqual(saved)
    expect((await b.manager.getStatus()).cursor).toBe(pending - 1)

    await b.restart()
    vault.get = get
    expect(await b.manager.sync({ automatic: true })).toMatchObject({
      status: 'ok',
      pulled: 1,
      pushed: 0,
      conflicts: [],
    })
    expect(await b.text('Note')).toBe(latest)
    expect((await b.manager.getStatus()).cursor).toBe(vault.revision)
    const applied = Object.values((await b.readState()).items).find(
      (entry) => entry.revision === pending,
    )
    expect(applied).toMatchObject({ record: { deleted: false, value: { body: latest } } })
    expect(applied).not.toHaveProperty('pendingApply')
    expect(applied).not.toHaveProperty('pendingMemoryDelete')
  },
)

describe('a memory deleted while its project is away', () => {
  async function archived() {
    const both = await pair()
    both.b.project.archivedAt = 1
    await both.a.remove('Note')
    await both.settle()
    return both
  }

  it.each(['archived', 'removed'])('stays deleted after the project was %s', async (how) => {
    const { a, b, settle } = await pair()
    if (how === 'archived') b.project.archivedAt = 1
    else b.projects.splice(0)
    await a.remove('Note')
    await settle()
    if (how === 'archived') delete b.project.archivedAt
    else b.projects.push(b.project)
    expect(await b.titles()).toEqual(BOTH)
    await settle()
    expect([await a.titles(), await b.titles()]).toEqual([['Other'], ['Other']])
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('survives a restart and expiry of the cloud deletion', async () => {
    const { a, b, vault, settle, advance } = await pair('github.com/x/app', '/a/app-old')
    b.project.archivedAt = 1
    await a.remove('Note')
    await settle()
    advance(91 * 86_400_000)
    for (const [key, item] of vault.store) if (item.deleted) vault.store.delete(key)
    await settle()
    await b.restart()
    delete b.project.archivedAt
    await settle()
    expect([await a.titles(), await b.titles()]).toEqual([['Other'], ['Other']])
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('retries if the project disappears again before the write', async () => {
    const { a, b, settle } = await archived()
    delete b.project.archivedAt
    const read = b.host.read
    let reads = 0
    b.host.read = async () => {
      if (++reads === 2) b.project.archivedAt = 1
      return read()
    }
    expect((await b.manager.sync()).status).toBe('ok')
    b.host.read = read
    delete b.project.archivedAt
    await b.restart()
    await settle()
    expect([await a.titles(), await b.titles()]).toEqual([['Other'], ['Other']])
  })

  it('keeps a failed deletion pending and compares again after a restart', async () => {
    const { a, b, settle } = await archived()
    delete b.project.archivedAt
    const remove = b.memory.syncDelete.bind(b.memory)
    b.memory.syncDelete = async () => {
      throw new Error('EBUSY')
    }
    await b.manager.sync()
    b.memory.syncDelete = remove
    expect(await b.titles()).toEqual(BOTH)
    await b.restart()
    await b.edit('Note', 'after failure')
    await settle()
    expect(await b.manager.listConflicts()).toMatchObject([
      { localValue: { body: 'after failure' }, remoteValue: null },
    ])
    expect(await a.text('Note')).toBeUndefined()
  })

  it.each(['local', 'remote'] as const)('keeps an edit until choosing %s', async (choice) => {
    const { a, b, settle } = await archived()
    await b.restart()
    delete b.project.archivedAt
    await b.edit('Note', 'edited')
    await settle()
    expect(await b.text('Note')).toBe('edited')
    expect(await a.text('Note')).toBeUndefined()
    const conflicts = await b.manager.listConflicts()
    expect(conflicts).toMatchObject([{ localValue: { body: 'edited' }, remoteValue: null }])
    const [conflict] = conflicts
    if (!conflict) throw new Error('Missing deletion conflict')
    if (choice === 'remote') {
      b.projects.splice(0)
      await expect(b.manager.resolveConflict(conflict.id, choice)).rejects.toThrow()
      b.projects.push(b.project)
    }
    await b.manager.resolveConflict(conflict.id, choice)
    await b.restart()
    await settle()
    const left = choice === 'local' ? 'edited' : undefined
    expect([await a.text('Note'), await b.text('Note')]).toEqual([left, left])
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('asks when the deleted revision is unknown even if the content matches', async () => {
    const { a, b, settle } = await pair()
    b.project.archivedAt = 1
    await b.restart((items) => {
      for (const [key, entry] of Object.entries(items)) {
        if (key.startsWith('memory\0')) entry.revision = 0
      }
    })
    await a.remove('Note')
    await settle()
    expect(await b.manager.listConflicts()).toEqual([])
    delete b.project.archivedAt
    await settle()
    expect(await b.titles()).toEqual(BOTH)
    expect(await b.manager.listConflicts()).toMatchObject([
      { localValue: { title: 'Note' }, remoteValue: null },
    ])
  })

  it.each([true, false])(
    'keeps a new memory under the same name (still away: %s)',
    async (away) => {
      const { a, b, settle } = await pair()
      b.projects.splice(0)
      await a.remove('Note')
      await settle()
      await a.add('Note')
      await a.edit('Note', 'new')
      expect((await a.manager.sync()).status).toBe('ok')
      if (away) await settle()
      b.projects.push(b.project)
      await settle()
      expect([await a.text('Note'), await b.text('Note')]).toEqual(['new', 'new'])
      expect(await b.manager.listConflicts()).toEqual([])
    },
  )

  it('keeps a local edit alongside a new cloud copy', async () => {
    const { a, b, settle } = await archived()
    await a.add('Note')
    await a.edit('Note', 'new')
    await settle()
    delete b.project.archivedAt
    await b.edit('Note', 'edited')
    await settle()
    expect([await a.text('Note'), await b.text('Note')]).toEqual(['new', 'edited'])
    expect(await b.manager.listConflicts()).toMatchObject([
      { localValue: { body: 'edited' }, remoteValue: { body: 'new' } },
    ])
  })
})

it('syncs the memories of one repository in folders of different names', async () => {
  const both = await pair('github.com/x/app', '/a/app-old')
  await both.settle()
  expect(await both.a.titles()).toEqual(BOTH)
  expect(await both.b.titles()).toEqual(BOTH)
  await expectDeletionsToSync(both)
  await both.b.remove('Other')
  await both.settle()
  expect(await both.a.titles()).toEqual([])
})

describe.each([
  ['the same name', '/a/app'],
  ['different names', '/a/app-old'],
])('a memory deleted on one computer, in folders of %s', (_, pathA) => {
  const share = async () => {
    const both = await pair('github.com/x/app', pathA)
    await both.settle()
    return both
  }

  it('keeps edits queued ahead of a pulled update and deletion, even after restart', async () => {
    const { a, b, settle } = await share()
    await a.edit('Note', 'from A')
    await a.remove('Other')
    await a.manager.sync()

    // The host accepts these edits after both local reads, before it writes the pull.
    const upsert = b.memory.syncUpsert.bind(b.memory)
    const remove = b.memory.syncDelete.bind(b.memory)
    b.memory.syncUpsert = async (...args) => {
      await b.edit('Note', 'edited on B')
      return upsert(...args)
    }
    b.memory.syncDelete = async (...args) => {
      await b.edit('Other', 'kept on B')
      return remove(...args)
    }
    await b.manager.sync()
    b.memory.syncUpsert = upsert
    b.memory.syncDelete = remove
    expect.soft(await b.text('Note')).toBe('edited on B')
    expect.soft(await b.text('Other')).toBe('kept on B')
    await b.restart()
    await settle()
    expect(await b.text('Note')).toBe('edited on B')
    expect(await b.text('Other')).toBe('kept on B')
    expect(await b.manager.listConflicts()).toHaveLength(2)
  })

  it.each(['local', 'remote'] as const)(
    'stays where it was edited until the user chooses the %s side',
    async (choice) => {
      const { a, b, settle } = await share()
      await b.remove('Note')
      expect(await b.manager.sync()).toMatchObject({ status: 'ok' })
      await a.edit('Note', 'edited')
      for (let round = 0; round < 3; round++) {
        await settle()
        expect(await a.text('Note')).toBe('edited')
        expect(await a.manager.listConflicts()).toMatchObject([
          { localValue: { body: 'edited' }, remoteValue: null },
        ])
      }
      const [conflict] = await a.manager.listConflicts()
      await a.manager.resolveConflict(conflict!.id, choice)
      await settle()
      const left = choice === 'local' ? 'edited' : undefined
      expect([await a.text('Note'), await b.text('Note')]).toEqual([left, left])
      expect([await a.titles(), await b.titles()]).toEqual(Array(2).fill(left ? BOTH : ['Other']))
      expect(await a.manager.listConflicts()).toEqual([])
      expect(await b.manager.listConflicts()).toEqual([])
    },
  )

  it('stays when it is edited while the deletion arrives', async () => {
    const { a, b, vault, settle } = await share()
    await b.remove('Note')
    expect(await b.manager.sync()).toMatchObject({ status: 'ok' })
    const list = vault.list.bind(vault)
    vault.list = async (params) => {
      vault.list = list
      await a.edit('Note', 'edited')
      return list(params)
    }
    await settle()
    expect(await a.text('Note')).toBe('edited')
    expect(await a.manager.listConflicts()).toHaveLength(1)
  })

  it('stays when it was edited and only some of the deletions arrived', async () => {
    const { a, b, vault, settle } = await share()
    await b.remove('Note')
    const remove = vault.delete.bind(vault)
    let sent = 0
    vault.delete = async (params) => {
      if (sent++ > 0) throw new Error('offline')
      return remove(params)
    }
    await b.manager.sync()
    vault.delete = remove
    await a.edit('Note', 'edited')
    await settle()
    expect(await a.text('Note')).toBe('edited')
  })
})

it('goes without a question when the other computer wrote what is here', async () => {
  const { a, b, settle } = await pair('github.com/x/app')
  await b.edit('Note', 'from b')
  expect(await b.manager.sync()).toMatchObject({ status: 'ok' })
  expect(await a.manager.sync()).toMatchObject({ status: 'ok' })
  expect(await a.text('Note')).toBe('from b')
  await b.remove('Note')
  expect(await b.manager.sync()).toMatchObject({ status: 'ok' })
  expect(await a.manager.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  expect(await a.titles()).toEqual(['Other'])
  await settle()
  expect([await a.titles(), await b.titles()]).toEqual([['Other'], ['Other']])
  expect(await a.manager.listConflicts()).toEqual([])
})

/** What may keep a computer from finding memories that nobody deleted. */
const troubles: Array<[string, (device: Pair['a']) => unknown]> = [
  ['the host is not connected', ({ host }) => (host.read = async () => null)],
  [
    'the host stops while it answers',
    ({ host }) => (host.read = () => Promise.reject(new Error())),
  ],
  ['the project list is empty', ({ host }) => (host.deps.listProjects = () => [])],
  [
    'the project list cannot be read',
    ({ host }) =>
      (host.deps.listProjects = () => {
        throw new Error('EIO')
      }),
  ],
]

it.each(troubles)('deletes nothing while %s, and goes on afterwards', async (_, fail) => {
  const both = await pair()
  const { read, deps } = both.a.host
  const before = { ...deps }
  fail(both.a)
  expect(await both.a.manager.pendingLocalChanges()).toBeNull()
  await both.settle()
  expect(await both.b.titles()).toEqual(BOTH)
  both.a.host.read = read
  Object.assign(deps, before)
  await expectDeletionsToSync(both)
})

it('deletes nothing when the folder or a file of the memories is gone, moved or unreadable', async () => {
  const { a, b, settle } = await pair()
  const folder = await a.folder()
  await rename(folder, `${folder}.away`)
  await settle()
  expect(await a.titles()).toEqual([])
  await mkdir(folder)
  await settle()
  expect(await b.titles()).toEqual(BOTH)
  await rm(folder, { recursive: true })
  await rename(`${folder}.away`, folder)

  const [note, other] = (await readdir(folder)).filter((name) => /^(note|other)/.test(name))
  await rename(join(folder, note!), join(folder, 'note.txt'))
  await rm(join(folder, other!))
  await mkdir(join(folder, other!)) // Reading it fails.
  await settle()
  // The one that is gone comes back from the cloud, and one that does not read stays away.
  expect(await a.titles()).toEqual(['Note'])
  expect(await b.titles()).toEqual(BOTH)
})

it('leaves out only the part of the snapshot that takes too long, and deletes nothing of it', async () => {
  const { a, b, vault, settle } = await pair(null, '/a/app', '/b/app', true)
  const skill = {
    id: 'local:11111111-1111-4111-8111-111111111111',
    name: 'notes',
    description: '',
    agents: 'all',
    on: true,
    files: [{ relativePath: 'SKILL.md', content: '# Notes' }],
  }
  const skills = a.host.deps.marketSkills as { exportCustomSkillsForSync: () => Promise<unknown[]> }
  skills.exportCustomSkillsForSync = async () => [skill]
  expect((await a.manager.sync()).status).toBe('ok')
  const inCloud = () =>
    [...vault.store.values()].filter(
      ({ domain, itemId, deleted }) =>
        domain === 'skills' && itemId !== '_builtin-disabled' && !deleted,
    )
  expect(inCloud()).toHaveLength(1)

  let reads = 0
  let finish: (skills: unknown[]) => void = () => {}
  a.host.deps.partBudgetMs = 300
  skills.exportCustomSkillsForSync = () => {
    reads += 1
    return new Promise((resolve) => (finish = resolve))
  }
  await a.add('Third')
  expect((await a.host.read())?.unavailableScopes).toContain('skills.custom')
  expect((await a.manager.sync()).status).toBe('ok')
  expect(reads).toBe(1) // One that hangs is not started again.
  expect(inCloud()).toHaveLength(1)
  expect((await b.manager.sync()).status).toBe('ok')
  expect(await b.titles()).toEqual([...BOTH, 'Third'])

  finish([])
  skills.exportCustomSkillsForSync = async () => []
  await settle()
  expect(inCloud()).toHaveLength(0)
})

describe('deletions from an earlier version', () => {
  /** What it sends for a memory, without saying that the user deleted it. */
  const send = async (vault: FakeVault, wanted: (domain: string, index: number) => boolean) => {
    const live = [...vault.store.values()].filter((stored) => !stored.deleted)
    for (const [index, { domain, itemId }] of live.entries()) {
      if (wanted(domain, index)) await vault.delete({ domain, itemId, vaultGeneration: 1 })
    }
  }

  it('are taken over for single memories', async () => {
    const { b, vault, settle } = await pair()
    await send(vault, (domain, index) => domain === 'memory' && index < 2)
    await settle()
    expect((await b.titles()).length).toBeLessThan(BOTH.length)
  })

  /** An older peer deletes the same content again, but holds a changed copy for a choice. */
  async function leftProject() {
    const { a, b, vault, masterKey } = await pair()
    const live = () =>
      [...vault.store.values()]
        .filter(
          ({ domain, deleted }) => !deleted && (domain === 'tasks-board' || domain === 'memory'),
        )
        .map((item) => {
          const from = { ...item, masterKey, accountId: 'acc' }
          const { value } = decryptSyncJson<{ value: unknown }>(from)
          return { domain: item.domain, itemId: item.itemId, value }
        })
    const removed = new Map(live().map((item) => [item.itemId, computeSyncChecksum(item.value)]))
    const older = async () => {
      for (const { domain, itemId, value } of live()) {
        if (removed.get(itemId) === computeSyncChecksum(value)) {
          await vault.delete({ domain, itemId, vaultGeneration: vault.generation })
        }
      }
    }
    await older()
    const sync = async () => {
      expect((await b.manager.sync()).status).toBe('ok')
      await older()
    }
    return { a, b, vault, sync, cloud: () => live().map(({ value }) => value) }
  }

  it('keeps both memories here when only the project was pinned', async () => {
    const { b, vault, sync, cloud } = await leftProject()
    b.project.pinnedAt = 123
    // A full listing still includes the first deletions after the metadata is live again.
    const list = vault.list.bind(vault)
    vault.list = () => list()
    for (let round = 0; round < 4; round++) await sync()
    expect(await b.titles()).toEqual(BOTH)
    expect(await b.manager.listConflicts()).toEqual([])
    expect(cloud()).toEqual([expect.objectContaining({ kind: 'project_meta', pinnedAt: 123 })])
  })

  it('stops exchanging unchanged content after the first round', async () => {
    const { b, vault, sync } = await leftProject()
    await sync()
    const first = vault.revision
    for (let round = 1; round < 7; round++) await sync()
    expect(vault.revision).toBe(first)
    expect(await b.titles()).toEqual(BOTH)
    expect(await b.manager.pendingLocalChanges()).toBeNull()
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('uploads only the memory edited after the departure', async () => {
    const { b, vault, sync, cloud } = await leftProject()
    await sync()
    const before = vault.revision
    await b.edit('Note', 'edited')
    for (let round = 0; round < 4; round++) await sync()
    expect(vault.revision).toBe(before + 1)
    expect(cloud()).toEqual([expect.objectContaining({ title: 'Note', body: 'edited' })])
    expect(await b.titles()).toEqual(BOTH)
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('keeps unchanged content local across restart and reopening an archived project', async () => {
    const { b, vault, sync, cloud } = await leftProject()
    await sync()
    const first = vault.revision
    await b.restart()
    b.project.archivedAt = 1
    await sync()
    delete b.project.archivedAt
    await sync()
    expect(vault.revision).toBe(first)
    expect(cloud()).toEqual([])
    expect(await b.titles()).toEqual(BOTH)
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('takes a new cloud copy and follows its later deletion', async () => {
    const { a, b, sync } = await leftProject()
    await sync()
    await a.edit('Note', 'new')
    expect((await a.manager.sync()).status).toBe('ok')
    await sync()
    expect(await b.text('Note')).toBe('new')
    await a.remove('Note')
    expect((await a.manager.sync()).status).toBe('ok')
    await sync()
    expect(await b.titles()).toEqual(['Other'])
  })

  it('can upload a memory again after deleting it here and undoing', async () => {
    const { b, sync, cloud } = await leftProject()
    await sync()
    const { undo } = await b.remove('Note')
    await sync()
    if (!undo) throw new Error('Missing undo')
    expect(await b.memory.undo(undo)).toBe('undone')
    expect((await b.manager.sync()).status).toBe('ok')
    expect(cloud()).toEqual([expect.objectContaining({ title: 'Note' })])
  })

  it('seeds a replacement vault with the content kept here', async () => {
    const { b, vault, sync, cloud } = await leftProject()
    await sync()
    await vault.reset()
    expect((await b.manager.sync({ acceptGenerationReset: true })).status).toBe('ok')
    expect(cloud()).toHaveLength(3)
  })

  it('accepts edits after an older device left the whole project', async () => {
    const { b, cloud } = await leftProject()
    expect((await b.manager.sync()).status).toBe('ok')
    expect(await b.titles()).toEqual(BOTH)
    b.project.name = 'Renamed'
    await b.edit('Note', 'edited')
    for (let round = 0; round < 3; round++) {
      expect((await b.manager.sync()).status).toBe('ok')
      expect(cloud()).toHaveLength(2)
      expect(cloud()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'project_meta', name: 'Renamed' }),
          expect.objectContaining({ title: 'Note', body: 'edited' }),
        ]),
      )
      expect(await b.manager.listConflicts()).toEqual([])
      expect(await b.titles()).toEqual(BOTH)
      expect(await b.text('Note')).toBe('edited')
    }
  })

  it('keep memories when an older device left the whole project', async () => {
    const { a, b, vault, settle } = await pair()
    b.project.archivedAt = 1
    await send(vault, (domain) => domain === 'tasks-board' || domain === 'memory')
    await settle()
    expect(await a.titles()).toEqual(BOTH)
    delete b.project.archivedAt
    await settle()
    expect([await a.titles(), await b.titles()]).toEqual([BOTH, BOTH])
    expect(await b.manager.listConflicts()).toEqual([])
  })
})
