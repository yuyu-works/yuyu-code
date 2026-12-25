// Installs and runs plugins written for past versions, unchanged: the ones kept in
// `packages/plugin-api/compat`, and the Marketplace's own where CI has checked them out. The
// scripts run in the real engine, behind the real service, views and references.

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentToPluginHost, PluginHostToAgent } from '@shared/plugin-host'
import { pluginToolName, toolTrigger } from '@shared/plugins'
import type { PortChannel } from '@shared/port-channel'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import { loadEngine, type Engine } from '../../plugin-host/engine'
import { HOST_FUNCTIONS } from '../../plugin-host/host-functions'
import { createPluginService } from '../../plugin-host/start'
import { PluginsService } from '../plugins/service'
import { emptyPluginsFile } from '../plugins/store'
import type { PluginApiCall } from './call'
import { PluginHostClient } from './client'
import { createPluginApi, type PluginApiDeps } from './functions'
import { PageImages } from './page-images'
import { PluginRefs } from './refs'
import { ViewRefreshes } from './view-refreshes'
import { PluginViews } from './views'

const COMPAT = path.resolve('packages/plugin-api/compat')
/** A checkout of the public Marketplace repository; `.github/workflows/ci.yml` makes one. */
const MARKET = process.env.YUYU_MARKET_DIR

type Json = Record<string, unknown>

/** One thing done to a plugin, and what must come of it. */
type Step = { gives?: unknown; error?: string } & (
  | { view: string; params?: Record<string, string> }
  | { act: { view: string; action: string; row?: string; values?: Record<string, string> } }
  | { run: string }
  | { tool: string; args: Json }
  | { mention: string; query?: string; item?: string }
  | { link: string; url: string }
  | { ask: string; trigger?: string; payload: Json }
  | { tell: string; trigger?: string; payload: Json }
)

interface Scenario {
  /** What the manifest is read as. */
  reads: Json
  settings?: Record<string, string>
  steps: Step[]
}

let engine: Engine
let root: string

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  engine = await loadEngine(new Uint8Array(await readFile(wasm)))
  root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-plugin-compat-'))
})

afterAll(() => rm(root, { recursive: true, force: true }))

/** The two ends of a port, carrying what JSON can. */
function ports(): [PortChannel<AgentToPluginHost>, PortChannel<PluginHostToAgent>] {
  const listeners: [((data: unknown) => void)?, ((data: unknown) => void)?] = []
  const end = (own: 0 | 1) => ({
    send: (message: unknown) => {
      const data: unknown = JSON.parse(JSON.stringify(message))
      queueMicrotask(() => listeners[1 - own]?.(data))
    },
    onMessage: (listener: (data: unknown) => void) => void (listeners[own] = listener),
    onClose: () => {},
    close: () => {},
  })
  return [end(0), end(1)]
}

/** Every host function by name, each recorded before it runs. */
function recorded(api: Readonly<Record<string, PluginApiCall>>, called: Set<string>) {
  return Object.fromEntries(
    Object.entries(api).map(([name, call]): [string, PluginApiCall] => [
      name,
      {
        permission: call.permission,
        run: (context, args) => {
          called.add(name)
          return call.run(context, args)
        },
      },
    ]),
  )
}

