import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Server } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_HOST_PING_INTERVAL_MS,
  PLUGIN_HOST_PING_TIMEOUT_MS,
  type AgentToPluginHost,
  type MainToPluginHost,
  type PluginHostToMain,
} from '@shared/plugin-host'
import { connectPort, listenPorts, privateSocketPath, type SocketPath } from '@shared/socket-port'
import { nodeMinify } from '../../tools/build/node-minify'
import { PluginHostClient } from '../agent-host/plugin-runtime/client'
import { startPluginHost } from '../plugin-host/start'
import { PluginHost } from './plugin-host'

const PLUGIN_ID = 'p0123456789ab'
const WASM = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')

const dirs: string[] = []
const sockets: SocketPath[] = []
const servers: Server[] = []
const hosts: PluginHost[] = []
const clients: PluginHostClient[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const client of clients.splice(0)) client.stop()
  await Promise.all(hosts.splice(0).map((host) => host.stop()))
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        }),
    ),
  )
  await Promise.all(sockets.splice(0).map((socket) => socket.remove()))
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 4 })),
  )
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** Bundles the plugin host as the daemon's build does; returns the program. */
async function bundledHost(outDir: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
    ssr: { noExternal: true },
    build: {
      ssr: fileURLToPath(new URL('../plugin-host/node-main.ts', import.meta.url)),
      outDir,
      rolldownOptions: {
        output: { format: 'cjs', entryFileNames: 'plugin-host.cjs', minify: nodeMinify },
      },
    },
  })
  return path.join(outDir, 'plugin-host.cjs')
}

