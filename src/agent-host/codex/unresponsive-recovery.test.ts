import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAccount } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import type { ExitInfo, SpawnedAgent } from '../agent-process'
import { AgentManager } from '../agents'
import { AGENT_TIMINGS, type AgentSessionHooks } from '../agent-manager/deps'
import { CODEX } from '../agents/codex'
import type { Detection } from '../catalog'
import type { AgentConnection, AgentInit, ConnectionHooks } from '../connection'
import { Diagnostics } from '../diagnostics'
import { extractStderrSummary, formatExitReason } from '../exit-reason'
import { setLocale } from '../i18n'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents, SessionManagerDeps } from '../sessions/deps'
import { EnvironmentService } from '../shell-env'
import { JsonFile, parseSessionsFile, returnedFile, type SessionsFile } from '../storage'
import { SystemProxyEnv } from '../system-proxy-env'
import { FakeAppServer, FakeRpcError, threadResponse, turn } from '../testing/fake-app-server'
import * as usage from '../vendor-usage/codex'
import { hostSettings } from '../../main/settings-schema'
import { CodexConnection } from './connection'
import { codexFatalRuntimeStderr } from './fatal-stderr'
import { RpcPeer } from './rpc'

const tempDirs: string[] = []

async function tempFolder(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  setLocale('en')
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeSettings(overrides: Partial<HostSettings> = {}): HostSettings {
  return {
    ...hostSettings(DEFAULT_SETTINGS, 'en'),
    ...overrides,
  }
}

function availableBinaryDetection(program: string): Detection {
  return {
    state: 'available',
    spec: {
      command: program,
      args: ['app-server'],
      env: {},
      shell: false,
      display: { command: program, args: ['app-server'], env: {} },
    },
    adapter: null,
  }
}

function connectionHooks() {
  const accounts: AgentAccount[] = []
  const logs: string[] = []
  const unresponsive: string[] = []
  const hooks: ConnectionHooks = {
    traffic: () => {},
    account: (account) => accounts.push(account),
    ignored: () => {},
    unresponsive: (reason) => {
      unresponsive.push(reason)
      return true
    },
    log: (_level, message) => logs.push(message),
  }
  return { hooks, accounts, logs, unresponsive }
}

describe('codexFatalRuntimeStderr', () => {
  it('detects Windows Tokio I/O driver panics and fatal runtime errors while ignoring rmcp logs', () => {
    const rmcpErr =
      '\x1b[2m2026-12-21T14:14:30.623104Z\x1b[0m \x1b[31mERROR\x1b[0m rmcp::transport::worker: worker quit with fatal: Transport channel closed, when AuthRequired(AuthRequiredError { www_authenticate_header: "Bearer" })\n'
    expect(codexFatalRuntimeStderr(rmcpErr)).toBeNull()

    const panicLine1 =
      "thread 'tokio-rt-worker' (77212) panicked at C:\\Users\\runneradmin\\.cargo\\registry\\src\\index.crates.io-1949cf8c6b5b557f\\tokio-1.52.3\\src\\runtime\\io\\driver.rs:196:23:\n"
    const panicLine2 =
      'unexpected error when polling the I/O driver: Os { code: 1450, kind: Uncategorized, message: "Insufficient system resources exist to complete the requested service." }\n'

    expect(codexFatalRuntimeStderr(panicLine1)).toBe('Tokio runtime panicked')
    expect(codexFatalRuntimeStderr(panicLine2)).toBe('Tokio I/O driver panicked')
    expect(codexFatalRuntimeStderr(rmcpErr + panicLine1 + panicLine2)).toBe(
      'Tokio I/O driver panicked',
    )
    expect(codexFatalRuntimeStderr('fatal runtime error: failed to initiate panic\n')).toBe(
      'fatal runtime error',
    )

    // Rust panic lines without the word "error" still surface in stderr summaries.
    const summary = extractStderrSummary("thread 'tokio-rt-worker' panicked at driver.rs:196:23\n")
    expect(summary?.summary).toContain('panicked')
  })
})

describe('RpcPeer AbortSignal cancellation', () => {
  it('rejects aborted requests, clears pending state, and ignores late server answers', async () => {
    const server = new FakeAppServer()
    const peer = new RpcPeer(server.transport.stream, {
      notification: () => {},
      request: async () => ({}),
      traffic: () => {},
      log: () => {},
    })

    let releaseFirst!: (value: unknown) => void
    server.on('slow/method', () => new Promise((resolve) => (releaseFirst = resolve)))
    server.on('fast/method', () => ({ ok: true }))

    const abort = new AbortController()
    const first = peer.request('slow/method', undefined, undefined, abort.signal)
    abort.abort(new Error('probe timed out'))
    await expect(first).rejects.toThrow('probe timed out')

    // Late answer for the aborted request must not break subsequent RPCs.
    releaseFirst({ late: true })
    await expect(peer.request('fast/method')).resolves.toEqual({ ok: true })
    peer.close()
  })
})

describe('Codex liveness when the host falls behind', () => {
  let server: FakeAppServer
  let connection: CodexConnection
  let h: ReturnType<typeof connectionHooks>
  let lag: number

  beforeEach(async () => {
    server = new FakeAppServer()
    h = connectionHooks()
    connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    // Advance elapsed time independently of when the host gets to run its timers.
    lag = 0
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + lag)
  })

  afterEach(() => {
    connection.close()
    vi.mocked(performance.now).mockRestore()
    vi.useRealTimers()
  })

  it('accepts the probe reply on the first read after the timeout callback', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.on('config/read', () => reply.promise)
    const probe = connection.probeLiveness()
    await vi.advanceTimersByTimeAsync(0)
    lag = 20_000
    vi.advanceTimersByTime(10_000)
    await nextTurn()
    reply.resolve({ config: {} })
    expect(await probe).toBe(true)
    expect(server.sent('config/read')).toHaveLength(1)
  })

  it('counts another thread read after the probe timer fires', async () => {
    server.on('config/read', () => new Promise(() => {}))
    const probe = connection.probeLiveness()
    await vi.advanceTimersByTimeAsync(0)
    // The data is queued before the deadline but the timer runs before the next read.
    const input = nextTurn().then(() =>
      server.notify('turn/started', { threadId: 'other', turn: turn('other') }),
    )
    vi.advanceTimersByTime(10_000)
    await input
    expect(await probe).toBe(true)
  })

  it('counts a legacy server reply first read at the probe deadline', async () => {
    const config = Promise.withResolvers<unknown>()
    server.on('config/read', () => config.promise)
    server.on('account/read', () => new Promise(() => {}))
    const probe = connection.probeLiveness()
    await vi.advanceTimersByTimeAsync(0)
    const input = nextTurn().then(() =>
      config.reject(new FakeRpcError(-32601, 'method not found: config/read')),
    )
    vi.advanceTimersByTime(10_000)
    await input
    expect(await probe).toBe(true)
  })

  it('retries late probes with a full window until one runs on time', async () => {
    server.on('config/read', () => new Promise(() => {}))
    const finished = vi.fn()
    const probe = connection.probeLiveness().then(finished)
    for (const [i, pause] of [20_000, 1_000].entries()) {
      lag += pause
      vi.advanceTimersByTime(10_000)
      await nextTurn()
      await nextTurn()
      expect(finished).not.toHaveBeenCalled()
      expect(server.sent('config/read')).toHaveLength(i + 2)
    }
    await vi.advanceTimersByTimeAsync(9_999)
    expect(finished).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await probe
    expect(finished).toHaveBeenCalledWith(false)
  })

  it('skips a late stall warning when the original reply is ready to read', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.on('account/rateLimits/read', () => reply.promise)
    const reading = connection.request('account/rateLimits/read')
    await vi.advanceTimersByTimeAsync(0)
    lag = 20_000
    vi.advanceTimersByTime(15_000)
    await nextTurn()
    reply.resolve({ rateLimits: {} })
    await reading
    await nextTurn()
    expect(server.sent('config/read')).toHaveLength(0)
    expect(h.unresponsive).toEqual([])
  })

  it('reads a queued sign-in answer before a late warning can report network trouble', async () => {
    const account = Promise.withResolvers<unknown>()
    const trouble = vi.fn()
    h.hooks.networkTrouble = trouble
    server.on('account/read', () => account.promise)
    server.on('config/read', () => ({ config: {} }))
    const opening = connection.newSession('/tmp/work').catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    lag = 20_000
    vi.advanceTimersByTime(15_000)
    await nextTurn()
    account.resolve({ requiresOpenaiAuth: true, account: null })
    expect(await opening).toMatchObject({ kind: 'auth_required' })
    await nextTurn()
    expect(server.sent('config/read')).toHaveLength(0)
    expect(trouble).not.toHaveBeenCalled()
  })

  it('shares one timeout and reports a silent server once at the usual deadline', async () => {
    server.on('account/rateLimits/read', () => new Promise(() => {}))
    server.on('config/read', () => new Promise(() => {}))
    const read = () => connection.request('account/rateLimits/read').catch(() => {})
    const pending = [read(), read()]
    await vi.advanceTimersByTimeAsync(24_999)
    expect(server.sent('config/read')).toHaveLength(1)
    expect(h.unresponsive).toEqual([])
    vi.advanceTimersByTime(1)
    await nextTurn()
    await nextTurn()
    expect(h.unresponsive).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(h.unresponsive).toHaveLength(1)
    connection.close()
    await Promise.all(pending)
  })
})

