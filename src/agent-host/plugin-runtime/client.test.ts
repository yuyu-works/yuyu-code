import { EventEmitter } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import type WebSocket from 'ws'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LOG_LIMITS, redactLogText } from '@shared/log/process-log'
import { createRedactor, REDACTED } from '@shared/log/redact'
import {
  PLUGIN_LOG_BUFFER_LIMIT,
  PLUGIN_LOG_LINE_CHARS,
  PLUGIN_MESSAGE_LIMIT_CHARS,
  PLUGIN_PENDING_LIMIT,
  PluginCallError,
  PluginRequestError,
  type AgentToPluginHost,
  type PluginHostToAgent,
} from '@shared/plugin-host'
import { PLUGIN_EVENT_PERMISSIONS } from '@shared/plugin-events'
import { PLUGIN_JOB_EVENTS } from '@shared/plugin-jobs'
import { PLUGIN_PAGE_EVENTS } from '@shared/plugin-pages'
import { PLATFORM_PERMISSIONS, pluginCapabilities } from '@shared/plugin-platform'
import type { PluginClickContract } from '@shared/plugin-slot-content'
import type { PluginViewDecl } from '@shared/plugin-views'
import { PLUGIN_PERMISSIONS } from '@shared/plugins'
import { PLUGIN_SYNC_LIMITS, pluginSyncBackendId, syncBackendTrigger } from '@shared/plugin-sync'
import type { PortChannel } from '@shared/port-channel'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import { loadEngine, type Engine } from '../../plugin-host/engine'
import { HostError } from '../errors'
import { parseManifest } from '../plugins/manifest'
import { createPluginDomains, type PluginHostParts } from '../host/plugin-domains'
import { PluginInterface } from '../host/plugin-interface'
import { uiDomain } from './domains/ui'
import { ViewRefreshes } from './view-refreshes'
import { PluginViews } from './views'
import { readPackage, readPackageFolder } from '../plugins/package'
import { createPluginService, type PluginService } from '../../plugin-host/start'
import { SecretAnswer, type PluginApiCall } from './call'
import { PluginHostClient } from './client'
import { PluginFiles } from './files'
import { RANDOM_BYTES_MAX, createPluginApi, type PluginApiDeps } from './functions'
import { InstalledScripts } from './installed'
import {
  FETCH_REQUEST_BYTES,
  FETCH_RESPONSE_BYTES,
  createCustomHttpTransport,
  type HttpTransport,
} from './network'
import { PluginSessionInfos } from './session-info'
import { PluginStorage } from './storage'
import { PluginSyncBackendDispatcher } from './sync-backend'
import { PluginWebSockets } from './ws'
import { ALL_PLUGIN_EVENTS } from './yuyu-api'
import { tempFolder } from '../testing/temp'

let engine: Engine

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  engine = await loadEngine(new Uint8Array(await readFile(wasm)))
})

interface End<Out> extends PortChannel<Out> {
  raw(message: unknown): void
  sent: unknown[]
}

/** Two ends of a port that carries only what JSON can, as the real ones do. */
function pair(): [End<AgentToPluginHost>, End<PluginHostToAgent>] {
  const end = <Out>(): End<Out> & { peer: End<unknown> | null; deliver(data: unknown): void } => {
    let listener: ((data: unknown) => void) | null = null
    const queued: unknown[] = []
    const closers: (() => void)[] = []
    const sent: unknown[] = []
    let open = true
    const self = {
      peer: null as End<unknown> | null,
      deliver: (data: unknown) => (listener ? listener(data) : queued.push(data)),
      sent,
      raw: (message: unknown) => {
        if (!open) return
        sent.push(message)
        const copy: unknown = JSON.parse(JSON.stringify(message))
        const peer = self.peer as unknown as { deliver(data: unknown): void }
        queueMicrotask(() => peer.deliver(copy))
      },
      send: (message: Out) => self.raw(message),
      onMessage: (next: (data: unknown) => void) => {
        listener = next
        for (const data of queued.splice(0)) next(data)
      },
      onClose: (next: () => void) => closers.push(next),
      close: () => {
        if (!open) return
        open = false
        const peer = self.peer as unknown as { closed(): void }
        queueMicrotask(() => peer.closed())
      },
      closed: () => {
        open = false
        for (const closer of closers) closer()
      },
    }
    return self
  }
  const a = end<AgentToPluginHost>()
  const b = end<PluginHostToAgent>()
  a.peer = b
  b.peer = a
  return [a, b]
}

interface Setup {
  client: PluginHostClient
  wants: boolean[]
  logs: string[]
  /** What the agent host's end of the current port receives is also served; this is its end. */
  agentEnd(): End<AgentToPluginHost>
  /** Ends the plugin host's process, as a crash does, or as its hang in the script of `hungIn`. */
  crashHost(hungIn?: string): void
  add(
    id: string,
    source: string,
    activation?: string[],
    permissions?: string[],
    optional?: string[],
  ): void
}

function setup(
  functions: Record<string, PluginApiCall> = {},
  options?: {
    now?: () => number
    redact?: (pluginId: string, text: string) => string
    askPermission?: (id: string, permission: string) => Promise<boolean | null>
    pageOpen?: () => boolean
    limits?: { callMs?: number; answerMs?: number; memoryBytes?: number }
  },
): Setup {
  const scripts = new Map<string, string>()
  const wants: boolean[] = []
  const logs: string[] = []
  let service: PluginService | null = null
  let agent: End<AgentToPluginHost> | null = null
  const startHost = (hungIn?: string): void => {
    service = createPluginService({
      engine,
      ...(options?.now ? { now: options.now } : {}),
      readScript: async (path) => scripts.get(path)!,
      log: (pluginId, level, text) => logs.push(`${pluginId} ${level} ${text}`),
      limits: { callMs: 100, answerMs: 1000, ...options?.limits },
    })
    const [agentEnd, hostEnd] = pair()
    agent = agentEnd
    service.connect(hostEnd)
    client.attach(agentEnd, hungIn)
  }
  const client: PluginHostClient = new PluginHostClient({
    want: (run) => {
      wants.push(run)
      if (run) queueMicrotask(() => startHost())
      else service?.stop()
    },
    functions,
    askPermission: options?.askPermission,
    pageOpen: options?.pageOpen,
    ...(options?.redact ? { redact: options.redact } : {}),
    log: () => {},
    timings: { startMs: 1000, idleStopMs: 50, crashWindowMs: 200 },
  })
  return {
    client,
    wants,
    logs,
    agentEnd: () => agent!,
    crashHost: (hungIn) => {
      service?.stop()
      queueMicrotask(() => startHost(hungIn))
    },
    add: (id, source, activation = ['command:run'], permissions = [], optional = []) => {
      scripts.set(`/${id}.js`, source)
      client.register({ id, scriptPath: `/${id}.js`, activation }, permissions, optional)
    },
  }
}

