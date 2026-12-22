import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_LOG_LINE_CHARS,
  PluginRequestError,
  type PluginScript,
  type PluginStatus,
} from '@shared/plugin-host'
import { PLUGIN_CRYPTO_MAX_BYTES } from '@shared/plugins'
import { loadEngine, type Engine } from './engine'
import { PluginEnvironment, PluginScriptError, type EnvironmentLimits } from './environment'
import {
  cryptoHmacSha256,
  cryptoSha256,
  encodingBase64Decode,
  encodingBase64Encode,
  HOST_FUNCTIONS,
  type HostFunctions,
} from './host-functions'
import { PluginManager } from './plugins'

const LIMITS: Partial<EnvironmentLimits> = {
  callMs: 100,
  beforeSendMs: 50,
  answerMs: 1000,
  memoryBytes: 16 * 1024 * 1024,
}

let engine: Engine

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  engine = await loadEngine(new Uint8Array(await readFile(wasm)))
})

interface Setup {
  manager: PluginManager
  logs: { pluginId: string; level: string; text: string }[]
  statuses: PluginStatus[][]
  forwarded: { pluginId: string; name: string; args: unknown[] }[]
  clock: { now: number }
  wake(id: string, source: string): Promise<void>
}

function setup(
  extraFunctions: HostFunctions = {},
  extraLimits: Partial<EnvironmentLimits> = {},
): Setup {
  const scripts = new Map<string, string>()
  const logs: Setup['logs'] = []
  const statuses: PluginStatus[][] = []
  const forwarded: Setup['forwarded'] = []
  const clock = { now: 1_000_000 }
  const manager = new PluginManager({
    engine,
    functions: Object.freeze({ ...HOST_FUNCTIONS, ...extraFunctions }),
    forward: async (pluginId, name, args) => {
      forwarded.push({ pluginId, name, args })
      if (name !== 'agent.double') throw new Error(`No host function "${name}"`)
      return (args[0] as number) * 2
    },
    readScript: async (path) => scripts.get(path)!,
    log: (pluginId, level, text) => logs.push({ pluginId, level, text }),
    onStatus: (plugins) => statuses.push(plugins),
    now: () => clock.now,
    limits: { ...LIMITS, ...extraLimits },
  })
  const plugin = (id: string): PluginScript => ({
    id,
    scriptPath: `/${id}.js`,
    activation: ['event:test'],
  })
  return {
    manager,
    logs,
    statuses,
    forwarded,
    clock,
    wake: (id, source) => {
      scripts.set(`/${id}.js`, source)
      return manager.activate(plugin(id), 'event:test')
    },
  }
}

const state = (manager: PluginManager, id: string): PluginStatus | undefined =>
  manager.status().find((plugin) => plugin.id === id)

async function code(run: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof run === 'function' ? run() : run)
  } catch (error) {
    if (error instanceof PluginRequestError) return error.code
    throw error
  }
  return 'ok'
}

const HELPERS = `
  exports.loop = () => { for (;;) {} }
  exports.hog = () => { const kept = []; for (;;) kept.push(new Array(100000).fill(0)) }
  exports.ping = (value) => ({ pong: value })
`

describe('what a plugin can reach', () => {
  it('sees no global of the host', async () => {
    const { manager, wake } = setup()
    await wake(
      'probe',
      `exports.probe = () => ({
        names: Object.getOwnPropertyNames(globalThis).sort(),
        process: typeof process,
        require: typeof require,
        fetch: typeof fetch,
        buffer: typeof Buffer,
        webAssembly: typeof WebAssembly,
        viaFunction: typeof Function('return this')().process,
        viaConstructor: typeof (() => {}).constructor('return typeof process === "undefined" ? undefined : process')(),
        hostGlobal: Function('return this')() === globalThis,
        callSource: String(kettu.call),
      })`,
    )
    const seen = (await manager.call('probe', 'probe', [], 'call')) as Record<string, unknown>
    expect(seen).toMatchObject({
      process: 'undefined',
      require: 'undefined',
      fetch: 'undefined',
      buffer: 'undefined',
      webAssembly: 'undefined',
      viaFunction: 'undefined',
      viaConstructor: 'undefined',
      hostGlobal: true,
    })
    const names = seen['names'] as string[]
    for (const provided of [
      'kettu',
      'console',
      'setTimeout',
      'clearTimeout',
      'module',
      'exports',
    ]) {
      expect(names).toContain(provided)
    }
    for (const name of names) expect(name in globalThis || provided(name)).toBe(true)
    function provided(name: string): boolean {
      return ['kettu', 'module', 'exports', 'InternalError'].includes(name)
    }
    // Nothing of the host functions is left on the global object.
    expect(names.some((name) => /native|__/.test(name))).toBe(false)
  })

  it('cannot change the host through what it returns or pollutes', async () => {
    const { manager, wake } = setup()
    await wake(
      'polluter',
      `Object.prototype.polluted = 'yes'
       exports.answer = () => JSON.parse('{"__proto__": {"polluted": "yes"}, "constructor": {"prototype": {"polluted": "yes"}}}')`,
    )
    await manager.call('polluter', 'answer', [], 'call')
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })

  it('refuses values past the size limit, either way', async () => {
    const { manager, wake } = setup()
    await wake('big', `exports.big = () => 'x'.repeat(2 * 1024 * 1024); exports.take = () => 1`)
    expect(await code(manager.call('big', 'big', [], 'call'))).toBe('too_large')
    expect(await code(manager.call('big', 'take', ['x'.repeat(2 * 1024 * 1024)], 'call'))).toBe(
      'too_large',
    )
    expect(state(manager, 'big')?.state).toBe('active')
  })
})

