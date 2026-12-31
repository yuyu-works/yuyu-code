// An agent takes the key of its model provider as its session starts, so a key changed in Settings
// reaches a session that is open only once its agent connects again (#1372).

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderEndpoints, ProviderModel } from '@shared/providers'
import type { AgentId } from '@shared/thread'
import { ClaudeConnection } from '../claude/connection'
import type { SdkMessage, UserInput } from '../claude/sdk'
import type { HostedDriver } from '../driver'
import { OpenCodeConnection } from '../opencode/connection'
import type { ServerEvent } from '../opencode/protocol'
import { FakeServer, recorded, rootOf } from '../opencode/testing'
import { FakeAppServer, FakeRpcError, threadResponse, turn } from '../testing/fake-app-server'
import { FakeChild, FakeClaudeSdk, type FakeQuery } from '../testing/fake-claude-sdk'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const OLD_KEY = 'sk-test-fixture-000000'
const NEW_KEY = 'sk-test-fixture-111111'
const OTHER_KEY = 'sk-test-fixture-222222'
const OWN_ACCOUNT = 'own account'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

/** What a provider got: the agent's own conversation it came from, and the key that signed it. */
interface Asked {
  text: string
  key: string
  conversation: string
}

/** The model's side, the same for each agent: what it was asked, and which keys it refuses. */
class Upstream {
  readonly asked: Asked[] = []
  readonly refused = new Set<string>()
  private readonly held = new Map<string, () => void>()

  /** Whether it answers. A message with `long` in it waits for `finish`. */
  async take(asked: Asked): Promise<boolean> {
    this.asked.push(asked)
    if (this.refused.has(asked.key)) return false
    if (asked.text.includes('long')) await this.hold(asked.text)
    return true
  }

  hold(text: string): Promise<void> {
    return new Promise((resolve) => this.held.set(text, resolve))
  }

  finish(text: string): void {
    this.held.get(text)?.()
  }

  /** The keys that signed a message, one for each time it went out. */
  keysOf(text: string): string[] {
    return this.asked.filter((asked) => asked.text === text).map(({ key }) => key)
  }

  /** The conversation a message was last asked in. */
  conversationOf(text: string): string {
    return this.asked.findLast((asked) => asked.text === text)!.conversation
  }
}

interface Rig {
  readonly host: TestHost
  readonly window: TestPort
  readonly upstream: Upstream
  /** How often the agent started a conversation of its own or took it up again. */
  connects(conversation: string): number
}

interface Agent {
  readonly agentId: AgentId
  readonly endpoints: ProviderEndpoints
  /** `starting` runs as the agent starts a conversation, which waits for it. */
  start(starting?: () => Promise<void>): Promise<Rig>
}

/** What the user typed, which follows the app's own notes. */
const typed = (text: string): string => text.split('\n').at(-1)!

