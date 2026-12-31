import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfigOption, FromSession, StopReason, ThreadEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import { CodexConnection } from '../codex/connection'
import type { AgentConnection, PromptBlock, PromptOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { HostedContext } from '../driver'
import { DshConnection } from '../dsh/connection'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { FakeAppServer, FakeRpcError, turn } from '../testing/fake-app-server'
import type { SessionEvents } from './deps'
import { lowerRemoteStepMode } from './lower-step-mode'
import { runningSessionsFile } from './running-file'

const textOf = (blocks: readonly PromptBlock[]): string =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/** An agent whose turns, steps and calls the test ends itself. */
function fakeAgent() {
  const targets = new Map<string, SessionTarget>()
  const prompts: { text: string; end: (stopReason: StopReason) => void }[] = []
  const steers: {
    text: string
    options: PromptOptions | undefined
    read: (is: boolean) => void
  }[] = []
  const cancels: string[] = []
  let opened = 0
  const connection = {
    register: (id: string, target: SessionTarget) => void targets.set(id, target),
    unregister: (id: string) => void targets.delete(id),
    newSession: async () => ({ sessionId: `acp-${(opened += 1)}`, config: [] }),
    resumeSession: async (sessionId: string) => ({ sessionId, config: [] }),
    checksStepMode: true,
    prompt: (
      _id: string,
      blocks: readonly PromptBlock[],
      _sent: unknown,
      options?: PromptOptions,
    ) =>
      new Promise((resolve, reject) => {
        if (options?.step && !options.step.start()) return reject(new Error('Step rejected'))
        prompts.push({
          text: textOf(blocks),
          end: (stopReason) => resolve({ stopReason }),
        })
      }),
    steer: async (_id: string, blocks: readonly PromptBlock[], options?: PromptOptions) => {
      let read: (is: boolean) => void = () => {}
      options?.read?.(new Promise((resolve) => (read = resolve)))
      steers.push({ text: textOf(blocks), options, read: (is) => read(is) })
      return 'injected'
    },
    cancel: async (id: string) => {
      cancels.push(id)
      prompts.at(-1)?.end('cancelled')
    },
    setConfigOption: async () => [],
  } as unknown as AgentConnection
  return { connection, targets, prompts, steers, cancels }
}

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-step-messages-'))
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const sessions of created) sessions.shutdown()
  await Promise.all(created.map((sessions) => sessions.flush()))
  await rm(dir, { recursive: true, force: true })
})

async function start(
  stepSteering = true,
  agentId: 'codex' | 'deepseek' | 'codebuddy' | 'droid' = 'codex',
  native?: AgentConnection,
) {
  const agent = fakeAgent()
  const capabilities = {
    steering: true,
    stepSteering,
    listSessions: false,
    loadSession: false,
    resumeSession: true,
  }
  const runtime = {
    agentId,
    kettu: false,
    init: { capabilities },
    connection: native ?? agent.connection,
  }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Codex',
    runningConfig: () => null,
    sessionsChanged: () => {},
    restoreConfig: (_id: string, config: unknown[]) => config,
    status: () => ({ id: agentId, name: agentId, capabilities, limits: [] }),
    whileOpening: (_id: string, opening: Promise<unknown>) => opening,
    runtime: () => runtime,
    ensureReady: async () => runtime,
    signedIn: () => {},
    authRequired: () => {},
    offersFullAccess: () => true,
    hasContext: () => false,
    refreshLimits: async () => {},
  } as unknown as AgentManager
  const running = runningSessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    runningSessions: running,
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents,
    settings: () => ({ startModes: {}, startedSessions: {} }) as never,
  })
  managers.push(sessions)
  await sessions.load()
  return { agent, sessions, running }
}

type Started = Awaited<ReturnType<typeof start>>

