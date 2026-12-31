import { describe, expect, it, vi } from 'vitest'
import { FakeAppServer, threadResponse, turn } from '../testing/fake-app-server'
import { CodexConnection, type CodexConnectionTimings } from './connection'
import { McpStartup } from './mcp-status'
import type { McpServerStatus } from './protocol'
import {
  ensureResumedKettuMcp,
  inspectResumedKettuMcp,
  logMcpStartupFailure,
  sessionConfig,
} from './resume-mcp'

const serverStatus = (name: string, overrides: Partial<McpServerStatus> = {}): McpServerStatus => ({
  name,
  runtimeStatus: 'connected',
  tools: { report_step: {} },
  toolsError: null,
  authStatus: 'bearerToken',
  ...overrides,
})

describe('[resume budget] Codex MCP verification', () => {
  const threadId = 'resumed'
  const mcpServers = [
    { type: 'http' as const, name: 'kettu', url: 'http://127.0.0.1:9/mcp', headers: [] },
  ]
  const missing = { data: [], nextCursor: null }

  async function restoring(
    run: (server: FakeAppServer, connection: CodexConnection) => Promise<void>,
    timings?: CodexConnectionTimings,
  ) {
    const server = new FakeAppServer()
    const connection = new CodexConnection(
      server.transport,
      { traffic: () => {}, account: () => {}, ignored: () => {}, log: () => {} },
      null,
      timings,
    )
    server.on('config/read', () => ({ config: {}, layers: [] }))
    await connection.initialize('1.2.3')
    vi.useFakeTimers()
    try {
      await run(server, connection)
    } finally {
      connection.close()
      vi.useRealTimers()
    }
  }

  it.each(['first page', 'next page', 'unsubscribe', 'retry', 'second check'])(
    'keeps the restored thread when %s stalls within one shared deadline',
    async (phase) => {
      await restoring(async (server, connection) => {
        const listed = Promise.withResolvers<void>()
        const firstPage = Promise.withResolvers<void>()
        const late = Promise.withResolvers<unknown>()
        server.on('mcpServerStatus/list', async () => {
          if (server.sent('mcpServerStatus/list').length > 1) return late.promise
          listed.resolve()
          if (phase === 'first page') return late.promise
          await firstPage.promise
          return phase === 'next page'
            ? { data: [serverStatus('other')], nextCursor: 'next' }
            : missing
        })
        server.on('thread/unsubscribe', () =>
          phase === 'unsubscribe' ? late.promise : { status: 'notLoaded' },
        )
        server.on('thread/resume', () =>
          phase === 'retry' && server.sent('thread/resume').length > 1
            ? late.promise
            : threadResponse(threadId),
        )
        const done = vi.fn()
        void connection.resumeSession(threadId, '/project', { mcpServers }).then(done, done)
        await listed.promise
        await vi.advanceTimersByTimeAsync(4_000)
        expect(done).not.toHaveBeenCalled()
        firstPage.resolve()
        await vi.advanceTimersByTimeAsync(1_001)
        expect(done).toHaveBeenCalledWith(expect.objectContaining({ modelProvider: 'openai' }))
        const retried = phase === 'retry' || phase === 'second check'
        const pages = phase === 'next page' || phase === 'second check' ? 2 : 1
        expect(server.sent('mcpServerStatus/list')).toHaveLength(pages)
        const probes = server.sent('config/read').length
        await vi.advanceTimersByTimeAsync(30_000)
        expect(server.sent('config/read')).toHaveLength(probes)
        late.resolve(phase === 'retry' ? threadResponse(threadId) : missing)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(server.sent('thread/resume')).toHaveLength(retried ? 2 : 1)
        expect(server.sent('thread/unsubscribe')).toHaveLength(
          phase === 'unsubscribe' || retried ? 1 : 0,
        )
        expect(server.sent('mcpServerStatus/list')).toHaveLength(pages)
        expect(connection.isClosed).toBe(false)
      })
    },
  )

  it('still recovers a missing server after a short startup grace period', async () => {
    await restoring(
      async (server, connection) => {
        const listed = Promise.withResolvers<void>()
        const starting = serverStatus('kettu', { runtimeStatus: 'starting', tools: {} })
        server.on('mcpServerStatus/list', () => {
          listed.resolve()
          const count = server.sent('mcpServerStatus/list').length
          if (count === 1) return { data: [starting], nextCursor: null }
          return count === 2 ? missing : { data: [serverStatus('kettu')], nextCursor: null }
        })
        server.on('thread/unsubscribe', () => ({ status: 'notLoaded' }))
        const resumed = connection.resumeSession(threadId, '/project', { mcpServers })
        await listed.promise
        await vi.advanceTimersByTimeAsync(51)
        await resumed
        expect(server.sent('thread/unsubscribe')).toHaveLength(1)
        expect(server.sent('thread/resume')).toHaveLength(2)
        expect(server.sent('mcpServerStatus/list')).toHaveLength(3)
      },
      { kettuMcpStartupWaitMs: 50 },
    )
  })

  it('settles a stopped replay before the list arrives and permits reopening', async () => {
    await restoring(async (server, connection) => {
      const listed = Promise.withResolvers<void>()
      const late = Promise.withResolvers<unknown>()
      server.on('mcpServerStatus/list', () => {
        listed.resolve()
        return late.promise
      })
      const abort = new AbortController()
      const done = vi.fn()
      const options = { mcpServers, signal: abort.signal }
      void connection.loadSession(threadId, '/project', options).then(done, done)
      await listed.promise
      abort.abort()
      await vi.advanceTimersByTimeAsync(1)
      expect(done).toHaveBeenCalledOnce()
      server.on('mcpServerStatus/list', () => ({ data: [serverStatus('kettu')], nextCursor: null }))
      await connection.resumeSession(threadId, '/project', { mcpServers })
      late.resolve(missing)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(server.sent('thread/unsubscribe')).toHaveLength(0)
      expect(server.sent('thread/resume')).toHaveLength(2)
    })
  })

  it.each(['thread/status/changed', 'turn/started'])(
    'does not unsubscribe after %s reports new work during the list request',
    async (method) => {
      await restoring(async (server, connection) => {
        server.on('mcpServerStatus/list', () => {
          const status = { type: 'active', activeFlags: [] }
          server.notify(
            method,
            method === 'turn/started' ? { threadId, turn: turn('t') } : { threadId, status },
          )
          return missing
        })
        server.on('thread/unsubscribe', () => ({ status: 'notLoaded' }))
        await connection.resumeSession(threadId, '/project', { mcpServers })
        expect(server.sent('thread/unsubscribe')).toHaveLength(0)
        expect(server.sent('thread/resume')).toHaveLength(1)
      })
    },
  )
})