describe('CodexConnection liveness probing on stalled control-plane RPCs', () => {
  it('keeps traffic that arrived before an older server declined the local probe', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    server.on('config/read', () => {
      server.notify('turn/started', { threadId: 'other', turn: { id: 'turn' } })
      throw new FakeRpcError(-32601, 'method not found: config/read')
    })
    server.on('account/read', () => new Promise(() => {}))
    vi.useFakeTimers()
    try {
      const probing = connection.probeLiveness()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await probing).toBe(true)
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('honors an auth_required response at 17s before the probe answers at 20s', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    const account = Promise.withResolvers<unknown>()
    const config = Promise.withResolvers<unknown>()
    server.on('account/read', () => account.promise)
    server.on('config/read', () => config.promise)
    vi.useFakeTimers()
    try {
      const opening = connection.newSession('/tmp/work').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(17_000)
      expect(server.sent('config/read')).toEqual([{ includeLayers: false }])
      account.resolve({ account: null, requiresOpenaiAuth: true })
      await vi.advanceTimersByTimeAsync(3_000)
      config.resolve({ config: {} })
      expect(await opening).toMatchObject({ kind: 'auth_required' })
      expect(server.sent('thread/start')).toHaveLength(0)
      expect(h.unresponsive).toEqual([])
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('keeps a sign-in reply at 12s when the local probe cannot answer until 21s', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    const before = h.accounts.length
    const account = Promise.withResolvers<unknown>()
    const config = Promise.withResolvers<unknown>()
    server.on('account/read', () => account.promise)
    server.on('config/read', () => config.promise)
    vi.useFakeTimers()
    try {
      const opening = connection.newSession('/tmp/work').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(12_000)
      account.resolve({ account: { type: 'apiKey' }, requiresOpenaiAuth: true })
      await vi.advanceTimersByTimeAsync(9_000)
      config.resolve({ config: {} })
      expect(h.unresponsive).toEqual([])
      expect(h.accounts).toHaveLength(before + 1)
      expect(await opening).toMatchObject({ sessionId: 'thread-1' })
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('probes at 15s and opens immediately when only the account read hangs', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    server.on('account/read', () => new Promise(() => {}))
    server.on('config/read', () => ({ config: {} }))
    vi.useFakeTimers()
    try {
      const opening = connection.newSession('/tmp/work').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(14_999)
      expect(server.sent('config/read')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(await opening).toMatchObject({ sessionId: 'thread-1' })
      expect(server.sent('config/read')).toEqual([
        { includeLayers: false },
        { includeLayers: true, cwd: '/tmp/work' },
      ])
      expect(h.unresponsive).toEqual([])
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('keeps a busy server and probes again after another thread stops streaming', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()

    let reply!: (value: unknown) => void
    server.on('account/rateLimits/read', () => new Promise(() => {}))
    server.on('config/read', () => new Promise((resolve) => (reply = resolve)))
    vi.useFakeTimers()
    const limits = connection.readLimits()
    try {
      await vi.advanceTimersByTimeAsync(15_000)
      expect(server.sent('config/read')).toHaveLength(1)
      const firstReply = reply
      for (let i = 0; i < 10; i++) {
        server.notify('item/agentMessage/delta', {
          threadId: 'other',
          turnId: 'turn',
          itemId: 'message',
          delta: 'text',
        })
        await vi.advanceTimersByTimeAsync(1_000)
      }
      expect(h.unresponsive).toEqual([])
      expect(connection.isClosed).toBe(false)
      await vi.advanceTimersByTimeAsync(14_999)
      expect(server.sent('config/read')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(server.sent('config/read')).toHaveLength(2)

      // The expired probe's reply cannot answer the next probe.
      firstReply({ config: {} })
      await vi.advanceTimersByTimeAsync(9_999)
      expect(h.unresponsive).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(h.unresponsive).toHaveLength(1)
      expect(h.unresponsive[0]).toContain('account/rateLimits/read')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(h.unresponsive).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      connection.close()
      await expect(limits).rejects.toThrow(/closed/i)
    }
  })

  it('opens a session when another thread is active during the legacy sign-in probe', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      accountReadTimeoutMs: 30,
      livenessTimeoutMs: 40,
    })
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    server.on('config/read', () => {
      throw new FakeRpcError(-32601, 'method not found: config/read')
    })
    server.on('account/read', () => new Promise(() => {}))
    server.on('thread/start', () => threadResponse('thr-busy'))
    vi.useFakeTimers()
    try {
      const opening = connection.newSession('/tmp/work').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(30)
      expect(server.sent('account/read')).toHaveLength(3)
      server.notify('turn/started', { threadId: 'other', turn: { id: 'turn' } })
      await vi.advanceTimersByTimeAsync(40)
      expect(h.unresponsive).toEqual([])
      expect(await opening).toMatchObject({ sessionId: 'thr-busy' })
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('probes liveness when a control-plane RPC stalls and stays healthy when config/read answers', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      rpcStallProbeMs: 30,
      livenessTimeoutMs: 40,
    })
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()

    let resolveStart: ((value: unknown) => void) | null = null
    let probeReads = 0
    server.on('thread/start', () => new Promise((resolve) => (resolveStart = resolve)))
    server.on('config/read', () => {
      if (resolveStart !== null) probeReads++
      return { config: {} }
    })

    const opening = connection.newSession('/tmp/work')
    await vi.waitFor(() => {
      expect(resolveStart).not.toBeNull()
      expect(probeReads).toBeGreaterThanOrEqual(1)
    })
    expect(h.unresponsive).toEqual([])

    resolveStart!(threadResponse('thr-slow-1'))
    const opened = await opening
    expect(opened.sessionId).toBe('thr-slow-1')
    expect(h.unresponsive).toEqual([])
    connection.close()
  })

  it('reports unresponsive once when both a control-plane RPC and the liveness probe hang', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      rpcStallProbeMs: 25,
      livenessTimeoutMs: 30,
    })
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()

    // Wedge both thread/start and the subsequent liveness probes.
    server.on('thread/start', () => {
      server.on('config/read', () => new Promise(() => {}))
      return new Promise(() => {})
    })

    const opening = connection.newSession('/tmp/work')
    await vi.waitFor(() => {
      expect(h.unresponsive).toHaveLength(1)
    })
    expect(h.unresponsive[0]).toContain('thread/start')

    connection.close()
    await expect(opening).rejects.toThrow(/closed/i)
  })

  it('reports again after a report nothing acted on', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const answers = [false, true]
    const reports: string[] = []
    h.hooks.unresponsive = (reason) => {
      reports.push(reason)
      return answers.shift() ?? true
    }
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      rpcStallProbeMs: 10,
      livenessTimeoutMs: 10,
    })
    server.on('account/read', () => new Promise(() => {}))
    await connection.initialize('1.0.0')
    const reading = connection.readAuthStatus()

    await vi.waitFor(() => expect(reports).toHaveLength(2))
    // The second one was acted on, so it is the last.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(reports).toHaveLength(2)

    connection.close()
    await reading
  })

  it('falls back to account/read on older servers and deduplicates concurrent probes', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      rpcStallProbeMs: 0,
      livenessTimeoutMs: 40,
    })
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()

    let reads = 0
    server.on('config/read', () => {
      throw new FakeRpcError(-32601, 'method not found: config/read')
    })
    server.on('account/read', async () => {
      reads++
      await new Promise((resolve) => setTimeout(resolve, 15))
      throw new FakeRpcError(-32000, 'not signed in')
    })

    const [first, second] = await Promise.all([
      connection.probeLiveness(100),
      connection.probeLiveness(100),
    ])
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(server.sent('config/read')).toEqual([{ includeLayers: false }])
    expect(server.sent('account/read').at(-1)).toEqual({ refreshToken: false })
    expect(reads).toBe(1)

    // When the server stops answering account/read entirely, probeLiveness times out cleanly.
    server.on('account/read', () => new Promise(() => {}))
    expect(await connection.probeLiveness(25)).toBe(false)
    connection.close()
  })

  it('opens a session when account/read stalls but local config/read answers', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    let networkTroubleCalls = 0
    h.hooks.networkTrouble = () => {
      networkTroubleCalls++
    }
    server.on('config/read', () => ({ config: {} }))
    // Workspace routing discovery can hang account/read while app-server stays alive.
    server.on('account/read', () => new Promise(() => {}))
    server.on('thread/start', () => threadResponse('thr-proxy-ok'))
    const connection = new CodexConnection(server.transport, h.hooks, null, {
      rpcStallProbeMs: 25,
      livenessTimeoutMs: 40,
      accountReadTimeoutMs: 40,
    })
    try {
      await connection.initialize('1.0.0')
      await vi.waitFor(() => {
        expect(server.sent('config/read')).toContainEqual({ includeLayers: false })
        expect(networkTroubleCalls).toBe(1)
      })
      expect(server.sent('account/read')).toHaveLength(1)
      expect(h.unresponsive).toEqual([])

      const opened = await connection.newSession('/tmp/work')
      expect(opened.sessionId).toBe('thr-proxy-ok')
      expect(h.unresponsive).toEqual([])
      expect(networkTroubleCalls).toBe(2)
      expect(h.logs.some((msg) => /likely network or proxy stall/i.test(msg))).toBe(true)

      // Even an error proves the loop is alive. A missing response still times out.
      server.on('config/read', () => {
        throw new FakeRpcError(-32000, 'could not load config')
      })
      expect(await connection.probeLiveness()).toBe(true)
      expect(server.sent('account/read')).toHaveLength(2)
      server.on('config/read', () => new Promise(() => {}))
      expect(await connection.probeLiveness(25)).toBe(false)
    } finally {
      connection.close()
    }
  })
})

