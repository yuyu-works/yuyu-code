// Doubao CLI reads its sign-in once, as a process starts: a session one process refused goes on in
// the next after `doubao login`, and so do the agent's other sessions, none cut off in a turn. A
// process keeps the sessions it opened until it ends, so one the app let go goes on in it.

import { agent, methods, RequestError, type SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import { afterEach, expect, it, vi } from 'vitest'
import { AcpConnection, inProcessTransport } from '../acp/connection'
import type { SessionTarget } from '../connection'
import { newTurnScope } from '../session-updates'
import { setLocale } from '../i18n'
import { tempFolder } from '../testing/temp'
import type { ExitInfo } from '../agent-process'
import type { AgentLauncher } from '../agent-manager/deps'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

interface DoubaoProcess {
  /** The sign-in it read as it started. */
  signedIn: boolean
  /** The sessions it was asked to load. */
  loaded: string[]
  /** The mode of each session it has open, which it closes only as it ends. */
  open: Map<string, string>
}

const MODES = [
  { id: 'default', name: 'Always ask' },
  { id: 'auto', name: 'Ask when risky' },
]

class DoubaoCli {
  /** What `doubao login` left for the next process to read. */
  signedIn = false
  readonly processes: DoubaoProcess[] = []
  /** The sessions it can load: the ones a prompt reached. */
  readonly kept = new Set<string>()
  /** Prompts wait for it before they are answered. */
  hold: Promise<void> | null = null
  readonly prompts: { sessionId: string; text: string; mode?: string }[] = []
  readonly changes: string[] = []
  onLoad?: (id: string, replay: (text: string) => void) => Promise<void>
  refuseModeFor?: string
  initialMode = 'default'
  modes = MODES
  created = 0
  listed?: { sessionId: string; cwd: string }

  readonly launcher: AgentLauncher = {
    launch: (def) => {
      const process: DoubaoProcess = { signedIn: this.signedIn, loaded: [], open: new Map() }
      // The host starts the fake agent as well, for titles.
      if (def.id === 'doubao') this.processes.push(process)
      const transport = inProcessTransport(this.serve(process))
      let hasExited = false
      let resolveExit!: (info: ExitInfo) => void
      const exited = new Promise<ExitInfo>((resolve) => (resolveExit = resolve))
      const exit = (info: ExitInfo): Promise<ExitInfo> => {
        if (!hasExited) transport.close()
        hasExited = true
        resolveExit(info)
        return exited
      }
      return {
        pid: null,
        startedAt: Date.now(),
        transport,
        exited,
        get hasExited() {
          return hasExited
        },
        stop: () => exit({ code: 0, signal: null }),
        kill: async () => void (await exit({ code: null, signal: 'SIGKILL' })),
      }
    },
  }

  /** `doubao acp serve` as 2.41.1 declares itself: it loads sessions, but resumes and closes none. */
  serve(process: DoubaoProcess) {
    const checkSignIn = (): void => {
      if (!process.signedIn) throw RequestError.authRequired({})
    }
    const open = (sessionId: string) => {
      process.open.set(sessionId, this.initialMode)
      return { modes: { currentModeId: this.initialMode, availableModes: this.modes } }
    }
    return agent({ name: 'scripted-doubao' })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentInfo: { name: 'doubao', version: '2.41.1' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [],
      }))
      .onRequest(methods.agent.session.new, () => {
        checkSignIn()
        const sessionId = `doubao-${++this.created}`
        return { sessionId, ...open(sessionId) }
      })
      .onRequest(methods.agent.session.delete, () => ({}))
      .onRequest(methods.agent.session.list, () => ({
        sessions: this.listed ? [this.listed] : [],
      }))
      .onRequest(methods.agent.session.load, async (ctx) => {
        checkSignIn()
        const { sessionId } = ctx.params
        process.loaded.push(sessionId)
        await this.onLoad?.(sessionId, (text) => {
          ctx.client.notify(methods.client.session.update, {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text },
            } as SessionUpdate,
          })
        })
        if (process.open.has(sessionId)) {
          const data = { reason: 'session_already_open' }
          throw new RequestError(-32901, 'The session is busy.', data)
        }
        if (!this.kept.has(sessionId)) throw RequestError.resourceNotFound(sessionId)
        return open(sessionId)
      })
      .onRequest(methods.agent.session.setMode, (ctx) => {
        const { sessionId, modeId } = ctx.params
        this.changes.push(modeId)
        if (sessionId === this.refuseModeFor) throw unavailable()
        process.open.set(sessionId, modeId)
        ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: { sessionUpdate: 'current_mode_update', currentModeId: modeId },
        })
        return {}
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        checkSignIn()
        const { sessionId, prompt } = ctx.params
        this.kept.add(sessionId)
        await this.hold
        const text = prompt.map((block) => (block.type === 'text' ? block.text : '')).join('')
        this.prompts.push({ sessionId, text, mode: process.open.get(sessionId) })
        ctx.client.notify(methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            // What the user typed follows the app's own notes.
            content: { type: 'text', text: `answered ${text.split('\n').at(-1)}` },
          } as SessionUpdate,
        })
        return { stopReason: 'end_turn' as const }
      })
  }
}

