// Doubao CLI reads its sign-in once, as a process starts: a session one process refused goes on in
// the next after `doubao login`, and so do the agent's other sessions, none cut off in a turn. A
// process keeps the sessions it opened until it ends, so one the app let go goes on in it.

import { agent, methods, RequestError, type SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import { afterEach, expect, it, vi } from 'vitest'
import { inProcessTransport } from '../acp/connection'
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
  private sessions = 0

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
  private serve(process: DoubaoProcess) {
    const checkSignIn = (): void => {
      if (!process.signedIn) throw RequestError.authRequired({})
    }
    const open = (sessionId: string) => {
      process.open.set(sessionId, 'default')
      return { modes: { currentModeId: 'default', availableModes: MODES } }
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
        const sessionId = `doubao-${++this.sessions}`
        return { sessionId, ...open(sessionId) }
      })
      .onRequest(methods.agent.session.load, (ctx) => {
        checkSignIn()
        const { sessionId } = ctx.params
        if (process.open.has(sessionId)) {
          const data = { reason: 'session_already_open' }
          throw new RequestError(-32901, 'The session is busy.', data)
        }
        if (!this.kept.has(sessionId)) throw RequestError.resourceNotFound(sessionId)
        process.loaded.push(sessionId)
        return open(sessionId)
      })
      .onRequest(methods.agent.session.setMode, (ctx) => {
        const { sessionId, modeId } = ctx.params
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

async function start(signedIn: boolean) {
  const cli = new DoubaoCli()
  cli.signedIn = signedIn
  const host = await startTestHost({ fakeAs: ['doubao'], launcher: cli.launcher })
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