async function code(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (error) {
    if (error instanceof PluginRequestError) return error.code
    throw error
  }
  return 'ok'
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('the plugin host over its port', () => {
  it('gates image access on an active script and never transfers a grant across reloads', async () => {
    const askPermission = vi.fn(async () => true)
    const { client, add } = setup({}, { askPermission })
    const permission = 'yuyu.files.pick'
    add('images', 'exports.ok = true', undefined, [], [permission])
    expect(await client.requestMediaAccess('images')).toBe(false)
    expect(askPermission).not.toHaveBeenCalled()
    await client.activate('images', 'command:run')
    expect(client.mediaGeneration('images')).toBeNull()
    expect(await client.requestMediaAccess('images')).toBe(true)
    expect(await client.requestMediaAccess('images')).toBe(true)
    expect(askPermission).toHaveBeenCalledTimes(1)
    const first = client.mediaGeneration('images')
    expect(first).toBeTypeOf('number')
    await client.unregister('images')
    expect(client.mediaGeneration('images')).toBeNull()
    add('images', 'exports.ok = true', undefined, [permission])
    await client.activate('images', 'command:run')
    expect(client.mediaGeneration('images')).toBeTypeOf('number')
    expect(client.mediaGeneration('images')).not.toBe(first)
    await client.unregister('images')
  })

  it('starts the process only for a declared trigger and lets it go when idle', async () => {
    const { client, wants, add } = setup()
    add('hello', `exports.greet = (name) => 'Hello, ' + name`)
    expect(await code(client.activate('hello', 'command:other'))).toBe('not_declared')
    expect(await code(client.activate('stranger', 'command:run'))).toBe('invalid')
    expect(await code(client.call('hello', 'greet', ['you']))).toBe('not_active')
    expect(wants).toEqual([])
    await client.activate('hello', 'command:run')
    expect(wants).toEqual([true])
    expect(await client.call('hello', 'greet', ['you'])).toBe('Hello, you')
    expect(client.status()).toEqual([{ id: 'hello', state: 'active', crashes: 0, reason: null }])
    await client.unregister('hello')
    await wait(120)
    expect(wants).toEqual([true, false])
    expect(client.status()).toEqual([])
  })

  it('round-trips calls and events and answers host functions from its own list only', async () => {
    const seen: unknown[] = []
    const { client, add } = setup({
      'sessions.count': {
        permission: null,
        run: ({ pluginId }, args) => {
          seen.push([pluginId, args])
          return 3
        },
      },
    })
    add(
      'counter',
      `let events = 0
       kettu.on('tick', (payload) => { events += payload.by })
       exports.events = () => events
       exports.count = () => kettu.call('sessions.count', 'open')
       exports.reach = (name) => kettu.call(name).then(() => 'answered', (error) => error.message)`,
    )
    await client.activate('counter', 'command:run')
    await client.deliverEvent('counter', 'tick', { by: 2 })
    await client.deliverEvent('counter', 'tick', { by: 3 })
    expect(await client.call('counter', 'events', [])).toBe(5)
    expect(await client.call('counter', 'count', [])).toBe(3)
    expect(seen).toEqual([['counter', ['open']]])
    for (const name of [
      'sessions.delete',
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect(await client.call('counter', 'reach', [name])).toBe(`No host function "${name}"`)
    }
  })

  it('gives a script the code of each call that fails', async () => {
    const fails = (error: unknown): PluginApiCall => ({
      permission: null,
      run: () => Promise.reject(error as Error),
    })
    const { client, add } = setup({
      'a.gone': fails(new PluginCallError('not_found', 'It is gone')),
      'a.host': fails(new HostError('host_offline', 'It is not connected')),
      'a.alias': fails(new HostError('forbidden', 'Only a window may')),
      'a.other': fails(new HostError('git_error', 'git says no')),
      'a.plain': fails(new Error('Something broke')),
      'a.foreign': fails(Object.assign(new Error('No such file'), { code: 'ENOENT' })),
      'a.granted': { permission: 'sessions.summary', run: () => 1 },
      'a.large': { permission: null, run: () => 'x'.repeat(PLUGIN_MESSAGE_LIMIT_CHARS) },
      'a.never': { permission: null, run: () => new Promise(() => {}) },
    })
    add(
      'codes',
      `const read = (error) => [error instanceof Error, error.code, error.message]
       exports.call = (name, ...args) => kettu.call(name, ...args).then(() => 'ok', read)
       exports.cycle = () => {
         const loop = {}
         loop.loop = loop
         return kettu.call('a.gone', loop).catch((error) => [error.name, error.code])
       }
       exports.list = () => {
         const { stringify } = JSON
         JSON.stringify = () => '5'
         const call = exports.call('a.gone')
         JSON.stringify = stringify
         return call
       }
       exports.huge = () => exports.call('a.gone', 'x'.repeat(${PLUGIN_MESSAGE_LIMIT_CHARS}))
       exports.flood = () => {
         for (let i = 0; i < ${PLUGIN_PENDING_LIMIT}; i++) kettu.call('a.never').catch(() => {})
         return exports.call('a.gone')
       }`,
    )
    await client.activate('codes', 'command:run')
    const failed = (name: string) => client.call('codes', 'call', [name]) as Promise<unknown[]>
    const code = async (name: string) => (await failed(name))[1]
    expect(await failed('a.gone')).toEqual([true, 'not_found', 'It is gone'])
    expect(await failed('a.host')).toEqual([true, 'host_offline', 'It is not connected'])
    expect(await failed('a.alias')).toEqual([true, 'unavailable', 'Only a window may'])
    expect(await failed('a.other')).toEqual([true, 'failed', 'git says no'])
    expect(await failed('a.plain')).toEqual([true, 'failed', 'Something broke'])
    expect(await failed('a.foreign')).toEqual([true, 'failed', 'No such file'])
    expect(await code('a.nothing')).toBe('unknown_function')
    expect(await code('a.granted')).toBe('permission_denied')
    expect(await code('a.large')).toBe('too_large')
    expect(await code('crypto.sha256')).toBe('invalid_params')
    expect(await client.call('codes', 'cycle', [])).toEqual(['TypeError', 'invalid_params'])
    expect(await client.call('codes', 'list', [])).toContain('invalid_params')
    expect(await client.call('codes', 'huge', [])).toContain('too_large')
    expect(await client.call('codes', 'flood', [])).toContain('busy')
  })

  it('refuses malformed requests', async () => {
    const { client, add, agentEnd } = setup()
    add('ok', `exports.ping = () => 1`)
    await client.activate('ok', 'command:run')
    const answers: PluginHostToAgent[] = []
    const end = agentEnd()
    end.onMessage((data) => answers.push(data as PluginHostToAgent))
    const bad = [
      {
        type: 'activate',
        requestId: 9001,
        plugin: { id: '../x', scriptPath: '/x.js', activation: ['a'] },
        trigger: 'a',
      },
      {
        type: 'activate',
        requestId: 9002,
        plugin: { id: 'x', scriptPath: 7, activation: ['a'] },
        trigger: 'a',
      },
      {
        type: 'activate',
        requestId: 9003,
        plugin: { id: 'x', scriptPath: '/x.js', activation: 'a' },
        trigger: 'a',
      },
      { type: 'call', requestId: 9004, pluginId: 'ok', name: 'ping', args: 'no' },
      { type: 'call', requestId: 9005, pluginId: {}, name: 'ping', args: [] },
      { type: 'event', requestId: 9006, pluginId: 'ok', name: 5 },
      { type: 'launch', requestId: 9007 },
      { type: 'deactivate', requestId: 9008, pluginId: 'ok', forget: 'yes' },
    ]
    for (const message of bad) end.raw(message)
    end.raw({ type: 'call', requestId: 'x', pluginId: 'ok', name: 'ping', args: [] })
    end.raw('call')
    await wait(20)
    expect(
      answers
        .filter((answer) => answer.type === 'answer')
        .map((answer) => 'error' in answer && answer.error.code),
    ).toEqual(bad.map(() => 'invalid'))
  })

  it('keeps a crashing plugin away from the others and disabled across a host restart', async () => {
    const { client, add, crashHost, logs } = setup()
    add('steady', `let calls = 0; exports.next = () => ++calls`)
    add('wild', `exports.spin = () => { for (;;) {} }`)
    await client.activate('steady', 'command:run')
    expect(await client.call('steady', 'next', [])).toBe(1)
    for (let crash = 0; crash < 3; crash++) {
      await client.activate('wild', 'command:run')
      expect(await code(client.call('wild', 'spin', []))).toBe('crashed')
    }
    expect(await client.call('steady', 'next', [])).toBe(2)
    expect(client.status()).toContainEqual({
      id: 'wild',
      state: 'disabled',
      crashes: 3,
      reason: 'deadline',
    })
    expect(await code(client.activate('wild', 'command:run'))).toBe('disabled')
    expect(logs.some((line) => line.startsWith('wild error') && line.includes('disabled'))).toBe(
      true,
    )

    crashHost()
    await wait(20)
    // The new process holds no script, and still refuses the disabled plugin.
    expect(await code(client.call('steady', 'next', []))).toBe('not_active')
    expect(client.status().map((plugin) => [plugin.id, plugin.state])).toEqual([
      ['wild', 'disabled'],
    ])
    client.register({ id: 'wild', scriptPath: '/wild.js', activation: ['command:run'] })
    expect(await code(client.activate('wild', 'command:run'))).toBe('disabled')
    await client.activate('steady', 'command:run')
    expect(await client.call('steady', 'next', [])).toBe(1)

    await client.enable('wild')
    await client.activate('wild', 'command:run')
    expect(client.status().find((plugin) => plugin.id === 'wild')?.state).toBe('active')
  })

  it('counts the hangs of a plugin across host restarts until it is enabled or turned off', async () => {
    const { client, add, crashHost } = setup()
    const register = (): void => add('wild', 'exports.ok = () => true')
    const hang = async (): Promise<unknown[]> => {
      crashHost('wild')
      // All that follows is in microtasks.
      await new Promise((resolve) => setImmediate(resolve))
      return client.status().map(({ id, state, reason }) => [id, state, reason])
    }
    register()
    await client.activate('wild', 'command:run')
    for (const restart of [() => client.enable('wild'), () => client.unregister('wild')]) {
      expect(await hang()).toEqual([['wild', 'idle', 'hang']])
      expect(await hang()).toEqual([['wild', 'idle', 'hang']])
      await restart()
      register()
    }
    expect(await hang()).toEqual([['wild', 'idle', 'hang']])
    expect(await hang()).toEqual([['wild', 'idle', 'hang']])
    expect(await hang()).toEqual([['wild', 'disabled', 'hang']])

    // It was turned off while the process hung in it.
    await client.unregister('wild')
    expect(await hang()).toEqual([])
  })

  it('replaces a plugin during its third hang before the restored status arrives', async () => {
    const { client, add, crashHost, agentEnd } = setup()
    add('wild', 'exports.version = () => 1')
    await client.activate('wild', 'command:run')
    for (let i = 0; i < 2; i++) {
      crashHost('wild')
      await new Promise((resolve) => setImmediate(resolve))
    }
    crashHost('wild')
    // The new port is attached but restore is still waiting in the other end's queue.
    await Promise.resolve()
    expect(agentEnd().sent).toContainEqual(
      expect.objectContaining({
        type: 'restore',
        hung: { id: 'wild', at: [expect.any(Number), expect.any(Number), expect.any(Number)] },
      }),
    )
    expect(client.status()).toEqual([])
    await client.unregister('wild')
    add('wild', 'exports.version = () => 2')
    await new Promise((resolve) => setImmediate(resolve))
    await client.activate('wild', 'command:run')
    expect(await client.call('wild', 'version', [])).toBe(2)
    client.stop()
  })

  it('does not restore an unregistered plugin when the port changes during forget', async () => {
    const client = new PluginHostClient({ want: () => {}, functions: {}, log: () => {} })
    client.register({ id: 'wild', scriptPath: '/wild.js', activation: ['command:run'] })
    const starting = client.start()
    const [agent, host] = pair()
    client.attach(agent)
    await starting
    host.raw({
      type: 'status',
      plugins: [{ id: 'wild', state: 'disabled', crashes: 3, reason: 'hang' }],
    })
    await Promise.resolve()
    expect(client.status()[0]?.state).toBe('disabled')
    const removing = client.unregister('wild')
    const [next] = pair()
    client.attach(next)
    await removing
    expect(next.sent).not.toContainEqual(expect.objectContaining({ type: 'restore' }))
    client.stop()
  })

  it('recovers a crash-disabled plugin after unregister/register while another plugin keeps plugin-host alive', async () => {
    const { client, add } = setup()
    add('steady', `let calls = 0; exports.next = () => ++calls`)
    add('wild', `exports.spin = () => { for (;;) {} }`)

    await client.activate('steady', 'command:run')
    expect(await client.call('steady', 'next', [])).toBe(1)

    for (let crash = 0; crash < 3; crash++) {
      await client.activate('wild', 'command:run')
      expect(await code(client.call('wild', 'spin', []))).toBe('crashed')
    }
    expect(client.status().find((plugin) => plugin.id === 'wild')?.state).toBe('disabled')

    // Disabling or reloading unregisters 'wild' (clearing client.statuses) while 'steady' keeps plugin-host alive.
    await client.unregister('wild')
    expect(client.status().find((plugin) => plugin.id === 'wild')).toBeUndefined()
    expect(await client.call('steady', 'next', [])).toBe(2)

    // Re-registering and enabling must clear the circuit breaker inside the still-running plugin-host.
    add('wild', `exports.ok = () => 'recovered'`)
    await client.enable('wild')
    await client.activate('wild', 'command:run')
    expect(await client.call('wild', 'ok', [])).toBe('recovered')
    expect(client.status().find((plugin) => plugin.id === 'wild')).toMatchObject({
      state: 'active',
      crashes: 0,
      reason: null,
    })
  })

  it('clears crash-disabled state on update, rollback, and reinstall, but not on same-version re-registration', async () => {
    const scriptsMap = new Map<string, string>([
      ['/steady.js', `let calls = 0; exports.next = () => ++calls`],
      ['/wild-bad.js', `exports.run = () => { for (;;) {} }`],
      ['/wild-v2.js', `exports.run = () => 'v2-ok'`],
      ['/wild-v1-rollback.js', `exports.run = () => 'v1-rollback-ok'`],
      ['/wild-v3.js', `exports.run = () => 'v3-reinstall-ok'`],
    ])
    const service = createPluginService({
      engine,
      readScript: async (scriptPath) => scriptsMap.get(scriptPath)!,
      log: () => {},
      limits: { callMs: 100, answerMs: 1000 },
    })
    const client = new PluginHostClient({
      want: () => {},
      functions: {},
      log: () => {},
      timings: { startMs: 1000, idleStopMs: 5000, crashWindowMs: 5000 },
    })
    const [agentEnd, hostEnd] = pair()
    service.connect(hostEnd)
    const starting = client.start()
    client.attach(agentEnd)
    await starting

    const installed = new InstalledScripts(client, (_id, error) => {
      throw error
    })
    const steady = {
      id: 'steady',
      scriptPath: '/steady.js',
      activation: ['command:run'],
      revision: 'steady-1',
      permissions: [],
    }
    const wildV1 = {
      id: 'wild',
      scriptPath: '/wild-bad.js',
      activation: ['command:run'],
      revision: 'rev-1',
      permissions: [],
    }
    await installed.sync([steady, wildV1])
    await client.activate('steady', 'command:run')

    const tripBreaker = async () => {
      for (let crash = 0; crash < 3; crash++) {
        await client.activate('wild', 'command:run')
        expect(await code(client.call('wild', 'run', []))).toBe('crashed')
      }
      expect(client.status().find((plugin) => plugin.id === 'wild')?.state).toBe('disabled')
    }

    await tripBreaker()

    // Re-syncing the same revision or directly re-registering the same version keeps it disabled.
    await installed.sync([steady, wildV1])
    expect(await code(client.activate('wild', 'command:run'))).toBe('disabled')
    client.register({ id: 'wild', scriptPath: '/wild-bad.js', activation: ['command:run'] })
    expect(await code(client.activate('wild', 'command:run'))).toBe('disabled')

    // Updating to a new revision clears the circuit breaker without manual enable().
    const wildV2 = {
      id: 'wild',
      scriptPath: '/wild-v2.js',
      activation: ['command:run'],
      revision: 'rev-2',
      permissions: [],
    }
    await installed.sync([steady, wildV2])
    await client.activate('wild', 'command:run')
    expect(await client.call('wild', 'run', [])).toBe('v2-ok')
    expect(client.status().find((plugin) => plugin.id === 'wild')).toMatchObject({
      state: 'active',
      crashes: 0,
      reason: null,
    })

    // Trip again on a bad v2.1, then roll back to rev-1: rollback clears the circuit breaker.
    await installed.sync([
      steady,
      {
        id: 'wild',
        scriptPath: '/wild-bad.js',
        activation: ['command:run'],
        revision: 'rev-2.1',
        permissions: [],
      },
    ])
    await tripBreaker()
    await installed.sync([
      steady,
      {
        id: 'wild',
        scriptPath: '/wild-v1-rollback.js',
        activation: ['command:run'],
        revision: 'rev-1',
        permissions: [],
      },
    ])
    await client.activate('wild', 'command:run')
    expect(await client.call('wild', 'run', [])).toBe('v1-rollback-ok')

    // Trip again, then uninstall: plugin-host must drop the entry so status updates stay clean,
    // and reinstalling later activates without manual enable().
    await installed.sync([
      steady,
      {
        id: 'wild',
        scriptPath: '/wild-bad.js',
        activation: ['command:run'],
        revision: 'rev-2.2',
        permissions: [],
      },
    ])
    await tripBreaker()
    await installed.sync([steady])
    expect(client.status().find((plugin) => plugin.id === 'wild')).toBeUndefined()
    expect(await client.call('steady', 'next', [])).toBe(1)

    await installed.sync([
      steady,
      {
        id: 'wild',
        scriptPath: '/wild-v3.js',
        activation: ['command:run'],
        revision: 'rev-3',
        permissions: [],
      },
    ])
    await client.activate('wild', 'command:run')
    expect(await client.call('wild', 'run', [])).toBe('v3-reinstall-ok')

    service.stop()
    client.stop()
  })

  it('fails what waits when it stops', async () => {
    const { client, add, wants } = setup()
    add('slow', `exports.never = () => new Promise(() => {})`)
    await client.activate('slow', 'command:run')
    const waiting = code(client.call('slow', 'never', []))
    client.stop()
    expect(await waiting).toBe('unavailable')
    expect(wants).toEqual([true, false])
    expect(await code(client.start())).toBe('unavailable')
  })

  it('closes plugin WebSockets and clears held files when the plugin host disconnects or drops a plugin', async () => {
    class FakeSocket extends EventEmitter {
      readyState = 1
      terminated = 0
      terminate(): void {
        this.terminated++
        this.readyState = 3
      }
      close(): void {
        this.terminate()
      }
    }
    const created: FakeSocket[] = []
    const sockets = new PluginWebSockets({
      deliver: () => {},
      createSocket: () => {
        const ws = new FakeSocket()
        created.push(ws)
        return ws as unknown as WebSocket
      },
    })
    const files = new PluginFiles()
    const client = new PluginHostClient({
      want: () => {},
      functions: {},
      log: () => {},
      onStatus: (statuses, dropped) => {
        const active = new Set<string>()
        for (const st of statuses) {
          if (st.state === 'active') active.add(st.id)
          else {
            sockets.closeAll(st.id)
            files.clear(st.id)
          }
        }
        for (const id of dropped) {
          if (active.has(id)) continue
          sockets.closeAll(id)
          files.clear(id)
        }
      },
      timings: { startMs: 1000, idleStopMs: 10_000, crashWindowMs: 10_000 },
    })

    const attachFakePort = () => {
      let onMsg: (data: unknown) => void = () => {}
      let onClose: () => void = () => {}
      const port: PortChannel<AgentToPluginHost> = {
        send: () => {},
        onMessage: (cb) => {
          onMsg = cb
        },
        onClose: (cb) => {
          onClose = cb
        },
        close: () => {},
      }
      const starting = client.start()
      client.attach(port)
      return { starting, emit: (data: unknown) => onMsg(data), disconnect: () => onClose() }
    }

    client.register({ id: 'example', scriptPath: '/example.js', activation: ['command:run'] })
    const first = attachFakePort()
    await first.starting
    first.emit({
      type: 'status',
      plugins: [{ id: 'example', state: 'active', crashes: 0, reason: null }],
    })
    const ws1 = sockets.open('example', ['network:example.com'], { url: 'wss://example.com' })
    const file1 = files.put('example', new Uint8Array([1, 2, 3]))
    expect(created).toHaveLength(1)
    expect(created[0]!.terminated).toBe(0)
    expect(files.has('example', file1.handle)).toBe(true)

    // Plugin-host process disconnects while agent host stays alive.
    first.disconnect()
    expect(client.status()).toEqual([])
    expect(created[0]!.terminated).toBe(1)
    expect(files.has('example', file1.handle)).toBe(false)
    expect(() => sockets.send('example', { id: ws1.id, data: 'hi' })).toThrow(
      'Unknown WebSocket id',
    )

    // Reconnecting and opening one replacement socket leaves only the replacement open.
    const second = attachFakePort()
    await second.starting
    second.emit({
      type: 'status',
      plugins: [{ id: 'example', state: 'active', crashes: 0, reason: null }],
    })
    const ws2 = sockets.open('example', ['network:example.com'], { url: 'wss://example.com' })
    expect(created).toHaveLength(2)
    expect(created[1]!.terminated).toBe(0)

    // Vanishing from a status update also closes sockets owned by the dropped plugin.
    second.emit({ type: 'status', plugins: [] })
    expect(created[1]!.terminated).toBe(1)
    expect(() => sockets.send('example', { id: ws2.id, data: 'hi' })).toThrow(
      'Unknown WebSocket id',
    )

    client.stop()
    sockets.dispose()
    files.dispose()
  })

  it('cancels pending activation when disabled or updated while awaiting plugin-host start', async () => {
    const runCase = async (kind: 'disable' | 'update') => {
      const readPaths: string[] = []
      const scriptsMap = new Map<string, string>([
        ['/v1.js', `exports.version = () => 'v1'`],
        ['/v2.js', `exports.version = () => 'v2'`],
      ])
      let wakeWant: () => void = () => {}
      const wanted = new Promise<void>((resolve) => {
        wakeWant = resolve
      })
      const client = new PluginHostClient({
        want: (run) => {
          if (run) wakeWant()
        },
        functions: {},
        log: () => {},
        timings: { startMs: 1000, idleStopMs: 5000, crashWindowMs: 5000 },
      })
      const installed = new InstalledScripts(client, (_id, error) => {
        throw error
      })
      await installed.sync([
        {
          id: 'demo',
          scriptPath: '/v1.js',
          activation: ['session.started'],
          revision: 'rev-1',
          permissions: [],
        },
      ])

      const pendingActivate = client.activate('demo', 'session.started')
      await wanted

      if (kind === 'disable') {
        await installed.sync([])
      } else {
        await installed.sync([
          {
            id: 'demo',
            scriptPath: '/v2.js',
            activation: ['session.started'],
            revision: 'rev-2',
            permissions: [],
          },
        ])
      }

      const service = createPluginService({
        engine,
        readScript: async (scriptPath) => {
          readPaths.push(scriptPath)
          return scriptsMap.get(scriptPath)!
        },
        log: () => {},
        limits: { callMs: 100, answerMs: 1000 },
      })
      const [agentEnd, hostEnd] = pair()
      service.connect(hostEnd)
      client.attach(agentEnd)

      const errCode = await code(pendingActivate)
      expect(errCode).toBe(kind === 'disable' ? 'invalid' : 'not_active')
      expect(readPaths).toEqual([])
      expect(client.status()).toEqual([])

      if (kind === 'disable') {
        expect(await code(client.activate('demo', 'session.started'))).toBe('invalid')
        expect(readPaths).toEqual([])
      } else {
        await client.activate('demo', 'session.started')
        expect(readPaths).toEqual(['/v2.js'])
        expect(await client.call('demo', 'version', [])).toBe('v2')
      }

      service.stop()
      client.stop()
    }

    await runCase('disable')
    await runCase('update')
  })

  it('aborts an in-flight activation on an attached port when unregistered or updated mid-load', async () => {
    const readPaths: string[] = []
    let releaseV1: () => void = () => {}
    const v1Gate = new Promise<void>((resolve) => {
      releaseV1 = resolve
    })
    let v1Started: () => void = () => {}
    const v1Reading = new Promise<void>((resolve) => {
      v1Started = resolve
    })

    const service = createPluginService({
      engine,
      readScript: async (scriptPath) => {
        readPaths.push(scriptPath)
        if (scriptPath === '/v1.js') {
          v1Started()
          await v1Gate
          return `exports.version = () => 'v1'`
        }
        return `exports.version = () => 'v2'`
      },
      log: () => {},
      limits: { callMs: 100, answerMs: 1000 },
    })
    const client = new PluginHostClient({
      want: () => {},
      functions: {},
      log: () => {},
      timings: { startMs: 1000, idleStopMs: 5000, crashWindowMs: 5000 },
    })
    const [agentEnd, hostEnd] = pair()
    service.connect(hostEnd)
    const starting = client.start()
    client.attach(agentEnd)
    await starting

    const installed = new InstalledScripts(client, (_id, error) => {
      throw error
    })
    await installed.sync([
      {
        id: 'demo',
        scriptPath: '/v1.js',
        activation: ['session.started'],
        revision: 'rev-1',
        permissions: [],
      },
    ])

    // Start v1 activation; it suspends inside readScript before status becomes active.
    const v1Activate = client.activate('demo', 'session.started')
    await v1Reading
    expect(client.status()).toEqual([])

    // Update to v2 while v1 is still loading on the plugin host.
    await installed.sync([
      {
        id: 'demo',
        scriptPath: '/v2.js',
        activation: ['session.started'],
        revision: 'rev-2',
        permissions: [],
      },
    ])

    // Activate v2 immediately while v1's readScript is still unresolved, then release v1.
    const v2Activate = client.activate('demo', 'session.started')
    await v2Activate
    releaseV1()

    expect(await code(v1Activate)).toBe('not_active')
    expect(readPaths).toEqual(['/v1.js', '/v2.js'])
    expect(await client.call('demo', 'version', [])).toBe('v2')

    service.stop()
    client.stop()
  })
})

/** A script that passes a call on and reports what became of it. */
const RELAY = `exports.call = (name, ...args) =>
  kettu.call(name, ...args).then((value) => ({ ok: value }), (error) => ({ error: error.message }))`

function apiDeps() {
  const sessions = {
    list: vi.fn(() => []),
    turns: vi.fn(async () => ({ turns: [], total: 0 })),
    get: vi.fn(() => null),
    infos: new PluginSessionInfos({
      refs: {
        of: async (folders) => folders.map(() => ({ projectKey: null, projectName: null })),
      },
      mode: () => null,
    }),
    projectFolders: vi.fn(async () => []),
    startedBy: vi.fn(() => []),
    agents: vi.fn(() => []),
    defaultAgent: vi.fn(() => null),
    project: vi.fn(),
    start: vi.fn(async () => 'new'),
    send: vi.fn(async () => ({ delivered: 'sent' as const })),
    fork: vi.fn(async () => 'fork'),
    limits: () => ({ atOnce: null, perDay: null }),
    widestMode: () => 'default' as const,
    now: () => 0,
  }
  const transport = vi.fn<HttpTransport>(async () => ({
    status: 200,
    headers: {},
    body: 'fine',
  }))
  const deps: PluginApiDeps = {
    locale: () => 'zh-CN',
    colorMode: () => null,
    sessions: sessions as unknown as PluginApiDeps['sessions'],
    own: {
      setting: vi.fn(() => 'on'),
      secret: vi.fn(() => null),
      storage: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), keys: vi.fn() },
      setStatus: vi.fn(),
    },
    channels: { answer: vi.fn() },
    transport,
  }
  return { deps, sessions, transport }
}