async function start(signedIn: boolean, userDataPath?: string, cli = new DoubaoCli()) {
  cli.signedIn = signedIn
  const host = await startTestHost({ userDataPath, fakeAs: ['doubao'], launcher: cli.launcher })
  hosts.push(host)
  const window = host.connect()
  const create = async (): Promise<string> => {
    const { id } = await window.request('sessions.create', {
      agentId: 'doubao',
      projectPath: host.project,
    })
    await window.open(id)
    return id
  }
  return { cli, host, window, create }
}

const send = (window: TestPort, sessionId: string, text: string): Promise<unknown> =>
  window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] })

const answered = (window: TestPort, sessionId: string, text: string): Promise<void> =>
  window.untilEntry(
    sessionId,
    (entry) => entry.kind === 'agent' && entry.markdown.includes(`answered ${text}`),
  )

it.each([
  ['a terminal of their own', false],
  ["the app's terminal", true],
])('retries a refused session in a new process after a sign-in in %s', async (_where, inApp) => {
  const { cli, window, create } = await start(false)
  const id = await create()
  await window.untilStatus(id, 'auth_required')

  // Still signed out: one Retry asks one new process, once.
  await window.request('sessions.retry', { sessionId: id })
  await window.untilStatus(id, 'auth_required')
  expect(cli.processes).toHaveLength(2)

  cli.signedIn = true
  if (inApp) {
    await window.request('agents.refreshAccount', {
      agentId: 'doubao',
      force: true,
      afterSignIn: true,
    })
  }
  await window.request('sessions.retry', { sessionId: id })
  await window.untilStatus(id, 'ready')
  expect(cli.processes.map((process) => process.signedIn)).toEqual([false, false, true])
})

it('carries the conversations over when a sign-in that expired is renewed', async () => {
  const { cli, host, window, create } = await start(true)
  const expired = await create()
  await send(window, expired, 'first')
  await answered(window, expired, 'first')
  const idle = await create()
  await send(window, idle, 'second')
  await answered(window, idle, 'second')
  const draft = await window.request('sessions.prepare', {
    agentId: 'doubao',
    projectPath: host.project,
  })

  cli.processes[0]!.signedIn = false
  await send(window, expired, 'third')
  await window.untilStatus(expired, 'auth_required')
  await window.request('sessions.retry', { sessionId: expired })
  await answered(window, expired, 'third')
  await send(window, idle, 'fourth')
  await answered(window, idle, 'fourth')
  expect(cli.processes[1]!.loaded).toEqual(['doubao-1', 'doubao-2'])

  // Nothing was sent to the draft, so the new process does not know it: New session gets another.
  const next = await window.request('sessions.prepare', {
    agentId: 'doubao',
    projectPath: host.project,
  })
  expect(next.id).not.toBe(draft.id)
  expect(cli.processes).toHaveLength(2)
})

