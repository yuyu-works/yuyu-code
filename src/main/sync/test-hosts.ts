// Test computers with a real memory, routines and provider store behind the sync bridge, over the
// folders of a `TestDevice`.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { HostSyncBotPersonaSnapshot, HostSyncRoutineItem } from '@shared/config-sync-bridge'
import type { MemoryScope } from '@shared/memory'
import { DamagedRecords } from '../../agent-host/damaged-records'
import { MemoryService } from '../../agent-host/memory/service'
import { ProviderLibrary } from '../../agent-host/providers/library'
import { RoutinesManager, type RoutinesDeps } from '../../agent-host/routines/manager'
import { routinesFile } from '../../agent-host/storage'
import { AgentHostSyncBridge, type AgentHostSyncBridgeDeps } from '../../agent-host/sync-bridge'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { createLogger } from '../log'
import type { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager } from './manager'
import { noteLostFiles } from './synced-files'
import { device, manager, type TestDevice } from './test-devices'

export interface TestProject {
  path: string
  name: string
  archivedAt: number | null
}

export interface TestHost {
  device: TestDevice
  sync: ConfigSyncManager
  adapter: DesktopLocalSyncAdapter
  readonly memory: MemoryService
  keys: MarketKeys
  projects: TestProject[]
  bots: HostSyncBotPersonaSnapshot[]
  routines: () => RoutinesManager
  providers: () => ProviderLibrary
  open(folder: string, remote?: string): Promise<TestProject>
  /** Reads every store from its file again, as a start of the app does. */
  restart(): Promise<void>
  note(scope: MemoryScope, title: string, body?: string): Promise<string>
  titles(scope: MemoryScope): Promise<string[]>
}

export const inProject = (project: TestProject): MemoryScope => ({
  layer: 'project',
  project: project.path,
})

const BY_USER = { agentId: null, sessionId: null }
const log = (): void => {}

export async function host(
  gateway: FakeSyncGateway,
  deviceId: string,
  shareKeyWith?: TestHost,
  enabledDomains: ConfigSyncDomain[] = ['memory', 'optional', 'tasks-board'],
  threads: RoutinesDeps['threads'] = null,
  sessions: Partial<RoutinesDeps['sessions']> = {},
  realBots?: AgentHostSyncBridgeDeps['bots'],
): Promise<TestHost> {
  const computer = await device()
  const root = computer.dir
  const projects: TestProject[] = []
  const bots: HostSyncBotPersonaSnapshot[] = []
  const loadMemory = async (): Promise<MemoryService> => {
    const memory = new MemoryService({
      root: join(root, 'memory'),
      log,
      projects: () => projects,
      claudeAgents: () => [],
    })
    await memory.load()
    return memory
  }
  let memory = await loadMemory()

  let damaged: DamagedRecords
  const loadRoutines = async (): Promise<RoutinesManager> => {
    damaged = new DamagedRecords(root, log)
    await damaged.load()
    const routines = new RoutinesManager({
      file: routinesFile(root, log, (issue) => damaged.note('routines', issue)),
      userDataPath: root,
      threads,
      sessions,
      agents: { limits: () => [], modelOption: () => undefined },
      log,
      resolveProject: async (project: string) => project,
      events: { changed: log, removed: log, run: log, attention: log, working: log, paused: log },
    } as unknown as RoutinesDeps)
    await routines.load()
    return routines
  }
  const loadProviders = async (): Promise<ProviderLibrary> => {
    const providers = new ProviderLibrary({
      userDataPath: root,
      saveSecretKey: (id, key, addresses, removeProvider) =>
        keys.setProviderKey(id, removeProvider ? { removeProvider } : key, addresses),
      saveHeldQueries: (id, heldQueries) => keys.setProviderKey(id, { heldQueries }),
    } as ConstructorParameters<typeof ProviderLibrary>[0])
    await providers.load()
    const { providerKeys, providerQueries } = keys.contentsForHost()
    providers.setSecretKeys(providerKeys ?? {}, false, providerQueries)
    return providers
  }
  const keys = await MarketKeys.load({
    file: marketKeysFile(root),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers: () => computer.settings.get().marketplace.mcp,
    changed: ({ providerKeys, providerQueries }) =>
      providers.setSecretKeys(providerKeys ?? {}, false, providerQueries),
    log: createLogger('test-hosts'),
  })
  let routines = await loadRoutines()
  let providers = await loadProviders()

  const bridge = new AgentHostSyncBridge({
    plugins: { listForSync: async () => [] },
    marketSkills: { exportCustomSkillsForSync: async () => [] },
    bots: realBots ?? {
      exportPersonasForSync: async () => bots,
      restoreSyncedBots: async () => {},
      hasSyncableBot: async (id: string) => bots.some(({ bot }) => bot.id === id),
    },
    damagedRoutines: () => damaged.ids('routines'),
    routines: {
      listRawForSync: () => routines.listRawForSync(),
      syncUpsertTemplate: (item: HostSyncRoutineItem) => routines.syncUpsertTemplate(item),
      syncDeleteTemplate: (id: string) => routines.syncDeleteTemplate(id),
    },
    providers: {
      listForSync: () => providers.listForSync(),
      syncUpsertStructure: (item: Parameters<ProviderLibrary['syncUpsertStructure']>[0]) =>
        providers.syncUpsertStructure(item),
      syncRemoveStructure: (id: string) => providers.syncRemoveStructure(id),
      syncKeyGiven: (id: string) => providers.syncKeyGiven(id),
      syncHoldKey: (id: string, waiting: boolean) => providers.syncHoldKey(id, waiting),
    },
    get memory() {
      return memory
    },
    listProjects: () => projects,
    flush: async () =>
      (await Promise.all([routines, providers, memory].map((store) => store.flushWritten()))).every(
        Boolean,
      ),
  } as unknown as AgentHostSyncBridgeDeps)
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: root,
    settings: computer.settings,
    agentHost: bridge,
    marketKeys: keys,
  })
  if (shareKeyWith) {
    const key = await shareKeyWith.device.keys.loadKey('acc')
    await computer.keys.saveKey('acc', key!.masterKey)
  }
  const sync = manager({ ...computer, adapter }, gateway, deviceId, {
    enabledDomains,
    optionalDomains: { routines: true, modelProviders: true, botPersonas: true },
  })
  if (!shareKeyWith) await sync.initializeNewKey()

  return {
    device: computer,
    sync,
    adapter,
    get memory() {
      return memory
    },
    keys,
    projects,
    bots,
    routines: () => routines,
    providers: () => providers,
    open: async (folder, remote) => {
      const path = join(root, 'src', folder)
      await mkdir(join(path, '.git'), { recursive: true })
      if (remote) {
        await writeFile(join(path, '.git', 'config'), `[remote "origin"]\n\turl = ${remote}\n`)
      }
      const project = { path, name: folder.split('/').pop()!, archivedAt: null }
      projects.push(project)
      return project
    },
    restart: async () => {
      await noteLostFiles(root)
      memory = await loadMemory()
      routines = await loadRoutines()
      providers = await loadProviders()
    },
    note: async (scope, title, body = title) =>
      (await memory.save(scope, null, { title, description: '', body }, BY_USER)).entry.id,
    titles: async (scope) => (await memory.list(scope)).map((entry) => entry.title).sort(),
  }
}

/** Two computers that share a key and have the same project open. */
export async function hostPair(gateway: FakeSyncGateway, remote = 'https://example.com/me/app') {
  const a = await host(gateway, 'dev-a')
  const b = await host(gateway, 'dev-b', a)
  return { a, b, appA: await a.open('app', remote), appB: await b.open('app', remote) }
}