describe('platform profile access from QuickJS', () => {
  const permission = 'yuyu.profiles.use'
  const list = 'yuyu.profiles.list'
  const manage = 'yuyu.profiles.manage'
  const read = 'yuyu.settings.secret'
  const template = 'images'
  const proxy = `exports.ask = (name, ...args) =>
    kettu.call(name, ...args).catch(error => ({ error: error.code }))`
  const platform = parseManifest(
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name: 'sample',
      extensions: {
        'sh.kettu': { format: 1, script: './sh.kettu/main.js', api: 1 },
        'com.anzhiyu.yuyucode': {
          app: '*',
          platform: 2,
          requires: ['yuyu.profiles@1'],
          permissions: [permission],
          settings: [
            { key: 'token', type: 'secret', title: 'Token', sync: false },
            { key: 'hidden', type: 'secret', title: 'Hidden', access: 'inject', sync: false },
          ],
          profiles: [
            {
              id: template,
              kind: 'endpoint',
              auth: 'bearer',
              secretKey: 'hidden',
              operations: [
                {
                  id: 'create',
                  method: 'POST',
                  path: 'images',
                  body: 'json',
                  parameters: { model: { from: 'profile.model' } },
                  result: { kind: 'binary' },
                },
              ],
            },
          ],
        },
      },
    }),
    '0.1.83',
    true,
  ).platform!

  async function script(permissions = [permission], desktop = true) {
    const { deps } = apiDeps()
    const request = vi.fn<NonNullable<PluginApiDeps['profiles']>['request']>(async () => null)
    deps.profiles = {
      available: () => desktop,
      platform: (id) => (id === 'sample' ? platform : undefined),
      request,
    }
    const { client, add } = setup(createPluginApi(deps))
    add('sample', proxy, undefined, permissions)
    await client.activate('sample', 'command:run')
    const ask = (...args: unknown[]) => client.call('sample', 'ask', args)
    return { ask, request, add }
  }

  it('reports busy when the protected editor is already open', async () => {
    const { ask, request } = await script()
    request.mockResolvedValue({ busy: true })
    expect(await ask(manage, { template, action: 'add' })).toEqual({ error: 'busy' })
  })

  it('refuses both profile calls before reaching the host without a grant', async () => {
    const { ask, request } = await script([])
    expect(await ask(list, {})).toEqual({ error: 'permission_denied' })
    expect(await ask(manage, { template, action: 'add' })).toEqual({ error: 'permission_denied' })
    expect(request).not.toHaveBeenCalled()
  })

  it('never forwards a target, injected value or foreign owner supplied by the script', async () => {
    const { ask, request } = await script()
    const add = { template, action: 'add' }
    for (const args of [
      [manage, { ...add, secret: 'hidden' }],
      [manage, { ...add, url: 'https://example.com' }],
      [manage, { ...add, id: 'second' }],
      [manage, add, { secret: 'hidden' }],
      [manage, { template, action: 'delete' }],
      [manage, { template, action: 'save' }],
      [list, { template, pluginId: 'other' }],
      [read, { key: 'token', pluginId: 'other' }],
    ])
      expect(await ask(...args)).toEqual({ error: 'invalid_params' })
    expect(await ask(list, { template: 'other' })).toEqual({ error: 'permission_denied' })
    expect(request).not.toHaveBeenCalled()
  })

  it('passes through only public columns and a pending handle', async () => {
    const { ask, request } = await script()
    const row = {
      id: 'one',
      label: 'Images',
      kind: 'endpoint',
      model: 'test',
      enabled: true,
      isDefault: false,
      revision: 1,
      secretState: 'set',
    }
    const extra = { url: 'https://example.com', secret: 'hidden' }
    request.mockResolvedValueOnce([{ ...row, ...extra }])
    expect(await ask(list, { template })).toEqual([row])
    expect(request).toHaveBeenCalledWith('sample', { type: 'list', template })
    request.mockResolvedValueOnce({ pending: 'pending', ...extra })
    const edit = { template, id: row.id, action: 'edit' }
    expect(await ask(manage, edit)).toEqual({ pending: 'pending' })
    expect(request).toHaveBeenCalledWith('sample', { type: 'manage', ...edit })
    request.mockResolvedValueOnce([{ ...row, model: extra }])
    expect(await ask(list, {})).toEqual({ error: 'unavailable' })
    request.mockResolvedValueOnce(Array(33).fill(row))
    expect(await ask(list, {})).toEqual({ error: 'too_large' })
  })

  it('limits the zero-permission reader to static readable keys and 8192 bytes', async () => {
    const { ask, request } = await script([])
    for (const key of ['hidden', 'other']) {
      expect(await ask(read, { key })).toEqual({ error: 'permission_denied' })
    }
    expect(request).not.toHaveBeenCalled()
    const key = 'token'
    const value = '\u00e9'.repeat(4096)
    request.mockResolvedValueOnce(value)
    expect(await ask(read, { key })).toEqual(value)
    expect(request).toHaveBeenCalledWith('sample', { type: 'secret', key })
    request.mockResolvedValueOnce(value + 'x')
    expect(await ask(read, { key })).toEqual({ error: 'too_large' })
    request.mockRejectedValueOnce(new Error('synthetic decryption failure'))
    expect(await ask(read, { key })).toEqual({ error: 'unavailable' })
  })

  it('masks a secret in the logs once the script has it', async () => {
    const { ask, request } = await script([])
    const value = 'fixture-value-12345'
    request.mockResolvedValueOnce(value)
    expect(redactLogText(value)).toBe(value)
    expect(await ask(read, { key: 'token' })).toBe(value)
    expect(redactLogText(value)).toBe(REDACTED)
  })

  it('rejects late secret replies after script replacement', async () => {
    const { ask, request, add } = await script()
    request.mockImplementationOnce(async () => {
      add('sample', proxy)
      return 'synthetic'
    })
    expect(await ask(read, { key: 'token' })).toEqual({ error: 'unavailable' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(await ask(read, { key: 'token' })).toEqual({ error: 'unavailable' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('does not offer access on a host without protected storage', async () => {
    const desktop = await script()
    expect(await desktop.ask('yuyu.api.info')).toMatchObject({
      capabilities: expect.arrayContaining(['yuyu.profiles@1']),
    })
    const { ask } = await script([permission], false)
    expect(await ask('yuyu.api.info')).toMatchObject({ capabilities: pluginCapabilities(false) })
    expect(await ask(list, {})).toEqual({ error: 'unavailable' })
    expect(await ask(read, { key: 'token' })).toEqual({ error: 'unavailable' })
  })
})

describe('the plugin API', () => {
  it('answers a call only to a plugin that has its permission, naming the one it lacks', async () => {
    const { deps, sessions, transport } = apiDeps()
    const api = createPluginApi(deps)
    const { client, add } = setup(api)
    add('bare', RELAY)
    await client.activate('bare', 'command:run')
    let gated = 0
    for (const [name, call] of Object.entries(api)) {
      if (call.permission === null) continue
      gated++
      // A call that takes any of several names them all.
      const needs =
        call.permission === 'network'
          ? '"network:<domain>"'
          : [call.permission]
              .flat()
              .map((permission) => `"${permission}"`)
              .join(' or ')
      expect(
        await client.call('bare', 'call', [name, 'https://api.example.com/', {}]),
        name,
      ).toEqual({ error: expect.stringContaining(needs) })
    }
    expect(gated).toBeGreaterThan(0)
    expect(transport).not.toHaveBeenCalled()
    for (const fn of Object.values(sessions)) {
      if (vi.isMockFunction(fn)) expect(fn).not.toHaveBeenCalled()
    }
  })

  it('asks on first use only, reports actual grants, and drops them on replacement', async () => {
    const askPermission = vi.fn(
      async (_id: string, permission: string) => permission === 'usage.read',
    )
    const { deps } = apiDeps()
    const api = createPluginApi(deps)
    const read = vi.fn(() => 'ready')
    const { client, add } = setup(
      { ...api, 'usage.limits.list': { permission: 'usage.read', run: read } },
      { askPermission },
    )
    const load = async () => {
      add('optional', RELAY, undefined, ['tools'], ['usage.read', 'sessions.content'])
      await client.activate('optional', 'command:run')
    }
    await load()
    const call = (name: string) => client.call('optional', 'call', [name])
    expect(await call('yuyu.api.info')).toMatchObject({ ok: { granted: ['tools'] } })
    expect(askPermission).not.toHaveBeenCalled()
    expect(await call('usage.limits.list')).toEqual({ ok: 'ready' })
    expect(await call('usage.limits.list')).toEqual({ ok: 'ready' })
    expect(read).toHaveBeenCalledTimes(2)
    expect(askPermission).toHaveBeenCalledTimes(1)
    expect(await call('sessions.read')).toHaveProperty('error')
    expect(askPermission).toHaveBeenLastCalledWith('optional', 'sessions.content')
    expect(await call('yuyu.api.info')).toMatchObject({ ok: { granted: ['tools', 'usage.read'] } })
    await client.unregister('optional')
    await load()
    expect(await call('yuyu.api.info')).toMatchObject({ ok: { granted: ['tools'] } })
  })

  it('refuses outside a press on a page what only one may do, before asking for anything', async () => {
    const answer = Promise.withResolvers<boolean>()
    const askPermission = vi.fn(async () => true).mockReturnValueOnce(answer.promise)
    const run = vi.fn(() => 'chosen')
    let open = true
    const { client, add } = setup(
      { pick: { permission: 'yuyu.files.pick', requiresPageAction: true, run } },
      { askPermission, pageOpen: () => open },
    )
    const script = `
      const pick = () => kettu.call('pick').catch((error) => error.code)
      kettu.on('yuyu.page.data', pick)
      kettu.on('yuyu.page.action', pick)
    `
    add('photo', script, undefined, [], ['yuyu.files.pick'])
    add('bare', script)
    await client.activate('photo', 'command:run')
    await client.activate('bare', 'command:run')
    const denied = { answers: ['permission_denied'], errors: [] }
    const during = <T>(
      kind: 'pageAction' | 'tool',
      act: (id: string) => Promise<T>,
      pluginId = 'photo',
    ) =>
      client.runWithInvocation(
        { kind, pluginId, submissionKey: 'press', portId: 'window', deviceId: null },
        act,
      )
    const press = (id?: string) => client.hookReply('photo', 'yuyu.page.action', {}, 'action', id)

    expect(await client.hookReply('photo', 'yuyu.page.data', {}, 'call')).toEqual(denied)
    expect(await press()).toEqual(denied)
    expect(await press('inv_made_up')).toEqual(denied)
    expect(await during('tool', press)).toEqual(denied)
    // The action of another plugin's page is none of this one's.
    expect(await during('pageAction', press, 'bare')).toEqual(denied)
    const undeclared = (id: string) =>
      client.hookReply('bare', 'yuyu.page.action', {}, 'action', id)
    expect(await during('pageAction', undeclared, 'bare')).toEqual(denied)
    // Nor may an action go on to ask once its page has closed.
    open = false
    expect(await during('pageAction', press)).toEqual(denied)
    open = true
    expect(askPermission).not.toHaveBeenCalled()

    // The user allows it once the action is over: too late for a picker to come up.
    const { late } = await during('pageAction', async (id) => {
      const late = press(id)
      await vi.waitFor(() => expect(askPermission).toHaveBeenCalledTimes(1))
      return { late }
    })
    answer.resolve(true)
    expect(await late).toEqual(denied)
    expect(run).not.toHaveBeenCalled()

    expect(await during('pageAction', press)).toEqual({ answers: ['chosen'], errors: [] })
    expect(await press()).toEqual(denied)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('asks once for what the user refuses, until they next use the plugin', async () => {
    let answer: boolean | null = false
    const askPermission = vi.fn(async () => answer)
    const { client, add } = setup(
      {
        'usage.limits.list': { permission: 'usage.read', run: () => 'ready' },
        'sessions.read': { permission: 'sessions.content', run: () => 'ready' },
      },
      { askPermission },
    )
    const load = async () => {
      add(
        'asker',
        `
          const ask = (name = 'usage.limits.list') =>
            kettu.call(name).then(() => 'ready', (error) => error.code)
          const later = () => new Promise((resolve) => setTimeout(() => ask().then(resolve), 0))
          const three = async () => [await ask(), await ask(), await later()].join()
          for (const event of ['yuyu.page.action', 'view.action', 'action.run']) kettu.on(event, three)
          kettu.on('yuyu.page.data', () => ask())
          kettu.on('mention.search', () => ask('sessions.read'))
          exports.tool = three
        `,
        undefined,
        [],
        ['usage.read', 'sessions.content'],
      )
      await client.activate('asker', 'command:run')
    }
    await load()
    const no = 'permission_denied'
    const all = (code: string) => [[code, code, code].join()]
    // A press or an agent's call of a tool may ask, once: not again there, in a timer or after it.
    for (const event of ['yuyu.page.action', 'view.action', 'action.run']) {
      askPermission.mockClear()
      expect(await client.hook('asker', event, {}, 'call')).toEqual(all(no))
      expect(await client.hook('asker', 'yuyu.page.data', {}, 'call')).toEqual([no])
      expect(askPermission.mock.calls).toEqual([['asker', 'usage.read']])
    }
    askPermission.mockClear()
    expect(await client.call('asker', 'tool', [])).toBe(all(no)[0])
    expect(askPermission).toHaveBeenCalledTimes(1)
    // Another permission is another question, and so is the same one of a script loaded again.
    expect(await client.hook('asker', 'mention.search', {}, 'call')).toEqual([no])
    expect(askPermission).toHaveBeenLastCalledWith('asker', 'sessions.content')
    await client.unregister('asker')
    await load()
    askPermission.mockClear()
    expect(await client.hook('asker', 'yuyu.page.data', {}, 'call')).toEqual([no])
    expect(askPermission).toHaveBeenCalledTimes(1)
    // No answer is no refusal, and the next press may still get a yes.
    answer = null
    expect(await client.hook('asker', 'yuyu.page.action', {}, 'call')).toEqual(all(no))
    expect(askPermission).toHaveBeenCalledTimes(4)
    answer = true
    expect(await client.hook('asker', 'yuyu.page.data', {}, 'call')).toEqual(['ready'])
  })

  it('asks for the matching optional domain even when another domain is granted', async () => {
    const askPermission = vi.fn(async () => false)
    const { deps, transport } = apiDeps()
    const { client, add } = setup(createPluginApi(deps), { askPermission })
    add('web', RELAY, undefined, ['network:public.example.org'], ['network:assets.example.org'])
    await client.activate('web', 'command:run')
    for (const host of ['unlisted.example.org', 'assets.example.org']) {
      expect(
        await client.call('web', 'call', ['network.fetch', `https://${host}/`]),
      ).toHaveProperty('error')
    }
    expect(askPermission).toHaveBeenCalledTimes(1)
    expect(askPermission).toHaveBeenCalledWith('web', 'network:assets.example.org')
    expect(transport).not.toHaveBeenCalled()
  })

  it('opens each permission to its own calls and no others', async () => {
    const { deps } = apiDeps()
    const api = createPluginApi(deps)
    const { client, add } = setup(api)
    const network = ['network.custom', 'network:*']
    const permissions = [...PLUGIN_PERMISSIONS, ...PLATFORM_PERMISSIONS]
    for (const [index, permission] of permissions.entries()) {
      const id = `only-${index}`
      add(id, RELAY, ['command:run'], [permission])
      await client.activate(id, 'command:run')
      for (const [name, call] of Object.entries(api)) {
        if (call.permission === null) continue
        if ([call.permission].flat().includes(permission)) continue
        if (network.includes(permission) && call.permission === 'network') continue
        const answer = (await client.call(id, 'call', [name, {}])) as {
          error?: string
        }
        expect(answer.error, `${permission} for ${name}`).toContain(
          call.requiresPageAction ? 'answers only an action' : 'needs the permission',
        )
      }
    }
    // Every call asks for a permission a plugin can declare.
    for (const call of Object.values(api)) {
      if (call.permission === null || call.permission === 'network') continue
      for (const permission of [call.permission].flat()) {
        expect(permissions).toContain(permission)
      }
    }
  })

  it('answers the calls that need no permission', async () => {
    const { client, add } = setup(createPluginApi(apiDeps().deps))
    add('bare', RELAY)
    await client.activate('bare', 'command:run')
    expect(await client.call('bare', 'call', ['api.version'])).toEqual({ ok: 1 })
    expect(await client.call('bare', 'call', ['app.locale'])).toEqual({ ok: 'zh-CN' })
    expect(await client.call('bare', 'call', ['app.colorMode'])).toEqual({ ok: null })
  })

  it('gives each plugin its own settings, secrets and storage, with no permission, and no other plugin’s', async () => {
    const dir = await tempFolder('kettu-plugin-own-')
    await mkdir(path.join(dir, 'one'))
    await mkdir(path.join(dir, 'two'))
    const { deps } = apiDeps()
    deps.own = {
      setting: (pluginId, key) => {
        if (key !== 'mode') throw new Error(`${pluginId} declares no setting ${key}`)
        return pluginId === 'one' ? 'deep' : 'fast'
      },
      secret: (pluginId, key) => (pluginId === 'one' && key === 'token' ? 'tok-1' : null),
      storage: new PluginStorage(
        (id) => path.join(dir, id),
        () => {},
      ),
      setStatus: () => {},
    }
    const { client, add } = setup(createPluginApi(deps))
    add('one', RELAY)
    add('two', RELAY)
    await client.activate('one', 'command:run')
    await client.activate('two', 'command:run')
    const call = (id: string, ...args: unknown[]) => client.call(id, 'call', args)
    expect(await call('one', 'settings.get', 'mode')).toEqual({ ok: 'deep' })
    expect(await call('two', 'settings.get', 'mode')).toEqual({ ok: 'fast' })
    expect(await call('one', 'settings.get', 'other')).toEqual({
      error: 'one declares no setting other',
    })
    expect(await call('one', 'settings.secret', 'token')).toEqual({ ok: 'tok-1' })
    expect(await call('two', 'settings.secret', 'token')).toEqual({ ok: null })
    expect(await call('one', 'storage.set', 'seen', { n: 3 })).toEqual({ ok: null })
    expect(await call('one', 'storage.get', 'seen')).toEqual({ ok: { n: 3 } })
    expect(await call('two', 'storage.get', 'seen')).toEqual({ ok: null })
    expect(await call('one', 'storage.keys')).toEqual({ ok: ['seen'] })
    expect(await call('one', 'storage.delete', 'seen')).toEqual({ ok: null })
    expect(await call('one', 'storage.keys')).toEqual({ ok: [] })
    expect(await call('one', 'storage.get', 7)).toEqual({
      error: expect.stringContaining('storage key'),
    })
  })

  describe('masks a secret in both hosts while a script holds it', () => {
    const first = 'first-value-12345'
    const second = 'second-value-6789'

    async function holder() {
      const values: Record<string, string | null> = { token: first, other: 'other-value-12345' }
      const { deps } = apiDeps()
      deps.own.secret = (_pluginId, key) => values[key] ?? null
      const host = setup(createPluginApi(deps))
      const load = async (): Promise<void> => {
        host.add('holder', `${RELAY}; exports.hang = () => { while (true) {} }`)
        await host.client.activate('holder', 'command:run')
      }
      await load()
      return {
        ...host,
        values,
        load,
        read: (key = 'token') => host.client.call('holder', 'call', ['settings.secret', key]),
        /** What the plugin host was told to mask, from its last message about it. */
        told: () =>
          host
            .agentEnd()
            .sent.map((message) => message as AgentToPluginHost)
            .filter((message) => message.type === 'log-secrets')
            .at(-1)?.values,
      }
    }

    it('from before the script gets it', async () => {
      const { client, read, agentEnd } = await holder()
      expect(redactLogText(first)).toBe(first)
      expect(await read()).toEqual({ ok: first })
      const types = agentEnd().sent.map((message) => (message as AgentToPluginHost).type)
      expect(types.slice(-2)).toEqual(['log-secrets', 'function-result'])
      expect(agentEnd().sent.at(-2)).toEqual({
        type: 'log-secrets',
        pluginId: 'holder',
        values: [first],
      })
      expect([...client.heldSecrets()]).toEqual([first])
      expect(redactLogText(`using ${first}`)).toBe(`using ${REDACTED}`)
      client.recordLog('holder', 'info', `using ${first}`)
      expect(client.logs('holder').at(-1)?.text).toBe(`using ${REDACTED}`)
      client.stop()
    })

    it('until it reads the value that replaced it', async () => {
      const { client, read, told, values, agentEnd } = await holder()
      await read()
      await read('other')
      expect(told()).toEqual([first, values.other])
      values.token = second
      await read()
      expect(told()).toEqual([second, values.other])
      expect([...client.heldSecrets()]).toEqual([second, values.other])
      values.token = null
      await read()
      expect(told()).toEqual([values.other])
      const { length } = agentEnd().sent
      await read()
      expect(agentEnd().sent.slice(length)).not.toContainEqual(
        expect.objectContaining({ type: 'log-secrets' }),
      )
      client.stop()
    })

    it.each(['turned off', 'stopped by a limit', 'gone with its process'])(
      'until the script is %s',
      async (how) => {
        const { client, read, told, load, agentEnd, crashHost } = await holder()
        await read()
        const before = agentEnd()
        if (how === 'turned off') await client.unregister('holder')
        else if (how === 'stopped by a limit') {
          expect(await code(client.call('holder', 'hang', []))).toBe('crashed')
        } else {
          crashHost()
          await vi.waitFor(() => expect(agentEnd()).not.toBe(before))
        }
        expect([...client.heldSecrets()]).toEqual([])
        expect(redactLogText(first)).toBe(first)
        if (agentEnd() === before) expect(told()).toEqual([])
        await load()
        await read()
        expect(told()).toEqual([first])
        client.stop()
        expect(redactLogText(first)).toBe(first)
      },
    )

    it('also while it still loads, and no longer once that failed', async () => {
      const { deps } = apiDeps()
      deps.own.secret = () => first
      const functions = createPluginApi(deps)
      const client = new PluginHostClient({ want: () => {}, functions, log: () => {} })
      const [agentEnd, hostEnd] = pair()
      client.register({ id: 'holder', scriptPath: '/holder.js', activation: ['command:run'] })
      const loading = client.activate('holder', 'command:run')
      client.attach(agentEnd)
      const asked = await vi.waitFor(() => {
        const messages = agentEnd.sent as AgentToPluginHost[]
        const message = messages.find(({ type }) => type === 'activate')
        return (message as Extract<AgentToPluginHost, { type: 'activate' }>).requestId
      })
      hostEnd.raw({
        type: 'function-call',
        callId: 1,
        pluginId: 'holder',
        name: 'settings.secret',
        args: ['token'],
      })
      await vi.waitFor(() => expect([...client.heldSecrets()]).toEqual([first]))
      const other = { id: 'other', state: 'idle', crashes: 0, reason: null }
      hostEnd.raw({ type: 'status', plugins: [other] })
      await vi.waitFor(() => expect(client.status()).toEqual([other]))
      expect([...client.heldSecrets()]).toEqual([first])
      const error = { code: 'failed', message: 'It failed' }
      hostEnd.raw({ type: 'answer', requestId: asked, error })
      expect(await code(loading)).toBe('failed')
      expect([...client.heldSecrets()]).toEqual([])
      expect(agentEnd.sent.at(-1)).toEqual({ type: 'log-secrets', pluginId: 'holder', values: [] })
      client.stop()
    })

    it.each(['turned off', 'replaced', 'stopped by a limit', 'lost with its process'])(
      'and gives none to a script that was %s while it asked',
      async (how) => {
        let answer = (): void => {}
        const asked = new Promise<void>((resolve) => (answer = resolve))
        const run = vi.fn(async () => {
          await asked
          return new SecretAnswer('late', first, [first])
        })
        const { client, add, agentEnd, crashHost } = setup({ late: { permission: null, run } })
        const source = `${RELAY}; exports.hang = () => { while (true) {} }`
        add('late', source)
        await client.activate('late', 'command:run')
        const call = client.call('late', 'call', ['late']).catch(() => {})
        await vi.waitFor(() => expect(run).toHaveBeenCalled())
        if (how === 'stopped by a limit') {
          expect(await code(client.call('late', 'hang', []))).toBe('crashed')
        } else if (how === 'lost with its process') {
          const before = agentEnd()
          crashHost()
          await vi.waitFor(() => expect(agentEnd()).not.toBe(before))
          await client.activate('late', 'command:run')
        } else {
          await client.unregister('late')
          if (how === 'replaced') {
            add('late', source)
            await client.activate('late', 'command:run')
          }
        }
        answer()
        await call
        await wait(5)
        expect([...client.heldSecrets()]).toEqual([])
        expect(JSON.stringify(agentEnd().sent)).not.toContain(first)
        client.stop()
      },
    )

    it('but not a value too short to tell from other text', async () => {
      const { client, read, told, values } = await holder()
      values.token = 'on'
      values.other = '          '
      expect(await read()).toEqual({ ok: 'on' })
      await read('other')
      expect(told()).toBeUndefined()
      expect([...client.heldSecrets()]).toEqual([])
      client.stop()
    })

    it('and the account’s token like the plugin’s own', async () => {
      const { deps } = apiDeps()
      deps.connector = {
        session: async () => ({
          signedIn: true,
          connectorUrl: 'https://connector.example.com',
          hostId: 'host-one',
          accessToken: first,
        }),
      }
      const { client, add } = setup(createPluginApi(deps))
      add('linked', RELAY, undefined, ['kettu.connector'])
      await client.activate('linked', 'command:run')
      expect(await client.call('linked', 'call', ['connector.session'])).toMatchObject({
        ok: { accessToken: first, hostId: 'host-one' },
      })
      expect([...client.heldSecrets()]).toEqual([first])
      client.stop()
    })
  })

  it('sets the plugin’s own status line without a permission, and says why one is refused', async () => {
    const { deps } = apiDeps()
    const lines: [string, unknown][] = []
    deps.own.setStatus = (pluginId, value) => {
      if (typeof value === 'string' && value.length > 120) throw new Error('Too long')
      lines.push([pluginId, value])
    }
    const { client, add } = setup(createPluginApi(deps))
    add('bare', RELAY)
    await client.activate('bare', 'command:run')
    const status = (...args: unknown[]) => client.call('bare', 'call', ['status.set', ...args])
    expect(await status('Sends to #release')).toEqual({ ok: null })
    expect(await status()).toEqual({ ok: null })
    expect(await status('x'.repeat(121))).toEqual({ error: 'Too long' })
    expect(lines).toEqual([
      ['bare', 'Sends to #release'],
      ['bare', null],
    ])
  })

  it('gives random bytes as hex without a permission, up to its cap, and refuses any other length', async () => {
    const { client, add } = setup(createPluginApi(apiDeps().deps))
    add('bare', RELAY)
    await client.activate('bare', 'command:run')
    const bytes = (length: unknown) => client.call('bare', 'call', ['random.bytes', length])
    const first = (await bytes(16)) as { ok: string }
    const second = (await bytes(16)) as { ok: string }
    expect(first.ok).toMatch(/^[0-9a-f]{32}$/)
    expect(second.ok).not.toBe(first.ok)
    expect(((await bytes(RANDOM_BYTES_MAX)) as { ok: string }).ok).toHaveLength(
      RANDOM_BYTES_MAX * 2,
    )
    for (const bad of [0, RANDOM_BYTES_MAX + 1, 1.5, -1, '8', null]) {
      expect(await bytes(bad), String(bad)).toEqual({
        error: expect.stringContaining('whole number of 1 to'),
      })
    }
  })

  it('has no call that runs commands, reads files or reaches credentials, whatever is granted', async () => {
    const { deps } = apiDeps()
    const api = createPluginApi(deps)
    const { client, add } = setup(api)
    add('all', RELAY, ['command:run'], [...PLUGIN_PERMISSIONS, 'network:example.com'])
    await client.activate('all', 'command:run')
    for (const name of [
      'shell.run',
      'process.exec',
      'child_process.spawn',
      'fs.readFile',
      'fs.writeFile',
      'projects.readFile',
      'files.read',
      'system.permissions',
      'camera.capture',
      'credentials.get',
      'agent.credentials',
      'github.token',
      'plugins.data',
      'plugins.list',
      'window.eval',
      'sessions.delete',
      'constructor',
      '__proto__',
    ]) {
      expect(await client.call('all', 'call', [name]), name).toEqual({
        error: `No host function "${name}"`,
      })
    }
  })

  it('tells a script what the app has and what the plugin holds', async () => {
    const { deps } = apiDeps()
    const api = createPluginApi({
      ...deps,
      info: { appVersion: () => '0.2.2', api: (id) => (id === 'asks' ? 1 : null) },
    })
    const { client, add } = setup(api)
    add('asks', `exports.info = () => kettu.call('yuyu.api.info')`, undefined, ['tools'])
    await client.activate('asks', 'command:run')
    expect(await client.call('asks', 'info', [])).toEqual({
      app: 'yuyu-code',
      appVersion: '0.2.2',
      kettuVersion: KETTU_VERSION,
      api: 1,
      apiVersions: [1],
      platforms: [1, 2],
      capabilities: ['yuyu.manifest@1', 'yuyu.pages@1'],
      limits: expect.objectContaining({ pages: 8, sidebar: 1 }),
      calls: Object.keys(api).sort(),
      events: ALL_PLUGIN_EVENTS,
      granted: ['tools'],
    })
  })

  it('only adds calls within a version', () => {
    // The calls version 1 shipped with; one that goes missing or no longer takes its permission
    // breaks plugins.
    const shipped: Record<string, string | null> = {
      'api.version': null,
      'app.locale': null,
      'app.colorMode': null,
      'settings.get': null,
      'settings.secret': null,
      'storage.get': null,
      'storage.set': null,
      'storage.delete': null,
      'storage.keys': null,
      'random.bytes': null,
      'network.fetch': 'network',
      'sessions.list': 'sessions.summary',
      'sessions.read': 'sessions.content',
      'sessions.start': 'sessions.start',
      'sessions.send': 'sessions.start',
    }
    const api = createPluginApi(apiDeps().deps)
    for (const [name, permission] of Object.entries(shipped)) {
      expect([api[name]?.permission].flat(), name).toContain(permission)
    }
    expect(api['crypto.sha256']?.permission).toBeNull()
    expect(api['crypto.hmacSha256']?.permission).toBeNull()
    expect(api['encoding.base64Encode']?.permission).toBeNull()
    expect(api['encoding.base64Decode']?.permission).toBeNull()
  })
})

describe('the sample plugin and the published types', () => {
  const folder = path.resolve('packages/plugin-api')

  it('is a package Kettu installs, asking for what its script uses', async () => {
    const pkg = readPackage(await readPackageFolder(path.join(folder, 'sample')), '0.0.0')
    expect(pkg.contents.permissions).toEqual([
      'sessions.summary',
      'prompt.attach',
      'requests.check',
      'system.notify',
      'network:hooks.example.com',
    ])
    expect(pkg.contents.events).toEqual([
      'session.beforeSend',
      'session.permissionRequested',
      'session.needsUser',
    ])
    expect(pkg.contents.slots).toMatchObject([
      { slot: 'sidebar.page', id: 'digest', view: 'digest', icon: { viewBox: '0 0 24 24' } },
      { slot: 'message.action', id: 'count-words', icon: 'chart' },
      { slot: 'artifact.action', id: 'post-artifact' },
      { slot: 'browser.action', id: 'post-page' },
      { slot: 'composer.action', id: 'insert-digest' },
      { slot: 'statusbar.item', id: 'waiting', view: 'states' },
      { slot: 'search.source', id: 'find-state' },
      { slot: 'export.format', id: 'outline', when: { of: ['conversation'] } },
      { slot: 'notice.kind', id: 'post-failed' },
    ])
    expect(pkg.contents.warnings).toEqual([])
    expect(pkg.contents.mentions).toMatchObject([{ id: 'states' }])
    expect(pkg.contents.links).toMatchObject([
      { id: 'state', patterns: ['https://hooks.example.com/digest/{state}'] },
    ])
    expect(pkg.manifest.kettu).toMatchObject({ api: 1, script: 'sh.kettu/main.js' })
  })

  it('runs through the engine and reaches only what its manifest names', async () => {
    const source = await readFile(path.join(folder, 'sample/sh.kettu/main.js'), 'utf8')
    const { deps, sessions, transport } = apiDeps()
    sessions.list.mockReturnValue([
      { id: 'a', status: 'running', origin: 'user', archivedAt: null },
      { id: 'b', status: 'running', origin: 'user', archivedAt: null },
      { id: 'c', status: 'ready', origin: 'user', archivedAt: null },
    ] as never)
    const changed = vi.fn()
    const parts = {
      plugins: { views: () => [{ id: 'digest' }] },
      pluginViews: { refreshes: { changed } },
    }
    const domains = uiDomain(() => parts as never).calls
    const { client, add } = setup(createPluginApi({ ...deps, domains }))
    add('sample', source, ['command:run'], ['sessions.summary', 'network:hooks.example.com'])
    await client.activate('sample', 'command:run')
    expect(await client.call('sample', 'digest', [])).toEqual({ running: 2, ready: 1 })
    expect(await client.call('sample', 'post', [])).toBe(200)
    expect(transport).toHaveBeenCalledTimes(1)
    const sent = transport.mock.calls[0]![0]
    expect(sent.url.href).toBe('https://hooks.example.com/digest')
    expect(sent).toMatchObject({ method: 'POST', body: '{"running":2,"ready":1}' })
    expect(changed).toHaveBeenCalledWith('sample', 'digest', undefined)

    add('narrow', source, ['command:run'], ['sessions.summary'])
    await client.activate('narrow', 'command:run')
    await expect(client.call('narrow', 'post', [])).rejects.toMatchObject({
      message: expect.stringContaining('needs the permission "network:<domain>"'),
    })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('attaches its digest to a message and denies a recursive delete, through the hooks', async () => {
    const source = await readFile(path.join(folder, 'sample/sh.kettu/main.js'), 'utf8')
    const { deps, sessions } = apiDeps()
    sessions.list.mockReturnValue([
      { id: 'a', status: 'running', origin: 'user', archivedAt: null },
    ] as never)
    const { client, add } = setup(createPluginApi(deps))
    add(
      'sample',
      source,
      ['session.beforeSend', 'session.permissionRequested'],
      ['sessions.summary'],
    )
    await client.activate('sample', 'session.beforeSend')
    expect(await client.hook('sample', 'session.beforeSend', { sessionId: 'a' })).toEqual([
      { attach: [{ title: 'Working sessions', text: '{"running":1}' }] },
    ])
    const request = (command: string) => ({ sessionId: 'a', request: { command } })
    expect(
      await client.hook('sample', 'session.permissionRequested', request('rm -rf build')),
    ).toEqual([{ deny: 'A recursive delete is not allowed here.' }])
    expect(await client.hook('sample', 'session.permissionRequested', request('ls'))).toEqual([
      null,
    ])
  })

  it('lists its sessions’ states for an @, and what one adds and shows as a link, through the hooks', async () => {
    const source = await readFile(path.join(folder, 'sample/sh.kettu/main.js'), 'utf8')
    const { deps, sessions } = apiDeps()
    sessions.list.mockReturnValue([
      { id: 'a', status: 'running', origin: 'user', archivedAt: null },
      { id: 'b', status: 'ready', origin: 'user', archivedAt: null },
    ] as never)
    const { client, add } = setup(createPluginApi(deps))
    add('sample', source, ['mention:states', 'link:state'], ['sessions.summary'])
    await client.activate('sample', 'mention:states')
    expect(
      await client.hook('sample', 'mention.search', {
        source: 'states',
        query: 'ru',
        locale: 'en',
      }),
    ).toEqual([{ items: [{ id: 'running', title: 'running', subtitle: 'sessions', end: '1' }] }])
    expect(
      await client.hook('sample', 'mention.content', {
        source: 'states',
        item: 'ready',
        locale: 'en',
      }),
    ).toEqual([{ title: 'Sessions that are ready', text: '1 sessions are ready now.' }])
    await client.activate('sample', 'link:state')
    expect(
      await client.hook('sample', 'link.card', {
        link: 'state',
        url: 'https://hooks.example.com/digest/running',
        match: { state: 'running' },
        locale: 'en',
      }),
    ).toEqual([
      {
        template: 'summary',
        label: 'running',
        end: 'now',
        title: 'Sessions that are running',
        badges: [{ text: '1', tone: 'info' }],
        fields: [{ label: 'Count', value: '1', mono: true }],
      },
    ])
  })

  /** The sample as a window reaches it, with more of a script after its own. */
  const shown = async (more: string, permissions: string[] = []) => {
    const pkg = readPackage(await readPackageFolder(path.join(folder, 'sample')), '0.0.0')
    const own = await readFile(path.join(folder, 'sample/sh.kettu/main.js'), 'utf8')
    const sent: { ports: readonly string[]; event: unknown }[] = []
    const broadcast = vi.fn()
    const session = { id: 's1', title: 'Plan', projectPath: '/work', status: 'ready' }
    const parts = {
      hub: {
        isUserPort: (id: string) => id === 'window',
        has: () => true,
        interactivePorts: () => ['window', 'phone'],
        send: (ports: readonly string[], event: unknown) => sent.push({ ports, event }),
        broadcast,
      },
      plugins: {
        titleOf: () => 'Digest',
        slots: () => pkg.contents.slots,
        views: () => pkg.contents.views,
        permissionsOf: () => [],
      },
      platform: 'darwin',
      projects: {
        list: () => [{ path: '/work', name: 'Work', missing: false, archivedAt: null }],
        find: (folder: string) => (folder === '/work' ? { path: '/work' } : undefined),
      },
      projectRefs: {
        of: async (folders: readonly string[]) =>
          folders.map((folder) =>
            folder === '/work'
              ? { projectKey: 'repo:work', projectName: 'Work' }
              : { projectKey: null, projectName: null },
          ),
      },
      workflows: {
        list: async () => [
          {
            id: 'bugfix',
            name: 'Bugfix',
            workflow: { steps: [] },
            problems: [],
            approval: 'approved',
            enabled: true,
          },
        ],
      },
      artifacts: { get: async () => null },
      sessions: { pluginSessions: { get: (id: string) => (id === 's1' ? session : null) } },
      settings: { locale: 'en', workflow: { enabled: true } },
      log: () => {},
    } as unknown as PluginHostParts
    const hold: { ui?: PluginInterface } = {}
    const { deps, sessions } = apiDeps()
    const domains = createPluginDomains(() => ({ ...parts, ...hold.ui!.shown }))
    const { client, add } = setup(createPluginApi({ ...deps, domains: domains.calls }))
    const ui = new PluginInterface(
      () => parts,
      new PluginViews({
        client,
        views: () => pkg.contents.views,
        actions: () => [],
        locale: () => 'en',
        log: () => {},
        note: () => {},
        context: async () => null,
        subjects: { of: async () => null },
        images: {} as never,
        page: async () => '',
        refreshes: {} as never,
      }),
    )
    hold.ui = ui
    const wakes = pkg.contents.slots!.map(({ id }) => `slot:${id}`)
    add('sample', `${own}\n${more}`, wakes, permissions)
    return { ui, client, sessions, sent, broadcast }
  }

  it('answers a click on its entry with only what was clicked, and may then take the user on', async () => {
    const { ui, client, sent, broadcast } = await shown(`
      const told = []
      exports.told = () => told
      exports.jump = () => kettu.call('ui.focusSession', 's1').then(() => 'went', (e) => e.message)
      kettu.on('slot.run', async (asked) => {
        told.push(asked)
        await kettu.call('ui.setBadge', 'digest', told.length)
        if (asked.text === 'go') await kettu.call('ui.focusSession', 's1')
        if (asked.text === 'compose') {
          await kettu.call('ui.compose', {
            project: 'repo:work',
            workflowId: 'bugfix',
            text: 'From click',
          })
        }
      })`)
    const click = (text: string, port = 'window') =>
      ui.run(
        {
          pluginId: 'sample',
          entryId: 'count-words',
          subject: { kind: 'text', text },
          sessionId: 's1',
        },
        port,
      )

    expect(await click('three plain words')).toEqual({ ok: true, notice: '3 words' })
    expect(await client.call('sample', 'told', [])).toEqual([
      { slot: 'message.action', id: 'count-words', locale: 'en', text: 'three plain words' },
    ])
    expect(broadcast).toHaveBeenCalledWith({
      type: 'plugins.badges',
      badges: { sample: { digest: 1 } },
    })
    expect(sent).toEqual([])

    await click('go')
    expect(sent).toEqual([
      {
        ports: ['window'],
        event: {
          type: 'plugins.ui',
          pluginId: 'sample',
          title: 'Digest',
          request: { kind: 'session', sessionId: 's1' },
        },
      },
    ])
    // That click is used up, and one a program sent never counts.
    expect(await client.call('sample', 'jump', [])).toContain('answer to a user')
    await click('one', 'program')
    expect(await client.call('sample', 'jump', [])).toContain('answer to a user')
    await click('one')
    expect(await client.call('sample', 'jump', [])).toBe('went')
    expect(sent).toHaveLength(2)

    await click('compose')
    expect(sent.at(-1)).toEqual({
      ports: ['window'],
      event: {
        type: 'plugins.ui',
        pluginId: 'sample',
        title: 'Digest',
        request: {
          kind: 'compose',
          projectPath: '/work',
          workflowId: 'bugfix',
          text: 'From click',
          focus: true,
        },
      },
    })
  })

  it('shows the line it set, lists its results and makes a file of a long text, part by part', async () => {
    const { ui, client, sessions, broadcast } = await shown(
      `exports.count = () => kettu.call('sessions.list', {}).then(({ sessions }) =>
        kettu.call('ui.setItem', 'waiting', { text: 'Now', value: String(sessions.length) }))`,
      ['sessions.summary'],
    )
    const waiting = { status: 'awaiting_permission', origin: 'user', archivedAt: null }
    sessions.list.mockReturnValue([{ id: 'a', ...waiting }] as never)
    const ask = <M extends keyof PluginClickContract>(
      method: M,
      params: PluginClickContract[M]['params'],
    ) => ui.handlers[method](params as never, { portId: 'window' } as never)
    const line = { pluginId: 'sample', entryId: 'waiting' }
    expect(await ask('plugins.slotItems', line)).toEqual({
      ok: true,
      items: [{ text: 'Waiting', value: '1', tone: 'warning' }],
    })
    sessions.list.mockReturnValue(['a', 'b'].map((id) => ({ id, ...waiting })) as never)
    await client.call('sample', 'count', [])
    const items = [{ text: 'Now', value: '2' }]
    expect(await ask('plugins.slotItems', line)).toEqual({ ok: true, items })
    await vi.waitFor(() =>
      expect(broadcast).toHaveBeenLastCalledWith({
        type: 'plugins.items',
        ...line,
        sessionId: null,
        shows: { items },
      }),
    )

    const found = { pluginId: 'sample', entryId: 'find-state', query: 'await' }
    expect(await ask('plugins.slotSearch', found)).toMatchObject({
      ok: true,
      rows: [{ id: 'awaiting_permission', subtitle: '2 sessions', open: { view: 'state' } }],
    })
    const text = `# One\n${`${'words '.repeat(20)}\n`.repeat(4_000)}## Two\n`
    const made = await ask('plugins.slotExport', {
      pluginId: 'sample',
      entryId: 'outline',
      of: 'conversation',
      title: 'Plan',
      text,
    })
    expect(made).toEqual({
      ok: true,
      name: 'Plan.md',
      content: [{ text: '# One\n' }, { text: '## Two\n' }],
    })
  })

  it('gives a page of blocks and has it read again once it changed, through the hooks', async () => {
    const source = await readFile(path.join(folder, 'sample/sh.kettu/main.js'), 'utf8')
    const manifest = JSON.parse(
      await readFile(path.join(folder, 'sample/plugin.json'), 'utf8'),
    ) as {
      extensions: { 'sh.kettu': { views: PluginViewDecl[] } }
    }
    const decls = manifest.extensions['sh.kettu'].views
    const { deps, sessions } = apiDeps()
    sessions.list.mockReturnValue([
      { id: 'a', status: 'running', origin: 'user', archivedAt: null },
    ] as never)
    const send = vi.fn()
    const refreshes = new ViewRefreshes({ open: () => true, send })
    const parts = { plugins: { views: () => decls }, pluginViews: { refreshes } }
    const domains = uiDomain(() => parts as never).calls
    const { client, add } = setup(createPluginApi({ ...deps, domains }))
    add('sample', source, ['view:digest'], ['sessions.summary', 'network:hooks.example.com'])
    const note = vi.fn()
    const views = new PluginViews({
      client,
      views: () => decls,
      actions: () => [],
      locale: () => 'en',
      log: () => {},
      note,
      context: async () => null,
      subjects: { of: async () => null },
      images: { fill: async () => {} } as never,
      page: async () => '',
      refreshes,
    })
    const window = { portId: 'window', drawsPages: true, drawsFrames: true }
    const read = () => views.data('sample', 'digest', {}, {}, window)
    expect(await read()).toMatchObject({
      ok: true,
      view: {
        kind: 'page',
        blocks: [
          { type: 'stats', items: [{ value: 1 }, { value: 'Never' }] },
          { type: 'table', rows: [{ id: 'running', cells: { state: 'running', count: 1 } }] },
          { type: 'buttons' },
        ],
      },
    })
    expect(note).not.toHaveBeenCalled()

    expect(await views.act('sample', 'digest', {}, { action: 'post' })).toEqual({
      ok: true,
      notice: 'Posted, the webhook answered 200',
    })
    expect(send).toHaveBeenCalledWith(['window'], {
      type: 'plugins.viewChanged',
      pluginId: 'sample',
      views: [{ view: 'digest' }],
    })
    expect(JSON.stringify(await read())).toContain('"label":"Last posted","value":17')
    refreshes.dispose()
  })

  it('lists the calls and events the host answers, no more and no fewer', async () => {
    const types = await readFile(path.join(folder, 'index.d.ts'), 'utf8')
    const names = (block: string): string[] => {
      const body = types.split(`export interface ${block} {`)[1]!.split('\n}\n')[0]!
      return [...body.matchAll(/^ {2}'([A-Za-z0-9.]+)': /gm)].map((match) => match[1]!)
    }
    const domains = createPluginDomains(() => {
      throw new Error('No call runs here')
    }).calls
    const api = createPluginApi({ ...apiDeps().deps, domains })
    expect(names('KettuCalls').sort()).toEqual(Object.keys(api).sort())
    expect(names('KettuEvents').sort()).toEqual(
      [
        ...Object.keys(PLUGIN_EVENT_PERMISSIONS),
        ...PLUGIN_PAGE_EVENTS,
        ...PLUGIN_JOB_EVENTS,
      ].sort(),
    )
  })
})

describe('plugin runtime log ring buffer and secret redaction', () => {
  it('limits forwarded log lines per plugin and resumes after a minute', async () => {
    let now = 1000
    const received: string[] = []
    const { client, add, logs } = setup(
      {},
      {
        now: () => now,
        redact: (id, text) => {
          received.push(id)
          return text
        },
        limits: { callMs: 2_000 },
      },
    )
    const source = 'exports.run = n => { for (let i = 0; i < n; i++) console.log(i) }'
    add('first', source)
    add('second', source)
    await client.activate('first', 'command:run')
    await client.activate('second', 'command:run')
    // The host's Loaded line also uses one slot.
    await client.call('first', 'run', [LOG_LIMITS.linesPerMinute])
    await client.call('second', 'run', [1])
    expect(logs.filter((line) => line.startsWith('first '))).toHaveLength(
      LOG_LIMITS.linesPerMinute + 1,
    )
    expect(received.filter((id) => id === 'first')).toHaveLength(LOG_LIMITS.linesPerMinute)
    expect(received.filter((id) => id === 'second')).toHaveLength(2)
    now += 60_000
    await client.call('first', 'run', [1])
    expect(received.at(-1)).toBe('first')
  })

  it('caps buffered logs at 200 entries per plugin in chronological order and supports clearLogs', async () => {
    const { client, add } = setup({}, { limits: { callMs: 2_000 } })
    add(
      'noisy',
      `exports.spam = () => {
        for (let i = 1; i <= 240; i++) console.log('line-' + i)
        console.debug('dbg-final')
        console.warn('warn-final')
        console.error('err-final')
        return 'ok'
      }`,
    )
    await client.activate('noisy', 'command:run')
    expect(await client.call('noisy', 'spam', [])).toBe('ok')
    await wait(20)

    const entries = client.logs('noisy')
    expect(entries).toHaveLength(PLUGIN_LOG_BUFFER_LIMIT)
    expect(entries[0]!.text).toBe('line-44')
    expect(entries.at(-3)).toMatchObject({ level: 'debug', text: 'dbg-final', source: 'plugin' })
    expect(entries.at(-2)).toMatchObject({ level: 'warn', text: 'warn-final', source: 'plugin' })
    expect(entries.at(-1)).toMatchObject({ level: 'error', text: 'err-final', source: 'plugin' })

    // Another plugin's buffer is completely isolated.
    expect(client.logs('other')).toEqual([])

    client.clearLogs('noisy')
    expect(client.logs('noisy')).toEqual([])
  })

  it('redacts plugin secrets, bearer tokens, API keys, and URL passwords before buffering', async () => {
    const pluginSecret = 's3-super-secret-key-987654'
    const redactor = createRedactor({
      home: '/Users/alice',
      platform: 'darwin',
      secrets: () => [pluginSecret],
    })
    const { client, add } = setup({}, { redact: (_id, text) => redactor(text) })
    add(
      'leaky',
      `exports.emit = () => {
        console.info('key=' + '${pluginSecret}')
        console.warn('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig12345678')
        console.error('https://bob:topsecretpass@s3.example.com/bucket api_key=sk-ant-api03-abcdef1234567890 /Users/alice/work')
        return 'done'
      }`,
    )
    await client.activate('leaky', 'command:run')
    expect(await client.call('leaky', 'emit', [])).toBe('done')
    await wait(20)

    const joined = client
      .logs('leaky')
      .map((entry) => entry.text)
      .join('\n')
    expect(joined).not.toContain(pluginSecret)
    expect(joined).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(joined).not.toContain('topsecretpass')
    expect(joined).not.toContain('sk-ant-api03-abcdef1234567890')
    expect(joined).not.toContain('/Users/alice')
    expect(joined).toContain(REDACTED)
    expect(joined).toContain('~/work')
  })

  it('cuts a long line before masking it, and masks a secret across the cut whole', () => {
    const redactor = createRedactor()
    const read: number[] = []
    const { client } = setup(
      {},
      {
        redact: (_id, text) => {
          read.push(text.length)
          return redactor(text)
        },
      },
    )
    const url = 'https://bob:topsecretpass@s3.example.com/bucket'
    const before = '.'.repeat(PLUGIN_LOG_LINE_CHARS - 'https://bob:topsec'.length)
    client.recordLog('long', 'error', before + url + ' '.repeat(1024 * 1024))

    const [entry] = client.logs('long')
    expect(entry!.text).toHaveLength(PLUGIN_LOG_LINE_CHARS + '...'.length)
    expect(entry!.text).toContain('https://bob:<')
    expect(entry!.text).not.toContain('topsec')
    expect(read[0]).toBeLessThanOrEqual(2 * PLUGIN_LOG_LINE_CHARS)
  })

  describe.each(['console', 'throw'])('plugin log lines from %s', (kind) => {
    const error = kind === 'throw' ? 'Error: ' : ''
    // Only the plugin list counts the load failure message towards the line limit.
    const load = kind === 'throw' ? "The plugin's script failed to load: " : ''
    const value = 'x'.repeat(REDACTED.length)
    const partial = 'https://bob:topsec'

    async function checkLogs(message: string) {
      const { client, add, logs } = setup()
      const line = JSON.stringify(message)
      if (kind === 'throw') {
        add('sample', `throw new Error(${line})`)
        await expect(client.activate('sample', 'command:run')).rejects.toThrow(/failed to load/)
      } else {
        add('sample', `console.error(${line})`)
        await client.activate('sample', 'command:run')
      }

      const header = 'sample error '
      const host = logs.find((log) => log.startsWith(header))?.slice(header.length)
      const entry = client.logs('sample').find((item) => item.level === 'error')?.text
      for (const [output, text] of Object.entries({ entry, host })) {
        expect(text, output).toContain(`${load}${error}https://ann:${REDACTED}@example.com/`)
        expect(text, output).not.toContain(value)
        expect(text, output).not.toContain('topsec')
        expect(text?.endsWith('...'), output).toBe(true)
      }
      return { host, entry }
    }

    it('bounds the line and masks a value across the cut', async () => {
      const first = `https://ann:${value}@example.com/ `
      const before = first.padEnd(PLUGIN_LOG_LINE_CHARS - error.length - partial.length, '-')
      const { host, entry } = await checkLogs(before + partial + 'retpass@s3.example.com/bucket')
      expect(host).toHaveLength(load.length + PLUGIN_LOG_LINE_CHARS + '...'.length)
      expect(host?.slice(-21)).toBe('https://bob:<redac...')
      expect(entry).toHaveLength(PLUGIN_LOG_LINE_CHARS + '...'.length)
    })

    it('shows no start of a secret that a cut left without its end', async () => {
      // Masking the first URL brings the incomplete second password into view at both cuts.
      const first = `https://ann:${'x'.repeat(PLUGIN_LOG_LINE_CHARS + 100)}@example.com/ `
      const last = partial + 'x'.repeat(load.length)
      const before = first.padEnd(2 * PLUGIN_LOG_LINE_CHARS - error.length - last.length, '- ')
      await checkLogs(before + last + 'retpass@example.com/')
    })
  })

  it('bounds plugin host log lines with custom values', async () => {
    const value = 'fixture-value-12345'
    const redact = createRedactor({ secrets: () => [value] })
    const { client, add } = setup({}, { redact: (_id, text) => redact(text) })
    const before = '.'.repeat(PLUGIN_LOG_LINE_CHARS - 7)
    add('sample', `console.warn(${JSON.stringify(before + value)})`)
    await client.activate('sample', 'command:run')

    const entry = client.logs('sample').find((item) => item.level === 'warn')
    expect(entry?.text.slice(-10)).toBe('<redact...')
  })

  it('masks in the plugin host’s own log the secrets a script was given', async () => {
    const key = 'entered-by-the-user-0123'
    const secret = 'Zq3v'.repeat(8)
    const { client, add, logs } = setup({
      'settings.secret': { permission: null, run: () => new SecretAnswer('key', key, [key]) },
      'network.listen': {
        permission: null,
        run: () =>
          new SecretAnswer(
            'h1',
            {
              handle: 'h1',
              name: 'Hook',
              port: 4100,
              url: `http://127.0.0.1:4100/${secret}`,
            },
            [secret],
          ),
      },
    })
    add(
      'talker',
      `exports.talk = async () => {
        console.log('key', await kettu.call('settings.secret', 'key'))
        const { url } = await kettu.call('network.listen', { name: 'Hook' })
        console.log('listening on ' + url)
      }`,
    )
    await client.activate('talker', 'command:run')
    await client.call('talker', 'talk', [])
    const written = redactLogText(logs.join('\n'))
    expect(written).toContain(`key ${REDACTED}`)
    expect(written).toContain(`listening on http://127.0.0.1:4100/${REDACTED}`)
    expect(written).not.toContain(key)
    client.stop()
  })

  it('records crash and circuit breaker disable events and retains them across host idle stop', async () => {
    const { client, add } = setup()
    add('spin', 'exports.hang = () => { while (true) {} }')
    for (let i = 0; i < 3; i++) {
      await client.activate('spin', 'command:run')
      expect(await code(client.call('spin', 'hang', []))).toBe('crashed')
    }
    await wait(120)

    const entries = client.logs('spin')
    expect(
      entries.some(
        (entry) => entry.level === 'error' && /disabled after 3 crashes/i.test(entry.text),
      ),
    ).toBe(true)

    await client.enable('spin')
    expect(client.logs('spin').some((entry) => /re-enabled/i.test(entry.text))).toBe(true)
  })

  it('round-trips a 2 MiB ciphertext sync item via network.fetch for syncBackend plugins while keeping non-sync plugins capped (#7682)', async () => {
    const stored = new Map<string, string>()
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const url = req.url ?? '/'
        if (req.method === 'PUT') {
          stored.set(url, Buffer.concat(chunks).toString('utf8'))
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{"ok":true}')
          return
        }
        if (url === '/over-default') {
          res.writeHead(200, { 'content-type': 'text/plain' })
          res.end('R'.repeat(FETCH_RESPONSE_BYTES + 1))
          return
        }
        const body = stored.get(url)
        if (body === undefined) {
          res.writeHead(404)
          res.end('missing')
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(body)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const syncPluginId = 'p112233445566'
    const regularPluginId = 'paabbccddeeff'
    const { deps } = apiDeps()
    const api = createPluginApi({
      ...deps,
      customOrigins: () => [origin],
      customTransport: createCustomHttpTransport(),
    })
    const { client, add } = setup(api, {
      limits: { callMs: 2_000, answerMs: 10_000, memoryBytes: 64 * 1024 * 1024 },
    })

    try {
      add(
        syncPluginId,
        `
          let nextRevision = 1
          kettu.on('sync.putItem', async (req) => {
            const revision = nextRevision++
            const etag = '"rev-' + revision + '"'
            const updatedAt = 1700000000000 + revision
            const record = {
              domain: req.domain,
              itemId: req.itemId,
              revision,
              etag,
              schemaVersion: req.schemaVersion,
              sizeBytes: Math.floor((req.ciphertextBase64.length * 3) / 4),
              deleted: false,
              tombstoneExpiresAt: null,
              deviceId: req.deviceId || null,
              updatedAt,
              ciphertextBase64: req.ciphertextBase64,
            }
            const res = await kettu.call(
              'network.fetch',
              '${origin}/vault/' + encodeURIComponent(req.domain + ':' + req.itemId),
              { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(record) },
            )
            if (res.status !== 200) throw new Error('PUT failed: ' + res.status)
            return { ok: true, revision, etag, sizeBytes: record.sizeBytes, updatedAt }
          })
          kettu.on('sync.getItem', async (req) => {
            const res = await kettu.call(
              'network.fetch',
              '${origin}/vault/' + encodeURIComponent(req.domain + ':' + req.itemId),
            )
            if (res.status === 404) return null
            if (res.status !== 200) throw new Error('GET failed: ' + res.status)
            return JSON.parse(res.body)
          })
        `,
        [syncBackendTrigger('webdav')],
        ['network.custom'],
      )
      add(
        regularPluginId,
        `
          exports.put = (size) =>
            kettu.call('network.fetch', '${origin}/regular', {
              method: 'PUT',
              body: 'x'.repeat(size),
            }).then(() => 'ok', (error) => error.message)
          exports.get = (path) =>
            kettu.call('network.fetch', '${origin}' + path)
              .then(() => 'ok', (error) => error.message)
        `,
        ['command:run'],
        ['network.custom'],
      )

      const dispatcher = new PluginSyncBackendDispatcher({
        client,
        syncBackendOf: (id) =>
          id === syncPluginId ? { id: 'webdav', title: { en: 'WebDAV' } } : null,
        log: () => {},
      })
      const backendId = pluginSyncBackendId(syncPluginId, 'webdav')
      const maxCiphertext = Buffer.alloc(
        Math.floor((PLUGIN_SYNC_LIMITS.maxCiphertextBase64Bytes * 3) / 4),
        0x5a,
      ).toString('base64')
      expect(maxCiphertext.length).toBe(PLUGIN_SYNC_LIMITS.maxCiphertextBase64Bytes)

      const putAnswer = await dispatcher.invoke({
        backendId,
        action: 'putItem',
        payload: {
          domain: 'skills',
          itemId: 'multi-file-skill',
          generation: 1,
          expectedEtag: null,
          schemaVersion: 1,
          ciphertextBase64: maxCiphertext,
          deviceId: 'dev-a',
        },
      })
      expect(putAnswer).toMatchObject({ ok: true, result: { ok: true, revision: 1 } })

      const getAnswer = await dispatcher.invoke({
        backendId,
        action: 'getItem',
        payload: { domain: 'skills', itemId: 'multi-file-skill' },
      })
      expect(getAnswer).toMatchObject({
        ok: true,
        result: {
          domain: 'skills',
          itemId: 'multi-file-skill',
          revision: 1,
          ciphertextBase64: maxCiphertext,
        },
      })

      // Non-sync plugins sharing the same host remain strictly capped at 256 KB / 1 MiB.
      await client.activate(regularPluginId, 'command:run')
      expect(await client.call(regularPluginId, 'put', [FETCH_REQUEST_BYTES + 1])).toContain(
        'larger than 256 KB',
      )
      expect(await client.call(regularPluginId, 'put', [PLUGIN_MESSAGE_LIMIT_CHARS + 1])).toContain(
        'The arguments are too large',
      )
      expect(await client.call(regularPluginId, 'get', ['/over-default'])).toContain(
        'larger than 256 KB',
      )
    } finally {
      client.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('reports the same script retry time across the port until a busy file can be read', async () => {
    let now = 1_000_000
    let reads = 0
    const service = createPluginService({
      engine,
      readScript: async () => {
        if (++reads === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return 'exports.ready = () => true'
      },
      statScript: async () => ({ size: 26, mtimeMs: 100 }),
      log: () => {},
      now: () => now,
    })
    const client = new PluginHostClient({ want: () => {}, functions: {}, log: () => {} })
    const [agentEnd, hostEnd] = pair()
    service.connect(hostEnd)
    const starting = client.start()
    client.attach(agentEnd)
    await starting
    try {
      client.register({ id: 'busy', scriptPath: '/busy.js', activation: ['background'] }, [])
      const load = () => client.activate('busy', 'background')
      const failure = { code: 'failed', scriptReadRetryAt: now + 5_000 }
      await expect(load()).rejects.toMatchObject(failure)
      now += 1_000
      await expect(load()).rejects.toMatchObject(failure)
      expect(reads).toBe(1)
      now += 4_000
      await load()
      expect(await client.call('busy', 'ready', [])).toBe(true)
      expect(reads).toBe(2)
    } finally {
      client.stop()
      service.stop()
    }
  })

  it('clears host load-failure backoff on plugin update (unregister/register) and enable()', async () => {
    let source = `throw new Error('broken v1')`
    let reads = 0
    const clock = { now: 1_000_000 }
    const service = createPluginService({
      engine,
      readScript: async (scriptPath) => {
        if (scriptPath === '/steady.js') return `exports.ok = () => 'steady'`
        reads++
        return source
      },
      log: () => {},
      now: () => clock.now,
      limits: { callMs: 100, answerMs: 1000 },
    })
    const client = new PluginHostClient({
      want: () => {},
      functions: {},
      log: () => {},
      timings: { startMs: 1000, idleStopMs: 5000, crashWindowMs: 5000 },
    })
    const [agentEnd, hostEnd] = pair()
    service.connect(hostEnd)
    const starting = client.start()
    client.attach(agentEnd)
    await starting

    try {
      const installed = new InstalledScripts(client, (_id, error) => {
        throw error
      })
      const steady = {
        id: 'steady',
        scriptPath: '/steady.js',
        activation: ['command:run'],
        revision: 'steady-1',
        permissions: [],
      }
      const targetV1 = {
        id: 'target',
        scriptPath: '/target.js',
        activation: ['command:run'],
        revision: 'v1',
        permissions: [],
      }
      await installed.sync([steady, targetV1])
      await client.activate('steady', 'command:run')

      await expect(client.activate('target', 'command:run')).rejects.toThrow('broken v1')
      expect(reads).toBe(1)
      // Still inside 5s backoff: rejected without re-reading script.
      await expect(client.activate('target', 'command:run')).rejects.toThrow('broken v1')
      expect(reads).toBe(1)

      // enable() clears load-failure backoff immediately.
      await client.enable('target')
      await expect(client.activate('target', 'command:run')).rejects.toThrow('broken v1')
      expect(reads).toBe(2)

      // Updating the plugin (same scriptPath, new revision) unregisters and clears backoff immediately.
      source = `exports.ok = () => 'fixed v2'`
      await installed.sync([steady, { ...targetV1, revision: 'v2' }])
      await client.activate('target', 'command:run')
      expect(reads).toBe(3)
      expect(await client.call('target', 'ok', [])).toBe('fixed v2')
    } finally {
      client.stop()
      service.stop()
    }
  })
})