describe('activation', () => {
  it('loads a plugin only for something its manifest declares', async () => {
    const { manager } = setup()
    const plugin = { id: 'quiet', scriptPath: '/quiet.js', activation: ['command:go'] }
    expect(await code(manager.activate(plugin, 'event:other'))).toBe('not_declared')
    expect(await code(manager.call('quiet', 'ping', [], 'call'))).toBe('not_active')
    expect(await code(() => manager.event('quiet', 'test', null))).toBe('not_active')
  })
})

describe('calls and events', () => {
  it('round-trips calls, events, timers and host functions', async () => {
    const { manager, wake, logs, forwarded } = setup({
      echo: (_, [value]) => value ?? null,
    })
    await wake(
      'echo',
      `const seen = []
       kettu.on('changed', (payload) => { seen.push(payload.value) })
       exports.seen = () => seen
       exports.sum = (a, b) => a + b
       exports.viaHost = async (value) => ({ echoed: await kettu.call('echo', value), doubled: await kettu.call('agent.double', 21) })
       exports.later = (ms) => new Promise((resolve) => setTimeout(resolve, ms, 'done'))
       exports.cleared = () => new Promise((resolve) => { const id = setTimeout(() => resolve('fired'), 5); clearTimeout(id); setTimeout(() => resolve('cleared'), 20) })
       exports.unknown = () => kettu.call('nothing.here').catch((error) => error.message)
       exports.fails = () => { throw new TypeError('no') }
       console.warn('loaded', { n: 1 })`,
    )
    expect(await manager.call('echo', 'sum', [2, 3], 'call')).toBe(5)
    expect(await manager.call('echo', 'viaHost', [{ a: [1, 'two'] }], 'call')).toEqual({
      echoed: { a: [1, 'two'] },
      doubled: 42,
    })
    expect(forwarded).toEqual([{ pluginId: 'echo', name: 'agent.double', args: [21] }])
    expect(await manager.call('echo', 'later', [10], 'call')).toBe('done')
    expect(await manager.call('echo', 'cleared', [], 'call')).toBe('cleared')
    expect(await manager.call('echo', 'unknown', [], 'call')).toBe(
      'No host function "nothing.here"',
    )
    manager.event('echo', 'changed', { value: 1 })
    manager.event('echo', 'changed', { value: 2 })
    manager.event('echo', 'unheard', { value: 3 })
    expect(await manager.call('echo', 'seen', [], 'call')).toEqual([1, 2])
    expect(await code(manager.call('echo', 'fails', [], 'call'))).toBe('failed')
    expect(await code(manager.call('echo', 'missing', [], 'call'))).toBe('failed')
    expect(await code(manager.call('echo', 'toString', [], 'call'))).toBe('failed')
    expect(logs).toContainEqual({ pluginId: 'echo', level: 'warn', text: 'loaded {"n":1}' })
    expect(state(manager, 'echo')).toMatchObject({ state: 'active', crashes: 0 })
  })

  it('gives up on an answer that never comes without counting a crash', async () => {
    const { manager, wake } = setup()
    await wake('slow', `exports.never = () => new Promise(() => {})`)
    const started = performance.now()
    expect(await code(manager.call('slow', 'never', [], 'before-send'))).toBe('timeout')
    expect(performance.now() - started).toBeLessThan(500)
    expect(state(manager, 'slow')).toMatchObject({ state: 'active', crashes: 0 })
  })
})