/** An app with one plugin installed from `folder`, as a user installs it from disk. */
async function install(folder: string, info: 'current' | 'legacy' | 'missing' = 'current') {
  const home = await mkdtemp(path.join(root, 'home-'))
  let saved = emptyPluginsFile()
  const plugins = new PluginsService({
    userDataPath: home,
    file: {
      load: async () => structuredClone(saved),
      save: (value) => void (saved = structuredClone(value)),
      flush: async () => {},
    },
    log: () => {},
    appVersion: KETTU_VERSION,
    settings: async () => ({ skills: [], servers: [] }),
    editSettings: async () => {},
    keepSkill: async () => {},
    workflows: { install: async () => 'workflow', remove: async () => {}, changed: () => {} },
    kettu: () => Promise.reject(new Error('not used')),
    listing: () => Promise.reject(new Error('not used')),
    changed: () => {},
  })
  await plugins.load()
  const plan = await plugins.inspect({ kind: 'local', path: folder }, true)
  expect(plan.blocked).toBeNull()
  const { id } = await plugins.install(plan.token)

  const called = new Set<string>()
  const logs: string[] = []
  const stored = new Map<string, unknown>()
  const session = { status: 'running', origin: 'user', archivedAt: null }
  const deps = {
    locale: () => 'en',
    colorMode: () => 'light',
    sessions: {
      list: () => [
        { id: 's1', ...session },
        { id: 's2', ...session },
      ],
      infos: { of: async (list: unknown[]) => list },
    },
    own: {
      setting: (pluginId: string, key: string) => plugins.settingValue(pluginId, key),
      secret: () => null,
      storage: {
        get: (_id: string, key: string) => stored.get(key) ?? null,
        set: (_id: string, key: string, value: unknown) => {
          stored.set(key, value)
          return null
        },
        delete: (_id: string, key: string) => {
          stored.delete(key)
          return null
        },
        keys: () => [...stored.keys()].sort(),
      },
      setStatus: () => {},
    },
    channels: { answer: () => {} },
    transport: async (request: { method: string; url: URL }) => ({
      status: 200,
      headers: {},
      body: JSON.stringify({ title: `${request.method} ${request.url.href}` }),
    }),
    customOrigins: (pluginId: string) => plugins.customOrigins(pluginId),
    customTransport: async () => ({ status: 200, headers: {}, body: '{}' }),
    ws: { open: () => ({ id: 'socket' }), send: () => null, close: () => null },
    bots: {
      list: () => ({ bots: [{ id: 'b1', handle: 'dev', name: 'Dev' }], defaultBotId: 'b1' }),
      inbound: async () => ({ accepted: true, action: 'routed' }),
      channelStatus: () => null,
      credentials: () => ({ token: 'test' }),
    },
  } as unknown as PluginApiDeps
  // Downloads go through a transport of their own; the sample only needs a handle back.
  const api: Record<string, PluginApiCall> = {
    ...createPluginApi(deps),
    'network.download': {
      permission: 'network',
      run: () => ({ status: 200, headers: {}, file: { handle: 'pf_1', size: 1 }, body: '' }),
    },
  }

  // Simulate hosts which ignored the extension when sideloading the same package.
  if (info === 'missing') delete api['yuyu.api.info']
  if (info === 'legacy') {
    api['yuyu.api.info'] = {
      permission: null,
      run: () => ({ api: 1, apiVersions: [1], calls: Object.keys(api), granted: [] }),
    }
  }

  const host = createPluginService({
    engine,
    readScript: (file) => readFile(file, 'utf8'),
    log: (_id, level, text) => logs.push(`${level} ${text}`),
  })
  const client: PluginHostClient = new PluginHostClient({
    want: (run) => {
      if (!run) return
      const [agentEnd, hostEnd] = ports()
      queueMicrotask(() => {
        host.connect(hostEnd)
        client.attach(agentEnd)
      })
    },
    functions: recorded(api, called),
    log: () => {},
  })
  const scripts = plugins.scripts()
  for (const { permissions, optionalPermissions, ...script } of scripts) {
    client.register(script, permissions, optionalPermissions)
  }
  const asks = { client, locale: () => 'en' as const, log: () => {} }
  return {
    plugins,
    plan,
    id,
    client,
    called,
    logs,
    triggers: scripts[0]?.activation ?? [],
    views: new PluginViews({
      ...asks,
      views: (pluginId) => plugins.views(pluginId),
      actions: (pluginId) => plugins.actions(pluginId),
      context: async () => null,
      subjects: { of: async () => null },
      images: new PageImages({
        packageDir: () => null,
        fetch: async () => null,
        permissions: () => [],
        customOrigins: () => [],
      }),
      page: async () => {
        throw new Error('No custom page in compat test')
      },
      refreshes: new ViewRefreshes({ open: () => false, send: () => {} }),
      note: () => {},
    }),
    refs: new PluginRefs({
      ...asks,
      source: (pluginId) => plugins.refSources().find((s) => s.pluginId === pluginId) ?? null,
    }),
    stop: () => host.stop(),
  }
}

type Installed = Awaited<ReturnType<typeof install>>

async function take(app: Installed, step: Step, heard: Set<string>): Promise<unknown> {
  const { id, client, views, refs } = app
  if ('view' in step) {
    heard.add('view.data')
    const result = await views.data(id, step.view, step.params ?? {})
    return result.ok ? result.view : result.error
  }
  if ('act' in step) {
    heard.add('view.action')
    const { view, ...input } = step.act
    return views.act(id, view, {}, input)
  }
  if ('run' in step) {
    heard.add('action.run')
    return views.run(id, step.run)
  }
  if ('tool' in step) {
    await client.activate(id, app.triggers[0]!)
    return client.call(id, step.tool, [step.args])
  }
  if ('mention' in step) {
    if (step.item !== undefined) {
      heard.add('mention.content')
      const result = await refs.content(id, step.mention, step.item)
      return result.ok ? result.content : result.error
    }
    heard.add('mention.search')
    const result = await refs.search(id, step.mention, step.query ?? '')
    return result.ok ? result.items : result.error
  }
  if ('link' in step) {
    heard.add('link.card')
    const result = await refs.card(id, step.link, step.url)
    return result.ok ? result.card : result.error
  }
  const event = 'ask' in step ? step.ask : step.tell
  heard.add(event)
  // An event of its own name, or of what the manifest declares, wakes the script; any other, such
  // as a socket's, only reaches one that already runs.
  const trigger = step.trigger ?? (app.triggers.includes(event) ? event : null)
  if (trigger !== null) await client.activate(id, trigger)
  if ('ask' in step) return client.hook(id, event, step.payload, 'call')
  await client.deliverEvent(id, event, step.payload)
  return undefined
}

