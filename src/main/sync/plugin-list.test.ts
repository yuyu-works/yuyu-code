// The plugins of two computers. A list of plugins that one of them cannot read, or that is empty
// though nobody uninstalled anything, takes no plugin away from the other.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  pluginRepos,
  pluginsOf,
  REVIEW_KIT,
  SHIP_KIT,
  type PluginRepos,
} from '../../agent-host/plugins/sync-fixture'
import { AgentHostSyncBridge, type AgentHostSyncBridgeDeps } from '../../agent-host/sync-bridge'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { noteLostFiles } from './synced-files'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

const LIST = join('state', 'kettu-plugins.json')
const NOTES = 'What the plugin keeps.'

async function computer(
  gateway: FakeSyncGateway,
  repos: PluginRepos,
  deviceId: string,
  first?: { keys: TestDevice['keys'] },
) {
  const base = await device()
  /** The plugins whose keys and data went. */
  const removed: string[] = []
  const start = () => pluginsOf(base.dir, repos, { onRemoved: (id) => removed.push(id) })
  let host = start()
  const none = async () => []
  const bridge = new AgentHostSyncBridge({
    get plugins() {
      return host.plugins
    },
    marketSkills: { exportCustomSkillsForSync: none },
    bots: { exportPersonasForSync: none },
    routines: { listRawForSync: none },
    providers: { listForSync: none },
    listProjects: () => [],
    flush: () => host.plugins.flushWritten(),
  } as unknown as AgentHostSyncBridgeDeps)
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: base.dir,
    settings: base.settings,
    agentHost: bridge,
  })
  if (first) await base.keys.saveKey('acc', (await first.keys.loadKey('acc'))!.masterKey)
  const sync = manager({ ...base, adapter }, gateway, deviceId, { enabledDomains: ['plugins'] })
  if (!first) await sync.initializeNewKey()
  return {
    keys: base.keys,
    list: join(base.dir, LIST),
    removed,
    sync,
    host: () => host,
    /** Starts the app again on what is on the disk. */
    restart: async () => {
      await host.plugins.flush()
      await noteLostFiles(base.dir)
      host = start()
    },
    names: async () => (await host.plugins.list()).map(({ contents }) => contents.name),
  }
}

/** Two computers with the review kit, which keeps something on the second. */
async function pair() {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  const a = await computer(gateway, repos, 'dev-a')
  const b = await computer(gateway, repos, 'dev-b', a)
  const settle = async (): Promise<void> => {
    for (const { sync } of [a, b, a, b]) expect(await sync.sync()).toMatchObject({ status: 'ok' })
  }
  const { id } = await a.host().install(REVIEW_KIT)
  await settle()
  expect(await b.names()).toEqual(['review-kit'])
  const kept = join(b.host().plugins.dataDir(id), 'notes.txt')
  await mkdir(join(kept, '..'), { recursive: true })
  await writeFile(kept, NOTES)
  const expectKept = async (): Promise<void> => {
    expect(await b.names()).toContain('review-kit')
    expect(b.removed).toEqual([])
    expect(await readFile(kept, 'utf8')).toBe(NOTES)
  }
  return { a, b, id, settle, expectKept }
}

describe('a computer whose list of plugins cannot be read', () => {
  it('leaves the plugins of the others alone, and syncs again once it reads', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    a.host().disk.fails = true
    await settle()
    await expectKept()
    await b.host().install(SHIP_KIT)
    await settle()
    a.host().disk.fails = false
    await settle()
    await expectKept()
    expect((await a.names()).sort()).toEqual(['review-kit', 'ship-kit'])
  })

  it('gets its plugins back after its list was damaged', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, '{"version":1,"plugins":{')
    await settle()
    await a.host().install(SHIP_KIT)
    await settle()
    await expectKept()
    await a.restart()
    await settle()
    await expectKept()
    for (const { names } of [a, b]) {
      expect((await names()).sort()).toEqual(['review-kit', 'ship-kit'])
    }
  })
})

describe('a computer without any plugin', () => {
  it('takes none from the others when nobody uninstalled one there', async () => {
    const { a, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, JSON.stringify({ version: 1, plugins: {} }))
    await settle()
    await expectKept()
  })

  it('takes away what its user uninstalled, also when the app started again since', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.restart()
    await settle()
    expect(await b.names()).toEqual([])
    expect(b.removed).toEqual([id])
  })

  it('takes away a plugin that came back and was uninstalled again', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.host().install(REVIEW_KIT)
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    await a.host().plugins.uninstall(id)
    await settle()
    expect(await b.names()).toEqual([])
  })
})