describe('zero-permission crypto and encoding primitives', () => {
  it('does not expose uncontracted echo or log host functions by default', async () => {
    expect(Object.hasOwn(HOST_FUNCTIONS, 'echo')).toBe(false)
    expect(Object.hasOwn(HOST_FUNCTIONS, 'log')).toBe(false)
    const { manager, wake, forwarded } = setup()
    await wake(
      'clean',
      `exports.probe = (name) => kettu.call(name, 'x').then(() => 'ok', (e) => e.message)`,
    )
    expect(await manager.call('clean', 'probe', ['echo'], 'call')).toBe('No host function "echo"')
    expect(await manager.call('clean', 'probe', ['log'], 'call')).toBe('No host function "log"')
    expect(forwarded.map((item) => item.name)).toEqual(['echo', 'log'])
  })

  it('computes sha256, hmacSha256, base64Encode, and base64Decode inside QuickJS without forwarding', async () => {
    const { manager, wake, forwarded } = setup()
    await wake(
      'crypto',
      `exports.run = async () => {
        const shaEmpty = await kettu.call('crypto.sha256', { data: '' })
        const shaUtf8 = await kettu.call('crypto.sha256', { data: 'abc' })
        const shaB64 = await kettu.call('crypto.sha256', { data: 'YWJj', encoding: 'base64' })
        const hmac = await kettu.call('crypto.hmacSha256', {
          key: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b',
          keyEncoding: 'hex',
          data: 'Hi There',
        })
        const encodedStr = await kettu.call('encoding.base64Encode', { data: '你好, Kettu!' })
        const decodedStr = await kettu.call('encoding.base64Decode', { data: encodedStr.base64 })
        const encodedBytes = await kettu.call('encoding.base64Encode', {
          bytes: [0, 255, 16, 17],
          urlSafe: true,
        })
        const decodedBytes = await kettu.call('encoding.base64Decode', {
          data: encodedBytes.base64,
          output: 'bytes',
        })
        return { shaEmpty, shaUtf8, shaB64, hmac, encodedStr, decodedStr, encodedBytes, decodedBytes }
      }`,
    )
    const out = (await manager.call('crypto', 'run', [], 'call')) as Record<string, unknown>
    expect(forwarded).toEqual([])
    expect(out.shaEmpty).toEqual({
      hex: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      base64: '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
    })
    expect(out.shaUtf8).toEqual({
      hex: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      base64: 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=',
    })
    expect(out.shaB64).toEqual(out.shaUtf8)
    // RFC 4231 Test Case 1 for HMAC-SHA-256.
    expect(out.hmac).toEqual({
      hex: 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
      base64: 'sDRMYdjbOFNcqK/OrwvxK4gdwgDJgz2nJuk3bC4yz/c=',
    })
    expect(out.encodedStr).toEqual({ base64: '5L2g5aW9LCBLZXR0dSE=', byteLength: 14 })
    expect(out.decodedStr).toEqual({ text: '你好, Kettu!', byteLength: 14 })
    expect(out.encodedBytes).toEqual({ base64: 'AP8QEQ', byteLength: 4 })
    expect(out.decodedBytes).toEqual({ bytes: [0, 255, 16, 17], byteLength: 4 })
  })

  it('strictly validates types, encodings, unknown options, and the 1 MiB byte cap', () => {
    expect(() => cryptoSha256(null)).toThrow(/object/)
    expect(() => cryptoSha256({ data: 'a', extra: true })).toThrow(/no option/)
    expect(() => cryptoSha256({ data: 123 })).toThrow(/string/)
    expect(() => cryptoSha256({ data: 'abc', encoding: 'hex' })).toThrow(/utf8, base64/)
    expect(() => cryptoSha256({ data: 'not!base64', encoding: 'base64' })).toThrow(/Base64/)
    expect(() => cryptoSha256({ data: 'a'.repeat(PLUGIN_CRYPTO_MAX_BYTES + 1) })).toThrow(/limit/)

    expect(() => cryptoHmacSha256({ key: 'zz', keyEncoding: 'hex', data: 'a' })).toThrow(
      /hexadecimal/,
    )
    expect(() => cryptoHmacSha256({ key: 'abc', keyEncoding: 'hex', data: 'a' })).toThrow(
      /hexadecimal/,
    )
    expect(() => cryptoHmacSha256({ key: 'a', data: 'a', dataEncoding: 'hex' })).toThrow(
      /utf8, base64/,
    )
    expect(() =>
      cryptoHmacSha256({ key: 'a'.repeat(PLUGIN_CRYPTO_MAX_BYTES + 1), data: 'x' }),
    ).toThrow(/limit/)

    expect(() => encodingBase64Encode({})).toThrow(/exactly one/)
    expect(() => encodingBase64Encode({ data: 'a', bytes: [97] })).toThrow(/exactly one/)
    expect(() => encodingBase64Encode({ bytes: [256] })).toThrow(/0 to 255/)
    expect(() => encodingBase64Encode({ bytes: [-1] })).toThrow(/0 to 255/)
    expect(() => encodingBase64Encode({ bytes: [1.5] })).toThrow(/0 to 255/)
    expect(() => encodingBase64Encode({ data: 'a', urlSafe: 'yes' })).toThrow(/boolean/)
    expect(() => encodingBase64Encode({ data: 'a'.repeat(PLUGIN_CRYPTO_MAX_BYTES + 1) })).toThrow(
      /limit/,
    )

    expect(() => encodingBase64Decode({ data: 'a' })).toThrow(/Base64/)
    expect(() => encodingBase64Decode({ data: 'a=== ' })).toThrow(/Base64/)
    expect(() => encodingBase64Decode({ data: 'YWJj', output: 'hex' })).toThrow(/utf8|bytes/)
    // Non-UTF-8 binary payload fails under utf8 output and succeeds under bytes output.
    const invalidUtf8 = Buffer.from([0xff, 0xfe]).toString('base64')
    expect(() => encodingBase64Decode({ data: invalidUtf8 })).toThrow(/UTF-8/)
    expect(encodingBase64Decode({ data: invalidUtf8, output: 'bytes' })).toEqual({
      bytes: [0xff, 0xfe],
      byteLength: 2,
    })
  })
})

