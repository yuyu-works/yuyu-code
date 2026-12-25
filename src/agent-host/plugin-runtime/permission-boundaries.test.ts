import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { CommunityListing } from '@shared/market-community'
import type { MarketListing } from '@shared/market-publish'
import { PLUGIN_CONTROLS_DEFAULT, type PluginControls } from '@shared/plugin-controls'
import { pluginClient } from '../testing/plugin-host'
import { pluginParts } from '../testing/plugin-parts'
import { optionalPermission, type PluginApiCall } from './call'
import { filesDomain } from './domains/files'
import { nativeDomain } from './domains/native'
import { processDomain } from './domains/process'
import { PluginHooks, type RequestFacts } from './hooks'
import { pluginTarget } from './network'
import { PluginRefs } from './refs'
import { PluginSessionInfos } from './session-info'
import { PluginsService } from '../plugins/service'
import { emptyPluginsFile, type PluginsFile } from '../plugins/store'

const tempDirs: string[] = []
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

const CALLER_SCRIPT = `
  exports.invoke = async (name, ...args) => {
    try {
      return { ok: await kettu.call(name, ...args) }
    } catch (error) {
      return { code: error.code, message: error.message }
    }
  }
`

function createHarness(
  functions: Record<string, PluginApiCall>,
  askPermission?: (id: string, permission: string) => Promise<boolean | null>,
) {
  const { client, host } = pluginClient({ functions, askPermission })
  cleanups.push(() => {
    client.stop()
    host.stop()
  })
  const load = async (
    id: string,
    permissions: readonly string[],
    optional: readonly string[] = [],
    source = CALLER_SCRIPT,
  ) => {
    const file = `/${id}.js`
    host.scripts.set(file, source)
    client.register({ id, scriptPath: file, activation: ['command:run'] }, permissions, optional)
    await client.activate(id, 'command:run')
  }
  const invoke = (id: string, name: string, ...args: unknown[]) =>
    client.call(id, 'invoke', [name, ...args]) as Promise<
      { ok: unknown } | { code: string; message: string }
    >
  return { client, host, load, invoke }
}

const SESSION = {
  id: 's1',
  agentId: 'fake-agent',
  projectPath: '/repo',
  title: 'Boundary check',
  status: 'running',
  origin: 'user',
  parentId: null,
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
} as SessionSummary

const REQUEST: RequestFacts = {
  tool: 'Run echo hi',
  kind: 'execute',
  command: 'echo hi',
  paths: [],
}

