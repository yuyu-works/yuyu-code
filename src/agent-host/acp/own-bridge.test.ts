import * as v1 from '@agentclientprotocol/sdk/unstable'
import * as v2 from '@agentclientprotocol/sdk/experimental/v2/unstable'
import { describe, expect, it, vi } from 'vitest'
import { AgentRequestError, type McpServer } from '../connection'
import { SERVICE_BRIDGE_NAME, SERVICE_NAME } from '../service-name'
import { AcpConnection, inProcessTransport, type AcpHooks } from './connection'
import { OwnBridge } from './own-bridge'
import { AcpV2Connection } from './v2/connection'

const stdio = (name: string, server: string): McpServer => ({
  type: 'stdio',
  name,
  command: '/app/kettu-mcp-bridge',
  args: ['mcp', 'connect', server, '--agent', 'doubao'],
  env: [{ name: 'KETTU_MCP_TOKEN', value: 'session-token' }],
  secret: true,
})
const OWN = stdio(SERVICE_NAME, SERVICE_BRIDGE_NAME)
/** A project's own server of the same name, which its bridge asks for by the plain one. */
const NAMESAKE = stdio(SERVICE_NAME, SERVICE_NAME)
/** A server that the agent runs itself, which is handed the user's keys for it. */
const DIRECT: McpServer = {
  type: 'stdio',
  name: 'notes',
  command: 'notes-server',
  args: ['--api-key', 'fixture-key-0001', 'https://notes.example/fixture-key-0002'],
  env: [{ name: 'NOTES', value: 'fixture-key-0003' }],
}

const refusal = (code: number, message: string, data?: unknown): AgentRequestError =>
  new AgentRequestError('agent_error', message, code, data)

/** What Doubao CLI answers when some of a session's servers do not start. */
const startFailed = (servers: unknown[]): AgentRequestError =>
  refusal(-32603, 'MCP servers failed to start', { reason: 'mcp_server_start_failed', servers })

function setup(answers: (Error | string)[]) {
  const log = vi.fn()
  const bridge = new OwnBridge(log)
  const sent: (readonly McpServer[])[] = []
  const open = (
    mcpServers: readonly McpServer[] = [OWN, NAMESAKE],
    givenUp?: () => boolean,
  ): Promise<string> =>
    bridge.open({ mcpServers, givenUp }, async (asked) => {
      sent.push(asked)
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return answer
    })
  return { bridge, log, open, sent }
}