async function pairedStep(agentId: 'codex' | 'deepseek' | 'codebuddy' = 'codex') {
  const { agent, sessions } = await start(true, agentId)
  const wide = {
    codex: 'agent-full-access',
    deepseek: 'danger-full-access',
    codebuddy: 'bypassPermissions',
  }[agentId]
  const select = (id: string, values: string[]): ConfigOption => ({
    id,
    category: id === 'mode' ? 'mode' : 'other',
    type: 'select',
    name: id,
    value: values[0]!,
    choices: values.map((value) => ({ value, name: value })),
  })
  let config = [
    select(
      'mode',
      agentId === 'codebuddy'
        ? [wide, 'default', 'custom']
        : [wide, 'workspace-write', 'read-only'],
    ),
  ]
  if (agentId === 'codex') config.push(select('collaboration_mode', ['default', 'plan']))
  agent.connection.newSession = async () => ({ sessionId: 'remote', config })
  agent.connection.setConfigOption = async (_, id, value) => {
    config = config.map((option) =>
      option.id === id ? ({ ...option, value } as ConfigOption) : option,
    )
    return config
  }
  const { id } = await sessions.create({
    agentId,
    projectPath: '/repo',
    remoteStartedBy: { hostId: 'there', sessionId: 'origin' },
    permissionMode: 'full-access',
    options: { mode: wide },
    prompt: [{ type: 'text', text: 'Work' }],
  })
  await vi.waitFor(() => expect(agent.prompts).toHaveLength(1))
  const change = { sessionId: id, starterId: 'origin', agentId, level: 'ask' } as const
  const end = async () => {
    agent.prompts[0]!.end('end_turn')
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
  }
  const send = () => sessions.sendStep(id, 'Next', undefined, change)
  const value = (key: string) => config.find((option) => option.id === key)?.value
  expect(value('mode')).toBe(wide)
  return { sessions, agent, change, id, end, send, value }
}