const codex = {
  agentId: 'codex',
  endpoints: { responses: 'https://relay.example.com/v1' },
  async start(starting?: () => Promise<void>) {
    const upstream = new Upstream()
    // A thread Codex has loaded keeps its key, whatever a `thread/resume` asks for, and one that
    // was never prompted is on no disk to be loaded from.
    const loaded = new Map<string, string>()
    const prompted = new Set<string>()
    // Commands that outlive their turn, by thread. app-server names them only when asked.
    const terminals = new Map<string, string>()
    const connects: string[] = []
    let threads = 0
    const keyOf = (config: unknown): string => {
      const { model_providers: providers = {} } = config as {
        model_providers?: Record<string, { experimental_bearer_token?: string }>
      }
      return Object.values(providers)[0]?.experimental_bearer_token ?? OWN_ACCOUNT
    }
    const server = new FakeAppServer()
      .on('config/read', () => ({ config: {} }))
      .on('thread/start', async ({ cwd, config }) => {
        const id = `thread-${++threads}`
        connects.push(id)
        loaded.set(id, keyOf(config))
        await starting?.()
        return threadResponse(id, { cwd: cwd as string })
      })
      .on('thread/resume', ({ threadId, config }, self) => {
        const id = threadId as string
        if (!prompted.has(id)) {
          throw new FakeRpcError(-32600, `no rollout found for thread id ${id}`)
        }
        connects.push(id)
        if (!loaded.has(id)) loaded.set(id, keyOf(config))
        // A healthy resume mounts the requested servers. An empty list triggers MCP recovery.
        const { mcp_servers = {} } = config as { mcp_servers?: Record<string, unknown> }
        self.mcpServers = Object.keys(mcp_servers).map((name) => ({
          name,
          runtimeStatus: 'connected',
          tools: {},
          toolsError: null,
          authStatus: 'unsupported',
        }))
        return threadResponse(id)
      })
      .on('thread/unsubscribe', ({ threadId }) => {
        loaded.delete(threadId as string)
        terminals.delete(threadId as string)
        return { status: 'unsubscribed' }
      })
      .on('thread/backgroundTerminals/list', ({ threadId }) => {
        const command = terminals.get(threadId as string)
        return { data: command ? [{ command }] : [], nextCursor: null }
      })
      .on('turn/start', ({ threadId, input }, self) => {
        const turnId = self.nextTurnId()
        const text = typed((input as { text?: string }[]).map((part) => part.text ?? '').join(''))
        const ids = { threadId, turnId }
        const key = loaded.get(threadId as string)!
        prompted.add(threadId as string)
        setTimeout(async () => {
          if (await upstream.take({ text, key, conversation: threadId as string })) {
            if (text.includes('background')) {
              const command = `${text} command`
              terminals.set(threadId as string, command)
              void upstream.hold(command).then(() => terminals.delete(threadId as string))
            }
            const item = { type: 'agentMessage', id: `reply-${turnId}`, text: `answered ${text}` }
            self.notify('item/completed', { ...ids, item })
            self.notify('turn/completed', { ...ids, turn: turn(turnId, 'completed') })
            return
          }
          const error = {
            message: 'unexpected status 403 Forbidden: insufficient balance',
            codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } },
            additionalDetails: null,
          }
          self.notify('error', { ...ids, error, willRetry: false })
          self.notify('turn/completed', { ...ids, turn: turn(turnId, 'failed', error) })
        }, 0)
        return { turn: turn(turnId) }
      })
    const host = await startTestHost({ fakeAppServer: server })
    return {
      host,
      server,
      window: host.connect(),
      upstream,
      connects: (conversation) => connects.filter((id) => id === conversation).length,
    }
  },
} satisfies Agent