describe('daemon plugin host', () => {
  it('passes wasmPath and socketPath to the forked process, re-announces when ready, and stops cleanly', async () => {
    const dir = await tempDir('yuyu-daemon-plugin-host-')
    const probeModule = path.join(dir, 'probe-plugin-host.mjs')
    const probeOut = path.join(dir, 'init.json')
    const wasmPath = path.join(dir, 'bundle with spaces', 'quickjs.wasm')
    await writeFile(
      probeModule,
      [
        "import { writeFileSync } from 'node:fs'",
        "process.on('message', (msg) => {",
        "  if (msg?.type === 'plugin-host:init') {",
        '    const init = { wasmPath: msg.wasmPath, socketPath: msg.socketPath, execArgv: process.execArgv }',
        '    writeFileSync(process.env.KETTU_PROBE_OUT, JSON.stringify(init))',
        "    process.send?.({ type: 'plugin-host:ready' })",
        "  } else if (msg?.type === 'plugin-host:ping') {",
        "    process.send?.({ type: 'plugin-host:pong', id: msg.id })",
        "  } else if (msg?.type === 'plugin-host:shutdown') {",
        "    process.send?.({ type: 'plugin-host:stopped' })",
        '    setImmediate(() => process.exit(0))',
        '  }',
        '})',
      ].join('\n'),
    )

    const announced: string[] = []
    let resolveReady!: (socketPath: string) => void
    const firstReady = new Promise<string>((resolve) => {
      resolveReady = resolve
    })
    const host = new PluginHost({
      modulePath: probeModule,
      wasmPath,
      env: { ...process.env, KETTU_PROBE_OUT: probeOut },
      ready: (socketPath) => {
        announced.push(socketPath)
        resolveReady(socketPath)
      },
      timings: { readyMs: 10_000, stopMs: 5_000, killGraceMs: 1_000 },
    })
    hosts.push(host)

    host.setWanted(true)
    const socketPath = await firstReady
    expect(socketPath.length).toBeGreaterThan(0)
    const received = JSON.parse(await readFile(probeOut, 'utf8')) as {
      wasmPath: string
      socketPath: string
      execArgv: string[]
    }
    expect(received).toEqual({
      wasmPath,
      socketPath,
      execArgv: ['--max-old-space-size=256'],
    })

    // Re-requesting while already ready re-announces the existing socket without restarting.
    host.setWanted(true)
    expect(announced).toEqual([socketPath, socketPath])

    await host.stop()
  })

  it('loads quickjs.wasm from a bundle path with spaces and runs a plugin over the daemon socket port', async () => {
    const dir = await tempDir('yuyu-daemon-quickjs-')
    const bundleDir = path.join(dir, 'bundle with spaces')
    await mkdir(bundleDir, { recursive: true })
    const wasmPath = path.join(bundleDir, 'quickjs.wasm')
    await copyFile(WASM, wasmPath)

    const scriptPath = path.join(bundleDir, 'main.js')
    await writeFile(
      scriptPath,
      'exports.greet = async (n) => `${await kettu.call("host.locale")}:${n + 1}`\n',
    )

    const socket = await privateSocketPath('plugin-host-test')
    sockets.push(socket)

    let deliverControl: ((message: MainToPluginHost) => void) | null = null
    let resolveReady!: () => void
    const hostReady = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    const started = startPluginHost({
      send: (message: PluginHostToMain) => {
        if (message.type === 'plugin-host:ready') resolveReady()
      },
      onMessage: (listener) => {
        deliverControl = listener
      },
    })
    const server = await listenPorts(socket.path, (port) => started.connect(port))
    servers.push(server)

    deliverControl!({ type: 'plugin-host:init', wasmPath, socketPath: socket.path })
    await hostReady

    const client = new PluginHostClient({
      want: (run) => {
        if (!run) return
        void connectPort<AgentToPluginHost>(socket.path).then((port) => client.attach(port))
      },
      functions: {
        'host.locale': { permission: null, run: () => 'en' },
      },
      log: () => {},
    })
    clients.push(client)
    client.register({ id: PLUGIN_ID, scriptPath, activation: ['event:test'] }, [])

    await client.activate(PLUGIN_ID, 'event:test')
    const answer = await client.call(PLUGIN_ID, 'greet', [41])
    expect(answer).toBe('en:42')

    client.stop()
  })

  it('disables the plugins its process hangs in and goes on with the others', async () => {
    const dir = await tempDir('yuyu-daemon-hang-')
    const modulePath = await bundledHost(dir)
    const client: PluginHostClient = new PluginHostClient({
      want: (run) => host.setWanted(run),
      functions: {},
      log: () => {},
    })
    const host: PluginHost = new PluginHost({
      modulePath,
      wasmPath: WASM,
      env: process.env,
      ready: (socketPath, hungIn) =>
        void connectPort<AgentToPluginHost>(socketPath).then((port) => client.attach(port, hungIn)),
    })
    clients.push(client)
    hosts.push(host)
    const add = async (id: string, source: string): Promise<void> => {
      const scriptPath = path.join(dir, `${id}.js`)
      await writeFile(scriptPath, source)
      client.register({ id, scriptPath, activation: ['event:test'] })
    }
    // The engine looks at the time once in many turns of a loop, and each of these takes long.
    const hangs = `const text = 'a'.repeat(1e6), missing = 'a'.repeat(1e3) + 'b'
      exports.run = () => { console.log('running'); for (;;) text.indexOf(missing) }`
    await add('one', hangs)
    await add('two', hangs)
    await add('works', 'exports.run = (n) => n + 1')

    // Only this side's time is made up: it jumps ahead once a script hangs, past an unanswered
    // ping, and goes at its usual pace while something is waited for.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const wake = (id: string): Promise<void> =>
      vi.waitFor(() => client.activate(id, 'event:test'), 20_000)
    // More times than the host may crash by itself.
    for (const id of ['one', 'two', 'one', 'two', 'one', 'two']) {
      await wake(id)
      const failed = expect(client.call(id, 'run', [])).rejects.toMatchObject({
        code: 'unavailable',
      })
      await vi.waitFor(() => expect(client.logs(id).at(-1)?.text).toBe('running'), 20_000)
      vi.advanceTimersByTime(PLUGIN_HOST_PING_INTERVAL_MS + PLUGIN_HOST_PING_TIMEOUT_MS)
      await failed
      await wake('works')
      expect(await client.call('works', 'run', [1])).toBe(2)
    }

    const disabled = { state: 'disabled', reason: 'hang' }
    expect(client.status()).toEqual([
      expect.objectContaining({ id: 'one', ...disabled }),
      expect.objectContaining({ id: 'two', ...disabled }),
      expect.objectContaining({ id: 'works', state: 'active' }),
    ])
    for (const id of ['one', 'two']) {
      expect(client.logs(id).at(-1)).toMatchObject({
        level: 'error',
        source: 'host',
        text: 'It kept the plugin host from answering; disabled after 3 crashes in an hour',
      })
    }
  }, 60_000)
})