it('keeps the process while another session is busy in it', async () => {
  const { cli, window, create } = await start(true)
  let release!: () => void
  cli.hold = new Promise((resolve) => (release = resolve))
  const busy = await create()
  await send(window, busy, 'long')
  await vi.waitFor(() => expect(cli.kept.size).toBe(1))

  cli.processes[0]!.signedIn = false
  const waiting = await create()
  await window.untilStatus(waiting, 'auth_required')
  await window.request('sessions.retry', { sessionId: waiting })
  await window.untilStatus(waiting, 'auth_required')
  expect(cli.processes).toHaveLength(1)

  release()
  await answered(window, busy, 'long')
  await window.untilStatus(busy, 'ready')
  await window.request('sessions.retry', { sessionId: waiting })
  await window.untilStatus(waiting, 'ready')
  expect(cli.processes).toHaveLength(2)
})

it('goes on with a session the app let go while its process still has it open', async () => {
  const { cli, window, create } = await start(true)
  const id = await create()
  await send(window, id, 'first')
  await answered(window, id, 'first')
  const mode = () => window.thread(id).session.config.find((option) => option.category === 'mode')!
  await window.request('sessions.setConfigOption', {
    sessionId: id,
    optionId: mode().id,
    value: 'auto',
  })

  await window.request('sessions.close', { sessionId: id })
  await window.open(id)
  await send(window, id, 'second')
  await answered(window, id, 'second')
  expect(mode().value).toBe('auto')
  expect(window.entries(id).filter((entry) => entry.kind === 'notice')).toEqual([])
  expect(cli.processes.map((process) => [...process.open])).toEqual([[['doubao-1', 'auto']]])
})

const unavailable = () => new RequestError(-32602, 'This permission mode is unavailable.')
const alreadyOpen = () =>
  new RequestError(-32901, 'The session is busy.', { reason: 'session_already_open' })

async function connectionTo(cli: DoubaoCli, agentId: 'doubao' | 'fake-agent' = 'doubao') {
  const process: DoubaoProcess = { signedIn: true, loaded: [], open: new Map() }
  const connection = AcpConnection.connect(inProcessTransport(cli.serve(process)), {
    agentId,
    account: () => {},
    traffic: () => {},
    ignored: () => {},
    log: () => {},
  })
  await connection.initialize('0.0.0-test')
  return { connection, process }
}

it.each(['success', 'failure'])(
  'shares a delayed Doubao load across cancelled retries: %s',
  async (outcome) => {
    const cli = new DoubaoCli()
    const { connection, process } = await connectionTo(cli)
    const reply = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    cli.kept.add('old')
    cli.kept.add('other')
    cli.onLoad = async (id) => {
      if (id !== 'old') return
      if (process.loaded.filter((value) => value === id).length > 1) throw alreadyOpen()
      started.resolve()
      await reply.promise
      if (outcome === 'failure')
        throw new RequestError(-32603, 'The saved session could not be read.')
    }
    const load = (signal?: AbortSignal) =>
      connection
        .loadSession('old', '/repo', { signal, quiet: true })
        .catch((error: unknown) => error)
    try {
      const first = new AbortController()
      const second = new AbortController()
      const a = load(first.signal)
      await started.promise
      first.abort(new Error('stopped first'))
      const b = load(second.signal)
      const last = load()
      await connection.loadSession('other', '/repo')
      second.abort(new Error('stopped second'))
      expect(process.loaded).toEqual(['old', 'other'])
      expect(await a).toBe(first.signal.reason)
      expect(await b).toBe(second.signal.reason)
      reply.resolve()
      if (outcome === 'failure')
        expect(await last).toMatchObject({ message: 'The saved session could not be read.' })
      else expect(await last).toMatchObject({ config: expect.any(Array) })
      expect(process.loaded).toEqual(['old', 'other'])
    } finally {
      reply.resolve()
      connection.close()
    }
  },
)

it.each(['en', 'zh-CN'] as const)(
  'explains a Doubao session open elsewhere in %s',
  async (locale) => {
    const cli = new DoubaoCli()
    cli.onLoad = async () => {
      throw alreadyOpen()
    }
    const { connection } = await connectionTo(cli)
    setLocale(locale)
    try {
      for (const quiet of [false, true]) {
        await expect(connection.loadSession('old', '/repo', { quiet })).rejects.toThrow(
          locale === 'en' ? /open.*elsewhere|open in another/i : /别处|其他地方|另一个/,
        )
      }
    } finally {
      connection.close()
      setLocale('en')
    }
  },
)

