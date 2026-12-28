// Test computers whose plugins are real, behind the sync bridge, over the folders of a `TestDevice`.

import { join } from 'node:path'
import type { HostConfigSyncBridge, HostSyncSnapshot } from '@shared/config-sync-bridge'
import { readPackage } from '../../agent-host/plugins/package'
import { pluginPackage, pluginsOf, type PluginRepos } from '../../agent-host/plugins/sync-fixture'
import { AgentHostSyncBridge, type AgentHostSyncBridgeDeps } from '../../agent-host/sync-bridge'
import type { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { noteLostFiles } from './synced-files'
import { device, manager, type TestDevice } from './test-devices'

/** A known installation for credential tests. Marketplace records carry no GitHub source id. */
export function marketplacePluginHost(id: string): HostConfigSyncBridge {
  const files = Object.entries(pluginPackage('sample')).map(([path, text]) => ({
    path,
    data: Buffer.from(text),
    mode: 0o644,
  }))
  const { contents } = readPackage(files, '0.3.0')
  return {
    readSnapshot: async () => ({
      plugins: [
        {
          id,
          source: { kind: 'kettu', id: 'sample' },
          contents,
          enabled: true,
          development: false,
          installedAt: 1,
          updatedAt: 1,
          revision: '1.0.0',
          origin: null,
          kept: { skills: [], servers: [], workflows: [] },
          previous: null,
          held: null,
          updateError: null,
        },
      ],
      customSkills: [],
      botPersonas: [],
      routines: [],
      modelProviders: [],
      unavailableScopes: [],
      warnings: [],
    }),
    applyChanges: async () => ({ appliedCustomSkills: [], warnings: [] }),
  }
}

export async function pluginComputer(
  gateway: FakeSyncGateway,
  repos: PluginRepos,
  deviceId: string,
  first?: { keys: TestDevice['keys'] },
  pluginSecrets?: Record<string, Record<string, string>>,
) {
  const base = await device()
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
  /** Changes what sync reads, as an earlier version of the app reads it. */
  const reads = { as: (snapshot: HostSyncSnapshot): HostSyncSnapshot => snapshot }
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: base.dir,
    settings: base.settings,
    marketKeys: pluginSecrets && {
      isReadOnly: () => false,
      contentsForHost: () => ({ values: {}, oauth: {}, agentEnv: {}, pluginSecrets }),
      pluginSecretsForSync: () => structuredClone(pluginSecrets),
      applySyncSecrets: async (patch) => {
        for (const [id, values] of Object.entries(patch.pluginSecrets ?? {})) {
          if (values) pluginSecrets[id] = { ...values }
          else delete pluginSecrets[id]
        }
      },
    },
    agentHost: {
      readSnapshot: async () => reads.as(await bridge.readSnapshot()),
      applyChanges: (request) => bridge.applyChanges(request),
    },
  })
  if (first) await base.keys.saveKey('acc', (await first.keys.loadKey('acc'))!.masterKey)
  const clock = { offset: 0 }
  const open = () =>
    manager({ ...base, adapter }, gateway, deviceId, {
      enabledDomains: pluginSecrets ? ['plugins', 'secrets'] : ['plugins'],
      now: () => Date.now() + clock.offset,
    })
  const sync = open()
  if (!first) await sync.initializeNewKey()
  return {
    keys: base.keys,
    list: join(base.dir, 'state', 'kettu-plugins.json'),
    /** The plugins whose keys and data went. */
    removed,
    reads,
    sync,
    clock,
    open,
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
