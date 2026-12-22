import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it, vi } from 'vitest'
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

describe('plugin host port failures', () => {
  it('clears a forwarded call when sending it to the agent host fails', async () => {
    const service = serviceFor(`exports.run = () => kettu.call('agent.echo').catch(() => 'caught')`)
    const port = new TestPort((message) => message.type === 'function-call')
    service.connect(port)

    try {
      await expect(
        port.request({ type: 'activate', requestId: 1, plugin: plugin(), trigger: 'event:test' }),
      ).resolves.toMatchObject({ type: 'answer', requestId: 1, result: null })

      vi.useFakeTimers()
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
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 50)),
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
})