describe('Codex /status on a responsive server with stalled account requests', () => {
  it('counts a late status response as traffic during another probe without applying it', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const balances = vi.fn()
    h.hooks.balances = balances
    server.on('initialize', () => ({ userAgent: 'Codex/0.166.0' }))
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    const { sessionId } = await connection.newSession('/tmp/work')
    const limits = Promise.withResolvers<unknown>()
    server.on('account/rateLimits/read', () => limits.promise)
    server.on('config/read', () => new Promise(() => {}))
    vi.useFakeTimers()
    try {
      const status = connection.prompt(sessionId, [{ type: 'text', text: '/status' }])
      await vi.advanceTimersByTimeAsync(7_000)
      const probe = connection.probeLiveness()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await status).toMatchObject({ stopReason: 'end_turn' })
      limits.resolve({ rateLimits: { credits: { hasCredits: true, balance: '30' } } })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(await probe).toBe(true)
      expect(balances).not.toHaveBeenCalled()
      const quiet = connection.probeLiveness()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await quiet).toBe(false)
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })

  it('keeps the status deadline when the connection closes during local account lookup', async () => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    server.on('initialize', () => ({ userAgent: 'Codex/0.166.0' }))
    server.on('account/read', () => {
      throw new FakeRpcError(-32000, 'account unavailable')
    })
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    const { sessionId } = await connection.newSession('/tmp/work')
    server.on('account/read', () => ({
      account: { type: 'chatgpt', email: 'developer@example.com', planType: 'plus' },
      requiresOpenaiAuth: true,
    }))
    const lookup = vi.spyOn(usage, 'readCodexAccountId').mockReturnValue(new Promise(() => {}))
    vi.useFakeTimers()
    try {
      const finished = vi.fn()
      const status = connection.prompt(sessionId, [{ type: 'text', text: '/status' }])
      void status.then(finished, finished)
      await vi.advanceTimersByTimeAsync(0)
      expect(lookup).toHaveBeenCalledOnce()
      connection.close()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(finished).toHaveBeenCalledWith(expect.objectContaining({ kind: 'closed' }))
    } finally {
      lookup.mockRestore()
      vi.useRealTimers()
      connection.close()
    }
  })

  it.each([
    ['account/rateLimits/read', 'timeout'],
    ['account/read', 'timeout'],
    ['account/rateLimits/read', 'cancel'],
    ['account/read', 'cancel'],
  ])('releases the session after %s %s and ignores late replies', async (method, action) => {
    const server = new FakeAppServer()
    const h = connectionHooks()
    const balances = vi.fn()
    h.hooks.balances = balances
    // Keep local history out of the fake clock and exercise the uncached account path.
    server.on('initialize', () => ({ userAgent: 'Codex/0.166.0' }))
    server.on('config/read', () => ({ config: {} }))
    if (method === 'account/read') {
      server.on('account/read', () => {
        throw new FakeRpcError(-32000, 'account not available yet')
      })
    }
    const connection = new CodexConnection(server.transport, h.hooks, null)
    await connection.initialize('1.0.0')
    await connection.readAuthStatus()
    const { sessionId } = await connection.newSession('/tmp/work')
    const before = server.sent(method).length
    const accounts = h.accounts.length
    const stalled = Promise.withResolvers<unknown>()
    server.on(method, () => stalled.promise)
    vi.useFakeTimers()
    try {
      const finished = vi.fn()
      const status = connection.prompt(sessionId, [{ type: 'text', text: '/status' }])
      void status.then(finished, finished)
      await vi.advanceTimersByTimeAsync(0)
      expect(server.sent(method)).toHaveLength(before + 1)
      if (action === 'cancel') {
        await connection.cancel(sessionId)
        await vi.advanceTimersByTimeAsync(0)
      } else {
        await vi.advanceTimersByTimeAsync(9_999)
        expect(finished).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
      }
      expect(finished).toHaveBeenCalledWith(
        expect.objectContaining({ stopReason: action === 'cancel' ? 'cancelled' : 'end_turn' }),
      )

      const next = connection.prompt(sessionId, [{ type: 'text', text: 'continue' }])
      await vi.advanceTimersByTimeAsync(0)
      expect(server.sent('turn/start')).toHaveLength(1)
      stalled.resolve({
        account: { type: 'apiKey' },
        requiresOpenaiAuth: true,
        rateLimits: { limitId: 'codex', credits: { hasCredits: true, balance: '30' } },
      })
      server.notify('turn/started', { threadId: sessionId, turn: turn('turn-1') })
      server.notify('turn/completed', { threadId: sessionId, turn: turn('turn-1', 'completed') })
      expect(await next).toMatchObject({ stopReason: 'end_turn' })
      expect(h.accounts).toHaveLength(accounts)
      expect(balances).not.toHaveBeenCalled()
      expect(h.unresponsive).toEqual([])
      expect(connection.isClosed).toBe(false)
    } finally {
      vi.useRealTimers()
      connection.close()
    }
  })
})