const claude: Agent = {
  agentId: 'claude-code',
  endpoints: { anthropic: 'https://relay.example.com' },
  async start() {
    const upstream = new Upstream()
    const home = await tempFolder('kettu-claude-home-')
    const configDir = path.join(home, '.claude')
    const sdkDir = path.join(home, 'sdk')
    await mkdir(configDir, { recursive: true })
    await mkdir(sdkDir, { recursive: true })
    await writeFile(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.314' }))
    const sdk = new FakeClaudeSdk()
    sdk.script = (query: FakeQuery, input: UserInput) => {
      const { content } = input.message
      const said =
        typeof content === 'string'
          ? content
          : content.map((block) => ('text' in block ? block.text : '')).join('\n')
      const text = typed(said)
      const key = query.options.env.ANTHROPIC_AUTH_TOKEN || OWN_ACCOUNT
      const reply = (words: string, error?: 'authentication_failed') =>
        query.emit({
          type: 'assistant',
          message: {
            id: `msg_${sdk.queries.indexOf(query)}_${query.inputs.length}`,
            model: error ? '<synthetic>' : 'relay-model',
            content: [{ type: 'text', text: words }],
          },
          parent_tool_use_id: null,
          ...(error ? { error } : {}),
          uuid: `uuid-${sdk.queries.indexOf(query)}-${query.inputs.length}`,
          session_id: query.sessionId,
        } as SdkMessage)
      query.running()
      void upstream.take({ text, key, conversation: query.sessionId }).then((answers) => {
        if (answers) {
          const watch = { task_id: 'watch', task_type: 'local_bash', description: 'Run a watcher' }
          const tasks = (...running: (typeof watch)[]) =>
            query.emit({
              type: 'system',
              subtype: 'background_tasks_changed',
              tasks: running,
              session_id: query.sessionId,
            } as SdkMessage)
          if (text.includes('background')) {
            tasks(watch)
            void upstream.hold(`${text} command`).then(() => tasks())
          }
          reply(`answered ${text}`)
          query.finish()
          return
        }
        const refusal = 'API Error: 403 insufficient balance'
        reply(refusal, 'authentication_failed')
        query.finish({ is_error: true, result: refusal })
      })
    }
    const driver: HostedDriver = {
      kind: 'hosted',
      connect: (context) =>
        new ClaudeConnection(
          {
            ...context,
            spec: { ...context.spec, command: path.join(sdkDir, 'sdk.mjs') },
            env: { ...context.env, CLAUDE_CODE_EXECUTABLE: process.execPath },
            claudeSettingsDir: path.join(home, 'flag-settings'),
            spawn: () => new FakeChild() as never,
          },
          async () => sdk,
          // No turn of its own follows a background command here, so none is waited for.
          { wakeupHandoffMs: 0 },
        ),
    }
    const host = await startTestHost({
      fakeAs: ['claude-code'],
      programVersions: { 'claude-code': '0.3.314' },
      protocols: { 'claude-code': 'claude-sdk' },
      drivers: { 'claude-sdk': driver },
      agentEnv: {
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: configDir,
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
      },
    })
    return {
      host,
      window: host.connect(),
      upstream,
      connects: (conversation) =>
        sdk.queries.filter(({ sessionId }) => sessionId === conversation).length,
    }
  },
}

const MODEL: ProviderModel = {
  id: 'relay-model',
  contextWindow: 200_000,
  price: null,
  enabled: true,
  source: 'custom',
}

async function addProvider(
  rig: Pick<Rig, 'window'>,
  agent: Pick<Agent, 'agentId' | 'endpoints'>,
  name: string,
  apiKey: string,
) {
  const { id } = await rig.window.request('providers.create', {
    name,
    endpoints: agent.endpoints,
    authKind: 'bearer',
    apiKey,
    models: [MODEL],
  })
  const { bindings } = await rig.window.request('agentProviders.get', { agentId: agent.agentId })
  await rig.window.request('agentProviders.setSelected', {
    agentId: agent.agentId,
    selections: [...bindings, { providerId: id }].map(({ providerId }) => ({ providerId })),
  })
  return id
}

async function openSession(
  rig: Pick<Rig, 'host' | 'window'>,
  agent: Pick<Agent, 'agentId'>,
  providerId: string | null,
): Promise<string> {
  const { id } = await rig.window.request('sessions.create', {
    agentId: agent.agentId,
    projectPath: rig.host.project,
    provider: providerId === null ? null : { providerId, model: MODEL.id },
  })
  await rig.window.open(id)
  await rig.window.untilStatus(id, 'ready')
  return id
}

const queue = (rig: Pick<Rig, 'window'>, sessionId: string, text: string) =>
  rig.window.request('sessions.queue', { sessionId, content: [{ type: 'text', text }] })

const untilAsked = (rig: Rig, text: string, times = 1) =>
  vi.waitFor(() => expect(rig.upstream.keysOf(text)).toHaveLength(times))

async function untilAnswered(rig: Rig, sessionId: string, text: string): Promise<void> {
  await rig.window.untilEntry(
    sessionId,
    (entry) => entry.kind === 'agent' && entry.markdown.includes(`answered ${text}`),
  )
  await rig.window.untilStatus(sessionId, 'ready', 'closed')
}

/** Sends a message to an idle session and waits for the answer; gives the keys that signed it. */
async function ask(rig: Rig, sessionId: string, text: string): Promise<string[]> {
  await queue(rig, sessionId, text)
  await untilAnswered(rig, sessionId, text)
  return rig.upstream.keysOf(text)
}

async function start(agent: Agent): Promise<Rig> {
  const rig = await agent.start()
  hosts.push(rig.host)
  return rig
}

describe.each([codex, claude])('a provider key changed in Settings, for $agentId', (agent) => {
  it('signs the retry of a refused message, in the same conversation', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const { diagnostics } = rig.host.host
    const log = vi.spyOn(diagnostics, 'log')
    const event = vi.spyOn(diagnostics, 'event')
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const sessionId = await openSession(rig, agent, providerId)
    expect(await ask(rig, sessionId, 'first')).toEqual([OLD_KEY])

    upstream.refused.add(OLD_KEY)
    await queue(rig, sessionId, 'second')
    await window.untilEntry(sessionId, (entry) => entry.kind === 'notice')
    await window.untilStatus(sessionId, 'ready')
    await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
    await window.request('sessions.retry', { sessionId })
    await untilAsked(rig, 'second', 2)
    expect(upstream.keysOf('second')).toEqual([OLD_KEY, NEW_KEY])
    await untilAnswered(rig, sessionId, 'second')
    expect(upstream.conversationOf('second')).toBe(upstream.conversationOf('first'))
    const lines = JSON.stringify([log.mock.calls, event.mock.calls])
    expect(lines).toContain('connects again')
    expect(lines).not.toMatch(/sk-test-fixture/)
  })

  it('leaves a turn at work alone, and signs the message that waits for its end', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const sessionId = await openSession(rig, agent, providerId)
    await queue(rig, sessionId, 'long work')
    await untilAsked(rig, 'long work')
    const conversation = upstream.conversationOf('long work')
    await queue(rig, sessionId, 'waiting')

    await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
    expect(window.summary(sessionId)?.status).toBe('running')
    expect(rig.connects(conversation)).toBe(1)

    upstream.finish('long work')
    await untilAnswered(rig, sessionId, 'long work')
    await untilAnswered(rig, sessionId, 'waiting')
    expect(upstream.keysOf('long work')).toEqual([OLD_KEY])
    expect(upstream.keysOf('waiting')).toEqual([NEW_KEY])
    expect(upstream.conversationOf('waiting')).toBe(conversation)
    expect(rig.connects(conversation)).toBe(2)
  })

  it('lets a command run on in the background, and changes the key after it', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const sessionId = await openSession(rig, agent, providerId)
    // The first change comes while the turn that leaves the command behind is at work.
    await queue(rig, sessionId, 'long background')
    await untilAsked(rig, 'long background')
    const conversation = upstream.conversationOf('long background')
    await window.request('providers.setKey', { providerId, apiKey: OTHER_KEY })
    upstream.finish('long background')
    await untilAnswered(rig, sessionId, 'long background')
    expect(await ask(rig, sessionId, 'meanwhile')).toEqual([OLD_KEY])
    await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
    expect(await ask(rig, sessionId, 'still meanwhile')).toEqual([OLD_KEY])
    expect(rig.connects(conversation)).toBe(1)

    upstream.finish('long background command')
    await window.until(() => !window.summary(sessionId)?.stillRunning)
    expect(await ask(rig, sessionId, 'afterwards')).toEqual([NEW_KEY])
    expect(upstream.conversationOf('afterwards')).toBe(conversation)
    expect(rig.connects(conversation)).toBe(2)
  })

  it('keeps the connection through changes of the name, the prices and the models', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const sessionId = await openSession(rig, agent, providerId)
    await ask(rig, sessionId, 'first')

    const priced = { ...MODEL, price: { currency: 'USD', input: 1, output: 2 }, userModified: true }
    for (const patch of [
      { name: 'Renamed' },
      { models: [priced] },
      { models: [priced, { ...MODEL, id: 'another-model' }] },
      { budget: null, balanceSpec: null },
    ]) {
      await window.request('providers.update', { providerId, patch })
    }
    // The key it has, entered once more.
    await window.request('providers.setKey', { providerId, apiKey: OLD_KEY })
    expect(await ask(rig, sessionId, 'second')).toEqual([OLD_KEY])
    expect(rig.connects(upstream.conversationOf('second'))).toBe(1)
  })

  it('does not touch the sessions of another provider or of the own account', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const otherId = await addProvider(rig, agent, 'Other', OTHER_KEY)
    const other = await openSession(rig, agent, otherId)
    const official = await openSession(rig, agent, null)
    expect(await ask(rig, other, 'first other')).toEqual([OTHER_KEY])
    expect(await ask(rig, official, 'first own')).toEqual([OWN_ACCOUNT])

    await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
    expect(await ask(rig, other, 'second other')).toEqual([OTHER_KEY])
    expect(await ask(rig, official, 'second own')).toEqual([OWN_ACCOUNT])
    expect(rig.connects(upstream.conversationOf('second other'))).toBe(1)
    expect(rig.connects(upstream.conversationOf('second own'))).toBe(1)
  })

  it('signs the first message of a session that was prepared before', async () => {
    const rig = await start(agent)
    const { window, upstream } = rig
    const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
    const session = {
      agentId: agent.agentId,
      projectPath: rig.host.project,
      provider: { providerId, model: MODEL.id },
    }
    const prepared = await window.request('sessions.prepare', session)
    await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
    await window.request('sessions.create', {
      ...session,
      preparedId: prepared.id,
      prompt: [{ type: 'text', text: 'first' }],
    })
    await untilAsked(rig, 'first')
    expect(upstream.keysOf('first')).toEqual([NEW_KEY])
  })
})

