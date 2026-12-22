import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LOG_LIMITS, redactLogText } from '@shared/log/process-log'
import { REDACTED } from '@shared/log/redact'
import type { AgentToPluginHost, PluginHostToAgent, PluginScript } from '@shared/plugin-host'
import type { PortChannel } from '@shared/port-channel'
import { loadEngine, type Engine } from './engine'
import type { EnvironmentLimits } from './environment'
import { createPluginService } from './start'

class TestPort implements PortChannel<PluginHostToAgent> {
  readonly messages: PluginHostToAgent[] = []
  private listener: ((data: unknown) => void) | null = null
  private closeListener: (() => void) | null = null
  private readonly waiters = new Map<number, (message: PluginHostToAgent) => void>()

  constructor(private readonly failSend: (message: PluginHostToAgent) => boolean = () => false) {}

  send(message: PluginHostToAgent): void {
    if (this.failSend(message)) throw new Error('Could not serialize the message')
    this.messages.push(message)
    if (message.type === 'answer') this.waiters.get(message.requestId)?.(message)
  }

  onMessage(listener: (data: unknown) => void): void {
    this.listener = listener
  }

  onClose(listener: () => void): void {
    this.closeListener = listener
  }

  close(): void {
    this.closeListener?.()
  }

  receive(message: unknown): void {
    this.listener?.(message)
  }

  request(message: Extract<AgentToPluginHost, { requestId: number }>): Promise<PluginHostToAgent> {
    return new Promise((resolve) => {
      this.waiters.set(message.requestId, resolve)
      this.listener?.(message)
    })
  }
}

let engine: Engine

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  engine = await loadEngine(new Uint8Array(await readFile(wasm)))
})

function serviceFor(source: string, limits: Partial<EnvironmentLimits> = {}) {
  const scripts = new Map([['/plugin.js', source]])
  return createPluginService({
    engine,
    readScript: async (path) => {
      const script = scripts.get(path)
      if (script === undefined) throw new Error('Script not found')
      return script
    },
    log: () => {},
    limits: { memoryBytes: 16 * 1024 * 1024, ...limits },
  })
}

function plugin(): PluginScript {
  return { id: 'test-plugin', scriptPath: '/plugin.js', activation: ['event:test'] }
}

describe('the secrets the agent host names', () => {
  const secret = 'fixture-value-12345'
  const name = (values: unknown, pluginId = 'test-plugin'): unknown => ({
    type: 'log-secrets',
    pluginId,
    values,
  })

  it('masks what each plugin holds now, in place of what it held before', () => {
    const service = serviceFor('')
    const port = new TestPort()
    service.connect(port)
    port.receive(name([secret, 7, 'second-value-6789']))
    port.receive(name(['other-value-12345'], 'other-plugin'))
    port.receive(name(['refused-value-123'], '../plugin'))
    port.receive(name('refused-value-123'))
    expect(redactLogText(`${secret} second-value-6789 other-value-12345`)).toBe(
      `${REDACTED} ${REDACTED} ${REDACTED}`,
    )
    expect(redactLogText('refused-value-123')).toBe('refused-value-123')
    port.receive(name(['second-value-6789']))
    expect(redactLogText(`${secret} second-value-6789`)).toBe(`${secret} ${REDACTED}`)
    port.receive(name([]))
    expect(redactLogText('second-value-6789 other-value-12345')).toBe(
      `second-value-6789 ${REDACTED}`,
    )
    service.stop()
  })

  it.each(['closes', 'is replaced', 'stops with the service'])(
    'masks none of them once the port %s',
    (how) => {
      const service = serviceFor('')
      const port = new TestPort()
      service.connect(port)
      port.receive(name([secret]))
      expect(redactLogText(secret)).toBe(REDACTED)
      if (how === 'closes') port.close()
      else {
        // The end that closes a port may never be told.
        port.close = () => {}
        if (how === 'is replaced') service.connect(new TestPort())
        else service.stop()
      }
      expect(redactLogText(secret)).toBe(secret)
      service.stop()
    },
  )
})