describe('AgentManager Codex unresponsive and fatal panic recovery', () => {
  async function createCodexManagerHarness(
    options: {
      initialize?: () => Promise<void>
      readAccount?: (launch: number) => Promise<void>
      probes?: boolean
    } = {},
  ) {
    const root = await tempFolder('kettu-agents-codex-recovery-')
    const program = path.join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(program, '')
    await chmod(program, 0o755)
    const platform = process.platform === 'win32' ? 'win32' : process.platform
    const nodeRuntime = { command: process.execPath, env: {} }
    const env = new EnvironmentService({
      platform,
      nodeRuntime,
      baseEnv: { PATH: '', HOME: root, CODEX_HOME: path.join(root, '.codex') },
      resolve: async ({ baseEnv }) => ({
        env: baseEnv,
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
    })

    interface LaunchRecord {
      id: number
      httpsProxy: string | undefined
      stopped: boolean
      refuseStop: boolean
      closed: boolean
      probeAlive: boolean
      emitStderr: (text: string) => void
      hooks: ConnectionHooks | null
    }
    const launches: LaunchRecord[] = []
    const exited: Array<{ agentId: AgentId; info: ExitInfo; stderr: string }> = []

    const agents = new AgentManager({
      catalog: [CODEX],
      platform,
      nodeRuntime,
      appVersion: '0.0.0-test',
      env,
      diagnostics: new Diagnostics(),
      launcher: {
        launch: (_def, _spec, launchEnv, output) => {
          let resolveExit!: (info: ExitInfo) => void
          const exitedPromise = new Promise<ExitInfo>((resolve) => {
            resolveExit = resolve
          })
          const rec: LaunchRecord = {
            id: launches.length + 1,
            httpsProxy: launchEnv.HTTPS_PROXY,
            stopped: false,
            refuseStop: false,
            closed: false,
            probeAlive: true,
            emitStderr: (text) => output.stderr(text),
            hooks: null,
          }
          launches.push(rec)
          return {
            pid: 5000 + rec.id,
            startedAt: Date.now(),
            exited: exitedPromise,
            get hasExited() {
              return rec.stopped
            },
            stop: async () => {
              if (rec.refuseStop) {
                return { code: null, signal: null, error: 'taskkill failed' }
              }
              rec.stopped = true
              const info: ExitInfo = { code: 1, signal: null }
              resolveExit(info)
              return info
            },
            kill: async () => {
              rec.stopped = true
              resolveExit({ code: null, signal: 'SIGKILL' })
            },
            transport: {
              kind: 'stdio',
              stdin: new PassThrough(),
              stdout: new PassThrough(),
            },
            child: {} as SpawnedAgent['child'],
          }
        },
      },
      drivers: {
        'codex-app-server': {
          kind: 'process',
          connect: (_transport, context) => {
            const rec = launches[launches.length - 1]!
            rec.hooks = context.hooks
            return {
              get isClosed() {
                return rec.closed
              },
              closed: new Promise<void>(() => {}),
              unpromptedSessions: true,
              hiddenSessions: true,
              initialize: async (): Promise<AgentInit> => {
                if (options.initialize) await options.initialize()
                return {
                  name: 'Codex',
                  version: '0.179.0',
                  authMethods: [],
                  raw: {},
                  capabilities: {
                    authStatus: true,
                    loadSession: true,
                    listSessions: true,
                    listAllSessions: true,
                    resumeSession: true,
                    closeSession: true,
                    deleteSession: true,
                    forkSession: true,
                    forkAtMessage: true,
                    ownTitles: null,
                    logout: true,
                    steering: true,
                    mcpHttp: true,
                    mcpSse: false,
                    mcpStdio: true,
                    prompt: { image: true, audio: false, embeddedContext: true },
                  },
                }
              },
              readAuthStatus: () => options.readAccount?.(rec.id) ?? Promise.resolve(),
              newSession: async () => ({ sessionId: `thr-${rec.id}`, config: [] }),
              closeSession: async () => {},
              removeHidden: async () => {},
              ...(options.probes === false ? {} : { probeLiveness: async () => rec.probeAlive }),
              close: () => {
                rec.closed = true
              },
            } as unknown as AgentConnection
          },
        },
      },
      settings: () => makeSettings({ agents: { codex: { enabled: true } } }),
      reportsDir: path.join(root, 'reports'),
      adaptersDir: root,
      detect: async () => availableBinaryDetection(program),
      probeCli: async () => ({ version: '0.179.0' }),
      status: () => {},
      processes: () => {},
      authCommands: () => {},
    })

    let liveCount = 2
    agents.hooks = {
      liveSessions: () => liveCount,
      busySessions: () => liveCount,
      agentExited: (agentId, info) => {
        const ctx = agents.exitContext(agentId)
        exited.push({ agentId, info, stderr: ctx.stderr })
        liveCount = 0
      },
      signedIn: () => {},
      accountChanged: () => {},
      optionsKnown: () => true,
      optionsSeen: () => {},
      configChanged: () => {},
    }

    return { agents, env, launches, exited, setLiveCount: (n: number) => (liveCount = n) }
  }

  async function createProxyHarness(initialize?: () => Promise<void>) {
    const harness = await createCodexManagerHarness({ initialize })
    const { agents, env } = harness
    const proxy = { result: 'PROXY 10.8.0.1:8080', now: 0 }
    env.followSystem(
      new SystemProxyEnv({
        platform: process.platform,
        resolve: async () => proxy.result,
        env: () => env.ownEnv(),
        now: () => proxy.now,
      }),
    )
    env.onSystemProxy(() => {
      void agents.systemProxyChanged()
    })
    return { ...harness, proxy }
  }

  it('recycles idle Codex when the system proxy changes after VPN disconnect', async () => {
    const { agents, launches, setLiveCount, proxy } = await createProxyHarness()
    try {
      setLiveCount(0)
      await agents.detectAll()
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(1)
      expect(launches[0]!.httpsProxy).toBe('http://10.8.0.1:8080')

      proxy.result = 'DIRECT'
      proxy.now = 2_000
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(2)
      expect(launches[0]!.stopped).toBe(true)
      expect(launches[1]!.httpsProxy).toBeUndefined()
    } finally {
      await agents.stopAll()
    }
  })

  it('replaces Codex before reuse if the proxy changed during initialize', async () => {
    const initializing = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    const { agents, env, launches, setLiveCount, proxy } = await createProxyHarness(() => {
      initializing.resolve()
      return reply.promise
    })
    try {
      setLiveCount(0)
      const start = agents.ensureReady('codex')
      await initializing.promise
      expect(launches[0]!.httpsProxy).toBe('http://10.8.0.1:8080')
      proxy.result = 'DIRECT'
      await env.refreshSystemProxy({ force: true })
      reply.resolve()
      const first = await start
      expect(launches).toHaveLength(1)
      expect(launches[0]!.stopped).toBe(false)

      expect(await agents.ensureReady('codex')).not.toBe(first)
      expect(launches[0]!.stopped).toBe(true)
      expect(launches[1]!.httpsProxy).toBeUndefined()
    } finally {
      reply.resolve()
      await agents.stopAll()
    }
  })

  it('waits for sign-in cancellation before recycling Codex after a proxy change', async () => {
    const { agents, env, launches, setLiveCount, proxy } = await createProxyHarness()
    try {
      setLiveCount(0)
      const runtime = await agents.ensureReady('codex')
      const signingIn = Promise.withResolvers<void>()
      runtime.init.authMethods.push({ id: 'test', name: 'Test', type: 'agent', args: [], env: {} })
      runtime.connection.authenticate = (_method, client) =>
        new Promise<void>((resolve) => {
          client!.signal.addEventListener('abort', () => resolve(), { once: true })
          signingIn.resolve()
        })
      const signIn = agents.authenticate('codex', 'test', { device: false, openLink: () => {} })
      await signingIn.promise
      try {
        proxy.result = 'DIRECT'
        await env.refreshSystemProxy({ force: true })
        expect(await agents.ensureReady('codex')).toBe(runtime)
        expect(launches[0]!.stopped).toBe(false)
      } finally {
        agents.cancelSignIn('codex')
        await expect(signIn).rejects.toThrow(/cancelled/i)
      }
      await vi.waitFor(() => expect(launches[0]!.stopped).toBe(true))
    } finally {
      await agents.stopAll()
    }
  })

  it.each(['busy', 'hidden'])(
    'refreshes on network trouble and waits for a %s Codex session to finish',
    async (kind) => {
      const { agents, env, launches, setLiveCount, proxy } = await createProxyHarness()
      try {
        setLiveCount(kind === 'busy' ? 1 : 0)
        await agents.detectAll()
        const runtime = await agents.ensureReady('codex')
        const release = kind === 'hidden' ? runtime.beginHiddenSession!() : null
        expect(launches[0]!.httpsProxy).toBe('http://10.8.0.1:8080')

        // A failed request forces a refresh even while the proxy cache is fresh.
        proxy.result = 'DIRECT'
        launches[0]!.hooks!.networkTrouble!()
        await vi.waitFor(() => expect(env.agentEnv('codex').HTTPS_PROXY).toBeUndefined())
        expect(await agents.ensureReady('codex')).toBe(runtime)
        expect(launches[0]!.stopped).toBe(false)
        if (release) release()
        else {
          setLiveCount(0)
          agents.sessionsChanged('codex')
        }
        await vi.waitFor(() => expect(launches[0]!.stopped).toBe(true))
      } finally {
        await agents.stopAll()
      }
    },
  )

  /** A start whose account read, on the first launch, is answered only by `answer`. */
  async function startReadingAccount(options: { probes?: boolean } = {}) {
    let answer!: () => void
    let reading!: () => void
    const answered = new Promise<void>((resolve) => (answer = resolve))
    const isReading = new Promise<void>((resolve) => (reading = resolve))
    const harness = await createCodexManagerHarness({
      ...options,
      readAccount: (launch) => {
        if (launch > 1) return Promise.resolve()
        reading()
        return answered
      },
    })
    harness.setLiveCount(0)
    await harness.agents.detectAll()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let settled = false
    const start = harness.agents.ensureReady('codex')
    const outcome = start
      .then(
        () => null,
        (error: Error) => error.message,
      )
      .finally(() => (settled = true))
    await isReading
    return { ...harness, answer, outcome, settled: () => settled }
  }

  async function expectFreshStart(harness: Awaited<ReturnType<typeof startReadingAccount>>) {
    const { agents, launches } = harness
    expect(launches).toHaveLength(1)
    expect(launches[0]!.stopped).toBe(true)
    expect(launches[0]!.closed).toBe(true)
    await agents.retry('codex')
    const runtime = await agents.ensureReady('codex')
    expect(launches).toHaveLength(2)
    expect(launches[1]!.stopped).toBe(false)
    expect(runtime.connection.isClosed).toBe(false)
  }

  it.each([{ probes: true }, { probes: false }])(
    'ends an agent that never answers the account read of its start (probe: $probes)',
    async (options) => {
      const harness = await startReadingAccount(options)
      try {
        harness.launches[0]!.probeAlive = false
        await vi.advanceTimersByTimeAsync(AGENT_TIMINGS.accountReadMs - 1)
        expect(harness.settled()).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(await harness.outcome).toContain('did not answer while its account was read')
        await expectFreshStart(harness)
      } finally {
        vi.useRealTimers()
        await harness.agents.stopAll()
      }
    },
  )

  it('fails the start at once on a fatal panic while the account is read', async () => {
    const harness = await startReadingAccount()
    try {
      harness.launches[0]!.emitStderr(
        'unexpected error when polling the I/O driver: Os { code: 1450 }\n',
      )
      expect(await harness.outcome).toContain('Tokio I/O driver panicked')
      await expectFreshStart(harness)
    } finally {
      vi.useRealTimers()
      await harness.agents.stopAll()
    }
  })

  it('acts on an unresponsive report made during the start', async () => {
    const harness = await startReadingAccount()
    try {
      const { hooks } = harness.launches[0]!
      expect(hooks!.unresponsive!('no answer to the probe')).toBe(true)
      expect(await harness.outcome).toContain('no answer to the probe')
      expect(hooks!.unresponsive!('late')).toBe(false)
      await expectFreshStart(harness)
    } finally {
      vi.useRealTimers()
      await harness.agents.stopAll()
    }
  })

  it('tells the sessions that took the agent before its start failed', async () => {
    const harness = await startReadingAccount()
    try {
      await harness.agents.ensureReady('codex')
      harness.setLiveCount(1)
      harness.launches[0]!.hooks!.unresponsive!('no answer to the probe')
      await harness.outcome
      expect(harness.exited).toHaveLength(1)
      expect(harness.exited[0]!.info.error).toContain('no answer to the probe')
    } finally {
      vi.useRealTimers()
      await harness.agents.stopAll()
    }
  })

  it('keeps a slow agent whose probe is answered, and starts without waiting on', async () => {
    const harness = await startReadingAccount()
    try {
      await vi.advanceTimersByTimeAsync(AGENT_TIMINGS.accountReadMs)
      expect(await harness.outcome).toBeNull()
      harness.answer()
      expect(harness.launches[0]!.stopped).toBe(false)
      await harness.agents.ensureReady('codex')
      expect(harness.launches).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      await harness.agents.stopAll()
    }
  })

  it('waits on for a slow agent without a probe that still sends messages', async () => {
    const harness = await startReadingAccount({ probes: false })
    try {
      harness.launches[0]!.hooks!.traffic('in', { method: 'still/here' })
      await vi.advanceTimersByTimeAsync(AGENT_TIMINGS.accountReadMs + 5_000)
      expect(harness.settled()).toBe(false)
      harness.answer()
      expect(await harness.outcome).toBeNull()
      expect(harness.launches[0]!.stopped).toBe(false)
    } finally {
      vi.useRealTimers()
      await harness.agents.stopAll()
    }
  })

  it('immediately terminates a panicked codex app-server even with busy sessions and respawns cleanly', async () => {
    const { agents, launches, exited } = await createCodexManagerHarness()
    try {
      await agents.detectAll()
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(1)

      // Routine rmcp stderr error must not kill codex app-server.
      launches[0]!.emitStderr(
        '2026-12-21T14:14:30Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed\n',
      )
      await new Promise((resolve) => setTimeout(resolve, 15))
      expect(launches[0]!.stopped).toBe(false)
      expect(exited).toHaveLength(0)

      // Chunk-split Tokio I/O driver panic immediately terminates the wedged process.
      launches[0]!.emitStderr(
        "thread 'tokio-rt-worker' (77212) panicked at C:\\Users\\runneradmin\\.cargo\\registry\\src\\tokio-1.52.3\\src\\runtime\\io\\driver.rs:196:23:\n",
      )
      launches[0]!.emitStderr(
        'unexpected error when polling the I/O driver: Os { code: 1450, kind: Uncategorized, message: "Insufficient system resources" }\n',
      )

      await vi.waitFor(() => {
        expect(launches[0]!.stopped).toBe(true)
        expect(exited).toHaveLength(1)
      })
      expect(launches[0]!.closed).toBe(true)
      expect(exited[0]!.stderr).toContain('1450')
      expect(formatExitReason({ info: exited[0]!.info, stderr: exited[0]!.stderr })).toContain(
        '1450',
      )

      // Next request spawns a fresh process; stale stderr from process #1 cannot kill process #2.
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(2)
      expect(launches[1]!.stopped).toBe(false)
      launches[0]!.emitStderr('unexpected error when polling the I/O driver: stale\n')
      await new Promise((resolve) => setTimeout(resolve, 15))
      expect(launches[1]!.stopped).toBe(false)
    } finally {
      await agents.stopAll()
    }
  })

  it('terminates on failed probeUnresponsive with diagnostic exit error and respawns cleanly', async () => {
    const { agents, launches, exited, setLiveCount } = await createCodexManagerHarness()
    try {
      await agents.detectAll()
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(1)

      // Alive probe does nothing.
      expect(await agents.probeUnresponsive('codex', 'cancel timed out')).toBe(false)
      expect(launches[0]!.stopped).toBe(false)

      // Dead probe kills the wedged process and surfaces the unresponsive reason.
      launches[0]!.probeAlive = false
      expect(await agents.probeUnresponsive('codex', 'cancel timed out')).toBe(true)
      expect(launches[0]!.stopped).toBe(true)
      expect(exited).toHaveLength(1)
      expect(exited[0]!.info.error).toBe('cancel timed out')
      expect(formatExitReason({ info: exited[0]!.info, stderr: '' })).toContain('cancel timed out')

      // Fresh process starts on demand.
      setLiveCount(1)
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(2)
      expect(launches[1]!.stopped).toBe(false)
    } finally {
      await agents.stopAll()
    }
  })

  it('notifies agentExited and respawns via letGo even if stopping the wedged process fails', async () => {
    const { agents, launches, exited } = await createCodexManagerHarness()
    try {
      await agents.detectAll()
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(1)

      launches[0]!.refuseStop = true
      launches[0]!.probeAlive = false
      expect(await agents.probeUnresponsive('codex', 'liveness timeout')).toBe(true)

      expect(launches[0]!.closed).toBe(true)
      expect(launches[0]!.stopped).toBe(false)
      expect(exited).toHaveLength(1)
      expect(exited[0]!.info.error).toBe('taskkill failed')

      // Next request still launches a brand-new process without hanging on the given-up one.
      await agents.ensureReady('codex')
      expect(launches).toHaveLength(2)
      expect(launches[1]!.stopped).toBe(false)
    } finally {
      await agents.stopAll()
    }
  })
})

describe('SessionManager bounded closeSession detach and unresponsive probing', () => {
  it('unblocks detachStale after closeSessionTimeoutMs and triggers probeUnresponsive on hung cancel/detach', async () => {
    const dir = await tempFolder('kettu-sessions-detach-timeout-')
    const repo = path.join(dir, 'repo')
    await mkdir(repo, { recursive: true })

    let hooks: AgentSessionHooks | null = null
    let connectionGen = 0
    const probeReasons: string[] = []
    let currentConnection: Partial<AgentConnection>
    let closeSessionHangs = true
    let gen2Prompted = false

    const makeConnection = (gen: number): Partial<AgentConnection> => ({
      isClosed: false,
      closed: new Promise<void>(() => {}),
      rootOf: (id: string) => id,
      register: () => {},
      unregister: () => {},
      reopen: () => {},
      newSession: async () => ({ sessionId: `thr-${gen}`, config: [] }),
      resumeSession: async () => ({ config: [] }),
      prompt: async () => {
        if (gen === 1) {
          // Hang the first turn forever to simulate a wedged codex app-server.
          return await new Promise(() => {})
        }
        gen2Prompted = true
        return {
          stopReason: 'end_turn',
          tokens: null,
          models: [],
        }
      },
      cancel: async () => {
        if (gen === 1) return await new Promise(() => {})
      },
      closeSession: async () => {
        if (closeSessionHangs) return await new Promise(() => {})
      },
      close: () => {},
    })

    currentConnection = makeConnection(++connectionGen)

    const agents = {
      get hooks() {
        return hooks!
      },
      set hooks(next: AgentSessionHooks) {
        hooks = next
      },
      has: () => true,
      name: () => 'Codex',
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      sessionActivityChanged: () => {},
      restoreConfig: (_agentId: AgentId, config: unknown[]) => config,
      status: () => ({
        capabilities: { prompt: { image: false, audio: false, embeddedContext: false } },
        limits: [],
      }),
      whileOpening: (_agentId: AgentId, start: Promise<unknown>) => start,
      runtime: () => ({
        agentId: 'codex' as AgentId,
        connection: currentConnection as AgentConnection,
        init: {
          capabilities: {
            closeSession: true,
            resumeSession: true,
            loadSession: true,
            prompt: { image: false, audio: false, embeddedContext: false },
          },
        },
        kettu: false,
      }),
      ensureReady: async () => ({
        agentId: 'codex' as AgentId,
        connection: currentConnection as AgentConnection,
        init: {
          capabilities: {
            closeSession: true,
            resumeSession: true,
            loadSession: true,
            prompt: { image: false, audio: false, embeddedContext: false },
          },
        },
        kettu: false,
      }),
      probeUnresponsive: async (_agentId: AgentId, reason: string) => {
        probeReasons.push(reason)
        if (connectionGen === 1) {
          // Simulate replacing the wedged process with a fresh healthy connection once.
          closeSessionHangs = false
          currentConnection = makeConnection(++connectionGen)
          return true
        }
        return false
      },
      exitContext: () => ({ info: null, stderr: '' }),
      signedIn: () => {},
      authRequired: () => {},
      context: () => false,
      contextEstimates: () => false,
      usesRouter: () => false,
    } as unknown as AgentManager

    const sessionsJson = new JsonFile<SessionsFile>({
      file: path.join(dir, 'state', 'sessions.json'),
      version: 1,
      migrations: {},
      parse: parseSessionsFile,
      empty: () => ({ version: 1, sessions: [] }),
      log: () => {},
      debounceMs: 0,
      retryMs: 60_000,
    })

    const diagnostics = new Diagnostics()
    const events = new Proxy(
      {},
      {
        get: () => () => {},
      },
    ) as unknown as SessionEvents

    const sessions = new SessionManager({
      platform: 'win32',
      agents,
      projects: {
        list: () => [],
        resolveDirectory: async (folder: string) => folder,
        add: async () => {},
      } as unknown as Projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      file: sessionsJson,
      returned: returnedFile(dir, () => {}),
      portOpen: () => true,
      threads: null,
      reportsDir: path.join(dir, 'reports'),
      diagnostics,
      git: () => null,
      settings: () => makeSettings({ agents: { codex: { enabled: true } } }),
      events,
      timings: {
        cancelFallbackMs: 40,
        closeSessionTimeoutMs: 30,
        flushMs: 5,
      },
    } satisfies SessionManagerDeps)

    try {
      await sessions.load()
      const created = await sessions.create({ agentId: 'codex', projectPath: repo }, 'port-1')
      sessions.watch(created.id, 'port-1')
      sessions.show([created.id], 'port-1')
      await sessions.open(created.id)
      await sessions.prompt(created.id, [{ type: 'text', text: 'first turn' }], 'port-1')

      // Wait until the first turn is actively running against the wedged connection.
      await vi.waitFor(async () => {
        expect((await sessions.open(created.id)).session.status).toBe('running')
      })

      // Cancel hangs at the adapter -> cancelFallbackMs triggers detachStale + probeUnresponsive.
      // closeSession also hangs -> closeSessionTimeoutMs unblocks detach instead of wedging forever.
      await sessions.cancel(created.id)

      await vi.waitFor(() => {
        expect(probeReasons.length).toBeGreaterThanOrEqual(1)
      })

      // Give closeSessionTimeoutMs a brief window to finish detaching.
      await new Promise((resolve) => setTimeout(resolve, 60))

      // Follow-up message must NOT be stuck behind a wedged detach; it reattaches to connection #2.
      await sessions.prompt(
        created.id,
        [{ type: 'text', text: 'second turn after recovery' }],
        'port-1',
      )
      await vi.waitFor(async () => {
        expect(gen2Prompted).toBe(true)
        const opened = await sessions.open(created.id)
        expect(opened.session.status).toBe('ready')
        const summary = sessions.list().find((item) => item.id === created.id)
        expect(summary?.lastTurn?.reason).toBe('end_turn')
      })
      expect(connectionGen).toBe(2)
      expect(probeReasons.some((r) => r.includes('cancel timed out'))).toBe(true)
      expect(probeReasons.some((r) => r.includes('closeSession timed out'))).toBe(true)
    } finally {
      sessions.shutdown()
      await sessions.flush()
    }
  })
})