describe('a paired step with a narrower ceiling', () => {
  it.each([false, true])(
    'keeps a paired Droid handover at most Auto Low (refused: %s)',
    async (refuseLow) => {
      const { agent, sessions } = await start(true, 'droid')
      let config: ConfigOption[] = [
        {
          id: 'autonomy_level',
          category: 'mode',
          type: 'select',
          name: 'Autonomy',
          value: 'normal',
          choices: ['normal', 'auto-low', 'auto-medium', 'auto-high'].map((value) => ({
            value,
            name: value,
          })),
        },
      ]
      agent.connection.newSession = async () => ({ sessionId: 'remote', config })
      agent.connection.setConfigOption = async (_, id, value) => {
        if (value === 'auto-low' && refuseLow) return config
        config = config.map((item) =>
          item.id === id ? ({ ...item, value } as ConfigOption) : item,
        )
        return config
      }
      const { id } = await sessions.create({
        agentId: 'droid',
        projectPath: '/repo',
        remoteStartedBy: { hostId: 'there', sessionId: 'origin' },
        permissionMode: 'accept-edits',
        options: { autonomy_level: 'auto-low' },
        prompt: [{ type: 'text', text: 'Work' }],
      })
      await vi.waitFor(() => expect(agent.prompts).toHaveLength(1))
      const expected = refuseLow ? 'normal' : 'auto-low'
      expect(sessions['live'].get(id)!.startValues.autonomy_level).toBe(expected)
      expect(config[0]!.value).toBe(expected)
    },
  )

  it('does not steer into an existing Codex turn even after its thread mode changed', async () => {
    const { agent, sessions, id, change, end, send } = await pairedStep()
    await lowerRemoteStepMode(sessions, change)
    expect((await sessions.toolMode(id))?.id).toBe('read-only')
    expect(await send()).toEqual({ delivered: 'step_busy' })
    expect(agent.steers).toEqual([])
    expect(sessions.pendingInterSessionOf(id)).toEqual([])
    await end()
    expect(await send()).toEqual({ delivered: 'sent' })
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2))
    expect(agent.prompts[1]!.text).toContain('Next')
  })

  it('waits for native Codex helpers left running by the wider turn', async () => {
    const { agent, sessions, id, end, send } = await pairedStep()
    const target = agent.targets.get('remote')!
    target.apply({
      patches: [],
      effects: [{ kind: 'subagent', sessionId: 'child', state: { kind: 'running' } }],
    })
    await end()
    expect(await send()).toEqual({ delivered: 'step_busy' })
    expect(sessions.pendingInterSessionOf(id)).toEqual([])
    expect(agent.prompts).toHaveLength(1)
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'subagent',
          sessionId: 'child',
          state: { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null },
        },
      ],
    })
    expect(await send()).toEqual({ delivered: 'sent' })
    expect(agent.prompts).toHaveLength(2)
  })

  it('lowers the Codex sandbox without exiting collaboration plan mode', async () => {
    const { sessions, change, id, end, send, value } = await pairedStep()
    await end()
    await sessions.setConfigOption(id, 'collaboration_mode', 'plan')
    await lowerRemoteStepMode(sessions, change)
    expect(value('mode')).toBe('read-only')
    expect(value('collaboration_mode')).toBe('plan')
    await sessions.setConfigOption(id, 'mode', 'agent-full-access')
    expect(await send()).toEqual({ delivered: 'sent' })
    expect(value('mode')).toBe('read-only')
    expect(value('collaboration_mode')).toBe('plan')
  })

  it('rechecks a pending upgrade after the driver has waited to dispatch', async () => {
    const { sessions, agent, id, end, send } = await pairedStep()
    await end()
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const prompt = agent.connection.prompt
    agent.connection.prompt = async (...args) => {
      waiting.resolve()
      await release.promise
      return prompt(...args)
    }
    const answer = send()
    await waiting.promise
    agent.connection.nextModeOf = () => 'agent-full-access'
    release.resolve()
    expect(await answer).toEqual({ delivered: 'step_rejected' })
    expect(agent.prompts).toHaveLength(1)
    expect(sessions.pendingInterSessionOf(id)).toEqual([])
  })

  it.each([true, false])('checks a custom mode at driver start (upgrade: %s)', async (upgrade) => {
    const { sessions, agent, id, end, send } = await pairedStep('codebuddy')
    await end()
    await sessions.setConfigOption(id, 'mode', 'custom')
    expect((await sessions.toolMode(id))?.id).toBe('custom')
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const prompt = agent.connection.prompt
    agent.connection.prompt = async (...args) => {
      waiting.resolve()
      await release.promise
      return prompt(...args)
    }
    const answer = send()
    await waiting.promise
    if (upgrade) agent.connection.nextModeOf = () => 'bypassPermissions'
    release.resolve()
    expect(await answer).toEqual({ delivered: upgrade ? 'step_rejected' : 'sent' })
    expect(agent.prompts).toHaveLength(upgrade ? 1 : 2)
  })

  it('checks the ceiling again when Codex reopens a closing thread', async () => {
    const server = new FakeAppServer()
    const codex = new CodexConnection(server.transport, {
      log: () => {},
      traffic: () => {},
      ignored: () => {},
      account: () => {},
    })
    try {
      await codex.initialize('1.0.0')
      const { sessionId } = await codex.newSession(dir)
      const start = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
      server.on('turn/start', () => {
        throw new FakeRpcError(-32600, 'Thread is closing; retry turn/start')
      })
      await expect(
        codex.prompt(sessionId, [{ type: 'text', text: 'Next' }], undefined, {
          interSession: true,
          step: { mode: 'read-only', start },
        }),
      ).rejects.toThrow()
      expect(start).toHaveBeenCalledTimes(2)
      expect(server.sent('turn/start')).toHaveLength(1)
    } finally {
      codex.close()
    }
  })

  it('requires the original agent and starter and keeps a lower user choice', async () => {
    const { sessions, agent, id, change, end } = await pairedStep()
    await end()
    await sessions.setConfigOption(id, 'mode', 'read-only')
    const set = vi.spyOn(agent.connection, 'setConfigOption')
    for (const mismatch of [{ agentId: 'claude-code' }, { starterId: 'unrelated' }] as const) {
      const result = await sessions.sendStep(id, 'Wrong', undefined, { ...change, ...mismatch })
      expect(result).toEqual({ delivered: 'step_rejected' })
    }
    const result = await sessions.sendStep(id, 'Next', undefined, { ...change, level: 'auto' })
    expect(result).toEqual({ delivered: 'sent' })
    expect(agent.prompts).toHaveLength(2)
    expect(set).not.toHaveBeenCalled()
    expect((await sessions.toolMode(id))?.id).toBe('read-only')
  })

  it('sets the sandbox on the actual Codex turn/start and leaves plan selected', async () => {
    const server = new FakeAppServer()
    const codex = new CodexConnection(server.transport, {
      log: () => {},
      traffic: () => {},
      ignored: () => {},
      account: () => {},
    })
    try {
      await codex.initialize('1.0.0')
      const { sessions } = await start(true, 'codex', codex)
      const { id } = await sessions.create({
        agentId: 'codex',
        projectPath: dir,
        remoteStartedBy: { hostId: 'there', sessionId: 'origin' },
        permissionMode: 'full-access',
        options: { mode: 'agent-full-access' },
      })
      await sessions.setConfigOption(id, 'collaboration_mode', 'plan')
      expect((await sessions.toolMode(id))?.id).toBe('agent-full-access')
      const change = { sessionId: id, starterId: 'origin', agentId: 'codex', level: 'ask' } as const
      expect(await sessions.sendStep(id, 'Next', undefined, change)).toEqual({ delivered: 'sent' })
      await vi.waitFor(() => expect(server.sent('turn/start')).toHaveLength(1))
      expect(server.sent('turn/start')[0]).toMatchObject({
        sandboxPolicy: { type: 'readOnly' },
        collaborationMode: { mode: 'plan' },
      })
      server.notify('turn/completed', { threadId: 'thread-1', turn: turn('turn-1', 'completed') })
      await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
    } finally {
      codex.close()
    }
  })

  it.each(['0.2.1', '0.2.3'])(
    'refuses DeepSeek %s when the process lacks session/query or returns a command error',
    async (cliVersion) => {
      const { sessions, agent, id, end, send } = await pairedStep('deepseek')
      await end()
      const dsh = new DshConnection({ cliVersion } as HostedContext)
      // Stand in for an already started process. Only the transport is fake.
      const remote = dsh['open']('remote', dir, { fullAccess: true }, true)
      const denied = {
        kind: 'command',
        execution: { commandId: '1', result: { kind: 'error', text: 'denied' } },
      }
      const request = vi.fn<(method: string) => Promise<typeof denied>>().mockResolvedValue(denied)
      remote.proc = {
        ready: Promise.resolve(),
        rpc: { request },
        completedQueries: new Map(),
      } as unknown as NonNullable<typeof remote.proc>
      Object.assign(agent.connection, {
        checksStepMode: dsh.checksStepMode,
        setConfigOption: dsh.setConfigOption.bind(dsh),
        prompt: dsh.prompt.bind(dsh),
      })
      await sessions.setConfigOption(id, 'mode', 'read-only')
      expect((await sessions.toolMode(id))?.id).toBe('read-only')
      expect(await send()).toEqual({ delivered: 'step_rejected' })
      const calls = request.mock.calls.map(([method]) => method)
      if (cliVersion === '0.2.1') expect(calls).toEqual([])
      else expect(calls).toContain('session/query')
      expect(calls).not.toContain('session/prompt')
      expect(sessions.pendingInterSessionOf(id)).toEqual([])
    },
  )
})