it('leaves concurrent loads and permission errors from other ACP agents alone', async () => {
  const cli = new DoubaoCli()
  const { connection, process } = await connectionTo(cli, 'fake-agent')
  const wait = Promise.withResolvers<void>()
  cli.onLoad = async () => {
    await wait.promise
    throw unavailable()
  }
  try {
    const results = Promise.allSettled([
      connection.loadSession('old', '/repo'),
      connection.loadSession('old', '/repo'),
    ])
    await connection.listSessions(null, null)
    wait.resolve()
    expect(await results).toMatchObject(
      Array(2).fill({
        status: 'rejected',
        reason: { code: -32602, message: 'This permission mode is unavailable.' },
      }),
    )
    expect(process.loaded).toEqual(['old', 'old'])
  } finally {
    wait.resolve()
    connection.close()
  }
})

async function restarted() {
  const dir = await tempFolder('doubao-restart-')
  const first = await start(true, dir)
  const id = await first.create()
  await first.window.untilStatus(id, 'ready')
  const mode = first.window.thread(id).session.config.find((option) => option.category === 'mode')!
  await first.window.request('sessions.setConfigOption', {
    sessionId: id,
    optionId: mode.id,
    value: 'auto',
  })
  await send(first.window, id, 'original question')
  await answered(first.window, id, 'original question')
  await first.window.untilStatus(id, 'ready')
  hosts.splice(hosts.indexOf(first.host), 1)
  await first.host.stop()
  const { cli, window, host } = await start(true, dir, first.cli)
  await window.open(id)
  cli.changes.length = 0
  cli.prompts.length = 0
  return { id, window, cli, host, before: window.entries(id) }
}

it.each(['reload', 'continue with history', 'missing on retry', 'default refused on retry'])(
  'recovers a refused Doubao permission mode after restart: %s',
  async (how) => {
    const { cli, window, id, before } = await restarted()
    if (how === 'default refused on retry') cli.refuseModeFor = 'doubao-1'
    let attempts = 0
    cli.initialMode = 'auto'
    cli.onLoad = async () => {
      if (++attempts === 1 || how === 'continue with history') throw unavailable()
      if (how === 'missing on retry') throw RequestError.resourceNotFound('doubao-1')
    }
    await send(window, id, 'new question')
    await window.untilStatus(id, 'ready', 'failed')
    expect(attempts).toBe(2)
    expect(cli.prompts).toMatchObject([
      { sessionId: how === 'reload' ? 'doubao-1' : 'doubao-2', mode: 'default' },
    ])
    expect(cli.changes).toEqual(
      how === 'default refused on retry' ? ['default', 'default'] : ['default'],
    )
    const [prompt] = cli.prompts
    if (how === 'reload') expect(prompt!.text).not.toContain('original question')
    else expect(prompt!.text).toContain('original question')
    expect(window.entries(id).slice(0, before.length)).toEqual(before)
    const notices = window.entries(id).filter((entry) => entry.kind === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]?.title).toContain('Ask when risky')
    expect(
      window.thread(id).session.config.find((option) => option.category === 'mode')?.value,
    ).toBe('default')
    cli.onLoad = undefined
    await window.request('sessions.close', { sessionId: id })
    await window.open(id)
    await send(window, id, 'following turn')
    await answered(window, id, 'following turn')
    expect(cli.prompts.map((p) => p.mode)).toEqual(['default', 'default'])
    expect(window.entries(id).filter((e) => e.kind === 'notice')).toHaveLength(1)
  },
)