it('keeps a managed Codex session closed when it cannot read the native config', async () => {
  const rig = await codex.start()
  hosts.push(rig.host)
  rig.server.on('config/read', () => {
    throw new FakeRpcError(-32603, 'Cannot read the test config')
  })
  const id = await addProvider(rig, codex, 'Relay', OLD_KEY)
  await expect(openSession(rig, codex, id)).rejects.toMatchObject({
    name: 'PortRequestError',
    code: 'agent_error',
  })
  expect(rig.server.sent('config/read').length).toBeGreaterThan(0)
  expect(rig.server.sent('thread/start')).toEqual([])
  expect(rig.upstream.asked).toEqual([])
})

it('signs the first message with a key that came while Codex was starting', async () => {
  let begun!: () => void
  const starts = new Promise<void>((resolve) => (begun = resolve))
  let go!: () => void
  const started = new Promise<void>((resolve) => (go = resolve))
  const rig = await codex.start(() => (begun(), started))
  hosts.push(rig.host)
  const { window, upstream } = rig
  const providerId = await addProvider(rig, codex, 'Relay', OLD_KEY)
  const created = window.request('sessions.create', {
    agentId: codex.agentId,
    projectPath: rig.host.project,
    provider: { providerId, model: MODEL.id },
    prompt: [{ type: 'text', text: 'first' }],
  })
  await Promise.all([
    created,
    starts
      .then(() => window.request('providers.setKey', { providerId, apiKey: NEW_KEY }))
      .finally(go),
  ])
  await untilAsked(rig, 'first')
  expect(upstream.keysOf('first')).toEqual([NEW_KEY])
})