describe('OwnBridge', () => {
  it.each([
    ['its parameters', refusal(-32602, 'Invalid params')],
    ['it by name', startFailed([{ name: 'docs' }, { name: SERVICE_NAME, state: 'failed' }])],
    ['it in a list of names', startFailed([SERVICE_NAME])],
  ])(
    'opens a session once more without the bridge when the agent refuses %s',
    async (_what, error) => {
      const { bridge, open, sent } = setup([error, 'opened', 'opened later'])
      expect(await open()).toBe('opened')
      expect(sent).toEqual([[OWN, NAMESAKE], [NAMESAKE]])
      expect(bridge.refused).toBe(true)
      // It has said so once, so the next session is not refused first.
      expect(await open()).toBe('opened later')
      expect(sent).toHaveLength(3)
      expect(sent[2]).toEqual([NAMESAKE])
    },
  )

  it.each([
    ['a sign-in', new AgentRequestError('auth_required', 'Sign in to use MCP servers')],
    ['a connection that closed', new AgentRequestError('closed', 'MCP connection closed')],
    ['another failure', refusal(-32603, 'Internal error')],
    ['a failure of another server', startFailed([{ name: 'docs', state: 'failed' }])],
    ['a failure that says no more of its servers', refusal(-32000, 'mcpServers: failed')],
    ['a session it has open', refusal(-32901, 'The session is busy.')],
  ])('sends nothing twice after %s', async (_what, error) => {
    const { bridge, open, sent } = setup([error, 'a second session'])
    await expect(open()).rejects.toBe(error)
    expect(sent).toHaveLength(1)
    expect(bridge.refused).toBe(false)
  })

  it('opens one session alone without the bridge after servers that start slowly', async () => {
    const slow = refusal(-32603, 'MCP servers are slow', { reason: 'mcp_start_timeout' })
    const { bridge, log, open, sent } = setup([slow, 'opened', 'opened later'])
    expect(await open()).toBe('opened')
    expect(await open()).toBe('opened later')
    expect(sent).toEqual([[OWN, NAMESAKE], [NAMESAKE], [OWN, NAMESAKE]])
    expect(bridge.refused).toBe(false)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('blames no bridge of a session given up as it opened, whose token ended then', async () => {
    const failed = startFailed([{ name: SERVICE_NAME }])
    const { bridge, open, sent } = setup([failed, 'a session nobody wants'])
    await expect(open(undefined, () => true)).rejects.toBe(failed)
    expect(sent).toHaveLength(1)
    expect(bridge.refused).toBe(false)
  })

  it('blames the bridge only for a refusal that ends without it', async () => {
    const again = refusal(-32602, 'Unknown folder')
    const { bridge, log, open } = setup([refusal(-32602, 'Unknown folder'), again])
    await expect(open()).rejects.toBe(again)
    expect(bridge.refused).toBe(false)
    expect(log).not.toHaveBeenCalled()
  })

  it('sends a session without the bridge as it is', async () => {
    const error = refusal(-32602, 'Invalid params')
    const { open, sent } = setup([error])
    await expect(open([NAMESAKE])).rejects.toBe(error)
    expect(sent).toEqual([[NAMESAKE]])
  })

  it('logs the reason without the token or the keys an agent quotes', async () => {
    const quoted = `Invalid params: mcpServers ${JSON.stringify([OWN, DIRECT])}`
    const { log, open } = setup([refusal(-32602, quoted), 'opened'])
    await open([OWN, DIRECT])
    expect(log).toHaveBeenCalledTimes(1)
    const [level, message] = log.mock.calls[0]!
    expect(level).toBe('warn')
    expect(message).toContain('Invalid params: mcpServers')
    expect(message).not.toMatch(/session-token|fixture-key/)
  })
})

/** An agent of either protocol that opens no session with an MCP server, however it opens one. */
function refusing(version: 'v1' | 'v2') {
  /** How many servers each request named. */
  const asked: number[] = []
  const take = ({ mcpServers = [] }: { mcpServers?: readonly unknown[] }): void => {
    asked.push(mcpServers.length)
    if (mcpServers.length > 0) throw v1.RequestError.invalidParams({ mcpServers: 'not supported' })
  }
  const open = (params: Parameters<typeof take>[0]): { sessionId: string } => {
    take(params)
    return { sessionId: 'opened' }
  }
  const reopen = (params: Parameters<typeof take>[0]): Record<string, never> => {
    take(params)
    return {}
  }
  const hooks: AcpHooks = {
    agentId: 'doubao',
    account: () => {},
    traffic: () => {},
    ignored: () => {},
    log: () => {},
  }
  if (version === 'v2') {
    const { session, initialize } = v2.methods.agent
    const app = v2
      .agent({ name: 'refusing' })
      .onRequest(initialize, () => ({
        protocolVersion: v2.PROTOCOL_VERSION,
        info: { name: 'refusing', version: '1.0.0' },
        capabilities: { session: { fork: {}, mcp: { stdio: {} } } },
      }))
      .onRequest(session.new, ({ params }) => open(params))
      .onRequest(session.resume, ({ params }) => reopen(params))
      .onRequest(session.fork, ({ params }) => open(params))
    return { asked, connection: AcpV2Connection.connect(inProcessTransport(app), hooks) }
  }
  const { session, initialize } = v1.methods.agent
  const app = v1
    .agent({ name: 'refusing' })
    .onRequest(initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {} } },
    }))
    .onRequest(session.new, ({ params }) => open(params))
    .onRequest(session.load, ({ params }) => reopen(params))
    .onRequest(session.resume, ({ params }) => reopen(params))
    .onRequest(session.fork, ({ params }) => open(params))
  return { asked, connection: AcpConnection.connect(inProcessTransport(app), hooks) }
}

describe.each(['v1', 'v2'] as const)('a session over ACP %s', (version) => {
  it.each(['new', 'load', 'resume', 'fork'] as const)(
    'opens by %s with an agent that refuses the bridge',
    async (how) => {
      const { asked, connection } = refusing(version)
      try {
        await connection.initialize('0.0.0-test')
        const options = { mcpServers: [OWN] }
        if (how === 'new') await connection.newSession('/repo', options)
        if (how === 'load') await connection.loadSession('kept', '/repo', options)
        if (how === 'resume') await connection.resumeSession('kept', '/repo', options)
        if (how === 'fork') await connection.forkSession('kept', '/repo', options)
        expect(asked).toEqual([1, 0])
        expect(connection.refusesOwnBridge).toBe(true)
      } finally {
        connection.close()
      }
    },
  )
})

it('keeps the bridge on both attempts to recover a Doubao permission mode', async () => {
  const asked: number[] = []
  const app = v1
    .agent({ name: 'doubao' })
    .onRequest(v1.methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
    }))
    .onRequest(v1.methods.agent.session.load, ({ params }) => {
      asked.push(params.mcpServers.length)
      if (asked.length === 1)
        throw new v1.RequestError(-32602, 'This permission mode is unavailable.')
      return {
        modes: {
          currentModeId: 'default',
          availableModes: [{ id: 'default', name: 'Always ask' }],
        },
      }
    })
  const connection = AcpConnection.connect(inProcessTransport(app), {
    agentId: 'doubao',
    account: () => {},
    traffic: () => {},
    ignored: () => {},
    log: () => {},
  })
  try {
    await connection.initialize('0.0.0-test')
    await connection.loadSession('kept', '/repo', { mcpServers: [OWN] })
    expect(asked).toEqual([1, 1])
    expect(connection.refusesOwnBridge).toBe(false)
  } finally {
    connection.close()
  }
})