describe('codex resume-mcp helpers (#11236)', () => {
  it('tracks the resolved kettu MCP server key including collision renames', () => {
    const kettu = {
      type: 'http' as const,
      name: 'kettu',
      url: 'http://127.0.0.1:9/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer tok' }],
      autoAllow: ['report_step'],
    }
    const plain = sessionConfig('/project', { mcpServers: [kettu] })
    expect(plain.kettuMcpName).toBe('kettu')

    const renamed = sessionConfig('/project', { mcpServers: [kettu] }, ['/project'], {
      names: new Set(['kettu']),
      enabled: new Set(['kettu']),
      transports: new Map([['kettu', { command: 'kettu-mcp-bridge' }]]),
      computerUsePlugins: new Set(),
      own: new Set(['kettu']),
      ownPlugins: new Set(),
    })
    expect(renamed.kettuMcpName).toBe('kettu-kettu')
    const numbered = sessionConfig('/project', {
      mcpServers: [kettu, { ...kettu, name: 'docs' }, { ...kettu, name: 'linear' }],
      projectServers: ['kettu', 'kettu-kettu', 'docs', 'docs-yuyu', 'linear'],
    })
    expect(numbered.kettuMcpName).toBe('kettu-kettu-2')
    expect([...numbered.dynamicMcpServers]).toEqual(['kettu-kettu-2', 'docs-yuyu-2', 'linear-yuyu'])
    expect(sessionConfig('/project', {}).kettuMcpName).toBeNull()
  })

  it('logs failed and cancelled MCP startup status notifications', () => {
    const logs: Array<[string, string]> = []
    const log = (level: 'info' | 'warn' | 'error', message: string) => {
      logs.push([level, message])
    }
    logMcpStartupFailure({ threadId: 'thr-1', name: 'kettu', status: 'ready', error: null }, log)
    logMcpStartupFailure({ threadId: 'thr-1', name: 'kettu', status: 'starting', error: null }, log)
    logMcpStartupFailure(
      { threadId: 'thr-1', name: 'kettu', status: 'failed', error: 'HTTP 503' },
      log,
    )
    logMcpStartupFailure({ threadId: null, name: 'kettu', status: 'cancelled', error: null }, log)
    expect(logs).toEqual([
      ['warn', 'Codex MCP server "kettu" failed on thread thr-1: HTTP 503'],
      ['warn', 'Codex MCP server "kettu" cancelled: unknown error'],
    ])
  })

  it('classifies missing, failed, disabled, toolsError, starting, and connected kettu servers', () => {
    expect(inspectResumedKettuMcp('kettu', [serverStatus('kettu')], null)).toEqual({ kind: 'ok' })
    expect(
      inspectResumedKettuMcp('kettu', [serverStatus('kettu', { runtimeStatus: 'starting' })], null),
    ).toEqual({ kind: 'starting' })
    expect(inspectResumedKettuMcp('kettu', [serverStatus('fastctx')], null)).toMatchObject({
      kind: 'unhealthy',
      reason: 'missing',
    })
    expect(inspectResumedKettuMcp('kettu', [], null)).toMatchObject({
      kind: 'unhealthy',
      reason: 'missing',
    })
    expect(
      inspectResumedKettuMcp(
        'kettu',
        [serverStatus('kettu', { runtimeStatus: 'failed', toolsError: 'connection refused' })],
        null,
      ),
    ).toEqual({ kind: 'unhealthy', reason: 'failed', detail: 'connection refused' })
    expect(
      inspectResumedKettuMcp(
        'kettu',
        [serverStatus('kettu', { runtimeStatus: 'connected', toolsError: '401 Unauthorized' })],
        null,
      ),
    ).toEqual({ kind: 'unhealthy', reason: 'toolsError', detail: '401 Unauthorized' })
    expect(
      inspectResumedKettuMcp('kettu', [serverStatus('kettu')], {
        status: 'failed',
        error: 'handshake reset',
        reauthenticate: false,
        version: 2,
      }),
    ).toEqual({ kind: 'unhealthy', reason: 'failed', detail: 'handshake reset' })
  })

  it('waits when kettu is starting and recovers without retrying once it becomes ready', async () => {
    const startup = new McpStartup()
    const beforeStartupVersion = startup.version()
    let calls = 0
    const logs: Array<[string, string]> = []
    const retryResume = vi.fn(async () => threadResponse('thr-1'))
    const unsubscribe = vi.fn(async () => ({ status: 'unsubscribed' }))
    const response = threadResponse('thr-1')

    const result = await ensureResumedKettuMcp({
      threadId: 'thr-1',
      kettuMcpName: 'kettu',
      response,
      beforeStartupVersion,
      startup,
      listMcpServers: async () => {
        calls += 1
        if (calls === 1) {
          setTimeout(() => {
            startup.record({ threadId: 'thr-1', name: 'kettu', status: 'ready', error: null })
          }, 0)
          return [serverStatus('kettu', { runtimeStatus: 'starting', tools: {} })]
        }
        return [serverStatus('kettu')]
      },
      unsubscribe,
      waitClosed: async () => {},
      retryResume,
      isClosed: () => false,
      log: (level, message) => logs.push([level, message]),
      startupWaitMs: 500,
      closeWaitMs: 10,
    })

    expect(result).toBe(response)
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(retryResume).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })

  it('does not unsubscribe an active thread when kettu MCP is missing, and still logs a warning', async () => {
    const startup = new McpStartup()
    const logs: Array<[string, string]> = []
    const unsubscribe = vi.fn(async () => ({ status: 'unsubscribed' }))
    const retryResume = vi.fn(async () => threadResponse('thr-active'))
    const active = threadResponse('thr-active')
    active.thread.status = { type: 'active', activeFlags: [] }

    const result = await ensureResumedKettuMcp({
      threadId: 'thr-active',
      kettuMcpName: 'kettu',
      response: active,
      beforeStartupVersion: startup.version(),
      startup,
      listMcpServers: async () => [serverStatus('fastctx')],
      unsubscribe,
      waitClosed: async () => {},
      retryResume,
      isClosed: () => false,
      log: (level, message) => logs.push([level, message]),
      closeWaitMs: 10,
    })

    expect(result).toBe(active)
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(retryResume).not.toHaveBeenCalled()
    expect(logs).toEqual([
      ['warn', expect.stringContaining('skipping reload while thread is active')],
    ])
  })
})