/** A session at work, with the ways its agent asks for a call and ends it. */
async function working({ agent, sessions }: Started) {
  const { id } = await sessions.create({ agentId: 'codex', projectPath: '/repo' })
  await sessions.prompt(id, [{ type: 'text', text: 'Work' }])
  await vi.waitFor(() => expect(agent.prompts).toHaveLength(1))
  const target = agent.targets.get(sessions.summary(id).acpSessionId!)!
  const ask = async (call: string) => {
    void target.requestPermission(
      {
        toolCallId: call,
        toolEntryId: call,
        output: {
          patches: [
            {
              op: 'entry.add',
              entry: {
                kind: 'tool',
                id: call,
                title: `Run ${call}`,
                toolKind: 'execute',
                status: 'pending',
                content: [],
                locations: [],
                permission: null,
                permissionResult: null,
              },
            },
          ],
          effects: [],
        },
        options: [
          { id: 'allow', name: 'Allow', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      new AbortController().signal,
    )
    await vi.waitFor(async () => expect(await permissionOf(call)).toBeTruthy())
  }
  const entries = async (): Promise<ThreadEntry[]> => (await sessions.open(id)).entries
  const permissionOf = async (call: string) => {
    const entry = (await entries()).find((other) => other.id === call)
    return entry?.kind === 'tool' ? entry.permission : null
  }
  const answer = async (call: string, optionId: 'allow' | 'deny') => {
    await sessions.respond(id, (await permissionOf(call))!.requestId, { optionId })
  }
  const end = (call: string, status: 'completed' | 'failed' = 'completed') =>
    target.apply({
      patches: [{ op: 'entry.update', id: call, changes: { status } }],
      effects: [],
    })
  const send = (text: string, now = false, from?: FromSession) =>
    sessions.sendFromTool(id, text, from, now)
  return { id, ask, answer, end, send, entries }
}

/** Lets everything a delivery would do happen. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

const plugin: FromSession = {
  sessionId: 'plugin:demo',
  title: 'Demo',
  report: false,
  plugin: 'demo',
}

describe('a message without `now`', () => {
  it.each([
    ['another session', undefined],
    ['a plugin', plugin],
  ])('from %s waits for the answer and for the allowed call', async (_name, from) => {
    const started = await start()
    const { agent } = started
    const { ask, answer, end, send } = await working(started)
    await ask('call-1')
    expect(await send('Hello', false, from)).toEqual({ delivered: 'queued' })
    await answer('call-1', 'allow')
    await settled()
    expect(agent.steers).toEqual([])

    end('call-1')
    await vi.waitFor(() => expect(agent.steers).toHaveLength(1))
    expect(agent.steers[0]!.text).toContain('Hello')
    expect(agent.steers[0]!.options?.betweenSteps).toBe(true)
    expect(agent.cancels).toEqual([])
  })

  it('from a Bot waits the same way', async () => {
    const started = await start()
    const { agent, sessions } = started
    const { id, ask, answer, end } = await working(started)
    await ask('call-1')
    const from: FromSession = {
      sessionId: 'bot-main-1',
      title: 'Helper',
      report: false,
      bot: { id: 'bot-1', name: 'Helper', level: 'full' },
    }
    expect((await sessions.sendFromBot(id, 'Hello', from)).delivered).toBe('queued')
    await answer('call-1', 'allow')
    await settled()
    expect(agent.steers).toEqual([])
    end('call-1')
    await settled()
    // A Bot's message lowers how the session may run, so it can also take the turn after.
    if (agent.steers.length === 0) agent.prompts[0]!.end('end_turn')
    await vi.waitFor(() =>
      expect([...agent.steers, ...agent.prompts.slice(1)].map(({ text }) => text)).toEqual([
        expect.stringContaining('Hello'),
      ]),
    )
    expect(agent.cancels).toEqual([])
  })

  it('sent while the allowed call already runs waits for it too, in order', async () => {
    const started = await start()
    const { agent } = started
    const { ask, answer, end, send } = await working(started)
    await ask('call-1')
    await send('First')
    await answer('call-1', 'allow')
    await send('Second')
    await settled()
    expect(agent.steers).toEqual([])
    end('call-1')
    await vi.waitFor(() =>
      expect(agent.steers.map(({ text }) => text).join('\n')).toMatch(/First[^]*Second/),
    )
  })

  it('waits through several approvals, and for a call that still asks beside one that ended', async () => {
    const started = await start()
    const { agent } = started
    const { ask, answer, end, send } = await working(started)
    await ask('call-1')
    await ask('call-2')
    await send('Hello')
    await answer('call-1', 'allow')
    end('call-1')
    await settled()
    expect(agent.steers).toEqual([])
    await answer('call-2', 'allow')
    await settled()
    expect(agent.steers).toEqual([])
    await ask('call-3')
    end('call-2')
    await settled()
    expect(agent.steers).toEqual([])
    await answer('call-3', 'allow')
    end('call-3')
    await vi.waitFor(() => expect(agent.steers).toHaveLength(1))
  })

  it('goes at once after a denied call', async () => {
    const started = await start()
    const { agent } = started
    const { ask, answer, send } = await working(started)
    await ask('call-1')
    await send('Hello')
    await answer('call-1', 'deny')
    await vi.waitFor(() => expect(agent.steers).toHaveLength(1))
    expect(agent.steers[0]!.options?.betweenSteps).toBe(true)
  })

  it('takes the next turn when the turn ends before the call does', async () => {
    const started = await start()
    const { agent } = started
    const { ask, answer, send } = await working(started)
    await ask('call-1')
    await send('Hello')
    await answer('call-1', 'allow')
    agent.prompts[0]!.end('end_turn')
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2))
    expect(agent.prompts[1]!.text).toContain('Hello')
    expect(agent.steers).toEqual([])
  })

  it('goes after the turn to an agent that would stop its work for it', async () => {
    const started = await start(false)
    const { agent } = started
    const { ask, answer, end, send } = await working(started)
    expect(await send('Early')).toEqual({ delivered: 'queued' })
    await ask('call-1')
    await answer('call-1', 'allow')
    end('call-1')
    await settled()
    expect(agent.steers).toEqual([])
    agent.prompts[0]!.end('end_turn')
    await vi.waitFor(() => expect(agent.prompts).toHaveLength(2))
    expect(agent.prompts[1]!.text).toContain('Early')
  })

  it('leaves the session with it when the user stops the turn while it waits', async () => {
    const started = await start()
    const { agent, sessions } = started
    const { id, ask, answer, send } = await working(started)
    await ask('call-1')
    await send('Hello')
    await answer('call-1', 'allow')
    await sessions.cancel(id)
    await settled()
    const sent = [...agent.steers, ...agent.prompts].filter(({ text }) => text.includes('Hello'))
    expect(sent.length + sessions.pendingInterSessionOf(id).length).toBe(1)
  })
})

describe('what may still interrupt', () => {
  it('sends a message with `now` into the allowed call', async () => {
    const started = await start()
    const { agent } = started
    const { ask, answer, send } = await working(started)
    await ask('call-1')
    await answer('call-1', 'allow')
    expect((await send('Urgent', true)).delivered).toBe('steered')
    expect(agent.steers[0]!.options?.betweenSteps).toBeUndefined()
  })

  it("steers the user's own message as before", async () => {
    const started = await start()
    const { agent, sessions } = started
    const { id, ask, answer } = await working(started)
    await ask('call-1')
    await answer('call-1', 'allow')
    const { itemId } = await sessions.queue(id, [{ type: 'text', text: 'Mine' }])
    await sessions.steer(id, itemId!)
    expect(agent.steers).toHaveLength(1)
    expect(agent.steers[0]!.options?.betweenSteps).toBeUndefined()
  })
})

describe('a message the agent took and did not read', () => {
  it('goes again, once, in front of the ones that came later', async () => {
    const started = await start()
    const { agent, sessions } = started
    const { id, send, entries } = await working(started)
    expect((await send('Hello')).delivered).toBe('steered')
    agent.steers[0]!.read(false)
    await vi.waitFor(() => expect(agent.steers).toHaveLength(2))
    agent.steers[1]!.read(true)
    await settled()
    expect(agent.steers.map(({ text }) => text)).toEqual([
      expect.stringContaining('Hello'),
      expect.stringContaining('Hello'),
    ])
    expect(sessions.pendingInterSessionOf(id)).toEqual([])
    const shown = (await entries()).filter((entry) => JSON.stringify(entry).includes('Hello'))
    expect(shown).toHaveLength(1)
  })

  it.each([
    [false, 1],
    [true, 0],
  ])('waits again after a restart only when it was not read (read: %s)', async (read, waits) => {
    const first = await start()
    const { id, send } = await working(first)
    await send('Hello')
    if (read) first.agent.steers[0]!.read(true)
    await settled()
    first.sessions.shutdown()
    first.agent.steers[0]!.read(false)
    await first.sessions.flush()
    await first.running.flush()
    managers.splice(0)

    const second = await start()
    await second.sessions.reconcileInterruptedOnStartup()
    expect(second.sessions.pendingInterSessionOf(id)).toHaveLength(waits)
    await second.sessions.resumeInterrupted(id)
    await vi.waitFor(() => expect(second.agent.prompts).toHaveLength(1))
    await settled()
    second.agent.prompts[0]!.end('end_turn')
    await settled()
    const texts = [...second.agent.prompts, ...second.agent.steers].map(({ text }) => text)
    expect(texts.filter((text) => text.includes('Hello'))).toHaveLength(waits)
    const shown = (await second.sessions.open(id)).entries.map((entry) => JSON.stringify(entry))
    expect(shown.filter((entry) => entry.includes('Hello')).length).toBeLessThanOrEqual(1)
  })
})