it.each(['reopen', 'archive', 'archive while loading'] as const)(
  'closes a Doubao import before its replay finishes, then %s',
  async (action) => {
    const { cli, host, window } = await start(true)
    const acpSessionId = 'from-cli'
    cli.kept.add(acpSessionId)
    cli.listed = { sessionId: acpSessionId, cwd: host.project }
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    cli.onLoad = async (_, replay) => {
      replay('before close')
      started.resolve()
      await finish.promise
      replay('after close')
    }
    const { id } = await window.request('sessions.import', {
      agentId: 'doubao',
      acpSessionId,
      projectPath: host.project,
    })
    try {
      const first = window.open(id).catch(() => {})
      await started.promise
      await window.request('sessions.close', { sessionId: id })
      await first
      const connection = host.host.agents.runtime('doubao')!.connection
      if (action === 'archive while loading')
        await window.request('sessions.archive', { sessionId: id })
      finish.resolve()
      await vi.waitFor(() => expect(connection.keptOpen?.has(acpSessionId)).toBe(true))
      cli.onLoad = undefined
      if (action === 'archive') await window.request('sessions.archive', { sessionId: id })
      if (action !== 'reopen') {
        await expect(connection.loadSession(acpSessionId, host.project)).rejects.toThrow(
          /elsewhere|another/i,
        )
        return
      }
      await window.open(id)
      expect(window.thread(id).session.error).toBeNull()
      const text = window.entries(id).flatMap((e) => (e.kind === 'agent' ? [e.markdown] : []))
      expect(text.join('')).toBe('before closeafter close')
      expect(cli.processes.flatMap((p) => p.loaded)).toEqual([acpSessionId])
    } finally {
      finish.resolve()
    }
  },
)

it('preserves an imported Doubao session without local history when its mode is unavailable', async () => {
  const { cli, host, window } = await start(true)
  const acpSessionId = 'from-cli'
  cli.kept.add(acpSessionId)
  cli.listed = { sessionId: acpSessionId, cwd: host.project }
  cli.onLoad = async () => {
    throw unavailable()
  }
  const { id } = await window.request('sessions.import', {
    agentId: 'doubao',
    acpSessionId,
    projectPath: host.project,
  })

  const expectRefused = (attempts: number) => {
    expect(host.host.sessions.summary(id).acpSessionId).toBe(acpSessionId)
    expect(cli.created).toBe(0)
    expect(cli.processes.flatMap((p) => p.loaded)).toEqual(Array(attempts).fill(acpSessionId))
    expect(window.thread(id).session.status).toBe('failed')
    expect(window.thread(id).session.error?.message).toMatch(/can no longer use .*permission mode/)
    expect(window.entries(id).filter((entry) => entry.kind === 'notice')).toEqual([])
    expect(cli.prompts).toEqual([])
  }
  await window.open(id)
  expectRefused(2)
  await expect(send(window, id, 'try without reopening')).rejects.toThrow('permission mode')
  expectRefused(2)
  // The failed status blocks a direct send before the turn can try its quiet attach.
  const sessions = host.host.sessions
  await expect(sessions['attachStored'](sessions['live'].get(id)!)).rejects.toThrow(
    'permission mode',
  )
  expectRefused(4)
  await window.request('sessions.retry', { sessionId: id })
  expectRefused(6)

  cli.onLoad = async (_, replay) => replay('original CLI answer')
  await window.request('sessions.close', { sessionId: id })
  await window.open(id)
  await window.untilEntry(
    id,
    (entry) => entry.kind === 'agent' && entry.markdown === 'original CLI answer',
  )
  expect(host.host.sessions.summary(id).acpSessionId).toBe(acpSessionId)
  expect(cli.created).toBe(0)
})

it('keeps a saved Doubao plan below the default even when the error names another mode', async () => {
  const cli = new DoubaoCli()
  cli.modes = [...MODES, { id: 'plan', name: 'Plan' }]
  cli.kept.add('plan-only')
  const { connection } = await connectionTo(cli)
  let first = true
  cli.onLoad = async () => {
    if (!first) return
    first = false
    throw new RequestError(-32602, 'This permission mode is unavailable.', {
      modeId: 'auto',
      modeName: 'Ask when risky',
    })
  }
  try {
    const setup = await connection.loadSession('plan-only', '/repo', { initialMode: 'plan' })
    expect(setup.config.find((o) => o.category === 'mode')?.value).toBe('plan')
    expect(cli.changes).toEqual(['plan'])
    expect(setup.doubaoModeFallback).toContain('Ask when risky')
  } finally {
    connection.close()
  }
})