describe('plugin host port failures', () => {
  it('clears a forwarded call when sending it to the agent host fails', async () => {
    const service = serviceFor(`exports.run = () => kettu.call('agent.echo').catch(() => 'caught')`)
    const port = new TestPort((message) => message.type === 'function-call')
    service.connect(port)

    try {
      await expect(
        port.request({ type: 'activate', requestId: 1, plugin: plugin(), trigger: 'event:test' }),
      ).resolves.toMatchObject({ type: 'answer', requestId: 1, result: null })

      // The scripts' turns come with setImmediate, which stays real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await expect(
        port.request({
          type: 'call',
          requestId: 2,
          pluginId: 'test-plugin',
          name: 'run',
          args: [],
          deadline: 'call',
        }),
      ).resolves.toMatchObject({ type: 'answer', requestId: 2, result: 'caught' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      service.stop()
      vi.useRealTimers()
    }
  })

  it('returns an error when sending a successful result fails', async () => {
    const service = serviceFor(`exports.run = () => 1`)
    const port = new TestPort(
      (message) => message.type === 'answer' && message.requestId === 2 && 'result' in message,
    )
    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown): void => {
      unhandled.push(error)
    }
    process.on('unhandledRejection', onUnhandled)
    service.connect(port)

    try {
      await expect(
        port.request({ type: 'activate', requestId: 1, plugin: plugin(), trigger: 'event:test' }),
      ).resolves.toMatchObject({ type: 'answer', requestId: 1, result: null })

      const response = await Promise.race([
        port.request({ type: 'activate', requestId: 2, plugin: plugin(), trigger: 'event:test' }),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1000)),
      ])
      expect(response).toMatchObject({
        type: 'answer',
        requestId: 2,
        error: { code: 'failed', message: 'Could not serialize the message' },
      })
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      service.stop()
    }
  })

  it('keeps no arguments while it waits for the agent host', async () => {
    const service = serviceFor(`exports.run = () => { kettu.call('agent.echo', { a: 1 }) }`)
    let args: WeakRef<unknown[]> | null = null
    const port = new TestPort((message) => {
      if (message.type === 'function-call') args = new WeakRef(message.args)
      return false
    })
    service.connect(port)

    try {
      await port.request({
        type: 'activate',
        requestId: 1,
        plugin: plugin(),
        trigger: 'event:test',
      })
      await port.request({
        type: 'call',
        requestId: 2,
        pluginId: 'test-plugin',
        name: 'run',
        args: [],
        deadline: 'call',
      })
      await vi.waitFor(() => expect(args).not.toBeNull())
      port.messages.length = 0
      await new Promise((resolve) => setImmediate(resolve))
      setFlagsFromString('--expose-gc')
      runInNewContext('gc')()
      expect(args!.deref()).toBeUndefined()
    } finally {
      service.stop()
    }
  })

  it('tells why it stopped a plugin whose log lines are used up', async () => {
    const service = serviceFor(`exports.run = () => {
      for (let i = 0; i < 2 * ${LOG_LIMITS.linesPerMinute}; i++) console.log(i)
      kettu.call('a'.repeat(257))
    }`)
    const port = new TestPort()
    service.connect(port)

    try {
      await port.request({
        type: 'activate',
        requestId: 1,
        plugin: plugin(),
        trigger: 'event:test',
      })
      await port.request({
        type: 'call',
        requestId: 2,
        pluginId: 'test-plugin',
        name: 'run',
        args: [],
        deadline: 'call',
      })
      const lines = port.messages.filter((message) => message.type === 'log')
      expect(lines).toHaveLength(LOG_LIMITS.linesPerMinute + 1)
      expect(lines.at(-1)).toMatchObject({
        text: 'It exceeded its host call limit and was stopped',
        source: 'host',
      })
    } finally {
      service.stop()
    }
  })
})