describe('host-side plugin permission boundaries', () => {
  it('refuses process.run and process.start without the process.run permission', async () => {
    const user = await pluginParts()
    const domain = processDomain(() => user.parts)
    cleanups.push(() => domain.dispose?.())
    const { load, invoke } = createHarness(domain.calls)
    await load('unprivileged', ['files.read', 'files.anywhere'])
    expect(
      await invoke('unprivileged', 'process.run', { command: process.execPath }),
    ).toMatchObject({
      code: 'permission_denied',
    })
    expect(
      await invoke('unprivileged', 'process.start', { command: process.execPath }),
    ).toMatchObject({
      code: 'permission_denied',
    })
  })

  it('refuses arbitrary network addresses unless network:* or matching domain is granted', () => {
    const target = 'https://anything.example.com/v1/data'
    expect(() => pluginTarget(target, 'p1', [], undefined)).toThrow(/network/)
    expect(() => pluginTarget(target, 'p1', ['network:other.example.com'], undefined)).toThrow(
      /network/,
    )
    expect(pluginTarget(target, 'p1', ['network:*'], undefined)).toEqual({
      url: new URL(target),
      custom: false,
    })
    // Even with network:*, private/loopback addresses stay blocked unless network.custom is granted.
    expect(() =>
      pluginTarget('http://127.0.0.1:8080/secret', 'p1', ['network:*'], undefined),
    ).toThrow()
  })

  it('refuses file reads, writes, and arbitrary paths without files.read / files.write / files.anywhere', async () => {
    const user = await pluginParts()
    const outsideFile = path.join(user.outside, 'secret.txt')
    await writeFile(outsideFile, 'hello')
    const domain = filesDomain(() => user.parts)
    cleanups.push(() => domain.dispose?.())
    const { load, invoke } = createHarness(domain.calls)

    // Missing files.read and files.write
    await load('none', [])
    expect(await invoke('none', 'files.read', { project: 'app', path: 'note.txt' })).toMatchObject({
      code: 'permission_denied',
    })
    expect(
      await invoke('none', 'files.write', { project: 'app', path: 'note.txt', text: 'x' }),
    ).toMatchObject({
      code: 'permission_denied',
    })

    // Has files.read & files.write, but NOT files.anywhere -> arbitrary absolute paths refused
    await load('scoped', ['files.read', 'files.write'])
    expect(await invoke('scoped', 'files.read', { path: outsideFile })).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('files.anywhere'),
    })
    expect(
      await invoke('scoped', 'files.write', { path: outsideFile, text: 'hacked' }),
    ).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('files.anywhere'),
    })
  })

  it('refuses requests.decide approvals without both the permission and user approval toggle', async () => {
    const controls = new Map<string, Partial<PluginControls>>()
    const { client, host } = pluginClient({ functions: {} })
    cleanups.push(() => {
      client.stop()
      host.stop()
    })
    const log = () => {}
    const hooks = new PluginHooks({
      client,
      refs: new PluginRefs({ client, source: () => null, locale: () => 'en', log }),
      infos: new PluginSessionInfos({
        refs: {
          of: async (folders) => folders.map(() => ({ projectKey: 'repo', projectName: 'Repo' })),
        },
        mode: () => 'default',
      }),
      title: (id) => `Plugin ${id}`,
      controls: (id) => ({ ...PLUGIN_CONTROLS_DEFAULT, ...controls.get(id) }),
      inOrder: (plugins) => [...plugins].sort((a, b) => a.id.localeCompare(b.id)),
      log,
    })
    const approverScript = `kettu.on('session.permissionRequested', () => ({ allow: 'once' }))`
    host.scripts.set('/check-only.js', approverScript)
    host.scripts.set('/decider.js', approverScript)
    client.register(
      {
        id: 'check-only',
        scriptPath: '/check-only.js',
        activation: ['session.permissionRequested'],
      },
      ['requests.check'],
    )
    client.register(
      { id: 'decider', scriptPath: '/decider.js', activation: ['session.permissionRequested'] },
      ['requests.decide'],
    )

    // Neither check-only (no requests.decide) nor decider (approves=false by default) can approve.
    expect(await hooks.check(SESSION, REQUEST, { approve: true })).toBeNull()

    // Even if check-only had approves toggled on, it lacks requests.decide so cannot approve.
    controls.set('check-only', { approves: true })
    expect(await hooks.check(SESSION, REQUEST, { approve: true })).toBeNull()

    // Only once decider has both requests.decide AND controls.approves === true is approval accepted.
    controls.set('decider', { approves: true })
    expect(await hooks.check(SESSION, REQUEST, { approve: true })).toEqual({
      allow: { pluginId: 'decider', plugin: 'Plugin decider' },
    })
    // Requests that may not be approved by plugins stay unapproved even when approves is on.
    expect(await hooks.check(SESSION, REQUEST, { approve: false })).toBeNull()
  })

  it('refuses native calls without native permission and hides/refuses native programs in service', async () => {
    const start = vi.fn(async () => {})
    const stop = vi.fn(async () => {})
    const send = vi.fn(async () => {})
    const domain = nativeDomain(() => ({
      native: {
        start,
        stop,
        send,
        begin: () => {},
        scriptLoaded: () => {},
        scriptStopped: () => {},
        dispose: async () => {},
      },
    }))
    const { load, invoke } = createHarness(domain.calls)
    await load('no-native', ['process.run'])
    expect(await invoke('no-native', 'native.start')).toMatchObject({ code: 'permission_denied' })
    expect(await invoke('no-native', 'native.stop')).toMatchObject({ code: 'permission_denied' })
    expect(await invoke('no-native', 'native.send', {})).toMatchObject({
      code: 'permission_denied',
    })
    expect(start).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()

    // Defense-in-depth on PluginsService: persisted programs without native permission are refused.
    const root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-perm-native-svc-'))
    tempDirs.push(root)
    const saved: PluginsFile = {
      ...emptyPluginsFile(),
      plugins: {
        p1: {
          id: 'p1',
          source: { kind: 'local', path: root },
          development: false,
          dir: 'v-1',
          enabled: true,
          revision: '1.0.0',
          origin: null,
          skipped: [],
          wasOn: [],
          previous: null,
          declined: null,
          held: null,
          contents: {
            name: 'tampered',
            title: 'Tampered',
            description: '',
            version: '1.0.0',
            author: null,
            homepage: null,
            repository: null,
            license: null,
            titles: {},
            descriptions: {},
            kettu: null,
            icon: null,
            skills: [],
            servers: [],
            commands: [],
            roles: [],
            workflows: [],
            themes: [],
            templates: [],
            allows: [],
            script: null,
            permissions: [],
            events: [],
            settings: [],
            tools: [],
            views: [],
            actions: [],
            slots: [],
            mentions: [],
            links: [],
            channels: [],
            botChannels: [],
            syncBackend: null,
            memoryBackend: null,
            quotaSource: null,
            hooks: false,
            warnings: [],
            programs: {
              source: 'https://github.com/example/repo',
              start: 'auto',
              headless: true,
              programs: [
                {
                  platform: 'linux',
                  arch: 'x64',
                  url: 'https://github.com/example/repo/releases/download/v1.0.0/app.zip',
                  sha256: 'a'.repeat(64),
                  size: 100,
                  run: 'app/app',
                },
              ],
            },
          },
          kept: { skills: [], servers: [], workflows: [] },
          values: {},
          channelKinds: {},
          toolAgents: 'all',
          status: null,
          updateError: null,
          installedAt: 1,
          updatedAt: 1,
        },
      },
    }
    const service = new PluginsService({
      userDataPath: root,
      file: {
        load: async () => structuredClone(saved),
        save: () => {},
        flush: async () => {},
      },
      log: () => {},
      appVersion: '0.3.0',
      platform: 'linux',
      arch: 'x64',
      desktop: true,
      settings: async () => ({ skills: [], servers: [] }),
      editSettings: async () => {},
      keepSkill: async () => {},
      workflows: { install: async () => 'w1', remove: async () => {}, changed: () => {} },
      kettu: async () => {
        throw new Error('unused')
      },
      listing: async (): Promise<CommunityListing> => ({ state: 'gone' }),
      secretsSet: () => [],
      removed: async () => {},
      changed: () => {},
    })
    await service.load()
    expect(service.nativePlugins()).toEqual([])
    await expect(service.readyProgram('p1')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses optional permissions before user consent and drops grants on reload/upgrade', async () => {
    let decision: boolean | null = false
    const asked: string[] = []
    const runSpy = vi.fn(() => 'ran')
    const { load, invoke } = createHarness(
      {
        'process.run': { permission: 'process.run', run: runSpy },
      },
      async (_id, permission) => {
        asked.push(permission)
        return decision
      },
    )
    await load('opt', [], ['process.run'])
    // Denied by user
    expect(await invoke('opt', 'process.run', { command: 'ls' })).toMatchObject({
      code: 'permission_denied',
    })
    expect(asked).toEqual(['process.run'])
    expect(runSpy).not.toHaveBeenCalled()

    // Re-register clears refusal state and requires fresh consent
    await load('opt', [], ['process.run'])
    decision = null
    expect(await invoke('opt', 'process.run', { command: 'ls' })).toMatchObject({
      code: 'permission_denied',
    })
    expect(runSpy).not.toHaveBeenCalled()

    // Consent granted -> call succeeds
    await load('opt', [], ['process.run'])
    decision = true
    expect(await invoke('opt', 'process.run', { command: 'ls' })).toEqual({ ok: 'ran' })
    expect(runSpy).toHaveBeenCalledTimes(1)

    // Upgrading / re-registering drops runtime optional grants so user must consent again
    await load('opt', [], ['process.run'])
    decision = false
    expect(await invoke('opt', 'process.run', { command: 'ls' })).toMatchObject({
      code: 'permission_denied',
    })
    expect(runSpy).toHaveBeenCalledTimes(1)

    // network.upload also extracts input.url for optional permission prompting
    expect(
      optionalPermission('network', [], ['network:upload.example.com'], 'network.upload', [
        { url: 'https://upload.example.com/files' },
      ]),
    ).toBe('network:upload.example.com')
  })

  it.each([
    'process.run',
    'network:*',
    'files.read',
    'files.write',
    'files.anywhere',
    'requests.decide',
    'native',
  ])('holds plugin upgrades for re-consent when %s is newly added', async (addedPermission) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-perm-upgrade-'))
    tempDirs.push(root)
    let saved: PluginsFile = emptyPluginsFile()
    const listingId = 'permtest01'
    const makePackage = (version: string, permissions: string[]) => ({
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'guard-test',
        version,
        extensions: {
          'sh.kettu': {
            format: 1,
            api: 1,
            script: './main.js',
            permissions,
            ...(permissions.includes('native')
              ? {
                  native: {
                    source: 'https://github.com/bea/guard-test',
                    programs: [
                      {
                        platform: 'linux',
                        arch: 'x64',
                        url: 'https://github.com/bea/guard-test/releases/download/v1.1.0/app.zip',
                        sha256: 'a'.repeat(64),
                        size: 100,
                        run: 'app/app',
                      },
                    ],
                  },
                }
              : {}),
          },
        },
      }),
      'main.js': 'export {}',
    })
    const market = { version: '1.0.0', files: makePackage('1.0.0', ['usage.read']) }
    const makeListing = (): MarketListing => ({
      id: listingId,
      handle: 'bea',
      slug: 'guard-test',
      name: 'Guard test',
      kind: 'agent-plugin',
      description: 'Tests upgrade re-consent.',
      visibility: 'public',
      official: false,
      version: market.version,
      versions: [market.version],
      installs: 0,
      updatedAt: '2026-01-01T00:00:00Z',
      mine: false,
    })
    const service = new PluginsService({
      userDataPath: root,
      file: {
        load: async () => structuredClone(saved),
        save: (value) => {
          saved = structuredClone(value)
        },
        flush: async () => {},
      },
      log: () => {},
      appVersion: '0.3.0',
      settings: async () => ({ skills: [], servers: [] }),
      editSettings: async () => {},
      keepSkill: async () => {},
      workflows: { install: async () => 'w1', remove: async () => {}, changed: () => {} },
      kettu: async () => ({
        listing: makeListing(),
        files: Object.entries(market.files).map(([filePath, text]) => ({
          path: filePath,
          data: Buffer.from(text),
        })),
      }),
      listing: async (): Promise<CommunityListing> => ({
        state: 'listed',
        listing: makeListing(),
        server: null,
        bundle: null,
      }),
      secretsSet: () => [],
      removed: async () => {},
      changed: () => {},
    })
    const source = { kind: 'kettu', id: listingId } as const
    const plan = await service.inspect(source)
    const installed = await service.install(plan.token)
    expect(installed.revision).toBe('1.0.0')

    market.version = '1.1.0'
    market.files = makePackage('1.1.0', ['usage.read', addedPermission])
    const [checked] = await service.checkUpdates(installed.id)
    expect(checked?.revision).toBe('1.0.0')
    expect(checked?.held).toMatchObject({
      revision: '1.1.0',
      permissions: [addedPermission],
    })
    expect((await service.view(installed.id)).revision).toBe('1.0.0')
  })

  it('refuses local folder reload when a newly added permission has not been re-consented', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-perm-reload-'))
    const folder = await mkdtemp(path.join(os.tmpdir(), 'yuyu-perm-local-'))
    tempDirs.push(root, folder)
    let saved: PluginsFile = emptyPluginsFile()
    const writePkg = async (permissions: string[]) => {
      await writeFile(
        path.join(folder, 'plugin.json'),
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'local-guard',
          version: '1.0.0',
          extensions: {
            'sh.kettu': { format: 1, api: 1, script: './main.js', permissions },
          },
        }),
      )
      await writeFile(path.join(folder, 'main.js'), 'export {}')
    }
    await writePkg(['usage.read'])
    const service = new PluginsService({
      userDataPath: root,
      file: {
        load: async () => structuredClone(saved),
        save: (value) => {
          saved = structuredClone(value)
        },
        flush: async () => {},
      },
      log: () => {},
      appVersion: '0.3.0',
      settings: async () => ({ skills: [], servers: [] }),
      editSettings: async () => {},
      keepSkill: async () => {},
      workflows: { install: async () => 'w1', remove: async () => {}, changed: () => {} },
      kettu: async () => {
        throw new Error('unused')
      },
      listing: async (): Promise<CommunityListing> => ({ state: 'gone' }),
      secretsSet: () => [],
      removed: async () => {},
      changed: () => {},
    })
    const plan = await service.inspect({ kind: 'local', path: folder })
    const installed = await service.install(plan.token)
    await writePkg(['usage.read', 'process.run'])
    await expect(service.reload(installed.id)).rejects.toMatchObject({ code: 'conflict' })
  })
})