it.each(['times out', 'fails'])('uses the new key if a Codex command query %s', async (result) => {
  const rig = await codex.start()
  hosts.push(rig.host)
  const providerId = await addProvider(rig, codex, 'Relay', OLD_KEY)
  const sessionId = await openSession(rig, codex, providerId)
  expect(await ask(rig, sessionId, 'first')).toEqual([OLD_KEY])
  rig.server.on('thread/backgroundTerminals/list', () => {
    if (result === 'fails') throw new FakeRpcError(-32603, 'internal error')
    return new Promise(() => {})
  })
  await rig.window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
  await queue(rig, sessionId, 'next')
  await vi.waitFor(() => expect(rig.upstream.keysOf('next')).toEqual([NEW_KEY]), { timeout: 8000 })
  await untilAnswered(rig, sessionId, 'next')
})

it('starts a fresh OpenCode server for an idle session after a key change', async () => {
  const requests: string[] = []
  const driver: HostedDriver = {
    kind: 'hosted',
    connect: (context) => {
      const server = new FakeServer()
      const config = JSON.parse(context.env.OPENCODE_CONFIG_CONTENT ?? '{}') as {
        provider?: Record<string, { options: { apiKey: string } }>
      }
      const key = Object.values(config.provider ?? {})[0]?.options.apiKey ?? OWN_ACCOUNT
      server.on('POST', /\/prompt$/, ({ path }) => {
        const sessionId = path.split('/')[3]!
        requests.push(key)
        const events = recorded('turn')
        const turn = JSON.parse(
          JSON.stringify(events).replaceAll(rootOf(events), sessionId),
        ) as ServerEvent[]
        queueMicrotask(() => server.push(...turn))
        return { data: { id: 'msg_' + requests.length, sessionID: sessionId, type: 'user' } }
      })
      return new OpenCodeConnection(context, async () => ({
        api: server.api,
        version: '2.3.2',
        exited: new Promise<void>(() => {}),
        stop: () => {},
      }))
    },
  }
  const host = await startTestHost({
    fakeAs: ['opencode'],
    programVersions: { opencode: '2.3.2' },
    drivers: { 'opencode-server': driver },
  })
  hosts.push(host)
  const window = host.connect()
  const rig = { host, window }
  const agent = {
    agentId: 'opencode',
    endpoints: { chat: 'https://relay.example.com/v1' },
  } as const
  const providerId = await addProvider(rig, agent, 'Relay', OLD_KEY)
  const sessionId = await openSession(rig, agent, providerId)
  await queue(rig, sessionId, 'first')
  await vi.waitFor(() => expect(requests).toEqual([OLD_KEY]))
  await window.untilStatus(sessionId, 'ready')
  await window.request('providers.setKey', { providerId, apiKey: NEW_KEY })
  await host.host.agentProviders.refreshOpenCodeCache(true)
  await queue(rig, sessionId, 'second')
  await vi.waitFor(() => expect(requests).toEqual([OLD_KEY, NEW_KEY]))
})