it('does not select a more permissive mode when Doubao offers no safe choice', async () => {
  const { cli, window, id } = await restarted()
  cli.modes = [{ id: 'bypass_permissions', name: 'Allow all' }]
  cli.initialMode = 'bypass_permissions'
  cli.onLoad = async () => {
    throw unavailable()
  }
  await send(window, id, 'do not dispatch')
  await window.untilStatus(id, 'failed', 'ready')
  expect(window.thread(id).session.error?.message).toContain('Ask when risky')
  expect(cli.prompts).toEqual([])
  expect(cli.changes).toEqual([])
})

it.each(['read error', 'permission mode'])(
  'keeps the original Doubao error on screen after stop and retry: %s',
  async (failure) => {
    const { id, window, cli } = await restarted()
    const first = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    let loads = 0
    let settled = false
    cli.onLoad = async () => {
      loads++
      if (loads === 1) throw new RequestError(-32603, 'Try again later.')
      if (loads > 2)
        throw failure === 'permission mode' && loads === 3 && settled
          ? unavailable()
          : alreadyOpen()
      waiting.resolve()
      await first.promise
      settled = true
      if (failure === 'permission mode') throw unavailable()
      throw new RequestError(-32603, 'The saved session could not be read.')
    }
    try {
      await send(window, id, 'retry me')
      await window.untilStatus(id, 'failed')
      await window.request('sessions.retry', { sessionId: id })
      await waiting.promise
      await window.request('sessions.cancel', { sessionId: id })
      await window.untilStatus(id, 'ready', 'closed')
      // A running turn can still be preparing the request. Wait for its actual load call.
      const loading = vi.spyOn(AcpConnection.prototype, 'loadSession')
      try {
        await send(window, id, 'last attempt')
        await vi.waitFor(() => expect(loading).toHaveBeenCalledOnce())
      } finally {
        loading.mockRestore()
      }
      first.resolve()
      if (failure === 'permission mode') {
        await window.untilStatus(id, 'failed', 'ready')
        expect(loads).toBe(3)
        expect(cli.prompts).toMatchObject([{ sessionId: 'doubao-2', mode: 'default' }])
        const notices = window
          .entries(id)
          .filter((e) => e.kind === 'notice' && e.title.includes('Ask when risky'))
        expect(notices).toHaveLength(1)
        expect(window.thread(id).session.error).toBeNull()
        return
      }
      await window.untilStatus(id, 'failed')
      expect(window.thread(id).session.error?.message).toContain(
        'The saved session could not be read.',
      )
      expect(loads).toBe(2)
    } finally {
      first.resolve()
    }
  },
)

it('discards a deleted Doubao load even if its reply arrives later', async () => {
  const cli = new DoubaoCli()
  const { connection, process } = await connectionTo(cli)
  const first = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  cli.kept.add('old')
  cli.onLoad = async () => {
    started.resolve()
    await first.promise
  }
  try {
    const load = connection.loadSession('old', '/repo').catch((err: unknown) => err)
    await started.promise
    await connection.deleteSession('old')
    first.resolve()
    expect(await load).toBeInstanceOf(Error)
    await connection.listSessions(null, null)
    expect(connection.keptOpen?.has('old')).toBe(false)
    process.open.clear()
    await connection.loadSession('old', '/repo')
    expect(process.loaded).toEqual(['old', 'old'])
  } finally {
    first.resolve()
    connection.close()
  }
})

it('forgets a load on local deletion even without session/delete support', async () => {
  const { host, window, id, cli } = await restarted()
  const started = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  cli.onLoad = async () => {
    started.resolve()
    await done.promise
  }
  try {
    await send(window, id, 'to be deleted')
    await started.promise
    const connection = host.host.agents.runtime('doubao')!.connection
    await window.request('sessions.cancel', { sessionId: id })
    await window.request('sessions.delete', { sessionId: id })
    done.resolve()
    await connection.listSessions(null, null)
    expect(connection.keptOpen?.has('doubao-1')).toBe(false)
  } finally {
    done.resolve()
  }
})