const versions = (await readdir(COMPAT)).filter((name) => /^v\d/.test(name)).sort()
const samples = (
  await Promise.all(
    versions.map(async (version) =>
      (await readdir(path.join(COMPAT, version)))
        .filter((name) => name.endsWith('.json'))
        .map((name) => ({ version, name: name.slice(0, -'.json'.length) })),
    ),
  )
).flat()

describe('plugins written for past versions', () => {
  const called = new Set<string>()
  const heard = new Set<string>()

  it.each(samples)('runs $name of $version as it was', async ({ version, name }) => {
    const scenario = JSON.parse(
      await readFile(path.join(COMPAT, version, `${name}.json`), 'utf8'),
    ) as Scenario
    const app = await install(path.join(COMPAT, version, name))
    expect(app.plan.contents).toMatchObject(scenario.reads)
    for (const [key, value] of Object.entries(scenario.settings ?? {})) {
      await app.plugins.setSetting(app.id, key, value)
    }
    for (const [index, step] of scenario.steps.entries()) {
      const at = `step ${index + 1}, ${Object.values(step)[0] as string}`
      const given = await take(app, step, heard)
      if (step.error !== undefined) expect(JSON.stringify(given), at).toContain(step.error)
      else if (typeof step.gives === 'object' && step.gives !== null) {
        expect(given, at).toMatchObject(step.gives)
      } else expect(given, at).toEqual(step.gives)
    }
    // A listener told of an event fails into the log and nowhere else.
    expect(app.logs.filter((line) => line.startsWith('error'))).toEqual([])
    for (const call of app.called) called.add(call)
    // The plugin host answers these itself, so what the script names stands for what it called.
    const script = app.plan.contents.script?.entry
    const source = script ? await readFile(path.join(COMPAT, version, name, script), 'utf8') : ''
    for (const call of Object.keys(HOST_FUNCTIONS))
      if (source.includes(`'${call}'`)) called.add(call)
    app.stop()
  })

  it('makes every stable call and hears every stable event', async () => {
    const contract = JSON.parse(
      await readFile(path.resolve('packages/plugin-api/contract.json'), 'utf8'),
    ) as Record<'calls' | 'events', Record<string, { stability: string }>>
    const stable = (kind: 'calls' | 'events'): string[] =>
      Object.entries(contract[kind]).flatMap(([key, entry]) =>
        entry.stability === 'stable' ? [key] : [],
      )
    expect(stable('calls').filter((key) => !called.has(key))).toEqual([])
    expect(stable('events').filter((key) => !heard.has(key))).toEqual([])
  })
})

describe('a trial platform 2 package with an API 1 script', () => {
  it.each(['missing', 'legacy', 'current'] as const)(
    'checks %s host information before using any optional permission',
    async (info) => {
      const app = await install(path.join(COMPAT, 'trial', 'feature-check'), info)
      try {
        expect(app.plan.contents).toMatchObject({
          permissions: [],
          platform: {
            platform: 2,
            requires: ['yuyu.manifest@1'],
            optional: ['yuyu.media@1'],
            optionalPermissions: ['usage.read'],
          },
        })
        expect(await app.views.run(app.id, 'check')).toMatchObject({
          notice: info === 'current' ? 'No usage access' : 'Upgrade Yuyu Code',
        })
        expect(app.called.has('usage.limits.list')).toBe(false)
      } finally {
        app.stop()
      }
    },
  )
})

describe('plugins of the Marketplace', () => {
  it.skipIf(!MARKET)('install and load, each with everything it declares', async () => {
    const folder = path.join(MARKET!, 'plugins')
    const names: string[] = []
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const files = await readdir(path.join(folder, entry.name))
      if (files.includes('plugin.json')) names.push(entry.name)
    }
    expect(names.length).toBeGreaterThanOrEqual(15)
    for (const name of names) {
      const app = await install(path.join(folder, name))
      expect(app.plan.contents.warnings, name).toEqual([])
      for (const trigger of app.triggers) {
        await expect(app.client.activate(app.id, trigger), name).resolves.toBeUndefined()
      }
      for (const tool of app.plan.contents.tools) {
        expect(app.triggers, pluginToolName(name, tool.name)).toContain(toolTrigger(tool.name))
      }
      const wanted = app.plan.contents.script ? [{ id: app.id, state: 'active', crashes: 0 }] : []
      expect(app.client.status(), name).toMatchObject(wanted)
      expect(
        app.logs.filter((line) => line.startsWith('error')),
        name,
      ).toEqual([])
      app.stop()
    }
  })
})