describe('limits', () => {
  it('stops only the plugin that exceeds the host function name limit', async () => {
    const { manager, wake, forwarded } = setup()
    await wake('other', HELPERS)
    for (let crashes = 1; crashes <= 3; crashes++) {
      await wake('names', "exports.run = () => kettu.call('a'.repeat(257)).catch(() => 1)")
      expect(await code(manager.call('names', 'run', [], 'call'))).toBe('crashed')
      expect(state(manager, 'names')).toMatchObject({ crashes, reason: 'calls' })
    }
    expect(forwarded).toHaveLength(0)
    expect(state(manager, 'names')?.state).toBe('disabled')
    expect(await manager.call('other', 'ping', [1], 'call')).toEqual({ pong: 1 })
  })

  it('stops a script before it copies another oversized host function name', async () => {
    const { manager, wake } = setup({}, { callMs: 500, memoryBytes: 64 * 1024 * 1024 })
    await wake(
      'repeat',
      `const name = 'x'.repeat(8 * 1024 * 1024)
       exports.run = () => { for (;;) kettu.call(name).catch(() => {}) }`,
    )
    const started = performance.now()
    expect(await code(manager.call('repeat', 'run', [], 'call'))).toBe('crashed')
    expect(performance.now() - started).toBeLessThan(200)
    expect(state(manager, 'repeat')).toMatchObject({ reason: 'calls' })
  })

  it('charges unanswered arguments across reloads and releases them on either answer', async () => {
    const held = Promise.withResolvers<number>()
    const { manager, wake, forwarded } = setup({ hold: () => held.promise }, { pendingChars: 6 })
    const source = `
      exports.hold = () => { kettu.call('hold', 10); return true }
      exports.run = () => kettu.call('agent.double', 100)
      exports.fail = () => kettu.call('unknown', 100).catch(() => 'caught')
    `
    await wake('one', source)
    await wake('two', source)
    expect(await manager.call('one', 'hold', [], 'call')).toBe(true)
    manager.deactivate('one')
    await wake('one', source)
    expect(await code(manager.call('one', 'run', [], 'call'))).toBe('crashed')
    expect(state(manager, 'one')).toMatchObject({ crashes: 1, reason: 'calls' })
    expect(forwarded).toHaveLength(0)
    expect(await manager.call('two', 'run', [], 'call')).toBe(200)
    held.resolve(1)
    await wake('one', source)
    for (const name of ['run', 'fail', 'run']) {
      expect(await manager.call('one', name, [], 'call')).toBe(name === 'fail' ? 'caught' : 200)
    }
  })

  it('releases the engine while a host answer is outstanding', async () => {
    const held = Promise.withResolvers<number>()
    const env = await PluginEnvironment.create(
      { engine, callHost: () => held.promise, log: () => {}, onCrash: () => {} },
      "kettu.call('hold')",
    )
    env.dispose()
    env.dispose()
    held.resolve(1)
    for (const key of ['entry', 'vm', 'runtime'] as const) {
      expect(env[key] === null, key).toBe(true)
    }
  })

  it('stops a busy loop at its deadline and counts a crash', async () => {
    const { manager, wake } = setup()
    await wake('busy', HELPERS)
    await wake('calm', HELPERS)
    const started = performance.now()
    expect(await code(manager.call('busy', 'loop', [], 'call'))).toBe('crashed')
    const took = performance.now() - started
    expect(took).toBeGreaterThanOrEqual(95)
    expect(took).toBeLessThan(400)
    expect(state(manager, 'busy')).toMatchObject({ state: 'idle', crashes: 1, reason: 'deadline' })
    expect(await code(manager.call('busy', 'ping', [1], 'call'))).toBe('not_active')
    // The other plugin never noticed.
    expect(await manager.call('calm', 'ping', [1], 'call')).toEqual({ pong: 1 })
    expect(state(manager, 'calm')).toMatchObject({ state: 'active', crashes: 0 })
    // What wakes it again loads it afresh.
    await wake('busy', HELPERS)
    expect(await manager.call('busy', 'ping', [2], 'call')).toEqual({ pong: 2 })
  })

  it('stops loops in a listener, a timer, a promise job and at load', async () => {
    const { manager, wake } = setup()
    await wake('listener', `kettu.on('go', () => { for (;;) {} })`)
    expect(await code(() => manager.event('listener', 'go', null))).toBe('crashed')
    await wake(
      'timer',
      `exports.arm = () => { setTimeout(() => { for (;;) {} }, 1); return true }
       exports.job = () => Promise.resolve().then(() => { for (;;) {} })
       exports.regex = () => /^(a+)+$/.test('a'.repeat(40) + '!')`,
    )
    await manager.call('timer', 'arm', [], 'call')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state(manager, 'timer')).toMatchObject({ state: 'idle', crashes: 1 })
    await wake('timer', `exports.job = () => Promise.resolve().then(() => { for (;;) {} })`)
    expect(await code(manager.call('timer', 'job', [], 'call'))).toBe('crashed')
    expect(await code(wake('load', `for (;;) {}`))).toBe('crashed')
    expect(state(manager, 'load')).toMatchObject({ state: 'idle', crashes: 1 })
  })

  it('stops an allocation loop at the memory limit without touching another plugin', async () => {
    const { manager, wake } = setup({}, { callMs: 5_000 })
    await wake('hog', HELPERS)
    await wake(
      'calm',
      HELPERS +
        `exports.fill = () => { globalThis.kept = new Array(100000).fill('y'); return kept.length }`,
    )
    expect(await manager.call('calm', 'fill', [], 'call')).toBe(100000)
    expect(await code(manager.call('hog', 'hog', [], 'call'))).toBe('crashed')
    expect(state(manager, 'hog')).toMatchObject({ state: 'idle', crashes: 1, reason: 'memory' })
    expect(await manager.call('calm', 'ping', ['still here'], 'call')).toEqual({
      pong: 'still here',
    })
    expect(await manager.call('calm', 'fill', [], 'call')).toBe(100000)
  })

  it('stops binary, object, async and hook allocations at the memory limit', async () => {
    const { manager, wake } = setup({}, { callMs: 5_000 })
    await wake('calm', HELPERS)
    await wake(
      'binary',
      `exports.bytes = () => {
        const kept = []
        for (let i = 0; i < 40; i++) kept.push(new Uint8Array(1024 * 1024))
        return kept.length
      }`,
    )
    expect(await code(manager.call('binary', 'bytes', [], 'call'))).toBe('crashed')
    expect(state(manager, 'binary')).toMatchObject({ state: 'idle', crashes: 1, reason: 'memory' })

    await wake(
      'objects',
      `exports.objects = () => {
        globalThis.kept = []
        for (;;) globalThis.kept.push({ a: 1, b: 2 })
      }`,
    )
    expect(await code(manager.call('objects', 'objects', [], 'call'))).toBe('crashed')
    expect(state(manager, 'objects')).toMatchObject({ state: 'idle', crashes: 1, reason: 'memory' })

    await wake(
      'local-objects',
      `exports.objects = () => {
        const kept = []
        for (;;) kept.push({ a: 1, b: 2 })
      }`,
    )
    expect(await code(manager.call('local-objects', 'objects', [], 'call'))).toBe('crashed')
    expect(state(manager, 'local-objects')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    await wake(
      'async-hog',
      `exports.run = async () => {
        await Promise.resolve()
        const kept = []
        for (let i = 0; i < 40; i++) kept.push(new Uint8Array(1024 * 1024))
        return kept.length
      }`,
    )
    expect(await code(manager.call('async-hog', 'run', [], 'call'))).toBe('crashed')
    expect(state(manager, 'async-hog')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    await wake(
      'hook-hog',
      `kettu.on('check', async () => {
        await Promise.resolve()
        const kept = []
        for (let i = 0; i < 40; i++) kept.push(new Uint8Array(1024 * 1024))
        return kept.length
      })`,
    )
    expect(await code(manager.hook('hook-hog', 'check', null, 'call'))).toBe('crashed')
    expect(state(manager, 'hook-hog')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    await wake(
      'event-hog',
      `kettu.on('boom', async () => {
        await Promise.resolve()
        const kept = []
        for (let i = 0; i < 40; i++) kept.push(new Uint8Array(1024 * 1024))
      })`,
    )
    expect(await code(() => manager.event('event-hog', 'boom', null))).toBe('crashed')
    expect(state(manager, 'event-hog')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    expect(
      await code(
        wake('load-objects', `globalThis.kept = []; for (;;) globalThis.kept.push({ a: 1, b: 2 })`),
      ),
    ).toBe('crashed')
    expect(state(manager, 'load-objects')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    await wake(
      'async-timer-hog',
      `exports.arm = () => {
        setTimeout(async () => {
          await Promise.resolve()
          globalThis.kept = []
          for (let i = 0; i < 40; i++) globalThis.kept.push(new Uint8Array(1024 * 1024))
        }, 1)
        return true
      }`,
    )
    expect(await manager.call('async-timer-hog', 'arm', [], 'call')).toBe(true)
    await vi.waitFor(
      () => {
        expect(state(manager, 'async-timer-hog')).toMatchObject({
          state: 'idle',
          crashes: 1,
          reason: 'memory',
        })
      },
      { timeout: 2_000, interval: 10 },
    )

    expect(await manager.call('calm', 'ping', ['still here'], 'call')).toEqual({
      pong: 'still here',
    })
    expect(state(manager, 'calm')).toMatchObject({ state: 'active', crashes: 0 })
  })

  it('caps linear memory independently per engine instance', async () => {
    const small = await engine.instantiate(16 * 1024 * 1024)
    const larger = await engine.instantiate(32 * 1024 * 1024)
    expect(small.getWasmMemory()).not.toBe(larger.getWasmMemory())
    expect(small.getWasmMemory().buffer.byteLength).toBe(16 * 1024 * 1024)
    expect(() => small.getWasmMemory().grow(1)).toThrow(RangeError)
    expect(larger.getWasmMemory().buffer.byteLength).toBe(16 * 1024 * 1024)
    expect(() => larger.getWasmMemory().grow(257)).toThrow(RangeError)
  })

  it('validates memoryBytes limits and disposes runtime on init failure', async () => {
    const { manager, wake } = setup({}, { callMs: 5_000, memoryBytes: undefined })
    await wake(
      'default-cap',
      `exports.ping = () => 'ok'
       exports.over = () => {
         const kept = []
         for (let i = 0; i < 70; i++) kept.push(new Uint8Array(1024 * 1024))
         return kept.length
       }`,
    )
    expect(await manager.call('default-cap', 'ping', [], 'call')).toBe('ok')
    expect(await code(manager.call('default-cap', 'over', [], 'call'))).toBe('crashed')
    expect(state(manager, 'default-cap')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'memory',
    })

    for (const invalid of [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1024,
      3 * 1024 * 1024 * 1024,
    ]) {
      const error = await PluginEnvironment.create(
        {
          engine,
          callHost: () => null,
          log: () => {},
          onCrash: () => {},
          limits: { memoryBytes: invalid },
        },
        'exports.ok = () => 1',
      ).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(PluginRequestError)
      expect((error as PluginRequestError).code).toBe('invalid')
    }

    const runtimeDispose = vi.fn()
    const failingEngine: Engine = {
      instantiate: async () =>
        ({
          newRuntime: () => ({
            setMemoryLimit: vi.fn(),
            setMaxStackSize: vi.fn(),
            newContext: () => {
              throw new Error('init boom')
            },
            dispose: runtimeDispose,
          }),
        }) as unknown as Awaited<ReturnType<Engine['instantiate']>>,
    }
    await expect(
      PluginEnvironment.create(
        {
          engine: failingEngine,
          callHost: () => null,
          log: () => {},
          onCrash: () => {},
        },
        'exports.ok = () => 1',
      ),
    ).rejects.toThrow('init boom')
    expect(runtimeDispose).toHaveBeenCalledTimes(1)
  })

  it('cuts the text of what a script throws to a log line', async () => {
    const { manager, wake, logs } = setup()
    const long = `new Error('x'.repeat(100_000))`
    const cut = `Error: ${'x'.repeat(PLUGIN_LOG_LINE_CHARS - 'Error: '.length)}...`

    await expect(wake('load', `throw ${long}`)).rejects.toThrow(cut)
    await wake('timer', `exports.go = () => { setTimeout(() => { throw ${long} }, 1) }`)
    await manager.call('timer', 'go', [], 'call')
    await vi.waitFor(() =>
      expect(logs).toContainEqual({ pluginId: 'timer', level: 'error', text: cut }),
    )
    for (const { text } of logs) expect(text.length).toBeLessThan(PLUGIN_LOG_LINE_CHARS + 100)
  })

  it('keeps redaction context past one log line for thrown names and messages', async () => {
    const options = {
      engine,
      callHost: () => null,
      log: () => {},
      onCrash: () => {},
    }
    const url = 'https://user:secret-password@example.test'
    const boundary = PLUGIN_LOG_LINE_CHARS - 20
    const longName = `${'N'.repeat(boundary - url.length - 1)} ${url}`
    const longMessage = `${'M'.repeat(boundary - 'Error: '.length - url.length - 1)} ${url}`
    const nameError = await PluginEnvironment.create(
      options,
      `throw { name: ${JSON.stringify(longName)}, message: 'name tail', toJSON() { return null } }`,
    ).catch((error: unknown) => error)
    const messageError = await PluginEnvironment.create(
      options,
      `throw { name: 'TypeError', message: ${JSON.stringify(longMessage)} }`,
    ).catch((error: unknown) => error)

    expect(nameError).toBeInstanceOf(PluginScriptError)
    expect((nameError as PluginScriptError).logContext).toContain(url)
    expect((nameError as PluginScriptError).message).not.toContain('secret-')
    expect(messageError).toBeInstanceOf(PluginScriptError)
    expect((messageError as PluginScriptError).logContext).toContain(url)
    expect((messageError as PluginScriptError).message).not.toContain('secret-')
  })

  it('counts failed loads once and disables only that plugin', async () => {
    const { manager, wake } = setup()
    expect(await code(wake('bad-load-empty', `throw { toJSON() { return '' } }`))).toBe('failed')
    expect(state(manager, 'bad-load-empty')).toMatchObject({
      state: 'idle',
      crashes: 1,
      reason: 'load',
    })
    for (let crashes = 1; crashes <= 3; crashes++) {
      expect(await code(wake('bad-load-null', `throw { toJSON() { return null } }`))).toBe('failed')
      expect(state(manager, 'bad-load-null')).toMatchObject({ crashes, reason: 'load' })
    }
    expect(await code(wake('bad-load-null', HELPERS))).toBe('disabled')
    manager.enable('bad-load-null')
    await wake('bad-load-null', HELPERS)
    expect(state(manager, 'bad-load-null')).toMatchObject({ state: 'active', crashes: 0 })
  })

  it('runs normal bounded workloads and non-memory throws without crashing', async () => {
    const { manager, wake, logs } = setup({}, { callMs: 5_000 })
    await wake(
      'normal',
      `exports.churn = () => {
        let total = 0
        for (let i = 0; i < 100; i++) total += new Uint8Array(256 * 1024).byteLength
        return total
      }
      exports.ping = (value) => ({ pong: value })
      exports.throwUndefined = () => { throw undefined }
      exports.throwString = () => { throw '' }
      exports.throwObject = () => { throw { toJSON() { return '' } } }
      exports.throwNullJson = () => { throw { toJSON() { return null } } }
      exports.throwGetter = () => {
        const e = {}
        Object.defineProperty(e, 'x', { enumerable: true, get() { throw new Error('boom') } })
        throw e
      }
      exports.syncTimerNullJson = () => {
        setTimeout(() => { throw { toJSON() { return null } } }, 1)
        return true
      }
      exports.asyncTimerError = () => {
        setTimeout(async () => {
          await Promise.resolve()
          throw new Error('timer boom')
        }, 1)
        return true
      }`,
    )
    expect(await manager.call('normal', 'churn', [], 'call')).toBe(100 * 256 * 1024)
    expect(await code(manager.call('normal', 'throwUndefined', [], 'call'))).toBe('failed')
    expect(await code(manager.call('normal', 'throwString', [], 'call'))).toBe('failed')
    expect(await code(manager.call('normal', 'throwObject', [], 'call'))).toBe('failed')
    expect(await code(manager.call('normal', 'throwNullJson', [], 'call'))).toBe('failed')
    expect(await code(manager.call('normal', 'throwGetter', [], 'call'))).toBe('failed')
    expect(await manager.call('normal', 'syncTimerNullJson', [], 'call')).toBe(true)
    expect(await manager.call('normal', 'asyncTimerError', [], 'call')).toBe(true)
    await vi.waitFor(
      () => {
        expect(
          logs.some(
            (entry) =>
              entry.pluginId === 'normal' && entry.level === 'error' && entry.text === 'Error: ',
          ),
        ).toBe(true)
        expect(
          logs.some(
            (entry) =>
              entry.pluginId === 'normal' &&
              entry.level === 'error' &&
              entry.text.includes('timer boom'),
          ),
        ).toBe(true)
      },
      { timeout: 2_000, interval: 10 },
    )
    expect(await manager.call('normal', 'ping', [1], 'call')).toEqual({ pong: 1 })
    expect(state(manager, 'normal')).toMatchObject({ state: 'active', crashes: 0, reason: null })
  })

  it('treats deep recursion as an error of the plugin, not a crash', async () => {
    const { manager, wake } = setup()
    await wake('deep', `exports.dive = function dive() { return dive() + 1 }; exports.ok = () => 1`)
    expect(await code(manager.call('deep', 'dive', [], 'call'))).toBe('failed')
    expect(await manager.call('deep', 'ok', [], 'call')).toBe(1)
  })
})

describe('crashes', () => {
  it('disables a plugin after three crashes in a minute until it is enabled', async () => {
    const { manager, wake, statuses, clock } = setup()
    await wake('calm', HELPERS)
    for (let crash = 1; crash <= 3; crash++) {
      await wake('flaky', HELPERS)
      expect(await code(manager.call('flaky', 'loop', [], 'call'))).toBe('crashed')
      clock.now += 1000
      expect(state(manager, 'flaky')?.crashes).toBe(crash)
    }
    expect(state(manager, 'flaky')).toMatchObject({ state: 'disabled', reason: 'deadline' })
    expect(statuses.at(-1)).toContainEqual({
      id: 'flaky',
      state: 'disabled',
      crashes: 3,
      reason: 'deadline',
    })
    expect(await code(wake('flaky', HELPERS))).toBe('disabled')
    expect(await code(manager.call('flaky', 'ping', [], 'call'))).toBe('disabled')
    expect(await manager.call('calm', 'ping', [1], 'call')).toEqual({ pong: 1 })
    manager.enable('flaky')
    expect(state(manager, 'flaky')).toMatchObject({ state: 'idle', crashes: 0, reason: null })
    await wake('flaky', HELPERS)
    expect(await manager.call('flaky', 'ping', [3], 'call')).toEqual({ pong: 3 })
  })

  it('does not disable a plugin whose crashes are more than a minute apart', async () => {
    const { manager, wake, clock } = setup()
    for (let crash = 0; crash < 4; crash++) {
      await wake('rare', HELPERS)
      expect(await code(manager.call('rare', 'loop', [], 'call'))).toBe('crashed')
      clock.now += 40_000
    }
    expect(state(manager, 'rare')?.state).toBe('idle')
  })

  it('keeps a restored plugin disabled', async () => {
    const { manager, wake } = setup()
    manager.restore([{ id: 'old', reason: 'memory' }])
    expect(await code(wake('old', HELPERS))).toBe('disabled')
    expect(state(manager, 'old')).toMatchObject({ state: 'disabled', reason: 'memory' })
  })
})