it('does not share a delayed load with a new Doubao process', async () => {
  const cli = new DoubaoCli()
  cli.kept.add('old')
  const started = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  cli.onLoad = async () => {
    started.resolve()
    await done.promise
  }
  const old = await connectionTo(cli)
  const next = await connectionTo(cli)
  try {
    const abandoned = old.connection.loadSession('old', '/repo').catch((err: unknown) => err)
    await started.promise
    old.connection.close()
    cli.onLoad = undefined
    await next.connection.loadSession('old', '/repo')
    done.resolve()
    expect(await abandoned).toBeInstanceOf(Error)
    expect(old.connection.keptOpen?.has('old')).toBe(false)
    expect(next.connection.keptOpen?.has('old')).toBe(true)
  } finally {
    done.resolve()
    next.connection.close()
  }
})

it('keeps the safe mode if the last waiter stopped just before the load succeeded', async () => {
  const { host, window, id, cli } = await restarted()
  const done = Promise.withResolvers<void>()
  let loads = 0
  cli.initialMode = 'auto'
  cli.onLoad = async () => {
    if (++loads === 1) throw unavailable()
    await done.promise
  }
  try {
    await send(window, id, 'stopped question')
    await vi.waitFor(() => expect(loads).toBe(2))
    const connection = host.host.agents.runtime('doubao')!.connection
    await window.request('sessions.cancel', { sessionId: id })
    done.resolve()
    await vi.waitFor(() => expect(connection.keptOpen?.has('doubao-1')).toBe(true))
    cli.onLoad = undefined
    await send(window, id, 'next question')
    await window.untilStatus(id, 'ready', 'failed')
    expect(cli.prompts).toMatchObject([{ sessionId: 'doubao-1', mode: 'default' }])
    expect(cli.changes).toEqual(['default'])
    await window.request('sessions.close', { sessionId: id })
    await window.open(id)
    await send(window, id, 'one more question')
    await answered(window, id, 'one more question')
    expect(cli.prompts.map((p) => p.mode)).toEqual(['default', 'default'])
    expect(
      window.entries(id).filter((e) => e.kind === 'notice' && e.title.includes('Ask when risky')),
    ).toHaveLength(1)
  } finally {
    done.resolve()
  }
})

it('keeps both parts of the Doubao replay when the waiting window changes', async () => {
  const { cli, window, id } = await restarted()
  const { connection, process } = await connectionTo(cli)
  const first = Promise.withResolvers<void>()
  const next = Promise.withResolvers<void>()
  const oldId = 'doubao-1'
  cli.onLoad = async (_, replay) => {
    replay('before stop')
    first.resolve()
    await next.promise
    replay('after stop')
  }
  const listen = () => {
    const apply = vi.fn()
    const scope = newTurnScope()
    const target: SessionTarget = {
      context: () => ({
        thread: window.thread(id),
        scope,
        now: 1,
        replaying: true,
        cancelling: false,
        nextId: () => 'entry',
        sessionIdFor: () => null,
      }),
      requestPermission: () => Promise.resolve('cancelled'),
      apply,
      send: () => {},
      startMode: () => null,
    }
    connection.register(oldId, target)
    return { apply, target }
  }
  try {
    const original = listen()
    const stop = new AbortController()
    const waiting = connection
      .loadSession(oldId, '/repo', { signal: stop.signal })
      .catch((error: unknown) => error)
    await first.promise
    await connection.listSessions(null, null)
    stop.abort()
    connection.unregister(oldId, original.target)
    const current = listen()
    const loading = connection.loadSession(oldId, '/repo')
    next.resolve()
    await loading
    expect(await waiting).toBe(stop.signal.reason)
    expect(process.loaded).toEqual([oldId])
    const patches = JSON.stringify(current.apply.mock.calls)
    expect(patches).toContain('before stop')
    expect(patches).toContain('after stop')
  } finally {
    next.resolve()
    connection.close()
  }
})
